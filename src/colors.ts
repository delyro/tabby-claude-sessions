/** Session colours come from the active terminal colour scheme, so they match the theme. */
export const SESSION_COLORS = [
    { key: 'red', label: 'Red', ansi: 1, fallback: '#e06c75' },
    { key: 'yellow', label: 'Yellow', ansi: 3, fallback: '#e5c07b' },
    { key: 'green', label: 'Green', ansi: 2, fallback: '#98c379' },
    { key: 'cyan', label: 'Cyan', ansi: 6, fallback: '#56b6c2' },
    { key: 'blue', label: 'Blue', ansi: 4, fallback: '#61afef' },
    { key: 'magenta', label: 'Magenta', ansi: 5, fallback: '#c678dd' },
] as const

export type SessionColor = typeof SESSION_COLORS[number]['key']

export function isSessionColor (value: unknown): value is SessionColor {
    return SESSION_COLORS.some(c => c.key === value)
}

/** CSS colour for a session colour name, from `config.store.terminal.colorScheme.colors`. */
export function sessionColorCss (store: any, key: string | undefined | null): string | null {
    const color = SESSION_COLORS.find(c => c.key === key)
    if (!color) {
        return null
    }
    const value = store?.terminal?.colorScheme?.colors?.[color.ansi]
    return typeof value === 'string' && /^#[0-9a-f]{3,8}$|^rgba?\([\d\s.,%]+\)$/i.test(value.trim()) ? value.trim() : color.fallback
}
