/**
 * What a session's context is made of, which MCP connectors it had and which files it wrote,
 * reconstructed from the transcript. Claude Code records the request shape (system prompt and
 * tool definitions) and attachment deltas (MCP servers, deferred tools, skills, memory files);
 * token counts per category are estimates (about four characters per token), and "Messages" is
 * whatever the measured context holds beyond them.
 */
import * as fs from 'fs'

const CHUNK = 4 * 1024 * 1024
const AGENT_CALLS_LIMIT = 50
/** A single line longer than this (a pasted image, a huge tool result) is skipped. */
const MAX_LINE = 8 * 1024 * 1024
const RELEVANT = /"type":"(api-request-shape|attachment|assistant|user)"/
const OUTPUTS_LIMIT = 300
/** Calibrated against Claude's /context: tool schemas and prompts average about 3.1 characters per token. */
const CHARS_PER_TOKEN = 3.1
const PLAN_MAX_CHARS = 200_000
const PLAN_TASKS_LIMIT = 100

export type ContextPartKey = 'messages' | 'mcpTools' | 'systemTools' | 'systemPrompt' | 'skills' | 'mcpInstructions' | 'memory'

export interface ContextPart {
    key: ContextPartKey
    label: string
    tokens: number
}

export interface Connector {
    /** Normalised server id, as used in `mcp__<id>__<tool>` names. */
    id: string
    label: string
    tools: number
    deferred: number
    calls: number
    status: 'connected' | 'pending' | 'failed'
}

export interface OutputFile {
    path: string
    added: number
    removed: number
    created: boolean
    edits: number
    lastAt: number
}

export interface MemoryFile {
    path: string
    kind: string
    tokens: number
}

export type PlanStatus = 'pending' | 'in_progress' | 'completed'

export interface PlanTask {
    id: string
    subject: string
    /** Present-tense label Claude shows while the task runs, e.g. "Installing Phaser". */
    activeForm: string | null
    status: PlanStatus
}

export interface SessionPlan {
    tasks: PlanTask[]
    /** The plan approved in plan mode (ExitPlanMode), as Markdown; clipped to PLAN_MAX_CHARS. */
    text: string | null
    title: string | null
}

/** The last `/context` the user ran in the session, as Claude Code printed it. */
export interface ContextReport {
    at: number
    /** Model id from the report's "Model:" line, e.g. claude-opus-5-5. */
    model: string | null
    used: number
    window: number
    /** Category label → tokens, e.g. "System tools" → 12300. */
    categories: Record<string, number>
}

/** Per-part correction factors learned from a /context report: Claude's tokens ÷ our estimate. */
export interface Calibration {
    at: number
    factors: Partial<Record<ContextPartKey, number>>
}

/** A subagent as the parent transcript records it: the Agent (or older Task) call and its result. */
export interface AgentCall {
    toolUseId: string
    type: string
    description: string
    at: number
    agentId: string | null
    /** The call returned: the agent finished (or failed). Background agents return at once, unfinished. */
    finished: boolean
    failed: boolean
    durationMs: number | null
    toolUses: number | null
}

export interface SessionInsights {
    plan: SessionPlan
    agents: AgentCall[]
    /** When set, `fixed` was corrected with factors from a /context run at this time. */
    calibratedAt?: number
    contextReport: ContextReport | null
    /** Fixed parts of the context, without messages; null when the transcript has no request shape. */
    fixed: ContextPart[] | null
    memoryFiles: MemoryFile[]
    deferredMcpTools: number
    deferredSystemTools: number
    connectors: Connector[]
    outputs: OutputFile[]
}

export function estimateTokens (chars: number): number {
    return Math.round(chars / CHARS_PER_TOKEN)
}

/** `claude.ai Claude Docs` and `claude_ai_Claude_Docs` name the same server. */
export function serverId (name: string): string {
    return name.replace(/[^A-Za-z0-9]/g, '_')
}

/** Splits `mcp__<server>__<tool>`; returns null for built-in tools. */
export function mcpServerOf (toolName: string): string | null {
    if (!toolName.startsWith('mcp__')) {
        return null
    }
    const rest = toolName.slice(5)
    const end = rest.indexOf('__')
    return end > 0 ? rest.slice(0, end) : null
}

const UUID_RE = /^[0-9a-f]{8}_?[0-9a-f]{4}_?[0-9a-f]{4}_?[0-9a-f]{4}_?[0-9a-f]{12}$/i

/** Claude Desktop's own plumbing (`ccd_*`), not a connector the user added. */
export function isInternalServer (id: string): boolean {
    return /^ccd_/.test(id)
}

export function connectorLabel (id: string): string {
    if (UUID_RE.test(id.replace(/-/g, '_'))) {
        return `Connector ${id.slice(0, 8)}`
    }
    if (id.startsWith('claude_ai_')) {
        return `claude.ai ${id.slice(10).replace(/_/g, ' ')}`
    }
    if (id.startsWith('claude.ai ')) {
        return id
    }
    if (id.startsWith('plugin_')) {
        const parts = id.split('_')
        return parts.length > 2 ? parts.slice(2).join('_') : id
    }
    return id.replace(/_/g, ' ')
}

function patchCounts (patch: unknown): { added: number, removed: number } {
    let added = 0
    let removed = 0
    if (Array.isArray(patch)) {
        for (const hunk of patch) {
            for (const line of Array.isArray(hunk?.lines) ? hunk.lines : []) {
                if (typeof line !== 'string') {
                    continue
                }
                if (line.startsWith('+')) {
                    added++
                } else if (line.startsWith('-')) {
                    removed++
                }
            }
        }
    }
    return { added, removed }
}

function lineCount (text: unknown): number {
    if (typeof text !== 'string' || !text) {
        return 0
    }
    return text.split('\n').length - (text.endsWith('\n') ? 1 : 0)
}

/** Feed transcript records in order, then read `result()`. Pure, so it is unit-testable. */
export class InsightsBuilder {
    private systemChars: number | null = null
    private toolChars = new Map<string, number>()
    private systemToolChars = 0
    private shapeTools = new Set<string>()
    private deferred = new Set<string>()
    private pending = new Set<string>()
    private failed = new Set<string>()
    private instructions = new Map<string, { label: string, chars: number }>()
    private skillChars = 0
    private memory = new Map<string, MemoryFile>()
    private calls = new Map<string, number>()
    private outputs = new Map<string, OutputFile>()
    private writeTools = new Map<string, string>()
    private tasks = new Map<string, PlanTask>()
    private pendingCreates = new Map<string, PlanTask>()
    private planText: string | null = null
    private report: ContextReport | null = null
    private agentCalls = new Map<string, AgentCall>()

    add (r: any): void {
        const at = typeof r?.timestamp === 'string' ? Date.parse(r.timestamp) || 0 : 0
        switch (r?.type) {
            case 'api-request-shape':
                this.shape(r.shape)
                return
            case 'attachment':
                this.attachment(r.attachment)
                return
            case 'assistant':
                for (const c of Array.isArray(r.message?.content) ? r.message.content : []) {
                    if (c?.type !== 'tool_use' || typeof c.name !== 'string') {
                        continue
                    }
                    const server = mcpServerOf(c.name)
                    if (server) {
                        this.calls.set(server, (this.calls.get(server) ?? 0) + 1)
                    }
                    this.planTool(c)
                    if ((c.name === 'Agent' || c.name === 'Task') && !r.isSidechain && typeof c.id === 'string') {
                        this.agentCall(c, at)
                    }
                    const target = c.input?.file_path ?? c.input?.notebook_path
                    if (/^(Edit|Write|MultiEdit|NotebookEdit)$/.test(c.name) && typeof target === 'string') {
                        this.writeTools.set(c.id, target)
                        this.touch(target, at)
                    }
                }
                return
            case 'user':
                if (r.isMeta && typeof r.message?.content === 'string' && r.message.content.startsWith('## Context Usage')) {
                    this.report = parseContextReport(r.message.content, at) ?? this.report
                    return
                }
                this.toolResult(r, at)
        }
    }

    /** Task list tools: TaskCreate/TaskUpdate (current) and TodoWrite (older Claude Code). */
    private planTool (c: any): void {
        const input = c.input ?? {}
        const status = (v: unknown): PlanStatus | null => v === 'pending' || v === 'in_progress' || v === 'completed' ? v : null
        const text = (v: unknown): string | null => typeof v === 'string' && v.trim() ? v.trim().slice(0, 300) : null
        switch (c.name) {
            case 'TaskCreate': {
                const subject = text(input.subject)
                if (subject) {
                    // The id comes with the tool result; until then the call id stands in.
                    this.pendingCreates.set(c.id, { id: c.id, subject, activeForm: text(input.activeForm), status: 'pending' })
                }
                return
            }
            case 'TaskUpdate': {
                const task = this.tasks.get(String(input.taskId))
                if (!task) {
                    return
                }
                if (input.status === 'deleted') {
                    this.tasks.delete(task.id)
                    return
                }
                task.status = status(input.status) ?? task.status
                task.subject = text(input.subject) ?? task.subject
                task.activeForm = text(input.activeForm) ?? task.activeForm
                return
            }
            case 'TodoWrite':
                if (Array.isArray(input.todos)) {
                    this.tasks.clear()
                    input.todos.slice(0, PLAN_TASKS_LIMIT).forEach((t: any, i: number) => {
                        const subject = text(t?.content)
                        if (subject) {
                            this.tasks.set(`todo-${i}`, { id: `todo-${i}`, subject, activeForm: text(t.activeForm), status: status(t.status) ?? 'pending' })
                        }
                    })
                }
                return
            case 'ExitPlanMode':
                if (typeof input.plan === 'string' && input.plan.trim()) {
                    this.planText = input.plan.slice(0, PLAN_MAX_CHARS)
                }
        }
    }

    private shape (shape: any): void {
        if (!shape) {
            return
        }
        if (Array.isArray(shape.system)) {
            this.systemChars = shape.system.reduce((n: number, b: any) => n + (typeof b?.text === 'string' ? b.text.length : 0), 0)
        }
        if (Array.isArray(shape.tools)) {
            this.toolChars.clear()
            this.systemToolChars = 0
            this.shapeTools.clear()
            for (const tool of shape.tools) {
                const name = typeof tool?.name === 'string' ? tool.name : ''
                const chars = JSON.stringify(tool ?? '').length
                this.shapeTools.add(name)
                const server = mcpServerOf(name)
                if (server) {
                    this.toolChars.set(server, (this.toolChars.get(server) ?? 0) + chars)
                } else {
                    this.systemToolChars += chars
                }
            }
        }
    }

    private attachment (a: any): void {
        switch (a?.type) {
            case 'deferred_tools_delta':
                for (const n of a.addedNames ?? []) {
                    typeof n === 'string' && this.deferred.add(n)
                }
                for (const n of a.removedNames ?? []) {
                    this.deferred.delete(n)
                }
                this.pending = new Set((a.pendingMcpServers ?? []).map((s: any) => serverId(String(s?.name ?? s))))
                this.failed = new Set((a.failedMcpServers ?? []).map((s: any) => serverId(String(s?.name ?? s))))
                return
            case 'mcp_instructions_delta':
                (a.addedNames ?? []).forEach((name: unknown, i: number) => {
                    if (typeof name === 'string') {
                        const block = a.addedBlocks?.[i]
                        this.instructions.set(serverId(name), { label: name, chars: typeof block === 'string' ? block.length : 0 })
                    }
                })
                for (const name of a.removedNames ?? []) {
                    this.instructions.delete(serverId(String(name)))
                }
                return
            case 'skill_listing':
                if (typeof a.content === 'string') {
                    this.skillChars = a.isInitial ? a.content.length : this.skillChars + a.content.length
                }
                return
            case 'instructions':
                for (const f of a.files ?? []) {
                    if (typeof f?.path === 'string') {
                        this.memory.set(f.path, { path: f.path, kind: String(f.type ?? 'Memory'), tokens: estimateTokens(String(f.content ?? '').length) })
                    }
                }
        }
    }

    private agentCall (c: any, at: number): void {
        const clean = (v: unknown, max: number): string | null => typeof v === 'string' && v.trim() ? v.trim().replace(/\s+/g, ' ').slice(0, max) : null
        if (this.agentCalls.size >= AGENT_CALLS_LIMIT) {
            this.agentCalls.delete(this.agentCalls.keys().next().value!)
        }
        this.agentCalls.set(c.id, {
            toolUseId: c.id,
            type: clean(c.input?.subagent_type, 60) ?? 'general-purpose',
            description: clean(c.input?.description, 200) ?? '',
            at,
            agentId: null,
            finished: false,
            failed: false,
            durationMs: null,
            toolUses: null,
        })
    }

    private toolResult (r: any, at: number): void {
        const result = r.toolUseResult
        const content = Array.isArray(r.message?.content) ? r.message.content : []
        const block = content.find((c: any) => c?.type === 'tool_result')
        const toolUseId = block?.tool_use_id
        const agent = toolUseId ? this.agentCalls.get(toolUseId) : undefined
        if (agent) {
            const num = (v: unknown): number | null => typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null
            agent.agentId = typeof result?.agentId === 'string' ? result.agentId.slice(0, 64) : agent.agentId
            // A background launch answers straight away; only a returned agent has finished.
            agent.finished = result?.status !== 'async_launched' && result?.isAsync !== true
            agent.failed = block?.is_error === true || result?.status === 'failed' || result?.status === 'error'
            agent.durationMs = num(result?.totalDurationMs)
            agent.toolUses = num(result?.totalToolUseCount)
            return
        }
        const created = toolUseId ? this.pendingCreates.get(toolUseId) : undefined
        if (created) {
            this.pendingCreates.delete(toolUseId)
            const id = result?.task?.id
            if ((typeof id === 'string' || typeof id === 'number') && this.tasks.size < PLAN_TASKS_LIMIT) {
                this.tasks.set(String(id), { ...created, id: String(id) })
            }
            return
        }
        if (!result || typeof result !== 'object' || (toolUseId && !this.writeTools.has(toolUseId))) {
            return
        }
        const target = typeof result.filePath === 'string' ? result.filePath : this.writeTools.get(toolUseId)
        if (!target || (!('structuredPatch' in result) && result.type !== 'create')) {
            return
        }
        const out = this.touch(target, at)
        if (!out) {
            return
        }
        const { added, removed } = patchCounts(result.structuredPatch)
        if (result.type === 'create') {
            out.created = out.created || !out.edits
            out.added += added || lineCount(result.content)
            out.removed += removed
        } else {
            out.added += added
            out.removed += removed
        }
        out.edits++
    }

    private touch (file: string, at: number): OutputFile | null {
        let out = this.outputs.get(file)
        if (!out) {
            if (this.outputs.size >= OUTPUTS_LIMIT) {
                return null
            }
            out = { path: file, added: 0, removed: 0, created: false, edits: 0, lastAt: at }
            this.outputs.set(file, out)
        }
        if (at) {
            out.lastAt = Math.max(out.lastAt, at)
        }
        return out
    }

    result (): SessionInsights {
        const deferredNames = [...this.deferred].filter(n => !this.shapeTools.has(n))
        const ids = new Set<string>([...this.toolChars.keys(), ...this.instructions.keys(), ...this.calls.keys()])
        const deferredByServer = new Map<string, number>()
        for (const name of deferredNames) {
            const server = mcpServerOf(name)
            if (server) {
                ids.add(server)
                deferredByServer.set(server, (deferredByServer.get(server) ?? 0) + 1)
            }
        }
        const toolsByServer = new Map<string, number>()
        for (const name of this.shapeTools) {
            const server = mcpServerOf(name)
            if (server) {
                toolsByServer.set(server, (toolsByServer.get(server) ?? 0) + 1)
            }
        }
        const connectors: Connector[] = [...ids].filter(raw => !isInternalServer(serverId(raw))).map(raw => {
            const id = serverId(raw)
            return {
                id,
                label: connectorLabel(this.instructions.get(id)?.label ?? raw),
                tools: toolsByServer.get(raw) ?? 0,
                deferred: deferredByServer.get(raw) ?? 0,
                calls: this.calls.get(raw) ?? 0,
                status: this.failed.has(id) ? 'failed' as const : this.pending.has(id) ? 'pending' as const : 'connected' as const,
            }
        })
        // One entry per server even when the raw and normalised ids differ.
        const merged = new Map<string, Connector>()
        for (const c of connectors) {
            const prev = merged.get(c.id)
            merged.set(c.id, prev
                ? { ...prev, tools: prev.tools + c.tools, deferred: prev.deferred + c.deferred, calls: prev.calls + c.calls, label: prev.label.length >= c.label.length ? prev.label : c.label }
                : c)
        }

        const mcpToolChars = [...this.toolChars.values()].reduce((a, b) => a + b, 0)
        const instructionChars = [...this.instructions.values()].reduce((a, b) => a + b.chars, 0)
        const memoryTokens = [...this.memory.values()].reduce((a, b) => a + b.tokens, 0)
        const fixed: ContextPart[] | null = this.systemChars === null ? null : [
            { key: 'mcpTools', label: 'MCP tools', tokens: estimateTokens(mcpToolChars) },
            { key: 'systemTools', label: 'System tools', tokens: estimateTokens(this.systemToolChars) },
            { key: 'systemPrompt', label: 'System prompt', tokens: estimateTokens(this.systemChars) },
            { key: 'skills', label: 'Skills', tokens: estimateTokens(this.skillChars) },
            { key: 'mcpInstructions', label: 'MCP server instructions', tokens: estimateTokens(instructionChars) },
            { key: 'memory', label: 'Memory files', tokens: memoryTokens },
        ]

        const title = this.planText?.split('\n').map(l => l.replace(/^#+\s*/, '').trim()).find(Boolean)?.slice(0, 120) ?? null
        return {
            plan: { tasks: [...this.tasks.values()], text: this.planText, title },
            agents: [...this.agentCalls.values()].map(a => ({ ...a })),
            contextReport: this.report,
            fixed,
            memoryFiles: [...this.memory.values()],
            deferredMcpTools: deferredNames.filter(n => mcpServerOf(n)).length,
            deferredSystemTools: deferredNames.filter(n => !mcpServerOf(n)).length,
            connectors: [...merged.values()].sort((a, b) => b.calls - a.calls || a.label.localeCompare(b.label)),
            outputs: [...this.outputs.values()].filter(o => o.edits > 0 || o.added || o.removed).sort((a, b) => b.lastAt - a.lastAt),
        }
    }
}

function parseTokens (value: string): number | null {
    const m = /^~?\s*([\d.,]+)\s*([kKmM]?)$/.exec(value.trim())
    if (!m) {
        return null
    }
    const n = parseFloat(m[1].replace(/,/g, ''))
    return Math.round(n * (m[2].toLowerCase() === 'm' ? 1_000_000 : m[2].toLowerCase() === 'k' ? 1000 : 1))
}

/** Reads the totals and the "Estimated usage by category" table from `/context` output. */
export function parseContextReport (text: string, at: number): ContextReport | null {
    const total = /\*\*Tokens:\*\*\s*([\d.,]+[kKmM]?)\s*\/\s*([\d.,]+[kKmM]?)/.exec(text)
    const used = total ? parseTokens(total[1]) : null
    const window = total ? parseTokens(total[2]) : null
    if (used === null || window === null || !window) {
        return null
    }
    const categories: Record<string, number> = {}
    const start = text.indexOf('### Estimated usage by category')
    const section = start >= 0 ? text.slice(start).split(/\n###\s/)[0] : ''
    for (const line of section.split('\n')) {
        const cells = line.split('|').map(c => c.trim()).filter(Boolean)
        if (cells.length >= 2 && cells[0] !== 'Category' && !/^-+$/.test(cells[0])) {
            const tokens = parseTokens(cells[1])
            if (tokens !== null) {
                categories[cells[0]] = tokens
            }
        }
    }
    const model = /\*\*Model:\*\*\s*([A-Za-z0-9.\-[\]]{1,80})/.exec(text)?.[1] ?? null
    return Object.keys(categories).length ? { at, model, used, window, categories } : null
}

/** Fixed context parts from a /context report, keyed like the transcript estimate. */
export function reportParts (report: ContextReport): ContextPart[] {
    const map: [ContextPartKey, string][] = [
        ['mcpTools', 'MCP tools'], ['systemTools', 'System tools'], ['systemPrompt', 'System prompt'],
        ['skills', 'Skills'], ['mcpInstructions', 'MCP server instructions'], ['memory', 'Memory files'],
    ]
    return map.filter(([, label]) => label in report.categories).map(([key, label]) => ({ key, label, tokens: report.categories[label] }))
}

/** Compares a session's estimate with its own /context report; null when they share no part. */
export function calibrationFrom (fixed: ContextPart[] | null, report: ContextReport | null): Calibration | null {
    if (!fixed || !report) {
        return null
    }
    const exact = new Map(reportParts(report).map(p => [p.key, p.tokens]))
    const factors: Partial<Record<ContextPartKey, number>> = {}
    for (const part of fixed) {
        const real = exact.get(part.key)
        // Small parts round too coarsely in /context ("1.5k") to teach anything.
        if (real && part.tokens >= 500) {
            factors[part.key] = Math.min(2, Math.max(0.5, real / part.tokens))
        }
    }
    return Object.keys(factors).length ? { at: report.at, factors } : null
}

export function applyCalibration (fixed: ContextPart[], calibration: Calibration): ContextPart[] {
    return fixed.map(p => ({ ...p, tokens: Math.round(p.tokens * (calibration.factors[p.key] ?? 1)) }))
}

/**
 * Context breakdown for the current fill: fixed parts from the transcript, messages as the
 * remainder, free space up to the window. Parts are scaled down if estimates exceed the fill.
 */
export function contextBreakdown (fixed: ContextPart[] | null, used: number, window: number, reserved = 0): { parts: ContextPart[], free: number } {
    const parts = (fixed ?? []).filter(p => p.tokens > 0).map(p => ({ ...p }))
    let fixedTotal = parts.reduce((a, b) => a + b.tokens, 0)
    if (fixedTotal > used && fixedTotal > 0) {
        const scale = used / fixedTotal
        parts.forEach(p => { p.tokens = Math.round(p.tokens * scale) })
        fixedTotal = parts.reduce((a, b) => a + b.tokens, 0)
    }
    parts.unshift({ key: 'messages', label: 'Messages', tokens: Math.max(0, used - fixedTotal) })
    return { parts, free: Math.max(0, window - used - reserved) }
}

/**
 * Follows one append-only transcript: the first update reads it all, later ones only the bytes
 * appended since, so a busy session costs a few kilobytes per refresh instead of a full re-parse.
 */
export class InsightsReader {
    private builder = new InsightsBuilder()
    private offset = 0
    private size = -1
    private mtime = 0
    private cached: SessionInsights | null = null

    constructor (readonly file: string) { }

    async read (): Promise<SessionInsights> {
        const stat = await fs.promises.stat(this.file)
        if (this.cached && stat.size === this.size && stat.mtimeMs === this.mtime) {
            return this.cached
        }
        if (stat.size < this.offset) {
            // Rewritten rather than appended: start over.
            this.builder = new InsightsBuilder()
            this.offset = 0
        }
        const handle = await fs.promises.open(this.file, 'r')
        try {
            let partial = ''
            let position = this.offset
            while (position < stat.size) {
                const length = Math.min(CHUNK, stat.size - position)
                const buffer = Buffer.alloc(length)
                const { bytesRead } = await handle.read(buffer, 0, length, position)
                if (!bytesRead) {
                    break
                }
                position += bytesRead
                const end = buffer.lastIndexOf(0x0a, bytesRead - 1)
                if (end < 0) {
                    partial += buffer.subarray(0, bytesRead).toString('utf8')
                    if (partial.length > MAX_LINE) {
                        partial = ''
                        this.offset = position
                    }
                    continue
                }
                const text = partial + buffer.subarray(0, end).toString('utf8')
                partial = buffer.subarray(end + 1, bytesRead).toString('utf8')
                for (const line of text.split('\n')) {
                    if (!line || !RELEVANT.test(line)) {
                        continue
                    }
                    try {
                        this.builder.add(JSON.parse(line))
                    } catch {
                        // corrupt line
                    }
                }
                // The next read resumes at the start of the unfinished last line.
                this.offset = position - Buffer.byteLength(partial)
            }
        } finally {
            await handle.close()
        }
        this.size = stat.size
        this.mtime = stat.mtimeMs
        this.cached = this.builder.result()
        return this.cached
    }
}

export async function readInsights (file: string): Promise<SessionInsights> {
    return new InsightsReader(file).read()
}
