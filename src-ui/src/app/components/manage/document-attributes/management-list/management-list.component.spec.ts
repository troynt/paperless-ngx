import { DatePipe } from '@angular/common'
import {
  HttpErrorResponse,
  provideHttpClient,
  withInterceptorsFromDi,
} from '@angular/common/http'
import {
  HttpTestingController,
  provideHttpClientTesting,
} from '@angular/common/http/testing'
import { ComponentFixture, TestBed } from '@angular/core/testing'
import { FormsModule, ReactiveFormsModule } from '@angular/forms'
import { By } from '@angular/platform-browser'
import { RouterLinkWithHref } from '@angular/router'
import { RouterTestingModule } from '@angular/router/testing'
import {
  NgbModal,
  NgbModalModule,
  NgbModalRef,
  NgbPaginationModule,
} from '@ng-bootstrap/ng-bootstrap'
import { NEVER, of, throwError } from 'rxjs'
import { routes } from 'src/app/app-routing.module'
import { FILTER_HAS_TAGS_ALL } from 'src/app/data/filter-rule-type'
import {
  MATCH_AUTO,
  MATCH_LITERAL,
  MATCH_NONE,
} from 'src/app/data/matching-model'
import { Tag } from 'src/app/data/tag'
import { SETTINGS_KEYS } from 'src/app/data/ui-settings'
import { IfPermissionsDirective } from 'src/app/directives/if-permissions.directive'
import { SortableDirective } from 'src/app/directives/sortable.directive'
import { PermissionsGuard } from 'src/app/guards/permissions.guard'
import { DocumentListViewService } from 'src/app/services/document-list-view.service'
import {
  PermissionAction,
  PermissionsService,
} from 'src/app/services/permissions.service'
import { BulkEditObjectOperation } from 'src/app/services/rest/abstract-name-filter-service'
import { TagService } from 'src/app/services/rest/tag.service'
import { SettingsService } from 'src/app/services/settings.service'
import { TaskNotificationService } from 'src/app/services/task-notification.service'
import { ToastService } from 'src/app/services/toast.service'
import { environment } from 'src/environments/environment'
import { ConfirmDialogComponent } from '../../../common/confirm-dialog/confirm-dialog.component'
import { EditDialogComponent } from '../../../common/edit-dialog/edit-dialog.component'
import { PageHeaderComponent } from '../../../common/page-header/page-header.component'
import { PermissionsDialogComponent } from '../../../common/permissions-dialog/permissions-dialog.component'
import { ManagementListComponent } from './management-list.component'
import { MergeMetadataDialogComponent } from './merge-metadata-dialog.component'
import { MergeSuggestionsDialogComponent } from './merge-suggestions-dialog.component'
import { TagListComponent } from './tag-list/tag-list.component'

const tags: Tag[] = [
  {
    id: 1,
    name: 'Tag1 Foo',
    matching_algorithm: MATCH_LITERAL,
    match: 'foo',
    document_count: 35,
  },
  {
    id: 2,
    name: 'Tag2',
    matching_algorithm: MATCH_NONE,
    document_count: 0,
  },
  {
    id: 3,
    name: 'Tag3',
    matching_algorithm: MATCH_AUTO,
    document_count: 5,
  },
]

describe('ManagementListComponent', () => {
  let component: ManagementListComponent<Tag>
  let fixture: ComponentFixture<ManagementListComponent<Tag>>
  let tagService: TagService
  let modalService: NgbModal
  let toastService: ToastService
  let documentListViewService: DocumentListViewService
  let permissionsService: PermissionsService
  let settingsService: SettingsService

  beforeEach(async () => {
    TestBed.configureTestingModule({
      imports: [
        NgbPaginationModule,
        FormsModule,
        ReactiveFormsModule,
        NgbModalModule,
        RouterTestingModule.withRoutes(routes),
        TagListComponent,
        SortableDirective,
        PageHeaderComponent,
        IfPermissionsDirective,
        ConfirmDialogComponent,
        PermissionsDialogComponent,
      ],
      providers: [
        DatePipe,
        PermissionsGuard,
        provideHttpClient(withInterceptorsFromDi()),
        provideHttpClientTesting(),
      ],
    }).compileComponents()

    tagService = TestBed.inject(TagService)
    jest
      .spyOn(tagService, 'listFiltered')
      .mockImplementation(
        (page, pageSize, sortField, sortReverse, nameFilter, fullPerms) => {
          const results = nameFilter
            ? tags.filter((t) => t.name.toLowerCase().includes(nameFilter))
            : tags
          return of({
            count: results.length,
            results,
          })
        }
      )
    permissionsService = TestBed.inject(PermissionsService)
    jest.spyOn(permissionsService, 'currentUserCan').mockReturnValue(true)
    jest
      .spyOn(permissionsService, 'currentUserHasObjectPermissions')
      .mockReturnValue(true)
    jest
      .spyOn(permissionsService, 'currentUserOwnsObject')
      .mockReturnValue(true)
    modalService = TestBed.inject(NgbModal)
    toastService = TestBed.inject(ToastService)
    documentListViewService = TestBed.inject(DocumentListViewService)
    settingsService = TestBed.inject(SettingsService)
    fixture = TestBed.createComponent(TagListComponent)
    component = fixture.componentInstance
    fixture.detectChanges()
  })

  // These tests are shared among all management list components

  it('should support filtering, clear on Esc key', () => {
    jest.useFakeTimers()
    const nameFilterInput = fixture.debugElement.query(By.css('input'))
    nameFilterInput.nativeElement.value = 'foo'
    // nameFilterInput.nativeElement.dispatchEvent(new Event('input'))
    component.nameFilter = 'foo' // subject normally triggered by ngModel
    jest.advanceTimersByTime(400) // debounce
    fixture.detectChanges()
    expect(component.data()).toEqual([tags[0]])

    nameFilterInput.nativeElement.dispatchEvent(
      new KeyboardEvent('keyup', { code: 'Escape' })
    )
    jest.advanceTimersByTime(400) // debounce
    fixture.detectChanges()
    expect(component.nameFilter).toBeNull()
    expect(component.data()).toEqual(tags)
    jest.advanceTimersByTime(100) // load
    jest.useRealTimers()
  })

  it('should support create, show notification on error / success', () => {
    let modal: NgbModalRef
    modalService.activeInstances.subscribe((m) => (modal = m[m.length - 1]))
    const toastErrorSpy = jest.spyOn(toastService, 'showError')
    const toastInfoSpy = jest.spyOn(toastService, 'showSuccess')
    const reloadSpy = jest.spyOn(component, 'reloadData')

    component.openCreateDialog()

    expect(modal).not.toBeUndefined()
    const editDialog = modal.componentInstance as EditDialogComponent<Tag>

    // fail first
    editDialog.failed.emit({ error: 'error creating item' })
    expect(toastErrorSpy).toHaveBeenCalled()
    expect(reloadSpy).not.toHaveBeenCalled()

    // succeed
    editDialog.succeeded.emit()
    expect(toastInfoSpy).toHaveBeenCalled()
    expect(reloadSpy).toHaveBeenCalled()
  })

  it('should support edit, show notification on error / success', () => {
    let modal: NgbModalRef
    modalService.activeInstances.subscribe((m) => (modal = m[m.length - 1]))
    const toastErrorSpy = jest.spyOn(toastService, 'showError')
    const toastInfoSpy = jest.spyOn(toastService, 'showSuccess')
    const reloadSpy = jest.spyOn(component, 'reloadData')

    component.openEditDialog(tags[0])

    expect(modal).not.toBeUndefined()
    const editDialog = modal.componentInstance as EditDialogComponent<Tag>
    expect(editDialog.object).toEqual(tags[0])

    // fail first
    editDialog.failed.emit({ error: 'error editing item' })
    expect(toastErrorSpy).toHaveBeenCalled()
    expect(reloadSpy).not.toHaveBeenCalled()

    // succeed
    editDialog.succeeded.emit()
    expect(toastInfoSpy).toHaveBeenCalled()
    expect(reloadSpy).toHaveBeenCalled()
  })

  it('should support delete, show notification on error / success', () => {
    let modal: NgbModalRef
    modalService.activeInstances.subscribe((m) => (modal = m[m.length - 1]))
    const toastErrorSpy = jest.spyOn(toastService, 'showError')
    const deleteSpy = jest.spyOn(tagService, 'delete')
    const reloadSpy = jest.spyOn(component, 'reloadData')

    component.openDeleteDialog(tags[0])

    expect(modal).not.toBeUndefined()
    const editDialog = modal.componentInstance as ConfirmDialogComponent

    // fail first
    deleteSpy.mockReturnValueOnce(throwError(() => new Error('error deleting')))
    editDialog.confirmClicked.emit()
    expect(toastErrorSpy).toHaveBeenCalled()
    expect(reloadSpy).not.toHaveBeenCalled()

    // succeed
    deleteSpy.mockReturnValueOnce(of(true))
    editDialog.confirmClicked.emit()
    expect(reloadSpy).toHaveBeenCalled()
  })

  it('should use API count for pagination and nested ids for displayed total', () => {
    jest.useFakeTimers()
    jest.spyOn(tagService, 'listFiltered').mockReturnValueOnce(
      of({
        count: 1,
        display_count: 3,
        results: tags.slice(0, 1),
      })
    )

    component.reloadData()
    jest.advanceTimersByTime(100)

    expect(component.collectionSize()).toBe(1)
    expect(component.displayCollectionSize()).toBe(3)
    jest.useRealTimers()
  })

  it('should support quick filter for objects', () => {
    const expectedUrl = documentListViewService.getQuickFilterUrl([
      { rule_type: FILTER_HAS_TAGS_ALL, value: tags[0].id.toString() },
    ])
    const filterLink = fixture.debugElement.query(
      By.css('a.btn-outline-secondary')
    )
    expect(filterLink).toBeTruthy()
    const routerLink = filterLink.injector.get(RouterLinkWithHref)
    expect(routerLink.urlTree).toEqual(expectedUrl)
  })

  it('should reload on sort', () => {
    const reloadSpy = jest.spyOn(component, 'reloadData')
    const sortable = fixture.debugElement.query(By.directive(SortableDirective))
    sortable.triggerEventHandler('click')
    expect(reloadSpy).toHaveBeenCalled()
  })

  it('should fall back to first page if error is page is out of range', () => {
    jest.spyOn(tagService, 'listFiltered').mockReturnValueOnce(
      throwError(
        () =>
          new HttpErrorResponse({
            status: 404,
            error: { detail: 'Invalid page' },
          })
      )
    )
    component.page.set(2)
    component.reloadData()
    expect(component.page()).toEqual(1)
  })

  it('updates the page checkbox when the selectable rows change', () => {
    const checkbox: HTMLInputElement =
      fixture.nativeElement.querySelector('#all-objects')
    checkbox.click()
    fixture.detectChanges()
    expect(component.selectedObjects().size).toBe(tags.length)
    expect(checkbox.checked).toBe(true)

    component.data.set([...tags, { id: 4, name: 'New tag' }])
    fixture.detectChanges()
    expect(checkbox.checked).toBe(false)
  })

  it('selectNone should clear the selection', () => {
    component.selectAll()
    component.selectNone()

    expect(component.hasSelection).toBe(false)
    expect(component.areAllPageItemsSelected()).toBe(false)
  })

  it('selectPage should select current page items or clear selection', () => {
    component.selectPage()
    expect(component.selectedObjects()).toEqual(new Set(tags.map((t) => t.id)))
    expect(component.areAllPageItemsSelected()).toBe(true)

    component.clearSelection()
    expect(component.selectedObjects().size).toBe(0)
    expect(component.areAllPageItemsSelected()).toBe(false)
  })

  it('selectAll should activate all-selection mode', () => {
    ;(tagService.listFiltered as jest.Mock).mockClear()
    component.collectionSize.set(tags.length)
    component.displayCollectionSize.set(10)

    component.selectAll()

    expect(tagService.listFiltered).not.toHaveBeenCalled()
    expect(component.selectedObjects()).toEqual(new Set(tags.map((t) => t.id)))
    expect(component.hasSelection).toBe(true)
    expect(component.selectedCount).toBe(10)
    expect(component.areAllPageItemsSelected()).toBe(true)

    component.toggleSelected(tags[0])
    expect(component.selectedCount).toBe(tags.length - 1)
    expect(component.areAllPageItemsSelected()).toBe(false)
  })

  it('selectAll should clear selection when collection size is zero', () => {
    component.selectPage()
    component.collectionSize.set(0)

    component.selectAll()

    expect(component.selectedObjects().size).toBe(0)
    expect(component.areAllPageItemsSelected()).toBe(false)
  })

  it('toggleSelected should toggle object selection and update toggle state', () => {
    component.toggleSelected(tags[0])
    expect(component.selectedObjects().has(tags[0].id)).toBe(true)
    expect(component.areAllPageItemsSelected()).toBe(false)

    component.toggleSelected(tags[1])
    component.toggleSelected(tags[2])
    expect(component.areAllPageItemsSelected()).toBe(true)

    component.toggleSelected(tags[1])
    expect(component.selectedObjects().has(tags[1].id)).toBe(false)
    expect(component.areAllPageItemsSelected()).toBe(false)
  })

  it('areAllPageItemsSelected should return false when page has no selectable items', () => {
    component.data.set([])
    expect(component.areAllPageItemsSelected()).toBe(false)
  })

  it('scans with per-run AI consent and only merges after review', () => {
    const queued = jest
      .spyOn(TestBed.inject(TaskNotificationService), 'showQueued')
      .mockImplementation(() => {})
    settingsService.set(SETTINGS_KEYS.AI_ENABLED, true)
    const http = TestBed.inject(HttpTestingController)
    http
      .expectOne((req) => req.url.endsWith('/custom_fields/'))
      .flush({
        count: 0,
        results: [],
      })
    const url = `${environment.apiBaseUrl}tags/`
    const queue = `${url}merge_suggestions/`
    const pair = {
      key: 'pair',
      reason: 'ai' as const,
      items: [
        { id: 10, name: 'Receipt' },
        { id: 20, name: 'Proof of payment' },
      ],
    }
    let modal: NgbModalRef
    modalService.activeInstances.subscribe((m) => (modal = m[m.length - 1]))
    component.openSuggestions()
    TestBed.tick()
    const dialog: MergeSuggestionsDialogComponent<Tag> = modal.componentInstance
    http.expectOne(queue).flush({ status: 'idle', results: [] })
    dialog.scan()
    const local = http.expectOne(`${url}scan_duplicates/`)
    expect(local.request.body).toEqual({ use_ai: false, from_webui: true })
    local.flush({ task_id: 'local-scan' })
    expect(queued).toHaveBeenCalledWith(
      'local-scan',
      'Duplicate scan queued for tags.'
    )
    http.expectOne(queue).flush({ status: 'complete', results: [] })
    dialog.useAI = true
    dialog.scan()
    const ai = http.expectOne(`${url}scan_duplicates/`)
    expect(ai.request.body).toEqual({ use_ai: true, from_webui: true })
    expect(dialog.useAI).toBe(false)
    ai.flush({ task_id: 'ai-scan' })
    expect(queued).toHaveBeenCalledWith(
      'ai-scan',
      'Duplicate scan queued for tags.'
    )
    http.expectOne(queue).flush({ status: 'complete', results: [pair] })
    TestBed.tick()
    expect(document.body.textContent).toContain('Proof of payment')
    dialog.review.emit(pair)
    const merge: MergeMetadataDialogComponent = modal.componentInstance
    expect(merge.selected).toEqual(pair.items)
    http.expectNone(`${url}10/merge/`)
    merge.target = pair.items[0]
    merge.confirmClicked.emit()
    const request = http.expectOne(`${url}10/merge/`)
    expect(request.request.body).toEqual({
      selected_ids: [10, 20],
      keep_synonyms: true,
      suggestion_key: 'pair',
    })
    request.flush(null)
    http.expectOne(queue).flush({ status: 'complete', results: [] })
    http.verify()
    modalService.dismissAll()
  })

  it('rejects invalid thresholds and prevents selecting stale rows while reloading', () => {
    const input: HTMLInputElement = fixture.nativeElement.querySelector(
      '#documentCountLimit'
    )
    input.value = '5'
    input.dispatchEvent(new Event('input'))
    fixture.detectChanges()
    component.selectAll()
    expect(component.hasSelection).toBe(true)
    input.value = '0'
    input.dispatchEvent(new Event('input'))
    expect(input.value).toBe('5')
    expect(component.hasSelection).toBe(false)

    jest.spyOn(tagService, 'listFiltered').mockReturnValueOnce(NEVER)
    input.value = ''
    input.dispatchEvent(new Event('input'))
    expect(component.loading()).toBe(true)
    expect(component.data()).toEqual([])
    component.selectAll()
    expect(component.hasSelection).toBe(false)
  })

  it('applies the tag count threshold to all pages and bulk deletion', () => {
    const bulk = jest
      .spyOn(tagService, 'bulk_edit_objects')
      .mockReturnValue(of('OK'))
    component.page.set(2)
    component.selectAll()
    component.filterByCount(5)
    expect(component.page()).toBe(1)
    expect(component.hasSelection).toBe(false)
    expect(tagService.listFiltered).toHaveBeenLastCalledWith(
      1,
      25,
      undefined,
      undefined,
      undefined,
      true,
      { document_count__lt: 5, include_document_count: true }
    )
    component.selectAll()
    let modal: NgbModalRef
    modalService.activeInstances.subscribe((m) => (modal = m[m.length - 1]))
    component.delete()
    modal.componentInstance.confirmClicked.emit(null)
    expect(bulk).toHaveBeenCalledWith(
      [],
      BulkEditObjectOperation.Delete,
      null,
      null,
      true,
      { document_count__lt: 5 }
    )
    component.filterByCount(null)
    expect(tagService.listFiltered).toHaveBeenLastCalledWith(
      1,
      25,
      undefined,
      undefined,
      undefined,
      true,
      { is_root: true, include_document_count: false }
    )
  })

  it('merges only the reviewed duplicates and retries without synonyms', () => {
    const listAll = jest.spyOn(tagService, 'listAll')
    const merge = jest
      .spyOn(tagService, 'merge')
      .mockReturnValueOnce(
        throwError(() => new HttpErrorResponse({ status: 403 }))
      )
      .mockReturnValueOnce(of(undefined))
    let modal: NgbModalRef
    modalService.activeInstances.subscribe((m) => (modal = m[m.length - 1]))
    component.selectAll()
    expect(component.canMerge).toBe(false)
    component.clearSelection()
    component.data.set([{ ...tags[2], children: [tags[0], tags[1]] }, tags[1]])
    component.toggleSelected(tags[0])
    expect(component.canMerge).toBe(false)
    component.toggleSelected(tags[1])
    component.openMergeDialog()
    expect(listAll).not.toHaveBeenCalled()
    const dialog: MergeMetadataDialogComponent = modal.componentInstance
    TestBed.tick()
    document
      .getElementById('mergeTarget')
      .dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
    TestBed.tick()
    const options = document.querySelectorAll<HTMLElement>('.ng-option')
    expect(Array.from(options, (option) => option.textContent.trim())).toEqual([
      tags[0].name,
      tags[1].name,
    ])
    options[1].click()
    dialog.confirmClicked.emit()
    expect(merge).toHaveBeenCalledWith(2, [1, 2], true)
    expect(dialog.saving()).toBe(false)
    dialog.keepSynonyms = false
    dialog.target = tags[0]
    dialog.confirmClicked.emit()
    expect(merge).toHaveBeenLastCalledWith(1, [1, 2], false)
    expect(component.hasSelection).toBe(false)
  })

  it('should support bulk edit permissions', () => {
    const bulkEditPermsSpy = jest.spyOn(tagService, 'bulk_edit_objects')
    component.toggleSelected(tags[0])
    component.toggleSelected(tags[1])
    component.toggleSelected(tags[2])
    component.toggleSelected(tags[2]) // uncheck, for coverage
    const selected = new Set([tags[0].id, tags[1].id])
    expect(component.selectedObjects()).toEqual(selected)
    let modal: NgbModalRef
    modalService.activeInstances.subscribe((m) => (modal = m[m.length - 1]))
    fixture.detectChanges()
    component.setPermissions()
    expect(modal).not.toBeUndefined()

    // fail first
    bulkEditPermsSpy.mockReturnValueOnce(
      throwError(() => new Error('error setting permissions'))
    )
    const errorToastSpy = jest.spyOn(toastService, 'showError')
    modal.componentInstance.confirmClicked.emit({
      permissions: {},
      merge: true,
    })
    expect(bulkEditPermsSpy).toHaveBeenCalled()
    expect(errorToastSpy).toHaveBeenCalled()

    const successToastSpy = jest.spyOn(toastService, 'showSuccess')
    bulkEditPermsSpy.mockReturnValueOnce(of('OK'))
    modal.componentInstance.confirmClicked.emit({
      permissions: {},
      merge: true,
    })
    expect(bulkEditPermsSpy).toHaveBeenCalled()
    expect(successToastSpy).toHaveBeenCalled()
  })

  it('should support bulk edit permissions for all filtered items', () => {
    const bulkEditPermsSpy = jest
      .spyOn(tagService, 'bulk_edit_objects')
      .mockReturnValue(of('OK'))
    component.selectAll()

    let modal: NgbModalRef
    modalService.activeInstances.subscribe((m) => (modal = m[m.length - 1]))
    fixture.detectChanges()
    component.setPermissions()
    expect(modal).not.toBeUndefined()

    modal.componentInstance.confirmClicked.emit({
      permissions: {},
      merge: true,
    })

    expect(bulkEditPermsSpy).toHaveBeenCalledWith(
      [],
      BulkEditObjectOperation.SetPermissions,
      {},
      true,
      true,
      { is_root: true }
    )
  })

  it('should support bulk delete objects', () => {
    const bulkEditSpy = jest.spyOn(tagService, 'bulk_edit_objects')
    component.toggleSelected(tags[0])
    component.toggleSelected(tags[1])
    const selected = new Set([tags[0].id, tags[1].id])
    expect(component.selectedObjects()).toEqual(selected)
    let modal: NgbModalRef
    modalService.activeInstances.subscribe((m) => (modal = m[m.length - 1]))
    fixture.detectChanges()
    component.delete()
    expect(modal).not.toBeUndefined()

    // fail first
    bulkEditSpy.mockReturnValueOnce(
      throwError(() => new Error('error setting permissions'))
    )
    const errorToastSpy = jest.spyOn(toastService, 'showError')
    modal.componentInstance.confirmClicked.emit(null)
    expect(bulkEditSpy).toHaveBeenCalledWith(
      Array.from(selected),
      BulkEditObjectOperation.Delete,
      null,
      null,
      false,
      null
    )
    expect(errorToastSpy).toHaveBeenCalled()

    const successToastSpy = jest.spyOn(toastService, 'showSuccess')
    bulkEditSpy.mockReturnValueOnce(of('OK'))
    modal.componentInstance.confirmClicked.emit(null)
    expect(bulkEditSpy).toHaveBeenCalled()
    expect(successToastSpy).toHaveBeenCalled()
  })

  it('should support bulk delete for all filtered items', () => {
    const bulkEditSpy = jest
      .spyOn(tagService, 'bulk_edit_objects')
      .mockReturnValue(of('OK'))

    component.selectAll()
    let modal: NgbModalRef
    modalService.activeInstances.subscribe((m) => (modal = m[m.length - 1]))
    fixture.detectChanges()
    component.delete()
    expect(modal).not.toBeUndefined()

    modal.componentInstance.confirmClicked.emit(null)
    expect(bulkEditSpy).toHaveBeenCalledWith(
      [],
      BulkEditObjectOperation.Delete,
      null,
      null,
      true,
      { is_root: true }
    )
  })

  it('should disallow bulk permissions or delete objects if no global perms', () => {
    jest.spyOn(permissionsService, 'currentUserCan').mockReturnValue(false)
    expect(component.userCanBulkEdit(PermissionAction.Delete)).toBeFalsy()
    expect(component.userCanBulkEdit(PermissionAction.Change)).toBeFalsy()
  })

  it('should return an original object from filtered child object', () => {
    const childTag: Tag = {
      id: 4,
      name: 'Child Tag',
      matching_algorithm: MATCH_LITERAL,
      match: 'child',
      document_count: 10,
      parent: 1,
    }
    component['unfilteredData'].update((data) => [...data, childTag])
    const original = component.getOriginalObject({ id: 4 } as Tag)
    expect(original).toEqual(childTag)
  })

  it('pageSize getter should return stored page size or default to 25', () => {
    jest.spyOn(settingsService, 'get').mockReturnValue({ tags: 50 })
    component.typeNamePlural = 'tags'

    expect(component.pageSize).toBe(50)
  })

  it('pageSize getter should return 25 when no size is stored', () => {
    const settingsService = TestBed.inject(SettingsService)
    jest.spyOn(settingsService, 'get').mockReturnValue({})
    component.typeNamePlural = 'tags'

    expect(component.pageSize).toBe(25)
  })

  it('pageSize setter should update settings, reset page and reload data on success', () => {
    const reloadSpy = jest.spyOn(component, 'reloadData')
    const toastErrorSpy = jest.spyOn(toastService, 'showError')

    jest.spyOn(settingsService, 'get').mockReturnValue({ tags: 25 })
    jest.spyOn(settingsService, 'set').mockImplementation(() => {})
    jest
      .spyOn(settingsService, 'storeSettings')
      .mockReturnValue(of({ success: true }))

    component.typeNamePlural = 'tags'
    component.page.set(2)
    component.pageSize = 100

    expect(settingsService.set).toHaveBeenCalledWith(
      SETTINGS_KEYS.OBJECT_LIST_SIZES,
      { tags: 100 }
    )
    expect(component.page()).toBe(1)
    expect(reloadSpy).toHaveBeenCalled()
    expect(toastErrorSpy).not.toHaveBeenCalled()
  })

  it('pageSize setter should show error toast on settings store failure', () => {
    const reloadSpy = jest.spyOn(component, 'reloadData')
    const toastErrorSpy = jest.spyOn(toastService, 'showError')

    jest.spyOn(settingsService, 'get').mockReturnValue({ tags: 25 })
    jest.spyOn(settingsService, 'set').mockImplementation(() => {})
    jest
      .spyOn(settingsService, 'storeSettings')
      .mockReturnValue(throwError(() => new Error('error storing settings')))

    component.typeNamePlural = 'tags'
    component.pageSize = 50

    expect(toastErrorSpy).toHaveBeenCalledWith(
      'Error saving settings',
      expect.any(Error)
    )
    expect(reloadSpy).not.toHaveBeenCalled()
  })
})
