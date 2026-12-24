from unittest import mock

from django.db import connection
from django.test.utils import CaptureQueriesContext
from rest_framework import status
from rest_framework.test import APITestCase

from documents import bulk_edit
from documents.models import Document
from documents.models import Tag
from documents.models import Workflow
from documents.models import WorkflowAction
from documents.models import WorkflowTrigger
from documents.serialisers import TagSerializer
from documents.signals.handlers import run_workflows
from paperless_testing.dirs import DirectoriesMixin
from paperless_testing.factories import DocumentFactory
from paperless_testing.factories import TagFactory
from paperless_testing.factories import UserFactory
from paperless_testing.permissions import grant_global
from paperless_testing.permissions import grant_object


class TestTagHierarchyPermissions(APITestCase):
    def test_document_count_filter_and_bulk_delete(self) -> None:
        user = UserFactory()
        grant_global(user, "view_tag", "delete_tag", "view_document")
        self.client.force_authenticate(user=user)
        parent = TagFactory()
        child = TagFactory(tn_parent=parent)
        unused = TagFactory(tn_parent=child)
        for index in range(5):
            doc = DocumentFactory(owner=user)
            doc.tags.add(child)
            if index < 4:
                doc.tags.add(parent)
        DocumentFactory(owner=UserFactory()).tags.add(parent)
        trash = DocumentFactory(owner=user)
        trash.tags.add(parent)
        trash.delete()
        filters = {"document_count__lt": 5}
        response = self.client.get(
            "/api/tags/",
            {**filters, "ordering": "document_count"},
        )
        assert response.data["display_count"] == response.data["count"] == 2
        assert [
            (row["id"], row["document_count"], row["children"])
            for row in response.data["results"]
        ] == [
            (unused.pk, 0, []),
            (parent.pk, 4, []),
        ]
        payload = {
            "object_type": "tags",
            "all": True,
            "operation": "delete",
            "filters": filters,
        }
        url = "/api/bulk_edit_objects/"
        assert self.client.post(url, payload, format="json").status_code == 400
        assert Tag.objects.count() == 3
        for invalid in ("invalid", [], None, 0):
            filters["document_count__lt"] = invalid
            assert self.client.post(url, payload, format="json").status_code == 400
        filters["document_count__lt"] = 5
        for selected in (parent, child):
            explicit = {**payload, "all": False, "objects": [selected.pk]}
            assert self.client.post(url, explicit, format="json").status_code == 400
        filters["document_count__lt"] = 1
        assert self.client.post(url, payload, format="json").status_code == 200
        assert set(Tag.objects.all()) == {parent, child}

    def test_deferred_counts_match_nested_list_and_respect_visibility(self) -> None:
        user = UserFactory()
        owner = UserFactory()
        grant_global(user, "view_tag", "view_document")
        self.client.force_authenticate(user=user)
        parent = TagFactory()
        child = TagFactory(tn_parent=parent, owner=owner)
        grant_object(user, child, "view_tag")
        private = TagFactory(owner=owner)
        other = TagFactory()
        DocumentFactory(owner=user).tags.add(child)
        DocumentFactory(owner=owner).tags.add(child)
        trashed = DocumentFactory(owner=user)
        trashed.tags.add(child)
        trashed.delete()

        with CaptureQueriesContext(connection) as queries:
            response = self.client.get(
                "/api/tags/",
                {"is_root": "true", "include_document_count": "false"},
            )
        assert response.status_code == 200
        assert not any(
            Document.tags.through._meta.db_table in query["sql"] for query in queries
        )
        assert response.data["display_count"] == 3
        root = next(t for t in response.data["results"] if t["id"] == parent.pk)
        assert "document_count" not in root
        assert "document_count" not in root["children"][0]

        response = self.client.get(
            "/api/tags/document_counts/",
            {"id__in": f"{parent.pk},{child.pk},{private.pk}"},
        )
        assert response.status_code == 200
        assert response.json() == {str(parent.pk): 0, str(child.pk): 1}
        response = self.client.get("/api/tags/document_counts/", {"page_size": 1})
        assert response.json() == {
            str(parent.pk): 0,
            str(child.pk): 1,
            str(other.pk): 0,
        }

    def test_nested_permissions_are_batched_across_parents(self) -> None:
        requester = UserFactory()
        owner = UserFactory()
        grant_global(requester, "view_tag")
        self.client.force_authenticate(user=requester)
        params = {"is_root": "true", "full_perms": "true"}

        def add_tree() -> None:
            parent = TagFactory(owner=requester)
            child = TagFactory(tn_parent=parent, owner=owner)
            grant_object(requester, child, "view_tag", "change_tag")

        add_tree()
        self.client.get("/api/tags/", params)
        with CaptureQueriesContext(connection) as queries:
            response = self.client.get("/api/tags/", params)
        assert response.status_code == 200
        small_count = len(queries)

        for _ in range(8):
            add_tree()
        with CaptureQueriesContext(connection) as queries:
            response = self.client.get("/api/tags/", params)
        assert response.status_code == 200
        assert len(queries) == small_count
        assert len(response.data["results"]) == 9
        for parent in response.data["results"]:
            child = parent["children"][0]
            assert child["permissions"]["change"]["users"] == [requester.pk]

        response = self.client.get("/api/tags/", {"is_root": "true"})
        assert response.status_code == 200
        for parent in response.data["results"]:
            assert parent["children"][0]["user_can_change"] is True

    def test_filtered_page_includes_visible_descendants_across_pages(self) -> None:
        requester = UserFactory()
        owner = UserFactory()
        grant_global(requester, "view_tag")
        self.client.force_authenticate(user=requester)
        parent = TagFactory(name="A")
        child = TagFactory(name="B", tn_parent=parent)
        grandchild = TagFactory(name="C", tn_parent=child)
        other = TagFactory(name="D")
        other_child = TagFactory(name="E", tn_parent=other)
        TagFactory(name="Hidden", tn_parent=parent, owner=owner)
        DocumentFactory(owner=requester).tags.add(grandchild)
        DocumentFactory(owner=owner).tags.add(grandchild)

        for version in (9, 10):
            response = self.client.get(
                "/api/tags/",
                {"is_root": "true", "page_size": 1, "ordering": "name"},
                HTTP_ACCEPT=f"application/json; version={version}",
            )
            assert response.status_code == 200
            assert response.data["count"] == 2
            assert response.data["display_count"] == 5
            (first,) = response.data["results"]
            assert first["id"] == parent.pk
            (nested,) = first["children"]
            assert nested["id"] == child.pk
            assert nested["children"][0]["document_count"] == 1
            if version == 9:
                assert response.data["all"] == [
                    parent.pk,
                    child.pk,
                    grandchild.pk,
                    other.pk,
                    other_child.pk,
                ]
            else:
                assert "all" not in response.data

    def test_delete_checks_descendant_permissions(self) -> None:
        for mode in ("detail", "bulk", "all"):
            for ownership in ("owned", "unowned", "private", "shared", "superuser"):
                with self.subTest(mode=mode, ownership=ownership):
                    requester = UserFactory(superuser=ownership == "superuser")
                    grant_global(requester, "view_tag", "delete_tag")
                    self.client.force_authenticate(user=requester)
                    if ownership == "owned":
                        descendant_owner = requester
                    elif ownership == "unowned":
                        descendant_owner = None
                    else:
                        descendant_owner = UserFactory()
                    parent = TagFactory(owner=requester)
                    child = TagFactory(tn_parent=parent)
                    grandchild = TagFactory(
                        owner=descendant_owner,
                        tn_parent=child,
                    )
                    if ownership == "shared":
                        grant_object(requester, grandchild, "delete_tag")
                    document = DocumentFactory()
                    document.tags.add(grandchild)
                    ids = [parent.pk, child.pk, grandchild.pk]

                    if mode == "detail":
                        response = self.client.delete(f"/api/tags/{parent.pk}/")
                    else:
                        selection = (
                            {"all": True, "filters": {"id__in": str(parent.pk)}}
                            if mode == "all"
                            else {"objects": [parent.pk]}
                        )
                        response = self.client.post(
                            "/api/bulk_edit_objects/",
                            {"object_type": "tags", "operation": "delete", **selection},
                            format="json",
                        )

                    # Detail deletion accepts explicit delete grants; bulk
                    # deletion requires ownership (or an unowned object).
                    allowed = ownership in ("owned", "unowned", "superuser") or (
                        ownership == "shared" and mode == "detail"
                    )
                    expected_status = status.HTTP_403_FORBIDDEN
                    if allowed:
                        expected_status = (
                            status.HTTP_204_NO_CONTENT
                            if mode == "detail"
                            else status.HTTP_200_OK
                        )
                    assert response.status_code == expected_status
                    assert Tag.objects.filter(pk__in=ids).count() == (
                        0 if allowed else 3
                    )
                    assert document.tags.filter(pk=grandchild.pk).exists() == (
                        not allowed
                    )

    def test_children_only_include_visible_tags(self) -> None:
        owner = UserFactory(username="owner")
        requester = UserFactory(username="requester")
        grant_global(requester, "view_tag")
        parent = Tag.objects.create(name="Visible parent", owner=requester)
        hidden_child = Tag.objects.create(
            name="Hidden child",
            owner=owner,
            tn_parent=parent,
        )
        self.client.force_authenticate(user=requester)

        response = self.client.get("/api/tags/")

        assert response.status_code == 200
        parent_result = next(
            tag for tag in response.data["results"] if tag["id"] == parent.pk
        )
        assert parent_result["children"] == []
        assert hidden_child.pk not in response.data.get("all", [])

        response = self.client.get(f"/api/tags/{parent.pk}/")

        assert response.status_code == 200
        assert response.data["children"] == []


class TestTagHierarchy(DirectoriesMixin, APITestCase):
    def setUp(self) -> None:
        super().setUp()
        self.user = UserFactory(username="admin", superuser=True)
        self.client.force_authenticate(user=self.user)

        self.parent = Tag.objects.create(name="Parent")
        self.child = Tag.objects.create(name="Child", tn_parent=self.parent)

        patcher = mock.patch("documents.bulk_edit.bulk_update_documents.apply_async")
        self.async_task = patcher.start()
        self.addCleanup(patcher.stop)

        self.document = Document.objects.create(
            title="doc",
            content="",
            checksum="1",
            mime_type="application/pdf",
        )

    def test_document_api_add_child_adds_parent(self) -> None:
        self.client.patch(
            f"/api/documents/{self.document.pk}/",
            {"tags": [self.child.pk]},
            format="json",
        )
        self.document.refresh_from_db()
        tags = set(self.document.tags.values_list("pk", flat=True))
        assert tags == {self.parent.pk, self.child.pk}

    def test_document_api_add_child_keeps_parent_already_assigned(self) -> None:
        # https://github.com/paperless-ngx/paperless-ngx/issues/13970
        inbox = Tag.objects.create(name="Inbox", is_inbox_tag=True)
        self.document.add_nested_tags([inbox, self.parent])
        self.client.patch(
            f"/api/documents/{self.document.pk}/",
            {"tags": [self.child.pk]},
            format="json",
        )
        self.document.refresh_from_db()
        tags = set(self.document.tags.values_list("pk", flat=True))
        assert tags == {self.parent.pk, self.child.pk}

    def test_document_api_remove_parent_removes_children(self) -> None:
        self.document.add_nested_tags([self.parent, self.child])
        self.client.patch(
            f"/api/documents/{self.document.pk}/",
            {"tags": [self.child.pk]},
            format="json",
        )
        self.document.refresh_from_db()
        assert self.document.tags.count() == 0

    def test_document_api_remove_parent_removes_child(self) -> None:
        self.document.add_nested_tags([self.child])
        self.client.patch(
            f"/api/documents/{self.document.pk}/",
            {"tags": []},
            format="json",
        )
        self.document.refresh_from_db()
        assert self.document.tags.count() == 0

    def test_remove_inbox_tags_removes_nested_children(self) -> None:
        inbox = Tag.objects.create(name="Inbox", is_inbox_tag=True)
        nested = Tag.objects.create(name="Nested", tn_parent=inbox)
        self.document.add_nested_tags([nested])

        resp = self.client.patch(
            f"/api/documents/{self.document.pk}/",
            {"title": "new title", "remove_inbox_tags": True},
            format="json",
        )
        assert resp.status_code == status.HTTP_200_OK
        self.document.refresh_from_db()
        assert self.document.tags.count() == 0

        # A subsequent save must not re-add the inbox tag as an ancestor
        resp = self.client.patch(
            f"/api/documents/{self.document.pk}/",
            {"title": "another title", "tags": [], "remove_inbox_tags": True},
            format="json",
        )
        assert resp.status_code == status.HTTP_200_OK
        self.document.refresh_from_db()
        assert self.document.tags.count() == 0

    def test_remove_inbox_tags_keeps_inbox_when_nested_child_added(self) -> None:
        inbox = Tag.objects.create(name="Inbox", is_inbox_tag=True)
        nested = Tag.objects.create(name="Nested", tn_parent=inbox)
        self.document.add_nested_tags([inbox])

        self.client.patch(
            f"/api/documents/{self.document.pk}/",
            {"tags": [nested.pk], "remove_inbox_tags": True},
            format="json",
        )
        self.document.refresh_from_db()
        tags = set(self.document.tags.values_list("pk", flat=True))
        assert tags == {inbox.pk, nested.pk}

    def test_bulk_edit_respects_hierarchy(self) -> None:
        bulk_edit.add_tag([self.document.pk], self.child.pk)
        self.document.refresh_from_db()
        tags = set(self.document.tags.values_list("pk", flat=True))
        assert tags == {self.parent.pk, self.child.pk}

        bulk_edit.remove_tag([self.document.pk], self.parent.pk)
        self.document.refresh_from_db()
        assert self.document.tags.count() == 0

        bulk_edit.modify_tags([self.document.pk], [self.child.pk], [])
        self.document.refresh_from_db()
        tags = set(self.document.tags.values_list("pk", flat=True))
        assert tags == {self.parent.pk, self.child.pk}

        bulk_edit.modify_tags([self.document.pk], [], [self.parent.pk])
        self.document.refresh_from_db()
        assert self.document.tags.count() == 0

    def test_workflow_actions(self) -> None:
        workflow = Workflow.objects.create(name="wf", order=0)
        trigger = WorkflowTrigger.objects.create(
            type=WorkflowTrigger.WorkflowTriggerType.DOCUMENT_ADDED,
        )
        assign_action = WorkflowAction.objects.create()
        assign_action.assign_tags.add(self.child)
        workflow.triggers.add(trigger)
        workflow.actions.add(assign_action)

        run_workflows(trigger.type, self.document)
        self.document.refresh_from_db()
        tags = set(self.document.tags.values_list("pk", flat=True))
        assert tags == {self.parent.pk, self.child.pk}

        # removal
        removal_action = WorkflowAction.objects.create(
            type=WorkflowAction.WorkflowActionType.REMOVAL,
        )
        removal_action.remove_tags.add(self.parent)
        workflow.actions.clear()
        workflow.actions.add(removal_action)

        run_workflows(trigger.type, self.document)
        self.document.refresh_from_db()
        assert self.document.tags.count() == 0

    def test_tag_view_parent_update_adds_parent_to_docs(self) -> None:
        orphan = Tag.objects.create(name="Orphan")
        self.document.tags.add(orphan)

        self.client.patch(
            f"/api/tags/{orphan.pk}/",
            {"parent": self.parent.pk},
            format="json",
        )

        self.document.refresh_from_db()
        tags = set(self.document.tags.values_list("pk", flat=True))
        assert tags == {self.parent.pk, orphan.pk}

    def test_child_document_count_included_when_parent_paginated(self) -> None:
        self.document.tags.add(self.child)

        response = self.client.get(
            "/api/tags/",
            {"page_size": 1, "ordering": "-name"},
        )

        assert response.status_code == 200
        assert response.data["results"][0]["id"] == self.parent.pk

        children = response.data["results"][0]["children"]
        assert len(children) == 1

        child_entry = children[0]
        assert child_entry["id"] == self.child.pk
        assert child_entry["document_count"] == 1

    def test_tag_serializer_populates_document_filter_context(self) -> None:
        context = {}

        serializer = TagSerializer(self.parent, context=context)
        assert serializer.data  # triggers serialization
        assert "document_count_filter" in context

    def test_tag_list_can_order_by_document_count_with_children(self) -> None:
        self.document.tags.add(self.child)
        sibling = TagFactory(tn_parent=self.parent)

        for params in ({}, {"include_document_count": "false"}):
            response = self.client.get(
                "/api/tags/",
                {"ordering": "-document_count,name", **params},
            )

            assert response.status_code == 200
            results = response.data["results"]
            assert results[0]["id"] == self.child.pk
            assert results[0]["document_count"] == 1
            parent = next(t for t in results if t["id"] == self.parent.pk)
            assert [t["id"] for t in parent["children"]] == [self.child.pk, sibling.pk]

    def test_cannot_set_parent_to_self(self) -> None:
        tag = Tag.objects.create(name="Selfie")
        resp = self.client.patch(
            f"/api/tags/{tag.pk}/",
            {"parent": tag.pk},
            format="json",
        )
        assert resp.status_code == 400
        assert "Cannot set itself as parent" in str(resp.data["parent"])

    def test_cannot_set_parent_to_descendant(self) -> None:
        a = Tag.objects.create(name="A")
        b = Tag.objects.create(name="B", tn_parent=a)
        c = Tag.objects.create(name="C", tn_parent=b)

        # Attempt to set A's parent to C (descendant) should fail
        resp = self.client.patch(
            f"/api/tags/{a.pk}/",
            {"parent": c.pk},
            format="json",
        )
        assert resp.status_code == 400
        assert "Cannot set parent to a descendant" in str(resp.data["parent"])

    def test_max_depth_on_create(self) -> None:
        a = Tag.objects.create(name="A1")
        b = Tag.objects.create(name="B1", tn_parent=a)
        c = Tag.objects.create(name="C1", tn_parent=b)
        d = Tag.objects.create(name="D1", tn_parent=c)

        # Creating E under D yields depth 5: allowed
        resp_ok = self.client.post(
            "/api/tags/",
            {"name": "E1", "parent": d.pk},
            format="json",
        )
        assert resp_ok.status_code in (200, 201)
        e_id = (
            resp_ok.data["id"] if resp_ok.status_code == 201 else resp_ok.data.get("id")
        )
        assert e_id is not None

        # Creating F under E would yield depth 6: rejected
        resp_fail = self.client.post(
            "/api/tags/",
            {"name": "F1", "parent": e_id},
            format="json",
        )
        assert resp_fail.status_code == 400
        assert "parent" in resp_fail.data
        assert "Maximum nesting depth exceeded" in str(resp_fail.data["parent"])

    def test_max_depth_on_move_subtree(self) -> None:
        a = Tag.objects.create(name="A2")
        b = Tag.objects.create(name="B2", tn_parent=a)
        c = Tag.objects.create(name="C2", tn_parent=b)
        d = Tag.objects.create(name="D2", tn_parent=c)

        x = Tag.objects.create(name="X2")
        y = Tag.objects.create(name="Y2", tn_parent=x)
        assert y.tn_parent_id == x.pk

        # Moving X under D would make deepest node Y exceed depth 5 -> reject
        resp_fail = self.client.patch(
            f"/api/tags/{x.pk}/",
            {"parent": d.pk},
            format="json",
        )
        assert resp_fail.status_code == 400
        assert "Maximum nesting depth exceeded" in str(
            resp_fail.data["parent"],
        )

        # Moving X under C (depth 3) should be allowed (deepest becomes 5)
        resp_ok = self.client.patch(
            f"/api/tags/{x.pk}/",
            {"parent": c.pk},
            format="json",
        )
        assert resp_ok.status_code in (200, 202)
        x.refresh_from_db()
        assert x.tn_parent_id == c.id

    def test_is_root_filter_returns_only_root_tags(self) -> None:
        other_root = Tag.objects.create(name="Other parent")

        response = self.client.get(
            "/api/tags/",
            {"is_root": "true"},
        )

        assert response.status_code == 200
        assert response.data["count"] == 2

        returned_ids = {row["id"] for row in response.data["results"]}
        assert self.child.pk not in returned_ids
        assert self.parent.pk in returned_ids
        assert other_root.pk in returned_ids

        parent_entry = next(
            row for row in response.data["results"] if row["id"] == self.parent.pk
        )
        assert any(child["id"] == self.child.pk for child in parent_entry["children"])
