import { provideHttpClient } from '@angular/common/http'
import {
  HttpTestingController,
  provideHttpClientTesting,
} from '@angular/common/http/testing'
import { signal } from '@angular/core'
import { TestBed } from '@angular/core/testing'
import { environment } from 'src/environments/environment'
import { DocumentListViewService } from './document-list-view.service'
import { PageMetadataService } from './page-metadata.service'
import { PermissionType } from './permissions.service'

it('shares bounded label requests across rows and discards a stale page', () => {
  const documents = signal([
    { tags: [4, 5], correspondent: 9 },
    { tags: [4], correspondent: 9 },
  ])
  TestBed.configureTestingModule({
    providers: [
      provideHttpClient(),
      provideHttpClientTesting(),
      PageMetadataService,
      {
        provide: DocumentListViewService,
        useValue: {
          get documents() {
            return documents()
          },
        },
      },
    ],
  })
  const page = TestBed.inject(PageMetadataService)
  const http = TestBed.inject(HttpTestingController)
  const url = environment.apiBaseUrl
  const observer = jest.fn()
  const subscriptions = [
    page.tags.subscribe(observer),
    page.tags.subscribe(),
    page.names[PermissionType.Correspondent].subscribe(),
  ]
  TestBed.tick()
  const old = http.expectOne(`${url}tags/options/?option_ids=4,5`)
  http
    .expectOne(`${url}correspondents/options/?option_ids=9`)
    .flush({ results: [] })
  documents.set([{ tags: [7], correspondent: null }])
  TestBed.tick()
  expect(old.cancelled).toBe(true)
  const ancestor = { id: 1, name: 'Bills' }
  const tag = { id: 7, parent: 1, name: 'Power' }
  http
    .expectOne(`${url}tags/options/?option_ids=7`)
    .flush({ ancestors: [ancestor], results: [tag] })
  expect(observer).toHaveBeenLastCalledWith(
    new Map([
      [1, ancestor],
      [7, tag],
    ])
  )
  subscriptions.forEach((s) => s.unsubscribe())
  http.verify()
})
