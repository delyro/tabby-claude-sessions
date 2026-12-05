/**
 * What one subagent was asked and what it answered, read from its transcript on demand: only
 * when you open that agent in the sidebar, never for the whole list. Transcripts are untrusted
 * data: text is clipped and shown as text, tool inputs are reduced to one short line.
 */
import * as fs from 'fs'

import { tildify } from './format'
import { effortOf } from './parser'

/** The start of a transcript holds the agent's task. */
const HEAD = 512 * 1024
/** The end holds its latest output and step. */
const TAIL = 1024 * 1024
/** A readable transcript reads at most this much of the file. */
const FULL_MAX = 32 * 1024 * 1024
const FULL_OUT_MAX = 512 * 1024
export const PEEK_TEXT = 1200
const STEP_TEXT = 160
const FULL_TEXT = 4000

export interface AgentDetail {
    /** The task the session gave the agent. */
    prompt: string | null
    /** The agent's latest text: its result once finished, its latest message while running. */
    output: string | null
    /** Its latest tool call, as one line: "Bash npm test". */
    lastStep: string | null
}

function clip (text: string, max: number): string {
    const t = text.trim()
    return t.length > max ? t.slice(0, max - 1).trimEnd() + '…' : t
}

function oneLine (v: unknown): string {
    return typeof v === 'string' ? v.trim().split('\n')[0].trim() : ''
}

/** One short line for a tool call. Exported for tests. */
export function stepLabel (name: string, input: any): string {
    const arg = ((): string => {
        switch (name) {
            case 'Read': case 'Edit': case 'Write': case 'MultiEdit': return tildify(oneLine(input?.file_path)) || ''
            case 'NotebookEdit': return tildify(oneLine(input?.notebook_path)) || ''
            case 'Bash': return oneLine(input?.command)
            case 'Grep': case 'Glob': return oneLine(input?.pattern)
            case 'WebFetch': return oneLine(input?.url)
            case 'WebSearch': return oneLine(input?.query)
            case 'Agent': case 'Task': return oneLine(input?.description)
            default: return ''
        }
    })()
    const mcp = /^mcp__(.+?)__(.+)$/.exec(name)
    const label = mcp ? `${mcp[1]}: ${mcp[2]}` : arg ? `${name === 'Task' ? 'Agent' : name} ${arg}` : name
    return clip(label, STEP_TEXT)
}

function textOf (content: unknown): string {
    if (typeof content === 'string') {
        return content
    }
    if (!Array.isArray(content)) {
        return ''
    }
    return content.filter((b: any) => b?.type === 'text' && typeof b.text === 'string').map((b: any) => b.text).join('\n\n')
}

function isPrompt (r: any): boolean {
    const c = r?.message?.content
    return r?.type === 'user' && !(Array.isArray(c) && c.some((b: any) => b?.type === 'tool_result'))
}

async function readRange (file: string, start: number, length: number): Promise<string> {
    const handle = await fs.promises.open(file, 'r')
    try {
        const buffer = Buffer.alloc(length)
        const { bytesRead } = await handle.read(buffer, 0, length, start)
        return buffer.subarray(0, bytesRead).toString('utf8')
    } finally {
        await handle.close()
    }
}

/** Whole records of a chunk; a line cut by the chunk's edges is dropped. */
function records (chunk: string, cutStart: boolean, cutEnd: boolean): any[] {
    const lines = chunk.split('\n')
    if (cutStart) {
        lines.shift()
    }
    if (cutEnd) {
        lines.pop()
    }
    const out: any[] = []
    for (const line of lines) {
        if (!line.trim()) {
            continue
        }
        try {
            out.push(JSON.parse(line))
        } catch { /* partial or corrupt line */ }
    }
    return out
}

export async function readAgentDetail (file: string): Promise<AgentDetail> {
    const { size } = await fs.promises.stat(file)
    const head = await readRange(file, 0, Math.min(size, HEAD))
    const first = records(head, false, size > HEAD).find(isPrompt)
    const prompt = first ? textOf(first.message?.content) : ''
    const tailStart = Math.max(0, size - TAIL)
    const tail = tailStart === 0 && size <= HEAD ? head : await readRange(file, tailStart, size - tailStart)
    let output: string | null = null
    let lastStep: string | null = null
    for (const r of records(tail, tailStart > 0, false)) {
        if (r?.type !== 'assistant' || !Array.isArray(r.message?.content)) {
            continue
        }
        const text = textOf(r.message.content)
        if (text.trim()) {
            output = text
        }
        for (const b of r.message.content) {
            if (b?.type === 'tool_use' && typeof b.name === 'string') {
                lastStep = stepLabel(b.name, b.input)
            }
        }
    }
    return {
        prompt: prompt.trim() ? clip(prompt, PEEK_TEXT) : null,
        output: output ? clip(output, PEEK_TEXT) : null,
        lastStep,
    }
}

/** A step the agent took, with what its tool returned once it has. */
export interface RunStep {
    kind: 'step'
    seq: number
    tool: string
    label: string
    at: number | null
    /** The start of the tool's output, clipped; null until it returns. */
    result: string | null
    error: boolean
    done: boolean
}

/** Something the agent wrote. */
export interface RunText {
    kind: 'text'
    seq: number
    at: number | null
    text: string
}

export type RunEntry = RunStep | RunText

/** Bytes read per pass, and from the end of a transcript too long to read whole. */
const RUN_CHUNK = 4 * 1024 * 1024
const RUN_START_MAX = 16 * 1024 * 1024
/** Entries kept; older ones are dropped and counted. */
export const RUN_ENTRIES_MAX = 1500
const RUN_TEXT = 8000
const RESULT_LINES = 14
const RESULT_TEXT = 1600

function stamp (r: any): number | null {
    const t = typeof r?.timestamp === 'string' ? Date.parse(r.timestamp) : NaN
    return Number.isFinite(t) ? t : null
}

function resultText (content: unknown): string {
    const text = typeof content === 'string' ? content : textOf(content)
    const lines = text.replace(/\s+$/, '').split('\n')
    const head = lines.slice(0, RESULT_LINES).join('\n')
    const more = lines.length > RESULT_LINES ? `\n… ${lines.length - RESULT_LINES} more lines` : ''
    return clip(head, RESULT_TEXT) + more
}

/**
 * Follows one agent's transcript as it grows, for the agent tab: each call reads only the bytes
 * written since the last one. Text is clipped, tool inputs become one line, tool output is cut to
 * its first lines, and only the latest entries are kept.
 */
export class AgentRunReader {
    task: string | null = null
    entries: RunEntry[] = []
    /** Entries dropped from the start: too many, or before the part of a huge file that was read. */
    hidden = 0
    steps = 0
    startedAt: number | null = null
    lastAt: number | null = null
    /** The model and reasoning effort of its latest reply. */
    model: string | null = null
    effort: string | null = null

    private offset = 0
    private rest = ''
    private seen = { size: -1, mtime: -1 }
    private skipPartial = false
    /** The file's first bytes, to notice it being rewritten. */
    private start = ''
    private seq = 0
    private pending = new Map<string, RunStep>()

    constructor (readonly file: string) { }

    /** Reads what was appended; true when anything changed. */
    async update (): Promise<boolean> {
        const st = await fs.promises.stat(this.file)
        if (st.size === this.seen.size && st.mtimeMs === this.seen.mtime) {
            return false
        }
        // A file that shrank, or whose start changed, was rewritten: read it again from the top.
        if (st.size < this.offset || (this.offset > 0 && await readRange(this.file, 0, this.start.length) !== this.start)) {
            this.reset()
        }
        this.seen = { size: st.size, mtime: st.mtimeMs }
        if (this.offset === 0) {
            this.start = await readRange(this.file, 0, Math.min(st.size, 256))
        }
        if (this.offset === 0 && st.size > RUN_START_MAX) {
            const head = records(await readRange(this.file, 0, Math.min(st.size, HEAD)), false, true)
            const first = head.find(isPrompt)
            this.task = first ? clip(textOf(first.message?.content), RUN_TEXT) || null : null
            this.startedAt = stamp(head[0])
            this.offset = st.size - RUN_START_MAX
            this.skipPartial = true
            this.hidden = -1
        }
        while (this.offset < st.size) {
            const length = Math.min(RUN_CHUNK, st.size - this.offset)
            const chunk = await readRange(this.file, this.offset, length)
            this.offset += length
            const lines = (this.rest + chunk).split('\n')
            this.rest = lines.pop() ?? ''
            if (this.skipPartial) {
                lines.shift()
                this.skipPartial = false
            }
            for (const line of lines) {
                if (line.trim()) {
                    try {
                        this.add(JSON.parse(line))
                    } catch { /* partial or corrupt line */ }
                }
            }
            if (this.rest.length > RUN_CHUNK) {
                this.rest = ''
                this.skipPartial = true
            }
        }
        if (this.entries.length > RUN_ENTRIES_MAX) {
            const drop = this.entries.length - RUN_ENTRIES_MAX
            for (const e of this.entries.splice(0, drop)) {
                if (e.kind === 'step') {
                    for (const [id, s] of this.pending) {
                        if (s === e) {
                            this.pending.delete(id)
                        }
                    }
                }
            }
            this.hidden = this.hidden < 0 ? -1 : this.hidden + drop
        }
        return true
    }

    private reset (): void {
        Object.assign(this, { task: null, entries: [], hidden: 0, steps: 0, startedAt: null, lastAt: null, model: null, effort: null, offset: 0, rest: '', skipPartial: false })
        this.pending.clear()
    }

    private add (r: any): void {
        const at = stamp(r)
        if (at !== null) {
            this.startedAt ??= at
            this.lastAt = at
        }
        const content = r?.message?.content
        if (r?.type === 'user') {
            if (this.task === null && this.entries.length === 0 && isPrompt(r)) {
                this.task = clip(textOf(content), RUN_TEXT) || null
                return
            }
            if (Array.isArray(content)) {
                for (const b of content) {
                    if (b?.type !== 'tool_result') {
                        continue
                    }
                    const step = this.pending.get(b.tool_use_id)
                    if (step) {
                        this.pending.delete(b.tool_use_id)
                        step.result = resultText(b.content)
                        step.error = b.is_error === true
                        step.done = true
                    }
                }
            }
            return
        }
        if (r?.type !== 'assistant' || !Array.isArray(content)) {
            return
        }
        const model = r.message?.model
        if (typeof model === 'string' && /^claude-[a-z0-9.\-[\]]{1,60}$/i.test(model)) {
            this.model = model
        }
        this.effort = effortOf(r) ?? this.effort
        for (const b of content) {
            if (b?.type === 'text' && typeof b.text === 'string' && b.text.trim()) {
                this.entries.push({ kind: 'text', seq: this.seq++, at, text: clip(b.text, RUN_TEXT) })
            } else if (b?.type === 'tool_use' && typeof b.name === 'string') {
                const step: RunStep = { kind: 'step', seq: this.seq++, tool: b.name, label: stepLabel(b.name, b.input), at, result: null, error: false, done: false }
                this.steps++
                this.entries.push(step)
                if (typeof b.id === 'string') {
                    this.pending.set(b.id, step)
                }
            }
        }
    }
}

/** The meta file Claude Code writes beside an agent's transcript. */
export function agentMetaFile (transcript: string): string {
    return transcript.replace(/\.jsonl$/, '.meta.json')
}
