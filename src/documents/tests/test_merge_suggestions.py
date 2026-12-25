from datetime import timedelta
from unittest import mock

import pytest
from django.test import override_settings
from django.utils import timezone
from kombu.exceptions import OperationalError
from rest_framework.test import APITestCase

from documents.merge_suggestions import DuplicatePairs
from documents.merge_suggestions import local_matches
from documents.models import Correspondent
from documents.models import DocumentType
from documents.models import MetadataMergeQueue
from documents.models import PaperlessTask
from documents.models import Tag
from documents.signals.handlers import before_task_publish_handler
from documents.signals.handlers import task_postrun_handler
from documents.signals.handlers import task_prerun_handler
from documents.signals.handlers import task_revoked_handler
from documents.tasks import scan_merge_suggestions
from paperless_ai.exceptions import LLMProviderError
from paperless_testing.factories import UserFactory
from paperless_testing.permissions import grant_global


@pytest.mark.parametrize(
    ("first", "second", "tag_match", "correspondent_match"),
    [
        ("Acme", " ACME ", "exact", "exact"),
        ("Smith", "Smyith", None, None),
        ("Taylor", "Talyor", "spelling", "spelling"),
        ("Morgan", "Mogran", "spelling", "spelling"),
        ("John Smith", "Josh Smith", None, None),
        ("North Coast", "South Coast", None, None),
        ("North Valley", "South Valley", "spelling", None),
        ("Taylor Morgan", "Talyor Mogran", "spelling", None),
        ("Invoice 2024", "Invoice 2025", None, None),
        ("Policy", "Policies", "plural", None),
    ],
)
def test_local_spelling_limits(first, second, tag_match, correspondent_match):
    items = [Tag(pk=1, name=first), Tag(pk=2, name=second)]
    for correspondents, expected in ((False, tag_match), (True, correspondent_match)):
        matches = list(local_matches(items, correspondents=correspondents))
        assert matches == ([(1, 2, expected)] if expected else [])


class TestMergeSuggestions(APITestCase):
    def setUp(self):
        self.user = UserFactory()
        for kind in ("tag", "documenttype", "correspondent"):
            grant_global(self.user, f"view_{kind}", f"change_{kind}", f"delete_{kind}")
        self.client.force_authenticate(user=self.user)

    def scan(self, resource="tags", **data):
        with (
            mock.patch("documents.merge_suggestions.db_connection_released"),
            mock.patch.object(
                scan_merge_suggestions,
                "apply_async",
                side_effect=lambda *, kwargs, **options: scan_merge_suggestions.run(
                    **kwargs,
                ),
            ),
            self.captureOnCommitCallbacks(execute=True),
        ):
            response = self.client.post(
                f"/api/{resource}/scan_duplicates/",
                data,
                format="json",
            )
            assert response.status_code == 202
        return self.client.get(f"/api/{resource}/merge_suggestions/").json()

    def enqueue_scan(self):
        with (
            mock.patch.object(scan_merge_suggestions, "apply_async") as publish,
            self.captureOnCommitCallbacks(execute=True),
        ):
            response = self.client.post(
                "/api/tags/scan_duplicates/",
                {"from_webui": True},
                format="json",
            )
        assert response.status_code == 202
        options = publish.call_args.kwargs
        task_id = response.json()["task_id"]
        assert options["task_id"] == task_id
        task = PaperlessTask.objects.get(task_id=task_id)
        before_task_publish_handler(
            headers={
                "task": scan_merge_suggestions.name,
                "id": task_id,
            },
            body=((), options["kwargs"], {}),
        )
        return task, options["kwargs"]

    def test_broker_failure_records_failed_scan_and_allows_retry(self):
        with (
            mock.patch.object(
                scan_merge_suggestions,
                "apply_async",
                side_effect=OperationalError("offline"),
            ),
            self.assertRaises(OperationalError),
            self.captureOnCommitCallbacks(execute=True),
        ):
            self.client.post("/api/tags/scan_duplicates/", {}, format="json")
        task = PaperlessTask.objects.get(owner=self.user)
        assert task.status == PaperlessTask.Status.FAILURE
        assert task.date_done is not None
        assert MetadataMergeQueue.objects.get().status == "failed"
        self.enqueue_scan()

    @mock.patch("documents.signals.handlers.get_channel_layer")
    def test_scan_is_tracked_and_notifies_only_the_initiator(self, layer):
        send = layer.return_value.group_send = mock.AsyncMock()
        Tag.objects.create(name="Contract")
        Tag.objects.create(name="Contracts")
        task, kwargs = self.enqueue_scan()
        assert task.owner == self.user
        assert task.task_type == PaperlessTask.TaskType.SCAN_DUPLICATES
        assert task.status == PaperlessTask.Status.PENDING
        assert task.trigger_source == PaperlessTask.TriggerSource.WEB_UI
        task_prerun_handler(task=scan_merge_suggestions, task_id=task.task_id)
        task.refresh_from_db()
        assert task.status == PaperlessTask.Status.STARTED
        result = scan_merge_suggestions.run(**kwargs)
        task_postrun_handler(
            task=scan_merge_suggestions,
            task_id=task.task_id,
            retval=result,
            state="SUCCESS",
        )
        # Celery can redeliver a task after the queue has already been saved.
        task_prerun_handler(task=scan_merge_suggestions, task_id=task.task_id)
        task_postrun_handler(
            task=scan_merge_suggestions,
            task_id=task.task_id,
            retval=scan_merge_suggestions.run(**kwargs),
            state="SUCCESS",
        )
        task.refresh_from_db()
        assert task.status == PaperlessTask.Status.SUCCESS
        assert task.result_data == {"suggestion_count": 1, "ai_failed": False}
        send.assert_awaited_once_with(
            f"bulk_operations_{self.user.pk}",
            {
                "type": "bulk_operation_status",
                "data": {
                    "task_id": task.task_id,
                    "status": "success",
                    "operation": "scan_duplicates",
                    "kind": "tag",
                    "suggestion_count": 1,
                    "ai_failed": False,
                    "error": "",
                },
            },
        )

    @mock.patch("documents.signals.handlers.get_channel_layer")
    def test_revoked_scan_releases_queue_without_affecting_replacement(self, layer):
        send = layer.return_value.group_send = mock.AsyncMock()
        task, _kwargs = self.enqueue_scan()
        request = mock.Mock(id=task.task_id)
        task_revoked_handler(sender=scan_merge_suggestions, request=request)
        assert send.await_args.args[1]["data"]["status"] == "revoked"
        assert MetadataMergeQueue.objects.get().status == "failed"
        self.enqueue_scan()
        task_revoked_handler(sender=scan_merge_suggestions, request=request)
        assert MetadataMergeQueue.objects.get().running
        send.assert_awaited_once()

    def test_review_and_merge_with_existing_synonym_semantics(self):
        a = Tag.objects.create(name="Policy")
        b = Tag.objects.create(name="Policies")
        Tag.objects.create(name="PolicY", owner=self.user)
        Tag.objects.create(name="Private", owner=UserFactory())
        (suggestion,) = self.scan()["results"]
        assert suggestion["reason"] == "plural"
        assert Tag.objects.count() == 4
        payload = {"selected_ids": [a.pk, b.pk], "suggestion_key": suggestion["key"]}
        url = f"/api/tags/{a.pk}/merge/"
        self.client.force_authenticate(user=UserFactory(superuser=True))
        assert self.client.get("/api/tags/merge_suggestions/").json()["results"] == []
        assert self.client.post(url, payload, format="json").status_code == 400
        self.client.force_authenticate(user=self.user)
        assert self.client.post(url, payload, format="json").status_code == 204
        assert Tag.resolve(b.pk) == a
        assert self.client.get("/api/tags/merge_suggestions/").json()["results"] == []

    def test_dismissal_and_stale_names(self):
        a = Tag.objects.create(name="Invoice")
        b = Tag.objects.create(name="Invoicc")
        (suggestion,) = self.scan()["results"]
        assert suggestion["reason"] == "spelling"
        response = self.client.post(
            "/api/tags/dismiss_merge_suggestion/",
            {"key": suggestion["key"]},
        )
        assert response.status_code == 204
        assert self.scan()["results"] == []
        b.name = "Invoices"
        b.save()
        (new,) = self.scan()["results"]
        b.name = "Unrelated"
        b.save()
        assert self.client.get("/api/tags/merge_suggestions/").json()["results"] == []
        response = self.client.post(
            f"/api/tags/{a.pk}/merge/",
            {"selected_ids": [a.pk, b.pk], "suggestion_key": new["key"]},
            format="json",
        )
        assert response.status_code == 400
        assert Tag.objects.count() == 2

    def test_correspondents_skip_plural_edits(self):
        for name in ("Taylor", "Taylors", "Acme Corp", "Acme Corb"):
            Correspondent.objects.create(name=name)
        (suggestion,) = self.scan("correspondents")["results"]
        assert {item["name"] for item in suggestion["items"]} == {
            "Acme Corp",
            "Acme Corb",
        }

    @mock.patch("documents.merge_suggestions.scan")
    def test_expired_scan_cannot_start_or_publish(self, scan):
        started = timezone.now()
        queue = MetadataMergeQueue.objects.create(
            user=self.user,
            kind="tag",
            started=started,
            status="running",
            suggestions={"previous": [1, 2, "plural"]},
        )
        expired = started + timedelta(hours=2)
        with mock.patch("django.utils.timezone.now", return_value=expired):
            scan_merge_suggestions.run(queue.pk, started.isoformat(), use_ai=True)
        scan.assert_not_called()
        scan.return_value = ({}, "complete")
        with mock.patch("django.utils.timezone.now", side_effect=[started, expired]):
            scan_merge_suggestions.run(queue.pk, started.isoformat())
        scan.assert_called_once()
        queue.refresh_from_db()
        assert "previous" in queue.suggestions

    @override_settings(AI_ENABLED=True)
    @mock.patch("documents.merge_suggestions.AIClient")
    def test_ai_rechecks_ownership_and_enabled_state_between_batches(self, client):
        Tag.objects.bulk_create([Tag(name=f"Item {n:03}") for n in range(66)])
        other = UserFactory()
        query = client.return_value.structured_query

        def transfer(*args):
            Tag.objects.filter(name="Item 065").update(owner=other)
            return DuplicatePairs(pairs=[])

        query.side_effect = transfer
        assert self.scan(use_ai=True)["status"] == "complete"
        query.assert_called_once()
        Tag.objects.filter(name="Item 065").update(owner=None)
        query.reset_mock()
        with self.settings(AI_ENABLED=True):

            def disable(*args):
                from django.conf import settings

                settings.AI_ENABLED = False
                return DuplicatePairs(pairs=[])

            query.side_effect = disable
            assert self.scan(use_ai=True)["status"] == "ai_failed"
        query.assert_called_once()

    @override_settings(AI_ENABLED=True)
    @mock.patch("documents.merge_suggestions.AIClient")
    def test_provider_failure_keeps_local_results(self, client):
        Tag.objects.create(name="Bill")
        Tag.objects.create(name="Bills")
        client.return_value.structured_query.side_effect = LLMProviderError
        queue = self.scan(use_ai=True)
        assert queue["status"] == "ai_failed"
        assert [pair["reason"] for pair in queue["results"]] == ["plural"]

    @override_settings(AI_ENABLED=True)
    @mock.patch("documents.merge_suggestions.AIClient")
    def test_ai_is_per_scan_and_only_accepts_in_batch_pairs(self, client):
        for name in ("Receipt", "Proof of payment"):
            DocumentType.objects.create(name=name)
        DocumentType.objects.create(name="Not mine", owner=UserFactory())
        query = client.return_value.structured_query
        query.return_value = DuplicatePairs(
            pairs=[
                {"first": 0, "second": 1},
                {"first": 1, "second": 0},
                {"first": 0, "second": 0},
                {"first": 1, "second": 42},
            ],
        )
        assert self.scan("document_types")["results"] == []
        client.assert_not_called()
        (suggestion,) = self.scan("document_types", use_ai=True)["results"]
        assert suggestion["reason"] == "ai"
        assert "Not mine" not in query.call_args.args[0]
        assert self.scan("document_types")["results"] == []
        query.assert_called_once()

    @override_settings(AI_ENABLED=False)
    @mock.patch("documents.merge_suggestions.AIClient")
    def test_ai_disabled_and_permissions(self, client):
        url = "/api/tags/scan_duplicates/"
        assert self.client.post(url, {"use_ai": True}, format="json").status_code == 400
        with (
            self.settings(AI_ENABLED=True),
            mock.patch.object(scan_merge_suggestions, "apply_async") as publish,
            self.captureOnCommitCallbacks(execute=True),
        ):
            assert (
                self.client.post(url, {"use_ai": True}, format="json").status_code
                == 202
            )
        assert self.client.post(url, {}, format="json").status_code == 400
        result = scan_merge_suggestions.run(**publish.call_args.kwargs["kwargs"])
        assert result == {"suggestion_count": 0, "ai_failed": True}
        client.assert_not_called()
        assert (
            self.client.get("/api/tags/merge_suggestions/").json()["status"]
            == "ai_failed"
        )
        self.client.force_authenticate(user=UserFactory())
        assert self.client.post(url, {}, format="json").status_code == 403
        assert self.client.get("/api/tags/merge_suggestions/").status_code == 403
