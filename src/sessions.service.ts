import { Injectable, NgZone } from '@angular/core'
import { BehaviorSubject, Observable } from 'rxjs'
import { ConfigService } from 'tabby-core'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'

import { readSummary, scanProjects, SessionSummary } from './parser'
import { agentActivity, AgentRun, AgentsReader } from './agents'
import { AgentDetail, readAgentDetail } from './agentDetail'
import { isGroupCollapsed, loadState, PluginState, saveState, SessionMeta, setGroupCollapsed } from './state'
import { applyCalibration, Calibration, calibrationFrom, InsightsReader, SessionInsights } from './insights'
import { stateDir } from './state'
import { GitResult, readGitContext } from './git'
import { FileList, readFileList } from './files'
import { projectKeyOf, Worktree, worktreeOf } from './worktree'
import { dayKey, SessionUsage, totalCost, UsageTracker } from './usage'

/** ANSI accents of the active Tabby colour scheme; each project keeps one. */
export const PROJECT_TONES = ['primary', 'success', 'warning', 'info', 'danger'] as const
export type ProjectTone = typeof PROJECT_TONES[number]

export interface Project {
    key: string
    cwd: string | null
    name: string
    tone: ProjectTone
    count: number
    updatedAt: number
}

export interface SessionView extends SessionSummary {
    title: string
    projectName: string
    tone: ProjectTone
    meta: SessionMeta
    /** True for a session started in Tabby whose transcript does not exist yet. */
    placeholder?: boolean
    /** When an unfinished subagent of this session last wrote to its transcript. */
    agentActiveAt?: number | null
    /** The Claude worktree it runs in; the session is listed with that worktree's repository. */
    worktree?: (Worktree & { exists: boolean }) | null
}

export interface UsageTotals {
    today: number
    week: number
    /** Spend in the trailing five hours, the span of a subscription usage window. */
    fiveHours: number
    unknownModel: boolean
}

export interface PendingSession {
    id: string
    cwd: string
    title: string
    startedAt: number
}

const CONCURRENCY = 8
const AGENT_WINDOW = 6 * 60 * 60 * 1000

function hash (value: string): number {
    let h = 2166136261
    for (let i = 0; i < value.length; i++) {
        h ^= value.charCodeAt(i)
        h = Math.imul(h, 16777619)
    }
    return h >>> 0
}

export function toneFor (key: string): ProjectTone {
    return PROJECT_TONES[hash(key) % PROJECT_TONES.length]
}

/** Claude encodes the cwd as a directory name by replacing separators; recover a readable fallback. */
function nameFromKey (key: string): string {
    const parts = key.split('-').filter(Boolean)
    return parts[parts.length - 1] ?? key
}

@Injectable({ providedIn: 'root' })
export class ClaudeSessionsService {
    private sessions = new BehaviorSubject<SessionView[]>([])
    private projects = new BehaviorSubject<Project[]>([])
    private usage = new BehaviorSubject<Map<string, SessionUsage>>(new Map())
    private trackers = new Map<string, UsageTracker>()
    private usageRunning = false
    private usageQueued = false
    private cache = new Map<string, { mtime: number, size: number, summary: SessionSummary | null }>()
    private pending = new Map<string, PendingSession>()
    private state: PluginState = loadState()
    private watcher: fs.FSWatcher | null = null
    private refreshTimer: any = null
    private refreshing: Promise<void> | null = null
    private queued = false
    private watchers = 0

    get sessions$ (): Observable<SessionView[]> { return this.sessions }
    get projects$ (): Observable<Project[]> { return this.projects }
    get current (): SessionView[] { return this.sessions.value }
    get usage$ (): Observable<Map<string, SessionUsage>> { return this.usage }
    get usageMap (): Map<string, SessionUsage> { return this.usage.value }

    constructor (
        private config: ConfigService,
        private zone: NgZone,
    ) { }

    get root (): string {
        const configured = (this.config.store.claudeSessions?.projectsDir ?? '').trim()
        if (configured) {
            return configured.replace(/^~(?=$|\/)/, os.homedir())
        }
        const base = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude')
        return path.join(base, 'projects')
    }

    /** Starts filesystem watching while at least one view is open. */
    attach (): void {
        this.watchers++
        if (this.watchers === 1) {
            this.state = loadState()
            this.startWatching()
            void this.refresh()
        }
    }

    detach (): void {
        this.watchers = Math.max(0, this.watchers - 1)
        if (this.watchers === 0) {
            this.watcher?.close()
            this.watcher = null
        }
    }

    private startWatching (): void {
        try {
            this.watcher = fs.watch(this.root, { recursive: true }, (_event, file) => {
                // Agents mark themselves finished in their .meta.json, after their last transcript line.
                if (!file || String(file).endsWith('.jsonl') || String(file).endsWith('.meta.json')) {
                    this.scheduleRefresh()
                }
            })
            this.watcher.on('error', () => {
                this.watcher?.close()
                this.watcher = null
            })
        } catch {
            this.watcher = null
        }
    }

    scheduleRefresh (delay = 700): void {
        clearTimeout(this.refreshTimer)
        this.refreshTimer = setTimeout(() => void this.refresh(), delay)
    }

    async refresh (): Promise<void> {
        if (this.refreshing) {
            this.queued = true
            return this.refreshing
        }
        this.refreshing = this.doRefresh().finally(() => {
            this.refreshing = null
            if (this.queued) {
                this.queued = false
                void this.refresh()
            }
        })
        return this.refreshing
    }

    private async doRefresh (): Promise<void> {
        const groups = await scanProjects(this.root)
        const jobs: { file: string, projectKey: string }[] = []
        for (const group of groups) {
            for (const file of group.files) {
                jobs.push({ file, projectKey: group.projectKey })
            }
        }

        const summaries: SessionSummary[] = []
        const seen = new Set<string>()
        let cursor = 0
        const worker = async (): Promise<void> => {
            while (cursor < jobs.length) {
                const job = jobs[cursor++]
                seen.add(job.file)
                try {
                    const stat = await fs.promises.stat(job.file)
                    const cached = this.cache.get(job.file)
                    let summary: SessionSummary | null
                    if (cached && cached.mtime === stat.mtimeMs && cached.size === stat.size) {
                        summary = cached.summary
                    } else {
                        summary = await readSummary(job.file, job.projectKey)
                        this.cache.set(job.file, { mtime: stat.mtimeMs, size: stat.size, summary })
                    }
                    if (summary) {
                        summaries.push(summary)
                    }
                } catch {
                    // file vanished mid-scan
                }
            }
        }
        await Promise.all(Array.from({ length: CONCURRENCY }, worker))
        // Background agents keep working while the session's own transcript is quiet; only sessions
        // used in the last few hours can have one still running.
        const recent = Date.now() - AGENT_WINDOW
        this.agentActive.clear()
        await Promise.all(summaries.filter(x => x.updatedAt > recent).map(async x => {
            const at = await agentActivity(x.file).catch(() => null)
            if (at) {
                this.agentActive.set(x.id, at)
            }
        }))
        for (const key of [...this.cache.keys()]) {
            if (!seen.has(key)) {
                this.cache.delete(key)
            }
        }
        this.zone.run(() => this.publish(summaries))
    }

    private publish (raw: SessionSummary[]): void {
        // Sessions in a Claude worktree join the project of the repository it was made from.
        const summaries = raw.map(s => {
            const wt = worktreeOf(s.cwd)
            return wt ? { ...s, projectKey: projectKeyOf(wt.root) } : s
        })
        const projectCwd = new Map<string, string>()
        for (const s of summaries) {
            const wt = worktreeOf(s.cwd)
            if (wt && !projectCwd.has(s.projectKey)) {
                projectCwd.set(s.projectKey, wt.root)
            }
        }
        for (const s of summaries) {
            if (s.cwd && !projectCwd.has(s.projectKey)) {
                projectCwd.set(s.projectKey, s.cwd)
            }
        }

        const views: SessionView[] = summaries.map(s => ({ ...this.toView(s, projectCwd.get(s.projectKey) ?? s.cwd), agentActiveAt: this.agentActive.get(s.id) ?? null }))
        for (const p of this.pending.values()) {
            if (views.some(v => v.id === p.id)) {
                this.pending.delete(p.id)
                continue
            }
            const key = projectKeyOf(p.cwd)
            views.push({
                ...this.toView({
                    id: p.id,
                    file: '',
                    projectKey: key,
                    cwd: p.cwd,
                    gitBranch: null,
                    model: null,
                    effort: null,
                    version: null,
                    aiTitle: null,
                    customTitle: p.title,
                    firstPrompt: null,
                    lastPrompt: null,
                    startedAt: p.startedAt,
                    updatedAt: p.startedAt,
                    size: 0,
                    tailState: null,
                }, p.cwd),
                placeholder: true,
            })
        }
        views.sort((a, b) => b.updatedAt - a.updatedAt)

        const projects = new Map<string, Project>()
        for (const v of views) {
            const existing = projects.get(v.projectKey)
            if (existing) {
                existing.count += v.meta.archived ? 0 : 1
                existing.updatedAt = Math.max(existing.updatedAt, v.updatedAt)
            } else {
                projects.set(v.projectKey, {
                    key: v.projectKey,
                    cwd: projectCwd.get(v.projectKey) ?? v.cwd,
                    name: v.projectName,
                    tone: v.tone,
                    count: v.meta.archived ? 0 : 1,
                    updatedAt: v.updatedAt,
                })
            }
        }

        this.sessions.next(views)
        this.projects.next([...projects.values()].sort((a, b) => b.updatedAt - a.updatedAt))
        void this.updateUsage()
    }

    /** Brings per-session usage up to date, reading only appended bytes. */
    private async updateUsage (): Promise<void> {
        if (this.usageRunning) {
            this.usageQueued = true
            return
        }
        this.usageRunning = true
        try {
            const sessions = this.current.filter(s => s.file)
            const live = new Set(sessions.map(s => s.id))
            for (const id of [...this.trackers.keys()]) {
                if (!live.has(id)) {
                    this.trackers.delete(id)
                }
            }
            let changed = false
            let cursor = 0
            const worker = async (): Promise<void> => {
                while (cursor < sessions.length) {
                    const s = sessions[cursor++]
                    let tracker = this.trackers.get(s.id)
                    if (!tracker || tracker.file !== s.file) {
                        tracker = new UsageTracker(s.file)
                        this.trackers.set(s.id, tracker)
                    }
                    try {
                        changed = await tracker.update() || changed
                    } catch {
                        // unreadable right now; try next refresh
                    }
                }
            }
            await Promise.all(Array.from({ length: 4 }, worker))
            if (changed || this.usage.value.size !== this.trackers.size) {
                const map = new Map<string, SessionUsage>()
                for (const [id, t] of this.trackers) {
                    map.set(id, { ...t.usage, cost: { ...t.usage.cost } })
                }
                this.zone.run(() => this.usage.next(map))
            }
        } finally {
            this.usageRunning = false
            if (this.usageQueued) {
                this.usageQueued = false
                void this.updateUsage()
            }
        }
    }

    totals (now = Date.now()): UsageTotals {
        const today = dayKey(now)
        const weekDays = new Set(Array.from({ length: 7 }, (_, i) => dayKey(now - i * 86_400_000)))
        const fiveHoursAgo = now - 5 * 3_600_000
        const totals: UsageTotals = { today: 0, week: 0, fiveHours: 0, unknownModel: false }
        for (const u of this.usage.value.values()) {
            totals.today += u.costByDay[today] ?? 0
            for (const [day, cost] of Object.entries(u.costByDay)) {
                if (weekDays.has(day)) {
                    totals.week += cost
                }
            }
            for (const [hour, cost] of Object.entries(u.costByHour)) {
                if (Number(hour) + 3_600_000 > fiveHoursAgo) {
                    totals.fiveHours += cost
                }
            }
            totals.unknownModel ||= u.unknownModel
        }
        return totals
    }

    sessionCost (id: string): number | null {
        const u = this.usage.value.get(id)
        return u ? totalCost(u) : null
    }

    private toView (s: SessionSummary, projectCwd: string | null): SessionView {
        const meta = this.state.sessions[s.id] ?? {}
        return {
            ...s,
            meta,
            title: meta.title || s.customTitle || s.aiTitle || s.firstPrompt?.split('\n')[0] || 'Untitled session',
            projectName: projectCwd ? path.basename(projectCwd) : nameFromKey(s.projectKey),
            tone: toneFor(s.projectKey),
            worktree: this.worktreeView(s.cwd),
        }
    }

    /** A worktree with whether its folder is still there (Claude removes clean ones on exit). */
    private worktreeView (cwd: string | null): SessionView['worktree'] {
        const wt = worktreeOf(cwd)
        return wt ? { ...wt, exists: fs.existsSync(wt.path) } : null
    }

    addPending (session: PendingSession): void {
        this.pending.set(session.id, session)
        this.publish(this.current.filter(v => !v.placeholder))
        this.scheduleRefresh(1500)
    }

    removePending (id: string): void {
        if (this.pending.delete(id)) {
            this.publish(this.current.filter(v => !v.placeholder))
        }
    }

    private calibration: Calibration | null | undefined
    private windows: Record<string, number> | undefined

    private windowsFile (): string {
        return path.join(stateDir(), 'context-windows.json')
    }

    /**
     * The context window Claude compacts against, per model, as /context reported it. It can be
     * smaller than the model's own window, which is all the transcript tells.
     */
    contextWindow (model: string | null): number | null {
        if (!model) {
            return null
        }
        if (this.windows === undefined) {
            try {
                const saved = JSON.parse(fs.readFileSync(this.windowsFile(), 'utf8'))
                this.windows = saved && typeof saved === 'object' ? saved : {}
            } catch {
                this.windows = {}
            }
        }
        const value = this.windows![model]
        return typeof value === 'number' && value > 0 ? value : null
    }

    private learnWindow (insights: SessionInsights): void {
        const r = insights.contextReport
        if (!r?.model || this.contextWindow(r.model) === r.window) {
            return
        }
        this.windows = { ...this.windows, [r.model]: r.window }
        try {
            fs.mkdirSync(stateDir(), { recursive: true, mode: 0o700 })
            fs.writeFileSync(this.windowsFile(), JSON.stringify(this.windows), { mode: 0o600 })
        } catch { /* the model's own window stays in use */ }
    }
    /** Same insights and calibration give the same object, so views can cache by identity. */
    private calibrated = new WeakMap<SessionInsights, { calibration: Calibration, result: SessionInsights }>()

    /**
     * Learns how far the estimate is from Claude's own count whenever a session has a /context
     * report, and corrects the estimate of sessions without one. Kept in calibration.json.
     */
    private calibrate (insights: SessionInsights): SessionInsights {
        const file = path.join(stateDir(), 'calibration.json')
        if (this.calibration === undefined) {
            try {
                const saved = JSON.parse(fs.readFileSync(file, 'utf8'))
                this.calibration = typeof saved?.at === 'number' && saved.factors && typeof saved.factors === 'object' ? saved : null
            } catch {
                this.calibration = null
            }
        }
        this.learnWindow(insights)
        const learned = calibrationFrom(insights.fixed, insights.contextReport)
        if (learned && learned.at > (this.calibration?.at ?? 0)) {
            this.calibration = learned
            try {
                fs.mkdirSync(stateDir(), { recursive: true, mode: 0o700 })
                fs.writeFileSync(file, JSON.stringify(learned), { mode: 0o600 })
            } catch {
                // Calibration is a refinement; without it the plain estimate stays.
            }
        }
        if (!insights.contextReport && insights.fixed && this.calibration) {
            const hit = this.calibrated.get(insights)
            if (hit?.calibration === this.calibration) {
                return hit.result
            }
            const result = { ...insights, fixed: applyCalibration(insights.fixed, this.calibration), calibratedAt: this.calibration.at }
            this.calibrated.set(insights, { calibration: this.calibration, result })
            return result
        }
        return insights
    }

    private agentsReader = new AgentsReader()
    private agentActive = new Map<string, number>()

    /** Subagents of a session, from their own transcripts beside the session's. */
    async agents (session: SessionView): Promise<AgentRun[]> {
        return session.file ? this.agentsReader.read(session.file) : []
    }

    private agentDetails = new Map<string, Promise<AgentDetail>>()

    /**
     * The task and latest output of one agent, for the agent opened in the sidebar. Kept only for
     * the last few agents opened, and read again when the transcript grows.
     */
    async agentDetail (transcript: string): Promise<AgentDetail> {
        const stat = await fs.promises.stat(transcript)
        const key = `${transcript}:${stat.size}:${stat.mtimeMs}`
        let detail = this.agentDetails.get(key)
        if (!detail) {
            detail = readAgentDetail(transcript)
            this.agentDetails.set(key, detail)
            detail.catch(() => this.agentDetails.delete(key))
            while (this.agentDetails.size > 6) {
                this.agentDetails.delete(this.agentDetails.keys().next().value!)
            }
        }
        return detail
    }

    /** Incremental readers of the transcripts whose details were shown recently. */
    private insightReaders = new Map<string, InsightsReader>()
    private gitCache = new Map<string, { at: number, git: Promise<GitResult | null> }>()

    /** Git state of the session's folder; reused for a few seconds so redraws stay cheap. */
    git (session: SessionView, fresh = false): Promise<GitResult | null> {
        if (!session.cwd) {
            return Promise.resolve(null)
        }
        const cached = this.gitCache.get(session.cwd)
        if (cached && !fresh && Date.now() - cached.at < 4000) {
            return cached.git
        }
        const git: Promise<GitResult | null> = readGitContext(session.cwd).catch(() => ({ missing: 'git' as const }))
        this.gitCache.delete(session.cwd)
        this.gitCache.set(session.cwd, { at: Date.now(), git })
        if (this.gitCache.size > 12) {
            this.gitCache.delete(this.gitCache.keys().next().value!)
        }
        return git
    }

    private filesCache = new Map<string, { at: number, list: Promise<FileList | null> }>()

    /** Files of the session's folder; reused for a few seconds, and read again on request. */
    files (session: SessionView, fresh = false): Promise<FileList | null> {
        if (!session.cwd) {
            return Promise.resolve(null)
        }
        const cached = this.filesCache.get(session.cwd)
        if (cached && !fresh && Date.now() - cached.at < 10_000) {
            return cached.list
        }
        const list = readFileList(session.cwd).catch(() => null)
        this.filesCache.delete(session.cwd)
        this.filesCache.set(session.cwd, { at: Date.now(), list })
        if (this.filesCache.size > 4) {
            this.filesCache.delete(this.filesCache.keys().next().value!)
        }
        return list
    }

    /** Plan, context parts, connectors and outputs; only appended bytes are read after the first time. */
    async insights (session: SessionView): Promise<SessionInsights | null> {
        if (!session.file) {
            return null
        }
        let reader = this.insightReaders.get(session.id)
        if (!reader || reader.file !== session.file) {
            reader = new InsightsReader(session.file)
        }
        // Most recently used last, so the oldest reader is the one dropped.
        this.insightReaders.delete(session.id)
        this.insightReaders.set(session.id, reader)
        if (this.insightReaders.size > 8) {
            this.insightReaders.delete(this.insightReaders.keys().next().value!)
        }
        return this.calibrate(await reader.read())
    }

    updateMeta (id: string, patch: Partial<SessionMeta>): void {
        const next: SessionMeta = { ...this.state.sessions[id] ?? {}, ...patch }
        for (const key of Object.keys(next) as (keyof SessionMeta)[]) {
            if (next[key] === undefined || next[key] === false || next[key] === '') {
                delete next[key]
            }
        }
        if (Object.keys(next).length) {
            this.state.sessions[id] = next
        } else {
            delete this.state.sessions[id]
        }
        saveState(this.state)
        this.republish()
    }

    /** Folded by you, or folded by default (`byDefault`) and not opened by you since. */
    isCollapsed (groupKey: string, byDefault = false): boolean {
        return isGroupCollapsed(this.state, groupKey, byDefault)
    }

    setCollapsed (groupKey: string, collapsed: boolean): void {
        setGroupCollapsed(this.state, groupKey, collapsed)
        saveState(this.state)
    }

    groupOrder (): string[] | undefined {
        return this.state.groupOrder
    }

    setGroupOrder (keys: string[] | null): void {
        this.state.groupOrder = keys?.length ? keys : undefined
        saveState(this.state)
    }

    sessionOrder (groupKey: string): string[] | undefined {
        return this.state.sessionOrder?.[groupKey]
    }

    setSessionOrder (groupKey: string, ids: string[] | null): void {
        const all = { ...this.state.sessionOrder ?? {} }
        if (ids?.length) {
            all[groupKey] = ids
        } else {
            delete all[groupKey]
        }
        this.state.sessionOrder = all
        saveState(this.state)
    }

    /** All group labels in use, alphabetically. */
    labels (): string[] {
        const set = new Set<string>()
        for (const meta of Object.values(this.state.sessions)) {
            if (meta.label) {
                set.add(meta.label)
            }
        }
        return [...set].sort((a, b) => a.localeCompare(b))
    }

    /** Renames a label on every session; an empty name removes the group. */
    renameLabel (from: string, to: string): void {
        const name = to.trim().slice(0, 60)
        for (const [id, meta] of Object.entries(this.state.sessions)) {
            if (meta.label !== from) {
                continue
            }
            if (name) {
                meta.label = name
            } else {
                delete meta.label
                if (!Object.keys(meta).length) {
                    delete this.state.sessions[id]
                }
            }
        }
        const wasCollapsed = this.isCollapsed(`label:${from}`)
        this.state.collapsedProjects = this.state.collapsedProjects.filter(k => k !== `label:${from}`)
        if (wasCollapsed && name) {
            this.state.collapsedProjects.push(`label:${name}`)
        }
        saveState(this.state)
        this.republish()
    }

    private republish (): void {
        this.publish(this.current.filter(v => !v.placeholder).map(v => {
            const { title, projectName, tone, meta, placeholder, worktree, ...summary } = v
            void title; void projectName; void tone; void meta; void placeholder; void worktree
            return summary
        }))
    }

}
