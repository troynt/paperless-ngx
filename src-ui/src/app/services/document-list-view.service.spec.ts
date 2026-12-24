import { provideHttpClient, withInterceptorsFromDi } from '@angular/common/http'
import {
  HttpTestingController,
  provideHttpClientTesting,
} from '@angular/common/http/testing'
import { TestBed } from '@angular/core/testing'
import { Params, Router, convertToParamMap } from '@angular/router'
import { RouterTestingModule } from '@angular/router/testing'
import { Subscription } from 'rxjs'
import { routes } from 'src/app/app-routing.module'
import { environment } from 'src/environments/environment'
import { ConfirmDialogComponent } from '../components/common/confirm-dialog/confirm-dialog.component'
import {
  DEFAULT_DISPLAY_FIELDS,
  DisplayField,
  DisplayMode,
} from '../data/document'
import { FilterRule } from '../data/filter-rule'
import {
  FILTER_HAS_TAGS_ALL,
  FILTER_HAS_TAGS_ANY,
} from '../data/filter-rule-type'
import { SavedView } from '../data/saved-view'
import { DOCUMENT_LIST_SERVICE } from '../data/storage-keys'
import { SETTINGS_KEYS } from '../data/ui-settings'
import { PermissionsGuard } from '../guards/permissions.guard'
import { DocumentListViewService } from './document-list-view.service'
import { SettingsService } from './settings.service'

const documents = [
  {
    id: 1,
    title: 'Doc 1',
    content: 'some content',
    tags: [1, 2, 3],
    correspondent: 11,
    document_type: 3,
    storage_path: 8,
  },
  {
    id: 2,
    title: 'Doc 2',
    content: 'some content',
  },
  {
    id: 3,
    title: 'Doc 3',
    content: 'some content',
  },
  {
    id: 4,
    title: 'Doc 4',
    content: 'some content',
  },
  {
    id: 5,
    title: 'Doc 5',
    content: 'some content',
  },
  {
    id: 6,
    title: 'Doc 6',
    content: 'some content',
  },
]
const full_results = {
  count: documents.length,
  results: documents,
}

const tags__id__all = '9'
const filterRules: FilterRule[] = [
  {
    rule_type: FILTER_HAS_TAGS_ALL,
    value: tags__id__all,
  },
]

const view: SavedView = {
  id: 3,
  name: 'Saved View',
  sort_field: 'added',
  sort_reverse: true,
  filter_rules: filterRules,
}

describe('DocumentListViewService', () => {
  let httpTestingController: HttpTestingController
  let documentListViewService: DocumentListViewService
  let subscriptions: Subscription[] = []
  let router: Router
  let settingsService: SettingsService

  beforeEach(() => {
    TestBed.configureTestingModule({
      teardown: { destroyAfterEach: true },
      imports: [RouterTestingModule.withRoutes(routes), ConfirmDialogComponent],
      providers: [
        DocumentListViewService,
        PermissionsGuard,
        SettingsService,
        provideHttpClient(withInterceptorsFromDi()),
        provideHttpClientTesting(),
      ],
    })

    sessionStorage.clear()
    httpTestingController = TestBed.inject(HttpTestingController)
    documentListViewService = TestBed.inject(DocumentListViewService)
    settingsService = TestBed.inject(SettingsService)
    router = TestBed.inject(Router)
    jest.spyOn(router, 'navigate').mockResolvedValue(true)
  })

  afterEach(() => {
    documentListViewService.cancelPending()
    localStorage.removeItem(DOCUMENT_LIST_SERVICE.CURRENT_VIEW_CONFIG)
    httpTestingController.verify()
    sessionStorage.clear()
  })

  afterAll(() => {
    subscriptions?.forEach((subscription) => {
      subscription.unsubscribe()
    })
  })

  it('shows rows before the total, reuses it across cursor navigation and cancels obsolete counts', () => {
    const list = documentListViewService
    const url = `${environment.apiBaseUrl}documents/`
    list.reload()
    httpTestingController
      .expectOne((r) => r.url === url)
      .flush({
        results: documents.slice(0, 2),
        has_next: true,
        next_cursor: 'forward',
      })
    const count = httpTestingController.expectOne(`${url}total/`)
    list.activateSavedView(null)
    expect(list.documents).toEqual(documents.slice(0, 2))
    expect(list.collectionSize).toBeNull()
    expect(list.hasNextPage).toBe(true)
    list.currentPage++
    httpTestingController
      .expectOne((r) => r.params.get('cursor') === 'forward')
      .flush({
        results: documents.slice(2, 4),
        has_previous: true,
        previous_cursor: 'back',
      })
    list.currentPage--
    httpTestingController
      .expectOne((r) => r.params.get('cursor') === 'back')
      .flush({
        results: documents.slice(0, 2),
        has_next: true,
      })
    expect(count.cancelled).toBe(false)
    list.setFilterRules(filterRules, true)
    expect(count.cancelled).toBe(true)
    httpTestingController
      .expectOne((r) => r.url === url && !r.params.has('cursor'))
      .flush({
        results: documents,
        has_next: false,
      })
    httpTestingController.expectOne(`${url}total/?tags__id__all=9`).flush(6)
    expect(list.collectionSize).toBe(6)
  })

  it('reuses one total across paging, history and sorting until filters change', () => {
    const list = documentListViewService
    const url = `${environment.apiBaseUrl}documents/`
    const flushPage = () =>
      httpTestingController
        .expectOne((r) => r.url === url)
        .flush({ results: documents, has_next: true, next_cursor: 'next' })
    const params = { sort: 'created', reverse: 1, page: 1 }
    list.loadFromQueryParams(convertToParamMap(params))
    flushPage()
    const total = httpTestingController.expectOne(`${url}total/`)
    list.loadFromQueryParams(convertToParamMap({ ...params, page: 2 }))
    flushPage()
    expect(total.cancelled).toBe(false)
    total.flush(123)
    list.currentPage++
    flushPage()
    list.loadFromQueryParams(convertToParamMap(params))
    expect(list.collectionSize).toBe(123)
    flushPage()
    list.loadFromQueryParams(convertToParamMap({ ...params, sort: 'added' }))
    flushPage()
    list.pageSize = 25
    flushPage()
    list.setFilterRules([])
    flushPage()
    expect(list.collectionSize).toBe(123)
    httpTestingController.expectNone(`${url}total/`)

    list.loadFromQueryParams(convertToParamMap({ ...params, tags__id__all }))
    expect(list.collectionSize).toBeNull()
    flushPage()
    httpTestingController.expectOne(`${url}total/?tags__id__all=9`).flush(0)
    expect(list.collectionSize).toBe(0)
  })

  it('keeps a saved view total while paging but refreshes it on document changes', () => {
    const list = documentListViewService
    const url = `${environment.apiBaseUrl}documents/`
    const countUrl = `${url}total/?tags__id__all=9`
    list.activateSavedView(view)
    list.reload()
    httpTestingController
      .expectOne((r) => r.url === url)
      .flush({ results: documents, has_next: true, next_cursor: 'next' })
    httpTestingController.expectOne(countUrl).flush(63)
    list.currentPage++
    httpTestingController
      .expectOne((r) => r.params.get('cursor') === 'next')
      .flush({ results: documents, has_previous: true })
    expect(list.collectionSize).toBe(63)
    httpTestingController.expectNone(countUrl)
    list.reload(null, false)
    httpTestingController
      .expectOne((r) => r.url === url)
      .flush({ results: documents, has_previous: true })
    httpTestingController.expectOne(countUrl).flush(62)
    expect(list.collectionSize).toBe(62)
  })

  it('keeps rows usable on a count failure and enables select all after retry', () => {
    const list = documentListViewService
    const url = `${environment.apiBaseUrl}documents/`
    const onTotal = jest.fn()
    list.reload(onTotal)
    httpTestingController
      .expectOne((r) => r.url === url)
      .flush({
        results: documents,
        has_next: true,
        next_cursor: 'next',
      })
    httpTestingController
      .expectOne(`${url}total/`)
      .flush(null, { status: 503, statusText: 'Unavailable' })
    expect(list.totalError).toBe(true)
    expect(onTotal).not.toHaveBeenCalled()
    expect(list.documents).toEqual(documents)
    list.selectAll()
    expect(list.allSelected).toBe(false)
    list.currentPage++
    httpTestingController
      .expectOne((r) => r.params.get('cursor') === 'next')
      .flush({ results: documents, has_previous: true })
    httpTestingController.expectNone(`${url}total/`)
    list.loadTotal()
    httpTestingController.expectOne(`${url}total/`).flush(84)
    expect(onTotal).toHaveBeenCalledTimes(1)
    list.selectAll()
    expect(list.selectedCount).toBe(84)
  })

  it.each([false, true])(
    'preserves the current route on a background refresh (saved view: %s)',
    (savedView) => {
      if (savedView) documentListViewService.activateSavedView(view)
      const navigate = jest.mocked(router.navigate)
      navigate.mockClear()
      documentListViewService.reload(null, false)
      httpTestingController
        .expectOne((req) => req.url === `${environment.apiBaseUrl}documents/`)
        .flush(full_results)
      expect(documentListViewService.documents).toEqual(full_results.results)
      expect(navigate).not.toHaveBeenCalled()
    }
  )

  it('preserves the route when a background refresh falls back to the first page', () => {
    jest
      .spyOn(documentListViewService, 'saveDocumentListView')
      .mockImplementation(() => {})
    documentListViewService.currentPage = 2
    httpTestingController
      .expectOne((req) => req.url === `${environment.apiBaseUrl}documents/`)
      .flush(full_results)
    const navigate = jest.mocked(router.navigate)
    navigate.mockClear()
    documentListViewService.reload(null, false)
    httpTestingController
      .expectOne((req) => req.url === `${environment.apiBaseUrl}documents/`)
      .flush('Not found', { status: 404, statusText: 'Not found' })
    httpTestingController
      .expectOne((req) => req.url === `${environment.apiBaseUrl}documents/`)
      .flush(full_results)
    expect(documentListViewService.currentPage).toBe(1)
    expect(navigate).not.toHaveBeenCalled()
  })

  it('should reload the list', () => {
    expect(documentListViewService.currentPage).toEqual(1)
    documentListViewService.reload()
    const req = httpTestingController.expectOne(
      `${environment.apiBaseUrl}documents/?page=1&page_size=50&ordering=-created&browse=true`
    )
    expect(req.request.method).toEqual('GET')
    req.flush(full_results)
    expect(req.request.method).toEqual('GET')
    expect(documentListViewService.isReloading).toBeFalsy()
    expect(documentListViewService.activeSavedViewId).toBeNull()
    expect(documentListViewService.activeSavedViewTitle).toBeNull()
    expect(documentListViewService.collectionSize).toEqual(documents.length)
    expect(documentListViewService.getLastPage()).toEqual(1)
  })

  it('shares filter counts across opens, pages and sorting until refreshed', () => {
    const list = documentListViewService
    jest.spyOn(list, 'saveDocumentListView').mockImplementation(() => {})
    const url = `${environment.apiBaseUrl}documents/`
    list.setFilterRules(filterRules)
    httpTestingController.expectOne((r) => r.url === url).flush(full_results)
    httpTestingController.expectNone((r) => r.url.endsWith('/filter_counts/'))
    const counts = [{ id: 9, document_count: 6 }]
    const observer = jest.fn()
    list.getFilterCounts('tags').subscribe(observer)
    list.getFilterCounts('tags').subscribe(observer)
    httpTestingController
      .expectOne(`${url}filter_counts/?field=tags&tags__id__all=9`)
      .flush(counts)
    expect(observer).toHaveBeenCalledTimes(2)
    expect(list.selectionData()).toEqual({ selected_tags: counts })
    list.currentPage = 2
    httpTestingController.expectOne((r) => r.url === url).flush(full_results)
    list.setSort('title', false)
    httpTestingController.expectOne((r) => r.url === url).flush(full_results)
    list.getFilterCounts('tags').subscribe(observer)
    expect(observer).toHaveBeenCalledTimes(3)
    list.reload()
    expect(list.selectionData()).toEqual({})
    httpTestingController.expectOne((r) => r.url === url).flush(full_results)
    list.getFilterCounts('tags').subscribe()
    httpTestingController
      .expectOne(`${url}filter_counts/?field=tags&tags__id__all=9`)
      .flush([])
  })

  it('invalidates hover counts started during pagination when the total changes', () => {
    const list = documentListViewService
    jest.spyOn(list, 'saveDocumentListView').mockImplementation(() => {})
    const url = `${environment.apiBaseUrl}documents/`
    list.reload()
    httpTestingController.expectOne((r) => r.url === url).flush(full_results)
    list.currentPage = 2
    const page = httpTestingController.expectOne((r) => r.url === url)
    list.getFilterCounts('tags').subscribe()
    httpTestingController
      .expectOne(`${url}filter_counts/?field=tags`)
      .flush([{ id: 9, document_count: 6 }])
    list.getFilterCounts('correspondents').subscribe()
    const pending = httpTestingController.expectOne(
      `${url}filter_counts/?field=correspondents`
    )

    page.flush({ count: 5, results: documents.slice(3, 5) })
    expect(pending.cancelled).toBe(true)
    expect(list.selectionData()).toEqual({})
    list.getFilterCounts('tags').subscribe()
    httpTestingController.expectOne(`${url}filter_counts/?field=tags`).flush([])
  })

  it('keeps hover counts for a new filter when the old total differs', () => {
    const list = documentListViewService
    jest.spyOn(list, 'saveDocumentListView').mockImplementation(() => {})
    const url = `${environment.apiBaseUrl}documents/`
    list.reload()
    httpTestingController.expectOne((r) => r.url === url).flush(full_results)
    list.setFilterRules(filterRules)
    list.getFilterCounts('tags').subscribe()
    const pending = httpTestingController.expectOne(
      `${url}filter_counts/?field=tags&tags__id__all=9`
    )
    httpTestingController
      .expectOne((r) => r.url === url)
      .flush({ count: 1, results: documents.slice(0, 1) })
    const counts = [{ id: 9, document_count: 1 }]
    pending.flush(counts)
    expect(list.selectionData()).toEqual({ selected_tags: counts })
  })

  it('cancels obsolete counts on filter changes and retries failed requests', () => {
    const list = documentListViewService
    jest.spyOn(list, 'saveDocumentListView').mockImplementation(() => {})
    const url = `${environment.apiBaseUrl}documents/`
    list.getFilterCounts('tags').subscribe()
    const old = httpTestingController.expectOne(
      `${url}filter_counts/?field=tags`
    )
    list.setFilterRules(filterRules)
    expect(old.cancelled).toBe(true)
    httpTestingController.expectOne((r) => r.url === url).flush(full_results)
    const request = `${url}filter_counts/?field=correspondents&tags__id__all=9`
    const error = jest.fn()
    list.getFilterCounts('correspondents').subscribe({ error })
    httpTestingController
      .expectOne(request)
      .flush('failed', { status: 500, statusText: 'Error' })
    expect(error).toHaveBeenCalled()
    list.getFilterCounts('correspondents').subscribe()
    httpTestingController.expectOne(request).flush([])
    expect(list.selectionData()).toEqual({ selected_correspondents: [] })
    expect(list.documents).toEqual(documents)
  })

  it('should handle error on page request out of range', () => {
    documentListViewService.currentPage = 50
    let req = httpTestingController.expectOne(
      `${environment.apiBaseUrl}documents/?page=50&page_size=50&ordering=-created&browse=true`
    )
    expect(req.request.method).toEqual('GET')
    req.flush([], { status: 404, statusText: 'Unexpected error' })
    req = httpTestingController.expectOne(
      `${environment.apiBaseUrl}documents/?page=1&page_size=50&ordering=-created&browse=true`
    )
    expect(req.request.method).toEqual('GET')
    expect(documentListViewService.currentPage).toEqual(1)
  })

  it('should handle object error on filtering request', () => {
    documentListViewService.currentPage = 1
    const tags__id__in = 'hello'
    const filterRulesAny = [
      {
        rule_type: FILTER_HAS_TAGS_ANY,
        value: tags__id__in,
      },
    ]
    documentListViewService.setFilterRules(filterRulesAny)
    let req = httpTestingController.expectOne(
      `${environment.apiBaseUrl}documents/?page=1&page_size=50&ordering=-created&browse=true&tags__id__in=${tags__id__in}`
    )
    expect(req.request.method).toEqual('GET')
    req.flush(
      { archive_serial_number: ['Invalid number'] },
      { status: 404, statusText: 'Unexpected error' }
    )
    expect(documentListViewService.error).toBe('ASN: Invalid number')
    // reset the list
    documentListViewService.setFilterRules([])
    req = httpTestingController.expectOne(
      `${environment.apiBaseUrl}documents/?page=1&page_size=50&ordering=-created&browse=true`
    )
  })

  it('should handle object error on filtering request for custom field sorts', () => {
    documentListViewService.currentPage = 1
    documentListViewService.sortField = 'custom_field_999'
    let req = httpTestingController.expectOne(
      `${environment.apiBaseUrl}documents/?page=1&page_size=50&ordering=-custom_field_999&browse=true`
    )
    expect(req.request.method).toEqual('GET')
    req.flush(
      { custom_field_999: ['Custom field not found'] },
      { status: 400, statusText: 'Unexpected error' }
    )
    // resets itself
    req = httpTestingController.expectOne(
      `${environment.apiBaseUrl}documents/?page=1&page_size=50&ordering=-created&browse=true`
    )
  })

  it('should handle string error on filtering request', () => {
    documentListViewService.currentPage = 1
    const tags__id__in = 'hello'
    const filterRulesAny = [
      {
        rule_type: FILTER_HAS_TAGS_ANY,
        value: tags__id__in,
      },
    ]
    documentListViewService.setFilterRules(filterRulesAny)
    let req = httpTestingController.expectOne(
      `${environment.apiBaseUrl}documents/?page=1&page_size=50&ordering=-created&browse=true&tags__id__in=${tags__id__in}`
    )
    expect(req.request.method).toEqual('GET')
    req.flush('Generic error', { status: 404, statusText: 'Unexpected error' })
    expect(documentListViewService.error).toEqual('Generic error')
    // reset the list
    documentListViewService.setFilterRules([])
    req = httpTestingController.expectOne(
      `${environment.apiBaseUrl}documents/?page=1&page_size=50&ordering=-created&browse=true`
    )
  })

  it('should support setting sort', () => {
    expect(documentListViewService.sortField).toEqual('created')
    expect(documentListViewService.sortReverse).toBeTruthy()
    documentListViewService.setSort('added', false)
    let req = httpTestingController.expectOne(
      `${environment.apiBaseUrl}documents/?page=1&page_size=50&ordering=added&browse=true`
    )
    expect(req.request.method).toEqual('GET')
    expect(documentListViewService.sortField).toEqual('added')
    expect(documentListViewService.sortReverse).toBeFalsy()

    documentListViewService.sortField = 'created'
    req = httpTestingController.expectOne(
      `${environment.apiBaseUrl}documents/?page=1&page_size=50&ordering=created&browse=true`
    )
    expect(documentListViewService.sortField).toEqual('created')
    documentListViewService.sortReverse = true
    req = httpTestingController.expectOne(
      `${environment.apiBaseUrl}documents/?page=1&page_size=50&ordering=-created&browse=true`
    )
    expect(req.request.method).toEqual('GET')
    expect(documentListViewService.sortReverse).toBeTruthy()
  })

  it('restores only known list view state fields from local storage', () => {
    try {
      localStorage.setItem(
        DOCUMENT_LIST_SERVICE.CURRENT_VIEW_CONFIG,
        '{"currentPage":3,"sortField":"title","sortReverse":false,"__proto__":{"polluted":true},"injected":"ignored"}'
      )

      const restoredService = TestBed.runInInjectionContext(
        () => new DocumentListViewService()
      )

      expect(restoredService.currentPage).toEqual(3)
      expect(restoredService.sortField).toEqual('title')
      expect(restoredService.sortReverse).toBeFalsy()
      expect(
        (restoredService as any).activeListViewState.injected
      ).toBeUndefined()
      expect(({} as any).polluted).toBeUndefined()
    } finally {
      localStorage.removeItem(DOCUMENT_LIST_SERVICE.CURRENT_VIEW_CONFIG)
    }
  })

  it('should load from query params', () => {
    expect(documentListViewService.currentPage).toEqual(1)
    const page = 2
    const sort = 'added'
    const reverse = true
    const params: Params = {
      page,
      sort,
      reverse,
    }
    documentListViewService.loadFromQueryParams(convertToParamMap(params))
    const req = httpTestingController.expectOne(
      `${environment.apiBaseUrl}documents/?page=${page}&page_size=${
        documentListViewService.pageSize
      }&ordering=${reverse ? '-' : ''}${sort}&browse=true`
    )
    expect(req.request.method).toEqual('GET')
    expect(documentListViewService.currentPage).toEqual(page)
    expect(documentListViewService.filterRules).toEqual([])
  })

  it('should load filter rules from query params', () => {
    const sort = 'added'
    const reverse = true
    const params: Params = {
      sort,
      reverse,
      tags__id__all,
    }
    documentListViewService.loadFromQueryParams(convertToParamMap(params))
    let req = httpTestingController.expectOne(
      `${environment.apiBaseUrl}documents/?page=${documentListViewService.currentPage}&page_size=${documentListViewService.pageSize}&ordering=-added&browse=true&tags__id__all=${tags__id__all}`
    )
    expect(req.request.method).toEqual('GET')
    expect(documentListViewService.filterRules).toEqual([
      {
        rule_type: FILTER_HAS_TAGS_ALL,
        value: tags__id__all,
      },
    ])
    req.flush(full_results)
  })

  it('should use filter rules to update query params', () => {
    documentListViewService.setFilterRules(filterRules)
    const req = httpTestingController.expectOne(
      `${environment.apiBaseUrl}documents/?page=${documentListViewService.currentPage}&page_size=${documentListViewService.pageSize}&ordering=-created&browse=true&tags__id__all=${tags__id__all}`
    )
    expect(req.request.method).toEqual('GET')
  })

  it('should support setting filter rules and resetting to page one', () => {
    documentListViewService.currentPage = 2
    let req = httpTestingController.expectOne((request) =>
      request.urlWithParams.startsWith(
        `${environment.apiBaseUrl}documents/?page=2&page_size=50&ordering=-created&browse=true`
      )
    )
    expect(req.request.method).toEqual('GET')
    req.flush(full_results)

    documentListViewService.setFilterRules(filterRules, true)

    const filteredReqs = httpTestingController.match(
      `${environment.apiBaseUrl}documents/?page=1&page_size=50&ordering=-created&browse=true&tags__id__all=${tags__id__all}`
    )
    expect(filteredReqs).toHaveLength(1)
    filteredReqs[0].flush(full_results)
    expect(documentListViewService.currentPage).toEqual(1)
  })

  it('should support quick filter', () => {
    documentListViewService.quickFilter(filterRules)
    const req = httpTestingController.expectOne(
      `${environment.apiBaseUrl}documents/?page=${documentListViewService.currentPage}&page_size=${documentListViewService.pageSize}&ordering=-created&browse=true&tags__id__all=${tags__id__all}`
    )
    expect(req.request.method).toEqual('GET')
  })

  it('should support loading saved view', () => {
    const routerSpy = jest.spyOn(router, 'navigate')
    documentListViewService.activateSavedView(view)
    expect(routerSpy).toHaveBeenCalledWith(['view', view.id])
    documentListViewService.activateSavedView(null)
  })

  it('should support loading saved view view query params', () => {
    const page = 2
    const params: Params = {
      view: view.id,
      page,
    }
    documentListViewService.activateSavedViewWithQueryParams(
      view,
      convertToParamMap(params)
    )
    httpTestingController.expectNone(
      (req) => req.url === `${environment.apiBaseUrl}documents/`
    )
    documentListViewService.reload()
    let req = httpTestingController.expectOne(
      `${environment.apiBaseUrl}documents/?page=${page}&page_size=${documentListViewService.pageSize}&ordering=-added&browse=true&tags__id__all=${tags__id__all}`
    )
    expect(req.request.method).toEqual('GET')
    // reset the list
    documentListViewService.currentPage = 1
    req = httpTestingController.expectOne(
      `${environment.apiBaseUrl}documents/?page=1&page_size=50&ordering=-added&browse=true&tags__id__all=9`
    )
    documentListViewService.setFilterRules([])
    req = httpTestingController.expectOne(
      `${environment.apiBaseUrl}documents/?page=1&page_size=50&ordering=-added&browse=true`
    )
    documentListViewService.sortField = 'created'
    req = httpTestingController.expectOne(
      `${environment.apiBaseUrl}documents/?page=1&page_size=50&ordering=-created&browse=true`
    )
    documentListViewService.activateSavedView(null)
  })

  it('should support activating saved view with pre-fetched documents', () => {
    const routerSpy = jest.spyOn(router, 'navigate')
    routerSpy.mockClear()
    documentListViewService.activateSavedViewWithDocuments(
      view,
      documents.slice(0, 2),
      documents.length,
      2
    )
    // no navigation, no reload
    expect(routerSpy).not.toHaveBeenCalled()
    httpTestingController.expectNone(
      (req) => req.url === `${environment.apiBaseUrl}documents/`
    )
    expect(documentListViewService.activeSavedViewId).toEqual(view.id)
    expect(documentListViewService.activeSavedViewTitle).toEqual(view.name)
    expect(documentListViewService.documents).toEqual(documents.slice(0, 2))
    expect(documentListViewService.collectionSize).toEqual(documents.length)
    expect(documentListViewService.currentPage).toEqual(1)
    expect(documentListViewService.pageSize).toEqual(2)
    expect(documentListViewService.hasNext(documents[0].id)).toBeTruthy()

    let nextDocId: number
    documentListViewService
      .getNext(documents[1].id)
      .subscribe((docId) => (nextDocId = docId))
    // crossing the page uses the view's sort + filters and the given page size
    const request = httpTestingController.expectOne(
      `${environment.apiBaseUrl}documents/?page=2&page_size=2&ordering=-added&browse=true&tags__id__all=${tags__id__all}`
    )
    request.flush({
      count: documents.length,
      results: documents.slice(2, 4),
    })
    expect(nextDocId).toEqual(documents[2].id)
    documentListViewService.activateSavedView(null)
  })

  it.each([404, 503])(
    'keeps the current document and cursor on page error %i',
    (status) => {
      const list = documentListViewService
      const url = `${environment.apiBaseUrl}documents/`
      list.reload()
      httpTestingController
        .expectOne((r) => r.url === url)
        .flush({
          results: documents.slice(0, 2),
          has_next: true,
          next_cursor: 'next',
        })
      httpTestingController.expectOne(`${url}total/`).flush(6)
      const next = jest.fn()
      const complete = jest.fn()
      list.getNext(documents[1].id).subscribe({ next, complete })
      httpTestingController
        .expectOne((r) => r.params.get('cursor') === 'next')
        .flush(null, { status, statusText: 'Unavailable' })
      expect(complete).toHaveBeenCalledTimes(1)
      expect(next).not.toHaveBeenCalled()
      expect(list.currentPage).toBe(1)
      expect(list.documents).toEqual(documents.slice(0, 2))
      list.getNext(documents[1].id).subscribe(next)
      httpTestingController
        .expectOne((r) => r.params.get('cursor') === 'next')
        .flush({ results: documents.slice(2, 4), has_previous: true })
      expect(next).toHaveBeenCalledWith(documents[2].id)
    }
  )

  it('should support navigating next / previous', () => {
    documentListViewService.setFilterRules([])
    let req = httpTestingController.expectOne(
      `${environment.apiBaseUrl}documents/?page=1&page_size=50&ordering=-created&browse=true`
    )
    expect(documentListViewService.currentPage).toEqual(1)
    documentListViewService.pageSize = 3
    req = httpTestingController.expectOne(
      `${environment.apiBaseUrl}documents/?page=1&page_size=3&ordering=-created&browse=true`
    )
    expect(req.request.method).toEqual('GET')
    req.flush({
      count: 3,
      results: documents.slice(0, 3),
    })
    expect(documentListViewService.hasNext(documents[0].id)).toBeTruthy()
    expect(documentListViewService.hasPrevious(documents[0].id)).toBeFalsy()
    documentListViewService.getNext(documents[0].id).subscribe((docId) => {
      expect(docId).toEqual(documents[1].id)
    })
    documentListViewService.getNext(documents[2].id).subscribe((docId) => {
      expect(docId).toEqual(documents[3].id)
      expect(documentListViewService.currentPage).toEqual(2)
    })
    documentListViewService.getPrevious(documents[3].id).subscribe((docId) => {
      expect(docId).toEqual(documents[2].id)
      expect(documentListViewService.currentPage).toEqual(1)
    })
  })

  it('should not return next doc when documents is null', () => {
    jest
      .spyOn(documentListViewService, 'documents', 'get')
      .mockReturnValue(null)
    const complete = jest.fn()
    documentListViewService.getNext(1).subscribe({
      next: () => fail('Observable should not emit any value'),
      complete: complete(),
    })
    expect(complete).toHaveBeenCalled()
  })

  it('should return next doc when exists', () => {
    jest
      .spyOn(documentListViewService, 'documents', 'get')
      .mockReturnValue(documents)
    const next = jest.fn()
    documentListViewService.getNext(3).subscribe({
      next: (id) => next(id),
      complete: () => {},
    })
    expect(next).toHaveBeenCalledWith(4)
  })

  it('should increase page on get next doc if needed', () => {
    jest
      .spyOn(documentListViewService, 'documents', 'get')
      .mockReturnValue(documents)
    expect(documentListViewService.currentPage).toEqual(1)
    documentListViewService.pageSize = 3
    httpTestingController.match(
      `${environment.apiBaseUrl}documents/?page=1&page_size=3&ordering=-created&browse=true`
    )
    jest
      .spyOn(documentListViewService, 'getLastPage')
      .mockReturnValue(Math.ceil(documents.length / 3))
    documentListViewService
      .getNext(documents[documents.length - 1].id)
      .subscribe({
        next: () => {},
        complete: () => {},
      })
    expect(documentListViewService.currentPage).toEqual(2)
    const reqs = httpTestingController.match(
      `${environment.apiBaseUrl}documents/?page=2&page_size=3&ordering=-created&browse=true`
    )
    expect(reqs).toHaveLength(1)
  })

  it('should not return previous doc when documents is null', () => {
    jest
      .spyOn(documentListViewService, 'documents', 'get')
      .mockReturnValue(null)
    const complete = jest.fn()
    documentListViewService.getPrevious(1).subscribe({
      next: () => fail('Observable should not emit any value'),
      complete: complete(),
    })
    expect(complete).toHaveBeenCalled()
  })

  it('should return previous doc when exists', () => {
    jest
      .spyOn(documentListViewService, 'documents', 'get')
      .mockReturnValue(documents)
    const next = jest.fn()
    documentListViewService.getPrevious(3).subscribe({
      next: (id) => next(id),
      complete: () => {},
    })
    expect(next).toHaveBeenCalledWith(2)
  })

  it('should decrease page on get previous doc if needed', () => {
    jest
      .spyOn(documentListViewService, 'documents', 'get')
      .mockReturnValue(documents)
    documentListViewService.currentPage = 2
    httpTestingController.match(
      `${environment.apiBaseUrl}documents/?page=2&page_size=50&ordering=-created&browse=true`
    )
    documentListViewService.pageSize = 3
    httpTestingController.match(
      `${environment.apiBaseUrl}documents/?page=2&page_size=3&ordering=-created&browse=true`
    )
    documentListViewService.getPrevious(1).subscribe({
      next: () => {},
      complete: () => {},
    })
    expect(documentListViewService.currentPage).toEqual(1)
    const reqs = httpTestingController.match(
      `${environment.apiBaseUrl}documents/?page=1&page_size=3&ordering=-created&browse=true`
    )
    expect(reqs).toHaveLength(1)
  })

  it('should update page size from settings', () => {
    settingsService.set(SETTINGS_KEYS.DOCUMENT_LIST_SIZE, 10)
    expect(documentListViewService.pageSize).toEqual(10)
  })

  it('should support select a document', () => {
    documentListViewService.reload()
    const req = httpTestingController.expectOne(
      `${environment.apiBaseUrl}documents/?page=1&page_size=50&ordering=-created&browse=true`
    )
    expect(req.request.method).toEqual('GET')
    req.flush(full_results)
    documentListViewService.toggleSelected(documents[0])
    expect(documentListViewService.isSelected(documents[0])).toBeTruthy()
    documentListViewService.toggleSelected(documents[0])
    expect(documentListViewService.isSelected(documents[0])).toBeFalsy()
  })

  it('should support select all', () => {
    documentListViewService.reload()
    const reloadReq = httpTestingController.expectOne(
      `${environment.apiBaseUrl}documents/?page=1&page_size=50&ordering=-created&browse=true`
    )
    expect(reloadReq.request.method).toEqual('GET')
    reloadReq.flush(full_results)

    documentListViewService.selectAll()
    expect(documentListViewService.allSelected).toBeTruthy()
    expect(documentListViewService.selectedCount).toEqual(documents.length)
    expect(documentListViewService.selected.size).toEqual(documents.length)
    expect(documentListViewService.isSelected(documents[0])).toBeTruthy()
    documentListViewService.selectNone()
  })

  it('should support select page', () => {
    documentListViewService.pageSize = 3
    const req = httpTestingController.expectOne(
      `${environment.apiBaseUrl}documents/?page=1&page_size=3&ordering=-created&browse=true`
    )
    expect(req.request.method).toEqual('GET')
    req.flush({
      count: 3,
      results: documents.slice(0, 3),
    })
    documentListViewService.selectPage()
    expect(documentListViewService.selected.size).toEqual(3)
    expect(documentListViewService.isSelected(documents[5])).toBeFalsy()
  })

  it('should support select range', () => {
    documentListViewService.reload()
    const req = httpTestingController.expectOne(
      `${environment.apiBaseUrl}documents/?page=1&page_size=50&ordering=-created&browse=true`
    )
    expect(req.request.method).toEqual('GET')
    req.flush(full_results)
    documentListViewService.toggleSelected(documents[0])
    expect(documentListViewService.isSelected(documents[0])).toBeTruthy()
    documentListViewService.selectRangeTo(documents[2])
    expect(documentListViewService.isSelected(documents[1])).toBeTruthy()
    documentListViewService.selectRangeTo(documents[4])
    expect(documentListViewService.isSelected(documents[3])).toBeTruthy()
  })

  it('should exclude a toggled document while keeping all-selected mode', () => {
    documentListViewService.reload()
    const req = httpTestingController.expectOne(
      `${environment.apiBaseUrl}documents/?page=1&page_size=50&ordering=-created&browse=true`
    )
    req.flush(full_results)

    documentListViewService.selectAll()
    expect(documentListViewService.allSelected).toBeTruthy()

    documentListViewService.toggleSelected(documents[0])

    expect(documentListViewService.allSelected).toBeTruthy()
    expect(documentListViewService.excluded).toEqual(new Set([documents[0].id]))
    expect(documentListViewService.selectedCount).toEqual(documents.length - 1)
    expect(documentListViewService.isSelected(documents[0])).toBeFalsy()

    documentListViewService.toggleSelected(documents[0])

    expect(documentListViewService.excluded.size).toEqual(0)
    expect(documentListViewService.selectedCount).toEqual(documents.length)
    expect(documentListViewService.isSelected(documents[0])).toBeTruthy()
  })

  it('should preserve exclusions across pages', () => {
    documentListViewService.pageSize = 3
    let req = httpTestingController.expectOne(
      `${environment.apiBaseUrl}documents/?page=1&page_size=3&ordering=-created&browse=true`
    )
    req.flush({ count: documents.length, results: documents.slice(0, 3) })

    documentListViewService.selectAll()
    documentListViewService.toggleSelected(documents[0])
    documentListViewService.currentPage = 2
    req = httpTestingController.expectOne(
      `${environment.apiBaseUrl}documents/?page=2&page_size=3&ordering=-created&browse=true`
    )
    req.flush({ count: documents.length, results: documents.slice(3, 6) })

    expect(documentListViewService.excluded).toEqual(new Set([documents[0].id]))
    expect(documentListViewService.selectedCount).toEqual(documents.length - 1)
    expect(documentListViewService.selected).toEqual(
      new Set(documents.slice(3, 6).map((document) => document.id))
    )

    documentListViewService.currentPage = 1
    req = httpTestingController.expectOne(
      `${environment.apiBaseUrl}documents/?page=1&page_size=3&ordering=-created&browse=true`
    )
    req.flush({ count: documents.length, results: documents.slice(0, 3) })

    expect(documentListViewService.isSelected(documents[0])).toBeFalsy()
    expect(documentListViewService.isSelected(documents[1])).toBeTruthy()
  })

  it('should clear exclusions when filters change', () => {
    documentListViewService.reload()
    let req = httpTestingController.expectOne(
      `${environment.apiBaseUrl}documents/?page=1&page_size=50&ordering=-created&browse=true`
    )
    req.flush(full_results)
    documentListViewService.selectAll()
    documentListViewService.toggleSelected(documents[0])

    documentListViewService.setFilterRules(filterRules)
    req = httpTestingController.expectOne(
      `${environment.apiBaseUrl}documents/?page=1&page_size=50&ordering=-created&browse=true&tags__id__all=9`
    )
    req.flush({ count: 3, results: documents.slice(0, 3) })

    expect(documentListViewService.allSelected).toBeTruthy()
    expect(documentListViewService.excluded.size).toEqual(0)
    expect(documentListViewService.selectedCount).toEqual(3)

    documentListViewService.setFilterRules([])
    req = httpTestingController.expectOne(
      `${environment.apiBaseUrl}documents/?page=1&page_size=50&ordering=-created&browse=true`
    )
    req.flush(full_results)
  })

  it('should clear all-selected mode when selecting a range', () => {
    documentListViewService.reload()
    const req = httpTestingController.expectOne(
      `${environment.apiBaseUrl}documents/?page=1&page_size=50&ordering=-created&browse=true`
    )
    req.flush(full_results)

    documentListViewService.selectAll()
    documentListViewService.toggleSelected(documents[1])
    documentListViewService.selectAll()
    expect(documentListViewService.allSelected).toBeTruthy()

    documentListViewService.selectRangeTo(documents[3])

    expect(documentListViewService.allSelected).toBeFalsy()
    expect(documentListViewService.isSelected(documents[1])).toBeTruthy()
    expect(documentListViewService.isSelected(documents[2])).toBeTruthy()
    expect(documentListViewService.isSelected(documents[3])).toBeTruthy()
  })

  it('should support selection range reduction', () => {
    documentListViewService.reload()
    let req = httpTestingController.expectOne(
      `${environment.apiBaseUrl}documents/?page=1&page_size=50&ordering=-created&browse=true`
    )
    expect(req.request.method).toEqual('GET')
    req.flush(full_results)

    documentListViewService.selectAll()
    expect(documentListViewService.selected.size).toEqual(6)

    documentListViewService.setFilterRules(filterRules)
    req = httpTestingController.expectOne(
      `${environment.apiBaseUrl}documents/?page=1&page_size=50&ordering=-created&browse=true&tags__id__all=9`
    )
    req.flush({
      count: 3,
      results: documents.slice(0, 3),
    })
    expect(documentListViewService.allSelected).toBeTruthy()
    expect(documentListViewService.selected.size).toEqual(3)
  })

  it('cancels the previous list request on reload', () => {
    documentListViewService.setFilterRules(filterRules, true)
    const previous = httpTestingController.expectOne(
      (r) => r.url === `${environment.apiBaseUrl}documents/`
    )
    documentListViewService.reload()
    httpTestingController.expectOne(
      `${environment.apiBaseUrl}documents/?page=1&page_size=50&ordering=-created&browse=true&tags__id__all=9`
    )
    expect(previous.cancelled).toBe(true)
  })

  it('should reset sort field if changing from search result', () => {
    const view2 = {
      id: 22,
      name: 'Saved View 2',
      sort_field: 'score',
      sort_reverse: true,
      filter_rules: filterRules,
    }

    documentListViewService.loadSavedView(view2)
    expect(documentListViewService.sortField).toEqual('score')
    documentListViewService.setFilterRules([])
    expect(documentListViewService.sortField).toEqual('created')
    httpTestingController.expectOne(
      `${environment.apiBaseUrl}documents/?page=1&page_size=50&ordering=-created&browse=true`
    )
  })

  it('should update default view state when display mode changes', () => {
    const localStorageSpy = jest.spyOn(localStorage, 'setItem')
    expect(documentListViewService.displayMode).toEqual(DisplayMode.SMALL_CARDS)
    documentListViewService.displayMode = DisplayMode.LARGE_CARDS
    expect(documentListViewService.displayMode).toEqual(DisplayMode.LARGE_CARDS)
    documentListViewService.displayMode = 'details' as any // legacy
    expect(documentListViewService.displayMode).toEqual(DisplayMode.TABLE)
    expect(localStorageSpy).toHaveBeenCalledTimes(2)
  })

  it('should update default view state when display fields change', () => {
    const localStorageSpy = jest.spyOn(localStorage, 'setItem')
    documentListViewService.displayFields = [
      DisplayField.ADDED,
      DisplayField.TITLE,
    ]
    expect(documentListViewService.displayFields).toEqual([
      DisplayField.ADDED,
      DisplayField.TITLE,
    ])
    expect(localStorageSpy).toHaveBeenCalled()
    // reload triggered
    httpTestingController.match(
      `${environment.apiBaseUrl}documents/?page=1&page_size=50&ordering=-created&browse=true`
    )
    documentListViewService.displayFields = null
    httpTestingController.match(
      `${environment.apiBaseUrl}documents/?page=1&page_size=50&ordering=-created&browse=true`
    )
    expect(documentListViewService.displayFields).toEqual(
      DEFAULT_DISPLAY_FIELDS.filter((f) => f.id !== DisplayField.ADDED).map(
        (f) => f.id
      )
    )
  })

  it('should not filter out custom fields if settings not initialized', () => {
    const customFields = ['custom_field_1', 'custom_field_2']
    documentListViewService.displayFields = customFields as any
    expect(documentListViewService.displayFields).toEqual(customFields)
    const mockDisplayFields = [
      { id: DisplayField.ADDED, name: 'Added' },
      { id: DisplayField.TITLE, name: 'Title' },
      { id: 'custom_field_1', name: 'Custom Field 1' },
    ] as any
    jest
      .spyOn(settingsService.allDisplayFields, 'toString')
      .mockReturnValue(mockDisplayFields.toString() as any)
    // Mock the signal directly by overriding its value
    settingsService.allDisplayFields = jest.fn(() => mockDisplayFields) as any
    settingsService.displayFieldsInit.emit(true)
    expect(documentListViewService.displayFields).toEqual(['custom_field_1'])

    // will now filter on set
    documentListViewService.displayFields = customFields as any
    expect(documentListViewService.displayFields).toEqual(['custom_field_1'])
  })

  it('should generate quick filter URL with filter rules', () => {
    const routerSpy = jest.spyOn(router, 'createUrlTree')
    const urlTree = documentListViewService.getQuickFilterUrl(filterRules)
    expect(routerSpy).toHaveBeenCalledWith(['/documents'], {
      queryParams: expect.objectContaining({
        tags__id__all: tags__id__all,
      }),
    })
    expect(urlTree).toBeDefined()
  })

  it('should generate quick filter URL preserving default state', () => {
    documentListViewService.reload()
    httpTestingController.expectOne(
      `${environment.apiBaseUrl}documents/?page=1&page_size=50&ordering=-created&browse=true`
    )
    const urlTree = documentListViewService.getQuickFilterUrl(filterRules)
    expect(urlTree).toBeDefined()
    expect(router.createUrlTree).toBeDefined()
  })
})
