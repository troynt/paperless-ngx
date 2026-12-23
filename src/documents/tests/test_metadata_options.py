from rest_framework.test import APITestCase

from documents.models import Correspondent
from documents.models import DocumentType
from documents.models import StoragePath
from documents.models import Tag
from paperless_testing.factories import DocumentFactory
from paperless_testing.factories import UserFactory
from paperless_testing.permissions import grant_global


class TestMetadataOptions(APITestCase):
    def setUp(self):
        self.user = UserFactory(superuser=True)
        self.client.force_authenticate(self.user)

    def test_bounded_flat_pages_and_synonyms(self):
        parent = Tag.objects.create(name="A")
        Tag.objects.bulk_create(
            [Tag(name=f"child {i}", tn_parent=parent) for i in range(500)],
        )
        Tag.objects.create(name="B")
        child = Tag.objects.get(name="child 1")
        Tag.all_objects.create(name="old spelling", canonical=child)
        url = "/api/tags/options/"
        page = self.client.get(url, {"limit": 1})
        self.assertEqual(page.status_code, 200)
        self.assertLess(len(page.content), 1024)
        self.assertTrue(page.data["results"][0]["has_children"])
        self.assertNotIn("children", page.data["results"][0])
        cursor = page.data["next_cursor"]
        self.assertEqual(
            self.client.get(url, {"cursor": cursor}).data["results"][0]["name"],
            "B",
        )
        self.assertEqual(self.client.get(url, {"cursor": "bad"}).status_code, 400)
        children = self.client.get(url, {"parent": parent.pk})
        self.assertEqual(len(children.data["results"]), 50)
        self.assertLess(len(children.content), 15 * 1024)
        search = self.client.get(url, {"q": "spelling"})
        self.assertEqual([r["id"] for r in search.data["results"]], [child.pk])
        self.assertEqual([r["id"] for r in search.data["ancestors"]], [parent.pk])

    def test_private_revalidation_and_hidden_parent(self):
        user = UserFactory()
        grant_global(user, "view_tag")
        self.client.force_authenticate(user)
        parent = Tag.objects.create(name="Secret", owner=self.user)
        child = Tag.objects.create(name="Visible", tn_parent=parent)
        url = "/api/tags/options/"
        response = self.client.get(url)
        self.assertIsNone(response.data["results"][0]["parent"])
        self.assertEqual(response.data["ancestors"], [])
        self.assertIn("private", response["Cache-Control"])
        headers = {"HTTP_IF_NONE_MATCH": response["ETag"]}
        self.assertEqual(self.client.get(url, **headers).status_code, 304)
        Tag.objects.filter(pk=child.pk).update(owner=self.user)
        changed = self.client.get(url, **headers)
        self.assertEqual(changed.status_code, 200)
        self.assertEqual(changed.data["results"], [])

    def test_lookup_and_scoped_counts(self):
        for model, field in (
            (Correspondent, "correspondents"),
            (DocumentType, "document_types"),
            (StoragePath, "storage_paths"),
        ):
            item = model.objects.create(name="Sender")
            response = self.client.get(
                f"/api/{field}/options/",
                {"option_ids": item.pk},
            )
            self.assertEqual(
                response.data["results"],
                [{"id": item.pk, "name": "Sender"}],
            )
        doc = DocumentFactory()
        tag = Tag.objects.create(name="One")
        doc.tags.add(tag, Tag.objects.create(name="Two"))
        params = {"field": "tags", "option_ids": tag.pk}
        counts = [{"id": tag.pk, "document_count": 1}]
        self.assertEqual(
            self.client.get("/api/documents/filter_counts/", params).data,
            counts,
        )
        response = self.client.post(
            f"/api/documents/selection_data/?field=tags&option_ids={tag.pk}",
            {"documents": [doc.pk]},
            format="json",
        )
        self.assertEqual(response.data, {"selected_tags": counts})
        second = DocumentFactory()
        second.tags.add(tag)
        response = self.client.post(
            f"/api/documents/selection_data/?field=tags&option_ids={tag.pk}",
            {"all": True, "filters": {}, "excluded_documents": [second.pk]},
            format="json",
        )
        self.assertEqual(response.data, {"selected_tags": counts})
        self.assertEqual(
            self.client.get("/api/tags/options/?option_ids=bad").status_code,
            400,
        )
