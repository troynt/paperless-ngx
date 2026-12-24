"""Durable, sequential execution of manual workflows.

The parent task row serializes claims, checkpoints and user commands. Only
the first remaining batch is scheduled. The claim identifies the worker;
in_flight marks a document whose actions may already have taken effect.
"""

import logging
import time
import uuid
from collections.abc import Iterable
from contextlib import nullcontext
from datetime import datetime
from datetime import timedelta
from enum import StrEnum
from functools import partial
from itertools import batched
from typing import Any

from asgiref.sync import async_to_sync
from auditlog.context import set_actor  # type: ignore[import-untyped]
from celery import Task
from celery import shared_task
from celery import states
from celery.exceptions import BackendGetMetaError
from celery.result import AsyncResult
from celery.signals import task_failure
from celery.signals import task_postrun
from celery.signals import task_revoked
from channels.layers import get_channel_layer
from django.conf import settings
from django.contrib.auth.models import User
from django.db import DatabaseError
from django.db import transaction
from django.utils import timezone
from redis.exceptions import RedisError
from rest_framework.exceptions import ValidationError

from documents import bulk_edit
from documents.file_moves import flush_pending_file_moves
from documents.models import Document
from documents.models import PaperlessTask
from documents.models import Workflow
from documents.models import WorkflowBatch
from documents.models import WorkflowBatchAction
from documents.models import WorkflowFailure
from documents.models import WorkflowTrigger
from documents.permissions import has_document_operation_permissions
from documents.signals.handlers import _send_bulk_operation_status
from documents.signals.handlers import run_workflows
from documents.signals.handlers import send_websocket_document_updated

logger = logging.getLogger("paperless.tasks")
BATCH_SIZE = 500
MANUAL = WorkflowTrigger.WorkflowTriggerType.MANUAL
ACTION_PREFIX = "workflow-action-"


class WorkflowState(StrEnum):
    QUEUED = "queued"
    RUNNING = "running"
    PAUSED = "paused"
    INTERRUPTED = "interrupted"
    COMPLETED = "completed"
    COMPLETED_WITH_ERRORS = "completed_with_errors"
    CANCELLED = "cancelled"
    FAILED = "failed"


# Recovery can reclaim an interrupted batch even before the owner resumes it.
ACTIVE = {WorkflowState.QUEUED, WorkflowState.RUNNING, WorkflowState.INTERRUPTED}
TASK_STATUS = {
    WorkflowState.QUEUED: PaperlessTask.Status.PENDING,
    WorkflowState.RUNNING: PaperlessTask.Status.STARTED,
    WorkflowState.PAUSED: PaperlessTask.Status.STARTED,
    WorkflowState.INTERRUPTED: PaperlessTask.Status.STARTED,
    WorkflowState.COMPLETED: PaperlessTask.Status.SUCCESS,
    WorkflowState.COMPLETED_WITH_ERRORS: PaperlessTask.Status.FAILURE,
    WorkflowState.CANCELLED: PaperlessTask.Status.REVOKED,
    WorkflowState.FAILED: PaperlessTask.Status.FAILURE,
}
CONTROLS = {
    WorkflowState.QUEUED: ("pause", "cancel"),
    WorkflowState.RUNNING: ("pause", "cancel"),
    WorkflowState.PAUSED: ("resume", "cancel"),
    WorkflowState.INTERRUPTED: ("resume", "cancel"),
    WorkflowState.FAILED: ("resume", "cancel"),
    WorkflowState.COMPLETED_WITH_ERRORS: ("retry",),
    WorkflowState.COMPLETED: (),
    WorkflowState.CANCELLED: (),
}


def _result(task: PaperlessTask) -> dict[str, Any]:
    if not isinstance(task.result_data, dict) or "progress" not in task.result_data:
        raise ValueError("Missing workflow progress")
    return task.result_data


def _notify(task: PaperlessTask, *, progress_only: bool = False) -> None:
    if task.is_complete and not progress_only:
        _send_bulk_operation_status(task)
    layer = get_channel_layer()
    if task.owner_id and layer:
        async_to_sync(layer.group_send)(
            f"bulk_operations_{task.owner_id}",
            {
                "type": "bulk_operation_progress",
                "data": {
                    "task_id": task.task_id,
                    "progress": _result(task)["progress"],
                },
            },
        )


def _save(task: PaperlessTask, state: WorkflowState, *, notify: bool = True) -> None:
    now = timezone.now()
    progress = _result(task)["progress"]
    if progress["state"] == WorkflowState.RUNNING:
        previous = datetime.fromisoformat(progress["updated_at"])
        progress["elapsed_seconds"] += (now - previous).total_seconds()
    progress.update(state=state, updated_at=now.isoformat())
    task.status = TASK_STATUS[state]
    if state == WorkflowState.RUNNING and not task.date_started:
        task.date_started = now
        task.wait_time_seconds = (now - task.date_created).total_seconds()
    task.date_done = now if task.is_complete else None
    task.duration_seconds = progress["elapsed_seconds"] if task.is_complete else None
    task.save(
        update_fields=[
            "result_data",
            "status",
            "date_started",
            "wait_time_seconds",
            "date_done",
            "duration_seconds",
            "acknowledged",
        ],
    )
    if notify:
        transaction.on_commit(partial(_notify, task), robust=True)


def _schedule(batch: WorkflowBatch) -> None:
    # If the commit succeeds but publishing or delivery fails, beat republishes.
    batch.recover_at = timezone.now() + timedelta(minutes=2)
    batch.save(update_fields=["recover_at"])
    transaction.on_commit(
        partial(process_batch.delay, batch.task_id, batch.pk),
        robust=True,
    )


def _create_batches(task: PaperlessTask, ids: Iterable[int]) -> None:
    WorkflowBatch.objects.bulk_create(
        WorkflowBatch(task=task, document_ids=list(group))
        for group in batched(ids, BATCH_SIZE)
    )


@transaction.atomic
def enqueue(
    user: User,
    ids: list[int],
    parameters: dict[str, Any],
    trigger_source: str,
) -> str:
    workflow = Workflow.objects.get(pk=parameters["workflow"])
    task = PaperlessTask.objects.create(
        owner=user,
        task_id=str(uuid.uuid4()),
        task_type=PaperlessTask.TaskType.BULK_UPDATE,
        trigger_source=trigger_source,
        input_data={
            "operation": "run_workflow",
            "document_count": len(ids),
            "workflow": workflow.pk,
            "workflow_name": workflow.name,
            "filter_documents": parameters["filter_documents"],
        },
        result_data={
            "progress": {
                "state": WorkflowState.QUEUED,
                "updated_at": timezone.now().isoformat(),
                "elapsed_seconds": 0,
                "processed": 0,
                "waiting": 0,
                "applied": 0,
                "skipped": 0,
                "failed": 0,
            },
        },
    )
    _create_batches(task, ids)
    _schedule(task.workflowbatch_set.earliest("pk"))
    return task.task_id


@transaction.atomic
def control(task_id: int, user: User, action: object) -> None:
    task = PaperlessTask.objects.select_for_update().get(pk=task_id, owner=user)
    result = _result(task)
    progress = result["progress"]
    if not isinstance(action, str) or action not in CONTROLS.get(progress["state"], ()):
        raise ValidationError("Invalid action for the current workflow state.")
    result.pop("error_message", None)
    if task.is_complete:
        # A resumed failure or explicit retry keeps the same public task ID.
        result["attempt"] = result.get("attempt", 1) + 1
    if action == "retry":
        failures = task.workflowfailure_set.order_by("document_id")
        _create_batches(task, failures.values_list("document_id", flat=True).iterator())
        progress["processed"] -= progress["failed"]
        progress["retry_pending"] = progress["failed"]
    batch = task.workflowbatch_set.select_for_update().earliest("pk")
    if action == "cancel":
        task.workflowbatch_set.filter(in_flight=False).delete()
        progress["waiting"] = 0
        _save(task, WorkflowState.CANCELLED)
    elif action == "pause":
        if not batch.in_flight:
            batch.claim = None
            batch.recover_at = _recheck_at() if progress.get("waiting") else None
            batch.save(update_fields=["claim", "recover_at"])
        _save(task, WorkflowState.PAUSED)
    else:
        task.acknowledged = False
        waiting = batch.position == len(batch.document_ids)
        _save(
            task,
            WorkflowState.RUNNING if batch.claim or waiting else WorkflowState.QUEUED,
        )
        if not batch.claim and not waiting:
            _schedule(batch)


@transaction.atomic
def _claim(
    task_id: int,
    batch_id: int,
) -> tuple[WorkflowBatch, User, Workflow, bool] | None:
    task = PaperlessTask.objects.select_for_update().filter(pk=task_id).first()
    if not task or _result(task)["progress"]["state"] not in ACTIVE:
        return None
    batch = task.workflowbatch_set.order_by("pk").first()
    if (
        not batch
        or batch.pk != batch_id
        or batch.claim
        or batch.position == len(batch.document_ids)
    ):
        return None
    user = task.owner
    workflow = Workflow.objects.filter(
        pk=task.input_data["workflow"],
        enabled=True,
        triggers__type=MANUAL,
    ).first()
    if not workflow or (
        not user
        or not user.has_perm("documents.view_workflow")
        or not has_document_operation_permissions(
            user=user,
            documents=batch.document_ids[batch.position :],
            method=bulk_edit.run_workflow,
            parameters=task.input_data,
        )
    ):
        batch.recover_at = (
            _recheck_at() if _result(task)["progress"].get("waiting") else None
        )
        batch.save(update_fields=["recover_at"])
        _result(task)["error_message"] = (
            "Insufficient permissions to run workflow."
            if workflow
            else "Manual workflow no longer available."
        )
        _save(task, WorkflowState.FAILED)
        return None

    batch.claim = uuid.uuid4()
    batch.recover_at = timezone.now() + timedelta(
        seconds=settings.CELERY_TASK_TIME_LIMIT + 60,
    )
    batch.save(update_fields=["claim", "recover_at"])
    _save(task, WorkflowState.RUNNING)
    return batch, user, workflow, task.input_data["filter_documents"]


def _begin_document(batch: WorkflowBatch) -> bool:
    # Pause, cancellation or recovery may have released this worker's claim
    # since its last checkpoint. Do not start actions under a stale claim.
    return bool(
        WorkflowBatch.objects.filter(
            pk=batch.pk,
            position=batch.position,
            claim=batch.claim,
            in_flight=False,
        ).update(in_flight=True),
    )


def _dispatch(
    batch: WorkflowBatch,
    child: Task[..., Any],
    kwargs: dict[str, Any],
) -> None:
    # A fast child can finish before apply_async returns. Reserve its ID before
    # publication, and let the document checkpoint close the set of children.
    action = WorkflowBatchAction.objects.create(
        batch=batch,
        position=batch.position,
        task_id=f"{ACTION_PREFIX}{uuid.uuid4()}",
        dispatch_confirmed=False,
    )
    published = False
    try:
        child.apply_async(kwargs=kwargs, task_id=action.task_id)
        published = True
    finally:
        if not published:
            action.delete()
    action.dispatch_confirmed = True
    action.save(update_fields=["dispatch_confirmed"])


def _apply(
    batch: WorkflowBatch,
    document_id: int,
    workflow: Workflow,
    *,
    filter_documents: bool,
) -> tuple[str, str]:
    try:
        document = Document.objects.filter(pk=document_id, root_document=None).first()
        if not document:
            return "skipped", ""
        applied = run_workflows(
            trigger_type=MANUAL,
            document=document,
            workflow_to_run=workflow,
            skip_matching=not filter_documents,
            raise_on_dispatch_error=True,
            dispatch=partial(_dispatch, batch),
        )
        flush_pending_file_moves()
    except Exception as exc:
        logger.exception(
            "Error running workflow %s on document %s",
            workflow.pk,
            document_id,
        )
        return "failed", f"{type(exc).__name__}: {exc}"[:500]
    if applied:
        try:
            send_websocket_document_updated(sender=None, document=document)
        except Exception:
            # A notification outage must not make applied actions retryable.
            logger.exception("Failed to notify clients about document %s", document_id)
    return ("applied" if applied else "skipped"), ""


def _record_document(
    task: PaperlessTask,
    document_id: int,
    outcome: str,
    message: str,
) -> None:
    progress = _result(task)["progress"]
    if progress.get("retry_pending"):
        progress["retry_pending"] -= 1
        failure = task.workflowfailure_set.filter(document_id=document_id)
        if outcome == "applied":
            failure.delete()
            progress["failed"] -= 1
            progress["applied"] += 1
        elif outcome == "failed":
            failure.update(message=message)
        # A skipped retry did not resolve the previous failure.
    elif outcome == "failed":
        WorkflowFailure.objects.create(
            task=task,
            document_id=document_id,
            message=message,
        )
        progress["failed"] += 1
    else:
        progress[outcome] += 1
    progress["processed"] += 1


def _recheck_at() -> datetime:
    return timezone.now() + timedelta(minutes=2)


def _finish_batch(task: PaperlessTask, batch: WorkflowBatch) -> None:
    progress = _result(task)["progress"]
    batch.delete()
    next_batch = task.workflowbatch_set.order_by("pk").first()
    if next_batch is None:
        if progress["failed"]:
            _result(task)["error_message"] = (
                f"Workflow failed for {progress['failed']} document(s)."
            )
            _save(task, WorkflowState.COMPLETED_WITH_ERRORS)
        else:
            _save(task, WorkflowState.COMPLETED)
    elif progress["state"] == WorkflowState.PAUSED:
        _save(task, WorkflowState.PAUSED)
    else:
        _save(task, WorkflowState.QUEUED)
        _schedule(next_batch)


@transaction.atomic
def _action_finished(task_id: str, state: str) -> None:
    if state not in states.READY_STATES:
        return
    link = WorkflowBatchAction.objects.filter(pk=task_id, finished=False)
    parent_id = link.values_list("batch__task_id", flat=True).first()
    if parent_id is None:
        return
    task = PaperlessTask.objects.select_for_update().filter(pk=parent_id).first()
    action = link.select_related("batch").first()
    if not task or not action or task.status == PaperlessTask.Status.REVOKED:
        return
    batch = action.batch
    action.finished = True
    if state != states.SUCCESS and not action.error:
        action.error = (
            f"Workflow action {task_id} ended with {state}. Check worker logs."
        )
    action.save(update_fields=["finished", "error"])
    if action.position >= batch.position:
        # The dispatcher is still adding actions. Its checkpoint will settle
        # the document if every action finishes before dispatch closes.
        return
    siblings = batch.workflowbatchaction_set.filter(position=action.position)
    if siblings.filter(finished=False).exists():
        return
    error = siblings.exclude(error="").values_list("error", flat=True).first()
    siblings.delete()
    progress = _result(task)["progress"]
    progress["waiting"] -= 1
    _record_document(
        task,
        batch.document_ids[action.position],
        "failed" if error else "applied",
        error or "",
    )
    if batch.position == len(batch.document_ids) and not progress["waiting"]:
        _finish_batch(task, batch)
    elif task.is_complete:
        # A failed permission recheck stopped dispatch. Keep the original
        # failure and completion time while earlier actions finish.
        progress["updated_at"] = timezone.now().isoformat()
        task.save(update_fields=["result_data"])
        transaction.on_commit(partial(_notify, task, progress_only=True), robust=True)
    else:
        _save(
            task,
            progress["state"],
            notify=not progress["waiting"] or progress["processed"] % 10 == 0,
        )


@task_postrun.connect
def _action_postrun(task_id: str, state: str, **kwargs: Any) -> None:
    # Celery reuses the task ID for RETRY; only terminal states count.
    if task_id and task_id.startswith(ACTION_PREFIX):
        _action_finished(task_id, state)


@task_failure.connect
def _action_failure(task_id: str, **kwargs: Any) -> None:
    # A worker lost to a hard timeout may never send postrun.
    if task_id and task_id.startswith(ACTION_PREFIX):
        _action_finished(task_id, states.FAILURE)


@task_revoked.connect
def _action_revoked(request: Any, **kwargs: Any) -> None:
    if request and request.id and request.id.startswith(ACTION_PREFIX):
        _action_finished(request.id, states.REVOKED)


@transaction.atomic
def _checkpoint(
    batch: WorkflowBatch,
    outcome: str,
    message: str,
    *,
    release: bool,
    notify: bool,
    interrupted: bool = False,
) -> bool:
    task = PaperlessTask.objects.select_for_update().filter(pk=batch.task_id).first()
    if not task or not WorkflowBatch.objects.filter(
        pk=batch.pk,
        claim=batch.claim,
        position=batch.position,
        in_flight=True,
    ).update(in_flight=False, position=batch.position + 1):
        return False
    progress = _result(task)["progress"]
    if interrupted and progress["state"] == WorkflowState.RUNNING:
        # Do not charge the interval since the last checkpoint as running time.
        progress["state"] = WorkflowState.INTERRUPTED
    actions = batch.workflowbatchaction_set.filter(position=batch.position)
    children = list(actions.values_list("finished", "error"))
    if any(not finished for finished, _ in children):
        if outcome == "failed":
            # A later synchronous action failed after earlier actions were queued.
            actions.update(error=message)
        progress["waiting"] = progress.get("waiting", 0) + 1
    else:
        if children:
            message = message or next((error for _, error in children if error), "")
            actions.delete()
        _record_document(
            task,
            batch.document_ids[batch.position],
            "failed" if message else outcome,
            message,
        )
    batch.position += 1
    state = WorkflowState(progress["state"])
    if state == WorkflowState.CANCELLED:
        batch.delete()
        progress["waiting"] = 0
        progress["updated_at"] = timezone.now().isoformat()
        task.save(update_fields=["result_data"])
        transaction.on_commit(partial(_notify, task, progress_only=True), robust=True)
        return False

    if batch.position == len(batch.document_ids):
        if not progress.get("waiting"):
            _finish_batch(task, batch)
        else:
            # Yield the worker, including on single-worker installations.
            batch.claim = None
            batch.recover_at = _recheck_at()
            batch.save(update_fields=["claim", "recover_at"])
            _save(
                task,
                state if state == WorkflowState.PAUSED else WorkflowState.RUNNING,
            )
        return False

    if release or state == WorkflowState.PAUSED:
        batch.claim = None
        batch.recover_at = _recheck_at() if progress.get("waiting") else None
        batch.save(update_fields=["claim", "recover_at"])
        if state != WorkflowState.PAUSED:
            _schedule(batch)
            state = WorkflowState.INTERRUPTED if interrupted else WorkflowState.QUEUED
        _save(task, state)
        return False

    _save(task, WorkflowState.RUNNING, notify=notify)
    return True


@shared_task(ignore_result=True)
def process_batch(task_id: int, batch_id: int) -> None:
    start = last_notification = time.monotonic()
    claim = _claim(task_id, batch_id)
    if not claim:
        return
    batch, user, workflow, filter_documents = claim
    # Yield early for slow actions, leaving headroom before the hard timeout.
    deadline = start + min(300, settings.CELERY_TASK_TIME_LIMIT * 0.75)
    with set_actor(user) if settings.AUDIT_LOG_ENABLED else nullcontext():
        while _begin_document(batch):
            outcome, message = _apply(
                batch,
                batch.document_ids[batch.position],
                workflow,
                filter_documents=filter_documents,
            )
            now = time.monotonic()
            notify = now - last_notification >= 2
            if notify:
                last_notification = now
            if not _checkpoint(
                batch,
                outcome,
                message,
                release=now >= deadline,
                notify=notify,
            ):
                return


def _reconcile_actions(batch_id: int) -> bool:
    # No database locks while consulting the result backend. PENDING alone
    # cannot distinguish a queued task from a lost message or expired result.
    pending = WorkflowBatchAction.objects.filter(batch_id=batch_id, finished=False)
    can_recover = True
    for child_id, confirmed in pending.values_list("task_id", "dispatch_confirmed"):
        try:
            state = AsyncResult(child_id).state
        except (RedisError, BackendGetMetaError):
            logger.exception("Could not read workflow action result %s", child_id)
            if not confirmed:
                # Don't abandon a reservation while evidence of delivery is unavailable.
                can_recover = False
            continue
        if state in states.READY_STATES:
            _action_finished(child_id, state)
        elif not confirmed and state in (states.STARTED, states.RETRY, states.RECEIVED):
            pending.filter(pk=child_id).update(dispatch_confirmed=True)
    return can_recover


@transaction.atomic
def _recover_batch(task_id: int, batch_id: int) -> None:
    task = PaperlessTask.objects.select_for_update().filter(pk=task_id).first()
    batch = (
        WorkflowBatch.objects.select_for_update()
        .filter(
            pk=batch_id,
            task_id=task_id,
            recover_at__lte=timezone.now(),
        )
        .first()
    )
    if not task or not batch:
        return
    if batch.in_flight:
        # A killed publisher cannot run its finally block. Only abandon
        # reservations for this interrupted document, never queued siblings.
        unconfirmed = batch.workflowbatchaction_set.filter(
            position=batch.position,
            dispatch_confirmed=False,
            finished=False,
        ).update(finished=True)
        _checkpoint(
            batch,
            "failed",
            (
                "Action dispatch was not confirmed. Check for partial actions before retrying."
                if unconfirmed
                else "Worker interrupted. Check for partial actions before retrying."
            ),
            release=True,
            notify=True,
            interrupted=True,
        )
    elif _result(task)["progress"]["state"] in ACTIVE:
        if batch.position == len(batch.document_ids):
            batch.recover_at = _recheck_at()
            batch.save(update_fields=["recover_at"])
            return
        if batch.claim:
            batch.claim = None
            batch.save(update_fields=["claim"])
            _result(task)["progress"]["state"] = WorkflowState.INTERRUPTED
            _save(task, WorkflowState.INTERRUPTED)
        _schedule(batch)
    elif not batch.claim:
        batch.recover_at = (
            _recheck_at() if _result(task)["progress"].get("waiting") else None
        )
        batch.save(update_fields=["recover_at"])


@shared_task(ignore_result=True)
def recover_workflows() -> None:
    overdue = WorkflowBatch.objects.filter(recover_at__lte=timezone.now())
    for task_id, batch_id in overdue.values_list("task_id", "pk"):
        try:
            if _reconcile_actions(batch_id):
                _recover_batch(task_id, batch_id)
        except (
            DatabaseError,
            KeyError,
            ValueError,
            TypeError,
            IndexError,
            RuntimeError,
        ):
            logger.exception(
                "Could not recover workflow task %s batch %s",
                task_id,
                batch_id,
            )
