import { Component, OnInit, inject, signal } from '@angular/core'
import { RouterModule } from '@angular/router'
import {
  NgbDropdownModule,
  NgbModal,
  NgbPaginationModule,
} from '@ng-bootstrap/ng-bootstrap'
import { Subscription, takeUntil } from 'rxjs'
import { BootstrapIconComponent } from 'src/app/components/common/bootstrap-icon/bootstrap-icon.component'
import { ConfirmDialogComponent } from 'src/app/components/common/confirm-dialog/confirm-dialog.component'
import { CustomFieldEditDialogComponent } from 'src/app/components/common/edit-dialog/custom-field-edit-dialog/custom-field-edit-dialog.component'
import { EditDialogMode } from 'src/app/components/common/edit-dialog/edit-dialog.component'
import { LoadingComponentWithPermissions } from 'src/app/components/loading-component/loading.component'
import { CustomField, DATA_TYPE_LABELS } from 'src/app/data/custom-field'
import {
  CustomFieldQueryLogicalOperator,
  CustomFieldQueryOperator,
} from 'src/app/data/custom-field-query'
import { FILTER_CUSTOM_FIELDS_QUERY } from 'src/app/data/filter-rule-type'
import { IfPermissionsDirective } from 'src/app/directives/if-permissions.directive'
import { DocumentListViewService } from 'src/app/services/document-list-view.service'
import { PermissionsService } from 'src/app/services/permissions.service'
import { CustomFieldsService } from 'src/app/services/rest/custom-fields.service'
import { DocumentService } from 'src/app/services/rest/document.service'
import { SavedViewService } from 'src/app/services/rest/saved-view.service'
import { SettingsService } from 'src/app/services/settings.service'
import { ToastService } from 'src/app/services/toast.service'
import { DocumentCountFilterComponent } from '../document-count-filter.component'

@Component({
  selector: 'pngx-custom-fields',
  templateUrl: './custom-fields.component.html',
  styleUrls: ['./custom-fields.component.scss'],
  imports: [
    DocumentCountFilterComponent,
    IfPermissionsDirective,
    NgbDropdownModule,
    NgbPaginationModule,
    BootstrapIconComponent,
    RouterModule,
  ],
})
export class CustomFieldsComponent
  extends LoadingComponentWithPermissions
  implements OnInit
{
  private readonly customFieldsService = inject(CustomFieldsService)
  public readonly permissionsService = inject(PermissionsService)
  private readonly modalService = inject(NgbModal)
  private readonly toastService = inject(ToastService)
  private readonly documentListViewService = inject(DocumentListViewService)
  private readonly settingsService = inject(SettingsService)
  private readonly documentService = inject(DocumentService)
  private readonly savedViewService = inject(SavedViewService)

  readonly fields = signal<CustomField[]>([])
  readonly countLimit = signal<number | null>(null)
  private listRequest?: Subscription

  private countFilter() {
    const limit = this.countLimit()
    return limit == null ? undefined : { document_count__lt: limit }
  }

  ngOnInit() {
    this.reload()
  }

  reload(limit = this.countLimit()) {
    this.countLimit.set(limit)
    this.loading.set(true)
    this.fields.set([])
    this.listRequest?.unsubscribe()
    // listAll() shares one cached response across filters and other screens.
    this.listRequest = this.customFieldsService
      .list(1, 100000, null, false, this.countFilter())
      .pipe(takeUntil(this.unsubscribeNotifier))
      .subscribe({
        next: ({ results }) => {
          this.fields.set(results)
          this.show.set(true)
          this.loading.set(false)
        },
        error: (error) => {
          this.loading.set(false)
          this.toastService.showError(
            $localize`Could not load custom fields.`,
            error
          )
        },
      })
  }

  editField(field: CustomField) {
    const modal = this.modalService.open(CustomFieldEditDialogComponent)
    modal.componentInstance.dialogMode.set(
      field ? EditDialogMode.EDIT : EditDialogMode.CREATE
    )
    modal.componentInstance.object = field
    modal.componentInstance.succeeded
      .pipe(takeUntil(this.unsubscribeNotifier))
      .subscribe((newField) => {
        this.toastService.showSuccess(
          $localize`Saved field "${newField.name}".`
        )
        this.customFieldsService.clearCache()
        this.settingsService.initializeDisplayFields()
        this.documentService.reload()
        this.reload()
      })
    modal.componentInstance.failed
      .pipe(takeUntil(this.unsubscribeNotifier))
      .subscribe((e) => {
        this.toastService.showError($localize`Error saving field.`, e)
      })
  }

  deleteField(field: CustomField) {
    const modal = this.modalService.open(ConfirmDialogComponent, {
      backdrop: 'static',
    })
    modal.componentInstance.title = $localize`Confirm delete field`
    modal.componentInstance.messageBold = $localize`This operation will permanently delete this field.`
    modal.componentInstance.message = $localize`This operation cannot be undone.`
    modal.componentInstance.btnClass = 'btn-danger'
    modal.componentInstance.btnCaption = $localize`Proceed`
    modal.componentInstance.confirmClicked.subscribe(() => {
      modal.componentInstance.buttonsEnabled.set(false)
      this.customFieldsService.delete(field, this.countFilter()).subscribe({
        next: () => {
          modal.close()
          this.toastService.showSuccess(
            $localize`Deleted field "${field.name}"`
          )
          this.customFieldsService.clearCache()
          this.settingsService.initializeDisplayFields()
          this.documentService.reload()
          this.savedViewService.reload()
          this.reload()
        },
        error: (e) => {
          if (e.status === 404 && this.countLimit() !== null) {
            modal.close()
            this.reload()
            this.toastService.showError(
              $localize`This field was removed or no longer matches the filter.`
            )
            return
          }
          modal.componentInstance.buttonsEnabled.set(true)
          this.toastService.showError(
            $localize`Error deleting field "${field.name}".`,
            e
          )
        },
      })
    })
  }

  getDataType(field: CustomField): string {
    return DATA_TYPE_LABELS.find((l) => l.id === field.data_type).name
  }

  getDocumentFilterUrl(field: CustomField) {
    return this.documentListViewService.getQuickFilterUrl([
      {
        rule_type: FILTER_CUSTOM_FIELDS_QUERY,
        value: JSON.stringify([
          CustomFieldQueryLogicalOperator.Or,
          [[field.id, CustomFieldQueryOperator.Exists, true]],
        ]),
      },
    ])
  }
}
