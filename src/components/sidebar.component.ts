import { ChangeDetectionStrategy, ChangeDetectorRef, Component, ElementRef, NgZone, ViewChild } from '@angular/core'
import { AppService, ConfigService, MenuItemOptions, NotificationsService, PlatformService } from 'tabby-core'
import { SettingsTabComponent } from 'tabby-settings'
import { Subscription } from 'rxjs'

import { ClaudeSessionsService, Project, SessionView, UsageTotals } from '../sessions.service'
import { ClaudeLauncherService } from '../launcher.service'
import { ClaudeStatusService, RateLimits } from '../status.service'
import { RateWindow, SessionLive, StatusSnapshot } from '../hooks'
import { SessionUsage, totalCost } from '../usage'
import { claudeArgs, shellQuote } from '../command'
import { compactNumber, duration, modelLabel, modelTag, relativeTime, shortModel, tildify, timeGroup, TimeGroup } from '../format'
import { AgentCall, contextBreakdown, ContextPartKey, OutputFile, PlanStatus, PlanTask, reportParts, SessionInsights } from '../insights'
import { AgentBase, AgentRow, AgentRun, mergeAgents } from '../agents'
import { AgentDetail } from '../agentDetail'
import { ClaudeAgentTabComponent } from './agentTab.component'
import { isGitCheckout } from '../worktree'
import { SESSION_COLORS, sessionColorCss } from '../colors'
import { stateDir } from '../state'
import { applyOrder } from '../order'
import { GitContext, GitFile, GitMissing, isGitMissing } from '../git'
import { DockSection, visibleDock } from '../dock'
import { FileList, fileRows, FileRows } from '../files'
import { Sortable, SORT_GLIDE_MS } from './sortable'
import * as fs from 'fs'
import * as path from 'path'
import { SIDEBAR_TEMPLATE } from './sidebar.template'
import { SIDEBAR_STYLES } from './sidebar.styles'

/** What the sidebar shows for a session; `elsewhere-*` come from transcript heuristics. */
export type ViewState = 'starting' | 'working' | 'needs-input' | 'done' | 'open' | 'elsewhere-working' | 'elsewhere-waiting' | null

type GroupBy = 'date' | 'project' | 'color' | 'none'

interface Group {
    key: string
    kind: 'now' | 'pinned' | 'label' | 'project' | 'date' | 'color' | 'all' | 'archived'
    label: string
    tone: string | null
    /** The session colour a colour group stands for, as CSS; null for No color. */
    swatch?: string | null
    cwd: string | null
    sessions: SessionView[]
    /** Every session id of the group in display order, including those behind "Show more". */
    ids: string[]
    total: number
    more: number
    collapsed: boolean
    /** Most urgent state in the group, shown on its header while collapsed. */
    state: ViewState
}
type EditKind = 'title' | 'label' | 'group'
interface ContextRow { key: ContextPartKey | 'free' | 'used' | 'buffer', label: string, tokens: number, percent: number }
interface ContextView { percent: number, used: number, window: number, rows: ContextRow[], estimated: boolean, source: string | null }
type Section = 'plan' | 'agents' | 'context' | 'mcp' | 'files' | 'outputs' | 'git'
export interface TreeRow {
    kind: 'dir' | 'file'
    key: string
    depth: number
    name: string
    added: number
    removed: number
    files: number
    collapsed: boolean
    output?: OutputFile
}
interface TreeNode { name: string, key: string, dirs: Map<string, TreeNode>, files: OutputFile[] }
interface LimitView {
    short: string
    /** When the window resets, e.g. 18:40 or Mon 09:00. */
    resets: string
    used: number
    left: number
    detail: string
    level: 'ok' | 'warn' | 'critical'
}

/** Sessions shown per group before "Show more". */
const GROUP_PAGE = 6
/** Without grouping nearly every session sits in one list, so it pages later. */
const LIST_PAGE = 25
/** A project idle this long starts folded. */
const STALE_PROJECT = 14 * 86_400_000
const DATE_GROUPS: TimeGroup[] = ['Today', 'Yesterday', 'Previous 7 days', 'Previous 30 days', 'Older']
const STATE_ORDER: ViewState[] = ['needs-input', 'working', 'starting', 'elsewhere-working', 'done', 'open', 'elsewhere-waiting']
/** Above this many files, the outputs tree opens with only its top level expanded. */
const TREE_COMPACT = 20
const CODE_EXTENSIONS = new Set(['ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'py', 'rb', 'go', 'rs', 'java', 'kt', 'swift', 'c', 'h', 'cc', 'cpp', 'hpp', 'cs', 'php', 'html', 'htm', 'css', 'scss', 'less', 'vue', 'svelte', 'sh', 'zsh', 'bash', 'sql', 'lua', 'dart', 'scala', 'ex', 'exs'])
const IMAGE_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'ico'])
const FIVE_HOURS = 5 * 3_600_000
const SEVEN_DAYS = 7 * 86_400_000
/** Heuristics for sessions running outside Tabby, where no hooks report state. */
const ELSEWHERE_WORKING = 20 * 1000
const ELSEWHERE_RECENT = 10 * 60 * 1000
/** An unfinished agent that wrote this recently counts as working; agents wait on long tools quietly. */
const AGENT_ACTIVE = 2 * 60 * 1000


@Component({
    selector: 'claude-sessions-sidebar',
    template: SIDEBAR_TEMPLATE,
    styles: [SIDEBAR_STYLES],
    // Checked only when its data changes, not on every event anywhere in Tabby (mouse moves included).
    changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ClaudeSidebarComponent {
    @ViewChild('titleInput') titleInput?: ElementRef<HTMLInputElement>

    sessions: SessionView[] = []
    projects: Project[] = []
    usage = new Map<string, SessionUsage>()
    live = new Map<string, SessionLive>()
    limits: RateLimits | null = null
    totals: UsageTotals = { today: 0, week: 0, fiveHours: 0, unknownModel: false }
    limitViews: LimitView[] = []

    query = ''
    showArchived = false
    private expandedGroups = new Set<string>()
    groups: Group[] = []
    states = new Map<string, ViewState>()
    archivedCount = 0

    editing: { kind: EditKind, target: string } | null = null
    editValue = ''

    /** The session you picked; without one the panel follows the most recent session. */
    detailId: string | null = null
    /** The session the panel shows now. */
    shownId: string | null = null
    insights: SessionInsights | null = null
    insightsLoading = false
    agentRuns: AgentRun[] | null = null
    sections = new Set<Section>(['plan', 'context'])
    private toggledDirs = new Set<string>()
    private treeCache: { insights: SessionInsights | null, version: number, rows: TreeRow[] } | null = null
    private treeVersion = 0
    readonly sessionColors = SESSION_COLORS
    private insightsSeq = 0

    readonly relativeTime = relativeTime
    readonly compactNumber = compactNumber
    readonly tildify = tildify

    private subs: Subscription[] = []
    private ticker: any

    constructor (
        public config: ConfigService,
        public store: ClaudeSessionsService,
        private launcher: ClaudeLauncherService,
        private status: ClaudeStatusService,
        private platform: PlatformService,
        private notifications: NotificationsService,
        private app: AppService,
        private cdr: ChangeDetectorRef,
        private host: ElementRef<HTMLElement>,
        private zone: NgZone,
    ) { }

    ngOnInit (): void {
        this.store.attach()
        try {
            this.status.ensureStarted()
        } catch { /* spool unavailable: state falls back to heuristics */ }
        this.subs.push(
            this.store.sessions$.subscribe(s => {
                this.sessions = s
                this.rebuild()
                const open = this.detailSession
                if (!open) {
                    this.shownId = null
                    this.insights = null
                } else if (open.id !== this.shownId) {
                    this.show(open)
                } else {
                    this.loadInsights(open)
                }
            }),
            this.store.projects$.subscribe(p => {
                this.projects = p
                this.cdr.markForCheck()
            }),
            // Live context figures from the status line, colour scheme and settings changes.
            this.status.snapshots$.subscribe(() => this.cdr.markForCheck()),
            this.config.changed$.subscribe(() => {
                // A section turned back on in settings fills in straight away.
                const shown = this.detailSession
                if (shown) {
                    this.loadInsights(shown)
                }
                this.cdr.markForCheck()
            }),
            this.store.usage$.subscribe(u => {
                this.usage = u
                this.totals = this.store.totals()
                this.cdr.markForCheck()
            }),
            this.status.live$.subscribe(l => {
                this.live = l
                this.rebuild()
            }),
            this.status.limits$.subscribe(l => {
                this.limits = l
                this.limitViews = this.buildLimits()
                this.cdr.markForCheck()
            }),
            this.launcher.launches$.subscribe(() => this.rebuild()),
        )
        // Timers, relative times and the heuristic states age without new data.
        this.ticker = setInterval(() => this.zone.run(() => {
            this.limitViews = this.buildLimits()
            this.totals = this.store.totals()
            this.rebuild()
            // Relative dates and running times move on even when no data changed.
            this.cdr.markForCheck()
        }), 15 * 1000)
    }

    ngOnDestroy (): void {
        this.subs.forEach(s => s.unsubscribe())
        clearInterval(this.ticker)
        this.store.detach()
    }

    /** Wraps a native menu callback: back into Angular's zone, then redraw. */
    private readonly menuAction = (fn: () => void) => () => this.zone.run(() => {
        fn()
        this.cdr.markForCheck()
    })

    // ---------- state ----------

    viewState (s: SessionView): ViewState {
        const live = this.live.get(s.id)
        if (live && live.state !== 'ended') {
            // Subagents still working keep the session busy after its own turn ended.
            if (live.agents?.length && (live.state === 'done' || live.state === 'starting')) {
                return 'working'
            }
            // Green only until you look: a finished turn you have seen is just a session ready for you.
            if (live.state === 'done' && !live.unseen) {
                return this.launcher.isOpen(s.id) ? 'open' : null
            }
            return live.state === 'starting' ? (this.launcher.isOpen(s.id) ? 'open' : 'starting') : live.state
        }
        if (s.agentActiveAt && Date.now() - s.agentActiveAt < AGENT_ACTIVE) {
            return this.launcher.isOpen(s.id) ? 'working' : 'elsewhere-working'
        }
        if (this.launcher.isOpen(s.id)) {
            return s.placeholder ? 'starting' : 'open'
        }
        const age = Date.now() - s.updatedAt
        if (!s.placeholder && age < ELSEWHERE_RECENT) {
            if (age < ELSEWHERE_WORKING && s.tailState !== 'done') {
                return 'elsewhere-working'
            }
            return s.tailState === 'done' ? null : 'elsewhere-waiting'
        }
        return null
    }

    stateLabel (s: SessionView): string {
        const live = this.live.get(s.id)
        switch (this.viewState(s)) {
            case 'needs-input': return live?.reason ?? 'Waiting for you'
            case 'working': return 'Working'
            case 'done': return 'Finished'
            case 'starting': return 'Starting'
            case 'open': return 'Ready for a message'
            case 'elsewhere-working': return 'Working in another terminal'
            case 'elsewhere-waiting': return 'Open in another terminal'
            default: return ''
        }
    }

    isUnseen (s: SessionView): boolean {
        return !!this.live.get(s.id)?.unseen
    }

    // ---------- list ----------

    get showUsage (): boolean {
        return !!this.config.store.claudeSessions.showUsage
    }

    /** Estimated cost at API list prices; off for anyone on a plan where the figures mean nothing. */
    get showCost (): boolean {
        return this.config.store.claudeSessions.showCost !== false
    }

    /**
     * Idle sessions by when they were last used (the default), by project with your own groups, or
     * not at all: one list in the order you drag it into, with your own groups.
     */
    get groupBy (): GroupBy {
        const v = this.config.store.claudeSessions.groupBy
        return v === 'project' || v === 'color' || v === 'none' ? v : 'date'
    }

    setGroupBy (value: GroupBy): void {
        this.config.store.claudeSessions.groupBy = value
        void this.config.save()
        this.rebuild()
    }

    rebuild (): void {
        // Rows being dragged must stay put; the list catches up once the drop has settled.
        if (this.sorter) {
            return
        }
        const q = this.query.trim().toLowerCase()
        this.states = new Map(this.sessions.map(s => [s.id, this.viewState(s)] as const))
        const byDate = this.groupBy === 'date'
        // Without grouping, sessions keep the place you gave them: nothing jumps to Now or by state.
        const manual = this.groupBy === 'none'
        const byColor = this.groupBy === 'color'
        const matches = (s: SessionView): boolean => !q || [s.title, s.firstPrompt, s.lastPrompt, s.cwd, s.gitBranch, s.projectName, s.meta.label]
            .some(v => v?.toLowerCase().includes(q))

        const byKey = new Map<string, Group>()
        const add = (key: string, kind: Group['kind'], label: string, s: SessionView): void => {
            let g = byKey.get(key)
            if (!g) {
                g = { key, kind, label, tone: kind === 'project' ? s.tone : null, cwd: kind === 'project' ? s.cwd : null, sessions: [], ids: [], total: 0, more: 0, collapsed: false, state: null }
                byKey.set(key, g)
            }
            g.sessions.push(s)
        }
        let archived = 0
        for (const s of this.sessions) {
            if (!matches(s)) {
                continue
            }
            const active = !!this.states.get(s.id)
            if (s.meta.archived && !active) {
                archived++
                if (this.showArchived || q) {
                    add('archived', 'archived', 'Archived', s)
                }
            } else if (active && !manual) {
                // Whatever is running, waiting or open sits together on top, whichever project it is in.
                add('now', 'now', 'Now', s)
            } else if (s.meta.pinned) {
                add('pinned', 'pinned', 'Pinned', s)
            } else if (byColor) {
                const color = SESSION_COLORS.find(c => c.key === s.meta.color)
                add(`color:${color?.key ?? 'none'}`, 'color', color?.label ?? 'No color', s)
            } else if (byDate) {
                const when = timeGroup(s.updatedAt)
                add(`date:${when}`, 'date', when, s)
            } else if (s.meta.label) {
                add(`label:${s.meta.label}`, 'label', s.meta.label, s)
            } else if (manual) {
                add('all', 'all', 'Sessions', s)
            } else {
                add(`project:${s.projectKey}`, 'project', s.projectName, s)
            }
        }
        this.archivedCount = archived

        const rank = (s: SessionView): number => {
            const i = STATE_ORDER.indexOf(this.states.get(s.id) ?? null)
            return i < 0 ? STATE_ORDER.length : i
        }
        const kindOrder: Group['kind'][] = ['now', 'pinned', 'label', 'all', 'project', 'date', 'color', 'archived']
        const latest = (g: Group): number => Math.max(...g.sessions.map(s => s.updatedAt))
        const groups = [...byKey.values()]
        for (const g of groups) {
            if (g.kind === 'color') {
                g.swatch = this.colorCss(g.key.slice('color:'.length))
            }
            g.sessions.sort((a, b) => (manual ? 0 : rank(a) - rank(b)) || b.updatedAt - a.updatedAt)
            if (sortable(g)) {
                g.sessions = applyOrder(g.sessions, s => s.id, this.store.sessionOrder(g.key))
            }
            g.ids = g.sessions.map(s => s.id)
            g.total = g.sessions.length
            g.state = g.sessions.map(s => this.states.get(s.id) ?? null).sort((a, b) => STATE_ORDER.indexOf(a) - STATE_ORDER.indexOf(b)).find(st => st) ?? null
            g.collapsed = !q && this.store.isCollapsed(g.key, g.kind === 'project' && Date.now() - latest(g) > STALE_PROJECT)
            // Now lists everything that is active; the rest pages after a few rows.
            if (!q && g.kind !== 'now' && !this.expandedGroups.has(g.key)) {
                // Running sessions always stay visible, however long the group is.
                const limit = Math.max(g.kind === 'all' ? LIST_PAGE : GROUP_PAGE, g.sessions.filter(s => this.states.get(s.id)).length)
                g.more = Math.max(0, g.sessions.length - limit)
                g.sessions = g.sessions.slice(0, limit)
            }
        }
        groups.sort((a, b) => kindOrder.indexOf(a.kind) - kindOrder.indexOf(b.kind) || latest(b) - latest(a))
        // Now and Pinned stay on top and Archived at the bottom; projects and groups follow your order,
        // dates their calendar.
        const movable = applyOrder(groups.filter(isMovable), g => g.key, this.store.groupOrder())
        const dates = groups.filter(g => g.kind === 'date').sort((a, b) => DATE_GROUPS.indexOf(a.label as TimeGroup) - DATE_GROUPS.indexOf(b.label as TimeGroup))
        // Colours in the palette's order, sessions without one last.
        const colorRank = (g: Group): number => {
            const i = SESSION_COLORS.findIndex(c => `color:${c.key}` === g.key)
            return i < 0 ? SESSION_COLORS.length : i
        }
        const colors = groups.filter(g => g.kind === 'color').sort((a, b) => colorRank(a) - colorRank(b))
        this.groups = [...groups.filter(g => g.kind === 'now' || g.kind === 'pinned'), ...movable, ...dates, ...colors, ...groups.filter(g => g.kind === 'archived')]
        this.cdr.markForCheck()
    }

    // ---------- drag and drop ----------

    /** A press that may turn into a drag once the pointer moves a few pixels. */
    private press: { kind: 'group' | 'session', key: string, group: string, x: number, y: number } | null = null
    private sorter: { sortable: Sortable, kind: 'group' | 'session', group: string } | null = null
    /** Swallows the click that follows a drag, so dropping a row does not also select it. */
    private swallowClick = false

    pointerDown (event: PointerEvent, kind: 'group' | 'session', key: string, group: string): void {
        if (event.button !== 0 || this.editing || this.query.trim() || this.sorter) {
            return
        }
        if (kind === 'group' && !this.groups.find(g => g.key === key && isMovable(g))) {
            return
        }
        // Now is ordered by urgency and dates by time: their sessions do not drag.
        if (kind === 'session' && !this.groups.find(g => g.key === group && sortable(g))) {
            return
        }
        this.press = { kind, key, group, x: event.clientX, y: event.clientY }
        const move = (e: PointerEvent): void => this.pointerMove(e)
        const up = (e: PointerEvent): void => {
            document.removeEventListener('pointermove', move)
            document.removeEventListener('pointerup', up)
            document.removeEventListener('pointercancel', up)
            document.removeEventListener('keydown', esc)
            this.press = null
            this.sorter?.sortable.end(e.type === 'pointerup')
        }
        const esc = (e: KeyboardEvent): void => {
            if (e.key === 'Escape' && this.sorter) {
                e.preventDefault()
                this.sorter.sortable.end(false)
            }
        }
        // Outside Angular: pointer moves must not run change detection on every frame.
        this.zone.runOutsideAngular(() => {
            document.addEventListener('pointermove', move)
            document.addEventListener('pointerup', up)
            document.addEventListener('pointercancel', up)
            document.addEventListener('keydown', esc)
        })
    }

    private pointerMove (event: PointerEvent): void {
        if (this.sorter) {
            this.sorter.sortable.move(event.clientY)
            return
        }
        const p = this.press
        if (!p || Math.abs(event.clientX - p.x) + Math.abs(event.clientY - p.y) < 4) {
            return
        }
        this.press = null
        const list = this.host.nativeElement.querySelector<HTMLElement>('.list')
        if (!list) {
            return
        }
        const selector = p.kind === 'group' ? '.gblock[data-movable]' : `.entry[data-group="${CSS.escape(p.group)}"]`
        const elements = Array.from(list.querySelectorAll<HTMLElement>(selector))
        const keys = elements.map(el => el.dataset.key!)
        const dragged = keys.indexOf(p.key)
        if (dragged < 0 || elements.length < 2) {
            return
        }
        window.getSelection()?.removeAllRanges()
        this.swallowClick = true
        const block = elements[dragged]
        this.sorter = {
            kind: p.kind,
            group: p.group,
            sortable: new Sortable({
                list,
                elements,
                keys,
                dragged,
                clientY: p.y,
                fold: p.kind === 'group' ? () => block.classList.add('folded') : undefined,
                done: order => this.zone.run(() => this.sorted(order, block)),
            }),
        }
        this.sorter.sortable.move(event.clientY)
    }

    private sorted (order: string[] | null, block: HTMLElement): void {
        const s = this.sorter
        this.sorter = null
        setTimeout(() => { this.swallowClick = false })
        if (s && order) {
            if (s.kind === 'group') {
                this.store.setGroupOrder(order)
            } else {
                const g = this.groups.find(x => x.key === s.group)
                if (g) {
                    // Sessions behind "Show more" keep their place after the visible ones.
                    const visible = new Set(order)
                    this.store.setSessionOrder(g.key, [...order, ...g.ids.filter(id => !visible.has(id))])
                }
            }
        }
        this.rebuild()
        this.cdr.detectChanges()
        if (block.classList.contains('folded')) {
            this.glide(() => block.classList.remove('folded'))
        }
    }

    /** True once for the click the browser sends after a drag ends on a row. */
    private dragClick (): boolean {
        if (this.swallowClick) {
            this.swallowClick = false
            return true
        }
        return false
    }

    /** Applies a layout change and lets the groups slide from where they were (FLIP). */
    private glide (change: () => void): void {
        const list = this.host.nativeElement.querySelector('.list')
        const rows = (): HTMLElement[] => list ? Array.from(list.querySelectorAll<HTMLElement>('.gblock')) : []
        const before = new Map(rows().map(el => [el.dataset.key!, el.getBoundingClientRect().top]))
        change()
        if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
            return
        }
        for (const el of rows()) {
            const top = before.get(el.dataset.key!)
            const dy = top === undefined ? 0 : top - el.getBoundingClientRect().top
            if (!dy) {
                continue
            }
            el.style.transition = 'none'
            el.style.transform = `translateY(${dy}px)`
            void el.offsetHeight
            el.style.transition = `transform ${SORT_GLIDE_MS}ms cubic-bezier(.2, .8, .2, 1)`
            el.style.transform = ''
            el.addEventListener('transitionend', () => { el.style.transition = '' }, { once: true })
        }
    }

    toggleGroup (g: Group): void {
        if (this.dragClick() || this.editing) {
            return
        }
        this.store.setCollapsed(g.key, !g.collapsed)
        this.rebuild()
    }

    showMore (g: Group): void {
        this.expandedGroups.add(g.key)
        this.rebuild()
    }

    setAllCollapsed (collapsed: boolean): void {
        for (const g of this.groups) {
            this.store.setCollapsed(g.key, collapsed)
        }
        this.rebuild()
    }

    toggleArchived (): void {
        this.showArchived = !this.showArchived
        this.rebuild()
    }

    groupMenu (g: Group, event: MouseEvent): void {
        event.preventDefault()
        const run = this.menuAction
        const items: MenuItemOptions[] = []
        if (g.kind === 'project' && g.cwd) {
            const cwd = g.cwd
            items.push(
                { label: `New session in ${g.label}`, click: run(() => this.newSession(cwd)) },
                { label: 'New session in worktree', enabled: isGitCheckout(cwd), sublabel: 'Its own checkout and branch', click: run(() => this.newWorktreeSession(cwd)) },
                { label: 'Continue latest', click: run(() => this.launcher.continueLatest(cwd, g.tone ?? 'primary', g.label)) },
                { label: 'Show folder', click: run(() => this.platform.showItemInFolder(cwd)) },
                { type: 'separator' },
            )
        }
        if (g.kind === 'label') {
            items.push(
                { label: 'Rename group…', click: run(() => this.startEdit('group', g.key, g.label)) },
                { label: 'Remove group', sublabel: this.groupBy === 'none' ? 'Its sessions go back to the list' : 'Sessions go back to their projects', click: run(() => this.store.renameLabel(g.label, '')) },
                { type: 'separator' },
            )
        }
        if (this.store.sessionOrder(g.key)) {
            items.push({ label: 'Sort sessions by activity', sublabel: 'Forget the order you dragged them into', click: run(() => { this.store.setSessionOrder(g.key, null); this.rebuild() }) })
        }
        if (isMovable(g) && this.store.groupOrder()) {
            items.push({ label: this.groupBy === 'project' ? 'Sort projects by activity' : 'Sort groups by activity', sublabel: 'Forget the order you dragged them into', click: run(() => { this.store.setGroupOrder(null); this.rebuild() }) })
        }
        items.push(
            { type: 'separator' },
            { label: g.collapsed ? 'Expand' : 'Collapse', click: run(() => this.toggleGroup(g)) },
            { label: 'Collapse all', click: run(() => this.setAllCollapsed(true)) },
            { label: 'Expand all', click: run(() => this.setAllCollapsed(false)) },
        )
        this.platform.popupContextMenu(items, event)
    }

    clearQuery (): void {
        this.query = ''
        this.rebuild()
    }

    hint (s: SessionView): string | null {
        return this.states.get(s.id) === 'needs-input' ? (this.live.get(s.id)?.reason ?? 'Waiting').replace(/^Wants to use /, '') : null
    }

    /** Right side of a row: how long an active session has been running, otherwise when it was last used. */
    trail (s: SessionView): string {
        if (this.states.get(s.id)) {
            const started = this.live.get(s.id)?.startedAt ?? this.launcher.launchFor(s.id)?.startedAt ?? this.usage.get(s.id)?.runStartedAt
            if (started) {
                return duration(Math.max(0, Date.now() - started))
            }
        }
        return this.relativeTime(s.updatedAt)
    }

    money (value: number | null): string {
        if (value === null) {
            return ''
        }
        if (value > 0 && value < 0.01) {
            return '<$0.01'
        }
        return `$${value < 100 ? value.toFixed(2) : Math.round(value).toLocaleString()}`
    }

    get spendTooltip (): string {
        return [
            `Last 5 hours: ${this.money(this.totals.fiveHours)}`,
            '',
            'Estimated at Claude API list prices. A Pro or Max subscription is not billed per token.',
            ...this.totals.unknownModel ? ['Some models were priced as Opus 5.5.'] : [],
        ].join('\n')
    }

    /** Built on hover only, so idle rows cost nothing. */
    showTooltip (s: SessionView, event: MouseEvent): void {
        const lines: string[] = [s.title]
        const where = [tildify(s.cwd), s.gitBranch].filter(Boolean).join(' · ')
        if (where) {
            lines.push(where)
        }
        const label = this.stateLabel(s)
        lines.push('')
        if (label) {
            lines.push(label)
        }
        const c = this.context(s)
        if (c) {
            lines.push(`Context ${Math.round(c.percent)}%${c.window ? ` (${compactNumber(c.tokens)} of ${compactNumber(c.window)})` : ''}`)
        }
        const run = this.currentRun(s)
        if (run) {
            lines.push(`${run.label} ${run.value}`)
        }
        const total = this.totalActive(s)
        if (total) {
            lines.push(`Active in total ${total}`)
        }
        const u = this.usage.get(s.id)
        if (u) {
            const tokens = `${compactNumber(u.outputTokens)} out, ${compactNumber(u.inputTokens + u.cacheReadTokens + u.cacheWriteTokens)} in, ${u.requests} requests`
            lines.push(this.showCost ? `Cost ${this.money(totalCost(u))}: ${tokens}` : `Tokens ${tokens}`)
        }
        const model = this.sessionModel(s)
        if (model) {
            lines.push(`Model ${model}`)
        }
        if (s.worktree) {
            lines.push(s.worktree.exists ? `Worktree ${s.worktree.name} (branch ${s.worktree.branch})` : `Worktree ${s.worktree.name}, removed`)
        }
        lines.push(`Updated ${relativeTime(s.updatedAt)}`)
        const prompt = (s.lastPrompt || s.firstPrompt || '').replace(/\s+/g, ' ').trim()
        if (prompt) {
            lines.push('', `> ${prompt.length > 160 ? prompt.slice(0, 159) + '…' : prompt}`)
        }
        ;(event.currentTarget as HTMLElement).title = lines.join('\n')
    }

    snapshot (s: SessionView): StatusSnapshot | null {
        return this.status.snapshotFor(s.id, this.live.get(s.id)?.launchId ?? null)
    }

    /** Context fill: Claude's own figure while running in Tabby, otherwise derived from the transcript. */
    context (s: SessionView): { percent: number, tokens: number, window: number } | null {
        const snap = this.snapshot(s)
        if (snap?.contextUsedPercentage !== null && snap?.contextUsedPercentage !== undefined) {
            return {
                percent: snap.contextUsedPercentage,
                tokens: snap.contextTokens ?? 0,
                window: snap.contextWindowSize ?? 0,
            }
        }
        const u = this.usage.get(s.id)
        const window = this.store.contextWindow(u?.model ?? null) ?? u?.contextWindow
        if (!u?.contextTokens || !window) {
            return null
        }
        return { percent: Math.min(100, u.contextTokens / window * 100), tokens: u.contextTokens, window }
    }

    /** Duration of the current run: since Claude started in Tabby, else the latest stretch of activity. */
    currentRun (s: SessionView): { label: string, value: string } | null {
        const live = this.live.get(s.id)
        const launch = this.launcher.launchFor(s.id)
        const started = live?.startedAt ?? launch?.startedAt ?? null
        if (started && this.viewState(s)) {
            return { label: 'Running for', value: duration(Date.now() - started) }
        }
        const u = this.usage.get(s.id)
        if (u?.runStartedAt && u.lastAt) {
            return { label: 'Last run', value: duration(u.lastAt - u.runStartedAt) }
        }
        return null
    }

    totalActive (s: SessionView): string | null {
        const u = this.usage.get(s.id)
        if (!u?.firstAt || !u.lastAt) {
            return null
        }
        const days = Math.max(1, Math.round((startOfDay(u.lastAt) - startOfDay(u.firstAt)) / 86_400_000) + 1)
        return days > 1 ? `${duration(u.activeMs)} over ${days} days` : duration(u.activeMs)
    }

    usageOf (s: SessionView): SessionUsage | null {
        return this.usage.get(s.id) ?? null
    }

    shortModel (model: string | null | undefined): string {
        return shortModel(model)
    }

    /** The model and effort a session replied with last: "Opus 5.5 · high effort". */
    sessionModel (s: SessionView): string {
        const live = this.snapshot(s)?.modelName
        return [live || shortModel(s.model), s.effort ? `${s.effort} effort` : ''].filter(Boolean).join(' · ')
    }

    /** The row tag: model family and effort, "Opus · high". */
    sessionTag (s: SessionView): string {
        return modelTag(this.snapshot(s)?.modelName || s.model, s.effort)
    }

    agentModelTag (r: AgentRow): string {
        return modelTag(r.model, r.effort)
    }

    // ---------- limits ----------

    private buildLimits (): LimitView[] {
        const now = Date.now()
        const out: LimitView[] = []
        const add = (short: string, name: string, w: RateWindow | null, span: number): void => {
            if (!w || w.resetsAt <= now) {
                return
            }
            const used = Math.max(0, Math.min(100, w.usedPercentage))
            const elapsed = span - (w.resetsAt - now)
            const lines = [`${name}: ${Math.round(used)}% used`, span === FIVE_HOURS ? `Resets at ${timeOfDay(w.resetsAt)}` : `Resets ${weekdayTime(w.resetsAt)}`]
            if (used >= 100) {
                lines.push('Limit reached')
            } else if (elapsed > span * 0.05 && used > 1) {
                // Linear projection from the share of the window already used.
                const runsOut = now + (100 - used) / (used / elapsed)
                lines.push(runsOut < w.resetsAt
                    ? `At this pace, runs out ${span === FIVE_HOURS ? 'at ' + timeOfDay(runsOut) : weekdayTime(runsOut)}`
                    : 'At this pace, lasts until reset')
            }
            out.push({ short, resets: span === FIVE_HOURS ? timeOfDay(w.resetsAt) : weekdayTime(w.resetsAt), used, left: 100 - used, detail: lines.join('\n'), level: used >= 90 ? 'critical' : used >= 75 ? 'warn' : 'ok' })
        }
        add('5-hour', '5-hour limit', this.limits?.fiveHour ?? null, FIVE_HOURS)
        add('Weekly', 'Weekly limit', this.limits?.sevenDay ?? null, SEVEN_DAYS)
        return out
    }


    // ---------- detail ----------

    get detailSession (): SessionView | null {
        return (this.detailId ? this.sessions.find(x => x.id === this.detailId) : undefined)
            ?? this.sessions.find(x => !x.meta.archived) ?? this.sessions[0] ?? null
    }

    /** A click on a session shows its plan, context, MCP and outputs in the panel at the bottom. */
    toggleDetail (s: SessionView): void {
        if (this.dragClick() || this.editing) {
            return
        }
        this.detailId = s.id
        this.status.markSeen(s.id)
        if (s.id !== this.shownId) {
            this.show(s)
        }
    }

    private show (s: SessionView): void {
        this.shownId = s.id
        this.insights = null
        this.agentRuns = null
        this.allAgents = false
        this.openAgentKey = null
        this.agentDetail = null
        this.gitContext = null
        this.gitMissing = null
        this.treeCache = null
        this.toggledDirs.clear()
        this.fileList = null
        this.filesMissing = false
        this.fileQuery = ''
        this.openFileDirs.clear()
        this.fileView = null
        this.loadInsights(s)
        this.cdr.markForCheck()
    }

    toggleSection (section: Section): void {
        this.sections.has(section) ? this.sections.delete(section) : this.sections.add(section)
    }

    gitContext: GitContext | null = null
    /** Why the shown session has no Git details, once that is known. */
    gitMissing: GitMissing['missing'] | null = null
    gitLoading = false
    private gitSeq = 0

    private loadGit (s: SessionView, fresh = false): void {
        const seq = ++this.gitSeq
        this.gitLoading = !this.gitContext
        this.store.git(s, fresh).then(git => {
            if (seq === this.gitSeq && this.shownId === s.id) {
                this.gitContext = isGitMissing(git) ? null : git
                this.gitMissing = isGitMissing(git) ? git.missing : null
            }
        }).finally(() => {
            if (seq === this.gitSeq) {
                this.gitLoading = false
                this.cdr.markForCheck()
            }
        })
    }

    /** Files of the shown session's folder, once read; read when the section is opened, not before. */
    fileList: FileList | null = null
    filesMissing = false
    filesLoading = false
    fileQuery = ''
    private filesSeq = 0
    private filesStamp = { key: '', at: 0 }
    private openFileDirs = new Set<string>()
    private fileVersion = 0
    private fileView: { list: FileList | null, query: string, version: number, rows: FileRows } | null = null

    private loadFiles (s: SessionView, fresh = false): void {
        const seq = ++this.filesSeq
        this.filesStamp = { key: `${s.id}:${s.size}`, at: Date.now() }
        this.filesLoading = !this.fileList
        this.store.files(s, fresh).then(list => {
            if (seq === this.filesSeq && this.shownId === s.id) {
                this.fileList = list
                this.filesMissing = !list
            }
        }).finally(() => {
            if (seq === this.filesSeq) {
                this.filesLoading = false
                this.cdr.markForCheck()
            }
        })
    }

    toggleFiles (s: SessionView): void {
        this.toggleSection('files')
        if (this.sections.has('files')) {
            this.loadFiles(s, true)
        }
    }

    /** Rows of the Files tree for the current filter; rebuilt only when the list, filter or open folders change. */
    fileTree (): FileRows {
        const v = this.fileView
        if (v && v.list === this.fileList && v.query === this.fileQuery && v.version === this.fileVersion) {
            return v.rows
        }
        const rows = fileRows(this.fileList?.files ?? [], this.openFileDirs, this.fileQuery)
        this.fileView = { list: this.fileList, query: this.fileQuery, version: this.fileVersion, rows }
        return rows
    }

    toggleFileDir (key: string): void {
        this.openFileDirs.has(key) ? this.openFileDirs.delete(key) : this.openFileDirs.add(key)
        this.fileVersion++
    }

    clearFileQuery (): void {
        this.fileQuery = ''
    }

    /** A file of the Files tree in the shape the output actions take. */
    private fileOutput (rel: string): OutputFile {
        return { path: path.join(this.fileList!.root, rel), added: 0, removed: 0, created: false, edits: 0, lastAt: Date.now() }
    }

    openFile (rel: string): void {
        this.openOutput(this.fileOutput(rel))
    }

    fileMenu (rel: string, event: MouseEvent): void {
        this.outputMenu(this.fileOutput(rel), event)
    }

    toggleGit (s: SessionView): void {
        this.toggleSection('git')
        if (this.sections.has('git')) {
            this.loadGit(s, true)
        }
    }

    gitTotals (git: GitContext): { added: number, removed: number } {
        return git.files.reduce((t, f) => ({ added: t.added + f.added, removed: t.removed + f.removed }), { added: 0, removed: 0 })
    }

    gitLetter (f: GitFile): string {
        return { modified: 'M', added: 'A', deleted: 'D', renamed: 'R', untracked: 'U', conflict: '!' }[f.change]
    }

    /** File name; an untracked folder ("drafts/") keeps its trailing slash. */
    gitName (f: GitFile): string {
        const folder = f.path.endsWith('/')
        const trimmed = folder ? f.path.slice(0, -1) : f.path
        return (trimmed.split('/').pop() || trimmed) + (folder ? '/' : '')
    }

    gitDir (f: GitFile): string {
        const trimmed = f.path.endsWith('/') ? f.path.slice(0, -1) : f.path
        const i = trimmed.lastIndexOf('/')
        return i > 0 ? trimmed.slice(0, i) : ''
    }

    openGitFile (git: GitContext, f: GitFile): void {
        if (f.change !== 'deleted') {
            this.openOutput({ path: path.join(git.root, f.path), added: f.added, removed: f.removed, created: f.change === 'untracked', edits: 0, lastAt: Date.now() })
        }
    }

    trackByPath (_: number, f: GitFile): string {
        return f.path
    }

    private dockCache: { order: unknown, hidden: unknown, value: DockSection[] } = { order: null, hidden: null, value: [] }

    /** Dock sections to show, in the order chosen in settings. */
    get dockSections (): DockSection[] {
        const { dockOrder: order, dockHidden: hidden } = this.config.store.claudeSessions
        const c = this.dockCache
        if (c.order !== order || c.hidden !== hidden || !c.value.length) {
            this.dockCache = { order, hidden, value: visibleDock(order, hidden) }
        }
        return this.dockCache.value
    }

    /** What the Git section last loaded for: the session and its transcript size, and when. */
    private gitStamp = { key: '', at: 0 }

    private loadInsights (s: SessionView): void {
        const shown = this.dockSections
        // Git follows the shown session's own activity (Claude edits files as it writes the transcript),
        // with a slow refresh for changes made elsewhere.
        const key = `${s.id}:${s.size}`
        if (shown.includes('git') && (key !== this.gitStamp.key || Date.now() - this.gitStamp.at > 30_000)) {
            this.gitStamp = { key, at: Date.now() }
            this.loadGit(s)
        }
        // Files is read only while it is open; it follows the session's activity like Git does.
        if (shown.includes('files') && this.sections.has('files') && (`${s.id}:${s.size}` !== this.filesStamp.key || Date.now() - this.filesStamp.at > 30_000)) {
            this.loadFiles(s)
        }
        if (shown.includes('agents')) {
            this.store.agents(s).then(runs => {
                if (this.shownId === s.id) {
                    this.agentRuns = runs
                    // The open agent follows its transcript: newest output while it runs, its result once
                    // it finishes. Unchanged transcripts come from the store's cache.
                    const open = this.openAgentKey ? runs.find(r => r.id === this.openAgentKey) : null
                    if (open?.transcript) {
                        this.loadAgentDetail(open.id, open.transcript)
                    }
                    this.cdr.markForCheck()
                }
            }).catch(() => null)
        }
        // The transcript is read only for the sections that show what it holds.
        if (!shown.some(x => x !== 'git' && x !== 'files')) {
            return
        }
        const seq = ++this.insightsSeq
        this.insightsLoading = !this.insights
        this.store.insights(s).then(insights => {
            if (seq === this.insightsSeq && this.shownId === s.id) {
                this.insights = insights
            }
        }).catch(() => null).finally(() => {
            if (seq === this.insightsSeq) {
                this.insightsLoading = false
                this.cdr.markForCheck()
            }
        })
    }

    /** Context fill split like Claude's /context: estimated fixed parts, messages as the rest, free space. */
    contextView (s: SessionView): ContextView | null {
        const c = this.context(s)
        if (!c || !c.window) {
            return null
        }
        let used = c.tokens || Math.round(c.percent / 100 * c.window)
        // A /context the user ran is Claude's own breakdown: use its fixed parts, window and reserve.
        const report = this.insights?.contextReport ?? null
        // /context gives the window Claude compacts against, which can be smaller than the model's.
        const fromReport = !!report
        const window = fromReport ? report!.window : c.window
        const reserved = report?.categories['Autocompact buffer'] ?? 0
        if (fromReport && used > window) {
            used = report!.used
        }
        const fixed = report ? reportParts(report) : this.insights?.fixed ?? null
        const pct = (n: number): number => n / window * 100
        const breakdown = contextBreakdown(fixed, used, window, reserved)
        const rows: ContextRow[] = fixed
            ? breakdown.parts.map(p => ({ key: p.key, label: p.label, tokens: p.tokens, percent: pct(p.tokens) }))
            : [{ key: 'used', label: 'Conversation and tools', tokens: used, percent: pct(used) }]
        if (reserved) {
            rows.push({ key: 'buffer', label: 'Autocompact buffer', tokens: reserved, percent: pct(reserved) })
        }
        rows.push({ key: 'free', label: 'Free space', tokens: breakdown.free, percent: pct(breakdown.free) })
        return {
            percent: used / window * 100,
            used,
            window,
            rows,
            estimated: !report && !!fixed,
            source: report
                ? `Parts from /context, ${relativeTime(report.at)}; messages and free space are current`
                : this.insights?.calibratedAt ? `≈ estimate calibrated with your /context from ${relativeTime(this.insights.calibratedAt)}` : null,
        }
    }

    waitingDetail (s: SessionView): string | null {
        return this.live.get(s.id)?.detail ?? null
    }

    waitingReason (s: SessionView): string {
        return this.live.get(s.id)?.reason ?? 'Waiting for you'
    }

    /** Switches to the session's tab so you can answer; falls back to resuming it. */
    answer (s: SessionView, event?: Event): void {
        event?.stopPropagation()
        this.open(s)
    }

    planDone (): number {
        return (this.insights?.plan.tasks ?? []).filter(t => t.status === 'completed').length
    }

    /**
     * A task Claude left "in progress" only spins while its session is actually working; in a
     * session that stopped, it shows as interrupted.
     */
    taskStatus (t: PlanTask, s: SessionView): PlanStatus | 'interrupted' {
        if (t.status !== 'in_progress') {
            return t.status
        }
        const state = this.states.get(s.id)
        return state === 'working' || state === 'starting' || state === 'elsewhere-working' || state === 'needs-input' ? 'in_progress' : 'interrupted'
    }


    /** Writes the approved plan to a private file and opens it like an output. */
    openPlan (s: SessionView): void {
        const text = this.insights?.plan.text
        if (!text) {
            return
        }
        const dir = path.join(stateDir(), 'plans')
        fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
        const file = path.join(dir, `${s.id}.md`)
        fs.writeFileSync(file, text, { mode: 0o600 })
        this.openOutput({ path: file, added: 0, removed: 0, created: false, edits: 0, lastAt: Date.now() })
    }

    get outputTotals (): { added: number, removed: number } {
        const out = this.insights?.outputs ?? []
        return { added: out.reduce((n, o) => n + o.added, 0), removed: out.reduce((n, o) => n + o.removed, 0) }
    }

    /** Outputs as a folder tree relative to the session folder, flattened into visible rows. */
    outputTree (s: SessionView): TreeRow[] {
        if (this.treeCache && this.treeCache.insights === this.insights && this.treeCache.version === this.treeVersion) {
            return this.treeCache.rows
        }
        const outputs = this.insights?.outputs ?? []
        const root: TreeNode = { name: '', key: '', dirs: new Map(), files: [] }
        for (const o of outputs) {
            const inside = !!s.cwd && o.path.startsWith(s.cwd + '/')
            const parts = (inside ? o.path.slice(s.cwd!.length + 1) : tildify(o.path)).split('/').filter(Boolean)
            let node = root
            for (const part of parts.slice(0, -1)) {
                const key = node.key ? `${node.key}/${part}` : part
                let next = node.dirs.get(part)
                if (!next) {
                    next = { name: part, key, dirs: new Map(), files: [] }
                    node.dirs.set(part, next)
                }
                node = next
            }
            node.files.push(o)
        }
        const compact = outputs.length > TREE_COMPACT
        const rows: TreeRow[] = []
        const walk = (node: TreeNode, depth: number): void => {
            // Folders outside the session folder (~/…, /…) go last.
            const outside = (n: TreeNode): number => depth === 0 && /^[~/]/.test(n.name) ? 1 : 0
            for (const dir of [...node.dirs.values()].sort((a, b) => outside(a) - outside(b) || a.name.localeCompare(b.name))) {
                // Folders holding a single folder are shown as one row: "src/components/game".
                let shown = dir
                let name = dir.name
                while (!shown.files.length && shown.dirs.size === 1) {
                    shown = [...shown.dirs.values()][0]
                    name += '/' + shown.name
                }
                const all = filesUnder(shown)
                const collapsed = this.toggledDirs.has(shown.key) !== (compact && depth >= 1)
                rows.push({
                    kind: 'dir', key: shown.key, depth, name, collapsed, files: all.length,
                    added: all.reduce((n, o) => n + o.added, 0), removed: all.reduce((n, o) => n + o.removed, 0),
                })
                if (!collapsed) {
                    walk(shown, depth + 1)
                }
            }
            for (const o of [...node.files].sort((a, b) => this.outputName(a).localeCompare(this.outputName(b)))) {
                rows.push({ kind: 'file', key: o.path, depth, name: this.outputName(o), added: o.added, removed: o.removed, files: 1, collapsed: false, output: o })
            }
        }
        walk(root, 0)
        this.treeCache = { insights: this.insights, version: this.treeVersion, rows }
        return rows
    }

    toggleDir (row: TreeRow): void {
        this.toggledDirs.has(row.key) ? this.toggledDirs.delete(row.key) : this.toggledDirs.add(row.key)
        this.treeVersion++
    }

    outputName (o: OutputFile): string {
        return o.path.split(/[\\/]/).pop() || o.path
    }

    /** Icon family for a file name: code gets `<>`, images a picture, everything else a page. */
    fileKind (name: string): 'code' | 'image' | 'doc' {
        const ext = name.includes('.') ? name.slice(name.lastIndexOf('.') + 1).toLowerCase() : ''
        if (CODE_EXTENSIONS.has(ext)) {
            return 'code'
        }
        return IMAGE_EXTENSIONS.has(ext) ? 'image' : 'doc'
    }

    trackByRow (_: number, r: TreeRow): string {
        return r.key
    }

    /** Opens an output read-only in vim (or the editor set in Settings) in a new terminal tab. */
    private agentCache: { runs: AgentRun[] | null, calls: AgentCall[] | undefined, rows: AgentBase[] } | null = null

    /**
     * The session's subagents: their own transcripts where Claude Code keeps them, plus calls known
     * only from the session transcript (older Claude Code, or an agent whose files are gone).
     */
    agentRows (s: SessionView): AgentRow[] {
        const runs = this.agentRuns
        const calls = this.insights?.agents
        if (!this.agentCache || this.agentCache.runs !== runs || this.agentCache.calls !== calls) {
            this.agentCache = { runs, calls, rows: mergeAgents(runs ?? [], calls ?? []) }
        }
        const state = this.states.get(s.id)
        const active = state === 'working' || state === 'starting' || state === 'elsewhere-working' || state === 'needs-input'
        return this.agentCache.rows.map(({ finished, failed, ...r }) => ({
            ...r,
            status: failed ? 'failed' : finished ? 'completed' : active ? 'running' : 'interrupted',
        }))
    }

    /** Finished agents listed before the rest fold under "Show N earlier". */
    readonly FINISHED_AGENTS = 3
    allAgents = false

    /**
     * Agents as /tasks orders them: those still running first, then the finished ones, newest
     * first. Only the latest few finished ones show until you ask for the rest; the one you
     * unfolded always stays.
     */
    shownAgents (rows: AgentRow[]): AgentRow[] {
        const running = rows.filter(r => r.status === 'running')
        const done = rows.filter(r => r.status !== 'running').sort((a, b) => b.startedAt - a.startedAt)
        const shown = this.allAgents ? done : done.filter((r, i) => i < this.FINISHED_AGENTS || r.key === this.openAgentKey)
        return [...running, ...shown]
    }

    hiddenAgents (rows: AgentRow[]): number {
        return rows.length - this.shownAgents(rows).length
    }

    finishedCount (rows: AgentRow[]): number {
        return rows.filter(r => r.status !== 'running').length
    }

    agentsRunning (rows: AgentRow[]): number {
        return rows.filter(r => r.status === 'running').length
    }

    agentDuration (r: AgentRow): string {
        if (r.status === 'running') {
            return duration(Math.max(0, Date.now() - r.startedAt))
        }
        return r.durationMs !== null ? duration(r.durationMs) : ''
    }

    agentTitle (r: AgentRow): string {
        const status = { running: 'Running', completed: 'Finished', failed: 'Failed', interrupted: 'Started, but the session stopped before it finished' }[r.status]
        return [
            `${r.type}${r.description ? ': ' + r.description : ''}`,
            status + (r.toolUses ? `, ${r.toolUses} tool ${r.toolUses === 1 ? 'call' : 'calls'}` : ''),
            r.model || r.effort ? `Model: ${modelLabel(r.model, r.effort)}` : '',
            r.transcript ? 'Click for its task and result; right-click to show it in its session' : 'Click for what is known about it',
        ].filter(Boolean).join('\n')
    }

    /** The agent unfolded in the panel, and what its transcript says (loaded when it is opened). */
    openAgentKey: string | null = null
    agentDetail: AgentDetail | null = null
    agentDetailLoading = false
    private agentDetailSeq = 0

    toggleAgent (r: AgentRow): void {
        if (this.openAgentKey === r.key) {
            this.openAgentKey = null
            this.agentDetail = null
            return
        }
        this.openAgentKey = r.key
        this.agentDetail = null
        if (r.transcript) {
            this.loadAgentDetail(r.key, r.transcript)
        }
    }

    private loadAgentDetail (key: string, transcript: string): void {
        const seq = ++this.agentDetailSeq
        this.agentDetailLoading = !this.agentDetail
        this.store.agentDetail(transcript).then(detail => {
            if (seq === this.agentDetailSeq && this.openAgentKey === key) {
                this.agentDetail = detail
            }
        }).catch(() => null).finally(() => {
            if (seq === this.agentDetailSeq) {
                this.agentDetailLoading = false
                this.cdr.markForCheck()
            }
        })
    }

    /** What the unfolded agent shows under its task: its result, or its latest output while it runs. */
    agentOutputLabel (r: AgentRow): string {
        return { running: 'Latest', completed: 'Result', failed: 'Result', interrupted: 'Last output' }[r.status]
    }

    agentMeta (r: AgentRow): string {
        return [
            this.agentDuration(r),
            r.toolUses ? `${r.toolUses} tool ${r.toolUses === 1 ? 'call' : 'calls'}` : '',
            modelLabel(r.model, r.effort),
        ].filter(Boolean).join(' · ')
    }

    /** Opens the agent's run in its own tab that follows it live, or switches to that tab. */
    openAgentTranscript (r: AgentRow, event?: Event): void {
        event?.stopPropagation()
        if (!r.transcript) {
            return
        }
        const open = this.app.tabs.find(t => t instanceof ClaudeAgentTabComponent && t.transcript === r.transcript)
        if (open) {
            this.app.selectTab(open)
            return
        }
        this.app.openNewTabRaw({ type: ClaudeAgentTabComponent, inputs: { transcript: r.transcript } })
    }

    /**
     * Claude Code cannot open a subagent on its own: it lives in the session that started it, where
     * /tasks lists it. This shows that session's tab (resuming it when it is closed) and says where
     * to look. A session running in another terminal is left alone: a second copy would fight it.
     */
    showAgentInSession (r: AgentRow, event?: Event): void {
        event?.stopPropagation()
        const s = this.detailSession
        if (!s || s.id !== this.shownId) {
            return
        }
        const full = `${r.type}${r.description ? ': ' + r.description : ''}`
        const name = full.length > 80 ? full.slice(0, 79) + '…' : full
        const how = r.status === 'running' ? `run /tasks and choose "${name}"` : `run /tasks, open Earlier in this session and choose "${name}"`
        const state = this.states.get(s.id)
        if (!this.launcher.isOpen(s.id) && (state === 'elsewhere-working' || state === 'elsewhere-waiting')) {
            this.notifications.notice(`This session is open in another terminal. There, ${how}.`)
            return
        }
        this.open(s)
        this.notifications.notice(`In the session, ${how}.`)
    }

    agentMenu (r: AgentRow, event: MouseEvent): void {
        event.preventDefault()
        const run = this.menuAction
        const file = r.transcript
        this.platform.popupContextMenu([
            { label: 'Show in session', sublabel: 'Its session in Claude, where /tasks lists it', click: run(() => this.showAgentInSession(r)) },
            { label: 'Open in a tab', sublabel: 'Follows the agent as it works', enabled: !!file, click: run(() => this.openAgentTranscript(r)) },
            { type: 'separator' },
            { label: 'Show in folder', enabled: !!file, click: run(() => file && this.platform.showItemInFolder(file)) },
            { label: 'Copy agent ID', enabled: !!file, click: run(() => this.copy(r.key, 'Agent ID copied')) },
        ], event)
    }

    trackByAgent (_: number, r: AgentRow): string {
        return r.key
    }

    openOutput (o: OutputFile): void {
        if (this.config.store.claudeSessions.outputOpener === 'default') {
            void require('electron').shell.openPath(o.path)
            return
        }
        void this.launcher.openFile(o.path)
    }

    outputMenu (o: OutputFile, event: MouseEvent): void {
        event.preventDefault()
        const run = this.menuAction
        this.platform.popupContextMenu([
            { label: `Open in ${editorName(this.config.store.claudeSessions.outputCommand)}`, click: run(() => void this.launcher.openFile(o.path)) },
            { label: 'Open in default app', click: () => void require('electron').shell.openPath(o.path) },
            { type: 'separator' },
            { label: 'Show in folder', click: run(() => this.platform.showItemInFolder(o.path)) },
            { label: 'Copy path', click: run(() => this.copy(o.path, 'Path copied')) },
        ], event)
    }

    colorCss (key: string | undefined): string | null {
        return sessionColorCss(this.config.store, key)
    }

    setColor (s: SessionView, color: string | undefined): void {
        this.store.updateMeta(s.id, { color })
        this.launcher.applyColor({ ...s, meta: { ...s.meta, color } })
    }

    colorMenu (s: SessionView): MenuItemOptions[] {
        const run = this.menuAction
        const items: MenuItemOptions[] = [
            { label: 'None', type: 'radio', checked: !s.meta.color, click: run(() => this.setColor(s, undefined)) },
            { type: 'separator' },
            ...SESSION_COLORS.map(c => ({ label: c.label, type: 'radio' as const, checked: s.meta.color === c.key, click: run(() => this.setColor(s, c.key)) })),
        ]
        return items
    }

    isOpen (s: SessionView): boolean {
        return this.launcher.isOpen(s.id)
    }

    closeSession (s: SessionView): void {
        void this.launcher.close(s.id)
    }

    // ---------- actions ----------

    /** Starts Claude in a folder with the defaults from Settings → Claude sessions. */
    newSession (cwd: string): void {
        const tone = this.projects.find(p => p.cwd === cwd)?.tone ?? 'primary'
        this.launcher.startNew({ cwd }, tone)
    }

    /** A new session in its own Claude worktree of the repository, named by Claude. */
    newWorktreeSession (cwd: string): void {
        const tone = this.projects.find(p => p.cwd === cwd)?.tone ?? 'primary'
        this.launcher.startNew({ cwd, worktree: '' }, tone)
    }

    worktreeTitle (s: SessionView): string {
        const w = s.worktree
        if (!w) {
            return ''
        }
        return w.exists
            ? `Runs in a Claude worktree on branch ${w.branch}\n${tildify(w.path)}`
            : `Its worktree ${w.name} was removed (Claude removes clean ones on exit, with the branch).\nResume asks Claude for a worktree of that name again, starting fresh.`
    }

    async newSessionInFolder (): Promise<void> {
        const cwd = await this.platform.pickDirectory()
        if (cwd) {
            this.zone.run(() => this.newSession(cwd))
        }
    }

    /** The ＋ button: a native menu with management actions only. */
    addMenu (event: MouseEvent): void {
        const run = this.menuAction
        const projects = this.projects.filter(p => p.cwd).slice(0, 12)
        const gitProjects = projects.filter(p => isGitCheckout(p.cwd))
        const perProject = (fn: (p: typeof projects[number]) => void): MenuItemOptions[] => projects.length
            ? projects.map(p => ({ label: p.name, sublabel: tildify(p.cwd), click: run(() => fn(p)) }))
            : [{ label: 'No projects yet', enabled: false }]
        this.platform.popupContextMenu([
            {
                label: 'New session',
                type: 'submenu',
                submenu: [...perProject(p => this.newSession(p.cwd!)), { type: 'separator' }, { label: 'Choose folder…', click: () => void this.newSessionInFolder() }],
            },
            {
                label: 'New session in worktree',
                sublabel: 'Its own checkout and branch, so parallel sessions do not collide',
                type: 'submenu',
                submenu: gitProjects.length
                    ? gitProjects.map(p => ({ label: p.name, sublabel: tildify(p.cwd), click: run(() => this.newWorktreeSession(p.cwd!)) }))
                    : [{ label: 'No git repositories yet', enabled: false }],
            },
            { label: 'Continue latest', type: 'submenu', submenu: perProject(p => this.launcher.continueLatest(p.cwd!, p.tone, p.name)) },
            { type: 'separator' },
            { label: 'Group by date', type: 'radio', checked: this.groupBy === 'date', click: run(() => this.setGroupBy('date')) },
            { label: 'Group by project', type: 'radio', checked: this.groupBy === 'project', click: run(() => this.setGroupBy('project')) },
            { label: 'Group by color', type: 'radio', checked: this.groupBy === 'color', click: run(() => this.setGroupBy('color')) },
            { label: 'No grouping', sublabel: 'Your order and your own groups', type: 'radio', checked: this.groupBy === 'none', click: run(() => this.setGroupBy('none')) },
            { type: 'separator' },
            { label: `Show archived${this.archivedCount ? ` (${this.archivedCount})` : ''}`, type: 'checkbox', checked: this.showArchived, click: run(() => this.toggleArchived()) },
            { label: 'Reload sessions', click: run(() => this.store.scheduleRefresh(0)) },
            { type: 'separator' },
            { label: 'Hide sidebar', click: run(() => this.hide()) },
        ], event)
    }

    hide (): void {
        this.config.store.claudeSessions.sidebarVisible = false
        void this.config.save()
    }

    openSettings (): void {
        const existing = this.app.tabs.find(t => t instanceof SettingsTabComponent) as SettingsTabComponent | undefined
        if (existing) {
            existing.activeTab = 'claude-sessions'
            this.app.selectTab(existing)
        } else {
            this.app.openNewTabRaw({ type: SettingsTabComponent, inputs: { activeTab: 'claude-sessions' } })
        }
    }

    /** One click opens the session (or switches to its tab) and shows its details below. */
    activate (s: SessionView): void {
        if (this.dragClick() || this.editing) {
            return
        }
        this.toggleDetail(s)
        this.open(s)
    }

    open (s: SessionView): void {
        if (this.editing) {
            return
        }
        this.status.markSeen(s.id)
        // A session with a tab is shown, never started a second time.
        if (!this.launcher.focus(s.id) && !s.placeholder) {
            this.launcher.resume(s)
        }
    }

    menu (s: SessionView, event: MouseEvent): void {
        event.preventDefault()
        event.stopPropagation()
        const ready = !s.placeholder
        const run = this.menuAction
        const open = this.launcher.isOpen(s.id)
        this.platform.popupContextMenu([
            // First, where it is quickest to reach; only for a session running in a Tabby tab.
            ...open ? [
                { label: 'Close session', click: run(() => this.closeSession(s)) },
                { type: 'separator' as const },
            ] : [],
            // A click already shows an open session's tab; only a closed one needs saying it resumes.
            ...open ? [] : [{ label: 'Resume', click: run(() => this.open(s)) }],
            { label: 'Fork', enabled: ready, click: run(() => this.launcher.fork(s)) },
            { label: `Continue latest in ${s.projectName}`, enabled: !!s.cwd, click: run(() => s.cwd && this.launcher.continueLatest(s.cwd, s.tone, s.projectName)) },
            { label: `New session in ${s.projectName}`, enabled: !!s.cwd, click: run(() => s.cwd && this.newSession(s.cwd)) },
            { type: 'separator' },
            { label: s.meta.pinned ? 'Unpin' : 'Pin', enabled: ready, click: run(() => this.store.updateMeta(s.id, { pinned: !s.meta.pinned })) },
            { label: 'Rename…', enabled: ready, click: run(() => this.startEdit('title', s.id, s.title)) },
            { label: 'Move to group', sublabel: this.groupBy === 'date' || this.groupBy === 'color' ? 'Groups show when grouping by project or not at all' : undefined, type: 'submenu', enabled: ready, submenu: this.labelMenu(s) },
            { label: 'Color', type: 'submenu', submenu: this.colorMenu(s) },
            {
                label: s.meta.archived ? 'Move out of archive' : 'Archive',
                enabled: ready,
                click: run(() => this.store.updateMeta(s.id, { archived: !s.meta.archived, pinned: s.meta.archived ? s.meta.pinned : false })),
            },
            { type: 'separator' },
            { label: 'Copy resume command', click: run(() => this.copyCommand(s)) },
            { label: 'Copy session ID', click: run(() => this.copy(s.id, 'Session ID copied')) },
            { label: 'Show project folder', enabled: !!s.cwd, click: run(() => s.cwd && this.platform.showItemInFolder(s.cwd)) },
            { label: 'Show transcript file', enabled: !!s.file, click: run(() => s.file && this.platform.showItemInFolder(s.file)) },
        ], event)
    }

    private labelMenu (s: SessionView): MenuItemOptions[] {
        const run = this.menuAction
        const items: MenuItemOptions[] = this.store.labels().map(label => ({
            label,
            type: 'radio' as const,
            checked: s.meta.label === label,
            click: run(() => this.store.updateMeta(s.id, { label, pinned: false })),
        }))
        if (items.length) {
            items.push({ type: 'separator' })
        }
        items.push({ label: 'New group…', click: run(() => this.startEdit('label', s.id, '')) })
        if (s.meta.label) {
            items.push({ label: this.groupBy === 'none' ? 'Out of the group' : `Back to ${s.projectName}`, click: run(() => this.store.updateMeta(s.id, { label: undefined })) })
        }
        return items
    }

    isEditing (kind: EditKind, target: string): boolean {
        return this.editing?.kind === kind && this.editing.target === target
    }

    startEdit (kind: EditKind, target: string, value: string): void {
        this.editing = { kind, target }
        this.editValue = value
        this.cdr.markForCheck()
        setTimeout(() => this.titleInput?.nativeElement.select())
    }

    cancelEdit (): void {
        this.editing = null
    }

    commitEdit (): void {
        const editing = this.editing
        if (!editing) {
            return
        }
        this.editing = null
        const value = this.editValue.trim()
        if (editing.kind === 'group') {
            const from = editing.target.replace(/^label:/, '')
            if (value && value !== from) {
                this.store.renameLabel(from, value)
            }
            return
        }
        const s = this.sessions.find(x => x.id === editing.target)
        if (!s) {
            return
        }
        if (editing.kind === 'title') {
            const original = s.customTitle || s.aiTitle || ''
            this.store.updateMeta(s.id, { title: value && value !== original ? value.slice(0, 160) : undefined })
        } else if (value) {
            this.store.updateMeta(s.id, { label: value.slice(0, 60), pinned: false })
            this.store.setCollapsed(`label:${value.slice(0, 60)}`, false)
        }
    }

    private copyCommand (s: SessionView): void {
        const args = claudeArgs({ mode: 'resume', sessionId: s.id })
        this.copy(`cd ${shellQuote(s.cwd ?? '~')} && claude ${args.map(shellQuote).join(' ')}`, 'Resume command copied')
    }

    private copy (text: string, notice: string): void {
        this.platform.setClipboard({ text })
        this.notifications.notice(notice)
    }

    trackById (_: number, s: SessionView): string {
        return s.id
    }

    trackByKey (_: number, g: Group): string {
        return g.key
    }

    // ---------- resizing ----------

    startResize (event: MouseEvent): void {
        event.preventDefault()
        const side = this.config.store.claudeSessions.sidebarSide
        const startX = event.clientX
        const startWidth = this.host.nativeElement.getBoundingClientRect().width
        const move = (e: MouseEvent): void => {
            const delta = side === 'left' ? e.clientX - startX : startX - e.clientX
            const width = Math.round(Math.max(200, Math.min(480, startWidth + delta)))
            this.host.nativeElement.style.width = `${width}px`
        }
        const up = (): void => {
            document.removeEventListener('mousemove', move)
            document.removeEventListener('mouseup', up)
            document.body.classList.remove('cs-resizing')
            this.config.store.claudeSessions.sidebarWidth = Math.round(this.host.nativeElement.getBoundingClientRect().width)
            void this.config.save()
        }
        document.body.classList.add('cs-resizing')
        document.addEventListener('mousemove', move)
        document.addEventListener('mouseup', up)
    }
}

/** "vim" from "vim -R", "nvim" from "/opt/homebrew/bin/nvim {file}". */
function editorName (command: string | undefined): string {
    const first = (command ?? '').trim().split(/\s+/)[0] || 'vim'
    return first.split('/').pop() || 'vim'
}

function isMovable (g: Group): boolean {
    return g.kind === 'project' || g.kind === 'label' || g.kind === 'all'
}

/** Groups whose sessions you can drag into your own order. */
function sortable (g: Group): boolean {
    return g.kind !== 'now' && g.kind !== 'date'
}

function filesUnder (node: TreeNode): OutputFile[] {
    return [...node.files, ...[...node.dirs.values()].flatMap(filesUnder)]
}

function timeOfDay (at: number): string {
    return new Date(at).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
}

function weekdayTime (at: number): string {
    return new Date(at).toLocaleString(undefined, { weekday: 'short', hour: '2-digit', minute: '2-digit' })
}

function startOfDay (at: number): number {
    const d = new Date(at)
    return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
}
