from __future__ import annotations

from typing import TYPE_CHECKING
from typing import Any

import pytest
from django.utils import timezone

from documents import workflow_batches as batches
from documents.models import PaperlessTask
from documents.models import Tag
from documents.models import Workflow
from documents.models import WorkflowAction
from documents.models import WorkflowBatch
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
        side_effect=[True, ValueError("bad input"), True, True],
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
    send = mocker.patch("documents.signals.handlers.async_to_sync")
    mocker.patch.object(batches, "async_to_sync")
    with django_capture_on_commit_callbacks(execute=True):
        batches.process_batch(task.pk, task.workflowbatch_set.get().pk)
    assert send.return_value.call_args.args[1]["data"]["attempt"] == 2
    task.refresh_from_db()
    assert task.status == "success"
    assert task.result_data["progress"]["applied"] == 3
    assert not task.workflowfailure_set.exists()
    assert [call.kwargs["document"].pk for call in run.call_args_list] == [*ids, ids[1]]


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
