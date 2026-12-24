import {
  afterNextRender,
  inject,
  Injectable,
  Injector,
  signal,
} from '@angular/core'
import { ParamMap, Router, UrlTree } from '@angular/router'
import { Observable, shareReplay, Subject, takeUntil, tap } from 'rxjs'
import {
  DEFAULT_DISPLAY_FIELDS,
  DisplayField,
  DisplayMode,
  Document,
} from '../data/document'
import { FilterRule } from '../data/filter-rule'
import {
  BrowsePage,
  FilterCountField,
  Results,
  SelectionData,
  SelectionDataItem,
} from '../data/results'
import { SavedView } from '../data/saved-view'
import { DOCUMENT_LIST_SERVICE } from '../data/storage-keys'
import { SETTINGS_KEYS } from '../data/ui-settings'
import {
  cloneFilterRules,
  filterRulesDiffer,
  isFullTextFilterRule,
} from '../utils/filter-rules'
import { paramsFromViewState, paramsToViewState } from '../utils/query-params'
import { DocumentService } from './rest/document.service'
import { SettingsService } from './settings.service'

const LIST_DEFAULT_DISPLAY_FIELDS: DisplayField[] = DEFAULT_DISPLAY_FIELDS.map(
  (f) => f.id
).filter((f) => f !== DisplayField.ADDED)

const RESTORABLE_LIST_VIEW_STATE_KEYS: (keyof ListViewState)[] = [
  'title',
  'documents',
  'currentPage',
  'collectionSize',
  'sortField',
  'sortReverse',
  'filterRules',
  'selected',
  'pageSize',
  'displayMode',
  'displayFields',
]

/**
 * Captures the current state of the list view.
 */
export interface ListViewState {
  /**
   * Title of the document list view. Either "Documents" (localized) or the name of a saved view.
   */
  title?: string

  /**
   * Current paginated list of documents displayed.
   */
  documents?: Document[]

  currentPage: number

  /**
   * Total amount of documents with the current filter rules. Used to calculate the number of pages.
   */
  collectionSize?: number

  /**
   * Currently selected sort field.
   */
  sortField: string

  /**
   * True if the list is sorted in reverse.
   */
  sortReverse: boolean

  /**
   * Filter rules for the current list view.
   */
  filterRules: FilterRule[]

  /**
   * Contains the IDs of all selected documents.
   */
  selected?: Set<number>

  /**
   * True if the full filtered result set is selected.
   */
  allSelected?: boolean

  /**
   * Document IDs excluded from the full filtered result set.
   */
  excluded?: Set<number>

  /**
   * The page size of the list view.
   */
  pageSize?: number

  /**
   * Display mode of the list view.
   */
  displayMode?: DisplayMode

  /**
   * The fields to display in the document list.
   */
  displayFields?: DisplayField[]
}

/**
 * This service manages the document list which is displayed using the document list view.
 *
 * This service also serves saved views by transparently switching between the document list
 * and saved views on request. See below.
 */
@Injectable({
  providedIn: 'root',
})
export class DocumentListViewService {
  private readonly injector = inject(Injector)
  private documentService = inject(DocumentService)
  private settings = inject(SettingsService)
  private router = inject(Router)

  // Cursor moves replace the page request without cancelling a query's total.
  private pageRequest:
    { state: 'idle' | 'loading' } | { state: 'failed'; error: string } = {
    state: 'idle',
  }

  get isReloading(): boolean {
    return this.pageRequest.state === 'loading'
  }

  get error(): string {
    return this.pageRequest.state === 'failed' ? this.pageRequest.error : null
  }

  initialized: boolean = false
  private navigation?: Pick<
    BrowsePage<Document>,
    'next_cursor' | 'previous_cursor' | 'has_next' | 'has_previous'
  >
  private readonly cancelTotal = new Subject<void>()
  private totalRequest: 'idle' | 'loading' | 'failed' = 'idle'
  private onTotal?: () => void
  get totalError(): boolean {
    return this.totalRequest === 'failed'
  }
  private readonly stateVersion = signal(0)

  rangeSelectionAnchorIndex: number
  lastRangeSelectionToIndex: number

  readonly selectionData = signal<Partial<SelectionData>>({})
  private readonly countRequests = new Map<
    string,
    Observable<SelectionDataItem[]>
  >()
  private readonly countsInvalidated = new Subject<void>()

  getFilterCounts(
    field: FilterCountField,
    ids?: number[]
  ): Observable<SelectionDataItem[]> {
    const key = `${field}:${ids?.join(',') ?? 'all'}`
    let request = this.countRequests.get(key)
    if (!request) {
      request = this.documentService
        .getFilterCounts(field, this.filterRules, ids)
        .pipe(
          takeUntil(this.countsInvalidated),
          tap((counts) =>
            this.selectionData.update((data) => {
              const name = `selected_${field}` as const
              const merged = new Map(
                (data[name] ?? []).map((item) => [item.id, item])
              )
              counts.forEach((item) => merged.set(item.id, item))
              return { ...data, [name]: [...merged.values()] }
            })
          ),
          shareReplay({ bufferSize: 1, refCount: true })
        )
      this.countRequests.set(key, request)
    }
    return request
  }

  private clearFilterCounts() {
    this.countsInvalidated.next()
    this.countRequests.clear()
    this.selectionData.set({})
  }

  private unsubscribeNotifier: Subject<any> = new Subject()

  private listViewStates: Map<number, ListViewState> = new Map()

  private _activeSavedViewId: number = null

  private displayFieldsInitialized: boolean = false

  private markChanged(): void {
    this.stateVersion.update((version) => version + 1)
  }

  private trackState(): void {
    this.stateVersion()
  }

  private restoreListViewState(savedState: unknown): ListViewState {
    const newState = this.defaultListViewState()

    if (
      !savedState ||
      typeof savedState !== 'object' ||
      Array.isArray(savedState)
    ) {
      return newState
    }

    const parsedState = savedState as Partial<
      Record<keyof ListViewState, unknown>
    >
    const mutableState = newState as Record<keyof ListViewState, unknown>

    for (const key of RESTORABLE_LIST_VIEW_STATE_KEYS) {
      const value = parsedState[key]
      if (value != null) {
        mutableState[key] = value
      }
    }

    return newState
  }

  get activeSavedViewId() {
    this.trackState()
    return this._activeSavedViewId
  }

  get activeSavedViewTitle() {
    this.trackState()
    return this.activeListViewState.title
  }

  constructor() {
    let documentListViewConfigJson = localStorage.getItem(
      DOCUMENT_LIST_SERVICE.CURRENT_VIEW_CONFIG
    )
    if (documentListViewConfigJson) {
      try {
        let savedState: ListViewState = JSON.parse(documentListViewConfigJson)
        let newState = this.restoreListViewState(savedState)
        this.listViewStates.set(null, newState)
      } catch (e) {
        localStorage.removeItem(DOCUMENT_LIST_SERVICE.CURRENT_VIEW_CONFIG)
      }
    }

    this.settings.displayFieldsInit.subscribe(() => {
      this.displayFieldsInitialized = true
      if (this.activeListViewState.displayFields) {
        this.activeListViewState.displayFields =
          this.activeListViewState.displayFields.filter((field) =>
            this.settings.allDisplayFields().some((f) => f.id === field)
          )
        this.saveDocumentListView()
      }
      this.markChanged()
    })
  }

  private defaultListViewState(): ListViewState {
    return {
      title: null,
      documents: [],
      currentPage: 1,
      collectionSize: null,
      sortField: 'created',
      sortReverse: true,
      filterRules: [],
      selected: new Set<number>(),
      allSelected: false,
      excluded: new Set<number>(),
    }
  }

  private syncSelectedToCurrentPage() {
    if (!this.allSelected) {
      return
    }

    this.selected.clear()
    this.documents
      ?.filter((doc) => !this.excluded.has(doc.id))
      .forEach((doc) => this.selected.add(doc.id))

    if (this.collectionSize === 0) {
      this.selectNone()
    }
  }

  private get activeListViewState() {
    if (!this.listViewStates.has(this._activeSavedViewId)) {
      this.listViewStates.set(
        this._activeSavedViewId,
        this.defaultListViewState()
      )
    }
    return this.listViewStates.get(this._activeSavedViewId)
  }

  public cancelPending(): void {
    this.unsubscribeNotifier.next(true)
    this.cancelTotal.next()
    this.onTotal = undefined
    if (this.totalRequest === 'loading') this.totalRequest = 'idle'
    if (this.isReloading) {
      this.initialized = false
      this.pageRequest = { state: 'idle' }
    }
    this.clearFilterCounts()
  }

  activateSavedView(view: SavedView) {
    // Our own URL updates also emit queryParamMap. Don't cancel the total
    // or discard the freshly returned cursors when echoing the same view.
    if (this._activeSavedViewId !== (view?.id ?? null)) {
      this.cancelPending()
      this.navigation = undefined
      this.initialized = false
    }
    this.rangeSelectionAnchorIndex = this.lastRangeSelectionToIndex = null
    if (view) {
      this._activeSavedViewId = view.id
      this.loadSavedView(view)
    } else {
      this._activeSavedViewId = null
    }
    this.markChanged()
  }

  activateSavedViewWithQueryParams(view: SavedView, queryParams: ParamMap) {
    const viewState = paramsToViewState(queryParams)
    this.activateSavedView(view)
    // The route reloads once after applying the complete saved view.
    this.activeListViewState.currentPage = viewState.currentPage
    this.markChanged()
  }

  /**
   * Activate a saved view using documents that were already fetched, e.g. by a
   * dashboard widget. Does not navigate or reload.
   */
  activateSavedViewWithDocuments(
    view: SavedView,
    documents: Document[],
    collectionSize: number,
    pageSize: number
  ) {
    this.cancelPending()
    this.navigation = undefined
    this.rangeSelectionAnchorIndex = this.lastRangeSelectionToIndex = null
    this._activeSavedViewId = view.id
    this.applySavedViewConfig(view)
    this.activeListViewState.pageSize = pageSize // match the page size the documents were fetched with
    this.activeListViewState.currentPage = 1
    this.activeListViewState.documents = documents
    this.activeListViewState.collectionSize = collectionSize
    this.markChanged()
  }

  private applySavedViewConfig(view: SavedView) {
    this.activeListViewState.filterRules = cloneFilterRules(view.filter_rules)
    this.activeListViewState.sortField = view.sort_field
    this.activeListViewState.sortReverse = view.sort_reverse
    if (this._activeSavedViewId) {
      this.activeListViewState.title = view.name
    }
    this.activeListViewState.displayMode = view.display_mode
    this.activeListViewState.pageSize = view.page_size
    this.activeListViewState.displayFields = view.display_fields
  }

  loadSavedView(view: SavedView, closeCurrentView: boolean = false) {
    this.clearFilterCounts()
    if (closeCurrentView) {
      this._activeSavedViewId = null
    }

    this.applySavedViewConfig(view)

    this.reduceSelectionToFilter()
    this.markChanged()

    if (!this.router.routerState.snapshot.url.includes('/view/')) {
      this.router.navigate(['view', view.id])
    }
  }

  loadFromQueryParams(queryParams: ParamMap) {
    const paramsEmpty: boolean = queryParams.keys.length == 0
    let newState: ListViewState = this.listViewStates.get(
      this._activeSavedViewId
    )
    if (!paramsEmpty) newState = paramsToViewState(queryParams)
    if (newState == undefined) newState = this.defaultListViewState() // if nothing in local storage

    const state = this.activeListViewState
    const refresh =
      !this.initialized ||
      paramsEmpty ||
      filterRulesDiffer(state.filterRules, newState.filterRules)
    if (
      refresh ||
      state.sortField !== newState.sortField ||
      state.sortReverse !== newState.sortReverse ||
      state.currentPage !== newState.currentPage
    ) {
      state.filterRules = newState.filterRules
      state.sortField = newState.sortField
      state.sortReverse = newState.sortReverse
      state.currentPage = newState.currentPage
      this.markChanged()
      if (refresh) {
        this.reload(null, paramsEmpty)
      } else {
        // Browser back/forward changes the page without changing the result set.
        this.loadPage(state.collectionSize, false)
      }
    } else if (
      this.collectionSize == null &&
      !this.isReloading &&
      !this.totalError
    ) {
      this.loadTotal()
    }
  }

  reload(onFinish?: () => void, updateQueryParams: boolean = true) {
    this.clearFilterCounts()
    this.cancelTotal.next()
    this.onTotal = onFinish
    this.totalRequest = 'idle'
    this.activeListViewState.collectionSize = null
    // A new query's total isn't comparable to the previous query's.
    this.loadPage(null, updateQueryParams)
  }

  private finishTotal() {
    const callback = this.onTotal
    this.onTotal = undefined
    callback?.()
  }

  loadTotal() {
    if (this.totalRequest === 'loading') return
    const state = this.activeListViewState
    this.totalRequest = 'loading'
    this.markChanged()
    this.documentService
      .getTotal(state.filterRules)
      .pipe(takeUntil(this.cancelTotal))
      .subscribe({
        next: (total) => {
          this.totalRequest = 'idle'
          state.collectionSize = total
          this.syncSelectedToCurrentPage()
          this.markChanged()
          this.finishTotal()
        },
        error: () => {
          this.totalRequest = 'failed'
          this.markChanged()
        },
      })
  }

  private loadPage(
    previousCount: number | null = this.activeListViewState.collectionSize,
    updateQueryParams = true,
    cursor?: string,
    onRows?: (loaded: boolean) => void
  ) {
    const start = performance.now()
    let received = false
    this.navigation = undefined
    this.unsubscribeNotifier.next(true)
    this.pageRequest = { state: 'loading' }
    this.markChanged()
    let activeListViewState = this.activeListViewState
    this.documentService
      .listFiltered(
        activeListViewState.currentPage,
        activeListViewState.pageSize ?? this.pageSize,
        activeListViewState.sortField,
        activeListViewState.sortReverse,
        activeListViewState.filterRules,
        { browse: true, cursor }
      )
      .pipe(takeUntil(this.unsubscribeNotifier))
      .subscribe({
        next: (result: Results<Document> | BrowsePage<Document>) => {
          received = true
          this.initialized = true
          this.pageRequest = { state: 'idle' }
          if ('count' in result) {
            if (
              previousCount != null &&
              previousCount !== result.count &&
              this.countRequests.size > 0
            ) {
              this.clearFilterCounts()
            }
            activeListViewState.collectionSize = result.count
          } else {
            this.navigation = result
          }
          activeListViewState.documents = result.results
          this.syncSelectedToCurrentPage()
          this.markChanged()
          if (performance.measure) {
            afterNextRender(
              () => {
                if (this.documents === result.results) {
                  performance.clearMeasures('documents:rows')
                  performance.measure('documents:rows', { start })
                }
              },
              { injector: this.injector }
            )
          }

          if (updateQueryParams && !this._activeSavedViewId) {
            let base = ['/documents']
            this.router.navigate(base, {
              queryParams: paramsFromViewState(activeListViewState),
              replaceUrl: !this.router.routerState.snapshot.url.includes('?'), // in case navigating from params-less /documents
            })
          } else if (updateQueryParams && this._activeSavedViewId) {
            this.router.navigate([], {
              queryParams: paramsFromViewState(activeListViewState, true),
              queryParamsHandling: 'merge',
            })
          }

          onRows?.(true)
          if (activeListViewState.collectionSize == null) {
            if (!this.totalError) this.loadTotal()
          } else {
            this.finishTotal()
          }
          this.rangeSelectionAnchorIndex = this.lastRangeSelectionToIndex = null
          this.markChanged()
        },
        complete: () => {
          if (!received) onRows?.(false)
        },
        error: (error) => {
          this.pageRequest = { state: 'idle' }
          if (onRows) {
            onRows(false)
            return
          }
          if (activeListViewState.currentPage != 1 && error.status == 404) {
            // this happens when applying a filter: the current page might not be available anymore due to the reduced result set.
            activeListViewState.currentPage = 1
            this.markChanged()
            this.reload(this.onTotal, updateQueryParams)
          } else if (
            activeListViewState.sortField.indexOf('custom_field') === 0 &&
            !this.settings
              .allDisplayFields()
              .some((f) => f.id === activeListViewState.sortField)
          ) {
            // e.g. field was deleted
            this.sortField = 'created'
          } else {
            this.clearFilterCounts()
            let errorMessage
            if (
              typeof error.error === 'object' &&
              Object.keys(error.error).length > 0
            ) {
              // e.g. { archive_serial_number: Array<string> }
              errorMessage = Object.keys(error.error)
                .map((fieldName) => {
                  const fieldNameBase = fieldName.split('__')[0]
                  const fieldError: Array<string> = error.error[fieldName]
                  return `${
                    this.sortFields.find(
                      (f) => f.field?.split('__')[0] == fieldNameBase
                    )?.name ?? fieldNameBase
                  }: ${fieldError[0]}`
                })
                .join(', ')
            } else {
              errorMessage = error.error
            }
            this.pageRequest = { state: 'failed', error: errorMessage }
            this.markChanged()
          }
        },
      })
  }

  setFilterRules(filterRules: FilterRule[], resetPage: boolean = false) {
    const filtersChanged = filterRulesDiffer(this.filterRules, filterRules)
    if (
      !isFullTextFilterRule(filterRules) &&
      this.activeListViewState.sortField == 'score'
    ) {
      this.activeListViewState.sortField = 'created'
    }
    this.activeListViewState.filterRules = filterRules
    if (resetPage) {
      this.activeListViewState.currentPage = 1
    }
    this.markChanged()
    if (!this.initialized || filtersChanged) {
      this.reload()
      this.reduceSelectionToFilter()
    } else {
      this.loadPage()
    }
    this.saveDocumentListView()
  }

  get filterRules(): FilterRule[] {
    this.trackState()
    return this.activeListViewState.filterRules
  }

  get sortFields(): any[] {
    return this.documentService.sortFields
  }

  get sortFieldsFullText(): any[] {
    return this.documentService.sortFieldsFullText
  }

  set sortField(field: string) {
    this.activeListViewState.sortField = field
    this.markChanged()
    this.loadPage()
    this.saveDocumentListView()
  }

  get sortField(): string {
    this.trackState()
    return this.activeListViewState.sortField
  }

  set sortReverse(reverse: boolean) {
    this.activeListViewState.sortReverse = reverse
    this.markChanged()
    this.loadPage()
    this.saveDocumentListView()
  }

  get sortReverse(): boolean {
    this.trackState()
    return this.activeListViewState.sortReverse
  }

  get collectionSize(): number {
    this.trackState()
    return this.activeListViewState.collectionSize
  }

  get currentPage(): number {
    this.trackState()
    return this.activeListViewState.currentPage
  }

  set currentPage(page: number) {
    this.movePage(page)
  }

  get hasNextPage() {
    this.trackState()
    return this.navigation?.has_next ?? this.currentPage < this.getLastPage()
  }

  get hasPreviousPage() {
    this.trackState()
    return this.navigation?.has_previous ?? this.currentPage > 1
  }

  private movePage(page: number, onRows?: (loaded: boolean) => void) {
    if (this.activeListViewState.currentPage == page) return
    const state = this.activeListViewState
    const navigation = this.navigation
    const previousPage = state.currentPage
    const delta = page - this.currentPage
    const cursor =
      delta === 1
        ? this.navigation?.next_cursor
        : delta === -1
          ? this.navigation?.previous_cursor
          : undefined
    this.activeListViewState.currentPage = page
    this.markChanged()
    this.loadPage(
      this.collectionSize,
      !onRows,
      cursor,
      onRows
        ? (loaded) => {
            if (
              !loaded &&
              state === this.activeListViewState &&
              state.currentPage === page
            ) {
              state.currentPage = previousPage
              this.navigation = navigation
              this.markChanged()
            }
            if (loaded) this.saveDocumentListView()
            onRows(loaded)
          }
        : undefined
    )
    if (!onRows) this.saveDocumentListView()
  }

  get documents(): Document[] {
    this.trackState()
    return this.activeListViewState.documents
  }

  get selected(): Set<number> {
    this.trackState()
    return this.activeListViewState.selected
  }

  get allSelected(): boolean {
    this.trackState()
    return this.activeListViewState.allSelected ?? false
  }

  get excluded(): Set<number> {
    this.trackState()
    if (!this.activeListViewState.excluded) {
      this.activeListViewState.excluded = new Set<number>()
    }
    return this.activeListViewState.excluded
  }

  get selectedCount(): number {
    if (!this.allSelected) {
      return this.selected.size
    }
    if (this.collectionSize == null) return 0
    return Math.max(0, this.collectionSize - this.excluded.size)
  }

  get hasSelection(): boolean {
    return this.selectedCount > 0
  }

  setSort(field: string, reverse: boolean) {
    this.activeListViewState.sortField = field
    this.activeListViewState.sortReverse = reverse
    this.markChanged()
    this.loadPage()
    this.saveDocumentListView()
  }

  set displayMode(mode: DisplayMode) {
    this.activeListViewState.displayMode = mode
    this.markChanged()
    this.saveDocumentListView()
  }

  get displayMode(): DisplayMode {
    this.trackState()
    const mode = this.activeListViewState.displayMode ?? DisplayMode.SMALL_CARDS
    if (mode === ('details' as any)) {
      // legacy
      return DisplayMode.TABLE
    }
    return mode
  }

  set pageSize(size: number) {
    this.activeListViewState.pageSize = size
    this.markChanged()
    this.loadPage()
    this.saveDocumentListView()
  }

  get pageSize(): number {
    this.trackState()
    return (
      this.activeListViewState.pageSize ??
      this.settings.get(SETTINGS_KEYS.DOCUMENT_LIST_SIZE)
    )
  }

  get displayFields(): DisplayField[] {
    this.trackState()
    return this.activeListViewState.displayFields ?? LIST_DEFAULT_DISPLAY_FIELDS
  }

  set displayFields(fields: DisplayField[]) {
    this.activeListViewState.displayFields = this.displayFieldsInitialized
      ? fields?.filter((field) =>
          this.settings.allDisplayFields().some((f) => f.id === field)
        )
      : fields
    this.markChanged()
    this.saveDocumentListView()
  }

  private saveDocumentListView() {
    if (this._activeSavedViewId == null) {
      let savedState: ListViewState = {
        collectionSize: this.activeListViewState.collectionSize,
        currentPage: this.activeListViewState.currentPage,
        filterRules: this.activeListViewState.filterRules,
        sortField: this.activeListViewState.sortField,
        sortReverse: this.activeListViewState.sortReverse,
        displayMode: this.activeListViewState.displayMode,
        displayFields: this.activeListViewState.displayFields,
      }
      localStorage.setItem(
        DOCUMENT_LIST_SERVICE.CURRENT_VIEW_CONFIG,
        JSON.stringify(savedState)
      )
    }
  }

  quickFilter(filterRules: FilterRule[]) {
    this.activateSavedView(null)
    this.setFilterRules(filterRules)
    this.router.navigate(['documents'])
  }

  getQuickFilterUrl(filterRules: FilterRule[]): UrlTree {
    const defaultState = {
      ...this.defaultListViewState(),
      ...this.listViewStates.get(null),
      filterRules,
    }
    const params = paramsFromViewState(defaultState)
    return this.router.createUrlTree(['/documents'], {
      queryParams: params,
    })
  }

  getLastPage(): number {
    return Math.ceil(this.collectionSize / this.pageSize)
  }

  hasNext(doc: number) {
    if (this.documents) {
      let index = this.documents.findIndex((d) => d.id == doc)
      return (
        index != -1 && (this.hasNextPage || index + 1 < this.documents.length)
      )
    }
  }

  hasPrevious(doc: number) {
    if (this.documents) {
      let index = this.documents.findIndex((d) => d.id == doc)
      return index != -1 && (index > 0 || this.hasPreviousPage)
    }
  }

  getNext(currentDocId: number): Observable<number> {
    return new Observable((nextDocId) => {
      if (this.documents != null) {
        let index = this.documents.findIndex((d) => d.id == currentDocId)

        if (index != -1 && index + 1 < this.documents.length) {
          nextDocId.next(this.documents[index + 1].id)
          nextDocId.complete()
        } else if (index != -1 && this.hasNextPage) {
          this.movePage(this.currentPage + 1, (loaded) => {
            if (loaded && this.documents.length)
              nextDocId.next(this.documents[0].id)
            nextDocId.complete()
          })
        } else {
          nextDocId.complete()
        }
      } else {
        nextDocId.complete()
      }
    })
  }

  getPrevious(currentDocId: number): Observable<number> {
    return new Observable((prevDocId) => {
      if (this.documents != null) {
        let index = this.documents.findIndex((d) => d.id == currentDocId)

        if (index > 0) {
          prevDocId.next(this.documents[index - 1].id)
          prevDocId.complete()
        } else if (index === 0 && this.hasPreviousPage) {
          this.movePage(this.currentPage - 1, (loaded) => {
            if (loaded && this.documents.length) {
              prevDocId.next(this.documents[this.documents.length - 1].id)
            }
            prevDocId.complete()
          })
        } else {
          prevDocId.complete()
        }
      } else {
        prevDocId.complete()
      }
    })
  }

  selectNone() {
    this.activeListViewState.allSelected = false
    this.selected.clear()
    this.excluded.clear()
    this.rangeSelectionAnchorIndex = this.lastRangeSelectionToIndex = null
    this.markChanged()
  }

  reduceSelectionToFilter() {
    if (this.allSelected) {
      this.excluded.clear()
      return
    }

    if (this.selected.size > 0) {
      this.documentService
        .listAllFilteredIds(this.filterRules)
        .subscribe((ids) => {
          for (let id of this.selected) {
            if (!ids.includes(id)) {
              this.selected.delete(id)
            }
          }
          this.markChanged()
        })
    }
  }

  selectAll() {
    if (this.collectionSize == null) return
    this.activeListViewState.allSelected = true
    this.excluded.clear()
    this.syncSelectedToCurrentPage()
    this.markChanged()
  }

  selectPage() {
    this.activeListViewState.allSelected = false
    this.selected.clear()
    this.excluded.clear()
    this.documents.forEach((doc) => {
      this.selected.add(doc.id)
    })
    this.markChanged()
  }

  isSelected(d: Document) {
    return this.allSelected ? !this.excluded.has(d.id) : this.selected.has(d.id)
  }

  toggleSelected(d: Document): void {
    if (this.allSelected) {
      if (this.excluded.has(d.id)) {
        this.excluded.delete(d.id)
        this.selected.add(d.id)
      } else {
        this.excluded.add(d.id)
        this.selected.delete(d.id)
      }
    } else if (this.selected.has(d.id)) {
      this.selected.delete(d.id)
    } else {
      this.selected.add(d.id)
    }
    this.rangeSelectionAnchorIndex = this.documentIndexInCurrentView(d.id)
    this.lastRangeSelectionToIndex = null
    this.markChanged()
  }

  selectRangeTo(d: Document) {
    if (this.allSelected) {
      this.activeListViewState.allSelected = false
      this.excluded.clear()
    }

    if (this.rangeSelectionAnchorIndex !== null) {
      const documentToIndex = this.documentIndexInCurrentView(d.id)
      const fromIndex = Math.min(
        this.rangeSelectionAnchorIndex,
        documentToIndex
      )
      const toIndex = Math.max(this.rangeSelectionAnchorIndex, documentToIndex)

      if (this.lastRangeSelectionToIndex !== null) {
        // revert the old selection
        this.documents
          .slice(
            Math.min(
              this.rangeSelectionAnchorIndex,
              this.lastRangeSelectionToIndex
            ),
            Math.max(
              this.rangeSelectionAnchorIndex,
              this.lastRangeSelectionToIndex
            ) + 1
          )
          .forEach((d) => {
            this.selected.delete(d.id)
          })
      }

      this.documents.slice(fromIndex, toIndex + 1).forEach((d) => {
        this.selected.add(d.id)
      })
      this.lastRangeSelectionToIndex = documentToIndex
      this.markChanged()
    } else {
      // e.g. shift key but was first click
      this.toggleSelected(d)
    }
  }

  documentIndexInCurrentView(documentID: number): number {
    return this.documents.map((d) => d.id).indexOf(documentID)
  }
}
