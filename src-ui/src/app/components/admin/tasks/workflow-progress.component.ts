import { DecimalPipe } from '@angular/common'
import {
  Component,
  computed,
  DestroyRef,
  inject,
  input,
  output,
  signal,
} from '@angular/core'
import { rxResource, takeUntilDestroyed } from '@angular/core/rxjs-interop'
import { RouterLink } from '@angular/router'
import {
  NgbModal,
  NgbPaginationModule,
  NgbProgressbarModule,
} from '@ng-bootstrap/ng-bootstrap'
import { finalize, first } from 'rxjs'
import { ConfirmDialogComponent } from 'src/app/components/common/confirm-dialog/confirm-dialog.component'
import { ComponentWithPermissions } from 'src/app/components/with-permissions/with-permissions.component'
import {
  PaperlessTask,
  WorkflowAction,
  WorkflowProgress,
} from 'src/app/data/paperless-task'
import { IfPermissionsDirective } from 'src/app/directives/if-permissions.directive'
import { CustomDatePipe } from 'src/app/pipes/custom-date.pipe'
import { SettingsService } from 'src/app/services/settings.service'
import { TasksService } from 'src/app/services/tasks.service'
import { ToastService } from 'src/app/services/toast.service'

@Component({
  selector: 'pngx-workflow-progress',
  templateUrl: './workflow-progress.component.html',
  imports: [
    CustomDatePipe,
    DecimalPipe,
    IfPermissionsDirective,
    NgbPaginationModule,
    NgbProgressbarModule,
    RouterLink,
  ],
})
export class WorkflowProgressComponent extends ComponentWithPermissions {
  private readonly tasks = inject(TasksService)
  private readonly settings = inject(SettingsService)
  private readonly modal = inject(NgbModal)
  private readonly toast = inject(ToastService)
  private readonly destroyRef = inject(DestroyRef)

  readonly task = input.required<PaperlessTask>()
  readonly progress = input.required<WorkflowProgress>()
  readonly actionCompleted = output<void>()
  readonly pending = signal(false)
  readonly stateLabels: Record<WorkflowProgress['state'], string> = {
    queued: $localize`Queued`,
    running: $localize`Running`,
    paused: $localize`Paused`,
    interrupted: $localize`Interrupted`,
    completed: $localize`Completed`,
    completed_with_errors: $localize`Completed with errors`,
    cancelled: $localize`Cancelled`,
    failed: $localize`Failed`,
  }
  readonly actionLabels: Record<WorkflowAction, string> = {
    pause: $localize`Pause`,
    resume: $localize`Resume`,
    cancel: $localize`Cancel`,
    retry: $localize`Retry failed documents`,
  }
  readonly isOwner = computed(() => {
    const { id, owner } = this.task()
    return (
      id != null && owner != null && owner === this.settings.currentUser()?.id
    )
  })
  readonly actions = computed<WorkflowAction[]>(() => {
    if (!this.isOwner()) return []
    switch (this.progress().state) {
      case 'queued':
      case 'running':
        return ['pause', 'cancel']
      case 'paused':
      case 'interrupted':
      case 'failed':
        return ['resume', 'cancel']
      case 'completed_with_errors':
        return ['retry']
      default:
        return []
    }
  })

  readonly remaining = computed(() =>
    Math.max(
      0,
      this.task().input_data.document_count - this.progress().processed
    )
  )
  readonly rate = computed(() => {
    const { processed, elapsed_seconds } = this.progress()
    return elapsed_seconds > 0 && processed > 0
      ? processed / elapsed_seconds
      : null
  })
  readonly eta = computed(() =>
    this.progress().state === 'running' && this.rate()
      ? this.duration(Math.ceil(this.remaining() / this.rate()))
      : '—'
  )

  readonly failurePage = signal<number | undefined>(undefined)
  readonly failurePageSize = 25
  private readonly failureCount = computed(() => this.progress().failed)
  private readonly retryPending = computed(() => this.progress().retry_pending)
  readonly failures = rxResource({
    params: () => {
      const page = this.failurePage()
      return this.isOwner() && page && this.failureCount()
        ? { page, failed: this.failureCount(), pending: this.retryPending() }
        : undefined
    },
    stream: ({ params }) =>
      this.tasks.workflowFailures(this.task().id, params.page),
  })

  duration(seconds: number): string {
    return [seconds / 3600, (seconds / 60) % 60, seconds % 60]
      .map((part) => Math.floor(part).toString().padStart(2, '0'))
      .join(':')
  }

  requestAction(action: WorkflowAction) {
    if (action !== 'cancel' && action !== 'retry') {
      this.submit(action)
      return
    }

    const ref = this.modal.open(ConfirmDialogComponent, { backdrop: 'static' })
    const dialog: ConfirmDialogComponent = ref.componentInstance
    dialog.title =
      action === 'retry'
        ? $localize`Retry failed documents?`
        : $localize`Cancel workflow?`
    dialog.messageBold =
      action === 'retry'
        ? $localize`Some actions may already have taken effect. Retrying failed documents may send emails or trigger webhooks again.`
        : $localize`Stop processing the remaining documents? Actions already performed will not be undone.`
    dialog.btnCaption =
      action === 'retry' ? this.actionLabels.retry : $localize`Cancel workflow`
    dialog.cancelBtnCaption = $localize`Go back`
    dialog.btnClass = action === 'retry' ? 'btn-warning' : 'btn-danger'
    dialog.confirmClicked.pipe(first()).subscribe(() => {
      ref.close()
      if (!this.destroyRef.destroyed) this.submit(action)
    })
  }

  private submit(action: WorkflowAction) {
    if (this.pending() || !this.actions().includes(action)) return
    this.pending.set(true)
    this.tasks
      .workflowAction(this.task().id, action)
      .pipe(
        takeUntilDestroyed(this.destroyRef),
        finalize(() => this.pending.set(false))
      )
      .subscribe({
        next: () => {
          this.failurePage.set(undefined)
          this.actionCompleted.emit()
        },
        error: (error) =>
          this.toast.showError($localize`Could not update workflow`, error),
      })
  }
}
