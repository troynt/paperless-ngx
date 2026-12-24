import { SlicePipe } from '@angular/common'
import {
  Component,
  computed,
  EventEmitter,
  inject,
  Input,
  OnChanges,
  OnDestroy,
  Output,
  signal,
  SimpleChanges,
} from '@angular/core'
import { FormsModule } from '@angular/forms'
import { NgbDropdownModule, NgbModal } from '@ng-bootstrap/ng-bootstrap'
import { EMPTY, Subject } from 'rxjs'
import { finalize, first, map, switchMap, takeUntil, tap } from 'rxjs/operators'
import { BootstrapIconComponent } from 'src/app/components/common/bootstrap-icon/bootstrap-icon.component'
import { DocumentVersionInfo } from 'src/app/data/document'
import { IfPermissionsDirective } from 'src/app/directives/if-permissions.directive'
import { CustomDatePipe } from 'src/app/pipes/custom-date.pipe'
import { DocumentService } from 'src/app/services/rest/document.service'
import { TaskNotificationService } from 'src/app/services/task-notification.service'
import { ToastService } from 'src/app/services/toast.service'
import {
  FileStatusPhase,
  UploadState,
  WebsocketStatusService,
} from 'src/app/services/websocket-status.service'
import { ConfirmButtonComponent } from '../../common/confirm-button/confirm-button.component'
import { ComponentWithPermissions } from '../../with-permissions/with-permissions.component'
import { AddExistingDocumentVersionDialogComponent } from './add-existing-document-version-dialog/add-existing-document-version-dialog.component'

type VersionUpload =
  | { state: UploadState.Idle | UploadState.Uploading | UploadState.Processing }
  | { state: UploadState.Failed; message: string }

@Component({
  selector: 'pngx-document-version-dropdown',
  templateUrl: './document-version-dropdown.component.html',
  styleUrls: ['./document-version-dropdown.component.scss'],
  imports: [
    FormsModule,
    NgbDropdownModule,
    BootstrapIconComponent,
    ConfirmButtonComponent,
    IfPermissionsDirective,
    SlicePipe,
    CustomDatePipe,
  ],
})
export class DocumentVersionDropdownComponent
  extends ComponentWithPermissions
  implements OnChanges, OnDestroy
{
  UploadState = UploadState

  @Input() documentId: number
  @Input() versions: DocumentVersionInfo[] = []
  @Input() selectedVersionId: number
  @Input() userCanEdit: boolean = false
  @Input() userIsOwner: boolean = false

  @Output() versionSelected = new EventEmitter<number>()
  @Output() versionsUpdated = new EventEmitter<DocumentVersionInfo[]>()

  newVersionLabel: string = ''
  private readonly upload = signal<VersionUpload>({ state: UploadState.Idle })
  readonly versionUploadState = computed(() => this.upload().state)
  readonly versionUploadError = computed(() => {
    const upload = this.upload()
    return upload.state === UploadState.Failed ? upload.message : null
  })
  readonly savingVersionLabelId = signal<number | null>(null)
  editingVersionId: number | null = null
  versionLabelDraft: string = ''

  private readonly documentsService = inject(DocumentService)
  private readonly toastService = inject(ToastService)
  private readonly websocketStatusService = inject(WebsocketStatusService)
  private readonly modalService = inject(NgbModal)
  private readonly taskNotifications = inject(TaskNotificationService)
  private readonly destroy$ = new Subject<void>()
  private readonly documentChange$ = new Subject<void>()

  ngOnChanges(changes: SimpleChanges): void {
    if (changes.documentId && !changes.documentId.firstChange) {
      this.documentChange$.next()
      this.clearVersionUploadStatus()
      this.cancelEditingVersion()
    }
  }

  ngOnDestroy(): void {
    this.documentChange$.next()
    this.documentChange$.complete()
    this.destroy$.next()
    this.destroy$.complete()
  }

  selectVersion(versionId: number): void {
    this.versionSelected.emit(versionId)
  }

  get canEditLabels(): boolean {
    return this.userIsOwner && this.userCanEdit
  }

  isEditingVersion(versionId: number): boolean {
    return this.editingVersionId === versionId
  }

  beginEditingVersion(version: DocumentVersionInfo, event?: Event): void {
    event?.preventDefault()
    event?.stopPropagation()
    if (!this.canEditLabels || this.savingVersionLabelId() !== null) return
    this.editingVersionId = version.id
    this.versionLabelDraft = version.version_label ?? ''
  }

  cancelEditingVersion(event?: Event): void {
    event?.preventDefault()
    event?.stopPropagation()
    this.editingVersionId = null
    this.versionLabelDraft = ''
  }

  submitEditedVersionLabel(version: DocumentVersionInfo, event?: Event): void {
    event?.preventDefault()
    event?.stopPropagation()
    if (this.savingVersionLabelId() !== null) return
    const nextLabel = this.versionLabelDraft?.trim() || null
    const currentLabel = version.version_label?.trim() || null
    if (nextLabel === currentLabel) {
      this.cancelEditingVersion()
      return
    }
    this.saveVersionLabel(version.id, nextLabel)
    this.cancelEditingVersion()
  }

  deleteVersion(versionId: number): void {
    const wasSelected = this.selectedVersionId === versionId
    this.documentsService
      .deleteVersion(this.documentId, versionId)
      .pipe(
        switchMap((result) =>
          this.documentsService
            .getVersions(this.documentId)
            .pipe(map((doc) => ({ doc, result })))
        ),
        first(),
        takeUntil(this.destroy$)
      )
      .subscribe({
        next: ({ doc, result }) => {
          if (doc?.versions) {
            this.versionsUpdated.emit(doc.versions)
          }

          if (wasSelected || this.selectedVersionId === versionId) {
            const fallbackId = result?.current_version_id ?? this.documentId
            this.versionSelected.emit(fallbackId)
          }
        },
        error: (error) => {
          this.toastService.showError($localize`Error deleting version`, error)
        },
      })
  }

  saveVersionLabel(versionId: number, versionLabel: string | null): void {
    if (this.savingVersionLabelId() !== null) return
    this.savingVersionLabelId.set(versionId)
    this.documentsService
      .updateVersionLabel(this.documentId, versionId, versionLabel)
      .pipe(
        first(),
        finalize(() => {
          if (this.savingVersionLabelId() === versionId) {
            this.savingVersionLabelId.set(null)
          }
        }),
        takeUntil(this.destroy$)
      )
      .subscribe({
        next: (updatedVersion) => {
          const updatedVersions = this.versions.map((version) =>
            version.id === versionId
              ? {
                  ...version,
                  version_label: updatedVersion.version_label,
                }
              : version
          )
          this.versionsUpdated.emit(updatedVersions)
        },
        error: (error) => {
          this.toastService.showError(
            $localize`Error updating version label`,
            error
          )
        },
      })
  }

  onVersionFileSelected(event: Event): void {
    const input = event.target as HTMLInputElement
    if (!input?.files || input.files.length === 0) return
    const uploadDocumentId = this.documentId
    const file = input.files[0]
    input.value = ''
    const label = this.newVersionLabel?.trim()
    this.upload.set({ state: UploadState.Uploading })
    this.documentsService
      .uploadVersion(uploadDocumentId, file, label)
      .pipe(
        first(),
        tap(() => {
          this.toastService.showInfo(
            $localize`Uploading new version. Processing will happen in the background.`
          )
          this.newVersionLabel = ''
        }),
        map((taskId) =>
          typeof taskId === 'string'
            ? taskId
            : (taskId as { task_id?: string })?.task_id
        ),
        switchMap((taskId) => {
          if (!taskId) {
            this.uploadFailed($localize`Missing task ID.`)
            return EMPTY
          }
          this.upload.set({ state: UploadState.Processing })
          return this.websocketStatusService.consumptionResult(taskId)
        }),
        switchMap((result) => {
          if (result.phase === FileStatusPhase.FAILED) {
            this.uploadFailed(result.message)
            return EMPTY
          }
          return this.documentsService.getVersions(uploadDocumentId)
        }),
        takeUntil(this.destroy$),
        takeUntil(this.documentChange$)
      )
      .subscribe({
        next: (doc) => {
          if (uploadDocumentId !== this.documentId) return
          if (doc?.versions?.length) {
            this.versionsUpdated.emit(doc.versions)
            // The API returns versions newest first
            this.versionSelected.emit(doc.versions[0].id)
          }
          this.clearVersionUploadStatus()
        },
        error: (error) => {
          if (uploadDocumentId !== this.documentId) return
          this.uploadFailed(error?.message)
          this.toastService.showError(
            $localize`Error uploading new version`,
            error
          )
        },
      })
  }

  addExistingDocumentAsVersion(): void {
    const modal = this.modalService.open(
      AddExistingDocumentVersionDialogComponent,
      { backdrop: 'static' }
    )
    const dialog =
      modal.componentInstance as AddExistingDocumentVersionDialogComponent
    dialog.rootDocumentID = this.documentId
    dialog.confirmClicked
      .pipe(takeUntil(this.destroy$), takeUntil(this.documentChange$))
      .subscribe((existingDocumentID) => {
        dialog.buttonsEnabled.set(false)
        const versionLabel = this.newVersionLabel?.trim()
        this.documentsService
          .mergeDocumentsAsVersions(
            [this.documentId, existingDocumentID],
            this.documentId,
            versionLabel
          )
          .pipe(
            first(),
            finalize(() => dialog.buttonsEnabled.set(true)),
            takeUntil(this.destroy$),
            takeUntil(this.documentChange$)
          )
          .subscribe({
            next: ({ task_id }) => {
              this.newVersionLabel = ''
              modal.close()
              this.taskNotifications.showQueued(
                task_id,
                $localize`Existing document queued to be added as a version.`,
                { content: $localize`Existing document added as a version.` }
              )
            },
            error: (error) => {
              this.toastService.showError(
                $localize`Error adding existing document as a version`,
                error
              )
            },
          })
      })
  }

  clearVersionUploadStatus(): void {
    this.upload.set({ state: UploadState.Idle })
  }

  private uploadFailed(message?: string): void {
    this.upload.set({
      state: UploadState.Failed,
      message: message || $localize`Upload failed.`,
    })
  }
}
