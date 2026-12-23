import { PaperlessTaskStatus, WorkflowProgress } from './paperless-task'

export interface BulkOperationResponse {
  result: string
  task_id: string
}

export interface BulkOperationStatus {
  task_id: string
  operation: string
  status: PaperlessTaskStatus
  error?: string
}

export interface BulkOperationProgress {
  task_id: string
  progress: WorkflowProgress
}
