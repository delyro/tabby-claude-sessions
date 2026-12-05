/**
 * Session state for Claude sessions started from Tabby comes from Claude Code
 * hooks, injected per launch with `--settings` (the user's own settings files are
 * never modified). Each hook drops the first 4 KB of its JSON input into a private
 * spool directory; the plugin reads only identifiers from it, then deletes it.
 * The status line command snapshots Claude's status JSON (context window and
 * subscription rate limits) the same way.
 */
import * as fs from 'fs'
import * as path from 'path'

import { shellQuote } from './command'
import { SESSION_ID_RE } from './parser'

export type LiveState = 'starting' | 'working' | 'needs-input' | 'done' | 'ended'

export interface HookEvent {
    sessionId: string
    event: string
    launchId: string | null
    at: number
    notificationType: string | null
    toolName: string | null
    message: string | null
    /** What the tool would do: a command, file, URL or question (first line, clipped). */
    detail: string | null
    /** The subagent a SubagentStart/SubagentStop event is about. */
    agentId: string | null
}

export interface SessionLive {
    sessionId: string
    state: LiveState
    since: number
    /** Why Claude is waiting, e.g. "Wants to use Bash". */
    reason: string | null
    /** What it is waiting to do, e.g. the Bash command; only while it needs input. */
    detail: string | null
    launchId: string | null
    /** When the current Claude process started (SessionStart). */
    startedAt: number | null
    /** Last turn finished and nobody has looked at it yet. */
    unseen: boolean
    /** Subagents started and not yet stopped. */
    agents: string[]
    /** The main thread ended its turn (Stop) and has not started another. */
    mainStopped?: boolean
}

export interface RateWindow {
    usedPercentage: number
    resetsAt: number
}

export interface StatusSnapshot {
    launchId: string
    sessionId: string | null
    at: number
    contextUsedPercentage: number | null
    contextTokens: number | null
    contextWindowSize: number | null
    modelName: string | null
    fiveHour: RateWindow | null
    sevenDay: RateWindow | null
}

export const HOOK_EVENTS = [
    'SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'PostToolUseFailure',
    'PermissionRequest', 'PermissionDenied', 'Notification', 'Elicitation', 'Stop', 'SessionEnd',
    'SubagentStart', 'SubagentStop',
] as const

const LAUNCH_ID_RE = /^[A-Za-z0-9-]{1,64}$/

export interface SpoolPaths {
    root: string
    events: string
    status: string
    settings: string
}

export function spoolPaths (base: string): SpoolPaths {
    return {
        root: base,
        events: path.join(base, 'events'),
        status: path.join(base, 'status'),
        settings: path.join(base, 'claude-settings.json'),
    }
}

/**
 * Builds the JSON passed to `claude --settings`. `userStatusLine` is the user's own
 * status line command, if any; it keeps running and its output is still shown.
 */
export function buildClaudeSettings (paths: SpoolPaths, userStatusLine: string | null): any {
    // Each hook runs in its own shell, so $$ keeps names unique within the same second.
    const hookCommand = `umask 077; f=${shellQuote(paths.events)}/"$(date +%s)-$$-\${TABBY_CLAUDE_LAUNCH:-ext}.json"; head -c 4096 > "$f.tmp" && mv -f "$f.tmp" "$f"`
    const statusFile = `f=${shellQuote(paths.status)}/"\${TABBY_CLAUDE_LAUNCH:-ext}.json"`
    const statusCommand = userStatusLine
        // The user's command runs in a subshell, so "a && b" or "a; b" still all read the status JSON.
        ? `umask 077; ${statusFile}; tee "$f.tmp" | (${userStatusLine}
); mv -f "$f.tmp" "$f"`
        : `umask 077; ${statusFile}; cat > "$f.tmp"; mv -f "$f.tmp" "$f"`

    const hooks: Record<string, any[]> = {}
    for (const event of HOOK_EVENTS) {
        hooks[event] = [{ matcher: '', hooks: [{ type: 'command', command: hookCommand, timeout: 5 }] }]
    }
    return {
        hooks,
        statusLine: { type: 'command', command: statusCommand, padding: 0 },
    }
}

function pick (raw: string, key: string): string | null {
    // Field-wise extraction tolerates the 4 KB truncation that can cut the JSON short.
    const m = new RegExp(`"${key}"\\s*:\\s*"((?:[^"\\\\]|\\\\.){0,400})"`).exec(raw)
    if (!m) {
        return null
    }
    try {
        return JSON.parse(`"${m[1]}"`)
    } catch {
        return m[1]
    }
}

export function parseHookEvent (raw: string, fileName: string, at: number): HookEvent | null {
    const sessionId = pick(raw, 'session_id')
    const event = pick(raw, 'hook_event_name')
    if (!sessionId || !SESSION_ID_RE.test(sessionId) || !event) {
        return null
    }
    const launch = fileName.replace(/\.json$/, '').split('-').slice(2).join('-') || null
    return {
        sessionId,
        event,
        launchId: launch && launch !== 'ext' && LAUNCH_ID_RE.test(launch) ? launch : null,
        at,
        notificationType: pick(raw, 'notification_type'),
        toolName: pick(raw, 'tool_name'),
        message: pick(raw, 'message')?.slice(0, 200) ?? null,
        detail: toolDetail(raw),
        agentId: pick(raw, 'agent_id')?.slice(0, 64) ?? null,
    }
}

/** The most telling field of a tool's input, read from the (possibly truncated) hook JSON. */
function toolDetail (raw: string): string | null {
    for (const key of ['command', 'file_path', 'notebook_path', 'url', 'question', 'pattern', 'query', 'description', 'prompt']) {
        const value = pick(raw, key)
        if (value && value.trim()) {
            const line = value.trim().split('\n')[0]
            return line.length > 300 ? line.slice(0, 299) + '…' : line
        }
    }
    return null
}

/** Pure transition function: the session state after one hook event. */
export function reduce (prev: SessionLive | undefined, e: HookEvent): SessionLive {
    const base: SessionLive = prev ?? {
        sessionId: e.sessionId,
        state: 'starting',
        since: e.at,
        reason: null,
        detail: null,
        launchId: e.launchId,
        startedAt: null,
        unseen: false,
        agents: [],
    }
    const next: SessionLive = { ...base, launchId: e.launchId ?? base.launchId, agents: base.agents ?? [] }
    const to = (state: LiveState, reason: string | null = null, detail: string | null = null): SessionLive => {
        if (state !== next.state) {
            next.since = e.at
        }
        next.state = state
        next.reason = reason
        next.detail = detail
        next.unseen = state === 'done' ? (base.state !== 'done' || base.unseen) : state === 'needs-input'
        return next
    }

    // Tool events from inside a subagent carry its id. They must not undo the main thread's state:
    // after the main turn ended, a background agent's tool calls would otherwise leave it "working".
    const inAgent = !!e.agentId && e.event !== 'SubagentStart' && e.event !== 'SubagentStop'
    if (inAgent && /^(PreToolUse|PostToolUse|PostToolUseFailure|PermissionDenied)$/.test(e.event) && e.toolName !== 'AskUserQuestion') {
        // Leaving a permission prompt an agent asked for: back to what the main thread was doing.
        return base.state === 'needs-input' ? to(next.mainStopped ? 'done' : 'working') : next
    }
    if (!inAgent && /^(UserPromptSubmit|PreToolUse|PostToolUse|PostToolUseFailure)$/.test(e.event)) {
        next.mainStopped = false
    }

    switch (e.event) {
        case 'SessionStart':
            next.startedAt = e.at
            return to(base.state === 'working' ? 'working' : 'starting')
        case 'PreToolUse':
            if (e.toolName === 'AskUserQuestion') {
                return to('needs-input', 'Has a question for you', e.detail)
            }
            return to('working')
        case 'UserPromptSubmit':
        case 'PostToolUse':
        case 'PostToolUseFailure':
        case 'PermissionDenied':
            return to('working')
        case 'PermissionRequest':
            return to('needs-input', e.toolName ? `Wants to use ${e.toolName}` : 'Waiting for permission', e.detail)
        case 'Elicitation':
            return to('needs-input', 'Has a question for you', e.message ?? e.detail)
        case 'Notification':
            if (e.notificationType === 'permission_prompt' || e.notificationType === 'elicitation_dialog') {
                // The Notification follows a PermissionRequest; keep the tool and command already known.
                if (base.state === 'needs-input' && base.detail) {
                    return to('needs-input', base.reason, base.detail)
                }
                return to('needs-input', e.message || 'Waiting for your input', e.detail)
            }
            return next
        case 'SubagentStart':
            // An agent working on its own does not change what the session itself is doing.
            if (e.agentId && !next.agents.includes(e.agentId)) {
                next.agents = [...next.agents, e.agentId].slice(-20)
            }
            return next
        case 'SubagentStop':
            next.agents = e.agentId ? next.agents.filter(id => id !== e.agentId) : next.agents.slice(1)
            return next
        case 'Stop':
            next.mainStopped = true
            return to('done')
        case 'SessionEnd':
            next.agents = []
            return to('ended')
        default:
            return next
    }
}

function num (v: unknown): number | null {
    return typeof v === 'number' && Number.isFinite(v) ? v : null
}

function rateWindow (v: any): RateWindow | null {
    const used = num(v?.used_percentage)
    const resets = num(v?.resets_at)
    return used !== null && resets !== null ? { usedPercentage: used, resetsAt: resets * 1000 } : null
}

export function parseStatus (raw: string, launchId: string, at: number): StatusSnapshot | null {
    let data: any
    try {
        data = JSON.parse(raw)
    } catch {
        return null
    }
    const sessionId = typeof data?.session_id === 'string' && SESSION_ID_RE.test(data.session_id) ? data.session_id : null
    const ctx = data?.context_window
    return {
        launchId,
        sessionId,
        at,
        contextUsedPercentage: num(ctx?.used_percentage),
        contextTokens: num(ctx?.total_input_tokens),
        contextWindowSize: num(ctx?.context_window_size),
        modelName: typeof data?.model?.display_name === 'string' ? data.model.display_name.slice(0, 60) : null,
        fiveHour: rateWindow(data?.rate_limits?.five_hour),
        sevenDay: rateWindow(data?.rate_limits?.seven_day),
    }
}

/** Reads the user's own status line command so the injected one can chain to it. */
export function readUserStatusLine (claudeDir: string): string | null {
    for (const file of ['settings.local.json', 'settings.json']) {
        try {
            const data = JSON.parse(fs.readFileSync(path.join(claudeDir, file), 'utf8'))
            const command = data?.statusLine?.command
            if (typeof command === 'string' && command.trim()) {
                return command.trim()
            }
        } catch {
            // missing or invalid
        }
    }
    return null
}
