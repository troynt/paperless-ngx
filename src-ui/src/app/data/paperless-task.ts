import { ObjectWithId } from './object-with-id'

export enum PaperlessTaskType {
  ConsumeFile = 'consume_file',
  TrainClassifier = 'train_classifier',
  SanityCheck = 'sanity_check',
  MailFetch = 'mail_fetch',
  LlmIndex = 'llm_index',
  EmptyTrash = 'empty_trash',
  CheckWorkflows = 'check_workflows',
  BulkUpdate = 'bulk_update',
  ReprocessDocument = 'reprocess_document',
  BuildShareLink = 'build_share_link',
  BulkDelete = 'bulk_delete',
  ApplyAiSuggestions = 'apply_ai_suggestions',
  ScanDuplicates = 'scan_duplicates',
}

export function duplicateScanLabel(kind: string): string {
  switch (kind) {
    case 'tag':
      return $localize`Find duplicate tags`
    case 'correspondent':
      return $localize`Find duplicate correspondents`
    case 'documenttype':
      return $localize`Find duplicate document types`
    default:
      return $localize`Find duplicates`
  }
}

export function duplicateScanResult(count: number, aiFailed: boolean): string {
  return aiFailed
    ? $localize`AI scan incomplete. Potential duplicates found: ${count}.`
    : $localize`Potential duplicates found: ${count}.`
}

export enum PaperlessTaskTriggerSource {
  Scheduled = 'scheduled',
  WebUI = 'web_ui',
  ApiUpload = 'api_upload',
  FolderConsume = 'folder_consume',
  EmailConsume = 'email_consume',
  System = 'system',
  Manual = 'manual',
}

export enum PaperlessTaskStatus {
  Pending = 'pending',
  Started = 'started',
  Success = 'success',
  Failure = 'failure',
  Revoked = 'revoked',
}

export interface WorkflowProgress {
  state:
    | 'queued'
    | 'running'
    | 'paused'
    | 'interrupted'
    | 'completed'
    | 'completed_with_errors'
    | 'cancelled'
    | 'failed'
  processed: number
  applied: number
  skipped: number
  failed: number
  updated_at: string
  retry_pending?: number
  waiting?: number
  elapsed_seconds: number
}

export type WorkflowAction = 'pause' | 'resume' | 'cancel' | 'retry'

// Mirror documents.workflow_batches.CONTROLS; the server checks ownership and
// revalidates the command against the locked task before applying it.
export const WORKFLOW_ACTIONS: Record<
  WorkflowProgress['state'],
  readonly WorkflowAction[]
> = {
  queued: ['pause', 'cancel'],
  running: ['pause', 'cancel'],
  paused: ['resume', 'cancel'],
  interrupted: ['resume', 'cancel'],
  failed: ['resume', 'cancel'],
  completed_with_errors: ['retry'],
  completed: [],
  cancelled: [],
}

export interface WorkflowFailure {
  document_id: number
  message: string
}

export interface PaperlessTask extends ObjectWithId {
  task_id: string
  task_type: PaperlessTaskType
  task_type_display: string
  trigger_source: PaperlessTaskTriggerSource
  trigger_source_display: string
  status: PaperlessTaskStatus
  status_display: string
  date_created: Date
  date_started?: Date
  date_done?: Date
  duration_seconds?: number
  wait_time_seconds?: number
  input_data: Record<string, any>
  result_data?: Record<string, any> & { progress?: WorkflowProgress }
  related_document_ids: number[]
  acknowledged: boolean
  owner?: number
}

export interface PaperlessTaskSummary {
  task_type: PaperlessTaskType
  total_count: number
  pending_count: number
  success_count: number
  failure_count: number
  avg_duration_seconds: number | null
  avg_wait_time_seconds: number | null
  last_run: Date | null
  last_success: Date | null
  last_failure: Date | null
}

export interface PaperlessTaskStatusCounts {
  all: number
  needs_attention: number
  in_progress: number
  completed: number
}
