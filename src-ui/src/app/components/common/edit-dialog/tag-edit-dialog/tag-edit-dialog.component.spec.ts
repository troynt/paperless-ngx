import { provideHttpClient, withInterceptorsFromDi } from '@angular/common/http'
import { provideHttpClientTesting } from '@angular/common/http/testing'
import { ComponentFixture, TestBed } from '@angular/core/testing'
import { FormsModule, ReactiveFormsModule } from '@angular/forms'
import { By } from '@angular/platform-browser'
import { NgbActiveModal, NgbModule } from '@ng-bootstrap/ng-bootstrap'
import { NgSelectModule } from '@ng-select/ng-select'
import { of } from 'rxjs'
import { IfOwnerDirective } from 'src/app/directives/if-owner.directive'
import { IfPermissionsDirective } from 'src/app/directives/if-permissions.directive'
import { PermissionsService } from 'src/app/services/permissions.service'
import { TagService } from 'src/app/services/rest/tag.service'
import { SettingsService } from 'src/app/services/settings.service'
import { CheckComponent } from '../../input/check/check.component'
import { ColorComponent } from '../../input/color/color.component'
import { PermissionsFormComponent } from '../../input/permissions/permissions-form/permissions-form.component'
import { SelectComponent } from '../../input/select/select.component'
import { TextComponent } from '../../input/text/text.component'
import { EditDialogMode } from '../edit-dialog.component'
import { SynonymsComponent } from '../synonyms.component'
import { TagEditDialogComponent } from './tag-edit-dialog.component'

describe('TagEditDialogComponent', () => {
  let component: TagEditDialogComponent
  let settingsService: SettingsService
  let fixture: ComponentFixture<TagEditDialogComponent>

  beforeEach(async () => {
    TestBed.configureTestingModule({
      imports: [
        FormsModule,
        ReactiveFormsModule,
        NgSelectModule,
        NgbModule,
        TagEditDialogComponent,
        IfPermissionsDirective,
        IfOwnerDirective,
        SelectComponent,
        TextComponent,
        PermissionsFormComponent,
        ColorComponent,
        CheckComponent,
      ],
      providers: [
        NgbActiveModal,
        SettingsService,
        provideHttpClient(withInterceptorsFromDi()),
        provideHttpClientTesting(),
      ],
    }).compileComponents()

    fixture = TestBed.createComponent(TagEditDialogComponent)
    settingsService = TestBed.inject(SettingsService)
    settingsService.currentUser.set({ id: 99, username: 'user99' })
    component = fixture.componentInstance

    fixture.detectChanges()
  })

  it('stages synonym changes and only sends them on save', () => {
    const service = TestBed.inject(TagService)
    const item = { id: 1, name: 'Bills', synonyms: ['Power', 'Heat'] }
    const update = jest.spyOn(service, 'update').mockReturnValue(of(item))
    jest.spyOn(service, 'listAll').mockReturnValue(
      of({
        count: 3,
        results: [
          item,
          { id: 2, name: 'Utilities' },
          { id: 3, owner: 42, name: 'Private' },
        ],
      })
    )
    jest
      .spyOn(TestBed.inject(PermissionsService), 'currentUserCan')
      .mockReturnValue(true)
    component.object = item
    component.dialogMode.set(EditDialogMode.EDIT)
    fixture.detectChanges()
    const editor: SynonymsComponent = fixture.debugElement.query(
      By.directive(SynonymsComponent)
    ).componentInstance
    editor.add()
    expect(component.objectForm.invalid).toBe(true)
    editor.rows[2].name = 'Gas'
    editor.rows[0].name = 'Electric'
    editor.setAction(editor.rows[1], 'move')
    expect(editor.targets().map((t) => t.id)).toEqual([2])
    expect(component.objectForm.invalid).toBe(true)
    editor.rows[1].target = 2
    editor.update()
    expect(component.objectForm.valid).toBe(true)
    expect(update).not.toHaveBeenCalled()
    expect(item.synonyms).toEqual(['Power', 'Heat'])
    component.save()
    expect(update).toHaveBeenCalledWith(
      expect.objectContaining({
        synonym_changes: [
          { action: 'rename', name: 'Power', new_name: 'Electric' },
          { action: 'move', name: 'Heat', target_id: 2 },
          { action: 'add', name: 'Gas' },
        ],
      })
    )
  })

  it('should support create and edit modes', () => {
    component.dialogMode.set(EditDialogMode.CREATE)
    const createTitleSpy = jest.spyOn(component, 'getCreateTitle')
    const editTitleSpy = jest.spyOn(component, 'getEditTitle')
    fixture.detectChanges()
    expect(createTitleSpy).toHaveBeenCalled()
    expect(editTitleSpy).not.toHaveBeenCalled()
    component.dialogMode.set(EditDialogMode.EDIT)
    fixture.detectChanges()
    expect(editTitleSpy).toHaveBeenCalled()
  })
})
