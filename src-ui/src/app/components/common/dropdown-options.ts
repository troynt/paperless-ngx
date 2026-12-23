import { DestroyRef, inject, signal } from '@angular/core'
import { takeUntilDestroyed } from '@angular/core/rxjs-interop'
import { Observable } from 'rxjs'

/** Load a menu's options once, sharing pending work across repeated opens. */
export class DropdownOptions<T> {
  private readonly destroyRef = inject(DestroyRef)
  readonly state = signal<'idle' | 'loading' | 'ready' | 'error'>('idle')

  constructor(
    private readonly request: () => Observable<T[]>,
    private readonly setItems: (items: T[]) => void
  ) {}

  load() {
    if (this.state() === 'loading' || this.state() === 'ready') return
    this.state.set('loading')
    this.request()
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (items) => {
          this.setItems(items)
          this.state.set('ready')
        },
        error: () => this.state.set('error'),
      })
  }
}
