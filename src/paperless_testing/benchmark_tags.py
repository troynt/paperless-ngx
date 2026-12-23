"""Opt-in benchmark: pytest -o addopts= -qs paperless_testing/benchmark_tags.py"""

from __future__ import annotations

import sys
from itertools import cycle
from statistics import median
from time import perf_counter
from typing import TYPE_CHECKING

from django.db import connection
from django.test.utils import CaptureQueriesContext

from documents.models import Document
from documents.models import Tag
from paperless_testing.permissions import grant_global

if TYPE_CHECKING:
    from django.contrib.auth.models import User
    from rest_framework.test import APIClient


def test_tag_list(user_client: APIClient, regular_user: User) -> None:
    grant_global(regular_user, "view_tag", "view_document")
    roots = Tag.objects.bulk_create(
        [Tag(name=f"Tag {i:03}", owner=regular_user) for i in range(200)],
    )
    children = Tag.objects.bulk_create(
        [
            Tag(name=f"{root.name}.{i}", tn_parent=root, owner=regular_user)
            for root in roots
            for i in range(4)
        ],
    )
    documents = Document.objects.bulk_create(
        [Document(checksum=f"{i:032x}", owner=regular_user) for i in range(4000)],
    )
    Document.tags.through.objects.bulk_create(
        [
            Document.tags.through(document_id=doc.pk, tag_id=tag_id)
            for doc, child in zip(documents, cycle(children), strict=False)
            for tag_id in (child.pk, child.tn_parent_id)
        ],
    )

    for label, url, params in (
        (
            "listAll without counts",
            "/api/tags/",
            {"page_size": 100000, "include_document_count": "false"},
        ),
        ("first options", "/api/tags/options/", {"limit": 50}),
        (
            "page labels",
            "/api/tags/options/",
            {"option_ids": ",".join(str(t.pk) for t in children[:25])},
        ),
    ):
        response = user_client.get(url, params)
        assert response.status_code == 200
        sys.stdout.write(f"{label}: {len(response.content)} bytes\n")
        if "ETag" in response:
            cached = user_client.get(url, params, HTTP_IF_NONE_MATCH=response["ETag"])
            assert cached.status_code == 304
            assert not cached.content

    for label, params in (
        ("default", {}),
        ("roots", {"is_root": "true"}),
        ("roots + permissions", {"is_root": "true", "full_perms": "true"}),
        ("all", {"page_size": 100000}),
    ):
        response = user_client.get("/api/tags/", params)
        assert response.status_code == 200
        assert response.data["display_count"] == len(roots) + len(children)
        assert len(response.data["results"]) == (1000 if "page_size" in params else 25)
        assert response.data["results"][0]["children"][0]["document_count"] == 5

        with CaptureQueriesContext(connection) as queries:
            response = user_client.get("/api/tags/", params)
        query_count = len(queries)
        assert response.status_code == 200
        assert query_count > 0
        timings = []
        for _ in range(7):
            start = perf_counter()
            response = user_client.get("/api/tags/", params)
            timings.append((perf_counter() - start) * 1000)
            assert response.status_code == 200
        sys.stdout.write(
            f"{label}: {median(timings):.1f} ms median, {query_count} queries\n",
        )
