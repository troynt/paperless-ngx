"""Opt-in benchmark: pytest -o addopts= -qs paperless_testing/benchmark_search_index.py"""

from __future__ import annotations

import os
import sys
from collections import deque
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from statistics import median
from threading import Timer
from time import perf_counter
from time import sleep
from typing import TYPE_CHECKING
from typing import NamedTuple
from unittest.mock import patch
from uuid import uuid4

import pytest
from django.db import connection
from django.db import connections
from filelock import FileLock

from documents.models import Document
from documents.models import PendingIndexUpdate
from documents.search import get_backend
from documents.search._backend import WriteBatch
from documents.search._schema import index_lock_path
from documents.search.queue import queue_index_updates
from documents.tasks import drain_search_index
from paperless_testing.dirs import paperless_environment

if TYPE_CHECKING:
    from collections.abc import Iterator
    from concurrent.futures import Future
    from pathlib import Path

    from pytest_django.fixtures import Settings


@pytest.fixture(scope="session")
def django_db_modify_db_settings(
    tmp_path_factory: pytest.TempPathFactory,
    django_db_modify_db_settings_parallel_suffix: None,
) -> None:
    # SQLite shared-memory databases use table locks instead of WAL and
    # cannot model concurrent queue readers and writers.
    if connection.vendor == "sqlite":
        path = tmp_path_factory.mktemp("index-db") / "benchmark.sqlite3"
        connection.settings_dict["TEST"]["NAME"] = str(path)


class Sample(NamedTuple):
    caller_ms: float
    active_ms: float
    searchable_ms: float
    commits: int
    retries: int


@contextmanager
def _busy_writer(index_dir: Path, seconds: float) -> Iterator[None]:
    if not seconds:
        yield
        return
    with FileLock(index_lock_path(index_dir), thread_local=False) as lock:
        timer = Timer(seconds, lock.release)
        timer.start()
        try:
            yield
        finally:
            timer.join()


def _measure(
    docs: list[Document],
    *,
    queued: bool,
    bulk: bool,
    lock_seconds: float,
) -> Sample:
    ids = [doc.pk for doc in docs]
    scheduled: deque[Future[float]] = deque()
    first_start: float | None = None

    def consume(due: float, kwargs: dict[str, int]) -> float:
        nonlocal first_start
        delay = due - perf_counter()
        if delay > 0:
            sleep(delay)
        started = perf_counter()
        if first_start is None:
            first_start = started
        try:
            drain_search_index.run(**kwargs)
            return perf_counter() - started
        finally:
            connections.close_all()

    def schedule(*, countdown: float, kwargs: dict[str, int]) -> None:
        scheduled.append(worker.submit(consume, perf_counter() + countdown, kwargs))

    with paperless_environment() as dirs:
        backend = get_backend()
        commit = WriteBatch.__exit__
        with (
            patch.object(drain_search_index, "apply_async", new=schedule),
            patch.object(backend, "batch_update", wraps=backend.batch_update) as writes,
            patch.object(
                WriteBatch,
                "__exit__",
                autospec=True,
                side_effect=commit,
            ) as exits,
            _busy_writer(dirs.index_dir, lock_seconds),
            ThreadPoolExecutor(max_workers=1) as worker,
        ):
            start = perf_counter()
            if queued:
                if bulk:
                    queue_index_updates(ids)
                else:
                    for pk in ids:
                        queue_index_updates([pk])
            elif bulk:
                with backend.batch_update() as batch:
                    batch.add_or_update_ids(ids)
            else:
                for doc in docs:
                    backend.add_or_update(doc)
            produced = perf_counter()
            caller = produced - start
            active = caller
            while scheduled:
                active += scheduled.popleft().result()
            hits = backend.search_ids("benchmarkinvoice", user=None)
            elapsed = perf_counter() - start

        if queued and not bulk and len(ids) > 1:
            assert first_start is not None and first_start < produced
        assert sorted(hits) == sorted(set(ids))
        assert not PendingIndexUpdate.objects.exists()
        retries = writes.call_count - exits.call_count
        if queued and lock_seconds:
            assert retries >= 1, "The queued writer never encountered the busy lock"
            assert exits.call_count == 1
        return Sample(
            caller * 1000,
            active * 1000,
            elapsed * 1000,
            exits.call_count,
            retries,
        )


@pytest.mark.django_db(transaction=True)
def test_search_index(settings: Settings) -> None:
    redis_url = os.getenv("PAPERLESS_BENCHMARK_REDIS")
    if redis_url:
        settings.CACHES = {
            **settings.CACHES,
            "default": {
                **settings.CACHES["default"],
                "BACKEND": "django.core.cache.backends.redis.RedisCache",
                "LOCATION": redis_url,
                "KEY_PREFIX": f"benchmark-{uuid4()}",
            },
        }
    Document.objects.bulk_create(
        [
            Document(
                title=f"Benchmarkinvoice {i}",
                checksum=f"{i:064x}",
                content=f"Account {i} statement. Payment due for goods and services. "
                * 40,
            )
            for i in range(200)
        ],
    )
    docs = list(Document.objects.order_by("pk"))
    sys.stdout.write(
        f"\n{connection.vendor}, {'Redis' if redis_url else 'local cache'}, median of 3 runs (ms)\n"
        f"{'Workload':<28} {'Path':<8} {'Caller':>10} {'Active':>10} "
        f"{'Searchable':>12} {'Commits':>8} {'Retries':>8}\n",
    )
    for label, changes, bulk, lock_seconds in (
        ("1 individual write", docs[:1], False, 0),
        ("200 individual writes", docs, False, 0),
        ("20 IDs written 10 times", docs[:20] * 10, False, 0),
        ("1 bulk write of 200", docs, True, 0),
        ("1 write, 3 s busy lock", docs[:1], False, 3.0),
    ):
        samples: dict[bool, list[Sample]] = {False: [], True: []}
        for run in range(3):
            for queued in (False, True) if run % 2 == 0 else (True, False):
                samples[queued].append(
                    _measure(
                        changes,
                        queued=queued,
                        bulk=bulk,
                        lock_seconds=lock_seconds,
                    ),
                )
        for queued, results in samples.items():
            path = "queued" if queued else "direct"
            sys.stdout.write(
                f"{label:<28} {path:<8} "
                f"{median(r.caller_ms for r in results):10.2f} "
                f"{median(r.active_ms for r in results):10.2f} "
                f"{median(r.searchable_ms for r in results):12.2f} "
                f"{median(r.commits for r in results):8d} "
                f"{median(r.retries for r in results):8d}\n",
            )
