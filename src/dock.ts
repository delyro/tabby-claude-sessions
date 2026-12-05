/** The sections of the detail dock under the session list, their order and visibility. */
export type DockSection = 'plan' | 'agents' | 'context' | 'mcp' | 'files' | 'outputs' | 'git'

export const DOCK_SECTIONS: { id: DockSection, label: string, description: string }[] = [
    { id: 'plan', label: 'Plan', description: 'Tasks Claude is working through and the plan approved in plan mode.' },
    { id: 'agents', label: 'Agents', description: 'Subagents the session started, what each was asked to do, how long it took, and which are still running.' },
    { id: 'context', label: 'Context', description: 'How full the context window is and what fills it.' },
    { id: 'mcp', label: 'MCP', description: 'MCP servers the session loaded and how often it called them.' },
    { id: 'files', label: 'Files', description: 'The session folder as a tree you can browse and filter; click a file to open it.' },
    { id: 'outputs', label: 'Outputs', description: 'Files Claude created or edited in the session.' },
    { id: 'git', label: 'Git', description: 'Branch, last commit and uncommitted changes in the session folder.' },
]

const IDS = DOCK_SECTIONS.map(s => s.id)

/** The saved order, cleaned up: unknown ids dropped, duplicates removed, sections added later put back. */
export function dockOrder (saved: unknown): DockSection[] {
    const out: DockSection[] = []
    for (const id of Array.isArray(saved) ? saved : []) {
        if (IDS.includes(id) && !out.includes(id)) {
            out.push(id)
        }
    }
    // A section the saved order does not know yet goes right after the one it follows by default.
    for (const id of IDS) {
        if (!out.includes(id)) {
            const before = IDS.slice(0, IDS.indexOf(id)).reverse().find(x => out.includes(x))
            out.splice(before ? out.indexOf(before) + 1 : 0, 0, id)
        }
    }
    return out
}

/** Visible sections in display order. */
export function visibleDock (order: unknown, hidden: unknown): DockSection[] {
    const off = new Set(Array.isArray(hidden) ? hidden : [])
    return dockOrder(order).filter(id => !off.has(id))
}

/** Moves a section one place up (-1) or down (+1). */
export function moveDock (order: unknown, id: DockSection, step: -1 | 1): DockSection[] {
    const out = dockOrder(order)
    const from = out.indexOf(id)
    const to = from + step
    if (from < 0 || to < 0 || to >= out.length) {
        return out
    }
    out.splice(from, 1)
    out.splice(to, 0, id)
    return out
}
