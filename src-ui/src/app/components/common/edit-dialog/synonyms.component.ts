import { Component, inject, input, OnInit, signal } from '@angular/core'
import { FormControl, FormGroupDirective, FormsModule } from '@angular/forms'
import { NgSelectModule } from '@ng-select/ng-select'
import { MatchingModel } from 'src/app/data/matching-model'
import {
  PermissionAction,
  PermissionsService,
  PermissionType,
} from 'src/app/services/permissions.service'
import { AbstractPaperlessService } from 'src/app/services/rest/abstract-paperless-service'

interface SynonymRow {
  original?: string
  name: string
  action: 'edit' | 'move' | 'promote' | 'remove'
  target?: number
}

type SynonymChange =
  | { action: 'add' | 'remove' | 'promote'; name: string }
  | { action: 'rename'; name: string; new_name: string }
  | { action: 'move'; name: string; target_id: number }

@Component({
  selector: 'pngx-synonyms',
  imports: [FormsModule, NgSelectModule],
  templateUrl: './synonyms.component.html',
})
export class SynonymsComponent implements OnInit {
  readonly item = input.required<MatchingModel>()
  readonly service = input.required<AbstractPaperlessService<MatchingModel>>()
  readonly permissionType = input.required<PermissionType>()
  readonly error = input<string | string[]>()
  readonly targets = signal<MatchingModel[]>([])
  readonly loadFailed = signal(false)
  private readonly permissions = inject(PermissionsService)
  private readonly parent = inject(FormGroupDirective)
  private readonly changes = new FormControl<SynonymChange[]>([])
  readonly standalone = { standalone: true }
  rows: SynonymRow[] = []
  validationError = ''

  ngOnInit() {
    this.rows = (this.item().synonyms ?? []).map((name) => ({
      original: name,
      name,
      action: 'edit',
    }))
    this.parent.form.addControl('synonym_changes', this.changes)
  }

  get canAdd() {
    return this.permissions.currentUserCan(
      PermissionAction.Add,
      this.permissionType()
    )
  }

  get canDelete() {
    return this.permissions.currentUserCan(
      PermissionAction.Delete,
      this.permissionType()
    )
  }

  add() {
    this.rows.push({ name: '', action: 'edit' })
    this.update()
  }

  setAction(row: SynonymRow, action: SynonymRow['action']) {
    row.action = action
    row.name = row.original
    if (action === 'move') {
      this.loadFailed.set(false)
      this.service()
        .listAll()
        .subscribe({
          next: ({ results }) =>
            this.targets.set(
              results.filter(
                (item) =>
                  item.id !== this.item().id && item.owner === this.item().owner
              )
            ),
          error: () => this.loadFailed.set(true),
        })
    }
    this.update()
  }

  update() {
    const changes: SynonymChange[] = []
    const names = new Set<string>()
    this.validationError = ''
    for (const row of this.rows) {
      const name = row.name.trim()
      if (!name || names.has(name)) {
        this.validationError = $localize`Enter a unique name for each synonym.`
      }
      names.add(name)
      if (!row.original) {
        changes.push({ action: 'add', name })
      } else if (row.action === 'move') {
        if (!row.target)
          this.validationError = $localize`Choose a destination for each reassignment.`
        else
          changes.push({
            action: 'move',
            name: row.original,
            target_id: row.target,
          })
      } else if (row.action !== 'edit') {
        changes.push({ action: row.action, name: row.original })
      } else if (name !== row.original) {
        changes.push({ action: 'rename', name: row.original, new_name: name })
      }
    }
    this.changes.setValue(changes)
    this.changes.setErrors(
      this.validationError ? { invalidSynonyms: true } : null
    )
  }
}
