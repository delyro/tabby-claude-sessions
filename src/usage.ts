/**
 * Incremental usage accounting over append-only transcripts. Each file is read
 * once from the start, then only from the last offset, so refreshing an active
 * session costs a few kilobytes rather than a full re-parse.
 */
import * as fs from 'fs'
import * as path from 'path'

import { contextWindowFor, costOf, priceFor, CostBreakdown, emptyBreakdown, totalOf, Usage } from './pricing'

const CHUNK = 4 * 1024 * 1024
const MAX_PARTIAL = 8 * 1024 * 1024
/** Gaps longer than this do not count as active time. */
export const IDLE_GAP = 20 * 60 * 1000

export interface SessionUsage {
    cost: CostBreakdown
    /** Cost per local calendar day, keyed YYYY-MM-DD. */
    costByDay: Record<string, number>
    /** Cost per hour bucket (epoch ms of the hour start); used for the 5-hour window estimate. */
    costByHour: Record<number, number>
    inputTokens: number
    outputTokens: number
    cacheReadTokens: number
    cacheWriteTokens: number
    /** Tokens the model saw on the latest main-thread response: the live context size. */
    contextTokens: number
    contextWindow: number
    model: string | null
    unknownModel: boolean
    requests: number
    compactions: number
    firstAt: number | null
    lastAt: number | null
    /** Sum of gaps between events, each capped at IDLE_GAP. */
    activeMs: number
    /** Start of the current run of activity (no gap over IDLE_GAP since). */
    runStartedAt: number | null
}

interface FileCursor {
    offset: number
    size: number
    mtime: number
    recentIds: string[]
}

export function emptyUsage (): SessionUsage {
    return {
        cost: emptyBreakdown(),
        costByDay: {},
        costByHour: {},
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        contextTokens: 0,
        contextWindow: 0,
        model: null,
        unknownModel: false,
        requests: 0,
        compactions: 0,
        firstAt: null,
        lastAt: null,
        activeMs: 0,
        runStartedAt: null,
    }
}

export function dayKey (at: number): string {
    const d = new Date(at)
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

export function totalCost (u: SessionUsage): number {
    return totalOf(u.cost)
}

/** Applies one transcript record to the accumulator. Exported for tests. */
export function applyRecord (u: SessionUsage, r: any, recentIds: string[], mainThread: boolean): void {
    const at = typeof r?.timestamp === 'string' ? Date.parse(r.timestamp) : NaN
    if (Number.isFinite(at) && mainThread && (r.type === 'user' || r.type === 'assistant')) {
        if (u.lastAt !== null) {
            const gap = at - u.lastAt
            if (gap > 0) {
                u.activeMs += Math.min(gap, IDLE_GAP)
                if (gap > IDLE_GAP) {
                    u.runStartedAt = at
                }
            }
        } else {
            u.firstAt = at
            u.runStartedAt = at
        }
        u.lastAt = Math.max(u.lastAt ?? at, at)
    }

    if (mainThread && r?.type === 'system' && r.subtype === 'compact_boundary') {
        u.compactions++
        u.contextTokens = 0
    }

    if (r?.type !== 'assistant' || !r.message?.usage) {
        return
    }
    // Claude Code writes one record per content block, repeating the same usage; count each response once.
    const id = `${r.message.id ?? ''}:${r.requestId ?? ''}`
    if (id !== ':' && recentIds.includes(id)) {
        return
    }
    recentIds.push(id)
    if (recentIds.length > 64) {
        recentIds.shift()
    }

    const usage: Usage = r.message.usage
    const model: string | null = typeof r.message.model === 'string' && !r.message.model.startsWith('<') ? r.message.model : null
    if (!model) {
        return
    }
    if (!priceFor(model).known) {
        u.unknownModel = true
    }
    const cost = costOf(model, usage)
    const sum = totalOf(cost)
    u.cost.input += cost.input
    u.cost.output += cost.output
    u.cost.cacheRead += cost.cacheRead
    u.cost.cacheWrite += cost.cacheWrite
    u.cost.other += cost.other
    u.inputTokens += usage.input_tokens ?? 0
    u.outputTokens += usage.output_tokens ?? 0
    u.cacheReadTokens += usage.cache_read_input_tokens ?? 0
    u.cacheWriteTokens += usage.cache_creation_input_tokens ?? 0
    u.requests++
    if (Number.isFinite(at)) {
        const day = dayKey(at)
        u.costByDay[day] = (u.costByDay[day] ?? 0) + sum
        const hour = Math.floor(at / 3_600_000) * 3_600_000
        u.costByHour[hour] = (u.costByHour[hour] ?? 0) + sum
    }
    if (mainThread) {
        u.model = model
        u.contextTokens = (usage.input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0) + (usage.output_tokens ?? 0)
        u.contextWindow = contextWindowFor(model)
    }
}

/** Tracks one session: its main transcript plus any subagent transcripts beside it. */
export class UsageTracker {
    readonly usage: SessionUsage = emptyUsage()
    private cursors = new Map<string, FileCursor>()

    constructor (readonly file: string) { }

    private subagentFiles (): string[] {
        const dir = path.join(path.dirname(this.file), path.basename(this.file, '.jsonl'), 'subagents')
        try {
            return fs.readdirSync(dir).filter(f => f.endsWith('.jsonl')).map(f => path.join(dir, f))
        } catch {
            return []
        }
    }

    /** Reads whatever was appended since the last call. Returns true when anything changed. */
    async update (): Promise<boolean> {
        let changed = false
        for (const file of [this.file, ...this.subagentFiles()]) {
            changed = await this.updateFile(file, file === this.file) || changed
        }
        return changed
    }

    private async updateFile (file: string, mainThread: boolean): Promise<boolean> {
        let stat: fs.Stats
        try {
            stat = await fs.promises.stat(file)
        } catch {
            return false
        }
        let cursor = this.cursors.get(file)
        if (cursor && cursor.size === stat.size && cursor.mtime === stat.mtimeMs) {
            return false
        }
        if (!cursor || stat.size < cursor.offset) {
            // New or truncated/rewritten file: start over for this file only if it shrank.
            if (cursor) {
                Object.assign(this.usage, emptyUsage())
                this.cursors.clear()
                return this.update()
            }
            cursor = { offset: 0, size: 0, mtime: 0, recentIds: [] }
            this.cursors.set(file, cursor)
        }

        const handle = await fs.promises.open(file, 'r')
        try {
            let partial = Buffer.alloc(0)
            let position = cursor.offset
            while (position < stat.size) {
                const length = Math.min(CHUNK, stat.size - position)
                const chunk = Buffer.alloc(length)
                const { bytesRead } = await handle.read(chunk, 0, length, position)
                if (!bytesRead) {
                    break
                }
                position += bytesRead
                const data = partial.length ? Buffer.concat([partial, chunk.subarray(0, bytesRead)]) : chunk.subarray(0, bytesRead)
                const lastNewline = data.lastIndexOf(0x0a)
                if (lastNewline < 0) {
                    // A single line longer than the bound is skipped rather than buffered without limit.
                    partial = data.length > MAX_PARTIAL ? Buffer.alloc(0) : data
                    if (!partial.length) {
                        cursor.offset = position
                    }
                    continue
                }
                for (const line of data.subarray(0, lastNewline).toString('utf8').split('\n')) {
                    if (!line) {
                        continue
                    }
                    try {
                        applyRecord(this.usage, JSON.parse(line), cursor.recentIds, mainThread)
                    } catch {
                        // corrupt line
                    }
                }
                partial = data.subarray(lastNewline + 1)
                cursor.offset = position - partial.length
            }
            cursor.size = stat.size
            cursor.mtime = stat.mtimeMs
        } finally {
            await handle.close()
        }
        return true
    }
}
