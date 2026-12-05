/**
 * Plugin-owned metadata (pins, archive, renames, group labels, collapsed groups). Kept outside Claude's own
 * transcripts so the plugin never rewrites ~/.claude data.
 */
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'

export interface SessionMeta {
    pinned?: boolean
    archived?: boolean
    title?: string
    /** User-defined group; labelled sessions are grouped under it instead of their project. */
    label?: string
    /** Session colour (an ANSI colour name of the terminal scheme); defaults to none. */
    color?: string
}

export interface PluginState {
    version: 1
    sessions: Record<string, SessionMeta>
    /** Collapsed sidebar groups, by group key (`project:…`, `label:…`, `pinned`). */
    collapsedProjects: string[]
    /** Groups the user opened that start folded on their own (projects idle for weeks). */
    expandedGroups?: string[]
    /** Group keys in the order the user dragged them into. */
    groupOrder?: string[]
    /** Session ids per group key, in the order the user dragged them into. */
    sessionOrder?: Record<string, string[]>
}

export function stateDir (): string {
    const base = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config')
    return path.join(base, 'tabby-claude-sessions')
}

export function stateFile (): string {
    return path.join(stateDir(), 'state.json')
}

export function loadState (file = stateFile()): PluginState {
    try {
        const raw = JSON.parse(fs.readFileSync(file, 'utf8'))
        if (raw?.version === 1 && typeof raw.sessions === 'object') {
            const strings = (v: unknown): string[] | undefined => Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : undefined
            const sessionOrder: Record<string, string[]> = {}
            if (raw.sessionOrder && typeof raw.sessionOrder === 'object') {
                for (const [key, ids] of Object.entries(raw.sessionOrder)) {
                    const list = strings(ids)
                    if (list?.length) {
                        sessionOrder[key] = list
                    }
                }
            }
            return {
                version: 1,
                sessions: raw.sessions,
                collapsedProjects: Array.isArray(raw.collapsedProjects) ? raw.collapsedProjects : [],
                groupOrder: strings(raw.groupOrder),
                expandedGroups: strings(raw.expandedGroups),
                sessionOrder,
            }
        }
    } catch {
        // missing or unreadable: start fresh
    }
    return { version: 1, sessions: {}, collapsedProjects: [] }
}

export function saveState (state: PluginState, file = stateFile()): void {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    const tmp = `${file}.${process.pid}.tmp`
    fs.writeFileSync(tmp, JSON.stringify(state, null, 2), { mode: 0o600 })
    fs.renameSync(tmp, file)
}

/** Folded by you, or folded by default (`byDefault`) and not opened by you since. */
export function isGroupCollapsed (state: PluginState, key: string, byDefault = false): boolean {
    return state.collapsedProjects.includes(key) || (byDefault && !(state.expandedGroups ?? []).includes(key))
}

/** Remembers a fold or unfold; an unfold also outlasts a group's default fold. */
export function setGroupCollapsed (state: PluginState, key: string, collapsed: boolean): void {
    const folded = state.collapsedProjects.filter(k => k !== key)
    const opened = (state.expandedGroups ?? []).filter(k => k !== key)
    ;(collapsed ? folded : opened).push(key)
    state.collapsedProjects = folded
    state.expandedGroups = opened.slice(-200)
}
