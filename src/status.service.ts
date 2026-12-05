import { Injectable, NgZone } from '@angular/core'
import { BehaviorSubject, Observable } from 'rxjs'
import { ConfigService } from 'tabby-core'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'

import {
    buildClaudeSettings, HookEvent, parseHookEvent, parseStatus, RateWindow, readUserStatusLine, reduce,
    SessionLive, spoolPaths, SpoolPaths, StatusSnapshot,
} from './hooks'
import { stateDir } from './state'

export interface RateLimits {
    fiveHour: RateWindow | null
    sevenDay: RateWindow | null
    /** When Claude last reported these numbers. */
    at: number
}

const POLL = 1500
/** A live session silent this long after its tab closed is forgotten. */
const ENDED_TTL = 10 * 60 * 1000
/** A status snapshot not tied to an open launch is trusted only while this fresh. */
const SNAPSHOT_TTL = 15 * 60 * 1000
/** Spool leftovers (a crashed Tabby, an interrupted hook) older than this are deleted. */
const SPOOL_TTL = 24 * 60 * 60 * 1000

/**
 * Owns the hook spool: writes the per-launch Claude settings, consumes hook and
 * status line files, and keeps the live state of every Tabby-launched session.
 */
@Injectable({ providedIn: 'root' })
export class ClaudeStatusService {
    readonly paths: SpoolPaths = spoolPaths(stateDir())
    private live = new BehaviorSubject<Map<string, SessionLive>>(new Map())
    private snapshots = new BehaviorSubject<Map<string, StatusSnapshot>>(new Map())
    private limits = new BehaviorSubject<RateLimits | null>(null)
    private timer: any = null
    private watchers: fs.FSWatcher[] = []
    private started = false
    private draining = false

    get live$ (): Observable<Map<string, SessionLive>> { return this.live }
    get liveMap (): Map<string, SessionLive> { return this.live.value }
    get snapshots$ (): Observable<Map<string, StatusSnapshot>> { return this.snapshots }
    get limits$ (): Observable<RateLimits | null> { return this.limits }

    constructor (private zone: NgZone, private config: ConfigService) { }

    /** Prepares the spool and returns the settings file to pass to `claude --settings`. */
    ensureStarted (): string {
        if (!this.started) {
            this.started = true
            for (const dir of [this.paths.events, this.paths.status]) {
                fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
            }
            this.loadLimits()
            this.sweep()
            this.watch()
            this.timer = setInterval(() => this.drain(), POLL)
            this.drain()
        }
        this.writeSettings()
        return this.paths.settings
    }

    /** Deletes status files of launches long gone and half-written hook files. */
    private sweep (): void {
        const now = Date.now()
        for (const [dir, stale] of [[this.paths.status, (n: string) => n.endsWith('.json') || n.endsWith('.tmp')], [this.paths.events, (n: string) => n.endsWith('.tmp')]] as const) {
            let names: string[] = []
            try {
                names = fs.readdirSync(dir)
            } catch {
                continue
            }
            for (const name of names.filter(stale)) {
                const file = path.join(dir, name)
                try {
                    const age = now - fs.statSync(file).mtimeMs
                    if (age > (name.endsWith('.tmp') ? 60_000 : SPOOL_TTL)) {
                        fs.unlinkSync(file)
                    }
                } catch { /* gone */ }
            }
        }
    }

    private writeSettings (): void {
        const claudeDir = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude')
        const settings = buildClaudeSettings(this.paths, readUserStatusLine(claudeDir))
        const tmp = `${this.paths.settings}.tmp`
        fs.writeFileSync(tmp, JSON.stringify(settings, null, 2), { mode: 0o600 })
        fs.renameSync(tmp, this.paths.settings)
    }

    private watch (): void {
        for (const dir of [this.paths.events, this.paths.status]) {
            try {
                const w = fs.watch(dir, () => this.scheduleDrain())
                w.on('error', () => w.close())
                this.watchers.push(w)
            } catch {
                // polling still covers it
            }
        }
    }

    private drainSoon: any = null
    private scheduleDrain (): void {
        clearTimeout(this.drainSoon)
        this.drainSoon = setTimeout(() => this.drain(), 120)
    }

    private drain (): void {
        if (this.draining) {
            return
        }
        this.draining = true
        try {
            const events = this.readEvents()
            const statuses = this.readStatuses()
            if (events.length || statuses) {
                this.zone.run(() => {
                    if (events.length) {
                        this.applyEvents(events)
                    }
                })
            }
            this.expire()
        } finally {
            this.draining = false
        }
    }

    private readEvents (): HookEvent[] {
        let names: string[]
        try {
            names = fs.readdirSync(this.paths.events).filter(n => n.endsWith('.json'))
        } catch {
            return []
        }
        const events: HookEvent[] = []
        for (const name of names) {
            const file = path.join(this.paths.events, name)
            try {
                const stat = fs.statSync(file)
                const raw = fs.readFileSync(file, 'utf8')
                fs.unlinkSync(file)
                const event = parseHookEvent(raw, name, stat.mtimeMs)
                if (event) {
                    events.push(event)
                }
            } catch {
                // raced with another reader or vanished
            }
        }
        return events.sort((a, b) => a.at - b.at)
    }

    private readStatuses (): boolean {
        let names: string[]
        try {
            names = fs.readdirSync(this.paths.status).filter(n => n.endsWith('.json'))
        } catch {
            return false
        }
        const current = this.snapshots.value
        let next: Map<string, StatusSnapshot> | null = null
        let freshest: StatusSnapshot | null = null
        for (const name of names) {
            const launchId = name.slice(0, -5)
            const file = path.join(this.paths.status, name)
            try {
                const stat = fs.statSync(file)
                const prev = current.get(launchId)
                if (prev && prev.at === stat.mtimeMs) {
                    continue
                }
                const snapshot = parseStatus(fs.readFileSync(file, 'utf8').slice(0, 256 * 1024), launchId, stat.mtimeMs)
                if (!snapshot) {
                    continue
                }
                next ??= new Map(current)
                next.set(launchId, snapshot)
                if ((snapshot.fiveHour || snapshot.sevenDay) && (!freshest || snapshot.at > freshest.at)) {
                    freshest = snapshot
                }
            } catch {
                // being replaced
            }
        }
        if (!next) {
            return false
        }
        const snapshots = next
        this.zone.run(() => {
            this.snapshots.next(snapshots)
            if (freshest && (!this.limits.value || freshest.at >= this.limits.value.at)) {
                const limits = { fiveHour: freshest.fiveHour, sevenDay: freshest.sevenDay, at: freshest.at }
                this.limits.next(limits)
                this.saveLimits(limits)
            }
        })
        return true
    }

    private applyEvents (events: HookEvent[]): void {
        const map = new Map(this.liveMap)
        for (const e of events) {
            const prev = map.get(e.sessionId)
            const next = reduce(prev, e)
            map.set(e.sessionId, next)
            // The last background agent finishing after the turn ended is when the session is done.
            const agentsDone = !!prev?.agents?.length && !next.agents.length && next.state === 'done'
            if (next.state !== prev?.state || agentsDone) {
                this.notify(next)
            }
        }
        this.live.next(map)
    }

    private expire (): void {
        const now = Date.now()
        let changed = false
        const map = new Map(this.liveMap)
        for (const [id, s] of map) {
            if (s.state === 'ended' && now - s.since > ENDED_TTL) {
                map.delete(id)
                changed = true
            }
        }
        if (changed) {
            this.zone.run(() => this.live.next(map))
        }
    }

    /** Called when a Tabby tab running a launch closes: Claude cannot send SessionEnd if killed. */
    launchClosed (launchId: string): void {
        const map = new Map(this.liveMap)
        let changed = false
        for (const [id, s] of map) {
            if (s.launchId === launchId && s.state !== 'ended') {
                map.set(id, { ...s, state: 'ended', since: Date.now(), reason: null, detail: null, unseen: false, agents: [] })
                changed = true
            }
        }
        try {
            fs.unlinkSync(path.join(this.paths.status, `${launchId}.json`))
        } catch { /* none */ }
        const snapshots = new Map(this.snapshots.value)
        snapshots.delete(launchId)
        this.snapshots.next(snapshots)
        if (changed) {
            this.live.next(map)
        }
    }

    markSeen (sessionId: string): void {
        const s = this.liveMap.get(sessionId)
        if (s?.unseen && s.state === 'done') {
            const map = new Map(this.liveMap)
            map.set(sessionId, { ...s, unseen: false })
            this.live.next(map)
        }
    }

    snapshotFor (sessionId: string, launchId: string | null): StatusSnapshot | null {
        if (launchId) {
            const byLaunch = this.snapshots.value.get(launchId)
            if (byLaunch) {
                return byLaunch
            }
        }
        // Without an open launch, only a recent snapshot reflects the session; older ones are history.
        const oldest = Date.now() - SNAPSHOT_TTL
        let best: StatusSnapshot | null = null
        for (const s of this.snapshots.value.values()) {
            if (s.sessionId === sessionId && s.at > oldest && (!best || s.at > best.at)) {
                best = s
            }
        }
        return best
    }

    private notify (s: SessionLive): void {
        const settings = this.config.store.claudeSessions
        if (!settings.notifications || (s.state !== 'needs-input' && s.state !== 'done')) {
            return
        }
        if (document.hasFocus() && settings.sidebarVisible) {
            return
        }
        // Not finished while its agents still work in the background.
        if (s.state === 'done' && s.agents.length) {
            return
        }
        const title = s.state === 'needs-input' ? 'Claude needs your input' : 'Claude finished'
        const body = s.state === 'needs-input' ? (s.reason ?? 'A session is waiting for you.') : 'A session is ready for your next message.'
        try {
            // eslint-disable-next-line no-new
            new Notification(title, { body, silent: s.state === 'done' })
        } catch { /* notifications unavailable */ }
    }

    private limitsFile (): string {
        return path.join(this.paths.root, 'limits.json')
    }

    private loadLimits (): void {
        try {
            const data = JSON.parse(fs.readFileSync(this.limitsFile(), 'utf8'))
            if (typeof data?.at === 'number') {
                this.limits.next(data)
            }
        } catch { /* none yet */ }
    }

    private saveLimits (limits: RateLimits): void {
        try {
            fs.writeFileSync(this.limitsFile(), JSON.stringify(limits), { mode: 0o600 })
        } catch { /* ignore */ }
    }
}
