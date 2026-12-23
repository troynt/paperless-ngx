import { computed, inject, Injectable } from '@angular/core'
import { toObservable } from '@angular/core/rxjs-interop'
import { catchError, map, Observable, of, shareReplay, switchMap } from 'rxjs'
import { Document } from '../data/document'
import { MatchingModel } from '../data/matching-model'
import { DocumentListViewService } from './document-list-view.service'
import { PermissionType } from './permissions.service'
import { AbstractNameFilterService } from './rest/abstract-name-filter-service'
import { CorrespondentService } from './rest/correspondent.service'
import { DocumentTypeService } from './rest/document-type.service'
import { StoragePathService } from './rest/storage-path.service'
import { TagService } from './rest/tag.service'
import { ToastService } from './toast.service'

/** Shared by the rows of one document list. Only displayed columns subscribe. */
@Injectable()
export class PageMetadataService {
  private readonly list = inject(DocumentListViewService)
  private readonly toast = inject(ToastService)
  private readonly documents = toObservable(computed(() => this.list.documents))

  readonly tags = this.lookup(inject(TagService), (d) => d.tags ?? [])
  readonly names: Partial<
    Record<PermissionType, Observable<Map<number, MatchingModel>>>
  > = {
    [PermissionType.Correspondent]: this.lookup(
      inject(CorrespondentService),
      (d) => [d.correspondent]
    ),
    [PermissionType.DocumentType]: this.lookup(
      inject(DocumentTypeService),
      (d) => [d.document_type]
    ),
    [PermissionType.StoragePath]: this.lookup(
      inject(StoragePathService),
      (d) => [d.storage_path]
    ),
  }

  private lookup<T extends MatchingModel>(
    service: AbstractNameFilterService<T>,
    ids: (document: Document) => number[]
  ) {
    return this.documents.pipe(
      switchMap((docs) =>
        service.resolveOptions((docs ?? []).flatMap(ids).filter(Boolean)).pipe(
          map((items) => new Map(items.map((item) => [item.id, item]))),
          catchError((error) => {
            this.toast.showError(
              $localize`Could not load document labels.`,
              error
            )
            return of(new Map<number, T>())
          })
        )
      ),
      shareReplay({ bufferSize: 1, refCount: true })
    )
  }
}
