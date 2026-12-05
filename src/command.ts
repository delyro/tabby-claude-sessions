import { SESSION_ID_RE } from './parser'

import { validWorktreeName } from './worktree'

export type PermissionMode = 'default' | 'acceptEdits' | 'plan' | 'bypassPermissions'
export const PERMISSION_MODES: PermissionMode[] = ['default', 'acceptEdits', 'plan', 'bypassPermissions']
export const MODELS = ['', 'opus', 'sonnet', 'haiku'] as const

export interface LaunchSpec {
    mode: 'new' | 'resume' | 'fork' | 'continue'
    /** Existing session for resume/fork. */
    sessionId?: string
    /** Id assigned to a new session or fork, so the plugin can track it immediately. */
    newSessionId?: string
    model?: string
    permissionMode?: PermissionMode
    prompt?: string
    /** Extra settings file (hooks + status line) injected for this launch only. */
    settingsFile?: string
    /** Run in a Claude worktree: '' lets Claude name it, a name reuses or creates that one. */
    worktree?: string
}

/** POSIX single-quote escaping. */
export function shellQuote (value: string): string {
    if (/^[A-Za-z0-9_\-./=:@%+]+$/.test(value)) {
        return value
    }
    return `'${value.replace(/'/g, `'\\''`)}'`
}

/** Splits user-configured extra arguments on whitespace, honouring simple quotes. */
export function splitArgs (value: string): string[] {
    const out: string[] = []
    const re = /"([^"]*)"|'([^']*)'|(\S+)/g
    let m: RegExpExecArray | null
    while ((m = re.exec(value)) !== null) {
        out.push(m[1] ?? m[2] ?? m[3])
    }
    return out
}

export function claudeArgs (spec: LaunchSpec, extraArgs = ''): string[] {
    const args: string[] = []
    if (spec.settingsFile) {
        args.push('--settings', spec.settingsFile)
    }
    if ((spec.mode === 'resume' || spec.mode === 'fork') && (!spec.sessionId || !SESSION_ID_RE.test(spec.sessionId))) {
        throw new Error('Invalid session id')
    }
    if (spec.newSessionId && !SESSION_ID_RE.test(spec.newSessionId)) {
        throw new Error('Invalid new session id')
    }
    if (spec.mode === 'resume' || spec.mode === 'fork') {
        args.push('--resume', spec.sessionId!)
    }
    if (spec.mode === 'fork') {
        args.push('--fork-session')
    }
    if (spec.mode === 'continue') {
        args.push('--continue')
    }
    if (spec.newSessionId && (spec.mode === 'new' || spec.mode === 'fork')) {
        args.push('--session-id', spec.newSessionId)
    }
    if (spec.model && /^[a-z0-9.\-[\]]+$/i.test(spec.model)) {
        args.push('--model', spec.model)
    }
    if (spec.permissionMode && spec.permissionMode !== 'default' && PERMISSION_MODES.includes(spec.permissionMode)) {
        args.push('--permission-mode', spec.permissionMode)
    }
    if (spec.worktree !== undefined) {
        args.push('--worktree')
        if (validWorktreeName(spec.worktree)) {
            args.push(spec.worktree)
        }
    }
    args.push(...splitArgs(extraArgs))
    if (spec.prompt?.trim()) {
        args.push('--', spec.prompt.trim())
    }
    return args
}

/**
 * Builds the `-c` script for a login shell, so Claude sees the user's PATH and env.
 * With keepShell the tab drops into a normal shell after Claude exits.
 */
export function shellScript (claudePath: string, args: string[], shell: string, keepShell: boolean): string {
    const run = [claudePath.trim() || 'claude', ...args].map(shellQuote).join(' ')
    return keepShell ? `${run}; exec ${shellQuote(shell)} -l` : run
}

/** macOS's stock vim starts with syntax highlighting off unless ~/.vimrc turns it on. */
export const DEFAULT_EDITOR = "vim -R -c 'syntax on'"

/** Shell command opening `file` with a user-configured editor command such as `vim -R` or `nvim {file}`. */
export function editorScript (command: string, file: string): string {
    const base = command.trim() || DEFAULT_EDITOR
    return base.includes('{file}') ? base.split('{file}').join(shellQuote(file)) : `${base} ${shellQuote(file)}`
}
