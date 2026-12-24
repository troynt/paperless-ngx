export interface Results<T> {
  count: number

  display_count?: number

  results: T[]
}

export interface BrowsePage<T> {
  results: T[]
  has_next: boolean
  has_previous: boolean
  next_cursor?: string
  previous_cursor?: string
}

export interface SelectionDataItem {
  id: number
  document_count: number
}

export interface SelectionData {
  selected_storage_paths: SelectionDataItem[]
  selected_correspondents: SelectionDataItem[]
  selected_tags: SelectionDataItem[]
  selected_document_types: SelectionDataItem[]
  selected_custom_fields: SelectionDataItem[]
}

export type FilterCountField =
  | 'tags'
  | 'correspondents'
  | 'document_types'
  | 'storage_paths'
  | 'custom_fields'
