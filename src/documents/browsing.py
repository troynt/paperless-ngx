"""Count-free navigation of a filtered, permission-checked document list."""

from django.core import signing
from django.db.models import F
from django.db.models.fields.tuple_lookups import Tuple
from django.db.models.fields.tuple_lookups import TupleGreaterThan
from django.db.models.fields.tuple_lookups import TupleLessThan
from rest_framework.exceptions import NotFound
from rest_framework.exceptions import ValidationError
from rest_framework.serializers import IntegerField

from documents.models import Document

CURSOR_SALT = "documents.browse"


def stable_document_order(queryset):
    """Dashboard widgets can supply page one for cursor-based detail navigation."""
    ordering = queryset.query.order_by
    if any(key.removeprefix("-") == "id" for key in ordering):
        return queryset
    # Custom fields start with -has_field regardless of the requested direction.
    return queryset.order_by(*ordering, "-id" if ordering[-1].startswith("-") else "id")


def document_page(queryset, params, size):
    page = IntegerField(min_value=1, max_value=2**31 - 1).run_validation(
        params.get("page", 1),
    )
    ordering = queryset.query.order_by
    sort = ordering[0]
    field = sort.removeprefix("-")
    descending = sort.startswith("-")
    # Preserve existing ordering (including missing values and custom-field
    # precedence) for complex sorts. Only seek on non-null scalar keys.
    seek = field in {"created", "modified", "added", "title", "id"} and (
        ordering == (sort,) or ordering == (sort, "-id" if descending else "id")
    )

    def cursor(row, backwards):
        value = Document._meta.get_field(field).value_to_string(row)
        return signing.dumps([sort, value, row.pk, backwards], salt=CURSOR_SALT)

    backwards = False
    offset = (page - 1) * size
    if token := params.get("cursor"):
        try:
            key, value, pk, backwards = signing.loads(token, salt=CURSOR_SALT)
        except signing.BadSignature as exc:
            raise ValidationError({"cursor": ["Invalid cursor."]}) from exc
        if not seek or key != sort:
            raise ValidationError({"cursor": ["Cursor does not match ordering."]})
        less = descending != backwards
        if field == "id":
            queryset = queryset.filter(**{"pk__lt" if less else "pk__gt": pk})
        else:
            comparison = TupleLessThan if less else TupleGreaterThan
            queryset = queryset.filter(
                comparison(
                    Tuple(F(field), F("id")),
                    (Document._meta.get_field(field).to_python(value), pk),
                ),
            )
        if backwards:
            queryset = queryset.reverse()
        offset = 0

    rows = list(queryset[offset : offset + size + 1])
    if not rows and (page > 1 or token):
        raise NotFound
    extra = len(rows) > size
    rows = rows[:size]
    if backwards:
        rows.reverse()
    has_previous = extra if backwards else bool(token) or page > 1
    has_next = backwards or extra
    return rows, {
        "has_next": has_next,
        "has_previous": has_previous,
        "next_cursor": cursor(rows[-1], backwards=False) if seek and has_next else None,
        "previous_cursor": cursor(rows[0], backwards=True)
        if seek and has_previous
        else None,
    }
