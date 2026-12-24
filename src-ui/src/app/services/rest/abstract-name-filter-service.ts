import { Injectable } from '@angular/core'
import { forkJoin, map, Observable, of, tap } from 'rxjs'
import { ObjectWithId } from 'src/app/data/object-with-id'
import { PermissionsObject } from 'src/app/data/object-with-permissions'
import { AbstractPaperlessService } from './abstract-paperless-service'

export interface OptionPage<T> {
  results: T[]
  ancestors?: T[]
  next_cursor?: string
}

export interface OptionQuery {
  q?: string
  parent?: number
  cursor?: string
  option_ids?: string
}

export interface MergeSuggestion {
  key: string
  reason: 'ai' | 'exact' | 'plural' | 'spelling'
  items: { id: number; name: string }[]
}

export interface MergeQueue {
  status: 'idle' | 'running' | 'complete' | 'failed' | 'ai_failed'
  results: MergeSuggestion[]
}

export enum BulkEditObjectOperation {
  SetPermissions = 'set_permissions',
  Delete = 'delete',
}
@Injectable({
  providedIn: 'root',
})
export abstract class AbstractNameFilterService<
  T extends ObjectWithId,
> extends AbstractPaperlessService<T> {
  options(query: OptionQuery = {}): Observable<OptionPage<T>> {
    return this.http.get<OptionPage<T>>(this.getResourceUrl(null, 'options'), {
      params: { ...query },
    })
  }

  resolveOptions(ids: number[]): Observable<T[]> {
    const unique = [...new Set(ids)].sort((a, b) => a - b)
    if (!unique.length) return of([])
    const pages: Observable<OptionPage<T>>[] = []
    for (let i = 0; i < unique.length; i += 200) {
      pages.push(
        this.options({ option_ids: unique.slice(i, i + 200).join(',') })
      )
    }
    return forkJoin(pages).pipe(
      map((responses) =>
        responses.flatMap((page) => [
          ...(page.ancestors ?? []),
          ...page.results,
        ])
      )
    )
  }

  listFiltered(
    page?: number,
    pageSize?: number,
    sortField?: string,
    sortReverse?: boolean,
    nameFilter?: string,
    fullPerms?: boolean,
    extraParams?: { [key: string]: any }
  ) {
    let params = extraParams ?? {}
    if (nameFilter) {
      params['name__icontains'] = nameFilter
    }
    if (fullPerms) {
      params['full_perms'] = true
    }
    return this.list(page, pageSize, sortField, sortReverse, params)
  }

  getMergeSuggestions() {
    return this.http.get<MergeQueue>(
      this.getResourceUrl(null, 'merge_suggestions')
    )
  }

  scanDuplicates(useAI: boolean) {
    return this.http.post<{ task_id: string }>(
      this.getResourceUrl(null, 'scan_duplicates'),
      {
        use_ai: useAI,
        from_webui: true,
      }
    )
  }

  dismissMergeSuggestion(key: string) {
    return this.http.post<void>(
      this.getResourceUrl(null, 'dismiss_merge_suggestion'),
      { key }
    )
  }

  merge(
    target: number,
    selectedIds: number[],
    keepSynonyms: boolean,
    suggestionKey?: string
  ) {
    return this.http
      .post<void>(this.getResourceUrl(target, 'merge'), {
        selected_ids: selectedIds,
        keep_synonyms: keepSynonyms,
        ...(suggestionKey && { suggestion_key: suggestionKey }),
      })
      .pipe(tap(() => this.clearCache()))
  }

  bulk_edit_objects(
    objects: Array<number>,
    operation: BulkEditObjectOperation,
    permissions: { owner: number; set_permissions: PermissionsObject } = null,
    merge: boolean = null,
    all: boolean = false,
    filters: { [key: string]: any } = null
  ): Observable<string> {
    const params: any = {
      object_type: this.resourceName,
      operation,
    }
    if (all) {
      params['all'] = true
    } else {
      params['objects'] = objects
    }
    if (filters) params['filters'] = filters
    if (operation === BulkEditObjectOperation.SetPermissions) {
      params['owner'] = permissions?.owner
      params['permissions'] = permissions?.set_permissions
      params['merge'] = merge
    }
    return this.http.post<string>(`${this.baseUrl}bulk_edit_objects/`, params)
  }
}
