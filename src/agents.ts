/**
 * Subagents a session started. Claude Code keeps each one beside the session transcript, in
 * `<session id>/subagents/agent-<id>.jsonl` with an `agent-<id>.meta.json` holding its type,
 * description, the tool call that started it and whether it finished. Both are untrusted data:
 * only bounded, plain fields are read, and the agent's prompt and output are never kept.
 */
import * as fs from 'fs'
import * as path from 'path'

import type { AgentCall } from './insights'
import { effortOf } from './parser'

/** Agents listed per session, newest kept. */
export const AGENTS_LIMIT = 50
const META_MAX = 64 * 1024
const CHUNK = 1024 * 1024
/** Assistant lines up to this size are parsed for their model and effort. */
const ASSISTANT_PARSE_MAX = 256 * 1024
const AGENT_FILE_RE = /^agent-([A-Za-z0-9_-]{1,64})\.jsonl$/

export interface AgentRun {
    id: string
    /** Agent type, e.g. Explore or general-purpose. */
    type: string
    description: string
    /** The tool call in the parent session that started it. */
    toolUseId: string | null
    model: string | null
    /** Reasoning effort of its latest reply. */
    effort: string | null
    /** Claude marked it finished; an unfinished agent is running or was interrupted. */
    finished: boolean
    startedAt: number
    /** Last record written by the agent. */
    lastAt: number
    toolUses: number
    /** Its transcript, to open; null for agents known only from the parent transcript. */
    transcript: string | null
}

export function subagentsDir (sessionFile: string): string {
    return path.join(path.dirname(sessionFile), path.basename(sessionFile, '.jsonl'), 'subagents')
}

function text (v: unknown, max: number): string | null {
    return typeof v === 'string' && v.trim() ? v.trim().replace(/\s+/g, ' ').slice(0, max) : null
}

/** Parses an agent's meta file; tolerant of missing fields. Exported for tests. */
export function parseAgentMeta (raw: string): { type: string | null, description: string | null, toolUseId: string | null, model: string | null, finished: boolean } {
    let data: any = null
    try {
        data = JSON.parse(raw)
    } catch { /* partial write */ }
    return {
        type: text(data?.agentType, 60),
        description: text(data?.description, 200),
        toolUseId: text(data?.toolUseId, 80),
        model: text(data?.model, 60),
        finished: data?.finished === true,
    }
}

interface Cursor {
    offset: number
    size: number
    mtime: number
    firstAt: number | null
    lastAt: number | null
    toolUses: number
    partial: string
    model: string | null
    effort: string | null
}

/** Follows the agent transcripts of sessions: each file is read once, then only what was appended. */
export class AgentsReader {
    private cursors = new Map<string, Cursor>()

    async read (sessionFile: string): Promise<AgentRun[]> {
        const dir = subagentsDir(sessionFile)
        let names: string[]
        try {
            names = await fs.promises.readdir(dir)
        } catch {
            return []
        }
        const runs: AgentRun[] = []
        for (const name of names) {
            const m = AGENT_FILE_RE.exec(name)
            if (!m) {
                continue
            }
            const file = path.join(dir, name)
            try {
                const cursor = await this.follow(file)
                let meta = parseAgentMeta('')
                try {
                    const handle = await fs.promises.open(path.join(dir, `agent-${m[1]}.meta.json`), 'r')
                    try {
                        const buffer = Buffer.alloc(META_MAX)
                        const { bytesRead } = await handle.read(buffer, 0, META_MAX, 0)
                        meta = parseAgentMeta(buffer.subarray(0, bytesRead).toString('utf8'))
                    } finally {
                        await handle.close()
                    }
                } catch { /* no meta: older Claude Code */ }
                runs.push({
                    id: m[1],
                    type: meta.type ?? 'Agent',
                    description: meta.description ?? '',
                    toolUseId: meta.toolUseId,
                    // The model that actually replied beats the one requested (an alias such as haiku).
                    model: cursor.model ?? meta.model,
                    effort: cursor.effort,
                    finished: meta.finished,
                    startedAt: cursor.firstAt ?? cursor.mtime,
                    lastAt: cursor.lastAt ?? cursor.mtime,
                    toolUses: cursor.toolUses,
                    transcript: file,
                })
            } catch { /* vanished */ }
        }
        runs.sort((a, b) => a.startedAt - b.startedAt)
        return runs.slice(-AGENTS_LIMIT)
    }

    private async follow (file: string): Promise<Cursor> {
        const stat = await fs.promises.stat(file)
        let c = this.cursors.get(file)
        if (c && c.size === stat.size && c.mtime === stat.mtimeMs) {
            return c
        }
        if (!c || stat.size < c.offset) {
            c = { offset: 0, size: 0, mtime: 0, firstAt: null, lastAt: null, toolUses: 0, partial: '', model: null, effort: null }
            this.cursors.set(file, c)
            if (this.cursors.size > 400) {
                this.cursors.delete(this.cursors.keys().next().value!)
            }
        }
        const handle = await fs.promises.open(file, 'r')
        try {
            while (c.offset < stat.size) {
                const length = Math.min(CHUNK, stat.size - c.offset)
                const buffer = Buffer.alloc(length)
                const { bytesRead } = await handle.read(buffer, 0, length, c.offset)
                if (!bytesRead) {
                    break
                }
                c.offset += bytesRead
                const lines = (c.partial + buffer.subarray(0, bytesRead).toString('utf8')).split('\n')
                c.partial = lines.pop() ?? ''
                if (c.partial.length > CHUNK * 8) {
                    // A single huge line (a pasted image): skip it rather than buffer it.
                    c.partial = ''
                }
                for (const line of lines) {
                    // Only the timestamp and tool calls matter; avoid parsing whole records.
                    const at = /"timestamp":"([^"]{10,40})"/.exec(line)
                    const time = at ? Date.parse(at[1]) : NaN
                    if (Number.isFinite(time)) {
                        c.firstAt ??= time
                        c.lastAt = Math.max(c.lastAt ?? time, time)
                    }
                    if (line.includes('"type":"assistant"')) {
                        c.toolUses += line.match(/"type":"tool_use"/g)?.length ?? 0
                        if (line.length <= ASSISTANT_PARSE_MAX) {
                            try {
                                const r = JSON.parse(line)
                                const model = r?.message?.model
                                if (typeof model === 'string' && /^claude-[a-z0-9.\-[\]]{1,60}$/i.test(model)) {
                                    c.model = model
                                }
                                c.effort = effortOf(r) ?? c.effort
                            } catch { /* partial or corrupt line */ }
                        }
                    }
                }
            }
        } finally {
            await handle.close()
        }
        c.size = stat.size
        c.mtime = stat.mtimeMs
        return c
    }
}

/**
 * When an unfinished agent of this session last wrote anything, or null: lets the session list
 * show a session as busy while only its agents work. Reads metadata and file times only.
 */
export async function agentActivity (sessionFile: string): Promise<number | null> {
    const dir = subagentsDir(sessionFile)
    let names: string[]
    try {
        names = await fs.promises.readdir(dir)
    } catch {
        return null
    }
    let latest: number | null = null
    for (const name of names) {
        const m = AGENT_FILE_RE.exec(name)
        if (!m) {
            continue
        }
        try {
            const meta = parseAgentMeta((await fs.promises.readFile(path.join(dir, `agent-${m[1]}.meta.json`), 'utf8')).slice(0, META_MAX))
            if (meta.finished) {
                continue
            }
        } catch { /* no meta: judge by the file time alone */ }
        try {
            const mtime = (await fs.promises.stat(path.join(dir, name))).mtimeMs
            latest = Math.max(latest ?? mtime, mtime)
        } catch { /* vanished */ }
    }
    return latest
}

export type AgentStatus = 'running' | 'completed' | 'failed' | 'interrupted'

export interface AgentRow {
    key: string
    type: string
    description: string
    status: AgentStatus
    startedAt: number
    /** Fixed for a finished agent; a running one counts up from startedAt. */
    durationMs: number | null
    toolUses: number | null
    model: string | null
    effort: string | null
    transcript: string | null
}

export type AgentBase = Omit<AgentRow, 'status'> & { finished: boolean, failed: boolean }

/** Joins agents found on disk with the calls in the session transcript, oldest first. */
export function mergeAgents (runs: AgentRun[], calls: AgentCall[]): AgentBase[] {
    const byTool = new Map(calls.map(c => [c.toolUseId, c]))
    const byAgent = new Map(calls.filter(c => c.agentId).map(c => [c.agentId!, c]))
    const used = new Set<AgentCall>()
    const rows: AgentBase[] = runs.map(r => {
        const call = (r.toolUseId ? byTool.get(r.toolUseId) : undefined) ?? byAgent.get(r.id)
        if (call) {
            used.add(call)
        }
        const finished = r.finished || !!call?.finished
        return {
            key: r.id,
            type: r.type,
            description: r.description || call?.description || '',
            startedAt: r.startedAt,
            durationMs: finished ? call?.durationMs ?? Math.max(0, r.lastAt - r.startedAt) : null,
            toolUses: r.toolUses || call?.toolUses || null,
            model: r.model,
            effort: r.effort,
            transcript: r.transcript,
            finished,
            failed: !!call?.failed,
        }
    })
    for (const c of calls) {
        if (!used.has(c)) {
            rows.push({ key: c.toolUseId, type: c.type, description: c.description, startedAt: c.at, durationMs: c.finished ? c.durationMs : null, toolUses: c.toolUses, model: null, effort: null, transcript: null, finished: c.finished, failed: c.failed })
        }
    }
    return rows.sort((a, b) => a.startedAt - b.startedAt)
}
