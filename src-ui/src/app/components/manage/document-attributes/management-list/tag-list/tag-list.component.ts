import { NgClass, NgTemplateOutlet } from '@angular/common'
import { Component, computed, effect, inject, signal } from '@angular/core'
import { FormsModule, ReactiveFormsModule } from '@angular/forms'
import { RouterModule } from '@angular/router'
import {
  NgbDropdownModule,
  NgbPaginationModule,
} from '@ng-bootstrap/ng-bootstrap'
import { BootstrapIconComponent } from 'src/app/components/common/bootstrap-icon/bootstrap-icon.component'
import { TagEditDialogComponent } from 'src/app/components/common/edit-dialog/tag-edit-dialog/tag-edit-dialog.component'
import { FILTER_HAS_TAGS_ALL } from 'src/app/data/filter-rule-type'
import { Tag } from 'src/app/data/tag'
import { IfPermissionsDirective } from 'src/app/directives/if-permissions.directive'
import { SortableDirective } from 'src/app/directives/sortable.directive'
import { PermissionType } from 'src/app/services/permissions.service'
import { TagService } from 'src/app/services/rest/tag.service'
import { DocumentCountFilterComponent } from '../../document-count-filter.component'
import { ManagementListComponent } from '../management-list.component'

@Component({
  selector: 'pngx-tag-list',
  templateUrl: './../management-list.component.html',
  styleUrls: ['./../management-list.component.scss'],
  imports: [
    DocumentCountFilterComponent,
    SortableDirective,
    IfPermissionsDirective,
    FormsModule,
    ReactiveFormsModule,
    RouterModule,
    NgClass,
    NgTemplateOutlet,
    NgbDropdownModule,
    NgbPaginationModule,
    BootstrapIconComponent,
  ],
})
export class TagListComponent extends ManagementListComponent<Tag> {
  private readonly counts = signal<Record<number, number>>({})

  constructor() {
    super()
    const tagService = inject(TagService)
    this.service = tagService
    effect((onCleanup) => {
      const tags = this.data()
      if (this.loading() || !tags.length || tags[0].document_count != null) {
        return
      }
      this.counts.set({})
      const request = tagService
        .getDocumentCounts(this.selectableIds())
        .subscribe({
          next: (counts) => this.counts.set(counts),
          error: (error) =>
            this.toastService.showError(
              $localize`Failed to load tag document counts.`,
              error
            ),
        })
      onCleanup(() => request.unsubscribe())
    })
    this.editDialogComponent = TagEditDialogComponent
    this.filterRuleType = FILTER_HAS_TAGS_ALL
    this.typeName = $localize`tag`
    this.typeNamePlural = $localize`tags`
    this.permissionType = PermissionType.Tag
    this.extraColumns = [
      {
        key: 'color',
        name: $localize`Color`,
        badgeFn: (t: Tag) => ({
          text: t.color,
          textColor: t.text_color,
          backgroundColor: t.color,
        }),
      },
    ]
  }

  getDeleteMessage(object: Tag) {
    return $localize`Do you really want to delete the tag "${object.name}"?`
  }

  override reloadData(extraParams: { [key: string]: any } = null) {
    const params =
      this.countLimit != null || this.nameFilter?.length
        ? extraParams
        : { ...extraParams, is_root: true }
    super.reloadData(params, {
      include_document_count:
        this.countLimit != null || this.sortField() === 'document_count',
    })
  }

  override getDocumentCount(tag: Tag): number | undefined {
    return tag.document_count ?? this.counts()[tag.id]
  }

  filterData(data: Tag[]) {
    if (this.countLimit != null) return data
    if (!this.nameFilter?.length) {
      return data.filter((tag) => !tag.parent)
    }

    // When filtering by name, exclude children if their parent is also present
    const availableIds = new Set(data.map((tag) => tag.id))
    return data.filter((tag) => !tag.parent || !availableIds.has(tag.parent))
  }

  protected override readonly selectableObjects = computed(() => {
    // A filtered page can include the same tag both directly and as a descendant.
    const byId = new Map<number, Tag>()
    const visit = (tag: Tag) => {
      if (tag?.id == null || byId.has(tag.id)) return
      byId.set(tag.id, tag)
      tag.children?.forEach(visit)
    }
    this.data().forEach(visit)
    return Array.from(byId.values())
  })
}
