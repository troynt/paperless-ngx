import { AsyncPipe, NgTemplateOutlet } from '@angular/common'
import { Component, OnDestroy, computed, inject, signal } from '@angular/core'
import {
  FormControl,
  FormGroup,
  FormsModule,
  ReactiveFormsModule,
} from '@angular/forms'
import { NgbAccordionModule } from '@ng-bootstrap/ng-bootstrap'
import { NgSelectComponent } from '@ng-select/ng-select'
import {
  Observable,
  Subject,
  Subscription,
  catchError,
  concat,
  distinctUntilChanged,
  map,
  of,
  switchMap,
  takeUntil,
  tap,
} from 'rxjs'
import { EditDialogComponent } from 'src/app/components/common/edit-dialog/edit-dialog.component'
import { Document } from 'src/app/data/document'
import { FILTER_SIMPLE_TITLE } from 'src/app/data/filter-rule-type'
import { DEFAULT_MATCHING_ALGORITHM } from 'src/app/data/matching-model'
import { StoragePath } from 'src/app/data/storage-path'
import { IfOwnerDirective } from 'src/app/directives/if-owner.directive'
import { DocumentService } from 'src/app/services/rest/document.service'
import { StoragePathService } from 'src/app/services/rest/storage-path.service'
import { UserService } from 'src/app/services/rest/user.service'
import { SettingsService } from 'src/app/services/settings.service'
import { CheckComponent } from '../../input/check/check.component'
import { PermissionsFormComponent } from '../../input/permissions/permissions-form/permissions-form.component'
import { SelectComponent } from '../../input/select/select.component'
import { TextComponent } from '../../input/text/text.component'
import { TextAreaComponent } from '../../input/textarea/textarea.component'

type PathTest =
  { state: 'idle' | 'testing' | 'failed' } | { state: 'ready'; path: string }

@Component({
  selector: 'pngx-storage-path-edit-dialog',
  templateUrl: './storage-path-edit-dialog.component.html',
  styleUrls: ['./storage-path-edit-dialog.component.scss'],
  imports: [
    SelectComponent,
    TextAreaComponent,
    TextComponent,
    CheckComponent,
    PermissionsFormComponent,
    IfOwnerDirective,
    AsyncPipe,
    NgTemplateOutlet,
    FormsModule,
    ReactiveFormsModule,
    NgbAccordionModule,
    NgSelectComponent,
  ],
})
export class StoragePathEditDialogComponent
  extends EditDialogComponent<StoragePath>
  implements OnDestroy
{
  private documentsService = inject(DocumentService)

  public documentsInput$ = new Subject<string>()
  public foundDocuments$: Observable<Document[]>
  private testDocument: Document
  private pathRequest?: Subscription
  private readonly pathTest = signal<PathTest>({ state: 'idle' })
  readonly testResult = computed(() => {
    const test = this.pathTest()
    return test.state === 'ready' ? test.path : null
  })
  readonly testFailed = computed(() => this.pathTest().state === 'failed')
  readonly testLoading = computed(() => this.pathTest().state === 'testing')

  constructor() {
    super()
    this.loading.set(false)
    this.service = inject(StoragePathService)
    this.userService = inject(UserService)
    this.settingsService = inject(SettingsService)
    this.initPathObservables()
  }

  getCreateTitle() {
    return $localize`Create new storage path`
  }

  getEditTitle() {
    return $localize`Edit storage path`
  }

  getForm(): FormGroup {
    return new FormGroup({
      name: new FormControl(''),
      path: new FormControl(''),
      matching_algorithm: new FormControl(DEFAULT_MATCHING_ALGORITHM),
      match: new FormControl(''),
      is_insensitive: new FormControl(true),
      permissions_form: new FormControl(null),
    })
  }

  public testPath(document: Document) {
    this.pathRequest?.unsubscribe()
    this.testDocument = document
    const path = this.objectForm.get('path').value
    if (!document || !path) {
      this.pathTest.set({ state: 'idle' })
      return
    }
    this.pathTest.set({ state: 'testing' })
    this.pathRequest = (this.service as StoragePathService)
      .testPath(path, document.id)
      .pipe(takeUntil(this.unsubscribeNotifier))
      .subscribe({
        next: (result) =>
          this.pathTest.set(
            result?.length
              ? { state: 'ready', path: result }
              : { state: 'failed' }
          ),
        error: () => this.pathTest.set({ state: 'failed' }),
      })
  }

  compareDocuments(document: Document, selectedDocument: Document) {
    return document.id === selectedDocument.id
  }

  private initPathObservables() {
    this.objectForm
      .get('path')
      .valueChanges.pipe(takeUntil(this.unsubscribeNotifier))
      .subscribe(() => {
        this.testPath(this.testDocument)
      })

    this.foundDocuments$ = concat(
      of([]), // default items
      this.documentsInput$.pipe(
        distinctUntilChanged(),
        takeUntil(this.unsubscribeNotifier),
        tap(() => this.loading.set(true)),
        switchMap((title) =>
          this.documentsService
            .listFiltered(
              1,
              null,
              'created',
              true,
              [{ rule_type: FILTER_SIMPLE_TITLE, value: title }],
              { truncate_content: true }
            )
            .pipe(
              map((result) => result.results),
              catchError(() => of([])), // empty on error
              tap(() => this.loading.set(false))
            )
        )
      )
    )
  }

  trackByFn(item: Document) {
    return item.id
  }
}
