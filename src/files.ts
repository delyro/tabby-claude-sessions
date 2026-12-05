/**
 * The Files section: every file of the session's folder as a browsable tree, with a filter.
 * Read-only. Inside a Git checkout the list comes from `git ls-files` (so .gitignore is honoured and
 * a big repository is quick); elsewhere a bounded walk skips the usual build and dependency folders.
 */
import * as fs from 'fs'
import * as path from 'path'
import { git } from './git'

/** More files than this are cut off; the list says so. */
export const FILES_LIMIT = 20000
/** Rows drawn at once; a narrower filter shows the rest. */
export const FILE_ROWS_LIMIT = 400
const WALK_DEPTH = 12
const SKIPPED = new Set(['.git', 'node_modules', 'dist', 'build', 'out', 'target', '.next', '.nuxt', '.cache', '.venv', 'venv', '__pycache__', '.gradle', '.idea', 'Pods', '.DS_Store'])

export interface FileList {
    root: string
    /** Paths relative to root, with "/" separators. */
    files: string[]
    /** True when the folder held more than FILES_LIMIT files. */
    truncated: boolean
}

export interface FileRow {
    kind: 'dir' | 'file'
    /** Path relative to the root; for a compacted folder chain, the deepest folder. */
    key: string
    depth: number
    name: string
    /** Files under a folder. */
    files: number
    collapsed: boolean
}

export interface FileRows {
    rows: FileRow[]
    /** Files that match the filter (all of them without one). */
    matches: number
    /** True when rows were cut at the limit. */
    capped: boolean
}

interface Node { name: string, key: string, dirs: Map<string, Node>, files: string[], count: number }

/** Words of a filter: a file matches when its path holds every word, in any case. */
export function filterWords (query: string): string[] {
    return query.toLowerCase().split(/\s+/).filter(Boolean)
}

/**
 * Flattens paths into the rows to draw: folders first, then files, each sorted by name; a folder that
 * holds only one folder shares a row ("src/components"). Folders start closed and open as listed in
 * `open`; while a filter is set, every folder that holds a match is open.
 */
export function fileRows (paths: string[], open: ReadonlySet<string>, query = '', limit = FILE_ROWS_LIMIT): FileRows {
    const words = filterWords(query)
    const root: Node = { name: '', key: '', dirs: new Map(), files: [], count: 0 }
    let matches = 0
    for (const p of paths) {
        if (words.length) {
            const lower = p.toLowerCase()
            if (!words.every(w => lower.includes(w))) {
                continue
            }
        }
        matches++
        const parts = p.split('/')
        let node = root
        node.count++
        for (const part of parts.slice(0, -1)) {
            let next = node.dirs.get(part)
            if (!next) {
                next = { name: part, key: node.key ? `${node.key}/${part}` : part, dirs: new Map(), files: [], count: 0 }
                node.dirs.set(part, next)
            }
            node = next
            node.count++
        }
        node.files.push(p)
    }
    const rows: FileRow[] = []
    let capped = false
    const byName = (a: string, b: string): number => a.localeCompare(b, undefined, { numeric: true })
    const walk = (node: Node, depth: number): void => {
        for (const dir of [...node.dirs.values()].sort((a, b) => byName(a.name, b.name))) {
            if (rows.length >= limit) {
                capped = true
                return
            }
            let shown = dir
            let name = dir.name
            while (!shown.files.length && shown.dirs.size === 1) {
                shown = [...shown.dirs.values()][0]
                name += '/' + shown.name
            }
            const collapsed = !words.length && !open.has(shown.key)
            rows.push({ kind: 'dir', key: shown.key, depth, name, files: shown.count, collapsed })
            if (!collapsed) {
                walk(shown, depth + 1)
            }
        }
        for (const file of [...node.files].sort(byName)) {
            if (rows.length >= limit) {
                capped = true
                return
            }
            rows.push({ kind: 'file', key: file, depth, name: file.slice(file.lastIndexOf('/') + 1), files: 1, collapsed: false })
        }
    }
    walk(root, 0)
    return { rows, matches, capped }
}

/** Files of a folder by walking it, breadth first, without following links. Exported for tests. */
export async function walkFiles (root: string, limit = FILES_LIMIT): Promise<FileList> {
    const files: string[] = []
    let truncated = false
    let level: string[] = ['']
    for (let depth = 0; level.length && depth <= WALK_DEPTH && !truncated; depth++) {
        const next: string[] = []
        for (const rel of level) {
            let entries: fs.Dirent[]
            try {
                entries = await fs.promises.readdir(path.join(root, rel), { withFileTypes: true })
            } catch {
                continue
            }
            for (const e of entries) {
                if (SKIPPED.has(e.name)) {
                    continue
                }
                const child = rel ? `${rel}/${e.name}` : e.name
                if (e.isDirectory()) {
                    next.push(child)
                } else if (e.isFile()) {
                    if (files.length >= limit) {
                        truncated = true
                        break
                    }
                    files.push(child)
                }
            }
            if (truncated) {
                break
            }
        }
        level = next
    }
    return { root, files, truncated }
}

const split = (out: string): string[] => out.split('\0').filter(Boolean)

/** Files Git knows in `cwd` (tracked, plus untracked that are not ignored), or null when it is no checkout. */
async function gitFiles (cwd: string, limit: number): Promise<FileList | null> {
    try {
        const [listed, deleted] = await Promise.all([
            git(cwd, ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], 16 * 1024 * 1024),
            git(cwd, ['ls-files', '-z', '--deleted']).catch(() => ''),
        ])
        const gone = new Set(split(deleted))
        const all = [...new Set(split(listed))].filter(f => !gone.has(f))
        return { root: cwd, files: all.slice(0, limit), truncated: all.length > limit }
    } catch {
        return null
    }
}

/** The folder's files, or null when the folder is gone. */
export async function readFileList (cwd: string): Promise<FileList | null> {
    if (!fs.existsSync(cwd)) {
        return null
    }
    return await gitFiles(cwd, FILES_LIMIT) ?? await walkFiles(cwd)
}
