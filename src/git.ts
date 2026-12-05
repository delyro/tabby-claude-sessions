/**
 * Git state of a session's working directory: branch, upstream, uncommitted changes and the last
 * commit. Read-only: `git` runs with optional locks off, so it never competes with Claude or you
 * for the index lock. Bounded by a timeout, an output cap and a file limit.
 */
import { execFile } from 'child_process'
import * as fs from 'fs'

export const GIT_FILES_LIMIT = 200
const TIMEOUT_MS = 3000
const MAX_BUFFER = 2 * 1024 * 1024

export type GitChange = 'modified' | 'added' | 'deleted' | 'renamed' | 'untracked' | 'conflict'

export interface GitFile {
    /** Path relative to the repository root. */
    path: string
    change: GitChange
    staged: boolean
    added: number
    removed: number
}

export interface GitContext {
    root: string
    branch: string | null
    /** Short commit id when HEAD is detached. */
    detached: string | null
    upstream: string | null
    ahead: number
    behind: number
    files: GitFile[]
    /** True when there were more changed files than GIT_FILES_LIMIT. */
    truncated: boolean
    lastCommit: { hash: string, subject: string, at: number } | null
}

export function git (cwd: string, args: string[], maxBuffer = MAX_BUFFER): Promise<string> {
    return new Promise((resolve, reject) => {
        execFile('git', ['-C', cwd, '-c', 'core.quotepath=off', ...args], {
            timeout: TIMEOUT_MS,
            maxBuffer,
            env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' },
            windowsHide: true,
        }, (error, stdout) => error ? reject(error) : resolve(stdout))
    })
}

/** Parses `git status --porcelain=v2 --branch` (newline separated). */
export function parseStatus (text: string): Omit<GitContext, 'root' | 'lastCommit'> {
    const out: Omit<GitContext, 'root' | 'lastCommit'> = { branch: null, detached: null, upstream: null, ahead: 0, behind: 0, files: [], truncated: false }
    for (const line of text.split('\n')) {
        if (line.startsWith('# branch.head ')) {
            const head = line.slice(14).trim()
            out.branch = head === '(detached)' ? null : head
        } else if (line.startsWith('# branch.oid ')) {
            out.detached = line.slice(13, 20)
        } else if (line.startsWith('# branch.upstream ')) {
            out.upstream = line.slice(18).trim()
        } else if (line.startsWith('# branch.ab ')) {
            const m = /\+(\d+) -(\d+)/.exec(line)
            out.ahead = m ? +m[1] : 0
            out.behind = m ? +m[2] : 0
        } else if (/^[12u?] /.test(line)) {
            if (out.files.length >= GIT_FILES_LIMIT) {
                out.truncated = true
                continue
            }
            out.files.push(statusFile(line))
        }
    }
    if (out.branch) {
        out.detached = null
    }
    return out
}

function statusFile (line: string): GitFile {
    const kind = line[0]
    if (kind === '?') {
        return { path: line.slice(2), change: 'untracked', staged: false, added: 0, removed: 0 }
    }
    const parts = line.split(' ')
    const xy = parts[1]
    if (kind === 'u') {
        return { path: parts.slice(10).join(' '), change: 'conflict', staged: false, added: 0, removed: 0 }
    }
    // "1 XY sub mH mI mW hH hI path" or "2 XY sub mH mI mW hH hI Xscore path\torig"
    const path = kind === '2' ? parts.slice(9).join(' ').split('\t')[0] : parts.slice(8).join(' ')
    const code = xy[0] !== '.' ? xy[0] : xy[1]
    const change: GitChange = code === 'A' ? 'added' : code === 'D' ? 'deleted' : code === 'R' || code === 'C' ? 'renamed' : 'modified'
    return { path, change, staged: xy[0] !== '.', added: 0, removed: 0 }
}

/** Adds line counts from `git diff --numstat HEAD` to the matching files. */
export function applyNumstat (files: GitFile[], text: string): void {
    const byPath = new Map(files.map(f => [f.path, f]))
    for (const line of text.split('\n')) {
        const [a, r, ...rest] = line.split('\t')
        let path = rest.join('\t')
        // Renames appear as "old => new" or "dir/{old => new}/file".
        if (path.includes(' => ')) {
            path = path.replace(/\{[^}]* => ([^}]*)\}/, '$1').replace(/^.* => /, '').replace(/\/\//g, '/')
        }
        const f = byPath.get(path)
        if (f) {
            f.added = a === '-' ? 0 : parseInt(a, 10) || 0
            f.removed = r === '-' ? 0 : parseInt(r, 10) || 0
        }
    }
}

/** Why a session has no Git details: its folder is no repository, is gone, or git did not run. */
export interface GitMissing {
    missing: 'repo' | 'folder' | 'git'
}

export type GitResult = GitContext | GitMissing

export function isGitMissing (r: GitResult | null): r is GitMissing {
    return !!r && 'missing' in r
}

/** A failed `git rev-parse`: git itself absent or too slow, or simply no repository here. Exported for tests. */
export function gitFailure (error: any, folderExists: boolean): GitMissing {
    if (error?.code === 'ENOENT' || error?.killed || error?.signal) {
        return { missing: 'git' }
    }
    return { missing: folderExists ? 'repo' : 'folder' }
}

export async function readGitContext (cwd: string): Promise<GitResult> {
    let root: string
    try {
        root = (await git(cwd, ['rev-parse', '--show-toplevel'])).trim()
    } catch (error) {
        return gitFailure(error, fs.existsSync(cwd))
    }
    if (!root) {
        return { missing: 'repo' }
    }
    const [status, numstat, log] = await Promise.all([
        git(root, ['status', '--porcelain=v2', '--branch', '--untracked-files=normal']).catch(() => ''),
        git(root, ['diff', '--numstat', 'HEAD']).catch(() => ''),
        git(root, ['log', '-1', '--format=%h%x00%s%x00%ct']).catch(() => ''),
    ])
    const parsed = parseStatus(status)
    applyNumstat(parsed.files, numstat)
    const [hash, subject, at] = log.trim().split('\0')
    return {
        root,
        ...parsed,
        lastCommit: hash ? { hash, subject: (subject ?? '').slice(0, 200), at: (parseInt(at, 10) || 0) * 1000 } : null,
    }
}
