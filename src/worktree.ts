/**
 * Claude Code's own git worktrees (`claude --worktree [name]`): it creates them in
 * `<repo>/.claude/worktrees/<name>` on a branch `worktree-<name>`, and removes clean ones when the
 * session exits. A session in one belongs with its repository, not in a project of its own.
 */
import * as fs from 'fs'
import * as path from 'path'

export interface Worktree {
    name: string
    /** The worktree folder. */
    path: string
    /** The repository it was made from. */
    root: string
    branch: string
}

const WORKTREE_RE = /^(.+?)\/\.claude\/worktrees\/([^/]+)(?:\/.*)?$/
const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,59}$/

/** The Claude worktree a folder is in, or null. */
export function worktreeOf (cwd: string | null | undefined): Worktree | null {
    const m = cwd ? WORKTREE_RE.exec(cwd.replace(/\/+$/, '')) : null
    if (!m || !NAME_RE.test(m[2])) {
        return null
    }
    return { name: m[2], path: `${m[1]}/.claude/worktrees/${m[2]}`, root: m[1], branch: `worktree-${m[2]}` }
}

/** How Claude Code names a folder's project directory under ~/.claude/projects. */
export function projectKeyOf (cwd: string): string {
    return cwd.replace(/[^A-Za-z0-9]/g, '-')
}

/** A name `claude --worktree` accepts; anything else is left for Claude to choose. */
export function validWorktreeName (name: string | null | undefined): boolean {
    return !!name && NAME_RE.test(name)
}

/** A folder Claude can make a worktree from: inside a git checkout. */
export function isGitCheckout (cwd: string | null | undefined): boolean {
    return !!cwd && fs.existsSync(path.join(cwd, '.git'))
}
