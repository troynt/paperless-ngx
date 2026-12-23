import logging

from celery.beat import PersistentScheduler
from celery.beat import ScheduleEntry
from django.conf import settings
from django.db import DatabaseError
from django.db import close_old_connections
from django.utils import timezone
from kombu import Producer

from documents.models import PendingIndexUpdate
from documents.models import WorkflowBatch
from documents.models import WorkflowTrigger
from documents.tasks import has_automatic_matching_items
from documents.workflows.utils import get_workflows_for_trigger
from paperless.config import AIConfig
from paperless_mail.models import MailRule

logger = logging.getLogger("paperless.beat")


def _is_configured(task: str) -> bool:
    match task:
        case "documents.workflow_batches.recover_workflows":
            return WorkflowBatch.objects.filter(recover_at__lte=timezone.now()).exists()
        case "documents.tasks.drain_search_index":
            return PendingIndexUpdate.objects.filter(
                ready_at__lte=timezone.now(),
            ).exists()
        case "paperless_mail.tasks.process_mail_accounts":
            return MailRule.objects.filter(enabled=True).exists()
        case "documents.tasks.check_scheduled_workflows":
            return get_workflows_for_trigger(
                WorkflowTrigger.WorkflowTriggerType.SCHEDULED,
            ).exists()
        case "documents.tasks.train_classifier":
            # The worker also removes obsolete models after auto matching is disabled.
            return settings.MODEL_FILE.exists() or has_automatic_matching_items()
        case "documents.tasks.llmindex_index":
            return AIConfig().llm_index_enabled
        case _:
            return True


class PaperlessScheduler(PersistentScheduler):
    def apply_entry(
        self,
        entry: ScheduleEntry,
        producer: Producer | None = None,
    ) -> None:
        # Beat has already advanced this entry. Check again at the next scheduled
        # time without publishing a task or creating a task history record.
        try:
            close_old_connections()
            if not _is_configured(entry.task):
                return
        except (DatabaseError, OSError):
            logger.exception(
                "Could not check %s configuration; deferring to worker",
                entry.task,
            )

        super().apply_entry(entry, producer=producer)
