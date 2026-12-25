import { Component, EventEmitter, inject, OnInit, signal } from '@angular/core'
import { takeUntilDestroyed } from '@angular/core/rxjs-interop'
import { FormsModule } from '@angular/forms'
import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap'
import { EMPTY, expand, Subject, switchMap, timer } from 'rxjs'
import { MatchingModel } from 'src/app/data/matching-model'
import { SETTINGS_KEYS } from 'src/app/data/ui-settings'
import {
  AbstractNameFilterService,
  MergeQueue,
  MergeSuggestion,
} from 'src/app/services/rest/abstract-name-filter-service'
import { SettingsService } from 'src/app/services/settings.service'
import { TaskNotificationService } from 'src/app/services/task-notification.service'
import { ToastService } from 'src/app/services/toast.service'

@Component({
  selector: 'pngx-merge-suggestions-dialog',
  imports: [FormsModule],
  template: `
    <div class="modal-header">
      <h5 class="modal-title" i18n>Potential duplicates</h5>
      <button
        class="btn-close"
        aria-label="Close"
        i18n-aria-label
        (click)="modal.close()"
      ></button>
    </div>
    <div class="modal-body">
      <p i18n>
        Scan all eligible {{ typeNamePlural }}, regardless of page filters.
        Nothing is merged until you choose an item to keep and confirm.
      </p>
      @if (aiEnabled()) {
        <div class="form-check mb-3">
          <input
            id="scanAI"
            type="checkbox"
            class="form-check-input"
            [(ngModel)]="useAI"
            [disabled]="busy()"
          />
          <label class="form-check-label" for="scanAI" i18n
            >Also send names to the configured AI provider for this scan</label
          >
        </div>
      }
      <button
        class="btn btn-primary btn-sm"
        (click)="scan()"
        [disabled]="busy()"
        i18n
      >
        Scan for duplicates
      </button>
      <div class="mt-3" role="status">
        @switch (queue()?.status) {
          @case ('running') {
            <p i18n>
              Scanning in the background. You can close this window and return
              later.
            </p>
          }
          @case ('failed') {
            <p class="text-danger" i18n>
              Scan failed. Previous suggestions are shown if available.
            </p>
          }
          @case ('ai_failed') {
            <p class="text-warning" i18n>
              AI scan incomplete. You can still review local matches.
            </p>
          }
          @case ('complete') {
            @if (!queue().results.length) {
              <p i18n>No suggestions to review.</p>
            }
          }
        }
      </div>
      @for (pair of queue()?.results; track pair.key) {
        <div class="d-flex align-items-center flex-wrap gap-2 border-top py-2">
          <div class="me-auto text-break">
            <strong>{{ pair.items[0].name }}</strong> /
            <strong>{{ pair.items[1].name }}</strong>
            <div class="text-muted small">{{ reasons[pair.reason] }}</div>
          </div>
          <button
            class="btn btn-sm btn-outline-primary"
            [disabled]="busy()"
            (click)="review.emit(pair)"
            i18n
          >
            Review
          </button>
          <button
            class="btn btn-sm btn-outline-secondary"
            [disabled]="busy()"
            (click)="dismiss(pair)"
            i18n
          >
            Dismiss
          </button>
        </div>
      }
    </div>
  `,
})
export class MergeSuggestionsDialogComponent<
  T extends MatchingModel,
> implements OnInit {
  readonly modal = inject(NgbActiveModal)
  private readonly toast = inject(ToastService)
  private readonly notifications = inject(TaskNotificationService)
  readonly aiEnabled = inject(SettingsService).getSignal<boolean>(
    SETTINGS_KEYS.AI_ENABLED
  )
  readonly review = new EventEmitter<MergeSuggestion>()
  readonly queue = signal<MergeQueue | null>(null)
  readonly busy = signal(false)
  readonly reasons = {
    exact: $localize`Same normalized name`,
    plural: $localize`Singular and plural`,
    spelling: $localize`Similar spelling`,
    ai: $localize`AI suggestion`,
  }
  service: AbstractNameFilterService<T>
  typeNamePlural: string
  useAI = false
  private readonly reload = new Subject<void>()

  constructor() {
    this.reload
      .pipe(
        switchMap(() =>
          this.service
            .getMergeSuggestions()
            .pipe(
              expand((queue) =>
                queue.status === 'running'
                  ? timer(2500).pipe(
                      switchMap(() => this.service.getMergeSuggestions())
                    )
                  : EMPTY
              )
            )
        ),
        takeUntilDestroyed()
      )
      .subscribe({
        next: (queue) => {
          this.queue.set(queue)
          this.busy.set(queue.status === 'running')
        },
        error: (error) => {
          this.modal.dismiss()
          this.toast.showError(
            $localize`Could not load potential duplicates.`,
            error
          )
        },
      })
  }

  ngOnInit() {
    this.load()
  }

  load() {
    this.busy.set(true)
    this.reload.next()
  }

  scan() {
    this.busy.set(true)
    const useAI = this.aiEnabled() && this.useAI
    this.useAI = false
    this.service.scanDuplicates(useAI).subscribe({
      next: (response) => {
        if (response?.task_id) {
          this.notifications.showQueued(
            response.task_id,
            $localize`Duplicate scan queued for ${this.typeNamePlural}.`
          )
        }
        this.load()
      },
      error: (error) => {
        this.busy.set(false)
        this.toast.showError($localize`Could not start duplicate scan.`, error)
      },
    })
  }

  dismiss(pair: MergeSuggestion) {
    this.busy.set(true)
    this.service.dismissMergeSuggestion(pair.key).subscribe({
      next: () => this.load(),
      error: (error) => {
        this.busy.set(false)
        this.toast.showError($localize`Could not dismiss suggestion.`, error)
      },
    })
  }
}
