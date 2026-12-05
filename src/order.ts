/**
 * Manual ordering of sidebar groups and sessions. Items the user never placed (new projects,
 * new sessions) come first in their natural order, so fresh activity stays at the top.
 */
export function applyOrder<T> (items: T[], keyOf: (item: T) => string, order: string[] | undefined): T[] {
    if (!order?.length) {
        return items
    }
    const index = new Map(order.map((k, i) => [k, i]))
    const unplaced = items.filter(i => !index.has(keyOf(i)))
    const placed = items.filter(i => index.has(keyOf(i))).sort((a, b) => index.get(keyOf(a))! - index.get(keyOf(b))!)
    return [...unplaced, ...placed]
}

/** Moves `key` before or after `target` in `keys`; returns a new list. */
export function moveKey (keys: string[], key: string, target: string, after: boolean): string[] {
    if (key === target) {
        return keys
    }
    const rest = keys.filter(k => k !== key)
    const at = rest.indexOf(target)
    if (at < 0) {
        return keys
    }
    rest.splice(after ? at + 1 : at, 0, key)
    return rest
}
