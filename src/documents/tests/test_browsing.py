import pytest
from django.db import connection
from django.test.utils import CaptureQueriesContext

from documents.models import Note
from paperless_testing.factories import DocumentFactory
from paperless_testing.factories import UserFactory
from paperless_testing.permissions import grant_global
from paperless_testing.permissions import grant_object

URL = "/api/documents/"


@pytest.mark.parametrize("ordering", ["-created", "title", "-page_count"])
def test_dashboard_and_browse_share_page_boundaries(admin_client, ordering):
    docs = DocumentFactory.create_batch(4, title="Same", page_count=1)
    params = {"ordering": ordering, "page_size": 2}
    widget = admin_client.get(URL, {**params, "truncate_content": "true"}).json()
    following = admin_client.get(URL, {**params, "browse": "true", "page": 2}).json()
    assert [row["id"] for row in widget["results"] + following["results"]] == [
        doc.pk for doc in (reversed(docs) if ordering.startswith("-") else docs)
    ]


@pytest.mark.parametrize("ordering", ["created", "-created", "-added", "title", "-id"])
def test_cursor_round_trip(admin_client, ordering):
    docs = DocumentFactory.create_batch(5, title="Same")
    params = {"browse": "true", "page_size": 2, "ordering": ordering}
    first = admin_client.get(URL, params).json()
    assert "count" not in first
    assert not first["has_previous"]
    with CaptureQueriesContext(connection) as sql:
        second = admin_client.get(
            URL,
            {**params, "page": 2, "cursor": first["next_cursor"]},
        ).json()
    assert not any(" OFFSET " in q["sql"] or "SELECT COUNT(*)" in q["sql"] for q in sql)
    last = admin_client.get(
        URL,
        {**params, "page": 3, "cursor": second["next_cursor"]},
    ).json()
    assert not last["has_next"]
    assert [row["id"] for page in (first, second, last) for row in page["results"]] == [
        doc.pk for doc in (reversed(docs) if ordering.startswith("-") else docs)
    ]
    previous = admin_client.get(
        URL,
        {**params, "page": 2, "cursor": last["previous_cursor"]},
    ).json()
    assert previous["results"] == second["results"]
    assert admin_client.get(URL, {**params, "cursor": "invalid"}).status_code == 400


def test_browse_visibility_and_preview(user_client, regular_user, settings):
    settings.MIDDLEWARE = [
        "paperless.middleware.ServerTimingMiddleware",
        *settings.MIDDLEWARE,
    ]
    grant_global(regular_user, "view_document")
    other = UserFactory()
    root = DocumentFactory(owner=other, content="old")
    DocumentFactory(
        root_document=root,
        version_index=1,
        content="X" * 50000,
        page_count=42,
    )
    DocumentFactory(owner=other)
    grant_object(regular_user, root, "view_document")
    Note.objects.create(document=root, note="hidden", user=other)
    response = user_client.get(URL, {"browse": "true"})
    assert "serialize;dur=" in response["Server-Timing"]
    assert "sql;dur=" in response["Server-Timing"]
    (row,) = response.json()["results"]
    assert row["content"] == "X" * 550
    assert row["page_count"] == 42
    assert row["note_count"] == 0
    assert not row["user_can_change"]
    assert "notes" not in row and "versions" not in row
    assert user_client.get(URL + "total/").json() == 1
    assert user_client.get(URL + "total/", {"title__icontains": "absent"}).json() == 0


def test_nullable_sort_without_count(admin_client):
    DocumentFactory.create_batch(3, page_count=None)
    params = {"browse": "true", "ordering": "page_count", "page_size": 2}
    first = admin_client.get(URL, params).json()
    assert first["has_next"] and not first["next_cursor"]
    second = admin_client.get(URL, {**params, "page": 2}).json()
    assert not second["has_next"]
    assert len({row["id"] for row in first["results"] + second["results"]}) == 3
