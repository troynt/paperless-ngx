"""Tests for search index lock backoff, retry logic, and self-healing deferred tasks."""

from __future__ import annotations

from datetime import timedelta
from time import monotonic
from typing import TYPE_CHECKING
from unittest.mock import ANY

import filelock
import pytest
from django.conf import settings
from django.core.cache import cache
from django.core.cache.backends.redis import RedisCache
from django.db import transaction
from django.utils import timezone
from redis.exceptions import LockNotOwnedError
from redis.exceptions import RedisError

from documents.models import Document
from documents.models import PendingIndexUpdate
from documents.search import get_backend
from documents.search import reset_backend
from documents.search._backend import _LOCK_BACKOFF_CAP
from documents.search._backend import _LOCK_RETRY_ATTEMPTS
from documents.search._backend import _LOCK_TIMEOUT_SECONDS
from documents.search._backend import DocumentConversionError
from documents.search._backend import SearchIndexLockError
from documents.search._backend import TantivyBackend
from documents.search._backend import WriteBatch
from documents.search._schema import index_lock_path
from documents.search.queue import _WAKE_KEY
from documents.search.queue import _redis_client
from documents.search.queue import queue_index_updates
from documents.tasks import drain_search_index
from documents.tasks import index_document
from documents.tasks import remove_document_from_index
from paperless_testing.factories import DocumentFactory
from paperless_testing.factories import UserFactory

if TYPE_CHECKING:
    from collections.abc import Generator
    from pathlib import Path

    from pytest_mock import MockerFixture

pytestmark = pytest.mark.search


@pytest.fixture
def disk_backend(tmp_path: Path) -> Generator[TantivyBackend, None, None]:
    """On-disk TantivyBackend so the file-lock code path is exercised."""
    b = TantivyBackend(path=tmp_path)
    b.open()
    try:
        yield b
    finally:
        b.close()


class TestWriteBatchLockRetry:
    """Test WriteBatch retry loop with backoff + full jitter."""

    @pytest.mark.django_db
    def test_lock_retries_then_succeeds(
        self,
        disk_backend: TantivyBackend,
        mocker: MockerFixture,
    ) -> None:
        """Timeout on first 3 attempts then success on 4th — document must be indexed."""
        doc = DocumentFactory()

        acquire_calls = 0

        def flaky_acquire(timeout: float) -> None:
            nonlocal acquire_calls
            acquire_calls += 1
            # Raise Timeout for first _LOCK_RETRY_ATTEMPTS - 1 calls, succeed on last
            if acquire_calls < _LOCK_RETRY_ATTEMPTS:
                raise filelock.Timeout("")

        sleep_values: list[float] = []

        mocker.patch(
            "documents.search._backend.filelock.FileLock.acquire",
            side_effect=flaky_acquire,
        )
        mock_sleep = mocker.patch(
            "documents.search._backend.time.sleep",
            side_effect=lambda s: sleep_values.append(s),
        )

        # Should not raise — 4th attempt succeeds
        with disk_backend.batch_update(lock_timeout=_LOCK_TIMEOUT_SECONDS) as batch:
            batch.add_or_update(doc)

        # sleep called exactly _LOCK_RETRY_ATTEMPTS - 1 times (once per failed attempt)
        assert mock_sleep.call_count == _LOCK_RETRY_ATTEMPTS - 1

        # All sleep values must be in [0, _LOCK_BACKOFF_CAP]
        for s in sleep_values:
            assert 0 <= s <= _LOCK_BACKOFF_CAP, (
                f"Sleep value {s} outside [0, {_LOCK_BACKOFF_CAP}]"
            )

    def test_lock_exhaustion_raises_search_index_lock_error(
        self,
        disk_backend: TantivyBackend,
        mocker: MockerFixture,
    ) -> None:
        """All acquire attempts raise Timeout — WriteBatch must raise SearchIndexLockError."""
        mocker.patch(
            "documents.search._backend.filelock.FileLock.acquire",
            side_effect=filelock.Timeout(""),
        )
        mocker.patch("documents.search._backend.time.sleep")

        with pytest.raises(SearchIndexLockError):
            with disk_backend.batch_update(lock_timeout=_LOCK_TIMEOUT_SECONDS):
                pass

    def test_jitter_values_in_range(
        self,
        disk_backend: TantivyBackend,
        mocker: MockerFixture,
    ) -> None:
        """Sleep values must always lie in [0, _LOCK_BACKOFF_CAP] across many samples."""
        mocker.patch(
            "documents.search._backend.filelock.FileLock.acquire",
            side_effect=filelock.Timeout(""),
        )
        sleep_values: list[float] = []
        mocker.patch(
            "documents.search._backend.time.sleep",
            side_effect=lambda s: sleep_values.append(s),
        )
        for _ in range(50):
            sleep_values.clear()
            with pytest.raises(SearchIndexLockError):
                with disk_backend.batch_update(lock_timeout=_LOCK_TIMEOUT_SECONDS):
                    pass

            for s in sleep_values:
                assert 0 <= s <= _LOCK_BACKOFF_CAP, (
                    f"Jitter {s} exceeds cap {_LOCK_BACKOFF_CAP}"
                )


class TestAddOrUpdateDeferredScheduling:
    """Test that add_or_update() and remove() defer to Celery on lock exhaustion."""

    @pytest.mark.django_db
    def test_lock_exhaustion_schedules_deferred_task(
        self,
        disk_backend: TantivyBackend,
        mocker: MockerFixture,
    ) -> None:
        """Lock exhaustion in add_or_update must schedule index_document task, not raise."""
        doc = DocumentFactory()

        mocker.patch(
            "documents.search._backend.filelock.FileLock.acquire",
            side_effect=filelock.Timeout(""),
        )
        mocker.patch("documents.search._backend.time.sleep")
        mock_apply = mocker.patch("documents.tasks.index_document.apply_async")

        # Must NOT raise
        disk_backend.add_or_update(doc)

        mock_apply.assert_called_once_with(args=[doc.pk], countdown=60)

    def test_remove_exhaustion_schedules_deferred_task(
        self,
        disk_backend: TantivyBackend,
        mocker: MockerFixture,
    ) -> None:
        """Lock exhaustion in remove() must schedule remove_document_from_index task, not raise."""
        doc_id = 503

        mocker.patch(
            "documents.search._backend.filelock.FileLock.acquire",
            side_effect=filelock.Timeout(""),
        )
        mocker.patch("documents.search._backend.time.sleep")
        mock_apply = mocker.patch(
            "documents.tasks.remove_document_from_index.apply_async",
        )

        # Must NOT raise
        disk_backend.remove(doc_id)

        mock_apply.assert_called_once_with(args=[doc_id], countdown=60)


@pytest.mark.django_db
@pytest.mark.usefixtures("paperless_dirs")
class TestPendingIndexUpdates:
    def test_burst_wakes_once_after_commit(
        self,
        django_capture_on_commit_callbacks,
        mocker: MockerFixture,
    ) -> None:
        wake = mocker.patch.object(drain_search_index, "apply_async")
        with django_capture_on_commit_callbacks(execute=True):
            with transaction.atomic():
                queue_index_updates([123])
                transaction.set_rollback(True)
            queue_index_updates([1, 1, 2])
            queue_index_updates([2, 3])
            queue_index_updates([3])
            wake.assert_not_called()
        wake.assert_called_once_with(countdown=0, kwargs={"wake_token": ANY})
        assert set(PendingIndexUpdate.objects.values_list("pk", flat=True)) == {1, 2, 3}
        drain_search_index(**wake.call_args.kwargs["kwargs"])

    def test_idle_single_edit_wakes_immediately_and_coalesces_bulk_writes(
        self,
        django_capture_on_commit_callbacks,
        mocker: MockerFixture,
    ) -> None:
        wake = mocker.patch.object(drain_search_index, "apply_async")
        with django_capture_on_commit_callbacks(execute=True):
            queue_index_updates([1, 1])
            queue_index_updates([2])
        wake.assert_called_once_with(countdown=0, kwargs={"wake_token": ANY})
        with django_capture_on_commit_callbacks(execute=True):
            queue_index_updates([3, 4])
            queue_index_updates([5, 6])
        wake.assert_called_once_with(countdown=0, kwargs={"wake_token": ANY})
        drain_search_index(**wake.call_args.kwargs["kwargs"])
        wake.reset_mock()
        with django_capture_on_commit_callbacks(execute=True):
            queue_index_updates([11])
        wake.assert_called_once_with(countdown=0, kwargs={"wake_token": ANY})

    def test_publish_failure_leaves_work_for_beat(
        self,
        django_capture_on_commit_callbacks,
        mocker: MockerFixture,
    ) -> None:
        doc = DocumentFactory(content="recoverable")
        publish = mocker.patch.object(
            drain_search_index,
            "apply_async",
            side_effect=ConnectionError("broker unavailable"),
        )
        with django_capture_on_commit_callbacks(execute=True):
            queue_index_updates([doc.pk])
        publish.assert_called_once()
        assert PendingIndexUpdate.objects.filter(pk=doc.pk).exists()
        publish.side_effect = None
        with django_capture_on_commit_callbacks(execute=True):
            queue_index_updates([doc.pk])
        assert publish.call_count == 2
        drain_search_index(**publish.call_args.kwargs["kwargs"])
        assert get_backend().search_ids("recoverable", user=None) == [doc.pk]

    def test_stale_worker_cannot_clear_successor_wake(
        self,
        django_capture_on_commit_callbacks,
        mocker: MockerFixture,
    ) -> None:
        wake = mocker.patch.object(drain_search_index, "apply_async")
        with django_capture_on_commit_callbacks(execute=True):
            queue_index_updates([1])
        first = wake.call_args.kwargs["kwargs"]
        cache.delete(_WAKE_KEY)
        with django_capture_on_commit_callbacks(execute=True):
            queue_index_updates([2])
        successor = wake.call_args.kwargs["kwargs"]
        drain_search_index(**first)
        assert cache.get(_WAKE_KEY) == successor["wake_token"]
        drain_search_index(**successor)
        assert cache.get(_WAKE_KEY) is None

    def test_cold_open_retries_without_waiting(self, mocker: MockerFixture) -> None:
        reset_backend()
        doc = DocumentFactory(title="coldstart")
        queue_index_updates([doc.pk])
        wake = mocker.patch.object(drain_search_index, "apply_async")
        with filelock.FileLock(index_lock_path(settings.INDEX_DIR)):
            started = monotonic()
            drain_search_index()
            assert monotonic() - started < 1
        assert 1 <= wake.call_args.kwargs["countdown"] <= 3
        drain_search_index(**wake.call_args.kwargs["kwargs"])
        assert get_backend().search_ids("coldstart", user=None) == [doc.pk]

    def test_reconciles_latest_state_in_one_commit(self, mocker: MockerFixture) -> None:
        backend = get_backend()
        removed = DocumentFactory(title="trashed")
        backend.add_or_update(removed)
        doc = DocumentFactory(title="before")
        write = mocker.spy(backend, "batch_update")
        index_document(removed.pk)
        removed.delete()
        queue_index_updates([doc.pk, removed.pk])
        Document.objects.filter(pk=doc.pk).update(title="after")
        # A delayed legacy removal must not erase a live document.
        remove_document_from_index(doc.pk)
        write.assert_not_called()
        drain_search_index()
        drain_search_index()
        write.assert_called_once()
        assert backend.search_ids("after", user=None) == [doc.pk]
        assert backend.search_ids("trashed", user=None) == []
        assert not PendingIndexUpdate.objects.exists()

    def test_busy_writer_never_waits_or_drops_work(self, mocker: MockerFixture) -> None:
        backend = get_backend()
        doc = DocumentFactory(title="retained")
        queue_index_updates([doc.pk])
        sleep = mocker.patch("documents.search._backend.time.sleep")
        wake = mocker.patch.object(drain_search_index, "apply_async")
        with filelock.FileLock(index_lock_path(backend._path)):
            drain_search_index()
        sleep.assert_not_called()
        wake.assert_called_once()
        assert 1 <= wake.call_args.kwargs["countdown"] <= 3
        assert PendingIndexUpdate.objects.filter(pk=doc.pk).exists()
        drain_search_index()
        assert backend.search_ids("retained", user=None) == [doc.pk]

    def test_rebuild_excludes_incremental_writes(self, mocker: MockerFixture) -> None:
        backend = get_backend()
        doc = DocumentFactory(title="pending")
        queue_index_updates([doc.pk])
        wake = mocker.patch.object(drain_search_index, "apply_async")

        def during_rebuild(pairs):
            drain_search_index()
            wake.assert_called_once()
            assert PendingIndexUpdate.objects.filter(pk=doc.pk).exists()
            yield from pairs

        backend.rebuild(Document.objects.none(), iter_wrapper=during_rebuild)
        drain_search_index()
        assert backend.search_ids("pending", user=None) == [doc.pk]

    def test_redis_clients_share_a_pool(self) -> None:
        with _redis_client() as first, _redis_client() as second:
            assert first.connection_pool is second.connection_pool

    @pytest.fixture
    def redis_client(self, mocker: MockerFixture):
        mocker.patch(
            "documents.search.queue.caches",
            {"default": mocker.Mock(spec=RedisCache)},
        )
        client = mocker.patch("documents.search.queue._redis_client")
        return client.return_value.__enter__.return_value

    @pytest.fixture
    def lease(self, redis_client):
        return redis_client.lock.return_value

    def test_losing_worker_does_not_attempt_tantivy_write(
        self,
        lease,
        redis_client,
        mocker: MockerFixture,
    ) -> None:
        doc = DocumentFactory()
        queue_index_updates([doc.pk])
        lease.acquire.return_value = False
        redis_client.pttl.return_value = 4200
        wake = mocker.patch.object(drain_search_index, "apply_async")
        write = mocker.spy(get_backend(), "batch_update")
        drain_search_index()
        drain_search_index()
        write.assert_not_called()
        wake.assert_called_once()
        assert 4.2 <= wake.call_args.kwargs["countdown"] <= 5.2
        lease.release.assert_not_called()
        assert PendingIndexUpdate.objects.filter(pk=doc.pk).exists()
        lease.acquire.return_value = True
        drain_search_index()
        write.assert_called_once()
        assert not PendingIndexUpdate.objects.exists()

    def test_lost_lease_preserves_newer_revision(
        self,
        lease,
        mocker: MockerFixture,
    ) -> None:
        doc = DocumentFactory(title="before")
        queue_index_updates([doc.pk])
        wake = mocker.patch.object(drain_search_index, "apply_async")

        def lose_lease():
            cache.clear()
            Document.objects.filter(pk=doc.pk).update(title="after")
            queue_index_updates([doc.pk])
            raise LockNotOwnedError("expired")

        lease.release.side_effect = lose_lease
        drain_search_index()
        wake.assert_called_once_with(countdown=0, kwargs={"wake_token": ANY})
        lease.release.side_effect = None
        drain_search_index()
        assert get_backend().search_ids("after", user=None) == [doc.pk]

    def test_unavailable_lease_still_respects_file_lock(
        self,
        lease,
        mocker: MockerFixture,
    ) -> None:
        doc = DocumentFactory(title="retained")
        queue_index_updates([doc.pk])
        lease.acquire.side_effect = RedisError("unavailable")
        mocker.patch.object(drain_search_index, "apply_async")
        backend = get_backend()
        with filelock.FileLock(index_lock_path(backend._path)):
            drain_search_index()
        assert PendingIndexUpdate.objects.filter(pk=doc.pk).exists()
        drain_search_index()
        assert backend.search_ids("retained", user=None) == [doc.pk]

    def test_backlog_continues_in_bounded_batches(
        self,
        lease,
        mocker: MockerFixture,
    ) -> None:
        wake = mocker.patch.object(drain_search_index, "apply_async")
        write = mocker.spy(get_backend(), "batch_update")
        docs = Document.objects.bulk_create(
            [Document(checksum=f"{i:064x}", content="batched") for i in range(501)],
        )
        queue_index_updates(doc.pk for doc in docs)
        drain_search_index()
        lease.acquire.assert_called_once()
        lease.reacquire.assert_called_once()
        lease.release.assert_called_once()
        assert write.call_count == 2
        wake.assert_not_called()
        assert set(get_backend().search_ids("batched", user=None)) == {
            d.pk for d in docs
        }
        assert not PendingIndexUpdate.objects.exists()

    def test_lease_loss_stops_before_next_batch(
        self,
        lease,
        mocker: MockerFixture,
    ) -> None:
        mocker.patch("documents.search.queue._BATCH_SIZE", 1)
        wake = mocker.patch.object(drain_search_index, "apply_async")
        write = mocker.spy(get_backend(), "batch_update")
        lease.reacquire.side_effect = LockNotOwnedError("expired")
        queue_index_updates([1, 2])
        drain_search_index()
        write.assert_called_once()
        assert PendingIndexUpdate.objects.count() == 1
        assert 1 <= wake.call_args.kwargs["countdown"] <= 3

    def test_long_drain_yields_and_schedules_remaining_work(
        self,
        mocker: MockerFixture,
    ) -> None:
        mocker.patch("documents.search.queue._DRAIN_SECONDS", 0)
        mocker.patch("documents.search.queue._BATCH_SIZE", 2)
        wake = mocker.patch.object(drain_search_index, "apply_async")
        queue_index_updates([1, 2, 3])
        drain_search_index()
        assert PendingIndexUpdate.objects.count() == 1
        wake.assert_called_once_with(countdown=0, kwargs={"wake_token": ANY})

    def test_conversion_errors_do_not_open_extra_writers_after_deadline(
        self,
        mocker: MockerFixture,
    ) -> None:
        mocker.patch("documents.search.queue._DRAIN_SECONDS", 0)
        wake = mocker.patch.object(drain_search_index, "apply_async")
        backend = get_backend()
        write = mocker.spy(backend, "batch_update")
        failed = DocumentFactory()
        version = DocumentFactory(root_document=failed, version_index=1)
        mocker.patch.object(
            backend,
            "_build_tantivy_doc",
            side_effect=KeyError("bad field"),
        )
        queue_index_updates([failed.pk, version.pk])
        with pytest.raises(DocumentConversionError):
            drain_search_index()
        write.assert_called_once()
        assert (
            PendingIndexUpdate.objects.filter(ready_at__gt=timezone.now()).count() == 2
        )
        wake.assert_not_called()

    def test_frequent_edits_keep_the_original_queue_position(
        self,
        mocker: MockerFixture,
    ) -> None:
        mocker.patch("documents.search.queue._DRAIN_SECONDS", 0)
        mocker.patch("documents.search.queue._BATCH_SIZE", 1)
        mocker.patch.object(drain_search_index, "apply_async")
        queue_index_updates([2])
        PendingIndexUpdate.objects.filter(pk=2).update(
            queued_at=timezone.now() - timedelta(minutes=1),
            ready_at=timezone.now() + timedelta(minutes=1),
        )
        queue_index_updates([1])
        queue_index_updates([2])
        drain_search_index()
        assert PendingIndexUpdate.objects.get().pk == 1

    def test_requeue_during_commit_drains_in_next_batch(
        self,
        django_capture_on_commit_callbacks,
        mocker: MockerFixture,
    ) -> None:
        doc = DocumentFactory(title="before")
        other = DocumentFactory(title="another")
        wake = mocker.patch.object(drain_search_index, "apply_async")
        with django_capture_on_commit_callbacks(execute=True):
            queue_index_updates([doc.pk])
        write = WriteBatch.add_or_update_ids
        batches = []

        def racing_write(batch, ids, **kwargs):
            batches.append(set(ids))
            write(batch, ids, **kwargs)
            if len(batches) == 1:
                with django_capture_on_commit_callbacks(execute=True):
                    Document.objects.filter(pk=doc.pk).update(title="after")
                    queue_index_updates([doc.pk])
                    queue_index_updates([other.pk])

        mocker.patch.object(
            WriteBatch,
            "add_or_update_ids",
            autospec=True,
            side_effect=racing_write,
        )
        drain_search_index(**wake.call_args.kwargs["kwargs"])
        wake.assert_called_once_with(countdown=0, kwargs={"wake_token": ANY})
        assert batches == [{doc.pk}, {doc.pk, other.pk}]
        assert not PendingIndexUpdate.objects.exists()
        assert get_backend().search_ids("after", user=None) == [doc.pk]

    def test_failed_batch_retries_without_blocking_later_work(
        self,
        mocker: MockerFixture,
    ) -> None:
        doc = DocumentFactory(title="retryable")
        queue_index_updates([doc.pk])
        failure = mocker.patch.object(
            get_backend(),
            "_build_tantivy_doc",
            side_effect=ValueError("failed"),
        )
        with pytest.raises(DocumentConversionError, match=f"document {doc.pk}"):
            drain_search_index()
        mocker.stop(failure)
        other = DocumentFactory(title="unblocked")
        queue_index_updates([other.pk])
        drain_search_index()
        assert get_backend().search_ids("unblocked", user=None) == [other.pk]
        assert PendingIndexUpdate.objects.get().pk == doc.pk
        PendingIndexUpdate.objects.update(
            ready_at=timezone.now() - timedelta(seconds=1),
        )
        drain_search_index()
        assert get_backend().search_ids("retryable", user=None) == [doc.pk]

    @pytest.mark.parametrize("failure", [ValueError, KeyError, AttributeError])
    def test_bad_document_does_not_block_other_ids_in_same_batch(
        self,
        mocker: MockerFixture,
        failure: type[Exception],
    ) -> None:
        backend = get_backend()
        docs = DocumentFactory.create_batch(4, title="survivor")
        bad = docs[1]
        build = backend._build_tantivy_doc

        def reject_one(document, **kwargs):
            if document.pk == bad.pk:
                raise failure("bad document")
            return build(document, **kwargs)

        mocker.patch.object(backend, "_build_tantivy_doc", side_effect=reject_one)
        queue_index_updates(d.pk for d in docs)
        with pytest.raises(DocumentConversionError, match=f"document {bad.pk}") as exc:
            drain_search_index()
        assert isinstance(exc.value.__cause__, failure)
        assert PendingIndexUpdate.objects.get().pk == bad.pk
        assert set(backend.search_ids("survivor", user=None)) == {
            d.pk for d in docs if d.pk != bad.pk
        }

    def test_writer_failure_does_not_split_or_defer_documents(
        self,
        mocker: MockerFixture,
    ) -> None:
        queue_index_updates([1, 2, 3])
        write = mocker.patch.object(
            WriteBatch,
            "add_or_update_ids",
            side_effect=RuntimeError("writer unavailable"),
        )
        with pytest.raises(RuntimeError, match="writer unavailable"):
            drain_search_index()
        write.assert_called_once()
        assert (
            PendingIndexUpdate.objects.filter(ready_at__lte=timezone.now()).count() == 3
        )

    def test_autocomplete_bounds_pending_ids_and_reloads_only_on_change(
        self,
        mocker: MockerFixture,
    ) -> None:
        backend = get_backend()
        viewer = UserFactory()
        doc = DocumentFactory(title="firstword", owner=None)
        backend.add_or_update(doc)
        reader = mocker.MagicMock(wraps=backend._index)
        mocker.patch.object(backend, "_raw_index", reader)
        assert backend.autocomplete("firstw", 10, viewer) == ["firstword"]
        assert backend.autocomplete("firstwo", 10, viewer) == ["firstword"]
        reader.reload.assert_called_once()
        mocker.patch("documents.search._backend._MAX_PENDING_EXCLUSIONS", 1)
        queue_index_updates([doc.pk + 1, doc.pk + 2])
        assert backend.autocomplete("firstw", 10, viewer) == []
        other = TantivyBackend(backend._path)
        doc.title = "secondword"
        other.add_or_update(doc)
        PendingIndexUpdate.objects.all().delete()
        assert backend.autocomplete("secondw", 10, viewer) == ["secondword"]
        assert reader.reload.call_count == 2

    def test_pending_permission_change_hides_autocomplete(self) -> None:
        backend = get_backend()
        viewer = UserFactory()
        doc = DocumentFactory(title="confidentialword", owner=None)
        backend.add_or_update(doc)
        assert backend.autocomplete("confid", 10, viewer) == ["confidentialword"]
        Document.objects.filter(pk=doc.pk).update(owner=UserFactory())
        queue_index_updates([doc.pk])
        assert backend.autocomplete("confid", 10, viewer) == []
        drain_search_index()
        assert backend.autocomplete("confid", 10, viewer) == []
