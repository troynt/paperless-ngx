import { DatePipe } from '@angular/common'
import { provideHttpClient, withInterceptorsFromDi } from '@angular/common/http'
import {
  HttpTestingController,
  provideHttpClientTesting,
} from '@angular/common/http/testing'
import { EventEmitter, signal } from '@angular/core'
import { ComponentFixture, TestBed } from '@angular/core/testing'
import { By } from '@angular/platform-browser'
import { Router } from '@angular/router'
import { NgbModal, NgbModalRef } from '@ng-bootstrap/ng-bootstrap'
import { of, throwError } from 'rxjs'
import { Correspondent } from 'src/app/data/correspondent'
import { CustomField, CustomFieldDataType } from 'src/app/data/custom-field'
import { DocumentType } from 'src/app/data/document-type'
import { FILTER_TITLE } from 'src/app/data/filter-rule-type'
import { PaperlessTaskStatus } from 'src/app/data/paperless-task'
import { Results, SelectionData } from 'src/app/data/results'
import { StoragePath } from 'src/app/data/storage-path'
import { Tag } from 'src/app/data/tag'
import { WorkflowTriggerType } from 'src/app/data/workflow-trigger'
import { FilterPipe } from 'src/app/pipes/filter.pipe'
import { DocumentListViewService } from 'src/app/services/document-list-view.service'
import {
  PermissionAction,
  PermissionsService,
  PermissionType,
} from 'src/app/services/permissions.service'
import { CorrespondentService } from 'src/app/services/rest/correspondent.service'
import { CustomFieldsService } from 'src/app/services/rest/custom-fields.service'
import { DocumentTypeService } from 'src/app/services/rest/document-type.service'
import { DocumentService } from 'src/app/services/rest/document.service'
import { GroupService } from 'src/app/services/rest/group.service'
import { ShareLinkBundleService } from 'src/app/services/rest/share-link-bundle.service'
import { StoragePathService } from 'src/app/services/rest/storage-path.service'
import { TagService } from 'src/app/services/rest/tag.service'
import { UserService } from 'src/app/services/rest/user.service'
import { WorkflowService } from 'src/app/services/rest/workflow.service'
import { SettingsService } from 'src/app/services/settings.service'
import { TaskNotificationService } from 'src/app/services/task-notification.service'
import { ToastService } from 'src/app/services/toast.service'
import { TrashService } from 'src/app/services/trash.service'
import { environment } from 'src/environments/environment'
import { CorrespondentEditDialogComponent } from '../../common/edit-dialog/correspondent-edit-dialog/correspondent-edit-dialog.component'
import { CustomFieldEditDialogComponent } from '../../common/edit-dialog/custom-field-edit-dialog/custom-field-edit-dialog.component'
import { DocumentTypeEditDialogComponent } from '../../common/edit-dialog/document-type-edit-dialog/document-type-edit-dialog.component'
import { StoragePathEditDialogComponent } from '../../common/edit-dialog/storage-path-edit-dialog/storage-path-edit-dialog.component'
import { TagEditDialogComponent } from '../../common/edit-dialog/tag-edit-dialog/tag-edit-dialog.component'
import { FilterableDropdownComponent } from '../../common/filterable-dropdown/filterable-dropdown.component'
import { ShareLinkBundleDialogComponent } from '../../common/share-link-bundle-dialog/share-link-bundle-dialog.component'
import { BulkEditorComponent } from './bulk-editor.component'

const selectionData: SelectionData = {
  selected_tags: [
    { id: 12, document_count: 3 },
    { id: 22, document_count: 1 },
    { id: 19, document_count: 0 },
  ],
  selected_correspondents: [{ id: 33, document_count: 1 }],
  selected_document_types: [{ id: 44, document_count: 3 }],
  selected_storage_paths: [
    { id: 66, document_count: 3 },
    { id: 55, document_count: 0 },
  ],
  selected_custom_fields: [
    { id: 77, document_count: 3 },
    { id: 88, document_count: 0 },
  ],
}

describe('BulkEditorComponent', () => {
  let component: BulkEditorComponent
  let fixture: ComponentFixture<BulkEditorComponent>
  let permissionsService: PermissionsService
  let documentListViewService: DocumentListViewService
  let documentService: DocumentService
  let toastService: ToastService
  let trashService: TrashService
  let modalService: NgbModal
  let tagService: TagService
  let correspondentsService: CorrespondentService
  let documentTypeService: DocumentTypeService
  let storagePathService: StoragePathService
  let customFieldsService: CustomFieldsService
  let httpTestingController: HttpTestingController
  let shareLinkBundleService: ShareLinkBundleService
  let workflowService: WorkflowService
  let router: Router

  beforeEach(async () => {
    TestBed.configureTestingModule({
      imports: [BulkEditorComponent],
      providers: [
        PermissionsService,
        {
          provide: TagService,
          useValue: {
            options: () =>
              of({
                results: [
                  { id: 12, name: 'tag12' },
                  { id: 22, name: 'tag22' },
                ],
              }),
            listAll: () =>
              of({
                results: [
                  { id: 12, name: 'tag12' },
                  { id: 22, name: 'tag22' },
                ],
              }),
          },
        },
        {
          provide: CorrespondentService,
          useValue: {
            options: () =>
              of({ results: [{ id: 33, name: 'correspondent33' }] }),
            listAll: () =>
              of({
                results: [{ id: 33, name: 'correspondent33' }],
              }),
          },
        },
        {
          provide: DocumentTypeService,
          useValue: {
            options: () => of({ results: [{ id: 44, name: 'doctype44' }] }),
            listAll: () =>
              of({
                results: [{ id: 44, name: 'doctype44' }],
              }),
          },
        },
        {
          provide: StoragePathService,
          useValue: {
            options: () =>
              of({
                results: [
                  { id: 66, name: 'storagepath66' },
                  { id: 55, name: 'storagepath55' },
                ],
              }),
            listAll: () =>
              of({
                results: [
                  { id: 66, name: 'storagepath66' },
                  { id: 55, name: 'storagepath55' },
                ],
              }),
          },
        },
        {
          provide: CustomFieldsService,
          useValue: {
            listAll: () =>
              of({
                results: [
                  { id: 77, name: 'customfield1' },
                  { id: 88, name: 'customfield2' },
                ],
              }),
          },
        },
        FilterPipe,
        DatePipe,
        SettingsService,
        {
          provide: UserService,
          useValue: {
            listAll: () =>
              of({
                results: [{ id: 1, username: 'user1' }],
              }),
          },
        },
        {
          provide: GroupService,
          useValue: {
            listAll: () =>
              of({
                results: [],
              }),
          },
        },
        {
          provide: ShareLinkBundleService,
          useValue: {
            createBundle: jest.fn(),
            rebuildBundle: jest.fn(),
            delete: jest.fn(),
          },
        },
        {
          provide: WorkflowService,
          useValue: {
            list: jest.fn(() =>
              of({
                results: [
                  {
                    id: 5,
                    name: 'Manual workflow',
                    triggers: [{ type: WorkflowTriggerType.Manual }],
                  },
                ],
              })
            ),
          },
        },
        {
          provide: Router,
          useValue: { navigate: jest.fn().mockResolvedValue(true) },
        },
        provideHttpClient(withInterceptorsFromDi()),
        provideHttpClientTesting(),
      ],
    }).compileComponents()

    permissionsService = TestBed.inject(PermissionsService)
    documentListViewService = TestBed.inject(DocumentListViewService)
    documentService = TestBed.inject(DocumentService)
    toastService = TestBed.inject(ToastService)
    trashService = TestBed.inject(TrashService)
    modalService = TestBed.inject(NgbModal)
    tagService = TestBed.inject(TagService)
    correspondentsService = TestBed.inject(CorrespondentService)
    documentTypeService = TestBed.inject(DocumentTypeService)
    storagePathService = TestBed.inject(StoragePathService)
    customFieldsService = TestBed.inject(CustomFieldsService)
    httpTestingController = TestBed.inject(HttpTestingController)
    shareLinkBundleService = TestBed.inject(ShareLinkBundleService)
    workflowService = TestBed.inject(WorkflowService)
    router = TestBed.inject(Router)

    fixture = TestBed.createComponent(BulkEditorComponent)
    component = fixture.componentInstance
  })

  afterEach(async () => {
    httpTestingController.verify()
  })

  it('should apply selection data to tags menu', () => {
    jest.spyOn(permissionsService, 'currentUserCan').mockReturnValue(true)
    const loadTags = jest.spyOn(tagService, 'options')
    const loadCorrespondents = jest.spyOn(correspondentsService, 'options')
    fixture.detectChanges()
    expect(loadTags).not.toHaveBeenCalled()
    expect(component.tagSelectionModel.getSelectedItems()).toHaveLength(0)
    jest
      .spyOn(documentListViewService, 'selected', 'get')
      .mockReturnValue(new Set([3, 5, 7]))
    jest
      .spyOn(documentService, 'getSelectionData')
      .mockReturnValue(of(selectionData))
    component.openTagsDropdown()
    expect(loadTags).toHaveBeenCalledTimes(1)
    expect(loadCorrespondents).not.toHaveBeenCalled()
    expect(component.tagSelectionModel.selectionSize()).toEqual(1)
  })

  it('keeps pending tag edits across option pages and counts only new choices', () => {
    jest
      .spyOn(tagService, 'options')
      .mockReturnValueOnce(
        of({ results: [{ id: 1, name: 'one' }], next_cursor: 'more' })
      )
      .mockReturnValueOnce(of({ results: [{ id: 2, name: 'two' }] }))
    documentListViewService.selected.add(15)
    const request = jest
      .spyOn(documentService, 'getSelectionData')
      .mockReturnValueOnce(
        of({ ...selectionData, selected_tags: [{ id: 1, document_count: 0 }] })
      )
      .mockReturnValueOnce(
        of({ ...selectionData, selected_tags: [{ id: 2, document_count: 1 }] })
      )
    component.openTagsDropdown()
    const model = component.tagSelectionModel
    model.toggle(1)
    model.paged.load(true)
    expect(request).toHaveBeenLastCalledWith({ documents: [15] }, 'tags', [2])
    model.toggle(2)
    expect(model.diff()).toEqual({
      itemsToAdd: [{ id: 1, name: 'one' }],
      itemsToRemove: [{ id: 2, name: 'two' }],
    })
  })

  it('never applies earlier edits if a later count request fails', () => {
    jest.spyOn(permissionsService, 'currentUserCan').mockReturnValue(true)
    jest
      .spyOn(tagService, 'options')
      .mockReturnValueOnce(
        of({ results: [{ id: 1, name: 'one' }], next_cursor: 'more' })
      )
      .mockReturnValueOnce(of({ results: [{ id: 2, name: 'two' }] }))
    jest
      .spyOn(documentService, 'getSelectionData')
      .mockReturnValueOnce(
        of({ ...selectionData, selected_tags: [{ id: 1, document_count: 0 }] })
      )
      .mockReturnValueOnce(throwError(() => new Error('offline')))
      .mockReturnValueOnce(
        of({ ...selectionData, selected_tags: [{ id: 2, document_count: 1 }] })
      )
    documentListViewService.selected.add(15)
    component.applyOnClose = true
    fixture.detectChanges()
    const menu: FilterableDropdownComponent = fixture.debugElement.query(
      By.directive(FilterableDropdownComponent)
    ).componentInstance
    const apply = jest.spyOn(menu.apply, 'emit')
    menu.dropdown.open()
    const model = component.tagSelectionModel
    model.toggle(1)
    model.paged.load(true)
    expect(menu.dropdown.isOpen()).toBe(true)
    expect(apply).not.toHaveBeenCalled()
    expect(model.paged.countError()).toBe(true)
    model.paged.retry()
    expect(model.paged.countError()).toBe(false)
    expect(model.diff().itemsToAdd).toEqual([{ id: 1, name: 'one' }])
  })

  it('should allow sending an all-filtered selection that fits on the current page', () => {
    jest
      .spyOn(documentListViewService, 'hasSelection', 'get')
      .mockReturnValue(true)
    jest
      .spyOn(documentListViewService, 'allSelected', 'get')
      .mockReturnValue(true)
    jest
      .spyOn(documentListViewService, 'selectedCount', 'get')
      .mockReturnValue(5)
    jest
      .spyOn(documentListViewService, 'selected', 'get')
      .mockReturnValue(new Set([1, 2, 3, 4, 5]))

    fixture.detectChanges()

    expect(component.canSendSelection).toBe(true)
    expect(
      fixture.debugElement.query(By.css('#dropdownSend')).nativeElement.disabled
    ).toBe(false)
  })

  it('should prevent sending an all-filtered selection spanning multiple pages', () => {
    jest
      .spyOn(documentListViewService, 'hasSelection', 'get')
      .mockReturnValue(true)
    jest
      .spyOn(documentListViewService, 'allSelected', 'get')
      .mockReturnValue(true)
    jest
      .spyOn(documentListViewService, 'selectedCount', 'get')
      .mockReturnValue(6)
    jest
      .spyOn(documentListViewService, 'selected', 'get')
      .mockReturnValue(new Set([1, 2, 3, 4, 5]))

    fixture.detectChanges()

    expect(component.canSendSelection).toBe(false)
    expect(
      fixture.debugElement.query(By.css('#dropdownSend')).nativeElement.disabled
    ).toBe(true)
  })

  it('should only show permitted share link bundle actions', () => {
    permissionsService.initialize(
      [
        permissionsService.getPermissionCode(
          PermissionAction.Add,
          PermissionType.ShareLinkBundle
        ),
      ],
      { is_superuser: false } as any
    )
    fixture.detectChanges()

    expect(fixture.nativeElement.textContent).toContain(
      'Create a share link bundle'
    )
    expect(fixture.nativeElement.textContent).not.toContain(
      'Manage share link bundles'
    )

    permissionsService.initialize(
      [
        permissionsService.getPermissionCode(
          PermissionAction.View,
          PermissionType.ShareLinkBundle
        ),
      ],
      { is_superuser: false } as any
    )
    fixture.detectChanges()

    expect(fixture.nativeElement.textContent).not.toContain(
      'Create a share link bundle'
    )
    expect(fixture.nativeElement.textContent).toContain(
      'Manage share link bundles'
    )

    permissionsService.initialize([], { is_superuser: false } as any)
    fixture.detectChanges()

    expect(fixture.nativeElement.textContent).not.toContain(
      'Create a share link bundle'
    )
    expect(fixture.nativeElement.textContent).not.toContain(
      'Manage share link bundles'
    )
  })

  it('should apply selection data to correspondents menu', () => {
    jest.spyOn(permissionsService, 'currentUserCan').mockReturnValue(true)
    fixture.detectChanges()
    expect(
      component.correspondentSelectionModel.getSelectedItems()
    ).toHaveLength(0)
    jest
      .spyOn(documentListViewService, 'selected', 'get')
      .mockReturnValue(new Set([3, 5, 7]))
    jest
      .spyOn(documentService, 'getSelectionData')
      .mockReturnValue(of(selectionData))
    component.openCorrespondentDropdown()
    expect(component.correspondentSelectionModel.items).toHaveLength(2)
    expect(component.correspondentSelectionModel.selectionSize()).toEqual(0)
  })

  it('should apply selection data to doc types menu', () => {
    jest.spyOn(permissionsService, 'currentUserCan').mockReturnValue(true)
    fixture.detectChanges()
    expect(
      component.documentTypeSelectionModel.getSelectedItems()
    ).toHaveLength(0)
    jest
      .spyOn(documentListViewService, 'selected', 'get')
      .mockReturnValue(new Set([3, 5, 7]))
    jest
      .spyOn(documentService, 'getSelectionData')
      .mockReturnValue(of(selectionData))
    component.openDocumentTypeDropdown()
    expect(component.documentTypeSelectionModel.selectionSize()).toEqual(1)
  })

  it('should apply selection data to storage path menu', () => {
    jest.spyOn(permissionsService, 'currentUserCan').mockReturnValue(true)
    fixture.detectChanges()
    expect(
      component.storagePathsSelectionModel.getSelectedItems()
    ).toHaveLength(0)
    jest
      .spyOn(documentListViewService, 'selected', 'get')
      .mockReturnValue(new Set([3, 5, 7]))
    jest
      .spyOn(documentService, 'getSelectionData')
      .mockReturnValue(of(selectionData))
    component.openStoragePathDropdown()
    expect(component.storagePathsSelectionModel.selectionSize()).toEqual(1)
  })

  it('should apply selection data to custom fields menu', () => {
    jest.spyOn(permissionsService, 'currentUserCan').mockReturnValue(true)
    fixture.detectChanges()
    expect(
      component.customFieldsSelectionModel.getSelectedItems()
    ).toHaveLength(0)
    jest
      .spyOn(documentListViewService, 'selected', 'get')
      .mockReturnValue(new Set([3, 5, 7]))
    jest
      .spyOn(documentService, 'getSelectionData')
      .mockReturnValue(of(selectionData))
    component.openCustomFieldsDropdown()
    expect(component.customFieldsSelectionModel.selectionSize()).toEqual(1)
  })

  it('should apply list selection data to tags menu when all filtered documents are selected', () => {
    jest.spyOn(permissionsService, 'currentUserCan').mockReturnValue(true)
    fixture.detectChanges()
    jest
      .spyOn(documentListViewService, 'allSelected', 'get')
      .mockReturnValue(true)
    jest
      .spyOn(documentListViewService, 'selectedCount', 'get')
      .mockReturnValue(3)
    jest
      .spyOn(documentService, 'getFilterCounts')
      .mockReturnValue(of(selectionData.selected_tags))
    const getSelectionDataSpy = jest.spyOn(documentService, 'getSelectionData')

    component.openTagsDropdown()

    expect(getSelectionDataSpy).not.toHaveBeenCalled()
    expect(component.tagSelectionModel.selectionSize()).toEqual(1)
  })

  it.each(['refresh', 'error'])(
    'closes a pending bulk dropdown on %s and retries on reopen',
    (reason) => {
      jest.spyOn(permissionsService, 'currentUserCan').mockReturnValue(true)
      jest
        .spyOn(documentListViewService, 'allSelected', 'get')
        .mockReturnValue(true)
      const showError = jest.spyOn(toastService, 'showError')
      fixture.detectChanges()
      const menu: FilterableDropdownComponent = fixture.debugElement.query(
        By.directive(FilterableDropdownComponent)
      ).componentInstance
      const url = `${environment.apiBaseUrl}documents/filter_counts/?field=tags&option_ids=12,22`
      menu.dropdown.open()
      const pending = httpTestingController.expectOne(url)
      expect(menu.dropdown.isOpen()).toBe(true)
      if (reason === 'refresh') {
        documentListViewService.reload()
        expect(pending.cancelled).toBe(true)
        httpTestingController
          .expectOne((r) => r.url === `${environment.apiBaseUrl}documents/`)
          .flush({ count: 3, results: [] })
        expect(showError).not.toHaveBeenCalled()
      } else {
        pending.flush('failed', { status: 500, statusText: 'Error' })
        expect(showError).toHaveBeenCalled()
      }
      expect(menu.dropdown.isOpen()).toBe(false)

      menu.dropdown.open()
      httpTestingController.expectOne(url).flush(selectionData.selected_tags)
      fixture.detectChanges()
      expect(menu.dropdown.isOpen()).toBe(true)
      expect(menu.countsPending).toBe(false)
    }
  )

  it.each([false, true])(
    'rejects stale counts when IDs change without changing selection size (all: %s)',
    (all) => {
      jest.spyOn(permissionsService, 'currentUserCan').mockReturnValue(true)
      jest
        .spyOn(documentListViewService, 'allSelected', 'get')
        .mockReturnValue(all)
      jest
        .spyOn(documentListViewService, 'selectedCount', 'get')
        .mockReturnValue(3)
      const ids = all
        ? documentListViewService.excluded
        : documentListViewService.selected
      ids.add(1).add(2).add(3)
      fixture.detectChanges()
      const menu: FilterableDropdownComponent = fixture.debugElement.query(
        By.directive(FilterableDropdownComponent)
      ).componentInstance
      menu.dropdown.open()
      const pending = httpTestingController.expectOne(
        `${environment.apiBaseUrl}documents/selection_data/?field=tags&option_ids=12,22`
      )
      ids.delete(1)
      ids.add(4)
      pending.flush(selectionData)
      expect(menu.dropdown.isOpen()).toBe(false)
      expect(component.tagDocumentCounts()).toBeUndefined()
      expect(component.tagSelectionModel.selectionSize()).toBe(0)
    }
  )

  it('discards full-query counts if a document was excluded while loading', () => {
    jest
      .spyOn(documentListViewService, 'allSelected', 'get')
      .mockReturnValue(true)
    component.openTagsDropdown()
    const pending = httpTestingController.expectOne(
      `${environment.apiBaseUrl}documents/filter_counts/?field=tags&option_ids=12,22`
    )
    documentListViewService.excluded.add(4)
    pending.flush(selectionData.selected_tags)
    expect(component.tagDocumentCounts()).toBeUndefined()
  })

  it('discards pending counts when reopening with exclusions', () => {
    jest
      .spyOn(documentListViewService, 'allSelected', 'get')
      .mockReturnValue(true)
    component.openTagsDropdown()
    const pending = httpTestingController.expectOne(
      `${environment.apiBaseUrl}documents/filter_counts/?field=tags&option_ids=12,22`
    )
    documentListViewService.excluded.add(4)
    jest
      .spyOn(documentService, 'getSelectionData')
      .mockReturnValue(of(selectionData))
    component.openTagsDropdown()
    expect(pending.cancelled).toBe(true)
    expect(component.tagDocumentCounts()).toEqual(selectionData.selected_tags)
  })

  it('should request selection data for tags when documents are excluded from an all-filtered selection', () => {
    jest.spyOn(permissionsService, 'currentUserCan').mockReturnValue(true)
    fixture.detectChanges()
    jest
      .spyOn(documentListViewService, 'allSelected', 'get')
      .mockReturnValue(true)
    jest
      .spyOn(documentListViewService, 'excluded', 'get')
      .mockReturnValue(new Set([4]))
    jest
      .spyOn(documentListViewService, 'filterRules', 'get')
      .mockReturnValue([{ rule_type: FILTER_TITLE, value: 'apple' }])
    jest
      .spyOn(documentListViewService, 'selectedCount', 'get')
      .mockReturnValue(2)
    const adjustedSelectionData: SelectionData = {
      ...selectionData,
      selected_tags: [{ id: 12, document_count: 2 }],
    }
    const getSelectionDataSpy = jest
      .spyOn(documentService, 'getSelectionData')
      .mockReturnValue(of(adjustedSelectionData))

    component.openTagsDropdown()

    expect(getSelectionDataSpy).toHaveBeenCalledWith(
      {
        all: true,
        filters: { title_search: 'apple' },
        excluded_documents: [4],
      },
      'tags',
      [12, 22]
    )
    expect(component.tagDocumentCounts()).toEqual(
      adjustedSelectionData.selected_tags
    )
    expect(component.tagSelectionModel.selectionSize()).toEqual(1)
  })

  it('should apply list selection data to document types menu when all filtered documents are selected', () => {
    jest.spyOn(permissionsService, 'currentUserCan').mockReturnValue(true)
    fixture.detectChanges()
    jest
      .spyOn(documentListViewService, 'allSelected', 'get')
      .mockReturnValue(true)
    jest
      .spyOn(documentService, 'getFilterCounts')
      .mockReturnValue(of(selectionData.selected_document_types))
    const getSelectionDataSpy = jest.spyOn(documentService, 'getSelectionData')

    component.openDocumentTypeDropdown()

    expect(getSelectionDataSpy).not.toHaveBeenCalled()
    expect(component.documentTypeDocumentCounts()).toEqual(
      selectionData.selected_document_types
    )
  })

  it('should apply list selection data to correspondents menu when all filtered documents are selected', () => {
    jest.spyOn(permissionsService, 'currentUserCan').mockReturnValue(true)
    fixture.detectChanges()
    jest
      .spyOn(documentListViewService, 'allSelected', 'get')
      .mockReturnValue(true)
    jest
      .spyOn(documentService, 'getFilterCounts')
      .mockReturnValue(of(selectionData.selected_correspondents))
    const getSelectionDataSpy = jest.spyOn(documentService, 'getSelectionData')

    component.openCorrespondentDropdown()

    expect(getSelectionDataSpy).not.toHaveBeenCalled()
    expect(component.correspondentDocumentCounts()).toEqual(
      selectionData.selected_correspondents
    )
  })

  it('should apply list selection data to storage paths menu when all filtered documents are selected', () => {
    jest.spyOn(permissionsService, 'currentUserCan').mockReturnValue(true)
    fixture.detectChanges()
    jest
      .spyOn(documentListViewService, 'allSelected', 'get')
      .mockReturnValue(true)
    jest
      .spyOn(documentService, 'getFilterCounts')
      .mockReturnValue(of(selectionData.selected_storage_paths))
    const getSelectionDataSpy = jest.spyOn(documentService, 'getSelectionData')

    component.openStoragePathDropdown()

    expect(getSelectionDataSpy).not.toHaveBeenCalled()
    expect(component.storagePathDocumentCounts()).toEqual(
      selectionData.selected_storage_paths
    )
  })

  it('should apply list selection data to custom fields menu when all filtered documents are selected', () => {
    jest.spyOn(permissionsService, 'currentUserCan').mockReturnValue(true)
    fixture.detectChanges()
    jest
      .spyOn(documentListViewService, 'allSelected', 'get')
      .mockReturnValue(true)
    jest
      .spyOn(documentService, 'getFilterCounts')
      .mockReturnValue(of(selectionData.selected_custom_fields))
    const getSelectionDataSpy = jest.spyOn(documentService, 'getSelectionData')

    component.openCustomFieldsDropdown()

    expect(getSelectionDataSpy).not.toHaveBeenCalled()
    expect(component.customFieldDocumentCounts()).toEqual(
      selectionData.selected_custom_fields
    )
  })

  it('should request selection data for the other metadata menus when documents are excluded', () => {
    jest.spyOn(permissionsService, 'currentUserCan').mockReturnValue(true)
    fixture.detectChanges()
    jest
      .spyOn(documentListViewService, 'allSelected', 'get')
      .mockReturnValue(true)
    jest
      .spyOn(documentListViewService, 'excluded', 'get')
      .mockReturnValue(new Set([4]))
    jest
      .spyOn(documentListViewService, 'filterRules', 'get')
      .mockReturnValue([{ rule_type: FILTER_TITLE, value: 'apple' }])
    const getSelectionDataSpy = jest
      .spyOn(documentService, 'getSelectionData')
      .mockReturnValue(of(selectionData))

    component.openDocumentTypeDropdown()
    component.openCorrespondentDropdown()
    component.openStoragePathDropdown()
    component.openCustomFieldsDropdown()

    expect(getSelectionDataSpy).toHaveBeenCalledTimes(4)
    expect(getSelectionDataSpy).toHaveBeenCalledWith({
      all: true,
      filters: { title_search: 'apple' },
      excluded_documents: [4],
    })
    expect(component.documentTypeDocumentCounts()).toEqual(
      selectionData.selected_document_types
    )
    expect(component.correspondentDocumentCounts()).toEqual(
      selectionData.selected_correspondents
    )
    expect(component.storagePathDocumentCounts()).toEqual(
      selectionData.selected_storage_paths
    )
    expect(component.customFieldDocumentCounts()).toEqual(
      selectionData.selected_custom_fields
    )
  })

  it('should execute modify tags bulk operation', () => {
    jest.spyOn(permissionsService, 'currentUserCan').mockReturnValue(true)
    jest
      .spyOn(documentListViewService, 'documents', 'get')
      .mockReturnValue([{ id: 3 }, { id: 4 }])
    jest
      .spyOn(documentListViewService, 'selected', 'get')
      .mockReturnValue(new Set([3, 4]))
    jest
      .spyOn(permissionsService, 'currentUserHasObjectPermissions')
      .mockReturnValue(true)
    component.showConfirmationDialogs = false
    fixture.detectChanges()
    component.setTags({
      itemsToAdd: [{ id: 101 }],
      itemsToRemove: [],
    })
    let req = httpTestingController.expectOne(
      `${environment.apiBaseUrl}documents/bulk_edit/`
    )
    req.flush({ result: 'OK', task_id: 'queued-task' })
    expect(req.request.body).toEqual({
      from_webui: true,
      documents: [3, 4],
      method: 'modify_tags',
      parameters: { add_tags: [101], remove_tags: [] },
    })
    httpTestingController.expectNone(
      `${environment.apiBaseUrl}documents/?page=1&page_size=50&ordering=-created&truncate_content=true`
    )
    httpTestingController.expectNone(
      `${environment.apiBaseUrl}documents/?page=1&page_size=100000&fields=id`
    )
  })

  it('should execute modify tags bulk operation for all filtered documents', () => {
    jest.spyOn(permissionsService, 'currentUserCan').mockReturnValue(true)
    jest
      .spyOn(documentListViewService, 'documents', 'get')
      .mockReturnValue([{ id: 3 }, { id: 4 }])
    jest
      .spyOn(documentListViewService, 'selected', 'get')
      .mockReturnValue(new Set([3]))
    jest
      .spyOn(documentListViewService, 'allSelected', 'get')
      .mockReturnValue(true)
    jest
      .spyOn(documentListViewService, 'excluded', 'get')
      .mockReturnValue(new Set([4]))
    jest
      .spyOn(documentListViewService, 'filterRules', 'get')
      .mockReturnValue([{ rule_type: FILTER_TITLE, value: 'apple' }])
    jest
      .spyOn(documentListViewService, 'selectedCount', 'get')
      .mockReturnValue(24)
    jest
      .spyOn(permissionsService, 'currentUserHasObjectPermissions')
      .mockReturnValue(true)
    component.showConfirmationDialogs = false
    fixture.detectChanges()

    component.setTags({
      itemsToAdd: [{ id: 101 }],
      itemsToRemove: [],
    })

    const req = httpTestingController.expectOne(
      `${environment.apiBaseUrl}documents/bulk_edit/`
    )
    req.flush({ result: 'OK', task_id: 'queued-task' })
    expect(req.request.body).toEqual({
      from_webui: true,
      all: true,
      filters: { title_search: 'apple' },
      excluded_documents: [4],
      method: 'modify_tags',
      parameters: { add_tags: [101], remove_tags: [] },
    })
    httpTestingController.expectNone(
      `${environment.apiBaseUrl}documents/?page=1&page_size=50&ordering=-created&truncate_content=true`
    )
  })

  it('should execute modify tags bulk operation with confirmation dialog if enabled', () => {
    let modal: NgbModalRef
    modalService.activeInstances.subscribe((m) => (modal = m[0]))
    jest.spyOn(permissionsService, 'currentUserCan').mockReturnValue(true)
    jest
      .spyOn(documentListViewService, 'documents', 'get')
      .mockReturnValue([{ id: 3 }, { id: 4 }])
    jest
      .spyOn(documentListViewService, 'selected', 'get')
      .mockReturnValue(new Set([3, 4]))
    jest
      .spyOn(permissionsService, 'currentUserHasObjectPermissions')
      .mockReturnValue(true)
    component.showConfirmationDialogs = true
    fixture.detectChanges()
    component.setTags({
      itemsToAdd: [{ id: 101 }],
      itemsToRemove: [],
    })
    expect(modal).not.toBeUndefined()
    modal.componentInstance.confirm()
    httpTestingController
      .expectOne(`${environment.apiBaseUrl}documents/bulk_edit/`)
      .flush(true)
    httpTestingController.expectNone(
      `${environment.apiBaseUrl}documents/?page=1&page_size=50&ordering=-created&truncate_content=true`
    )
    httpTestingController.expectNone(
      `${environment.apiBaseUrl}documents/?page=1&page_size=100000&fields=id`
    )
  })

  it('should load manual workflows on init', () => {
    jest.spyOn(permissionsService, 'currentUserCan').mockReturnValue(true)
    fixture.detectChanges()
    expect(workflowService.list).toHaveBeenCalledWith(1, 100000, null, null, {
      trigger_type: WorkflowTriggerType.Manual,
      enabled: true,
    })
    expect(component.manualWorkflows).toHaveLength(1)
    expect(component.manualWorkflows[0].id).toEqual(5)
  })

  it('should run a workflow on the selection via the run workflow dialog', () => {
    const toast = jest.spyOn(toastService, 'show')
    const infoToast = jest.spyOn(toastService, 'showInfo')
    let modal: NgbModalRef
    modalService.activeInstances.subscribe((m) => (modal = m[0]))
    jest.spyOn(permissionsService, 'currentUserCan').mockReturnValue(true)
    jest
      .spyOn(documentListViewService, 'documents', 'get')
      .mockReturnValue([{ id: 3 }, { id: 4 }])
    jest
      .spyOn(documentListViewService, 'selected', 'get')
      .mockReturnValue(new Set([3, 4]))
    fixture.detectChanges()
    component.runWorkflowSelected()
    expect(modal).not.toBeUndefined()
    expect(modal.componentInstance.workflows).toEqual(component.manualWorkflows)
    expect(modal.componentInstance.singleDocument).toBe(false)
    expect(modal.componentInstance.force).toBe(false)
    modal.componentInstance.workflowId = 5
    modal.componentInstance.force = true
    modal.componentInstance.confirm()
    const req = httpTestingController.expectOne(
      `${environment.apiBaseUrl}documents/bulk_edit/`
    )
    expect(req.request.body.method).toEqual('run_workflow')
    expect(req.request.body.parameters).toEqual({
      workflow: 5,
      filter_documents: false,
    })
    req.flush({ result: 'OK' })
    expect(infoToast).toHaveBeenCalledWith(
      'Workflow will run on the selected documents in the background.'
    )
    expect(toast.mock.calls.at(-1)[0].actionName).toBeUndefined()
    httpTestingController.match(
      `${environment.apiBaseUrl}documents/?page=1&page_size=50&ordering=-created&truncate_content=true`
    ) // list reload
    httpTestingController.match(
      `${environment.apiBaseUrl}documents/?page=1&page_size=100000&fields=id`
    ) // listAllFilteredIds
  })

  it('should require ownership of selected documents to run a workflow', () => {
    component.manualWorkflows = [{ id: 5 }] as any
    jest.spyOn(permissionsService, 'currentUserCan').mockReturnValue(true)
    jest
      .spyOn(permissionsService, 'currentUserHasObjectPermissions')
      .mockReturnValue(true)
    const ownsDocument = jest
      .spyOn(permissionsService, 'currentUserOwnsObject')
      .mockReturnValue(false)
    jest
      .spyOn(documentListViewService, 'documents', 'get')
      .mockReturnValue([{ id: 3 }])
    jest
      .spyOn(documentListViewService, 'selected', 'get')
      .mockReturnValue(new Set([3]))

    expect(component.canRunWorkflow).toBe(false)
    ownsDocument.mockReturnValue(true)
    expect(component.canRunWorkflow).toBe(true)
  })

  it('should set modal dialog text accordingly for tag edit confirmation', () => {
    let modal: NgbModalRef
    modalService.activeInstances.subscribe((m) => (modal = m[m.length - 1]))
    jest.spyOn(permissionsService, 'currentUserCan').mockReturnValue(true)
    jest
      .spyOn(documentListViewService, 'documents', 'get')
      .mockReturnValue([{ id: 3 }, { id: 4 }])
    jest
      .spyOn(documentListViewService, 'selected', 'get')
      .mockReturnValue(new Set([3, 4]))
    jest
      .spyOn(permissionsService, 'currentUserHasObjectPermissions')
      .mockReturnValue(true)
    component.showConfirmationDialogs = true
    fixture.detectChanges()
    component.setTags({
      itemsToAdd: [],
      itemsToRemove: [{ id: 101, name: 'Tag 101' }],
    })
    expect(modal.componentInstance.message).toEqual(
      'This operation will remove the tag "Tag 101" from 2 selected document(s).'
    )
    modal.close()
    component.setTags({
      itemsToAdd: [],
      itemsToRemove: [
        { id: 101, name: 'Tag 101' },
        { id: 102, name: 'Tag 102' },
      ],
    })
    expect(modal.componentInstance.message).toEqual(
      'This operation will remove the tags "Tag 101" and "Tag 102" from 2 selected document(s).'
    )
    modal.close()
    component.setTags({
      itemsToAdd: [
        { id: 101, name: 'Tag 101' },
        { id: 102, name: 'Tag 102' },
      ],
      itemsToRemove: [],
    })
    expect(modal.componentInstance.message).toEqual(
      'This operation will add the tags "Tag 101" and "Tag 102" to 2 selected document(s).'
    )
    modal.close()
    component.setTags({
      itemsToAdd: [
        { id: 101, name: 'Tag 101' },
        { id: 102, name: 'Tag 102' },
      ],
      itemsToRemove: [{ id: 103, name: 'Tag 103' }],
    })
    expect(modal.componentInstance.message).toEqual(
      'This operation will add the tags "Tag 101" and "Tag 102" and remove the tags "Tag 103" on 2 selected document(s).'
    )
  })

  it('should execute modify correspondent bulk operation', () => {
    jest.spyOn(permissionsService, 'currentUserCan').mockReturnValue(true)
    jest
      .spyOn(documentListViewService, 'documents', 'get')
      .mockReturnValue([{ id: 3 }, { id: 4 }])
    jest
      .spyOn(documentListViewService, 'selected', 'get')
      .mockReturnValue(new Set([3, 4]))
    jest
      .spyOn(permissionsService, 'currentUserHasObjectPermissions')
      .mockReturnValue(true)
    component.showConfirmationDialogs = false
    fixture.detectChanges()
    component.setCorrespondents({
      itemsToAdd: [{ id: 101 }],
      itemsToRemove: [],
    })
    let req = httpTestingController.expectOne(
      `${environment.apiBaseUrl}documents/bulk_edit/`
    )
    req.flush({ result: 'OK', task_id: 'queued-task' })
    expect(req.request.body).toEqual({
      from_webui: true,
      documents: [3, 4],
      method: 'set_correspondent',
      parameters: { correspondent: 101 },
    })
    httpTestingController.expectNone(
      `${environment.apiBaseUrl}documents/?page=1&page_size=50&ordering=-created&truncate_content=true`
    )
    httpTestingController.expectNone(
      `${environment.apiBaseUrl}documents/?page=1&page_size=100000&fields=id`
    )
  })

  it('should execute modify correspondent bulk operation with confirmation dialog if enabled', () => {
    let modal: NgbModalRef
    modalService.activeInstances.subscribe((m) => (modal = m[0]))
    jest.spyOn(permissionsService, 'currentUserCan').mockReturnValue(true)
    jest
      .spyOn(documentListViewService, 'documents', 'get')
      .mockReturnValue([{ id: 3 }, { id: 4 }])
    jest
      .spyOn(documentListViewService, 'selected', 'get')
      .mockReturnValue(new Set([3, 4]))
    jest
      .spyOn(permissionsService, 'currentUserHasObjectPermissions')
      .mockReturnValue(true)
    component.showConfirmationDialogs = true
    fixture.detectChanges()
    component.setCorrespondents({
      itemsToAdd: [{ id: 101 }],
      itemsToRemove: [],
    })
    expect(modal).not.toBeUndefined()
    modal.componentInstance.confirm()
    httpTestingController
      .expectOne(`${environment.apiBaseUrl}documents/bulk_edit/`)
      .flush(true)
    httpTestingController.expectNone(
      `${environment.apiBaseUrl}documents/?page=1&page_size=50&ordering=-created&truncate_content=true`
    )
    httpTestingController.expectNone(
      `${environment.apiBaseUrl}documents/?page=1&page_size=100000&fields=id`
    )
  })

  it('should set modal dialog text accordingly for correspondent edit confirmation', () => {
    let modal: NgbModalRef
    modalService.activeInstances.subscribe((m) => (modal = m[m.length - 1]))
    jest.spyOn(permissionsService, 'currentUserCan').mockReturnValue(true)
    jest
      .spyOn(documentListViewService, 'documents', 'get')
      .mockReturnValue([{ id: 3 }, { id: 4 }])
    jest
      .spyOn(documentListViewService, 'selected', 'get')
      .mockReturnValue(new Set([3, 4]))
    jest
      .spyOn(permissionsService, 'currentUserHasObjectPermissions')
      .mockReturnValue(true)
    component.showConfirmationDialogs = true
    fixture.detectChanges()
    component.setCorrespondents({
      itemsToAdd: [],
      itemsToRemove: [{ id: 101, name: 'Correspondent 101' }],
    })
    expect(modal.componentInstance.message).toEqual(
      'This operation will remove the correspondent from 2 selected document(s).'
    )
    modal.close()
    component.setCorrespondents({
      itemsToAdd: [{ id: 101, name: 'Correspondent 101' }],
      itemsToRemove: [],
    })
    expect(modal.componentInstance.message).toEqual(
      'This operation will assign the correspondent "Correspondent 101" to 2 selected document(s).'
    )
  })

  it('should execute modify document type bulk operation', () => {
    jest.spyOn(permissionsService, 'currentUserCan').mockReturnValue(true)
    jest
      .spyOn(documentListViewService, 'documents', 'get')
      .mockReturnValue([{ id: 3 }, { id: 4 }])
    jest
      .spyOn(documentListViewService, 'selected', 'get')
      .mockReturnValue(new Set([3, 4]))
    jest
      .spyOn(permissionsService, 'currentUserHasObjectPermissions')
      .mockReturnValue(true)
    component.showConfirmationDialogs = false
    fixture.detectChanges()
    component.setDocumentTypes({
      itemsToAdd: [{ id: 101 }],
      itemsToRemove: [],
    })
    let req = httpTestingController.expectOne(
      `${environment.apiBaseUrl}documents/bulk_edit/`
    )
    req.flush({ result: 'OK', task_id: 'queued-task' })
    expect(req.request.body).toEqual({
      from_webui: true,
      documents: [3, 4],
      method: 'set_document_type',
      parameters: { document_type: 101 },
    })
    httpTestingController.expectNone(
      `${environment.apiBaseUrl}documents/?page=1&page_size=50&ordering=-created&truncate_content=true`
    )
    httpTestingController.expectNone(
      `${environment.apiBaseUrl}documents/?page=1&page_size=100000&fields=id`
    )
  })

  it('should execute modify document type bulk operation with confirmation dialog if enabled', () => {
    let modal: NgbModalRef
    modalService.activeInstances.subscribe((m) => (modal = m[0]))
    jest.spyOn(permissionsService, 'currentUserCan').mockReturnValue(true)
    jest
      .spyOn(documentListViewService, 'documents', 'get')
      .mockReturnValue([{ id: 3 }, { id: 4 }])
    jest
      .spyOn(documentListViewService, 'selected', 'get')
      .mockReturnValue(new Set([3, 4]))
    jest
      .spyOn(permissionsService, 'currentUserHasObjectPermissions')
      .mockReturnValue(true)
    component.showConfirmationDialogs = true
    fixture.detectChanges()
    component.setDocumentTypes({
      itemsToAdd: [{ id: 101 }],
      itemsToRemove: [],
    })
    expect(modal).not.toBeUndefined()
    modal.componentInstance.confirm()
    httpTestingController
      .expectOne(`${environment.apiBaseUrl}documents/bulk_edit/`)
      .flush(true)
    httpTestingController.expectNone(
      `${environment.apiBaseUrl}documents/?page=1&page_size=50&ordering=-created&truncate_content=true`
    )
    httpTestingController.expectNone(
      `${environment.apiBaseUrl}documents/?page=1&page_size=100000&fields=id`
    )
  })

  it('should set modal dialog text accordingly for document type edit confirmation', () => {
    let modal: NgbModalRef
    modalService.activeInstances.subscribe((m) => (modal = m[m.length - 1]))
    jest.spyOn(permissionsService, 'currentUserCan').mockReturnValue(true)
    jest
      .spyOn(documentListViewService, 'documents', 'get')
      .mockReturnValue([{ id: 3 }, { id: 4 }])
    jest
      .spyOn(documentListViewService, 'selected', 'get')
      .mockReturnValue(new Set([3, 4]))
    jest
      .spyOn(permissionsService, 'currentUserHasObjectPermissions')
      .mockReturnValue(true)
    component.showConfirmationDialogs = true
    fixture.detectChanges()
    component.setDocumentTypes({
      itemsToAdd: [],
      itemsToRemove: [{ id: 101, name: 'DocType 101' }],
    })
    expect(modal.componentInstance.message).toEqual(
      'This operation will remove the document type from 2 selected document(s).'
    )
    modal.close()
    component.setDocumentTypes({
      itemsToAdd: [{ id: 101, name: 'DocType 101' }],
      itemsToRemove: [],
    })
    expect(modal.componentInstance.message).toEqual(
      'This operation will assign the document type "DocType 101" to 2 selected document(s).'
    )
  })

  it('should execute modify storage path bulk operation', () => {
    jest.spyOn(permissionsService, 'currentUserCan').mockReturnValue(true)
    jest
      .spyOn(documentListViewService, 'documents', 'get')
      .mockReturnValue([{ id: 3 }, { id: 4 }])
    jest
      .spyOn(documentListViewService, 'selected', 'get')
      .mockReturnValue(new Set([3, 4]))
    jest
      .spyOn(permissionsService, 'currentUserHasObjectPermissions')
      .mockReturnValue(true)
    component.showConfirmationDialogs = false
    fixture.detectChanges()
    component.setStoragePaths({
      itemsToAdd: [{ id: 101 }],
      itemsToRemove: [],
    })
    let req = httpTestingController.expectOne(
      `${environment.apiBaseUrl}documents/bulk_edit/`
    )
    req.flush({ result: 'OK', task_id: 'queued-task' })
    expect(req.request.body).toEqual({
      from_webui: true,
      documents: [3, 4],
      method: 'set_storage_path',
      parameters: { storage_path: 101 },
    })
    httpTestingController.expectNone(
      `${environment.apiBaseUrl}documents/?page=1&page_size=50&ordering=-created&truncate_content=true`
    )
    httpTestingController.expectNone(
      `${environment.apiBaseUrl}documents/?page=1&page_size=100000&fields=id`
    )
  })

  it('should execute modify storage path bulk operation with confirmation dialog if enabled', () => {
    let modal: NgbModalRef
    modalService.activeInstances.subscribe((m) => (modal = m[0]))
    jest.spyOn(permissionsService, 'currentUserCan').mockReturnValue(true)
    jest
      .spyOn(documentListViewService, 'documents', 'get')
      .mockReturnValue([{ id: 3 }, { id: 4 }])
    jest
      .spyOn(documentListViewService, 'selected', 'get')
      .mockReturnValue(new Set([3, 4]))
    jest
      .spyOn(permissionsService, 'currentUserHasObjectPermissions')
      .mockReturnValue(true)
    component.showConfirmationDialogs = true
    fixture.detectChanges()
    component.setStoragePaths({
      itemsToAdd: [{ id: 101 }],
      itemsToRemove: [],
    })
    expect(modal).not.toBeUndefined()
    modal.componentInstance.confirm()
    httpTestingController
      .expectOne(`${environment.apiBaseUrl}documents/bulk_edit/`)
      .flush(true)
    httpTestingController.expectNone(
      `${environment.apiBaseUrl}documents/?page=1&page_size=50&ordering=-created&truncate_content=true`
    )
    httpTestingController.expectNone(
      `${environment.apiBaseUrl}documents/?page=1&page_size=100000&fields=id`
    )
  })

  it('should set modal dialog text accordingly for storage path edit confirmation', () => {
    let modal: NgbModalRef
    modalService.activeInstances.subscribe((m) => (modal = m[m.length - 1]))
    jest.spyOn(permissionsService, 'currentUserCan').mockReturnValue(true)
    jest
      .spyOn(documentListViewService, 'documents', 'get')
      .mockReturnValue([{ id: 3 }, { id: 4 }])
    jest
      .spyOn(documentListViewService, 'selected', 'get')
      .mockReturnValue(new Set([3, 4]))
    jest
      .spyOn(permissionsService, 'currentUserHasObjectPermissions')
      .mockReturnValue(true)
    component.showConfirmationDialogs = true
    fixture.detectChanges()
    component.setStoragePaths({
      itemsToAdd: [],
      itemsToRemove: [{ id: 101, name: 'StoragePath 101' }],
    })
    expect(modal.componentInstance.message).toEqual(
      'This operation will remove the storage path from 2 selected document(s).'
    )
    modal.close()
    component.setStoragePaths({
      itemsToAdd: [{ id: 101, name: 'StoragePath 101' }],
      itemsToRemove: [],
    })
    expect(modal.componentInstance.message).toEqual(
      'This operation will assign the storage path "StoragePath 101" to 2 selected document(s).'
    )
  })

  it('should execute modify custom fields bulk operation', () => {
    jest.spyOn(permissionsService, 'currentUserCan').mockReturnValue(true)
    jest
      .spyOn(documentListViewService, 'documents', 'get')
      .mockReturnValue([{ id: 3 }, { id: 4 }])
    jest
      .spyOn(documentListViewService, 'selected', 'get')
      .mockReturnValue(new Set([3, 4]))
    jest
      .spyOn(permissionsService, 'currentUserHasObjectPermissions')
      .mockReturnValue(true)
    component.showConfirmationDialogs = false
    fixture.detectChanges()
    component.setCustomFields({
      itemsToAdd: [{ id: 101 }],
      itemsToRemove: [{ id: 102 }],
    })
    let req = httpTestingController.expectOne(
      `${environment.apiBaseUrl}documents/bulk_edit/`
    )
    req.flush({ result: 'OK', task_id: 'queued-task' })
    expect(req.request.body).toEqual({
      from_webui: true,
      documents: [3, 4],
      method: 'modify_custom_fields',
      parameters: { add_custom_fields: [101], remove_custom_fields: [102] },
    })
    httpTestingController.expectNone(
      `${environment.apiBaseUrl}documents/?page=1&page_size=50&ordering=-created&truncate_content=true`
    )
    httpTestingController.expectNone(
      `${environment.apiBaseUrl}documents/?page=1&page_size=100000&fields=id`
    )
  })

  it('should execute modify custom fields bulk operation with confirmation dialog if enabled', () => {
    let modal: NgbModalRef
    modalService.activeInstances.subscribe((m) => (modal = m[0]))
    jest.spyOn(permissionsService, 'currentUserCan').mockReturnValue(true)
    jest
      .spyOn(documentListViewService, 'documents', 'get')
      .mockReturnValue([{ id: 3 }, { id: 4 }])
    jest
      .spyOn(documentListViewService, 'selected', 'get')
      .mockReturnValue(new Set([3, 4]))
    jest
      .spyOn(permissionsService, 'currentUserHasObjectPermissions')
      .mockReturnValue(true)
    component.showConfirmationDialogs = true
    fixture.detectChanges()
    component.setCustomFields({
      itemsToAdd: [{ id: 101 }],
      itemsToRemove: [{ id: 102 }],
    })
    expect(modal).not.toBeUndefined()
    modal.componentInstance.confirm()
    httpTestingController
      .expectOne(`${environment.apiBaseUrl}documents/bulk_edit/`)
      .flush(true)
    httpTestingController.expectNone(
      `${environment.apiBaseUrl}documents/?page=1&page_size=50&ordering=-created&truncate_content=true`
    )
    httpTestingController.expectNone(
      `${environment.apiBaseUrl}documents/?page=1&page_size=100000&fields=id`
    )

    // coverage for modal messages
    component.setCustomFields({
      itemsToAdd: [{ id: 101 }],
      itemsToRemove: [],
    })
    component.setCustomFields({
      itemsToAdd: [{ id: 101 }, { id: 102 }],
      itemsToRemove: [],
    })
    component.setCustomFields({
      itemsToAdd: [],
      itemsToRemove: [{ id: 101 }, { id: 102 }],
    })
    component.setCustomFields({
      itemsToAdd: [{ id: 100 }],
      itemsToRemove: [{ id: 101 }, { id: 102 }],
    })
  })

  it('should set modal dialog text accordingly for custom fields edit confirmation', () => {
    let modal: NgbModalRef
    modalService.activeInstances.subscribe((m) => (modal = m[m.length - 1]))
    jest.spyOn(permissionsService, 'currentUserCan').mockReturnValue(true)
    jest
      .spyOn(documentListViewService, 'documents', 'get')
      .mockReturnValue([{ id: 3 }, { id: 4 }])
    jest
      .spyOn(documentListViewService, 'selected', 'get')
      .mockReturnValue(new Set([3, 4]))
    jest
      .spyOn(permissionsService, 'currentUserHasObjectPermissions')
      .mockReturnValue(true)
    component.showConfirmationDialogs = true
    fixture.detectChanges()
    component.setCustomFields({
      itemsToAdd: [],
      itemsToRemove: [{ id: 101, name: 'CustomField 101' }],
    })
    expect(modal.componentInstance.message).toEqual(
      'This operation will remove the custom field "CustomField 101" from 2 selected document(s).'
    )
    modal.close()
    component.setCustomFields({
      itemsToAdd: [{ id: 101, name: 'CustomField 101' }],
      itemsToRemove: [],
    })
    expect(modal.componentInstance.message).toEqual(
      'This operation will assign the custom field "CustomField 101" to 2 selected document(s).'
    )
  })

  it('should only execute bulk operations when changes are detected', () => {
    component.setTags({
      itemsToAdd: [],
      itemsToRemove: [],
    })
    component.setCorrespondents({
      itemsToAdd: [],
      itemsToRemove: [],
    })
    component.setDocumentTypes({
      itemsToAdd: [],
      itemsToRemove: [],
    })
    component.setStoragePaths({
      itemsToAdd: [],
      itemsToRemove: [],
    })
    component.setCustomFields({
      itemsToAdd: [],
      itemsToRemove: [],
    })
    httpTestingController.expectNone(
      `${environment.apiBaseUrl}documents/bulk_edit/`
    )
  })

  it('should support bulk delete with confirmation or without', () => {
    let modal: NgbModalRef
    modalService.activeInstances.subscribe((m) => (modal = m[0]))
    jest.spyOn(permissionsService, 'currentUserCan').mockReturnValue(true)
    jest
      .spyOn(documentListViewService, 'documents', 'get')
      .mockReturnValue([{ id: 3 }, { id: 4 }])
    jest
      .spyOn(documentListViewService, 'selected', 'get')
      .mockReturnValue(new Set([3, 4]))
    jest
      .spyOn(permissionsService, 'currentUserHasObjectPermissions')
      .mockReturnValue(true)
    component.showConfirmationDialogs = true
    fixture.detectChanges()
    component.applyDelete()
    expect(modal).not.toBeUndefined()
    modal.componentInstance.confirm()
    let req = httpTestingController.expectOne(
      `${environment.apiBaseUrl}documents/delete/`
    )
    const trackSpy = jest
      .spyOn(trashService, 'trackMovedToTrash')
      .mockImplementation(() => {})
    req.flush({ result: 'OK', task_id: 'delete-1' })
    expect(req.request.body).toEqual({
      documents: [3, 4],
      from_webui: true,
    })
    expect(trackSpy).toHaveBeenCalledWith('delete-1', 2, [3, 4])
    httpTestingController.match(
      `${environment.apiBaseUrl}documents/?page=1&page_size=50&ordering=-created&truncate_content=true`
    ) // list reload
    httpTestingController.match(
      `${environment.apiBaseUrl}documents/?page=1&page_size=100000&fields=id`
    ) // listAllFilteredIds

    component.showConfirmationDialogs = false
    fixture.detectChanges()
    jest
      .spyOn(documentListViewService, 'allSelected', 'get')
      .mockReturnValue(true)
    component.applyDelete()
    req = httpTestingController.expectOne(
      `${environment.apiBaseUrl}documents/delete/`
    )
    req.flush({ result: 'OK', task_id: 'delete-2' })
    // ids aren't known when all matching documents are selected, so no undo
    expect(trackSpy).toHaveBeenLastCalledWith('delete-2', 2, null)
    httpTestingController.match(
      `${environment.apiBaseUrl}documents/?page=1&page_size=50&ordering=-created&truncate_content=true`
    ) // list reload
  })

  it('should not be accessible with insufficient global permissions', () => {
    jest.spyOn(permissionsService, 'currentUserCan').mockReturnValue(false)
    fixture.detectChanges()
    const dropdown = fixture.debugElement.query(
      By.directive(FilterableDropdownComponent)
    )
    expect(dropdown).toBeNull()
  })

  it('should disable with insufficient object permissions', () => {
    jest.spyOn(permissionsService, 'currentUserCan').mockReturnValue(true)
    jest
      .spyOn(documentListViewService, 'documents', 'get')
      .mockReturnValue([{ id: 3 }, { id: 4 }])
    jest
      .spyOn(documentListViewService, 'selected', 'get')
      .mockReturnValue(new Set([3, 4]))
    jest
      .spyOn(permissionsService, 'currentUserHasObjectPermissions')
      .mockReturnValue(false)
    fixture.detectChanges()
    const button = fixture.debugElement
      .query(By.directive(FilterableDropdownComponent))
      .query(By.css('button'))
    expect(button.nativeElement.disabled).toBeTruthy()
  })

  it('should show a warning toast on bulk edit error', () => {
    jest
      .spyOn(documentService, 'bulkEdit')
      .mockReturnValue(
        throwError(() => new Error('error executing bulk operation'))
      )
    jest.spyOn(permissionsService, 'currentUserCan').mockReturnValue(true)
    jest
      .spyOn(documentListViewService, 'documents', 'get')
      .mockReturnValue([{ id: 3 }, { id: 4 }])
    jest
      .spyOn(documentListViewService, 'selected', 'get')
      .mockReturnValue(new Set([3, 4]))
    jest
      .spyOn(permissionsService, 'currentUserHasObjectPermissions')
      .mockReturnValue(true)
    component.showConfirmationDialogs = false
    fixture.detectChanges()
    const toastSpy = jest.spyOn(toastService, 'showError')
    component.setTags({
      itemsToAdd: [{ id: 0 }],
      itemsToRemove: [],
    })
    expect(toastSpy).toHaveBeenCalled()
  })

  it('should support redo ocr', () => {
    let modal: NgbModalRef
    modalService.activeInstances.subscribe((m) => (modal = m[0]))
    jest.spyOn(permissionsService, 'currentUserCan').mockReturnValue(true)
    jest
      .spyOn(documentListViewService, 'documents', 'get')
      .mockReturnValue([{ id: 3 }, { id: 4 }])
    jest
      .spyOn(documentListViewService, 'selected', 'get')
      .mockReturnValue(new Set([3, 4]))
    jest
      .spyOn(permissionsService, 'currentUserHasObjectPermissions')
      .mockReturnValue(true)
    component.showConfirmationDialogs = true
    fixture.detectChanges()
    component.reprocessSelected()
    expect(modal).not.toBeUndefined()
    modal.componentInstance.confirm()
    let req = httpTestingController.expectOne(
      `${environment.apiBaseUrl}documents/reprocess/`
    )
    req.flush({ result: 'OK', task_id: 'reprocess-1' })
    expect(req.request.body).toEqual({
      documents: [3, 4],
      remote_ocr: false,
      from_webui: true,
    })
    httpTestingController.match(
      `${environment.apiBaseUrl}documents/?page=1&page_size=50&ordering=-created&truncate_content=true`
    ) // list reload
    httpTestingController.match(
      `${environment.apiBaseUrl}documents/?page=1&page_size=100000&fields=id`
    ) // listAllFilteredIds
  })

  it('should support run zone ocr', () => {
    const queued = jest
      .spyOn(TestBed.inject(TaskNotificationService), 'showQueued')
      .mockImplementation(() => {})
    const reload = jest.spyOn(documentListViewService, 'reload')
    let modal: NgbModalRef
    modalService.activeInstances.subscribe((m) => (modal = m[0]))
    jest.spyOn(permissionsService, 'currentUserCan').mockReturnValue(true)
    jest
      .spyOn(documentListViewService, 'documents', 'get')
      .mockReturnValue([{ id: 3 }, { id: 4 }])
    jest
      .spyOn(documentListViewService, 'selected', 'get')
      .mockReturnValue(new Set([3, 4]))
    jest
      .spyOn(permissionsService, 'currentUserHasObjectPermissions')
      .mockReturnValue(true)
    fixture.detectChanges()
    component.runZoneOcrSelected()
    expect(modal).not.toBeUndefined()
    modal.componentInstance.confirm()
    let req = httpTestingController.expectOne(
      `${environment.apiBaseUrl}documents/run_zone_ocr/`
    )
    req.flush({ result: 'OK', task_id: 'zone-ocr-1' })
    expect(req.request.body).toEqual({
      documents: [3, 4],
      from_webui: true,
    })
    expect(queued).toHaveBeenLastCalledWith(
      'zone-ocr-1',
      "Bulk operation 'Run zone OCR' queued.",
      { content: "Bulk operation 'Run zone OCR' completed." }
    )
    expect(reload).not.toHaveBeenCalled()

    component.runZoneOcrSelected()
    modal.componentInstance.template = 3
    modal.componentInstance.confirm()
    req = httpTestingController.expectOne(
      `${environment.apiBaseUrl}documents/run_zone_ocr/`
    )
    req.flush({ result: 'OK', task_id: 'zone-ocr-2' })
    expect(req.request.body).toEqual({
      documents: [3, 4],
      template: 3,
      from_webui: true,
    })
    expect(queued).toHaveBeenLastCalledWith(
      'zone-ocr-2',
      "Bulk operation 'Run zone OCR' queued.",
      { content: "Bulk operation 'Run zone OCR' completed." }
    )
    httpTestingController.match(
      `${environment.apiBaseUrl}ocr_templates/?page=1&page_size=100000`
    ) // template list
    httpTestingController.match(
      `${environment.apiBaseUrl}documents/?page=1&page_size=50&ordering=-created&truncate_content=true`
    ) // list reload
    httpTestingController.match(
      `${environment.apiBaseUrl}documents/?page=1&page_size=100000&fields=id`
    ) // listAllFilteredIds
  })

  it('should support rotate', () => {
    const toast = jest.spyOn(toastService, 'show')
    let modal: NgbModalRef
    modalService.activeInstances.subscribe((m) => (modal = m[0]))
    jest.spyOn(permissionsService, 'currentUserCan').mockReturnValue(true)
    jest
      .spyOn(documentListViewService, 'documents', 'get')
      .mockReturnValue([{ id: 3 }, { id: 4 }])
    jest
      .spyOn(documentListViewService, 'selected', 'get')
      .mockReturnValue(new Set([3, 4]))
    jest
      .spyOn(permissionsService, 'currentUserHasObjectPermissions')
      .mockReturnValue(true)
    fixture.detectChanges()
    component.rotateSelected()
    expect(modal).not.toBeUndefined()
    modal.componentInstance.rotate()
    modal.componentInstance.confirm()
    let req = httpTestingController.expectOne(
      `${environment.apiBaseUrl}documents/rotate/`
    )
    req.flush({ result: 'OK', task_id: 'rotate-1' })
    TestBed.inject(TaskNotificationService).complete({
      task_id: 'rotate-1',
      operation: 'rotate',
      status: PaperlessTaskStatus.Success,
    })
    expect(toast.mock.calls.at(-1)[0].content).toBe(
      "Bulk operation 'Rotate documents' submitted for processing."
    )
    expect(req.request.body).toEqual({
      documents: [3, 4],
      degrees: 90,
      source_mode: 'latest_version',
      from_webui: true,
    })
    httpTestingController.match(
      `${environment.apiBaseUrl}documents/?page=1&page_size=50&ordering=-created&truncate_content=true`
    ) // list reload
    httpTestingController.match(
      `${environment.apiBaseUrl}documents/?page=1&page_size=100000&fields=id`
    ) // listAllFilteredIds
  })

  it('should support merge', () => {
    let modal: NgbModalRef
    modalService.activeInstances.subscribe((m) => (modal = m[0]))
    jest.spyOn(permissionsService, 'currentUserCan').mockReturnValue(true)
    jest
      .spyOn(documentListViewService, 'documents', 'get')
      .mockReturnValue([{ id: 3 }, { id: 4 }])
    jest.spyOn(documentService, 'getFew').mockReturnValue(
      of({
        all: [3, 4],
        count: 2,
        results: [{ id: 3 }, { id: 4 }],
      })
    )
    jest
      .spyOn(documentListViewService, 'selected', 'get')
      .mockReturnValue(new Set([3, 4]))
    jest
      .spyOn(permissionsService, 'currentUserHasObjectPermissions')
      .mockReturnValue(true)
    fixture.detectChanges()
    component.mergeSelected()
    expect(modal).not.toBeUndefined()
    modal.componentInstance.metadataDocumentID.set(3)
    modal.componentInstance.confirm()
    let req = httpTestingController.expectOne(
      `${environment.apiBaseUrl}documents/merge/`
    )
    req.flush({ result: 'OK', task_id: 'merge-1' })
    expect(req.request.body).toEqual({
      documents: [3, 4],
      metadata_document_id: 3,
      from_webui: true,
    })
    httpTestingController.match(
      `${environment.apiBaseUrl}documents/?page=1&page_size=50&ordering=-created&truncate_content=true`
    ) // list reload
    httpTestingController.match(
      `${environment.apiBaseUrl}documents/?page=1&page_size=100000&fields=id`
    ) // listAllFilteredIds

    // Test with Delete Originals enabled
    modal.componentInstance.deleteOriginals.set(true)
    modal.componentInstance.confirm()
    req = httpTestingController.expectOne(
      `${environment.apiBaseUrl}documents/merge/`
    )
    req.flush({ result: 'OK', task_id: 'merge-2' })
    expect(req.request.body).toEqual({
      documents: [3, 4],
      metadata_document_id: 3,
      delete_originals: true,
      from_webui: true,
    })
    httpTestingController.match(
      `${environment.apiBaseUrl}documents/?page=1&page_size=50&ordering=-created&truncate_content=true`
    ) // list reload
    httpTestingController.match(
      `${environment.apiBaseUrl}documents/?page=1&page_size=100000&fields=id`
    ) // listAllFilteredIds

    // Test with archiveFallback enabled
    modal.componentInstance.deleteOriginals.set(false)
    modal.componentInstance.archiveFallback.set(true)
    modal.componentInstance.confirm()
    req = httpTestingController.expectOne(
      `${environment.apiBaseUrl}documents/merge/`
    )
    req.flush({ result: 'OK', task_id: 'merge-3' })
    expect(req.request.body).toEqual({
      documents: [3, 4],
      metadata_document_id: 3,
      archive_fallback: true,
      from_webui: true,
    })
    httpTestingController.match(
      `${environment.apiBaseUrl}documents/?page=1&page_size=50&ordering=-created&truncate_content=true`
    ) // list reload
    httpTestingController.match(
      `${environment.apiBaseUrl}documents/?page=1&page_size=100000&fields=id`
    ) // listAllFilteredIds
  })

  it('should support merging documents as versions', () => {
    jest.useFakeTimers()
    let modal: NgbModalRef
    modalService.activeInstances.subscribe((m) => (modal = m[0]))
    jest.spyOn(permissionsService, 'currentUserCan').mockReturnValue(true)
    jest
      .spyOn(documentListViewService, 'documents', 'get')
      .mockReturnValue([{ id: 3 }, { id: 4 }])
    jest.spyOn(documentService, 'getFew').mockReturnValue(
      of({
        all: [3, 4],
        count: 2,
        results: [
          { id: 3, title: 'Document 3' },
          { id: 4, title: 'Document 4' },
        ],
      })
    )
    jest
      .spyOn(documentListViewService, 'selected', 'get')
      .mockReturnValue(new Set([3, 4]))
    jest
      .spyOn(permissionsService, 'currentUserHasObjectPermissions')
      .mockReturnValue(true)
    jest
      .spyOn(permissionsService, 'currentUserOwnsObject')
      .mockReturnValue(true)
    const mergeAsVersionsSpy = jest
      .spyOn(documentService, 'mergeDocumentsAsVersions')
      .mockReturnValue(of({ result: 'OK', task_id: 'versions-1' }))
    const toastSpy = jest.spyOn(toastService, 'show')
    fixture.detectChanges()

    component.mergeSelectedAsVersions()
    expect(modal).not.toBeUndefined()
    modal.componentInstance.rootDocumentID.set(4)
    modal.componentInstance.confirm()

    expect(mergeAsVersionsSpy).toHaveBeenCalledWith([3, 4], 4)
    httpTestingController.match(
      `${environment.apiBaseUrl}documents/?page=1&page_size=50&ordering=-created&truncate_content=true`
    )
    httpTestingController.match(
      `${environment.apiBaseUrl}documents/?page=1&page_size=100000&fields=id`
    )
    jest.advanceTimersByTime(400)
    expect(toastSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        content: "Bulk operation 'Merge as versions' queued.",
      })
    )
    TestBed.inject(TaskNotificationService).complete({
      task_id: 'versions-1',
      operation: 'merge_as_versions',
      status: PaperlessTaskStatus.Success,
    })
    expect(toastSpy.mock.calls.at(-1)[0].content).toBe(
      "Bulk operation 'Merge as versions' completed."
    )
    jest.useRealTimers()
  })

  it('should not report success when merging documents as versions fails', () => {
    let modal: NgbModalRef
    modalService.activeInstances.subscribe((m) => (modal = m[0]))
    jest.spyOn(permissionsService, 'currentUserCan').mockReturnValue(true)
    jest
      .spyOn(documentListViewService, 'documents', 'get')
      .mockReturnValue([{ id: 3 }, { id: 4 }])
    jest.spyOn(documentService, 'getFew').mockReturnValue(
      of({
        all: [3, 4],
        count: 2,
        results: [
          { id: 3, title: 'Document 3' },
          { id: 4, title: 'Document 4' },
        ],
      })
    )
    jest
      .spyOn(documentListViewService, 'selected', 'get')
      .mockReturnValue(new Set([3, 4]))
    jest
      .spyOn(documentService, 'mergeDocumentsAsVersions')
      .mockReturnValue(throwError(() => new Error('failed')))
    const toastSuccessSpy = jest.spyOn(toastService, 'showSuccess')
    const toastErrorSpy = jest.spyOn(toastService, 'showError')
    fixture.detectChanges()

    component.mergeSelectedAsVersions()
    modal.componentInstance.rootDocumentID.set(4)
    modal.componentInstance.confirm()

    expect(toastErrorSpy).toHaveBeenCalled()
    expect(toastSuccessSpy).not.toHaveBeenCalled()
  })

  it('should support bulk download with archive, originals or both and file formatting', () => {
    jest.spyOn(permissionsService, 'currentUserCan').mockReturnValue(true)
    jest
      .spyOn(documentListViewService, 'documents', 'get')
      .mockReturnValue([{ id: 3 }, { id: 4 }])
    jest
      .spyOn(documentListViewService, 'selected', 'get')
      .mockReturnValue(new Set([3, 4]))
    jest
      .spyOn(permissionsService, 'currentUserHasObjectPermissions')
      .mockReturnValue(true)
    component.downloadForm.get('downloadFileTypeArchive').patchValue(true)
    fixture.detectChanges()
    let downloadSpy = jest.spyOn(documentService, 'bulkDownload')
    downloadSpy.mockReturnValue(of(new Blob()))
    //archive
    component.downloadSelected()
    expect(downloadSpy).toHaveBeenCalledWith(
      { documents: [3, 4] },
      'archive',
      false
    )
    //originals
    component.downloadForm.get('downloadFileTypeArchive').patchValue(false)
    component.downloadForm.get('downloadFileTypeOriginals').patchValue(true)
    component.downloadSelected()
    expect(downloadSpy).toHaveBeenCalledWith(
      { documents: [3, 4] },
      'originals',
      false
    )
    //both
    component.downloadForm.get('downloadFileTypeArchive').patchValue(true)
    component.downloadSelected()
    expect(downloadSpy).toHaveBeenCalledWith(
      { documents: [3, 4] },
      'both',
      false
    )
    //formatting
    component.downloadForm.get('downloadUseFormatting').patchValue(true)
    component.downloadSelected()
    expect(downloadSpy).toHaveBeenCalledWith(
      { documents: [3, 4] },
      'both',
      true
    )

    httpTestingController.match(
      `${environment.apiBaseUrl}documents/bulk_download/`
    )
  })

  it.each<[boolean, number]>([
    [true, 2],
    [false, 2],
    [true, 1],
  ])(
    'names queued work and gates the task link (permission %s, documents %s)',
    (canViewTasks, count) => {
      jest.useFakeTimers()
      jest
        .spyOn(permissionsService, 'currentUserCan')
        .mockReturnValue(canViewTasks)
      jest
        .spyOn(documentListViewService, 'selected', 'get')
        .mockReturnValue(
          new Set(Array.from({ length: count }, (_, index) => index + 3))
        )
      const queued = jest.spyOn(toastService, 'show')
      let modal: NgbModalRef
      modalService.activeInstances.subscribe((instances) => {
        if (instances.length) modal = instances[0]
      })
      const reload = jest.spyOn(documentListViewService, 'reload')
      component.setPermissions()
      const close = jest.spyOn(modal, 'close')
      modal.componentInstance.confirmClicked.emit({
        permissions: {},
        merge: true,
      })
      const req = httpTestingController.expectOne(
        `${environment.apiBaseUrl}documents/bulk_edit/`
      )
      req.flush({ result: 'OK', task_id: 'queued-operation' })
      expect(close).toHaveBeenCalledTimes(1)
      expect(queued).not.toHaveBeenCalled()
      jest.advanceTimersByTime(400)
      const notification = queued.mock.calls.at(-1)[0]
      const prefix = count > 1 ? 'Bulk operation' : 'Operation'
      expect(notification.content).toBe(`${prefix} \'Set permissions\' queued.`)
      if (canViewTasks) {
        expect(notification.actionName).toBe('View task')
        notification.action()
        expect(router.navigate).toHaveBeenCalledWith(['/tasks'], {
          queryParams: { task_id: 'queued-operation' },
        })
      } else {
        expect(notification.action).toBeUndefined()
        expect(notification.actionName).toBeUndefined()
      }
      expect(reload).not.toHaveBeenCalled()
      expect(documentListViewService.allSelected).toBe(false)
      TestBed.inject(TaskNotificationService).complete({
        task_id: 'queued-operation',
        operation: 'set_permissions',
        status: PaperlessTaskStatus.Success,
      })
      const completed = queued.mock.calls.at(-1)[0]
      expect(completed.content).toBe(`${prefix} \'Set permissions\' completed.`)
      expect(completed.action).toBeUndefined()
      jest.useRealTimers()
    }
  )

  it('should support bulk permissions update', () => {
    let modal: NgbModalRef
    modalService.activeInstances.subscribe((m) => (modal = m[0]))
    jest.spyOn(permissionsService, 'currentUserCan').mockReturnValue(true)
    jest
      .spyOn(documentListViewService, 'documents', 'get')
      .mockReturnValue([{ id: 3 }, { id: 4 }])
    jest
      .spyOn(documentListViewService, 'selected', 'get')
      .mockReturnValue(new Set([3, 4]))
    jest
      .spyOn(permissionsService, 'currentUserHasObjectPermissions')
      .mockReturnValue(true)
    component.showConfirmationDialogs = true
    fixture.detectChanges()
    component.setPermissions()
    expect(modal).not.toBeUndefined()
    const perms = {
      permissions: {
        view_users: [],
        change_users: [],
        view_groups: [],
        change_groups: [],
      },
    }
    modal.componentInstance.confirmClicked.emit({
      permissions: perms,
      merge: true,
    })
    let req = httpTestingController.expectOne(
      `${environment.apiBaseUrl}documents/bulk_edit/`
    )
    req.flush({ result: 'OK', task_id: 'queued-task' })
    expect(req.request.body).toEqual({
      from_webui: true,
      documents: [3, 4],
      method: 'set_permissions',
      parameters: {
        permissions: perms.permissions,
        merge: true,
      },
    })
    httpTestingController.expectNone(
      `${environment.apiBaseUrl}documents/?page=1&page_size=50&ordering=-created&truncate_content=true`
    )
    httpTestingController.expectNone(
      `${environment.apiBaseUrl}documents/?page=1&page_size=100000&fields=id`
    )
  })

  it('should not attempt to retrieve objects if user does not have permissions', () => {
    jest.spyOn(permissionsService, 'currentUserCan').mockReturnValue(true)
    expect(component.tagSelectionModel.items.length).toEqual(0)
    expect(component.correspondentSelectionModel.items.length).toEqual(0)
    expect(component.documentTypeSelectionModel.items.length).toEqual(0)
    expect(component.storagePathsSelectionModel.items.length).toEqual(0)
    httpTestingController.expectNone(`${environment.apiBaseUrl}documents/tags/`)
    httpTestingController.expectNone(
      `${environment.apiBaseUrl}documents/correspondents/`
    )
    httpTestingController.expectNone(
      `${environment.apiBaseUrl}documents/document_types/`
    )
    httpTestingController.expectNone(
      `${environment.apiBaseUrl}documents/storage_paths/`
    )
  })

  it('should support create new tag', () => {
    const name = 'New Tag'
    const newTag = { id: 101, name: 'New Tag' }
    const tags: Results<Tag> = {
      results: [
        { id: 1, name: 'Tag 1' },
        { id: 2, name: 'Tag 2' },
      ],
      count: 2,
    }

    const modalInstance = {
      componentInstance: {
        dialogMode: { set: jest.fn() },
        object: { name },
        succeeded: of(newTag),
      },
    }
    const tagListAllSpy = jest.spyOn(tagService, 'listAll')
    tagListAllSpy.mockReturnValue(of(tags))

    const tagSelectionModelToggleSpy = jest.spyOn(
      component.tagSelectionModel,
      'toggle'
    )

    const modalServiceOpenSpy = jest.spyOn(modalService, 'open')
    modalServiceOpenSpy.mockReturnValue(modalInstance as any)

    component.createTag(name)

    expect(modalServiceOpenSpy).toHaveBeenCalledWith(TagEditDialogComponent, {
      backdrop: 'static',
    })
    expect(tagListAllSpy).not.toHaveBeenCalled()

    expect(tagSelectionModelToggleSpy).toHaveBeenCalledWith(newTag.id)
    expect(component.tagSelectionModel.items).toMatchObject([
      { id: null, name: 'Not assigned' },
      newTag,
    ])
  })

  it('should support create new correspondent', () => {
    const name = 'New Correspondent'
    const newCorrespondent = { id: 101, name: 'New Correspondent' }
    const correspondents: Results<Correspondent> = {
      results: [
        { id: 1, name: 'Correspondent 1' },
        { id: 2, name: 'Correspondent 2' },
      ],
      count: 2,
    }

    const modalInstance = {
      componentInstance: {
        dialogMode: { set: jest.fn() },
        object: { name },
        succeeded: of(newCorrespondent),
      },
    }
    const correspondentsListAllSpy = jest.spyOn(
      correspondentsService,
      'listAll'
    )
    correspondentsListAllSpy.mockReturnValue(of(correspondents))

    const correspondentSelectionModelToggleSpy = jest.spyOn(
      component.correspondentSelectionModel,
      'toggle'
    )

    const modalServiceOpenSpy = jest.spyOn(modalService, 'open')
    modalServiceOpenSpy.mockReturnValue(modalInstance as any)

    component.createCorrespondent(name)

    expect(modalServiceOpenSpy).toHaveBeenCalledWith(
      CorrespondentEditDialogComponent,
      { backdrop: 'static' }
    )
    expect(correspondentsListAllSpy).not.toHaveBeenCalled()

    expect(correspondentSelectionModelToggleSpy).toHaveBeenCalledWith(
      newCorrespondent.id
    )
    expect(component.correspondentSelectionModel.items).toEqual([
      { id: null, name: 'Not assigned' },
      newCorrespondent,
    ])
  })

  it('should support create new document type', () => {
    const name = 'New Document Type'
    const newDocumentType = { id: 101, name: 'New Document Type' }
    const documentTypes: Results<DocumentType> = {
      results: [
        { id: 1, name: 'Document Type 1' },
        { id: 2, name: 'Document Type 2' },
      ],
      count: 2,
    }

    const modalInstance = {
      componentInstance: {
        dialogMode: { set: jest.fn() },
        object: { name },
        succeeded: of(newDocumentType),
      },
    }
    const documentTypesListAllSpy = jest.spyOn(documentTypeService, 'listAll')
    documentTypesListAllSpy.mockReturnValue(of(documentTypes))

    const documentTypeSelectionModelToggleSpy = jest.spyOn(
      component.documentTypeSelectionModel,
      'toggle'
    )

    const modalServiceOpenSpy = jest.spyOn(modalService, 'open')
    modalServiceOpenSpy.mockReturnValue(modalInstance as any)

    component.createDocumentType(name)

    expect(modalServiceOpenSpy).toHaveBeenCalledWith(
      DocumentTypeEditDialogComponent,
      { backdrop: 'static' }
    )
    expect(documentTypesListAllSpy).not.toHaveBeenCalled()

    expect(documentTypeSelectionModelToggleSpy).toHaveBeenCalledWith(
      newDocumentType.id
    )
    expect(component.documentTypeSelectionModel.items).toEqual([
      { id: null, name: 'Not assigned' },
      newDocumentType,
    ])
  })

  it('should support create new storage path', () => {
    const name = 'New Storage Path'
    const newStoragePath = { id: 101, name: 'New Storage Path' }
    const storagePaths: Results<StoragePath> = {
      results: [
        { id: 1, name: 'Storage Path 1' },
        { id: 2, name: 'Storage Path 2' },
      ],
      count: 2,
    }

    const modalInstance = {
      componentInstance: {
        dialogMode: { set: jest.fn() },
        object: { name },
        succeeded: of(newStoragePath),
      },
    }
    const storagePathsListAllSpy = jest.spyOn(storagePathService, 'listAll')
    storagePathsListAllSpy.mockReturnValue(of(storagePaths))

    const storagePathsSelectionModelToggleSpy = jest.spyOn(
      component.storagePathsSelectionModel,
      'toggle'
    )

    const modalServiceOpenSpy = jest.spyOn(modalService, 'open')
    modalServiceOpenSpy.mockReturnValue(modalInstance as any)

    component.createStoragePath(name)

    expect(modalServiceOpenSpy).toHaveBeenCalledWith(
      StoragePathEditDialogComponent,
      { backdrop: 'static' }
    )
    expect(storagePathsListAllSpy).not.toHaveBeenCalled()

    expect(storagePathsSelectionModelToggleSpy).toHaveBeenCalledWith(
      newStoragePath.id
    )
    expect(component.storagePathsSelectionModel.items).toEqual([
      { id: null, name: 'Not assigned' },
      newStoragePath,
    ])
  })

  it('should support create new custom field', () => {
    const name = 'New Custom Field'
    const newCustomField = { id: 101, name: 'New Custom Field' }
    const customFields: Results<CustomField> = {
      results: [
        {
          id: 1,
          name: 'Custom Field 1',
          data_type: CustomFieldDataType.String,
        },
        {
          id: 2,
          name: 'Custom Field 2',
          data_type: CustomFieldDataType.String,
        },
      ],
      count: 2,
    }

    const modalInstance = {
      componentInstance: {
        dialogMode: { set: jest.fn() },
        object: { name },
        succeeded: of(newCustomField),
      },
    }
    const customFieldsListAllSpy = jest.spyOn(customFieldsService, 'listAll')
    customFieldsListAllSpy.mockReturnValue(of(customFields))

    const customFieldsSelectionModelToggleSpy = jest.spyOn(
      component.customFieldsSelectionModel,
      'toggle'
    )

    const modalServiceOpenSpy = jest.spyOn(modalService, 'open')
    modalServiceOpenSpy.mockReturnValue(modalInstance as any)

    component.createCustomField(name)

    expect(modalServiceOpenSpy).toHaveBeenCalledWith(
      CustomFieldEditDialogComponent,
      { backdrop: 'static' }
    )
    expect(customFieldsListAllSpy).toHaveBeenCalled()

    expect(customFieldsSelectionModelToggleSpy).toHaveBeenCalledWith(
      newCustomField.id
    )
    expect(component.customFieldsSelectionModel.items).toEqual(
      [{ id: null, name: 'Not assigned' }].concat(customFields.results as any)
    )
  })

  it('should open the bulk edit custom field values dialog with correct parameters', () => {
    let modal: NgbModalRef
    modalService.activeInstances.subscribe((m) => (modal = m[0]))
    jest.spyOn(permissionsService, 'currentUserCan').mockReturnValue(true)
    jest
      .spyOn(documentListViewService, 'documents', 'get')
      .mockReturnValue([{ id: 3 }, { id: 4 }])
    jest.spyOn(documentService, 'getFew').mockReturnValue(
      of({
        all: [3, 4],
        count: 2,
        results: [{ id: 3 }, { id: 4 }],
      })
    )
    jest
      .spyOn(documentListViewService, 'selected', 'get')
      .mockReturnValue(new Set([3, 4]))
    fixture.detectChanges()
    const toastServiceShowInfoSpy = jest.spyOn(toastService, 'showSuccess')
    const toastServiceShowErrorSpy = jest.spyOn(toastService, 'showError')
    const listReloadSpy = jest.spyOn(documentListViewService, 'reload')

    component.customFieldsSelectionModel.items = [
      { id: 1, name: 'Custom Field 1', data_type: CustomFieldDataType.String },
      { id: 2, name: 'Custom Field 2', data_type: CustomFieldDataType.String },
    ] as any

    component.setCustomFieldValues({
      itemsToAdd: [{ id: 1 }, { id: 2 }],
      itemsToRemove: [1],
    } as any)

    expect(modal.componentInstance.customFields.length).toEqual(2)
    expect(modal.componentInstance.fieldsToAddIds).toEqual([1, 2])
    expect(modal.componentInstance.selection).toEqual({ documents: [3, 4] })
    expect(modal.componentInstance.selectionCount).toEqual(2)
    expect(modal.componentInstance.documents).toEqual([3, 4])

    modal.componentInstance.failed.emit()
    expect(toastServiceShowErrorSpy).toHaveBeenCalled()
    expect(listReloadSpy).not.toHaveBeenCalled()

    modal.componentInstance.succeeded.emit({
      result: 'OK',
      task_id: 'custom-fields-task',
    })
    expect(toastServiceShowInfoSpy).not.toHaveBeenCalled()
    expect(listReloadSpy).not.toHaveBeenCalled()
    httpTestingController.expectNone(
      `${environment.apiBaseUrl}documents/?page=1&page_size=50&ordering=-created&truncate_content=true`
    )
    httpTestingController.expectNone(
      `${environment.apiBaseUrl}documents/?page=1&page_size=100000&fields=id`
    )
  })

  it('should create share link bundle and enable manage callback', () => {
    jest.spyOn(permissionsService, 'currentUserCan').mockReturnValue(true)
    jest
      .spyOn(documentListViewService, 'documents', 'get')
      .mockReturnValue([{ id: 5 }, { id: 7 }] as any)
    jest
      .spyOn(documentListViewService, 'selected', 'get')
      .mockReturnValue(new Set([5, 7]))

    const confirmClicked = new EventEmitter<void>()
    const modalRef: Partial<NgbModalRef> = {
      close: jest.fn(),
      componentInstance: {
        documents: [],
        setDocuments(docs) {
          this.documents = docs
        },
        confirmClicked,
        payload: {
          document_ids: [5, 7],
          file_version: 'archive',
          expiration_days: 7,
        },
        loading: signal(false),
        buttonsEnabled: signal(true),
        copied: signal(false),
      },
    }

    const openSpy = jest
      .spyOn(modalService, 'open')
      .mockReturnValueOnce(modalRef as NgbModalRef)
    ;(shareLinkBundleService.createBundle as jest.Mock).mockReturnValueOnce(
      of({ id: 42 })
    )
    const toastInfoSpy = jest.spyOn(toastService, 'showInfo')

    component.createShareLinkBundle()

    expect(openSpy).toHaveBeenNthCalledWith(
      1,
      ShareLinkBundleDialogComponent,
      expect.objectContaining({ backdrop: 'static', size: 'lg' })
    )

    const dialogInstance = modalRef.componentInstance as any
    expect(dialogInstance.documents).toEqual([{ id: 5 }, { id: 7 }])

    confirmClicked.emit()

    expect(shareLinkBundleService.createBundle).toHaveBeenCalledWith({
      document_ids: [5, 7],
      file_version: 'archive',
      expiration_days: 7,
    })
    expect(dialogInstance.loading()).toBe(false)
    expect(dialogInstance.buttonsEnabled()).toBe(false)
    expect(dialogInstance.createdBundle).toEqual({ id: 42 })
    expect(typeof dialogInstance.onOpenManage).toBe('function')
    expect(toastInfoSpy).toHaveBeenCalledWith(
      $localize`Share link bundle creation requested.`
    )

    dialogInstance.onOpenManage()
    expect(modalRef.close).toHaveBeenCalled()
    expect(router.navigate).toHaveBeenCalledWith(['/share-links'], {
      queryParams: { type: 'bundles' },
    })
    openSpy.mockRestore()
  })

  it('should handle share link bundle creation errors', () => {
    jest.spyOn(permissionsService, 'currentUserCan').mockReturnValue(true)
    jest
      .spyOn(documentListViewService, 'documents', 'get')
      .mockReturnValue([{ id: 9 }] as any)
    jest
      .spyOn(documentListViewService, 'selected', 'get')
      .mockReturnValue(new Set([9]))

    const confirmClicked = new EventEmitter<void>()
    const modalRef: Partial<NgbModalRef> = {
      componentInstance: {
        documents: [],
        setDocuments(docs) {
          this.documents = docs
        },
        confirmClicked,
        payload: {
          document_ids: [9],
          file_version: 'original',
          expiration_days: null,
        },
        loading: signal(false),
        buttonsEnabled: signal(true),
      },
    }

    const openSpy = jest
      .spyOn(modalService, 'open')
      .mockReturnValue(modalRef as NgbModalRef)
    ;(shareLinkBundleService.createBundle as jest.Mock).mockReturnValueOnce(
      throwError(() => new Error('bundle failure'))
    )
    const toastErrorSpy = jest.spyOn(toastService, 'showError')

    component.createShareLinkBundle()

    const dialogInstance = modalRef.componentInstance as any
    confirmClicked.emit()

    expect(toastErrorSpy).toHaveBeenCalledWith(
      $localize`Share link bundle creation is not available yet.`,
      expect.any(Error)
    )
    expect(dialogInstance.loading()).toBe(false)
    expect(dialogInstance.buttonsEnabled()).toBe(true)
    openSpy.mockRestore()
  })

  it('should navigate to share link bundle management', () => {
    component.manageShareLinkBundles()
    expect(router.navigate).toHaveBeenCalledWith(['/share-links'], {
      queryParams: { type: 'bundles' },
    })
  })
})
