from django.db import transaction
from django.db.models import Q
from django.utils.translation import gettext_lazy as _
from rest_framework.exceptions import PermissionDenied
from rest_framework.exceptions import ValidationError

from documents.merge_suggestions import check_merge_permissions
from documents.merge_suggestions import pair_key
from documents.merge_suggestions import pending_queue
from documents.models import Correspondent
from documents.models import Document
from documents.models import DocumentType
from documents.models import PaperlessTask
from documents.models import SavedView
from documents.models import SavedViewFilterRule
from documents.models import Tag
from documents.models import WorkflowAction
from documents.models import WorkflowTrigger
from documents.permissions import permitted_document_ids
from documents.permissions import permitted_object_ids
from documents.search.queue import queue_index_updates
from documents.tasks import bulk_update_documents
from paperless_mail.models import MailRule

DOCUMENT_FIELDS = {
    Tag: "tags",
    Correspondent: "correspondent",
    DocumentType: "document_type",
}
SAVED_VIEW_RULES = {
    Tag: (6, 17, 22),
    Correspondent: (3, 26, 27),
    DocumentType: (4, 28, 29),
}


def _move_rule_references(user, target, source_ids):
    model = type(target)
    for rule_model in (MailRule, WorkflowAction, WorkflowTrigger):
        for field in rule_model._meta.get_fields():
            if field.related_model is not model or not field.concrete:
                continue
            rules = rule_model.objects.filter(**{f"{field.name}__in": source_ids})
            if not rules.exists():
                continue
            if rule_model is MailRule:
                if (
                    not user.has_perm("paperless_mail.change_mailrule")
                    or rules.exclude(
                        pk__in=permitted_object_ids(user, MailRule, "change_mailrule"),
                    ).exists()
                ):
                    raise PermissionDenied
            elif not user.has_perm("documents.change_workflow"):
                raise PermissionDenied
            if field.many_to_many:
                for rule in rules.distinct():
                    relation = getattr(rule, field.name)
                    relation.add(target)
                    relation.remove(*source_ids)
            else:
                rules.update(**{field.name: target})

    filters = SavedViewFilterRule.objects.filter(
        rule_type__in=SAVED_VIEW_RULES[model],
        value__in=[str(pk) for pk in source_ids],
    )
    if filters.exists():
        if (
            not user.has_perm("documents.change_savedview")
            or filters.exclude(
                saved_view_id__in=permitted_object_ids(
                    user,
                    SavedView,
                    "change_savedview",
                ),
            ).exists()
        ):
            raise PermissionDenied
        filters.update(value=str(target.pk))


@transaction.atomic
def merge_metadata(
    user,
    model,
    target_id: int,
    selected_ids: list[int],
    *,
    keep_synonyms: bool,
    suggestion_key: str | None = None,
) -> None:
    check_merge_permissions(user, model)
    if target_id not in selected_ids:
        raise ValidationError(_("The item to keep must be one of the selected items."))
    if len(set(selected_ids)) != len(selected_ids):
        raise ValidationError(_("Select distinct items to merge."))
    source_ids = [pk for pk in selected_ids if pk != target_id]
    items = model.objects.select_for_update().order_by("pk").filter(pk__in=selected_ids)
    locked = {item.pk: item for item in items}
    if len(locked) != len(selected_ids) or any(
        item.owner_id not in (None, user.pk) and not user.is_superuser
        for item in locked.values()
    ):
        raise PermissionDenied
    target = locked[target_id]
    if suggestion_key:
        queue = pending_queue(user, model, suggestion_key)
        if len(locked) != 2 or pair_key(*locked.values()) != suggestion_key:
            raise ValidationError(_("The suggested items have changed. Scan again."))
        del queue.suggestions[suggestion_key]
        queue.save(update_fields=["suggestions"])
    if any(item.owner_id != target.owner_id for item in locked.values()):
        raise ValidationError(_("Only items with the same owner can be merged."))
    if model is Tag and Tag.objects.filter(tn_parent_id__in=source_ids).exists():
        raise ValidationError(
            _("Move child tags before merging a parent tag into another tag."),
        )

    field = DOCUMENT_FIELDS[model]
    documents = Document.global_objects.filter(**{f"{field}__in": source_ids})
    if (
        not user.is_superuser
        and documents.exists()
        and (
            not user.has_perm("documents.change_document")
            or documents.exclude(
                pk__in=permitted_document_ids(
                    user,
                    perm="change_document",
                    include_deleted=True,
                ),
            ).exists()
        )
    ):
        raise PermissionDenied
    rows = documents.select_for_update().order_by("pk").values_list("pk", "deleted_at")
    affected = dict(rows)
    _move_rule_references(user, target, source_ids)
    if model is Tag:
        links = Document.tags.through
        tag_ids = [target_id, *target.get_ancestors_pks()]
        links.objects.bulk_create(
            [links(document_id=pk, tag_id=tag) for pk in affected for tag in tag_ids],
            ignore_conflicts=True,
        )
        links.objects.filter(tag_id__in=source_ids).delete()
    else:
        documents.update(**{field: target})

    # Flatten prior merges so an old ID always resolves in one hop.
    synonyms = Q(canonical_id__in=source_ids)
    if keep_synonyms:
        synonyms |= Q(pk__in=source_ids)
    changes = {"canonical": target}
    if model is Tag:
        changes.update(tn_parent=None, is_inbox_tag=False)
    model.all_objects.filter(synonyms).update(**changes)
    if not keep_synonyms:
        model.objects.filter(pk__in=source_ids).delete()
    live_ids = [pk for pk, deleted in affected.items() if deleted is None]
    if live_ids:
        queue_index_updates(live_ids)
        transaction.on_commit(
            lambda: bulk_update_documents.apply_async(
                kwargs={"document_ids": live_ids},
                headers={"trigger_source": PaperlessTask.TriggerSource.SYSTEM},
            ),
        )
