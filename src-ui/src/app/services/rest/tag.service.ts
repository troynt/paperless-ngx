import { Injectable } from '@angular/core'
import { forkJoin, map, Observable, of } from 'rxjs'
import { Tag } from 'src/app/data/tag'
import { AbstractNameFilterService } from './abstract-name-filter-service'

@Injectable({
  providedIn: 'root',
})
export class TagService extends AbstractNameFilterService<Tag> {
  constructor() {
    super()
    this.resourceName = 'tags'
  }

  override listAll(sortField?: string, sortReverse?: boolean, extraParams?) {
    return super.listAll(sortField, sortReverse, {
      ...extraParams,
      include_document_count: false,
    })
  }

  getDocumentCounts(ids: number[]) {
    const uniqueIds = [...new Set(ids)]
    if (!uniqueIds.length) return of<Record<number, number>>({})

    // A single page of roots can contain hundreds of nested tags.
    const requests: Observable<Record<number, number>>[] = []
    const batchSize = 200
    for (let i = 0; i < uniqueIds.length; i += batchSize) {
      requests.push(
        this.http.get<Record<number, number>>(
          this.getResourceUrl(null, 'document_counts'),
          { params: { id__in: uniqueIds.slice(i, i + batchSize).join(',') } }
        )
      )
    }
    return forkJoin(requests).pipe(
      map((counts): Record<number, number> => Object.assign({}, ...counts))
    )
  }
}
