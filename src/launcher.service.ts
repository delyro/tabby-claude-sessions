import { Injectable, NgZone } from '@angular/core'
import { BehaviorSubject, Observable } from 'rxjs'
import { AppService, BaseTabComponent, ConfigService, NotificationsService, ProfilesService } from 'tabby-core'
import * as crypto from 'crypto'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'

import { claudeArgs, editorScript, LaunchSpec, PermissionMode, shellScript } from './command'
import { SESSION_ID_RE } from './parser'
import { ClaudeSessionsService, SessionView } from './sessions.service'
import { ClaudeStatusService } from './status.service'
import { LiveState, SessionLive } from './hooks'
import { sessionColorCss } from './colors'

export interface Launch {
    id: string
    tab: BaseTabComponent
    /** Session id known at launch time (resume/new/fork); `--continue` learns it from hooks. */
    sessionId: string | null
    startedAt: number
}

export interface NewSessionOptions {
    cwd: string
    /** Start in a new Claude worktree of this repository: '' lets Claude name it. */
    worktree?: string
    prompt?: string
    model?: string
    permissionMode?: PermissionMode
}

/** Ships with macOS. */
const SYSTEM_VIM = '/usr/bin/vim'

@Injectable({ providedIn: 'root' })
export class ClaudeLauncherService {
    private launches = new BehaviorSubject<Map<string, Launch>>(new Map())

    get launches$ (): Observable<Map<string, Launch>> { return this.launches }

    constructor (
        private app: AppService,
        private profiles: ProfilesService,
        private config: ConfigService,
        private notifications: NotificationsService,
        private sessions: ClaudeSessionsService,
        private status: ClaudeStatusService,
        private zone: NgZone,
    ) {
        // A session waiting for you marks its Tabby tab, so it stands out among the other tabs.
        this.status.live$.subscribe(live => {
            this.updateIcons(live)
            // After this emission reaches every subscriber, so none sees the states out of order.
            setTimeout(() => this.seeVisible(live))
        })
        // Coming back to Tabby with a finished session's tab in front is looking at it too.
        window.addEventListener('focus', () => this.zone.run(() => this.seeVisible(this.status.liveMap)))
        // Tabs Tabby restores after a restart run Claude again; take them over instead of losing track.
        this.app.tabsChanged$.subscribe(() => this.adoptRestoredTabs())
        this.app.ready$.subscribe(() => this.adoptRestoredTabs())
        // Tabby adds a restored tab first and puts its terminal inside a moment later, with no event for
        // that step; until a tab is adopted its session looks idle or busy elsewhere. Look often while
        // Tabby is starting up.
        this.adoptRestoredTabs()
        const startup = setInterval(() => this.adoptRestoredTabs(), 50)
        setTimeout(() => clearInterval(startup), 10_000)
    }

    /**
     * A turn that ends in the tab in front of you is seen already: it gets no "finished" mark and no
     * bold title. A split counts as in front when it is the selected tab.
     */
    private seeVisible (live: Map<string, SessionLive>): void {
        const active = this.app.activeTab
        if (!active || !document.hasFocus()) {
            return
        }
        for (const s of live.values()) {
            if (!s.unseen || s.state !== 'done') {
                continue
            }
            const tab = this.launchFor(s.sessionId)?.tab
            if (tab && (tab === active || this.app.getParentTab(tab) === active)) {
                this.zone.run(() => this.status.markSeen(s.sessionId))
            }
        }
    }

    private updateIcons (live: Map<string, SessionLive>): void {
        const byLaunch = new Map<string, LiveState>()
        const bySession = new Map<string, LiveState>()
        for (const s of live.values()) {
            if (s.launchId) {
                byLaunch.set(s.launchId, s.state)
            }
            bySession.set(s.sessionId, s.state)
        }
        for (const launch of this.launches.value.values()) {
            const state = byLaunch.get(launch.id) ?? (launch.sessionId ? bySession.get(launch.sessionId) : undefined)
            const icon = state === 'needs-input' ? 'fas fa-circle-exclamation' : 'fas fa-asterisk'
            if (launch.tab.icon !== icon) {
                launch.tab.icon = icon
            }
        }
    }

    /**
     * Registers terminal tabs that run a launch of ours but are not tracked: Tabby restores them
     * after a restart with the same profile, including TABBY_CLAUDE_LAUNCH and the session id.
     */
    private adoptRestoredTabs (): void {
        const known = new Set([...this.launches.value.values()].map(l => l.tab))
        let map: Map<string, Launch> | null = null
        for (const top of this.app.tabs) {
            const children: BaseTabComponent[] = typeof (top as any).getAllTabs === 'function' ? (top as any).getAllTabs() : [top]
            for (const tab of children) {
                const options = (tab as any).profile?.options
                const launchId = options?.env?.TABBY_CLAUDE_LAUNCH
                if (known.has(tab) || typeof launchId !== 'string' || !/^[0-9a-f]{16}$/.test(launchId) || this.launches.value.has(launchId)) {
                    continue
                }
                const script = Array.isArray(options?.args) ? options.args.join(' ') : ''
                const m = /--(?:session-id|resume) '?([0-9a-f-]{36})/.exec(script.replace(/--resume '?[0-9a-f-]{36}'? --fork-session/, ''))
                const sessionId = m && SESSION_ID_RE.test(m[1]) ? m[1] : null
                map ??= new Map(this.launches.value)
                map.set(launchId, { id: launchId, tab, sessionId, startedAt: Date.now() })
                this.track(launchId, tab, sessionId)
            }
        }
        if (map) {
            // The restored Claude processes report through the hook spool; read it as for a fresh launch.
            if (this.settings.trackStatus) {
                try {
                    this.status.ensureStarted()
                } catch { /* states fall back to the transcript */ }
            }
            this.launches.next(map)
            for (const session of this.sessions.current) {
                if (session.meta.color) {
                    this.applyColor(session)
                }
            }
        }
    }

    private get settings (): any {
        return this.config.store.claudeSessions
    }

    private get shell (): string {
        return (this.settings.shell ?? '').trim() || process.env.SHELL || '/bin/zsh'
    }

    /** The Tabby launch currently running a session, if any. */
    launchFor (sessionId: string): Launch | null {
        const liveLaunch = this.status.liveMap.get(sessionId)?.launchId
        for (const launch of this.launches.value.values()) {
            if (launch.id === liveLaunch || launch.sessionId === sessionId) {
                return launch
            }
        }
        return null
    }

    isOpen (sessionId: string): boolean {
        return !!this.launchFor(sessionId)
    }

    resume (session: SessionView): void {
        if (this.settings.focusOpenTab && this.focus(session.id)) {
            return
        }
        // A worktree Claude already removed: resume from its repository, asking for the worktree by name.
        const wt = session.worktree
        if (wt && !wt.exists && fs.existsSync(wt.root)) {
            void this.launch({ mode: 'resume', sessionId: session.id, worktree: wt.name }, wt.root, session.title, session.tone, session.id, this.colorOf(session))
            return
        }
        void this.launch({ mode: 'resume', sessionId: session.id }, session.cwd, session.title, session.tone, session.id, this.colorOf(session))
    }

    fork (session: SessionView): void {
        const newSessionId = crypto.randomUUID()
        void this.launch({ mode: 'fork', sessionId: session.id, newSessionId }, session.cwd, `${session.title} (fork)`, session.tone, newSessionId, this.colorOf(session))
    }

    private fileTabs = new Map<string, BaseTabComponent>()

    /** Opens a file in a terminal tab with the configured editor (`vim -R` by default), or switches to it. */
    async openFile (file: string): Promise<void> {
        const existing = this.fileTabs.get(file)
        if (existing) {
            const split = this.app.getParentTab(existing)
            this.app.selectTab(split ?? existing)
            split?.focus(existing)
            return
        }
        // The stock vim starts without a shell, so a broken shell profile cannot keep a file from opening.
        const custom = (this.settings.outputCommand ?? '').trim()
        const vim = fs.existsSync(SYSTEM_VIM) ? SYSTEM_VIM : 'vim'
        const tab = await this.profiles.openNewTabForProfile({
            type: 'local',
            name: path.basename(file),
            icon: 'fas fa-file-lines',
            options: {
                command: custom ? this.shell : vim,
                args: custom ? ['-l', '-i', '-c', editorScript(custom, file)] : ['-R', '-c', 'syntax on', '--', file],
                cwd: fs.existsSync(path.dirname(file)) ? path.dirname(file) : os.homedir(),
                pauseAfterExit: false,
            },
        } as any)
        if (tab) {
            this.fileTabs.set(file, tab)
            tab.destroyed$.subscribe(() => this.fileTabs.delete(file))
        }
    }

    /** Closes the Tabby tab running this session; Tabby asks first if Claude is still running. */
    async close (sessionId: string): Promise<boolean> {
        const launch = this.launchFor(sessionId)
        if (!launch) {
            return false
        }
        await this.app.closeTab(launch.tab, true)
        return true
    }

    /** Repaints the header of the session's open tab after its colour changed. */
    applyColor (session: SessionView): void {
        // No colour chosen (None) clears the header to Tabby's default.
        const color = this.colorOf(session) ?? null
        for (const tab of this.sessionTabs(session.id)) {
            // Tabby draws the tab header from the split container that holds the terminal.
            tab.color = color
            const parent = this.app.getParentTab(tab)
            if (parent) {
                parent.color = color
            }
        }
    }

    /**
     * Terminal tabs running this session: the one this plugin launched, or, for tabs Tabby
     * restored after a restart, any terminal whose command names the session id.
     */
    private sessionTabs (sessionId: string): BaseTabComponent[] {
        const launch = this.launchFor(sessionId)
        if (launch) {
            return [launch.tab]
        }
        const found: BaseTabComponent[] = []
        for (const top of this.app.tabs) {
            const children: BaseTabComponent[] = typeof (top as any).getAllTabs === 'function' ? (top as any).getAllTabs() : [top]
            for (const tab of children) {
                const options = (tab as any).profile?.options
                const command = [options?.command, ...Array.isArray(options?.args) ? options.args : []].join(' ')
                if (command.includes(sessionId)) {
                    found.push(tab)
                }
            }
        }
        return found
    }

    private colorOf (session: SessionView): string | undefined {
        return sessionColorCss(this.config.store, session.meta.color) ?? undefined
    }

    continueLatest (cwd: string, tone: string, name: string): void {
        void this.launch({ mode: 'continue' }, cwd, name, tone, null)
    }

    startNew (options: NewSessionOptions, tone: string): void {
        const newSessionId = crypto.randomUUID()
        const title = options.prompt?.trim().split('\n')[0].slice(0, 80) || 'New session'
        void this.launch({
            mode: 'new',
            newSessionId,
            prompt: options.prompt,
            model: options.model ?? this.settings.model,
            permissionMode: options.permissionMode ?? this.settings.permissionMode,
            worktree: options.worktree,
        }, options.cwd, options.worktree !== undefined ? `${title} (worktree)` : title, tone, newSessionId).then(ok => {
            if (ok) {
                this.sessions.addPending({ id: newSessionId, cwd: options.cwd, title, startedAt: Date.now() })
            }
        })
    }

    /** Selects the Tabby tab already running this session. */
    focus (sessionId: string): boolean {
        const launch = this.launchFor(sessionId)
        if (!launch) {
            return false
        }
        const split = this.app.getParentTab(launch.tab)
        this.app.selectTab(split ?? launch.tab)
        split?.focus(launch.tab)
        this.status.markSeen(sessionId)
        return true
    }

    private async launch (spec: LaunchSpec, cwd: string | null, title: string, tone: string, sessionId: string | null, color?: string): Promise<boolean> {
        let workingDir = cwd
        if (workingDir && !fs.existsSync(workingDir)) {
            this.notifications.error('Project folder not found', `${workingDir} no longer exists. The session opens in your home folder.`)
            workingDir = os.homedir()
        }

        const launchId = crypto.randomBytes(8).toString('hex')
        let script: string
        try {
            let settingsFile: string | undefined
            if (this.settings.trackStatus) {
                try {
                    settingsFile = this.status.ensureStarted()
                } catch {
                    settingsFile = undefined
                }
            }
            const args = claudeArgs({ ...spec, model: spec.model || undefined, settingsFile }, this.settings.extraArgs ?? '')
            script = shellScript(this.settings.claudePath, args, this.shell, !!this.settings.keepShellAfterExit)
        } catch (error: any) {
            this.notifications.error('Could not start Claude', String(error?.message ?? error))
            return false
        }

        const tab = await this.profiles.openNewTabForProfile({
            type: 'local',
            name: title,
            icon: 'fas fa-asterisk',
            color,
            options: {
                command: this.shell,
                args: ['-l', '-i', '-c', script],
                cwd: workingDir ?? os.homedir(),
                env: { TABBY_CLAUDE_LAUNCH: launchId },
                pauseAfterExit: false,
            },
        } as any)

        if (!tab) {
            return false
        }
        const map = new Map(this.launches.value)
        map.set(launchId, { id: launchId, tab, sessionId, startedAt: Date.now() })
        this.launches.next(map)
        this.track(launchId, tab, sessionId)
        return true
    }

    private track (launchId: string, tab: BaseTabComponent, sessionId: string | null): void {
        tab.destroyed$.subscribe(() => this.zone.run(() => {
            const next = new Map(this.launches.value)
            next.delete(launchId)
            this.launches.next(next)
            this.status.launchClosed(launchId)
            if (sessionId) {
                this.sessions.removePending(sessionId)
            }
            this.sessions.scheduleRefresh(300)
        }))
        tab.focused$.subscribe(() => {
            const id = sessionId ?? [...this.status.liveMap.values()].find(s => s.launchId === launchId)?.sessionId
            if (id) {
                this.zone.run(() => this.status.markSeen(id))
            }
        })
    }
}
