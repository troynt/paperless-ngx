import { inject, Injectable, signal } from '@angular/core'
import { filter, merge, of, Subject, take } from 'rxjs'
import { environment } from 'src/environments/environment'
import {
  BulkOperationProgress,
  BulkOperationStatus,
} from '../data/bulk-operation'
import { User } from '../data/user'
import { WebsocketDocumentUpdatedMessage } from '../data/websocket-document-updated-message'
import { WebsocketDocumentsDeletedMessage } from '../data/websocket-documents-deleted-message'
import { WebsocketProgressMessage } from '../data/websocket-progress-message'
import { SettingsService } from './settings.service'

export enum WebsocketStatusType {
  STATUS_UPDATE = 'status_update',
  DOCUMENTS_DELETED = 'documents_deleted',
  DOCUMENT_UPDATED = 'document_updated',
  HEARTBEAT = 'heartbeat',
  BULK_OPERATION_STATUS = 'bulk_operation_status',
  BULK_OPERATION_PROGRESS = 'bulk_operation_progress',
}

// see ProgressStatusOptions in src/documents/plugins/helpers.py
export enum FileStatusPhase {
  STARTED = 0,
  UPLOADING = 1,
  WORKING = 2,
  SUCCESS = 3,
  FAILED = 4,
}

// The server can first be observed at any phase, including completion.
// STARTED is also the server's acknowledgement after a local upload.
const FILE_TRANSITIONS: Record<FileStatusPhase, readonly FileStatusPhase[]> = {
  [FileStatusPhase.STARTED]: [
    FileStatusPhase.STARTED,
    FileStatusPhase.UPLOADING,
    FileStatusPhase.WORKING,
    FileStatusPhase.SUCCESS,
    FileStatusPhase.FAILED,
  ],
  [FileStatusPhase.UPLOADING]: [
    FileStatusPhase.UPLOADING,
    FileStatusPhase.STARTED,
    FileStatusPhase.WORKING,
    FileStatusPhase.SUCCESS,
    FileStatusPhase.FAILED,
  ],
  [FileStatusPhase.WORKING]: [
    FileStatusPhase.WORKING,
    FileStatusPhase.SUCCESS,
    FileStatusPhase.FAILED,
  ],
  [FileStatusPhase.SUCCESS]: [],
  [FileStatusPhase.FAILED]: [],
}

export const FILE_STATUS_MESSAGES = {
  document_already_exists: $localize`Document already exists.`,
  document_already_exists_in_trash: $localize`Document already exists. Note: existing document is in the trash.`,
  asn_already_exists: $localize`Document with ASN already exists.`,
  asn_already_exists_in_trash: $localize`Document with ASN already exists. Note: existing document is in the trash.`,
  file_not_found: $localize`File not found.`,
  pre_consume_script_not_found: $localize`:Pre-Consume is a term that appears like that in the documentation as well and does not need a specific translation:Pre-consume script does not exist.`,
  pre_consume_script_error: $localize`:Pre-Consume is a term that appears like that in the documentation as well and does not need a specific translation:Error while executing pre-consume script.`,
  post_consume_script_not_found: $localize`:Post-Consume is a term that appears like that in the documentation as well and does not need a specific translation:Post-consume script does not exist.`,
  post_consume_script_error: $localize`:Post-Consume is a term that appears like that in the documentation as well and does not need a specific translation:Error while executing post-consume script.`,
  new_file: $localize`Received new file.`,
  unsupported_type: $localize`File type not supported.`,
  parsing_document: $localize`Processing document...`,
  generating_thumbnail: $localize`Generating thumbnail...`,
  parse_date: $localize`Retrieving date from document...`,
  save_document: $localize`Saving document...`,
  finished: $localize`Finished.`,
}

export class FileStatus {
  filename: string

  taskId: string

  private currentPhase = FileStatusPhase.STARTED

  get phase(): FileStatusPhase {
    return this.currentPhase
  }

  get finished(): boolean {
    return FILE_TRANSITIONS[this.phase].length === 0
  }

  currentPhaseProgress = 0

  currentPhaseMaxProgress = 0

  message: string

  documentId: number

  ownerId: number

  getProgress(): number {
    const fraction =
      this.currentPhaseMaxProgress > 0
        ? this.currentPhaseProgress / this.currentPhaseMaxProgress
        : 0
    switch (this.phase) {
      case FileStatusPhase.STARTED:
        return 0.0
      case FileStatusPhase.UPLOADING:
        return fraction * 0.2
      case FileStatusPhase.WORKING:
        return fraction * 0.8 + 0.2
      case FileStatusPhase.SUCCESS:
      case FileStatusPhase.FAILED:
        return 1.0
    }
  }

  updateProgress(
    status: FileStatusPhase,
    currentProgress?: number,
    maxProgress?: number
  ): boolean {
    if (!FILE_TRANSITIONS[this.phase].includes(status)) return false
    if (this.phase !== status) {
      this.currentPhaseProgress = 0
      this.currentPhaseMaxProgress = 0
    }
    this.currentPhase = status
    this.currentPhaseProgress = currentProgress ?? this.currentPhaseProgress
    this.currentPhaseMaxProgress = maxProgress ?? this.currentPhaseMaxProgress
    return true
  }
}

export enum UploadState {
  Idle = 'idle',
  Uploading = 'uploading',
  Processing = 'processing',
  Failed = 'failed',
}

@Injectable({
  providedIn: 'root',
})
export class WebsocketStatusService {
  private readonly settingsService = inject(SettingsService)

  private statusWebSocket: WebSocket

  private readonly consumerStatus = signal<FileStatus[]>([])
  private readonly dismissedResults = new Map<string, FileStatus>()

  private readonly documentDetectedSubject = new Subject<FileStatus>()
  private readonly documentConsumptionFinishedSubject =
    new Subject<FileStatus>()
  private readonly documentConsumptionFailedSubject = new Subject<FileStatus>()
  private readonly documentDeletedSubject = new Subject<boolean>()
  private readonly documentUpdatedSubject =
    new Subject<WebsocketDocumentUpdatedMessage>()
  private readonly bulkOperationStatusSubject =
    new Subject<BulkOperationStatus>()
  private readonly bulkOperationProgressSubject =
    new Subject<BulkOperationProgress>()

  onBulkOperationStatus() {
    return this.bulkOperationStatusSubject.asObservable()
  }

  onBulkOperationProgress() {
    return this.bulkOperationProgressSubject.asObservable()
  }

  private readonly connectionStatusSubject = new Subject<boolean>()

  private findTask(taskId: string) {
    if (taskId == null) return undefined
    return (
      this.dismissedResults.get(taskId) ??
      this.consumerStatus().find((status) => status.taskId === taskId)
    )
  }

  private findPendingUpload(filename: string) {
    const pending = this.consumerStatus().filter(
      (status) =>
        status.filename === filename &&
        status.taskId == null &&
        !status.finished
    )
    // Only the HTTP response can disambiguate simultaneous same-name uploads.
    return pending.length === 1 ? pending[0] : undefined
  }

  uploadAccepted(upload: FileStatus, taskId: string) {
    const worker = this.findTask(taskId)
    if (worker) {
      if (worker !== upload && upload.taskId == null) this.dismiss(upload)
      return
    }
    // A filename match may have attached another worker's task to this row.
    const status =
      upload.taskId == null ? upload : this.newFileUpload(upload.filename)
    status.taskId = taskId
    status.message = $localize`Upload complete, waiting...`
    this.statusChanged()
  }

  newFileUpload(filename: string): FileStatus {
    let status = new FileStatus()
    status.filename = filename
    this.consumerStatus.update((statuses) => [...statuses, status])
    return status
  }

  statusChanged() {
    this.consumerStatus.update((statuses) => [...statuses])
  }

  getConsumerStatus(phase?: FileStatusPhase) {
    if (phase != null) {
      return this.consumerStatus().filter((s) => s.phase == phase)
    } else {
      return this.consumerStatus()
    }
  }

  getConsumerStatusNotCompleted() {
    return this.consumerStatus().filter((s) => !s.finished)
  }

  getConsumerStatusCompleted() {
    return this.consumerStatus().filter((s) => s.finished)
  }

  connect() {
    this.disconnect()

    this.statusWebSocket = new WebSocket(
      `${environment.webSocketProtocol}//${environment.webSocketHost}${environment.webSocketBaseUrl}status/`
    )
    this.statusWebSocket.onopen = () => {
      this.connectionStatusSubject.next(true)
    }
    this.statusWebSocket.onclose = () => {
      this.connectionStatusSubject.next(false)
    }
    this.statusWebSocket.onerror = () => {
      this.connectionStatusSubject.next(false)
    }
    this.statusWebSocket.onmessage = (ev: MessageEvent) => {
      const {
        type,
        data: messageData,
      }: {
        type: WebsocketStatusType
        data:
          | WebsocketProgressMessage
          | WebsocketDocumentsDeletedMessage
          | WebsocketDocumentUpdatedMessage
          | BulkOperationStatus
          | BulkOperationProgress
      } = JSON.parse(ev.data)

      switch (type) {
        case WebsocketStatusType.DOCUMENTS_DELETED:
          this.documentDeletedSubject.next(true)
          break

        case WebsocketStatusType.DOCUMENT_UPDATED:
          this.handleDocumentUpdated(
            messageData as WebsocketDocumentUpdatedMessage
          )
          break

        case WebsocketStatusType.STATUS_UPDATE:
          this.handleProgressUpdate(messageData as WebsocketProgressMessage)
          break

        case WebsocketStatusType.BULK_OPERATION_STATUS:
          this.bulkOperationStatusSubject.next(
            messageData as BulkOperationStatus
          )
          break

        case WebsocketStatusType.BULK_OPERATION_PROGRESS:
          this.bulkOperationProgressSubject.next(
            messageData as BulkOperationProgress
          )
          break

        case WebsocketStatusType.HEARTBEAT:
          // keep-alive from the server, see paperless.consumers.StatusConsumer
          break
      }
    }
  }

  private canViewMessage(messageData: {
    owner_id?: number
    users_can_view?: number[]
    groups_can_view?: number[]
  }): boolean {
    // see paperless.consumers.StatusConsumer._can_view
    const user: User = this.settingsService.currentUser()
    return (
      !messageData.owner_id ||
      user.is_superuser ||
      (messageData.owner_id && messageData.owner_id === user.id) ||
      (messageData.users_can_view &&
        messageData.users_can_view.includes(user.id)) ||
      (messageData.groups_can_view &&
        messageData.groups_can_view.some((groupId) =>
          user.groups?.includes(groupId)
        ))
    )
  }

  handleProgressUpdate(messageData: WebsocketProgressMessage) {
    // fallback if backend didn't restrict message
    if (!this.canViewMessage(messageData)) {
      return
    }

    const existing =
      this.findTask(messageData.task_id) ??
      this.findPendingUpload(messageData.filename)
    const status = existing ?? new FileStatus()
    const phase = FileStatusPhase[messageData.status]
    if (
      !status.updateProgress(
        typeof phase === 'number' ? phase : FileStatusPhase.WORKING,
        messageData.current_progress,
        messageData.max_progress
      )
    )
      return

    status.taskId = messageData.task_id
    status.filename = messageData.filename ?? status.filename
    if (messageData.message && messageData.message in FILE_STATUS_MESSAGES) {
      status.message = FILE_STATUS_MESSAGES[messageData.message]
    } else if (messageData.message) {
      status.message = messageData.message
    }
    status.documentId = messageData.document_id

    if (existing) this.statusChanged()
    else this.consumerStatus.update((statuses) => [...statuses, status])

    switch (status.phase) {
      case FileStatusPhase.STARTED:
        if (!existing) this.documentDetectedSubject.next(status)
        break

      case FileStatusPhase.SUCCESS:
        this.documentConsumptionFinishedSubject.next(status)
        break

      case FileStatusPhase.FAILED:
        this.documentConsumptionFailedSubject.next(status)
        break

      default:
        break
    }
  }

  handleDocumentUpdated(messageData: WebsocketDocumentUpdatedMessage) {
    // fallback if backend didn't restrict message
    if (!this.canViewMessage(messageData)) {
      return
    }

    this.documentUpdatedSubject.next(messageData)
  }

  fail(status: FileStatus, message: string) {
    if (!status.updateProgress(FileStatusPhase.FAILED)) return
    status.message = message
    this.statusChanged()
    this.documentConsumptionFailedSubject.next(status)
  }

  disconnect() {
    if (this.statusWebSocket) {
      this.statusWebSocket.close()
      this.statusWebSocket = null
    }
  }

  dismiss(status: FileStatus) {
    this.rememberResult(status)
    this.consumerStatus.update((statuses) =>
      statuses.filter((s) => s !== status)
    )
  }

  dismissCompleted() {
    this.getConsumerStatusCompleted().forEach((s) => this.rememberResult(s))
    this.consumerStatus.set(this.getConsumerStatusNotCompleted())
  }

  private rememberResult(status: FileStatus) {
    if (!status.finished || status.taskId == null) return
    // Like task notifications, retain recent outcomes across tray dismissal.
    this.dismissedResults.set(status.taskId, status)
    if (this.dismissedResults.size > 100) {
      this.dismissedResults.delete(this.dismissedResults.keys().next().value)
    }
  }

  consumptionResult(taskId: string) {
    // The worker may have finished before the upload returned its task ID.
    const status = this.findTask(taskId)
    if (status?.finished) return of(status)
    return merge(
      this.onDocumentConsumptionFinished(),
      this.onDocumentConsumptionFailed()
    ).pipe(
      filter((status) => status.taskId === taskId),
      take(1)
    )
  }

  onDocumentConsumptionFinished() {
    return this.documentConsumptionFinishedSubject
  }

  onDocumentConsumptionFailed() {
    return this.documentConsumptionFailedSubject
  }

  onDocumentDetected() {
    return this.documentDetectedSubject
  }

  onDocumentDeleted() {
    return this.documentDeletedSubject
  }

  onDocumentUpdated() {
    return this.documentUpdatedSubject
  }

  onConnectionStatus() {
    return this.connectionStatusSubject.asObservable()
  }

  isConnected(): boolean {
    return this.statusWebSocket?.readyState === WebSocket.OPEN
  }
}
