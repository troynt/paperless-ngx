import random
from collections.abc import Callable
from collections.abc import Iterable
from collections.abc import Iterator
from contextlib import contextmanager
from datetime import timedelta
from functools import lru_cache
from itertools import batched
from logging import getLogger
from threading import Lock
from time import monotonic
from uuid import UUID
from uuid import uuid4

from django.conf import settings
from django.core.cache import cache
from django.core.cache import caches
from django.core.cache.backends.redis import RedisCache
from django.db import connection
from django.db import transaction
from django.utils import timezone
from redis import ConnectionPool
from redis import Redis
from redis.exceptions import LockNotOwnedError
from redis.exceptions import RedisError

from documents.models import PendingIndexUpdate
from documents.search import SearchIndexLockError
from documents.search import get_backend
from documents.search._backend import DocumentConversionError

logger = getLogger("paperless.search")
_BATCH_SIZE = 500
_WAKE_KEY = "search-index-drain-scheduled"
_LEASE_KEY = "search-index-writer"
_LEASE_RETRY_KEY = "search-index-lease-retry"
_LEASE_SECONDS = 60
_DRAIN_SECONDS = 30
_wake_lock = Lock()


def queue_index_updates(document_ids: Iterable[int]) -> None:
    """Record changes in the caller's transaction, not in a broker message."""
    ids = sorted(set(document_ids))
    if not ids:
        return
    PendingIndexUpdate.objects.bulk_create(
        [PendingIndexUpdate(document_id=pk) for pk in ids],
        update_conflicts=True,
        # Make an edited failure eligible again without losing its place.
        update_fields=["revision", "ready_at"],
        unique_fields=(
            ["document_id"]
            if connection.features.supports_update_conflicts_with_target
            else None
        ),
    )
    # Beat also checks for pending work if publishing fails or a worker dies.
    transaction.on_commit(_schedule_drain, robust=True)


def _schedule_drain(*, countdown: float = 0, lease_retry: bool = False) -> None:
    from documents.tasks import drain_search_index

    # The signed Redis serializer stores plain integers unchanged, so a
    # worker can compare-and-delete this token without deserializing it.
    token = uuid4().int
    key = _LEASE_RETRY_KEY if lease_retry else _WAKE_KEY
    with _wake_lock:
        if not cache.add(
            key,
            token,
            timeout=countdown if lease_retry else _LEASE_SECONDS,
        ):
            return
    published = False
    try:
        drain_search_index.apply_async(
            kwargs={} if lease_retry else {"wake_token": token},
            countdown=countdown,
        )
        published = True
    finally:
        if not published:
            _clear_wake(token, key)


@lru_cache(maxsize=1)
def _redis_pool(url: str) -> ConnectionPool:
    return ConnectionPool.from_url(
        url,
        socket_connect_timeout=1,
        socket_timeout=1,
    )


def _redis_client() -> Redis:
    return Redis(connection_pool=_redis_pool(settings.CACHES["default"]["LOCATION"]))


def _clear_wake(token: int, key: str = _WAKE_KEY) -> None:
    try:
        if isinstance(caches["default"], RedisCache):
            with _redis_client() as client:
                client.lock(cache.make_key(key)).do_release(str(token))
        else:
            with _wake_lock:
                if cache.get(key) == token:
                    cache.delete(key)
    except LockNotOwnedError:
        logger.debug("Search wake-up expired or was replaced")
    except RedisError:
        logger.warning("Could not clear search wake-up key", exc_info=True)


@contextmanager
def _writer_lease() -> Iterator[Callable[[], bool] | None]:
    """Only a scheduling hint: the file lock remains mandatory for every write."""
    if not isinstance(caches["default"], RedisCache):
        yield lambda: True
        return

    with _redis_client() as client:
        key = cache.make_key(_LEASE_KEY)
        lease = client.lock(key, timeout=_LEASE_SECONDS, blocking=False)
        try:
            acquired = lease.acquire()
        except RedisError:
            logger.warning(
                "Redis lease unavailable; using the index file lock",
                exc_info=True,
            )
            yield lambda: True
            return
        if not acquired:
            # Do not reserve the normal wake key: a healthy writer can finish
            # early and new edits must still be able to wake it immediately.
            remaining_ms = client.pttl(key)
            delay = max(1, min(_LEASE_SECONDS, remaining_ms // 1000 + 1))
            _schedule_drain(countdown=delay, lease_retry=True)
            yield None
            return
        try:
            yield lease.reacquire
        finally:
            try:
                # redis-py releases only our token, never a successor's lease.
                lease.release()
            except LockNotOwnedError:
                logger.debug("Search writer lease expired or was evicted")
            except RedisError:
                logger.warning(
                    "Could not release search writer lease; awaiting expiry",
                    exc_info=True,
                )


def drain_pending_updates(*, wake_token: int | None = None) -> None:
    """Pick up edits arriving during a write without another broker round trip."""
    busy = False
    failures: dict[int, DocumentConversionError] = {}
    try:
        with _writer_lease() as renew:
            if renew is None:
                return
            deadline = monotonic() + _DRAIN_SECONDS
            first_batch = True

            while True:
                snapshot = list(
                    PendingIndexUpdate.objects.filter(ready_at__lte=timezone.now())
                    .order_by("queued_at", "document_id")
                    .values_list("document_id", "revision")[:_BATCH_SIZE],
                )
                if not snapshot:
                    break
                if not first_batch:
                    if monotonic() >= deadline:
                        break
                    try:
                        if not renew():
                            raise SearchIndexLockError("Search writer lease lost")
                    except RedisError as exc:
                        raise SearchIndexLockError(
                            "Cannot renew search writer lease",
                        ) from exc
                first_batch = False
                started = monotonic()
                failures = _write_batch(snapshot)
                logger.debug(
                    "Indexed %d changes in %.3fs",
                    len(snapshot) - len(failures),
                    monotonic() - started,
                )
                if failures:
                    break
    except SearchIndexLockError as exc:
        logger.debug("Deferring search updates: %s", exc)
        busy = True
    finally:
        # Even a competing wake-up must retire its own token so the active
        # writer's final check can schedule any remaining edits.
        if wake_token is not None:
            _clear_wake(wake_token)
    if busy:
        delay = random.uniform(1, 3)
        logger.debug("Index writer busy; retrying in %.2fs", delay)
        _schedule_drain(countdown=delay)
        return
    # An edit may have committed between the empty read and clearing the key.
    if PendingIndexUpdate.objects.filter(ready_at__lte=timezone.now()).exists():
        _schedule_drain(countdown=0)
    if failures:
        raise next(iter(failures.values()))


def _write_batch(
    snapshot: list[tuple[int, UUID]],
) -> dict[int, DocumentConversionError]:
    failures: dict[int, DocumentConversionError] = {}
    with get_backend(lock_timeout=0).batch_update(lock_timeout=0) as batch:
        batch.add_or_update_ids(
            [pk for pk, _ in snapshot],
            conversion_errors=failures,
        )

    # Each revision is unique per upsert. Keep the two parameters per
    # row under SQLite's limit without splitting the Tantivy commit.
    limit = connection.features.max_query_params
    retry_at = timezone.now() + timedelta(minutes=1)
    for failed in (False, True):
        rows = (row for row in snapshot if (row[0] in failures) == failed)
        for chunk in batched(rows, (limit - 1) // 2 if limit else len(snapshot)):
            unchanged = PendingIndexUpdate.objects.filter(
                document_id__in=[pk for pk, _ in chunk],
                revision__in=[revision for _, revision in chunk],
            )
            if failed:
                unchanged.update(ready_at=retry_at)
            else:
                unchanged.delete()
    return failures
