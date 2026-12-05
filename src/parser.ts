/**
 * Pure, bounded readers for Claude Code transcripts (~/.claude/projects/<dir>/<id>.jsonl).
 * Transcript content is untrusted data: it is only ever rendered through Angular
 * interpolation (escaped), never executed or bound as HTML.
 */
import * as fs from 'fs'
import * as path from 'path'

export const SESSION_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const HEAD_BYTES = 128 * 1024
const TAIL_BYTES = 256 * 1024
const TEXT_LIMIT = 1200

/** The effort Claude Code recorded on an assistant reply, if it is a plain short word. */
export function effortOf (r: any): string | null {
    const e = r?.effort ?? r?.perTurnEffort
    return typeof e === 'string' && /^[a-z]{2,12}$/.test(e) ? e : null
}

export interface SessionSummary {
    id: string
    file: string
    projectKey: string
    cwd: string | null
    gitBranch: string | null
    model: string | null
    /** Reasoning effort of the latest reply (low, medium, high…), as Claude Code records it. */
    effort: string | null
    version: string | null
    aiTitle: string | null
    customTitle: string | null
    firstPrompt: string | null
    lastPrompt: string | null
    startedAt: number
    updatedAt: number
    size: number
    /** What the transcript ended on: a finished turn, a pending tool call, or a prompt awaiting a reply. */
    tailState: 'done' | 'tool' | 'prompt' | null
}

/** A user record that is a human prompt, not a tool result, meta record or slash-command echo. */
export function promptText (record: any): string | null {
    if (record?.type !== 'user' || record.isMeta || record.isSidechain) {
        return null
    }
    const content = record.message?.content
    let text: string | null = null
    if (typeof content === 'string') {
        text = content
    } else if (Array.isArray(content)) {
        if (content.some((b: any) => b?.type === 'tool_result')) {
            return null
        }
        text = content.filter((b: any) => b?.type === 'text' && typeof b.text === 'string').map((b: any) => b.text).join('\n')
    }
    text = text?.trim() ?? null
    if (!text || text.startsWith('<') || text.startsWith('Caveat:')) {
        return null
    }
    return clip(text)
}

export function clip (text: string, limit = TEXT_LIMIT): string {
    const t = text.replace(/\r/g, '')
    return t.length > limit ? t.slice(0, limit - 1).trimEnd() + '…' : t
}

function parseLines (chunk: string, dropFirst: boolean, dropLast: boolean): any[] {
    const lines = chunk.split('\n')
    if (dropFirst) {
        lines.shift()
    }
    if (dropLast) {
        lines.pop()
    }
    const out: any[] = []
    for (const line of lines) {
        if (!line.trim()) {
            continue
        }
        try {
            out.push(JSON.parse(line))
        } catch {
            // partial or corrupt line: ignore
        }
    }
    return out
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

function ts (record: any): number | null {
    if (typeof record?.timestamp !== 'string') {
        return null
    }
    const value = Date.parse(record.timestamp)
    return Number.isFinite(value) ? value : null
}

/** Reads only the head and tail of a transcript, so listing stays fast for multi-MB files. */
export async function readSummary (file: string, projectKey: string): Promise<SessionSummary | null> {
    const id = path.basename(file, '.jsonl')
    if (!SESSION_ID_RE.test(id)) {
        return null
    }
    const stat = await fs.promises.stat(file)
    if (!stat.isFile() || stat.size === 0) {
        return null
    }

    let head: any[]
    let tail: any[]
    if (stat.size <= HEAD_BYTES + TAIL_BYTES) {
        head = parseLines(await readRange(file, 0, stat.size), false, false)
        tail = head
    } else {
        head = parseLines(await readRange(file, 0, HEAD_BYTES), false, true)
        tail = parseLines(await readRange(file, stat.size - TAIL_BYTES, TAIL_BYTES), true, false)
    }

    const summary: SessionSummary = {
        id,
        file,
        projectKey,
        cwd: null,
        gitBranch: null,
        model: null,
        effort: null,
        version: null,
        aiTitle: null,
        customTitle: null,
        firstPrompt: null,
        lastPrompt: null,
        startedAt: stat.birthtimeMs || stat.mtimeMs,
        updatedAt: stat.mtimeMs,
        size: stat.size,
        tailState: null,
    }

    let firstTs: number | null = null
    for (const r of head) {
        firstTs ??= ts(r)
        summary.cwd ??= typeof r.cwd === 'string' ? r.cwd : null
        summary.version ??= typeof r.version === 'string' ? r.version : null
        summary.firstPrompt ??= promptText(r)
        if (summary.cwd && summary.firstPrompt && firstTs) {
            break
        }
    }

    let lastTs: number | null = null
    for (const r of tail) {
        lastTs = ts(r) ?? lastTs
        if (r.type === 'custom-title' && typeof r.customTitle === 'string') {
            summary.customTitle = clip(r.customTitle, 160)
        } else if (r.type === 'ai-title' && typeof r.aiTitle === 'string') {
            summary.aiTitle = clip(r.aiTitle, 160)
        } else if (r.type === 'summary' && typeof r.summary === 'string') {
            summary.aiTitle ??= clip(r.summary, 160)
        } else if (r.type === 'last-prompt' && typeof r.lastPrompt === 'string') {
            summary.lastPrompt = clip(r.lastPrompt)
        }
        if (typeof r.gitBranch === 'string' && r.gitBranch && r.gitBranch !== 'HEAD') {
            summary.gitBranch = r.gitBranch
        }
        if (r.type === 'assistant' && typeof r.message?.model === 'string' && !r.message.model.startsWith('<')) {
            summary.model = r.message.model
        }
        if (r.type === 'assistant' && !r.isSidechain) {
            summary.effort = effortOf(r) ?? summary.effort
        }
        if (typeof r.cwd === 'string') {
            summary.cwd = r.cwd
        }
        if (!r.isSidechain && r.type === 'assistant') {
            const reason = r.message?.stop_reason
            summary.tailState = reason === 'tool_use' ? 'tool' : reason ? 'done' : summary.tailState
        } else if (!r.isSidechain && r.type === 'user' && !r.isMeta) {
            summary.tailState = 'prompt'
        }
        const prompt = promptText(r)
        if (prompt && !summary.lastPrompt) {
            summary.lastPrompt = prompt
        }
    }

    if (!summary.firstPrompt && !summary.customTitle && !summary.aiTitle) {
        return null
    }
    summary.startedAt = firstTs ?? summary.startedAt
    // Prefer the transcript's own clock: copies and backups rewrite mtime.
    summary.updatedAt = lastTs ?? stat.mtimeMs
    return summary
}

/** Lists project directories and their transcripts. */
export async function scanProjects (root: string): Promise<{ projectKey: string, files: string[] }[]> {
    let dirs: fs.Dirent[]
    try {
        dirs = await fs.promises.readdir(root, { withFileTypes: true })
    } catch {
        return []
    }
    const result: { projectKey: string, files: string[] }[] = []
    for (const dir of dirs) {
        if (!dir.isDirectory()) {
            continue
        }
        const full = path.join(root, dir.name)
        const entries = await fs.promises.readdir(full).catch(() => [] as string[])
        const files = entries.filter(f => f.endsWith('.jsonl') && SESSION_ID_RE.test(f.slice(0, -6))).map(f => path.join(full, f))
        if (files.length) {
            result.push({ projectKey: dir.name, files })
        }
    }
    return result
}
