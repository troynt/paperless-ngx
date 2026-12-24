"""Opt-in benchmark against synthetic documents in Django's test database."""

import os
import sys
from datetime import date
from datetime import timedelta
from statistics import median
from statistics import quantiles
from time import perf_counter
from unittest.mock import patch

from django.contrib.auth.models import Group
from django.contrib.auth.models import Permission
from django.db import connection
from django.db.models.sql.compiler import SQLCompiler
from guardian.models import GroupObjectPermission
from guardian.models import UserObjectPermission

from documents.models import Document
from documents.models import Tag
from paperless_testing.factories import UserFactory
from paperless_testing.permissions import grant_global


def test_document_browsing(admin_client, admin_user, regular_user, settings):
    settings.MIDDLEWARE = [
        "paperless.middleware.ServerTimingMiddleware",
        *settings.MIDDLEWARE,
    ]
    size = int(os.getenv("PAPERLESS_BENCHMARK_DOCUMENTS", "10000"))
    assert size >= 1000
    reader = UserFactory()
    group = Group.objects.create(name="Readers")
    reader.groups.add(group)
    permission = Permission.objects.get(codename="view_document")
    for user in (regular_user, reader):
        grant_global(user, "view_document")
    tags = Tag.objects.bulk_create([Tag(name=f"Tag {i}") for i in range(size // 5)])
    for start in range(0, size, 500):
        docs = Document.objects.bulk_create(
            [
                Document(
                    checksum=f"{i:032x}",
                    title=f"Invoice {i}",
                    created=date(2020, 1, 1) + timedelta(days=i // 100),
                    content=f"Invoice {i} for consulting services, payable on receipt. "
                    * 200,
                    owner=regular_user if i % 10 else None,
                )
                for i in range(start, min(start + 500, size))
            ],
        )
        Document.tags.through.objects.bulk_create(
            [
                Document.tags.through(
                    document_id=doc.pk,
                    tag_id=tags[(i + j) % len(tags)].pk,
                )
                for i, doc in enumerate(docs, start)
                for j in range(3)
            ],
        )
        for model, principal, subset in (
            (UserObjectPermission, {"user": reader}, docs[1::4]),
            (GroupObjectPermission, {"group": group}, docs[3::4]),
        ):
            model.objects.bulk_create(
                [
                    model(
                        permission=permission,
                        content_type_id=permission.content_type_id,
                        object_pk=str(doc.pk),
                        **principal,
                    )
                    for doc in subset
                ],
            )
    if connection.vendor == "postgresql":
        with connection.cursor() as cursor:
            cursor.execute(
                "ANALYZE documents_document, documents_document_tags, guardian_userobjectpermission, guardian_groupobjectpermission",
            )

    def warm_up(url, params):
        if (
            connection.vendor != "postgresql"
            or os.getenv("PAPERLESS_BENCHMARK_EXPLAIN") != "1"
        ):
            return admin_client.get(url, params)

        # Capture the first document query before compilation, not the later prefetches.
        query = None
        execute_sql = SQLCompiler.execute_sql

        def capture(compiler, *args, **kwargs):
            nonlocal query
            if query is None and compiler.query.model is Document:
                query = compiler.query.clone()
            return execute_sql(compiler, *args, **kwargs)

        with patch.object(SQLCompiler, "execute_sql", capture):
            response = admin_client.get(url, params)
        assert response.status_code == 200
        assert query is not None, "No document query captured for EXPLAIN"
        plan = query.explain(using=connection.alias, analyze=True, buffers=True)
        sys.stdout.write(f"{plan}\n")
        return response

    def measure(label, params, url="/api/documents/"):
        response = warm_up(url, params)
        assert response.status_code == 200
        times = []
        for _ in range(20):
            start = perf_counter()
            response = admin_client.get(url, params)
            times.append((perf_counter() - start) * 1000)
            assert response.status_code == 200
        sys.stdout.write(
            f"{label}: median={median(times):.1f}ms p95={quantiles(times, n=20, method='inclusive')[-1]:.1f}ms "
            f"{response['Server-Timing']}\n",
        )
        return response.json()

    for role, user in (
        ("admin", admin_user),
        ("owner", regular_user),
        ("shared", reader),
    ):
        admin_client.force_authenticate(user=user)
        browse = {"ordering": "-created", "browse": "true"}
        baseline = measure(
            f"{role} original",
            {"ordering": "-created", "truncate_content": "true"},
        )
        first = measure(f"{role} first", browse)
        assert [r["id"] for r in first["results"]] == [
            r["id"] for r in baseline["results"]
        ]
        total = measure(f"{role} total", {}, "/api/documents/total/")
        assert total == baseline["count"]
        page = total // 50
        anchor = admin_client.get("/api/documents/", {**browse, "page": page}).json()
        measure(
            f"{role} deep",
            {**browse, "page": page + 1, "cursor": anchor["next_cursor"]},
        )
