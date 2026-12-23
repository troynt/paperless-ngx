"""Bounded, read-only metadata projections for document lists and pickers."""

from hashlib import sha256

from django.core import signing
from django.db.models import Exists
from django.db.models import OuterRef
from django.db.models import Q
from django.db.models.functions import Lower
from django.utils.cache import get_conditional_response
from django.utils.cache import patch_vary_headers
from drf_spectacular.utils import OpenApiParameter
from drf_spectacular.utils import extend_schema
from rest_framework import serializers
from rest_framework.decorators import action
from rest_framework.exceptions import ValidationError
from rest_framework.renderers import JSONRenderer
from rest_framework.response import Response

from documents.models import MergeableModel
from documents.models import Tag
from documents.permissions import restrict_queryset_to_visible
from documents.serialisers import TagSerializer

MAX_OPTION_IDS = 200


def option_ids(params):
    if "option_ids" not in params:
        return None
    values = params["option_ids"].split(",")
    if len(values) > MAX_OPTION_IDS or not all(
        value.isascii() and value.isdecimal() and len(value) <= 10 for value in values
    ):
        raise ValidationError({"option_ids": "Expected up to 200 comma-separated IDs."})
    return {int(value) for value in values}


def _tag_rows(visible, rows):
    # Fetch ancestors once per level, never all descendants of a match.
    known = {row["id"]: row for row in rows}
    ancestors = []
    frontier = rows
    for _ in range(Tag.MAX_NESTING_DEPTH - 1):
        missing = {r["tn_parent_id"] for r in frontier} - known.keys() - {None}
        if not missing:
            break
        frontier = list(visible.filter(pk__in=missing).order_by("pk"))
        ancestors.extend(frontier)
        known.update((row["id"], row) for row in frontier)
    serializer = TagSerializer()
    for row in known.values():
        parent = row.pop("tn_parent_id")
        row["parent"] = parent if parent in known else None
        row["text_color"] = serializer.get_text_color(Tag(color=row["color"]))
    return ancestors


class MetadataOptionsMixin:
    @extend_schema(
        parameters=[
            OpenApiParameter("limit", int),
            OpenApiParameter("cursor", str),
            OpenApiParameter("q", str),
            OpenApiParameter("parent", int),
            OpenApiParameter("option_ids", str),
        ],
        responses={200: dict},
    )
    @action(
        detail=False,
        methods=["get"],
        url_path="options",
        pagination_class=None,
        filter_backends=(),
    )
    def metadata_options(self, request):
        """List visible options, search all levels, or resolve specific IDs."""
        params = request.query_params
        model = self.model
        visible = restrict_queryset_to_visible(
            model.objects.all(),
            request.user,
            f"view_{model._meta.model_name}",
        ).order_by()
        fields = ["id", "name"]
        if model is Tag:
            fields.extend(["color", "is_inbox_tag", "tn_parent_id", "has_children"])
            visible = visible.annotate(
                has_children=Exists(visible.filter(tn_parent_id=OuterRef("pk"))),
            )
        candidates = visible.alias(sort_name=Lower("name"))
        ids = option_ids(params)
        query = params.get("q", "").strip()
        parent = params.get("parent")
        limit = serializers.IntegerField(min_value=1, max_value=100).run_validation(
            params.get("limit", 50),
        )
        if ids is not None:
            candidates = candidates.filter(pk__in=ids)
            limit = MAX_OPTION_IDS
        elif query:
            if len(query) > 256:
                raise ValidationError({"q": "Search text exceeds 256 characters."})
            predicate = Q(name__icontains=query)
            if issubclass(model, MergeableModel):
                predicate |= Q(
                    pk__in=model.all_objects.filter(
                        canonical_id__isnull=False,
                        name__icontains=query,
                    ).values("canonical_id"),
                )
            candidates = candidates.filter(predicate)
        elif model is Tag:
            if parent is None:
                # Visible children with an inaccessible parent are roots here.
                candidates = candidates.filter(
                    ~Exists(visible.filter(pk=OuterRef("tn_parent_id"))),
                )
            else:
                parent = serializers.IntegerField(min_value=1).run_validation(parent)
                candidates = candidates.filter(
                    tn_parent_id__in=visible.filter(pk=parent).values("pk"),
                )

        scope = [model._meta.model_name, query, parent, request.user.pk]
        signer = signing.Signer(salt="metadata-options")
        if "cursor" in params:
            try:
                cursor_scope, name, pk = signer.unsign_object(params["cursor"])
            except signing.BadSignature as exc:
                raise ValidationError({"cursor": "Invalid cursor."}) from exc
            if cursor_scope != scope or ids is not None:
                raise ValidationError({"cursor": "Cursor does not match this list."})
            candidates = candidates.filter(
                Q(sort_name__gt=name) | Q(sort_name=name, pk__gt=pk),
            )

        page = list(
            candidates.order_by("sort_name", "pk")
            .annotate(sort_name=Lower("name"))
            .values(*fields, "sort_name")[: limit + 1],
        )
        next_cursor = None
        if len(page) > limit:
            page.pop()
            last = page[-1]
            next_cursor = signer.sign_object(
                [scope, last["sort_name"], last["id"]],
            )
        for row in page:
            del row["sort_name"]
        payload = {"results": page, "next_cursor": next_cursor}
        if model is Tag:
            payload["ancestors"] = _tag_rows(visible.values(*fields), page)

        # Validate the current permission-filtered representation, not a global
        # timestamp: grants, names and ancestor changes all affect the result.
        etag = f'W/"{sha256(JSONRenderer().render(payload)).hexdigest()}"'
        response = Response(
            payload,
            headers={"ETag": etag, "Cache-Control": "private, no-cache"},
        )
        patch_vary_headers(response, ["Authorization", "Cookie", "Accept"])
        return get_conditional_response(request, etag=etag, response=response)
