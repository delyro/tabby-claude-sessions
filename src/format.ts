import * as os from 'os'

const MIN = 60 * 1000
const HOUR = 60 * MIN
const DAY = 24 * HOUR

export function relativeTime (at: number, now = Date.now()): string {
    const diff = Math.max(0, now - at)
    if (diff < MIN) {
        return 'just now'
    }
    if (diff < HOUR) {
        return `${Math.floor(diff / MIN)}m ago`
    }
    if (diff < DAY) {
        return `${Math.floor(diff / HOUR)}h ago`
    }
    if (diff < 7 * DAY) {
        return `${Math.floor(diff / DAY)}d ago`
    }
    return new Date(at).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: new Date(at).getFullYear() === new Date(now).getFullYear() ? undefined : 'numeric' })
}

export function clockTime (at: number): string {
    return new Date(at).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
}

export function duration (ms: number): string {
    if (ms < MIN) {
        return '<1 min'
    }
    if (ms < HOUR) {
        return `${Math.round(ms / MIN)} min`
    }
    const h = Math.floor(ms / HOUR)
    const m = Math.round((ms % HOUR) / MIN)
    return m ? `${h} h ${m} min` : `${h} h`
}

export function compactNumber (value: number): string {
    if (value < 1000) {
        return String(value)
    }
    if (value < 1_000_000) {
        return `${(value / 1000).toFixed(value < 10_000 ? 1 : 0)}k`
    }
    return `${(value / 1_000_000).toFixed(1)}M`
}

export function tildify (p: string | null): string {
    if (!p) {
        return ''
    }
    const home = os.homedir()
    return p === home || p.startsWith(home + '/') ? '~' + p.slice(home.length) : p
}

export type TimeGroup = 'Pinned' | 'Today' | 'Yesterday' | 'Previous 7 days' | 'Previous 30 days' | 'Older'

export function timeGroup (at: number, now = new Date()): TimeGroup {
    const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
    if (at >= startOfToday) {
        return 'Today'
    }
    if (at >= startOfToday - DAY) {
        return 'Yesterday'
    }
    if (at >= startOfToday - 7 * DAY) {
        return 'Previous 7 days'
    }
    if (at >= startOfToday - 30 * DAY) {
        return 'Previous 30 days'
    }
    return 'Older'
}

/** "claude-opus-5-5" → "Opus 5.5"; anything else as it is. */
export function shortModel (model: string | null | undefined): string {
    if (!model) {
        return ''
    }
    const m = /claude-(\w+)-(\d+)(?:-(\d+))?/.exec(model)
    if (!m) {
        return model
    }
    return `${m[1][0].toUpperCase()}${m[1].slice(1)} ${m[2]}${m[3] && m[3].length <= 2 ? '.' + m[3] : ''}`
}

/** A short tag for a list row: "Opus 5.5 · high", or whichever half is known. */
export function modelTag (model: string | null | undefined, effort: string | null | undefined): string {
    return [shortModel(model).replace(/^Claude\s+/i, ''), effort ?? ''].filter(Boolean).join(' · ')
}

/** "Opus 5.5 · high effort", or whichever half is known. */
export function modelLabel (model: string | null | undefined, effort: string | null | undefined): string {
    return [shortModel(model), effort ? `${effort} effort` : ''].filter(Boolean).join(' · ')
}
