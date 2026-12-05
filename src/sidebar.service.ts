import { ApplicationRef, ComponentFactoryResolver, ComponentRef, Injectable, Injector } from '@angular/core'
import { AppService, ConfigService } from 'tabby-core'

import { ClaudeSidebarComponent } from './components/sidebar.component'

/**
 * Tabby has no sidebar extension point, so the panel is mounted as a flex sibling
 * of the main content area inside the app window and kept there.
 */
@Injectable({ providedIn: 'root' })
export class ClaudeSidebarService {
    private ref: ComponentRef<ClaudeSidebarComponent> | null = null

    constructor (
        private app: AppService,
        private config: ConfigService,
        private resolver: ComponentFactoryResolver,
        private injector: Injector,
        private appRef: ApplicationRef,
    ) {
        this.app.ready$.subscribe(() => this.sync())
        this.config.changed$.subscribe(() => this.sync())
        setTimeout(() => this.sync(), 1000)
    }

    get visible (): boolean {
        return !!this.config.store.claudeSessions?.sidebarVisible
    }

    toggle (): void {
        this.config.store.claudeSessions.sidebarVisible = !this.visible
        void this.config.save()
    }

    show (): void {
        if (!this.visible) {
            this.toggle()
        }
    }

    private sync (): void {
        const windowEl = document.querySelector('app-root .window')
        if (!this.visible) {
            this.unmount()
            return
        }
        if (!windowEl) {
            setTimeout(() => this.sync(), 500)
            return
        }
        if (!this.ref) {
            const host = document.createElement('claude-sessions-sidebar')
            this.ref = this.resolver.resolveComponentFactory(ClaudeSidebarComponent).create(this.injector, [], host)
            this.appRef.attachView(this.ref.hostView)
        }
        const host = this.ref.location.nativeElement as HTMLElement
        const settings = this.config.store.claudeSessions
        const left = settings.sidebarSide === 'left'
        host.classList.toggle('side-left', left)
        host.style.width = `${Math.max(200, Math.min(480, Number(settings.sidebarWidth) || 240))}px`
        const content = windowEl.querySelector(':scope > .content')
        if (left) {
            if (windowEl.firstElementChild !== host) {
                windowEl.insertBefore(host, windowEl.firstElementChild)
            }
        } else if (host.parentElement !== windowEl || host.previousElementSibling !== content && content) {
            windowEl.appendChild(host)
        }
    }

    private unmount (): void {
        if (this.ref) {
            this.appRef.detachView(this.ref.hostView)
            this.ref.destroy()
            ;(this.ref.location.nativeElement as HTMLElement).remove()
            this.ref = null
        }
    }
}
