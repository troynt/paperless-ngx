import hmac
import os
import pickle
import subprocess
import sys
from collections.abc import Callable
from hashlib import sha256
from pathlib import Path

import pytest
from celery.beat import ScheduleEntry
from celery.beat import Service
from django.db import OperationalError
from django.test import override_settings
from pytest_mock import MockerFixture

from documents.models import PendingIndexUpdate
from documents.models import Tag
from documents.models import Workflow
from documents.models import WorkflowTrigger
from paperless.celery import app
from paperless.celery import signed_pickle_dumps
from paperless.celery import signed_pickle_loads
from paperless.models import ApplicationConfiguration
from paperless.signed_pickle import HMAC_SIZE
from paperless.signed_pickle import compute_signature
from paperless.signed_pickle import verify_signed
from paperless_mail.models import MailAccount
from paperless_mail.models import MailRule


def test_tasks_registered_without_system_checks() -> None:
    # Use a fresh interpreter: Django checks and other tests can import views,
    # hiding tasks that the worker would otherwise never register.
    result = subprocess.run(
        [
            sys.executable,
            "-c",
            """
import sys

from paperless.celery import app

app.loader.import_default_modules()
expected = {
    "documents.workflow_batches.process_batch",
    "documents.workflow_batches.recover_workflows",
    "documents.bulk_edit.delete",
    "documents.bulk_edit.restore_archive_serial_numbers_task",
    "documents.signals.handlers.process_cf_select_update",
    "documents.workflows.webhooks.send_webhook",
    "paperless_mail.mail.apply_mail_action",
    "paperless_mail.mail.error_callback",
}
missing = expected - set(app.tasks)
assert not missing, f"Unregistered tasks: {sorted(missing)}"
assert "paperless.urls" not in sys.modules
""",
        ],
        env={**os.environ, "CELERY_SKIP_CHECKS": "1"},
        cwd=Path(__file__).resolve().parents[2],
        capture_output=True,
        text=True,
        timeout=60,
        check=False,
    )
    assert result.returncode == 0, result.stdout + result.stderr


@pytest.mark.django_db(transaction=True)
class TestScheduledDispatch:
    @pytest.fixture
    def dispatch(self, mocker: MockerFixture) -> Callable[[str], bool]:
        service = Service(app=app, scheduler_cls=app.conf.beat_scheduler)
        scheduler = service.get_scheduler(lazy=True)
        publish = mocker.patch.object(scheduler, "apply_async")

        def run(name: str) -> bool:
            publish.reset_mock()
            entry = ScheduleEntry(name=name, app=app, **app.conf.beat_schedule[name])
            scheduler.apply_entry(entry)
            return publish.called

        return run

    def test_recovers_pending_search_updates(
        self,
        dispatch: Callable[[str], bool],
    ) -> None:
        name = "Recover pending search updates"
        assert not dispatch(name)
        PendingIndexUpdate.objects.create(document_id=1)
        assert dispatch(name)

    def test_mail_tracks_enabled_rules_without_restart(
        self,
        dispatch: Callable[[str], bool],
    ) -> None:
        name = "Check all e-mail accounts"
        assert not dispatch(name)
        account = MailAccount.objects.create(name="Inbox")
        assert not dispatch(name)
        rule = MailRule.objects.create(account=account, name="Invoices")
        assert dispatch(name)
        rule.enabled = False
        rule.save()
        assert not dispatch(name)

    def test_only_enabled_scheduled_workflows(
        self,
        dispatch: Callable[[str], bool],
    ) -> None:
        name = "Check and run scheduled workflows"
        workflow = Workflow.objects.create(name="Reminders")
        workflow.triggers.create(type=WorkflowTrigger.WorkflowTriggerType.MANUAL)
        assert not dispatch(name)
        workflow.triggers.create(type=WorkflowTrigger.WorkflowTriggerType.SCHEDULED)
        assert dispatch(name)
        workflow.enabled = False
        workflow.save()
        assert not dispatch(name)

    def test_classifier_training_and_cleanup(
        self,
        dispatch: Callable[[str], bool],
        tmp_path: Path,
    ) -> None:
        name = "Train the classifier"
        model = tmp_path / "model"
        with override_settings(MODEL_FILE=model):
            assert not dispatch(name)
            model.touch()
            assert dispatch(name)
            model.unlink()
            Tag.objects.create(name="Auto", matching_algorithm=Tag.MATCH_AUTO)
            assert dispatch(name)

    @override_settings(AI_ENABLED=True, LLM_EMBEDDING_BACKEND=None)
    def test_llm_index_requires_ai_and_embeddings(
        self,
        dispatch: Callable[[str], bool],
    ) -> None:
        name = "Rebuild LLM index"
        assert not dispatch(name)
        ApplicationConfiguration.objects.update(llm_embedding_backend="ollama")
        assert dispatch(name)
        ApplicationConfiguration.objects.update(ai_enabled=False)
        assert not dispatch(name)

    def test_dispatch_defers_to_worker_on_db_error(
        self,
        dispatch: Callable[[str], bool],
        mocker: MockerFixture,
    ) -> None:
        mocker.patch.object(MailRule.objects, "filter", side_effect=OperationalError)
        assert dispatch("Check all e-mail accounts")
        assert dispatch("Perform sanity check")


class TestSignedPickleSerializer:
    def test_roundtrip_simple_types(self) -> None:
        """Signed pickle can round-trip basic JSON-like types."""
        for obj in [42, "hello", [1, 2, 3], {"key": "value"}, None, True]:
            assert signed_pickle_loads(signed_pickle_dumps(obj)) == obj

    def test_roundtrip_complex_types(self) -> None:
        """Signed pickle can round-trip types that JSON cannot."""

        obj = {"path": Path("/tmp/test"), "data": {1, 2, 3}}
        result = signed_pickle_loads(signed_pickle_dumps(obj))
        assert result["path"] == Path("/tmp/test")
        assert result["data"] == {1, 2, 3}

    def test_tampered_data_rejected(self) -> None:
        """Flipping a byte in the data portion causes HMAC failure."""
        payload = signed_pickle_dumps({"task": "test"})
        tampered = bytearray(payload)
        tampered[-1] ^= 0xFF
        with pytest.raises(ValueError, match="HMAC verification failed"):
            signed_pickle_loads(bytes(tampered))

    def test_tampered_signature_rejected(self) -> None:
        """Flipping a byte in the signature portion causes HMAC failure."""
        payload = signed_pickle_dumps({"task": "test"})
        tampered = bytearray(payload)
        tampered[0] ^= 0xFF
        with pytest.raises(ValueError, match="HMAC verification failed"):
            signed_pickle_loads(bytes(tampered))

    def test_verified_data_is_a_view_not_a_copy(self) -> None:
        """Verified data is a view of the payload, so large payloads aren't copied."""
        data = b"x" * 1024
        payload = compute_signature(data) + data
        verified = verify_signed(payload)
        assert verified.obj is payload
        assert bytes(verified) == data

    def test_truncated_payload_rejected(self) -> None:
        """A payload shorter than HMAC_SIZE is rejected."""
        with pytest.raises(ValueError, match="too short"):
            signed_pickle_loads(b"\x00" * (HMAC_SIZE - 1))

    def test_empty_payload_rejected(self) -> None:
        with pytest.raises(ValueError, match="too short"):
            signed_pickle_loads(b"")

    @override_settings(SECRET_KEY="different-secret-key")
    def test_wrong_secret_key_rejected(self) -> None:
        """A message signed with one key cannot be loaded with another."""
        original_key = b"test-secret-key-do-not-use-in-production"
        obj = {"task": "test"}
        data = pickle.dumps(obj, protocol=pickle.HIGHEST_PROTOCOL)
        signature = hmac.new(original_key, data, sha256).digest()
        payload = signature + data
        with pytest.raises(ValueError, match="HMAC verification failed"):
            signed_pickle_loads(payload)

    def test_forged_pickle_rejected(self) -> None:
        """A raw pickle payload (no signature) is rejected."""
        raw_pickle = pickle.dumps({"task": "test"})
        # Raw pickle won't have a valid HMAC prefix
        with pytest.raises(ValueError, match="HMAC verification failed"):
            signed_pickle_loads(b"\x00" * HMAC_SIZE + raw_pickle)
