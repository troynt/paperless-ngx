import datetime
import json
from unittest import mock

import pytest
from django.contrib.auth.models import Group
from django.contrib.auth.models import User
from django.db import connection
from django.test import override_settings
from django.test.utils import CaptureQueriesContext
from guardian.shortcuts import get_groups_with_perms
from guardian.shortcuts import get_users_with_perms
from rest_framework import status
from rest_framework.test import APIClient
from rest_framework.test import APITestCase

from documents.models import Correspondent
from documents.models import CustomField
from documents.models import CustomFieldInstance
from documents.models import Document
from documents.models import DocumentType
from documents.models import PendingIndexUpdate
from documents.models import SavedViewFilterRule
from documents.models import StoragePath
from documents.models import Tag
from documents.models import WorkflowAction
from documents.models import WorkflowTrigger
from documents.serialisers import PostDocumentSerializer
from paperless_testing.dirs import DirectoriesMixin
from paperless_testing.factories import CorrespondentFactory
from paperless_testing.factories import CustomFieldFactory
from paperless_testing.factories import CustomFieldInstanceFactory
from paperless_testing.factories import DocumentFactory
from paperless_testing.factories import DocumentTypeFactory
from paperless_testing.factories import SavedViewFactory
from paperless_testing.factories import StoragePathFactory
from paperless_testing.factories import UserFactory
from paperless_testing.permissions import grant_global
from paperless_testing.permissions import grant_object


@pytest.mark.django_db
@pytest.mark.parametrize(
    ("resource", "factory", "relation"),
    [
        ("correspondents", CorrespondentFactory, "correspondent"),
        ("document_types", DocumentTypeFactory, "document_type"),
        ("storage_paths", StoragePathFactory, "storage_path"),
        ("custom_fields", CustomFieldFactory, None),
    ],
)
def test_attribute_count_filter(resource, factory, relation):
    user = UserFactory()
    model = factory._meta.model
    grant_global(
        user,
        f"view_{model._meta.model_name}",
        f"delete_{model._meta.model_name}",
        "view_document",
    )
    client = APIClient()
    client.force_authenticate(user)
    unused = factory(name="Match unused")
    rare = factory(name="Match rare")
    frequent = factory(name="Match frequent")
    unrelated = factory(name="Other")

    def attach(item, owner):
        if relation:
            return DocumentFactory(owner=owner, **{relation: item})
        doc = DocumentFactory(owner=owner)
        CustomFieldInstanceFactory(field=item, document=doc)
        return doc

    for _ in range(5):
        attach(frequent, user)
    docs = [attach(rare, user) for _ in range(4)]
    hidden = attach(rare, UserFactory())
    attach(rare, user).delete()
    filters = {"document_count__lt": 5, "name__icontains": "Match"}
    url = f"/api/{resource}/"
    for page, (item, count) in enumerate([(rare, 4), (unused, 0)], start=1):
        response = client.get(
            url,
            {**filters, "ordering": "name", "page_size": 1, "page": page},
        )
        assert response.status_code == 200
        assert response.data["count"] == 2
        (row,) = response.data["results"]
        assert (row["id"], row["document_count"]) == (item.pk, count)
    if not relation:
        # A field that gained a document after filtering must not be deleted.
        attach(rare, user)
        response = client.delete(f"{url}{rare.pk}/?document_count__lt=5")
        assert response.status_code == 404
        assert model.objects.filter(pk=rare.pk).exists()
        return

    payload = {"object_type": resource, "operation": "delete", "filters": filters}
    bulk = "/api/bulk_edit_objects/"
    assert (
        client.post(
            bulk,
            {**payload, "objects": [frequent.pk]},
            format="json",
        ).status_code
        == 400
    )
    with mock.patch("documents.bulk_edit.bulk_update_documents.apply_async") as update:
        assert (
            client.post(bulk, {**payload, "all": True}, format="json").status_code
            == 200
        )
        if resource == "storage_paths":
            assert set(update.call_args.kwargs["kwargs"]["document_ids"]) == {
                doc.pk for doc in [*docs, hidden]
            }
    assert set(model.objects.all()) == {frequent, unrelated}


class TestApiObjects(DirectoriesMixin, APITestCase):
    def setUp(self) -> None:
        super().setUp()

        user = UserFactory(username="temp_admin", superuser=True)
        self.client.force_authenticate(user=user)

        self.tag1 = Tag.objects.create(name="t1", is_inbox_tag=True)
        self.tag2 = Tag.objects.create(name="t2")
        self.tag3 = Tag.objects.create(name="t3")
        self.c1 = Correspondent.objects.create(name="c1")
        self.c2 = Correspondent.objects.create(name="c2")
        self.c3 = Correspondent.objects.create(name="c3")
        self.dt1 = DocumentType.objects.create(name="dt1")
        self.dt2 = DocumentType.objects.create(name="dt2")
        self.sp1 = StoragePath.objects.create(name="sp1", path="Something/{title}")
        self.sp2 = StoragePath.objects.create(name="sp2", path="Something2/{title}")

    @mock.patch("documents.metadata_merge.bulk_update_documents.apply_async")
    def test_merge_tags_and_assign_synonyms(self, update) -> None:
        parent = Tag.objects.create(name="Parent")
        self.tag2.tn_parent = parent
        self.tag2.save()
        doc = DocumentFactory()
        doc.tags.add(self.tag1, self.tag2, self.tag3)
        trash = DocumentFactory()
        trash.tags.add(self.tag1)
        trash.delete()
        action = WorkflowAction.objects.create()
        action.assign_tags.add(self.tag1, self.tag2)
        trigger = WorkflowTrigger.objects.create()
        trigger.filter_has_not_tags.add(self.tag3)
        rule = SavedViewFilterRule.objects.create(
            saved_view=SavedViewFactory(),
            rule_type=6,
            value=str(self.tag1.pk),
        )
        with (
            mock.patch("documents.tasks.drain_search_index.apply_async"),
            self.captureOnCommitCallbacks(execute=True),
        ):
            response = self.client.post(
                f"/api/tags/{self.tag2.pk}/merge/",
                {"selected_ids": [self.tag1.pk, self.tag2.pk, self.tag3.pk]},
                format="json",
            )
        assert response.status_code == 204
        assert PendingIndexUpdate.objects.get().pk == doc.pk
        assert update.call_args.kwargs["kwargs"]["document_ids"] == [doc.pk]
        for item in (doc, trash):
            assert set(item.tags.all()) == {parent, self.tag2}
        assert list(action.assign_tags.all()) == [self.tag2]
        assert list(trigger.filter_has_not_tags.all()) == [self.tag2]
        rule.refresh_from_db()
        assert rule.value == str(self.tag2.pk)
        assert not Tag.objects.filter(is_inbox_tag=True).exists()
        assert Tag.get_or_create_by_name(name__iexact="T1") == (self.tag2, False)
        response = self.client.get("/api/tags/", {"name__icontains": "t1"})
        assert response.data["count"] == 1
        assert response.data["results"][0]["synonyms"] == ["t1", "t3"]
        response = self.client.post(
            "/api/tags/",
            {"name": "t1", "owner": None},
            format="json",
        )
        assert response.status_code == 400
        new_doc = DocumentFactory()
        response = self.client.patch(
            f"/api/documents/{new_doc.pk}/",
            {"tags": [self.tag1.pk, self.tag2.pk]},
            format="json",
        )
        assert response.status_code == 200
        assert set(new_doc.tags.all()) == {parent, self.tag2}

    def test_merge_rolls_back_if_index_queue_fails(self) -> None:
        doc = DocumentFactory(correspondent=self.c1)
        with (
            mock.patch(
                "documents.metadata_merge.queue_index_updates",
                side_effect=RuntimeError("queue unavailable"),
            ),
            self.assertRaisesRegex(RuntimeError, "queue unavailable"),
        ):
            self.client.post(
                f"/api/correspondents/{self.c2.pk}/merge/",
                {"selected_ids": [self.c1.pk, self.c2.pk]},
                format="json",
            )
        doc.refresh_from_db()
        self.assertEqual(doc.correspondent_id, self.c1.pk)

    def test_merge_single_value_metadata_and_old_upload_ids(self) -> None:
        doc = DocumentFactory(correspondent=self.c1, document_type=self.dt1)
        action = WorkflowAction.objects.create(assign_correspondent=self.c1)
        for resource, old, target, keep in (
            ("correspondents", self.c1, self.c2, True),
            ("document_types", self.dt1, self.dt2, False),
        ):
            response = self.client.post(
                f"/api/{resource}/{target.pk}/merge/",
                {"selected_ids": [old.pk, target.pk], "keep_synonyms": keep},
                format="json",
            )
            assert response.status_code == 204
        doc.refresh_from_db()
        action.refresh_from_db()
        assert doc.correspondent == action.assign_correspondent == self.c2
        assert doc.document_type == self.dt2
        assert not DocumentType.all_objects.filter(pk=self.dt1.pk).exists()
        assert (
            PostDocumentSerializer().fields["correspondent"].run_validation(self.c1.pk)
            == self.c2
        )
        response = self.client.post(
            f"/api/correspondents/{self.c3.pk}/merge/",
            {"selected_ids": [self.c2.pk, self.c3.pk]},
            format="json",
        )
        assert response.status_code == 204
        assert Correspondent.resolve(self.c1.pk) == self.c3

    def test_merge_rejects_target_outside_selection(self) -> None:
        doc = DocumentFactory(correspondent=self.c1)
        response = self.client.post(
            f"/api/correspondents/{self.c3.pk}/merge/",
            {"selected_ids": [self.c1.pk, self.c2.pk]},
            format="json",
        )
        assert response.status_code == 400
        doc.refresh_from_db()
        assert doc.correspondent_id == self.c1.pk
        assert Correspondent.objects.count() == 3

    def test_merge_refuses_invalid_selections_and_inaccessible_documents(self) -> None:
        self.tag3.tn_parent = self.tag1
        self.tag3.save()
        url = f"/api/tags/{self.tag2.pk}/merge/"
        for ids in (
            [],
            [self.tag2.pk],
            [self.tag1.pk, self.tag2.pk],
            [self.tag2.pk, self.tag3.pk, self.tag3.pk],
        ):
            response = self.client.post(url, {"selected_ids": ids}, format="json")
            assert response.status_code == 400
        user = UserFactory()
        grant_global(user, "view_tag", "change_tag", "delete_tag", "change_document")
        self.client.force_authenticate(user)
        doc = DocumentFactory(owner=UserFactory())
        doc.tags.add(self.tag3)
        response = self.client.post(
            url,
            {"selected_ids": [self.tag2.pk, self.tag3.pk]},
            format="json",
        )
        assert response.status_code == 403
        assert list(doc.tags.all()) == [self.tag3]

    def test_manage_synonyms_preserves_ids_and_existing_documents(self) -> None:
        doc = DocumentFactory()
        doc.tags.add(self.tag1)
        url = f"/api/tags/{self.tag1.pk}/"
        response = self.client.patch(
            url,
            {
                "synonym_changes": [
                    {"action": "add", "name": name}
                    for name in ("Old", "Move", "Split", "Delete")
                ],
            },
            format="json",
        )
        assert response.status_code == 200
        assert set(response.data["synonyms"]) == {"Old", "Move", "Split", "Delete"}
        ids = dict(
            Tag.all_objects.filter(canonical=self.tag1).values_list("name", "pk"),
        )
        response = self.client.patch(
            url,
            {
                "synonym_changes": [
                    {"action": "rename", "name": "Old", "new_name": "New"},
                    {"action": "move", "name": "Move", "target_id": self.tag2.pk},
                    {"action": "promote", "name": "Split"},
                    {"action": "remove", "name": "Delete"},
                ],
            },
            format="json",
        )
        assert response.status_code == 200
        assert response.data["synonyms"] == ["New"]
        assert Tag.all_objects.get(pk=ids["Old"]).name == "New"
        assert Tag.resolve(ids["Move"]) == self.tag2
        assert Tag.objects.get(pk=ids["Split"]).matching_algorithm == Tag.MATCH_NONE
        assert not Tag.all_objects.filter(pk=ids["Delete"]).exists()
        assert list(doc.tags.all()) == [self.tag1]

    def test_invalid_synonym_rolls_back_metadata_and_other_changes(self) -> None:
        for resource, item, other in (
            ("correspondents", self.c1, self.c2),
            ("document_types", self.dt1, self.dt2),
        ):
            original = item.name
            response = self.client.patch(
                f"/api/{resource}/{item.pk}/",
                {
                    "name": "Changed",
                    "synonym_changes": [
                        {"action": "add", "name": "First"},
                        {"action": "add", "name": other.name},
                    ],
                },
                format="json",
            )
            assert response.status_code == 400
            assert "synonym_changes" in response.data
            item.refresh_from_db()
            assert item.name == original
            assert not type(item).all_objects.filter(canonical=item).exists()

    def test_synonym_management_requires_owner_and_valid_destination(self) -> None:
        owner = UserFactory()
        tag = Tag.objects.create(owner=owner, name="Owned")
        alias = Tag.all_objects.create(owner=owner, name="Alias", canonical=tag)
        url = f"/api/tags/{tag.pk}/"
        change = {"action": "move", "name": "Alias", "target_id": self.tag2.pk}
        response = self.client.patch(url, {"synonym_changes": [change]}, format="json")
        assert response.status_code == 400
        editor = UserFactory()
        grant_global(editor, "view_tag", "change_tag", "delete_tag")
        grant_object(editor, tag, "view_tag", "change_tag")
        self.client.force_authenticate(editor)
        response = self.client.patch(
            url,
            {"synonym_changes": [{"action": "remove", "name": "Alias"}]},
            format="json",
        )
        assert response.status_code == 403
        assert Tag.resolve(alias.pk) == tag

    def test_object_filters(self) -> None:
        response = self.client.get(
            f"/api/tags/?id={self.tag2.id}",
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        results = response.data["results"]
        self.assertEqual(len(results), 1)

        response = self.client.get(
            f"/api/tags/?id__in={self.tag1.id},{self.tag3.id}",
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        results = response.data["results"]
        self.assertEqual(len(results), 2)

        response = self.client.get(
            f"/api/correspondents/?id={self.c2.id}",
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        results = response.data["results"]
        self.assertEqual(len(results), 1)

        response = self.client.get(
            f"/api/correspondents/?id__in={self.c1.id},{self.c3.id}",
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        results = response.data["results"]
        self.assertEqual(len(results), 2)

        response = self.client.get(
            f"/api/document_types/?id={self.dt1.id}",
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        results = response.data["results"]
        self.assertEqual(len(results), 1)

        response = self.client.get(
            f"/api/document_types/?id__in={self.dt1.id},{self.dt2.id}",
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        results = response.data["results"]
        self.assertEqual(len(results), 2)

        response = self.client.get(
            f"/api/storage_paths/?id={self.sp1.id}",
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        results = response.data["results"]
        self.assertEqual(len(results), 1)

        response = self.client.get(
            f"/api/storage_paths/?id__in={self.sp1.id},{self.sp2.id}",
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        results = response.data["results"]
        self.assertEqual(len(results), 2)

    def test_correspondent_last_correspondence(self) -> None:
        """
        GIVEN:
            - Correspondent with documents
        WHEN:
            - API is called
        THEN:
            - Last correspondence date is returned only if requested for list, and for detail
            - The date is scoped to documents the requesting user may view
        """

        Document.objects.create(
            mime_type="application/pdf",
            correspondent=self.c1,
            created=datetime.date(2022, 1, 1),
            checksum="123",
        )
        Document.objects.create(
            mime_type="application/pdf",
            correspondent=self.c1,
            created=datetime.date(2022, 1, 2),
            checksum="456",
        )

        # Only if requested for list
        response = self.client.get(
            "/api/correspondents/",
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        results = response.data["results"]
        self.assertNotIn("last_correspondence", results[0])

        response = self.client.get(
            "/api/correspondents/?last_correspondence=true",
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        results = response.data["results"]
        self.assertIn(
            "2022-01-02",
            results[0]["last_correspondence"],
        )

        # Included in detail by default
        response = self.client.get(
            f"/api/correspondents/{self.c1.id}/",
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertIn(
            "2022-01-02",
            response.data["last_correspondence"],
        )

        # A newer document owned by another user must not leak through the
        # aggregate for a non-superuser who cannot view it
        other = UserFactory(username="other")
        Document.objects.create(
            mime_type="application/pdf",
            correspondent=self.c1,
            created=datetime.date(2023, 6, 1),
            checksum="hidden",
            owner=other,
        )

        user = UserFactory(username="regular")
        grant_global(user, "view_correspondent")
        self.client.force_authenticate(user=user)

        response = self.client.get("/api/correspondents/?last_correspondence=true")
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        result = next(r for r in response.data["results"] if r["id"] == self.c1.id)
        self.assertIn("2022-01-02", result["last_correspondence"])

        response = self.client.get(f"/api/correspondents/{self.c1.id}/")
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertIn("2022-01-02", response.data["last_correspondence"])

    def test_paginated_objects_include_all_only_for_legacy_version(self) -> None:
        response_v10 = self.client.get("/api/correspondents/")
        self.assertEqual(response_v10.status_code, status.HTTP_200_OK)
        self.assertNotIn("all", response_v10.data)

        response_v9 = self.client.get(
            "/api/correspondents/",
            headers={"Accept": "application/json; version=9"},
        )
        self.assertEqual(response_v9.status_code, status.HTTP_200_OK)
        self.assertIn("all", response_v9.data)
        self.assertCountEqual(
            response_v9.data["all"],
            [self.c1.id, self.c2.id, self.c3.id],
        )


class TestApiStoragePaths(DirectoriesMixin, APITestCase):
    ENDPOINT = "/api/storage_paths/"

    def setUp(self) -> None:
        super().setUp()

        user = UserFactory(username="temp_admin", superuser=True)
        self.client.force_authenticate(user=user)

        self.sp1 = StoragePath.objects.create(name="sp1", path="Something/{checksum}")

    def test_api_get_storage_path(self) -> None:
        """
        GIVEN:
            - API request to get all storage paths
        WHEN:
            - API is called
        THEN:
            - Existing storage paths are returned
        """
        response = self.client.get(self.ENDPOINT, format="json")

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(response.data["count"], 1)

        resp_storage_path = response.data["results"][0]
        self.assertEqual(resp_storage_path["id"], self.sp1.id)
        self.assertEqual(resp_storage_path["path"], self.sp1.path)

    def test_api_create_storage_path(self) -> None:
        """
        GIVEN:
            - API request to create a storage paths
        WHEN:
            - API is called
        THEN:
            - Correct HTTP response
            - New storage path is created
        """
        response = self.client.post(
            self.ENDPOINT,
            json.dumps(
                {
                    "name": "A storage path",
                    "path": "Somewhere/{asn}",
                },
            ),
            content_type="application/json",
        )
        self.assertEqual(response.status_code, status.HTTP_201_CREATED)
        self.assertEqual(StoragePath.objects.count(), 2)

    def test_api_create_invalid_storage_path(self) -> None:
        """
        GIVEN:
            - API request to create a storage paths
            - Storage path format is incorrect
        WHEN:
            - API is called
        THEN:
            - Correct HTTP 400 response
            - No storage path is created
        """
        response = self.client.post(
            self.ENDPOINT,
            json.dumps(
                {
                    "name": "Another storage path",
                    "path": "Somewhere/{correspdent}",
                },
            ),
            content_type="application/json",
        )
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(StoragePath.objects.count(), 1)

    def test_api_create_storage_path_rejects_traversal(self) -> None:
        """
        GIVEN:
            - API request to create a storage paths
            - Storage path attempts directory traversal
        WHEN:
            - API is called
        THEN:
            - Correct HTTP 400 response
            - No storage path is created
        """
        response = self.client.post(
            self.ENDPOINT,
            json.dumps(
                {
                    "name": "Traversal path",
                    "path": "../../../../../tmp/proof",
                },
            ),
            content_type="application/json",
        )
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(StoragePath.objects.count(), 1)

    def test_api_storage_path_placeholders(self) -> None:
        """
        GIVEN:
            - API request to create a storage path with placeholders
            - Storage path is valid
        WHEN:
            - API is called
        THEN:
            - Correct HTTP response
            - New storage path is created
        """
        response = self.client.post(
            self.ENDPOINT,
            json.dumps(
                {
                    "name": "Storage path with placeholders",
                    "path": "{title}/{correspondent}/{document_type}/{created}/{created_year}"
                    "/{created_year_short}/{created_month}/{created_month_name}"
                    "/{created_month_name_short}/{created_day}/{added}/{added_year}"
                    "/{added_year_short}/{added_month}/{added_month_name}"
                    "/{added_month_name_short}/{added_day}/{asn}"
                    "/{tag_list}/{owner_username}/{original_name}/{doc_pk}/",
                },
            ),
            content_type="application/json",
        )
        self.assertEqual(response.status_code, status.HTTP_201_CREATED)
        self.assertEqual(StoragePath.objects.count(), 2)

    @mock.patch("documents.bulk_edit.bulk_update_documents.apply_async")
    def test_api_update_storage_path(self, bulk_update_mock) -> None:
        """
        GIVEN:
            - API request to get all storage paths
        WHEN:
            - API is called
        THEN:
            - Existing storage paths are returned
        """
        document = Document.objects.create(
            mime_type="application/pdf",
            storage_path=self.sp1,
        )
        response = self.client.patch(
            f"{self.ENDPOINT}{self.sp1.pk}/",
            data={
                "path": "somewhere/{created} - {title}",
            },
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK)

        bulk_update_mock.assert_called_once()

        self.assertCountEqual(
            [document.pk],
            bulk_update_mock.call_args.kwargs["kwargs"]["document_ids"],
        )

    @mock.patch("documents.bulk_edit.bulk_update_documents.apply_async")
    def test_api_delete_storage_path(self, bulk_update_mock) -> None:
        """
        GIVEN:
            - API request to delete a storage
        WHEN:
            - API is called
        THEN:
            - Documents using the storage path are updated
        """
        document = Document.objects.create(
            mime_type="application/pdf",
            storage_path=self.sp1,
        )
        response = self.client.delete(
            f"{self.ENDPOINT}{self.sp1.pk}/",
        )
        self.assertEqual(response.status_code, status.HTTP_204_NO_CONTENT)

        # sp with no documents
        sp2 = StoragePath.objects.create(name="sp2", path="Something2/{checksum}")
        response = self.client.delete(
            f"{self.ENDPOINT}{sp2.pk}/",
        )
        self.assertEqual(response.status_code, status.HTTP_204_NO_CONTENT)

        # only called once
        bulk_update_mock.assert_called_once()
        self.assertCountEqual(
            [document.pk],
            bulk_update_mock.call_args.kwargs["kwargs"]["document_ids"],
        )

    def test_test_storage_path(self) -> None:
        """
        GIVEN:
            - API request to test a storage path
        WHEN:
            - API is called
        THEN:
            - Correct HTTP response
            - Correct response data
        """
        document = Document.objects.create(
            mime_type="application/pdf",
            storage_path=self.sp1,
            title="Something",
            checksum="123",
        )
        response = self.client.post(
            f"{self.ENDPOINT}test/",
            json.dumps(
                {
                    "document": document.id,
                    "path": "path/{{ title }}",
                },
            ),
            content_type="application/json",
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(response.data, "path/Something.pdf")

    def test_test_storage_path_respects_none_placeholder_setting(self) -> None:
        """
        GIVEN:
            - A storage path template referencing an empty field
        WHEN:
            - Testing the template before and after enabling remove-none
        THEN:
            - The preview shows "none" by default and drops the placeholder when configured
        """
        document = Document.objects.create(
            mime_type="application/pdf",
            storage_path=self.sp1,
            title="Something",
            checksum="123",
        )
        payload = json.dumps(
            {
                "document": document.id,
                "path": "folder/{{ correspondent }}/{{ title }}",
            },
        )

        response = self.client.post(
            f"{self.ENDPOINT}test/",
            payload,
            content_type="application/json",
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(response.data, "folder/none/Something.pdf")

        with override_settings(FILENAME_FORMAT_REMOVE_NONE=True):
            response = self.client.post(
                f"{self.ENDPOINT}test/",
                payload,
                content_type="application/json",
            )
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(response.data, "folder/Something.pdf")

    def test_test_storage_path_requires_document_view_permission(self) -> None:
        owner = UserFactory(username="owner")
        unprivileged = UserFactory(username="unprivileged")
        grant_global(unprivileged, "view_document")
        document = Document.objects.create(
            mime_type="application/pdf",
            owner=owner,
            title="Sensitive",
            checksum="123",
        )
        self.client.force_authenticate(user=unprivileged)
        response = self.client.post(
            f"{self.ENDPOINT}test/",
            json.dumps(
                {
                    "document": document.id,
                    "path": "path/{{ title }}",
                },
            ),
            content_type="application/json",
        )
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn("document", response.data)

    def test_test_storage_path_allows_shared_document_view_permission(self) -> None:
        owner = UserFactory(username="owner")
        viewer = UserFactory(username="viewer")
        document = Document.objects.create(
            mime_type="application/pdf",
            owner=owner,
            title="Shared",
            checksum="123",
        )
        grant_object(viewer, document, "view_document")

        self.client.force_authenticate(user=viewer)
        response = self.client.post(
            f"{self.ENDPOINT}test/",
            json.dumps(
                {
                    "document": document.id,
                    "path": "path/{{ title }}",
                },
            ),
            content_type="application/json",
        )
        self.assertEqual(response.status_code, status.HTTP_403_FORBIDDEN)

        grant_global(viewer, "view_document")
        viewer = User.objects.get(pk=viewer.pk)
        self.client.force_authenticate(user=viewer)
        response = self.client.post(
            f"{self.ENDPOINT}test/",
            json.dumps(
                {
                    "document": document.id,
                    "path": "path/{{ title }}",
                },
            ),
            content_type="application/json",
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(response.data, "path/Shared.pdf")

    def test_test_storage_path_prefers_existing_filename_extension(self) -> None:
        document = Document.objects.create(
            mime_type="image/jpeg",
            filename="existing/Document.jpeg",
            title="Something",
            checksum="123",
        )
        response = self.client.post(
            f"{self.ENDPOINT}test/",
            json.dumps(
                {
                    "document": document.id,
                    "path": "path/{{ title }}",
                },
            ),
            content_type="application/json",
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(response.data, "path/Something.jpeg")

    def test_test_storage_path_exposes_basic_document_context_but_not_sensitive_owner_data(
        self,
    ) -> None:
        owner = UserFactory(
            username="owner",
            password="password",
            email="owner@example.com",
        )
        grant_global(owner, "view_document")
        document = Document.objects.create(
            mime_type="application/pdf",
            owner=owner,
            title="Document",
            content="Top secret content",
            page_count=2,
            checksum="123",
        )
        self.client.force_authenticate(user=owner)

        response = self.client.post(
            f"{self.ENDPOINT}test/",
            json.dumps(
                {
                    "document": document.id,
                    "path": "{{ document.owner.username }}",
                },
            ),
            content_type="application/json",
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(response.data, "owner.pdf")

        for expression, expected in (
            ("{{ document.content }}", "Top secret content.pdf"),
            ("{{ document.id }}", f"{document.id}.pdf"),
            ("{{ document.page_count }}", "2.pdf"),
        ):
            response = self.client.post(
                f"{self.ENDPOINT}test/",
                json.dumps(
                    {
                        "document": document.id,
                        "path": expression,
                    },
                ),
                content_type="application/json",
            )
            self.assertEqual(response.status_code, status.HTTP_200_OK)
            self.assertEqual(response.data, expected)

        for expression in (
            "{{ document.owner.password }}",
            "{{ document.owner.email }}",
        ):
            response = self.client.post(
                f"{self.ENDPOINT}test/",
                json.dumps(
                    {
                        "document": document.id,
                        "path": expression,
                    },
                ),
                content_type="application/json",
            )
            self.assertEqual(response.status_code, status.HTTP_200_OK)
            self.assertIsNone(response.data)

    def test_test_storage_path_includes_related_objects_for_visible_document(
        self,
    ) -> None:
        owner = UserFactory(username="owner")
        viewer = UserFactory(username="viewer")
        private_correspondent = Correspondent.objects.create(
            name="Private Correspondent",
            owner=owner,
        )
        document = Document.objects.create(
            mime_type="application/pdf",
            owner=owner,
            correspondent=private_correspondent,
            title="Document",
            checksum="123",
        )
        grant_object(viewer, document, "view_document")
        grant_global(viewer, "view_document")

        self.client.force_authenticate(user=viewer)
        response = self.client.post(
            f"{self.ENDPOINT}test/",
            json.dumps(
                {
                    "document": document.id,
                    "path": "{{ correspondent }}",
                },
            ),
            content_type="application/json",
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(response.data, "Private Correspondent.pdf")

        response = self.client.post(
            f"{self.ENDPOINT}test/",
            json.dumps(
                {
                    "document": document.id,
                    "path": (
                        "{{ document.correspondent.name if document.correspondent else 'none' }}"
                    ),
                },
            ),
            content_type="application/json",
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(response.data, "Private Correspondent.pdf")

    def test_test_storage_path_superuser_can_view_private_related_objects(self) -> None:
        owner = UserFactory(username="owner")
        private_correspondent = Correspondent.objects.create(
            name="Private Correspondent",
            owner=owner,
        )
        document = Document.objects.create(
            mime_type="application/pdf",
            owner=owner,
            correspondent=private_correspondent,
            title="Document",
            checksum="123",
        )

        response = self.client.post(
            f"{self.ENDPOINT}test/",
            json.dumps(
                {
                    "document": document.id,
                    "path": (
                        "{{ document.correspondent.name if document.correspondent else 'none' }}"
                    ),
                },
            ),
            content_type="application/json",
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(response.data, "Private Correspondent.pdf")

    def test_test_storage_path_includes_doc_type_storage_path_and_tags(
        self,
    ) -> None:
        owner = UserFactory(username="owner")
        viewer = UserFactory(username="viewer")
        private_document_type = DocumentType.objects.create(
            name="Private Type",
            owner=owner,
        )
        private_storage_path = StoragePath.objects.create(
            name="Private Storage Path",
            path="private/path",
            owner=owner,
        )
        private_tag = Tag.objects.create(
            name="Private Tag",
            owner=owner,
        )
        document = Document.objects.create(
            mime_type="application/pdf",
            owner=owner,
            document_type=private_document_type,
            storage_path=private_storage_path,
            title="Document",
            checksum="123",
        )
        document.tags.add(private_tag)
        grant_object(viewer, document, "view_document")
        grant_global(viewer, "view_document")

        self.client.force_authenticate(user=viewer)
        response = self.client.post(
            f"{self.ENDPOINT}test/",
            json.dumps(
                {
                    "document": document.id,
                    "path": (
                        "{{ document.document_type.name if document.document_type else 'none' }}/"
                        "{{ document.storage_path.path if document.storage_path else 'none' }}/"
                        "{{ document.tags[0].name if document.tags else 'none' }}"
                    ),
                },
            ),
            content_type="application/json",
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(response.data, "Private Type/private/path/Private Tag.pdf")

        response = self.client.post(
            f"{self.ENDPOINT}test/",
            json.dumps(
                {
                    "document": document.id,
                    "path": "{{ document_type }}/{{ tag_list if tag_list else 'none' }}",
                },
            ),
            content_type="application/json",
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(response.data, "Private Type/Private Tag.pdf")

    def test_test_storage_path_includes_custom_fields_for_visible_document(
        self,
    ) -> None:
        owner = UserFactory(username="owner")
        viewer = UserFactory(username="viewer")
        document = Document.objects.create(
            mime_type="application/pdf",
            owner=owner,
            title="Document",
            checksum="123",
        )
        custom_field = CustomField.objects.create(
            name="Secret Number",
            data_type=CustomField.FieldDataType.INT,
        )
        CustomFieldInstance.objects.create(
            document=document,
            field=custom_field,
            value_int=42,
        )
        grant_object(viewer, document, "view_document")
        grant_global(viewer, "view_document")

        self.client.force_authenticate(user=viewer)
        response = self.client.post(
            f"{self.ENDPOINT}test/",
            json.dumps(
                {
                    "document": document.id,
                    "path": "{{ custom_fields | get_cf_value('Secret Number', 'none') }}",
                },
            ),
            content_type="application/json",
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(response.data, "42.pdf")


class TestBulkEditObjects(APITestCase):
    # See test_api_permissions.py for bulk tests on permissions
    def setUp(self) -> None:
        super().setUp()

        self.temp_admin = UserFactory(username="temp_admin", superuser=True)
        self.client.force_authenticate(user=self.temp_admin)

        self.t1 = Tag.objects.create(name="t1")
        self.t2 = Tag.objects.create(name="t2")
        self.c1 = Correspondent.objects.create(name="c1")
        self.dt1 = DocumentType.objects.create(name="dt1")
        self.sp1 = StoragePath.objects.create(name="sp1")
        self.user1 = User.objects.create(username="user1")
        self.user2 = User.objects.create(username="user2")
        self.user3 = User.objects.create(username="user3")

    def test_bulk_objects_delete(self) -> None:
        """
        GIVEN:
            - Existing objects
        WHEN:
            - bulk_edit_objects API endpoint is called with delete operation
        THEN:
            - Objects are deleted
        """
        response = self.client.post(
            "/api/bulk_edit_objects/",
            json.dumps(
                {
                    "objects": [self.t1.id, self.t2.id],
                    "object_type": "tags",
                    "operation": "delete",
                },
            ),
            content_type="application/json",
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(Tag.objects.count(), 0)

        response = self.client.post(
            "/api/bulk_edit_objects/",
            json.dumps(
                {
                    "objects": [self.c1.id],
                    "object_type": "correspondents",
                    "operation": "delete",
                },
            ),
            content_type="application/json",
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(Correspondent.objects.count(), 0)

        response = self.client.post(
            "/api/bulk_edit_objects/",
            json.dumps(
                {
                    "objects": [self.dt1.id],
                    "object_type": "document_types",
                    "operation": "delete",
                },
            ),
            content_type="application/json",
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(DocumentType.objects.count(), 0)

        response = self.client.post(
            "/api/bulk_edit_objects/",
            json.dumps(
                {
                    "objects": [self.sp1.id],
                    "object_type": "storage_paths",
                    "operation": "delete",
                },
            ),
            content_type="application/json",
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(StoragePath.objects.count(), 0)

    def test_bulk_objects_set_permissions_batched_across_object_count(
        self,
    ) -> None:
        """
        GIVEN:
            - Many tags are being bulk-edited to set permissions at once
        WHEN:
            - bulk_edit_objects API endpoint is called with set_permissions
              operation over a small batch vs. a much larger one
        THEN:
            - Permissions are applied correctly at both scales
            - Query count does not grow with the number of tags, i.e. each
              user/group is applied across all tags with one batched call
              rather than one call per (tag, identity) pair
        """
        group1 = Group.objects.create(name="perm-group")
        permissions = {
            "view": {"users": [self.user1.id, self.user2.id], "groups": [group1.id]},
            "change": {"users": [self.user1.id], "groups": [group1.id]},
        }

        def run_with_n_tags(n: int) -> int:
            tags = [Tag.objects.create(name=f"perm-tag-{n}-{i}") for i in range(n)]
            with CaptureQueriesContext(connection) as ctx:
                response = self.client.post(
                    "/api/bulk_edit_objects/",
                    json.dumps(
                        {
                            "objects": [t.id for t in tags],
                            "object_type": "tags",
                            "operation": "set_permissions",
                            "permissions": permissions,
                            "merge": False,
                        },
                    ),
                    content_type="application/json",
                )
            self.assertEqual(response.status_code, status.HTTP_200_OK)
            for tag in tags:
                self.assertEqual(get_users_with_perms(tag).count(), 2)
                self.assertEqual(get_groups_with_perms(tag).count(), 1)
            return len(ctx.captured_queries)

        small_batch_queries = run_with_n_tags(5)
        large_batch_queries = run_with_n_tags(50)

        # A tolerance rather than equality, matching the N+1 check in
        # test_views.py: bulk_create's batch_size caps rows per INSERT, so a
        # large enough selection does legitimately add statements, and the
        # per-process ContentType cache makes the first run carry an extra
        # query. Neither can hide a regression to per-object assignment,
        # which would be ~10x the small-batch count here.
        self.assertLessEqual(
            large_batch_queries,
            small_batch_queries + 5,
            "Permission assignment appears to scale with object count: "
            f"{small_batch_queries} queries for 5 tags vs. "
            f"{large_batch_queries} for 50",
        )

    def test_bulk_objects_delete_all_filtered(self) -> None:
        """
        GIVEN:
            - Existing objects that can be filtered by name
        WHEN:
            - bulk_edit_objects API endpoint is called with all=true and filters
        THEN:
            - Matching objects are deleted without passing explicit IDs
        """
        Correspondent.objects.create(name="c2")

        response = self.client.post(
            "/api/bulk_edit_objects/",
            json.dumps(
                {
                    "all": True,
                    "filters": {"name__icontains": "c"},
                    "object_type": "correspondents",
                    "operation": "delete",
                },
            ),
            content_type="application/json",
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(Correspondent.objects.count(), 0)

    def test_bulk_objects_delete_all_filtered_tags_includes_descendants(self) -> None:
        """
        GIVEN:
            - Root tag with descendants
        WHEN:
            - bulk_edit_objects API endpoint is called with all=true
        THEN:
            - Root tags and descendants are deleted
        """
        parent = Tag.objects.create(name="parent")
        child = Tag.objects.create(name="child", tn_parent=parent)

        response = self.client.post(
            "/api/bulk_edit_objects/",
            json.dumps(
                {
                    "all": True,
                    "filters": {"is_root": True},
                    "object_type": "tags",
                    "operation": "delete",
                },
            ),
            content_type="application/json",
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertFalse(Tag.objects.filter(id=parent.id).exists())
        self.assertFalse(Tag.objects.filter(id=child.id).exists())

    def test_bulk_edit_object_permissions_insufficient_global_perms(self) -> None:
        """
        GIVEN:
            - Existing objects, user does not have global delete permissions
        WHEN:
            - bulk_edit_objects API endpoint is called with delete operation
        THEN:
            - User is not able to delete objects
        """
        self.client.force_authenticate(user=self.user1)

        response = self.client.post(
            "/api/bulk_edit_objects/",
            json.dumps(
                {
                    "objects": [self.t1.id, self.t2.id],
                    "object_type": "tags",
                    "operation": "delete",
                },
            ),
            content_type="application/json",
        )

        self.assertEqual(response.status_code, status.HTTP_403_FORBIDDEN)
        self.assertEqual(response.content, b"Insufficient permissions")

    def test_bulk_edit_object_permissions_sufficient_global_perms(self) -> None:
        """
        GIVEN:
            - Existing objects, user does have global delete permissions
        WHEN:
            - bulk_edit_objects API endpoint is called with delete operation
        THEN:
            - User is able to delete objects
        """
        grant_global(self.user1, "delete_tag")
        self.user1.save()
        self.client.force_authenticate(user=self.user1)

        response = self.client.post(
            "/api/bulk_edit_objects/",
            json.dumps(
                {
                    "objects": [self.t1.id, self.t2.id],
                    "object_type": "tags",
                    "operation": "delete",
                },
            ),
            content_type="application/json",
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK)

    def test_bulk_edit_object_permissions_insufficient_object_perms(self) -> None:
        """
        GIVEN:
            - Objects owned by user other than logged in user
        WHEN:
            - bulk_edit_objects API endpoint is called with delete operation
        THEN:
            - User is not able to delete objects
        """
        self.t2.owner = User.objects.get(username="temp_admin")
        self.t2.save()

        grant_global(self.user1, "delete_tag")
        self.user1.save()
        self.client.force_authenticate(user=self.user1)

        response = self.client.post(
            "/api/bulk_edit_objects/",
            json.dumps(
                {
                    "objects": [self.t1.id, self.t2.id],
                    "object_type": "tags",
                    "operation": "delete",
                },
            ),
            content_type="application/json",
        )

        self.assertEqual(response.status_code, status.HTTP_403_FORBIDDEN)
        self.assertEqual(response.content, b"Insufficient permissions")

    def test_bulk_edit_all_filtered_permissions_insufficient_object_perms(
        self,
    ) -> None:
        """
        GIVEN:
            - Filter-matching objects include one that the user cannot edit
        WHEN:
            - bulk_edit_objects API endpoint is called with all=true
        THEN:
            - Operation applies only to editable objects
        """
        self.t2.owner = User.objects.get(username="temp_admin")
        self.t2.save()

        grant_global(self.user1, "delete_tag")
        self.user1.save()
        self.client.force_authenticate(user=self.user1)

        response = self.client.post(
            "/api/bulk_edit_objects/",
            json.dumps(
                {
                    "all": True,
                    "filters": {"name__icontains": "t"},
                    "object_type": "tags",
                    "operation": "delete",
                },
            ),
            content_type="application/json",
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertTrue(Tag.objects.filter(id=self.t2.id).exists())
        self.assertFalse(Tag.objects.filter(id=self.t1.id).exists())
