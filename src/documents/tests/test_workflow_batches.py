from __future__ import annotations

from datetime import timedelta
from types import SimpleNamespace
from typing import TYPE_CHECKING
from typing import Any

import pytest
from celery import states
from celery.signals import task_failure
from celery.signals import task_postrun
from celery.signals import task_revoked
from django.test import override_settings
from django.utils import timezone
from redis.exceptions import RedisError

from documents import workflow_batches as batches
from documents.models import PaperlessTask
from documents.models import Tag
from documents.models import Workflow
from documents.models import WorkflowAction
from documents.models import WorkflowActionEmail
from documents.models import WorkflowActionWebhook
from documents.models import WorkflowBatch
from documents.models import WorkflowBatchAction
from documents.models import WorkflowRun
from documents.models import WorkflowTrigger
from paperless_testing.factories import DocumentFactory
from paperless_testing.factories import UserFactory
from paperless_testing.permissions import grant_all_global

if TYPE_CHECKING:
    from unittest.mock import Mock

    from django.contrib.auth.models import User
    from pytest_django.fixtures import DjangoCaptureOnCommitCallbacks
    from pytest_mock import MockerFixture
    from rest_framework.test import APIClient

pytestmark = [pytest.mark.django_db, pytest.mark.usefixtures("paperless_dirs")]


@pytest.fixture
def workflow() -> Workflow:
    workflow = Workflow.objects.create(name="Batch workflow")
    workflow.triggers.create(type=WorkflowTrigger.WorkflowTriggerType.MANUAL)
    workflow.actions.add(WorkflowAction.objects.create(assign_owner=UserFactory()))
    return workflow


@pytest.fixture
def dispatch(mocker: MockerFixture) -> Mock:
    mocker.patch.object(batches, "send_websocket_document_updated")
    mocker.patch.object(batches, "_notify")
    return mocker.patch.object(batches.process_batch, "delay")


def queue(client: APIClient, workflow: Workflow, ids: list[int]) -> PaperlessTask:
    result = client.post(
        "/api/documents/bulk_edit/",
        {
            "method": "run_workflow",
            "documents": ids,
            "parameters": {"workflow": workflow.pk},
        },
        format="json",
    )
    assert result.status_code == 200
    return PaperlessTask.objects.get(task_id=result.data["task_id"])


def test_manual_workflow_batches(
    admin_client: APIClient,
    workflow: Workflow,
    mocker: MockerFixture,
    dispatch: Mock,
    django_capture_on_commit_callbacks: DjangoCaptureOnCommitCallbacks,
) -> None:
    mocker.patch.object(batches, "BATCH_SIZE", 2)
    docs = DocumentFactory.create_batch(3)
    tag = Tag.objects.create(name="Required")
    workflow.triggers.get().filter_has_all_tags.add(tag)
    docs[0].tags.add(tag)
    docs[2].tags.add(tag)
    with django_capture_on_commit_callbacks(execute=True):
        task = queue(admin_client, workflow, [doc.pk for doc in docs])
        dispatch.assert_not_called()
    first, second = task.workflowbatch_set.order_by("pk")
    dispatch.assert_called_once_with(task.pk, first.pk)
    with django_capture_on_commit_callbacks(execute=True):
        batches.process_batch(task.pk, first.pk)
        batches.process_batch(task.pk, first.pk)
    assert dispatch.call_count == 2
    dispatch.assert_called_with(task.pk, second.pk)
    task.refresh_from_db()
    assert task.result_data
    assert task.result_data["progress"]["processed"] == 2
    batches.process_batch(task.pk, second.pk)
    task.refresh_from_db()
    assert task.status == "success"
    progress = task.result_data["progress"]
    assert (progress["processed"], progress["applied"], progress["skipped"]) == (
        3,
        2,
        1,
    )
    assert WorkflowRun.objects.filter(workflow=workflow).count() == 2
    assert not task.workflowbatch_set.exists()


def test_trashed_document_does_not_block_remaining_documents(
    admin_client: APIClient,
    workflow: Workflow,
    mocker: MockerFixture,
) -> None:
    user = UserFactory()
    grant_all_global(user)
    admin_client.force_authenticate(user)
    trashed, live = DocumentFactory.create_batch(2, owner=user)
    task = queue(admin_client, workflow, [trashed.pk, live.pk])
    trashed.delete()
    mocker.patch.object(batches, "send_websocket_document_updated")
    batches.process_batch(task.pk, task.workflowbatch_set.get().pk)
    task.refresh_from_db()
    assert task.status == "success"
    assert task.result_data
    assert task.result_data["progress"]["skipped"] == 1
    assert WorkflowRun.objects.get(workflow=workflow).document_id == live.pk


def test_failures_and_explicit_retry(
    admin_client: APIClient,
    workflow: Workflow,
    mocker: MockerFixture,
    django_capture_on_commit_callbacks: DjangoCaptureOnCommitCallbacks,
) -> None:
    ids = [doc.pk for doc in DocumentFactory.create_batch(3)]
    task = queue(admin_client, workflow, ids)
    url = f"/api/tasks/{task.pk}/workflow/"
    run = mocker.patch.object(
        batches,
        "run_workflows",
        side_effect=[
            True,
            ValueError("bad input"),
            True,
            ValueError("retry failed"),
            False,
            True,
        ],
    )
    mocker.patch.object(batches, "send_websocket_document_updated", side_effect=OSError)
    batches.process_batch(task.pk, task.workflowbatch_set.get().pk)
    task.refresh_from_db()
    assert task.result_data
    assert task.result_data["progress"]["state"] == "completed_with_errors"
    assert admin_client.get(url).data == {
        "count": 1,
        "results": [{"document_id": ids[1], "message": "ValueError: bad input"}],
    }
    assert admin_client.post(url, {"action": "retry"}, format="json").status_code == 200
    assert (
        admin_client.get(url).data["results"][0]["message"] == "ValueError: bad input"
    )
    batches.process_batch(task.pk, task.workflowbatch_set.get().pk)
    assert task.workflowfailure_set.get().message == "ValueError: retry failed"
    # Skipping an unmatched document cannot clear the last error.
    assert admin_client.post(url, {"action": "retry"}, format="json").status_code == 200
    batches.process_batch(task.pk, task.workflowbatch_set.get().pk)
    assert task.workflowfailure_set.get().message == "ValueError: retry failed"
    assert admin_client.post(url, {"action": "retry"}, format="json").status_code == 200
    send = mocker.patch("documents.signals.handlers.async_to_sync")
    mocker.patch.object(batches, "async_to_sync")
    with django_capture_on_commit_callbacks(execute=True):
        batches.process_batch(task.pk, task.workflowbatch_set.get().pk)
    assert send.return_value.call_args.args[1]["data"]["attempt"] == 4
    task.refresh_from_db()
    assert task.status == "success"
    assert task.result_data["progress"]["applied"] == 3
    assert not task.workflowfailure_set.exists()
    assert [call.kwargs["document"].pk for call in run.call_args_list] == ids + [
        ids[1],
    ] * 3


@pytest.mark.parametrize("email", [True, False])
@override_settings(EMAIL_ENABLED=True)
def test_dispatch_error_is_retryable(
    admin_client: APIClient,
    workflow: Workflow,
    mocker: MockerFixture,
    *,
    email: bool,
) -> None:
    if email:
        action = WorkflowAction.objects.create(
            type=WorkflowAction.WorkflowActionType.EMAIL,
            email=WorkflowActionEmail.objects.create(to="recipient@example.com"),
        )
        target = "documents.workflows.actions.send_email"
    else:
        action = WorkflowAction.objects.create(
            type=WorkflowAction.WorkflowActionType.WEBHOOK,
            webhook=WorkflowActionWebhook.objects.create(url="https://example.com"),
        )
        target = "documents.workflows.actions.send_webhook.apply_async"
    workflow.actions.set([action])
    mocker.patch(target, side_effect=[OSError("dispatch failed"), 1])
    mocker.patch.object(batches, "send_websocket_document_updated")
    ids = [doc.pk for doc in DocumentFactory.create_batch(2)]
    task = queue(admin_client, workflow, ids)
    batches.process_batch(task.pk, task.workflowbatch_set.get().pk)
    assert task.workflowfailure_set.get().document_id == ids[0]
    assert WorkflowRun.objects.get(workflow=workflow).document_id == ids[1]


def test_progress_waits_for_every_action_and_retry(
    admin_client: APIClient,
    workflow: Workflow,
    mocker: MockerFixture,
    dispatch: Mock,
    django_capture_on_commit_callbacks: DjangoCaptureOnCommitCallbacks,
) -> None:
    mocker.patch.object(batches, "BATCH_SIZE", 2)
    workflow.actions.set(
        [
            WorkflowAction.objects.create(
                type=WorkflowAction.WorkflowActionType.APPLY_AI_SUGGESTIONS,
            ),
            WorkflowAction.objects.create(
                type=WorkflowAction.WorkflowActionType.WEBHOOK,
                webhook=WorkflowActionWebhook.objects.create(url="https://example.com"),
            ),
        ],
    )
    ai = mocker.patch("documents.tasks.apply_ai_suggestions.apply_async")
    webhook = mocker.patch("documents.workflows.actions.send_webhook.apply_async")
    ids = [doc.pk for doc in DocumentFactory.create_batch(3)]
    task = queue(admin_client, workflow, ids)
    first, second = task.workflowbatch_set.order_by("pk")
    batches.process_batch(task.pk, first.pk)
    task.refresh_from_db()
    assert task.result_data
    assert task.result_data["progress"]["processed"] == 0
    assert task.result_data["progress"]["waiting"] == 2
    assert task.status == "started"
    assert task.date_done is None
    ai1, ai2 = [call.kwargs["task_id"] for call in ai.call_args_list]
    hook1, hook2 = [call.kwargs["task_id"] for call in webhook.call_args_list]
    with django_capture_on_commit_callbacks(execute=True):
        task_postrun.send(sender=None, task_id=ai1, state=states.RETRY)
        task_postrun.send(sender=None, task_id=hook1, state=states.SUCCESS)
        task_failure.send(sender=None, task_id=ai2, exception=ValueError("failed"))
        task_postrun.send(sender=None, task_id=ai2, state=states.FAILURE)
        task_postrun.send(sender=None, task_id=hook2, state=states.SUCCESS)
        task.refresh_from_db()
        assert task.result_data["progress"]["processed"] == 1
        assert task.result_data["progress"]["waiting"] == 1
        assert task.workflowfailure_set.get().document_id == ids[1]
        dispatch.assert_not_called()
        task_postrun.send(sender=None, task_id=ai1, state=states.SUCCESS)
        task_postrun.send(sender=None, task_id=ai1, state=states.SUCCESS)
    dispatch.assert_called_once_with(task.pk, second.pk)
    batches.process_batch(task.pk, second.pk)
    task_postrun.send(
        sender=None,
        task_id=ai.call_args.kwargs["task_id"],
        state=states.SUCCESS,
    )
    task.refresh_from_db()
    assert task.result_data["progress"]["processed"] == 2
    assert task.date_done is None
    task_revoked.send(
        sender=None,
        request=SimpleNamespace(id=webhook.call_args.kwargs["task_id"]),
    )
    task.refresh_from_db()
    progress = task.result_data["progress"]
    assert progress["state"] == "completed_with_errors"
    assert (
        progress["processed"],
        progress["applied"],
        progress["failed"],
        progress["waiting"],
    ) == (3, 1, 2, 0)
    assert not WorkflowBatchAction.objects.exists()


def test_action_finishing_before_checkpoint_and_missed_signal_recovery(
    admin_client: APIClient,
    workflow: Workflow,
    mocker: MockerFixture,
    dispatch: Mock,
) -> None:
    workflow.actions.set(
        [
            WorkflowAction.objects.create(
                type=WorkflowAction.WorkflowActionType.APPLY_AI_SUGGESTIONS,
            ),
        ],
    )
    ids = [doc.pk for doc in DocumentFactory.create_batch(2)]
    task = queue(admin_client, workflow, ids)

    def publish(*, task_id: str, kwargs: dict[str, int]) -> None:
        if kwargs["document_id"] == ids[0]:
            task_postrun.send(sender=None, task_id=task_id, state=states.SUCCESS)

    mocker.patch(
        "documents.tasks.apply_ai_suggestions.apply_async",
        side_effect=publish,
    )
    batch = task.workflowbatch_set.get()
    batches.process_batch(task.pk, batch.pk)
    task.refresh_from_db()
    assert task.result_data
    assert task.result_data["progress"]["processed"] == 1
    result = mocker.patch.object(batches, "AsyncResult").return_value
    for state in (states.RETRY, states.SUCCESS):
        result.state = state
        task.workflowbatch_set.update(recover_at=timezone.now())
        batches.recover_workflows()
        task.refresh_from_db()
        if state == states.RETRY:
            assert task.result_data["progress"]["processed"] == 1
            assert not task.is_complete
    assert task.status == "success"
    assert task.result_data["progress"]["processed"] == 2
    dispatch.assert_not_called()


@pytest.mark.parametrize("command", ["resume", "cancel"])
def test_waiting_batch_does_not_redispatch_on_control(
    admin_client: APIClient,
    admin_user: User,
    workflow: Workflow,
    mocker: MockerFixture,
    dispatch: Mock,
    django_capture_on_commit_callbacks: DjangoCaptureOnCommitCallbacks,
    command: str,
) -> None:
    workflow.actions.set(
        [
            WorkflowAction.objects.create(
                type=WorkflowAction.WorkflowActionType.APPLY_AI_SUGGESTIONS,
            ),
        ],
    )
    ai = mocker.patch("documents.tasks.apply_ai_suggestions.apply_async")
    task = queue(
        admin_client,
        workflow,
        [doc.pk for doc in DocumentFactory.create_batch(2)],
    )
    batch = task.workflowbatch_set.get()
    batches.process_batch(task.pk, batch.pk)
    first, second = [call.kwargs["task_id"] for call in ai.call_args_list]
    with django_capture_on_commit_callbacks(execute=True):
        batches.control(task.pk, admin_user, "pause")
        task_postrun.send(sender=None, task_id=first, state=states.SUCCESS)
        task.refresh_from_db()
        assert task.result_data
        assert task.result_data["progress"]["state"] == "paused"
        assert task.result_data["progress"]["processed"] == 1
        batches.control(task.pk, admin_user, command)
        batches.process_batch(task.pk, batch.pk)
        task_postrun.send(sender=None, task_id=second, state=states.SUCCESS)
    task.refresh_from_db()
    assert task.status == ("success" if command == "resume" else "revoked")
    assert task.result_data["progress"]["processed"] == (
        2 if command == "resume" else 1
    )
    assert not WorkflowBatchAction.objects.exists()
    assert ai.call_count == 2
    dispatch.assert_not_called()


def test_pause_resume_and_cancel(
    admin_client: APIClient,
    admin_user: User,
    workflow: Workflow,
    mocker: MockerFixture,
    django_capture_on_commit_callbacks: DjangoCaptureOnCommitCallbacks,
) -> None:
    task = queue(
        admin_client,
        workflow,
        [doc.pk for doc in DocumentFactory.create_batch(3)],
    )
    batch = task.workflowbatch_set.get()
    url = f"/api/tasks/{task.pk}/workflow/"
    admin_client.force_authenticate(UserFactory(superuser=True))
    assert admin_client.get(url).status_code == 404
    assert (
        admin_client.post(url, {"action": "cancel"}, format="json").status_code == 404
    )
    admin_client.force_authenticate(admin_user)

    def pause_or_cancel(**kwargs: Any) -> bool:
        batches.control(
            task.pk,
            admin_user,
            "pause" if run.call_count == 1 else "cancel",
        )
        return True

    run = mocker.patch.object(batches, "run_workflows", side_effect=pause_or_cancel)
    mocker.patch.object(batches, "send_websocket_document_updated")
    batches.process_batch(task.pk, batch.pk)
    batches.process_batch(task.pk, batch.pk)
    assert run.call_count == 1
    for payload in ({"all": True}, {"tasks": [task.pk]}):
        response = admin_client.post("/api/tasks/acknowledge/", payload, format="json")
        assert response.status_code == 200
        task.refresh_from_db()
        assert not task.acknowledged
    assert (
        admin_client.post(url, {"action": "resume"}, format="json").status_code == 200
    )
    completion = mocker.patch.object(batches, "_send_bulk_operation_status")
    progress = mocker.patch.object(batches, "async_to_sync")
    with django_capture_on_commit_callbacks(execute=True):
        batches.process_batch(task.pk, batch.pk)
    completion.assert_called_once()
    event = progress.return_value.call_args.args[1]["data"]["progress"]
    assert (event["state"], event["processed"]) == ("cancelled", 2)
    task.refresh_from_db()
    assert task.status == "revoked"
    assert task.result_data
    assert task.result_data["progress"]["processed"] == 2
    assert [
        call.kwargs["document"].pk for call in run.call_args_list
    ] == batch.document_ids[:2]
    assert not task.workflowbatch_set.exists()
    assert (
        admin_client.post(url, {"action": "resume"}, format="json").status_code == 400
    )


def test_interrupted_publication_keeps_confirmed_actions_pending(
    admin_client: APIClient,
    workflow: Workflow,
    mocker: MockerFixture,
    dispatch: Mock,
    django_capture_on_commit_callbacks: DjangoCaptureOnCommitCallbacks,
) -> None:
    ids = [doc.pk for doc in DocumentFactory.create_batch(2)]
    task = queue(admin_client, workflow, ids)
    batch = task.workflowbatch_set.get()
    claim = batches._claim(task.pk, batch.pk)
    assert claim
    batch = claim[0]
    assert batches._begin_document(batch)
    # A crash after reserving the second ID leaves only the first publish confirmed.
    child = mocker.Mock()
    batches._dispatch(batch, child, {})
    first = child.apply_async.call_args.kwargs["task_id"]
    WorkflowBatchAction.objects.create(
        batch=batch,
        position=0,
        task_id="workflow-action-unconfirmed",
        dispatch_confirmed=False,
    )
    mocker.patch.object(batches, "AsyncResult").return_value.state = states.PENDING
    task.workflowbatch_set.update(recover_at=timezone.now())
    with django_capture_on_commit_callbacks(execute=True):
        batches.recover_workflows()
    dispatch.assert_called_once_with(task.pk, batch.pk)
    batches.process_batch(task.pk, batch.pk)
    task.refresh_from_db()
    assert task.result_data
    assert task.result_data["progress"]["waiting"] == 1
    assert task.result_data["progress"]["processed"] == 1
    task.workflowbatch_set.update(recover_at=timezone.now())
    batches.recover_workflows()
    task.refresh_from_db()
    assert not task.is_complete
    task_postrun.send(sender=None, task_id=first, state=states.SUCCESS)
    task.refresh_from_db()
    assert task.result_data["progress"]["state"] == "completed_with_errors"
    failure = task.workflowfailure_set.get()
    assert failure.document_id == ids[0]
    assert "dispatch was not confirmed" in failure.message
    child.apply_async.assert_called_once()


def test_recovery_isolates_redis_errors_and_respects_retry_evidence(
    admin_client: APIClient,
    workflow: Workflow,
    mocker: MockerFixture,
    dispatch: Mock,
    django_capture_on_commit_callbacks: DjangoCaptureOnCommitCallbacks,
) -> None:
    ids = [doc.pk for doc in DocumentFactory.create_batch(2)]
    task = queue(admin_client, workflow, ids)
    other = queue(admin_client, workflow, ids)
    claim = batches._claim(task.pk, task.workflowbatch_set.get().pk)
    assert claim
    batch = claim[0]
    assert batches._begin_document(batch)
    action = WorkflowBatchAction.objects.create(
        batch=batch,
        position=0,
        task_id="workflow-action-retrying",
        dispatch_confirmed=False,
    )
    result = mocker.patch.object(batches, "AsyncResult")
    result.side_effect = RedisError("backend unavailable")
    WorkflowBatch.objects.update(recover_at=timezone.now())
    with django_capture_on_commit_callbacks(execute=True):
        batches.recover_workflows()
    dispatch.assert_called_once_with(other.pk, other.workflowbatch_set.get().pk)
    batch.refresh_from_db()
    assert batch.in_flight
    result.side_effect = None
    result.return_value.state = states.RETRY
    batches.recover_workflows()
    action.refresh_from_db()
    assert action.dispatch_confirmed
    assert not action.finished
    assert not task.workflowfailure_set.exists()


def test_failed_recheck_still_recovers_previous_child(
    admin_client: APIClient,
    workflow: Workflow,
    mocker: MockerFixture,
    dispatch: Mock,
) -> None:
    task = queue(
        admin_client,
        workflow,
        [doc.pk for doc in DocumentFactory.create_batch(2)],
    )
    claim = batches._claim(task.pk, task.workflowbatch_set.get().pk)
    assert claim
    batch = claim[0]
    assert batches._begin_document(batch)
    batches._dispatch(batch, mocker.Mock(), {})
    batches._checkpoint(batch, "applied", "", release=True, notify=False)
    mocker.patch.object(
        batches,
        "has_document_operation_permissions",
        return_value=False,
    )
    batches.process_batch(task.pk, batch.pk)
    task.refresh_from_db()
    assert task.status == "failure"
    failed_at = task.date_done
    batch.refresh_from_db()
    assert batch.recover_at is not None
    task.workflowbatch_set.update(recover_at=timezone.now())
    mocker.patch.object(batches, "AsyncResult").return_value.state = states.SUCCESS
    batches.recover_workflows()
    task.refresh_from_db()
    assert task.result_data
    assert task.result_data["progress"]["waiting"] == 0
    assert task.result_data["progress"]["processed"] == 1
    assert task.status == "failure"
    assert task.date_done == failed_at
    assert task.workflowbatch_set.get().recover_at is None
    dispatch.assert_not_called()


def test_recovery_does_not_replay_uncertain_actions(
    admin_client: APIClient,
    workflow: Workflow,
    mocker: MockerFixture,
    dispatch: Mock,
    django_capture_on_commit_callbacks: DjangoCaptureOnCommitCallbacks,
) -> None:
    ids = [doc.pk for doc in DocumentFactory.create_batch(3)]
    task = queue(admin_client, workflow, ids)
    batch = task.workflowbatch_set.get()
    run = mocker.patch.object(
        batches,
        "run_workflows",
        side_effect=[True, SystemExit, True],
    )
    with pytest.raises(SystemExit):
        batches.process_batch(task.pk, batch.pk)
    batches.process_batch(task.pk, batch.pk)
    assert run.call_count == 2
    task.workflowbatch_set.update(recover_at=timezone.now())
    with django_capture_on_commit_callbacks(execute=True):
        batches.recover_workflows()
        batches.recover_workflows()
    dispatch.assert_called_once_with(task.pk, batch.pk)
    batches.process_batch(task.pk, batch.pk)
    task.refresh_from_db()
    assert task.result_data
    assert task.result_data["progress"]["processed"] == 3
    assert task.workflowfailure_set.get().document_id == ids[1]
    assert [call.kwargs["document"].pk for call in run.call_args_list] == ids


def test_recovery_between_documents_preserves_next_document_and_elapsed_time(
    admin_client: APIClient,
    workflow: Workflow,
    mocker: MockerFixture,
    dispatch: Mock,
    django_capture_on_commit_callbacks: DjangoCaptureOnCommitCallbacks,
) -> None:
    ids = [doc.pk for doc in DocumentFactory.create_batch(2)]
    task = queue(admin_client, workflow, ids)
    batch = task.workflowbatch_set.get()
    run = mocker.patch.object(batches, "run_workflows", return_value=True)
    original = batches._begin_document
    begin = mocker.patch.object(batches, "_begin_document")

    def interrupt_before_second(current: WorkflowBatch) -> bool:
        if current.position:
            raise SystemExit
        return original(current)

    begin.side_effect = interrupt_before_second
    with pytest.raises(SystemExit):
        batches.process_batch(task.pk, batch.pk)
    mocker.stop(begin)
    task.refresh_from_db()
    assert task.result_data
    elapsed = task.result_data["progress"]["elapsed_seconds"]
    task.result_data["progress"]["updated_at"] = (
        timezone.now() - timedelta(hours=1)
    ).isoformat()
    task.save(update_fields=["result_data"])
    task.workflowbatch_set.update(recover_at=timezone.now())
    with django_capture_on_commit_callbacks(execute=True):
        batches.recover_workflows()
    dispatch.assert_called_once_with(task.pk, batch.pk)
    task.refresh_from_db()
    assert task.result_data["progress"]["elapsed_seconds"] == elapsed
    batches.process_batch(task.pk, batch.pk)
    assert [call.kwargs["document"].pk for call in run.call_args_list] == ids
    assert not task.workflowfailure_set.exists()


def test_bad_recovery_does_not_block_another_run(
    admin_client: APIClient,
    workflow: Workflow,
    dispatch: Mock,
    django_capture_on_commit_callbacks: DjangoCaptureOnCommitCallbacks,
) -> None:
    ids = [doc.pk for doc in DocumentFactory.create_batch(2)]
    broken = queue(admin_client, workflow, ids)
    healthy = queue(admin_client, workflow, ids)
    broken.result_data = {}
    broken.save(update_fields=["result_data"])
    WorkflowBatch.objects.update(recover_at=timezone.now())
    with django_capture_on_commit_callbacks(execute=True):
        batches.recover_workflows()
    dispatch.assert_called_once_with(healthy.pk, healthy.workflowbatch_set.get().pk)


def test_large_selection_only_publishes_head(
    admin_user: User,
    workflow: Workflow,
    dispatch: Mock,
    django_capture_on_commit_callbacks: DjangoCaptureOnCommitCallbacks,
) -> None:
    with django_capture_on_commit_callbacks(execute=True):
        task_id = batches.enqueue(
            admin_user,
            list(range(1, 400_001)),
            {"workflow": workflow.pk, "filter_documents": False},
            "web_ui",
        )
    task = PaperlessTask.objects.get(task_id=task_id)
    assert task.input_data["document_count"] == 400_000
    assert WorkflowBatch.objects.filter(task=task).count() == 800
    dispatch.assert_called_once_with(task.pk, task.workflowbatch_set.earliest("pk").pk)
    workflow.enabled = False
    workflow.save()
    batches.process_batch(*dispatch.call_args.args)
    task.refresh_from_db()
    assert task.result_data
    assert task.result_data["progress"]["state"] == "failed"
    assert task.result_data["progress"]["processed"] == 0
