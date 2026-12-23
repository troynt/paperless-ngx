import { DestroyRef, inject, signal } from '@angular/core'
import { takeUntilDestroyed } from '@angular/core/rxjs-interop'
import { Subject, Subscription, switchMap, timer } from 'rxjs'
import { Tag } from 'src/app/data/tag'
import {
  AbstractNameFilterService,
  OptionQuery,
} from 'src/app/services/rest/abstract-name-filter-service'
import { getTagAncestors } from 'src/app/utils/tag-display'

interface Branch {
  ids: number[]
  next?: string
  offset: number
}

/** One open picker. Retain loaded choices for selection and the bulk diff,
 * but show only the active branch or search results. */
export class MetadataOptions {
  private readonly destroyRef = inject(DestroyRef)
  private readonly known = new Map<number, Tag>()
  private readonly branches = new Map<number, Branch>()
  private readonly recent: number[] = []
  private request?: Subscription
  private retryAppend = false
  readonly countError = signal(false)
  private searchResults?: Branch
  private parent: number = null
  private term = ''
  private readonly resolving = new Set<number>()
  readonly state = signal<'idle' | 'loading' | 'ready' | 'error'>('idle')
  readonly page = signal<Branch>(null)
  readonly changed = new Subject<number[]>()
  readonly restore = new Subject<number>()

  constructor(
    private readonly service: AbstractNameFilterService<Tag>,
    private readonly setItems: (items: Tag[]) => void,
    private readonly selected: () => number[]
  ) {}

  get searching() {
    return !!this.term
  }
  get currentParent() {
    return this.known.get(this.parent)
  }

  get visibleIds() {
    const ids = new Set<number>()
    for (const item of this.visible) {
      ids.add(item.id)
      for (const parent of getTagAncestors(item.id, this.known))
        ids.add(parent.id)
    }
    return [...ids]
  }

  path(item: Tag) {
    return [...getTagAncestors(item.id, this.known), item]
      .map((t) => t.name)
      .join(' › ')
  }

  remember(id: number) {
    if (!id || id < 0) return
    const index = this.recent.indexOf(id)
    if (index >= 0) this.recent.splice(index, 1)
    this.recent.unshift(id)
    this.recent.splice(5)
  }

  private add(items: Tag[]) {
    for (const item of items) this.known.set(item.id, item)
    this.setItems([...this.known.values()])
  }

  created(item: Tag) {
    this.add([item])
    this.remember(item.id)
    this.branches.clear()
    this.searchResults = null
  }

  retry() {
    if (this.countError()) {
      this.changed.next(this.visibleIds)
    } else {
      this.load(this.retryAppend)
    }
  }

  closeSearch() {
    if (!this.searching) return
    this.request?.unsubscribe()
    this.term = ''
    this.searchResults = null
    this.retryAppend = false
    const branch = this.branches.get(this.parent)
    this.page.set(branch ?? null)
    this.state.set(branch ? 'ready' : 'idle')
  }

  resolve(ids: number[]) {
    const missing = ids.filter(
      (id) => !this.known.has(id) && !this.resolving.has(id)
    )
    if (!missing.length) return
    missing.forEach((id) => this.resolving.add(id))
    this.service
      .resolveOptions(missing)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (items) => {
          this.add(items)
          missing.forEach((id) => this.resolving.delete(id))
          if (this.page()) this.changed.next(this.visibleIds)
        },
        error: () => {
          missing.forEach((id) => this.resolving.delete(id))
          this.state.set('error')
        },
      })
  }

  get visible(): Tag[] {
    const page = this.page()
    if (!page) return []
    const ids =
      this.searching || this.parent != null
        ? page.ids
        : [...new Set([...this.selected(), ...this.recent, ...page.ids])]
    return ids.map((id) => this.known.get(id)).filter(Boolean)
  }

  private display(page: Branch, append: boolean) {
    this.page.set(page)
    this.state.set('ready')
    if (!append) this.restore.next(page.offset)
    this.changed.next(this.visibleIds)
  }

  load(append = false, debounce = false) {
    if (this.state() === 'loading') return
    const page = this.searching
      ? this.searchResults
      : this.branches.get(this.parent)
    if (!append && page && this.state() !== 'error') {
      if (this.page() !== page) this.display(page, false)
      return
    }
    if (append && !page?.next) return
    const query: OptionQuery = this.searching
      ? { q: this.term }
      : this.parent != null
        ? { parent: this.parent }
        : {}
    if (append) query.cursor = page.next
    this.state.set('loading')
    const request = () => this.service.options(query)
    const source = debounce ? timer(200).pipe(switchMap(request)) : request()
    this.request = source.pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: (result) => {
        this.add([...(result.ancestors ?? []), ...result.results])
        const next: Branch = {
          ids: [
            ...(append ? page.ids : []),
            ...result.results.map((t) => t.id),
          ],
          next: result.next_cursor,
          offset: page?.offset ?? 0,
        }
        if (this.searching) this.searchResults = next
        else this.branches.set(this.parent, next)
        this.display(next, append)
      },
      error: () => {
        this.retryAppend = append
        this.state.set('error')
      },
    })
  }

  navigate(term: string, parent: number, offset: number) {
    term = term.trim()
    if (this.term === term && parent === this.parent) return
    if (this.page()) this.page().offset = offset
    this.request?.unsubscribe()
    this.retryAppend = false
    this.term = term
    this.parent = parent
    this.searchResults = null
    this.page.set(null)
    this.state.set('idle')
    this.load(false, !!term)
  }
}
