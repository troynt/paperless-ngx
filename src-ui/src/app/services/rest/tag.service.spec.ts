import { HttpTestingController } from '@angular/common/http/testing'
import { TestBed } from '@angular/core/testing'
import { firstValueFrom } from 'rxjs'
import { environment } from 'src/environments/environment'
import { commonAbstractNameFilterPaperlessServiceTests } from './abstract-name-filter-service.spec'
import { TagService } from './tag.service'

commonAbstractNameFilterPaperlessServiceTests(
  'tags',
  TagService,
  '&include_document_count=false'
)

it('merges count batches for large trees without requesting duplicate IDs', async () => {
  const service = TestBed.inject(TagService)
  const http = TestBed.inject(HttpTestingController)
  const ids = Array.from({ length: 201 }, (_, index) => index + 1)
  const counts = firstValueFrom(service.getDocumentCounts([...ids, 1]))
  const requests = http.match(
    (req) => req.url === `${environment.apiBaseUrl}tags/document_counts/`
  )
  expect(requests.length).toBeGreaterThan(1)
  expect(
    requests.flatMap((req) => req.request.params.get('id__in').split(','))
  ).toEqual(ids.map(String))
  requests[1].flush({ 201: 7 })
  requests[0].flush({ 1: 0 })
  await expect(counts).resolves.toEqual({ 1: 0, 201: 7 })
})
