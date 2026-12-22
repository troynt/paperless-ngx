import { Component, EventEmitter, inject, signal } from '@angular/core'
import { FormsModule } from '@angular/forms'
import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap'
import { NgSelectModule } from '@ng-select/ng-select'
import { MatchingModel } from 'src/app/data/matching-model'

@Component({
  selector: 'pngx-merge-metadata-dialog',
  imports: [FormsModule, NgSelectModule],
  template: `
    <div class="modal-header">
      <h5 class="modal-title" i18n>Merge duplicates</h5>
    </div>
    <div class="modal-body">
      <label for="mergeTarget" class="form-label" i18n>Item to keep</label>
      <ng-select
        labelForId="mergeTarget"
        [items]="choices"
        bindLabel="name"
        [(ngModel)]="target"
        [disabled]="saving()"
        placeholder="Choose or search by name"
        i18n-placeholder
      />
      <p class="mt-3 mb-1" i18n>Items to merge into it:</p>
      <ul class="overflow-auto text-break" style="max-height: 25vh">
        @for (item of sources; track item.id) {
          <li>{{ item.name }}</li>
        }
      </ul>
      <div class="form-check mb-2">
        <input
          class="form-check-input"
          type="checkbox"
          id="keepSynonyms"
          [(ngModel)]="keepSynonyms"
          [disabled]="saving()"
        />
        <label class="form-check-label" for="keepSynonyms" i18n
          >Keep old names and IDs as synonyms</label
        >
      </div>
      @if (keepSynonyms) {
        <p class="small text-muted" i18n>
          Future assignments using an old name or ID will use the item you keep.
        </p>
      } @else {
        <p class="small text-danger" i18n>
          The merged items will be deleted. Their names and IDs will no longer
          redirect.
        </p>
      }
      <p class="mb-0" i18n>
        Documents and rules will be updated. Only the chosen item's settings and
        permissions will be kept. This cannot be undone.
      </p>
    </div>
    <div class="modal-footer">
      <button
        type="button"
        class="btn btn-outline-secondary"
        (click)="modal.dismiss()"
        [disabled]="saving()"
        i18n
      >
        Cancel
      </button>
      <button
        type="button"
        class="btn btn-primary"
        (click)="confirmClicked.emit()"
        [disabled]="!target || !sources.length || saving()"
        i18n
      >
        Merge
      </button>
    </div>
  `,
})
export class MergeMetadataDialogComponent {
  readonly modal = inject(NgbActiveModal)
  readonly saving = signal(false)
  readonly confirmClicked = new EventEmitter<void>()
  selected: MatchingModel[] = []
  choices: MatchingModel[] = []
  target: MatchingModel
  keepSynonyms = true

  get sources() {
    return this.selected.filter((item) => item.id !== this.target?.id)
  }
}
