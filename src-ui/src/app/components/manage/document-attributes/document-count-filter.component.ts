import { Component, inject, input, output } from '@angular/core'
import { ToastService } from 'src/app/services/toast.service'

@Component({
  selector: 'pngx-document-count-filter',
  template: `
    <div class="input-group input-group-sm">
      <label class="input-group-text" for="documentCountLimit" i18n
        >Fewer documents than</label
      >
      <input
        #countInput
        id="documentCountLimit"
        class="form-control"
        style="width: 6rem"
        type="number"
        min="1"
        max="2147483647"
        step="1"
        [value]="limit() ?? ''"
        (input)="onInput(countInput)"
        placeholder="Any"
        i18n-placeholder
      />
      @if (limit() !== null) {
        <button
          type="button"
          class="btn btn-outline-secondary"
          (click)="limitChange.emit(null)"
          i18n
        >
          Clear
        </button>
      }
    </div>
  `,
})
export class DocumentCountFilterComponent {
  readonly limit = input.required<number | null>()
  readonly limitChange = output<number | null>()
  readonly invalidLimit = output<void>()
  private readonly toastService = inject(ToastService)

  onInput(input: HTMLInputElement) {
    if (!input.validity.valid) {
      this.invalidLimit.emit()
      input.value = this.limit()?.toString() ?? ''
      this.toastService.showError($localize`Enter a positive whole number.`)
      return
    }
    this.limitChange.emit(input.value === '' ? null : input.valueAsNumber)
  }
}
