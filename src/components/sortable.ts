/**
 * Pointer-driven list reordering ("lift"): the grabbed row rises slightly and follows the pointer,
 * the rows around it glide aside, and on release it settles into its slot. Built on pointer events
 * and CSS transforms only, so it looks and behaves the same on every OS; the DOM order is left to
 * the caller, which re-renders once the drop animation has finished.
 */

export const SORT_GLIDE_MS = 200
const EASE = 'cubic-bezier(.2, .8, .2, 1)'
const EDGE = 28
const EDGE_SPEED = 10

export interface SortableOptions {
    /** Scrolling container; positions are measured in its content coordinates. */
    list: HTMLElement
    /** The movable elements in their current order. */
    elements: HTMLElement[]
    keys: string[]
    dragged: number
    clientY: number
    /** Called before measuring, e.g. to fold a group's sessions while it is dragged. */
    fold?: () => void
    /** Receives the new key order after the drop animation; omitted (null) when cancelled or unchanged. */
    done: (order: string[] | null) => void
}

export class Sortable {
    private natural: number[] = []
    private extent: number[] = []
    private target: number
    private grab = 0
    private clientY: number
    private frame = 0
    private finished = false
    private readonly reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches

    constructor (private o: SortableOptions) {
        this.target = o.dragged
        this.clientY = o.clientY
        const before = o.elements.map(el => this.top(el))
        o.fold?.()
        this.measure()
        this.grab = this.pointer() - this.natural[o.dragged]
        // Clamp the grip to the folded row, so a folded group stays under the pointer.
        this.grab = Math.max(4, Math.min(this.grab, o.elements[o.dragged].offsetHeight - 4))
        const lifted = o.elements[o.dragged]
        lifted.classList.add('lifted')
        document.body.classList.add('claude-sorting')
        // Rows that moved because of the fold start from where they were and glide on.
        o.elements.forEach((el, i) => {
            if (i !== o.dragged) {
                this.set(el, before[i] - this.natural[i], false)
            }
        })
        void lifted.offsetHeight
        this.layout()
        this.loop()
    }

    move (clientY: number): void {
        this.clientY = clientY
        this.layout()
    }

    /** Drops (commit) or cancels: the row glides to its slot, then the caller re-renders. */
    end (commit: boolean): void {
        if (this.finished) {
            return
        }
        this.finished = true
        cancelAnimationFrame(this.frame)
        if (!commit) {
            this.target = this.o.dragged
        }
        const slots = this.slots()
        const el = this.o.elements[this.o.dragged]
        this.set(el, slots[this.o.dragged] - this.natural[this.o.dragged], true)
        el.classList.remove('lifted')
        document.body.classList.remove('claude-sorting')
        const order = this.order()
        const changed = commit && order.some((k, i) => k !== this.o.keys[i])
        setTimeout(() => {
            // Clear the transforms in the same frame the caller re-renders, so nothing jumps.
            for (const e of this.o.elements) {
                e.style.transition = 'none'
                e.style.transform = ''
            }
            this.o.done(changed ? order : null)
            requestAnimationFrame(() => this.o.elements.forEach(e => { e.style.transition = '' }))
        }, this.reduced ? 0 : SORT_GLIDE_MS)
    }

    private top (el: HTMLElement): number {
        return el.getBoundingClientRect().top - this.o.list.getBoundingClientRect().top + this.o.list.scrollTop
    }

    private pointer (): number {
        return this.clientY - this.o.list.getBoundingClientRect().top + this.o.list.scrollTop
    }

    private measure (): void {
        this.natural = this.o.elements.map(el => this.top(el))
        // Each element's pitch includes the gap to the next one, so margins survive the reorder.
        this.extent = this.natural.map((t, i) => i + 1 < this.natural.length ? this.natural[i + 1] - t : this.o.elements[i].offsetHeight)
    }

    private order (): string[] {
        const keys = this.o.keys.filter((_, i) => i !== this.o.dragged)
        keys.splice(this.target, 0, this.o.keys[this.o.dragged])
        return keys
    }

    /** Where each element (by original index) sits with the dragged one at `target`. */
    private slots (): number[] {
        const idx = this.o.keys.map((_, i) => i).filter(i => i !== this.o.dragged)
        idx.splice(this.target, 0, this.o.dragged)
        const out: number[] = []
        let y = this.natural[0]
        for (const i of idx) {
            out[i] = y
            y += this.extent[i]
        }
        return out
    }

    private layout (): void {
        const d = this.o.dragged
        const center = this.pointer() - this.grab + this.extent[d] / 2
        // Midpoints of the other rows as if the dragged one were gone: stable, so rows never bounce.
        let y = this.natural[0]
        let target = 0
        this.o.elements.forEach((_, i) => {
            if (i === d) {
                return
            }
            if (center > y + this.extent[i] / 2) {
                target++
            }
            y += this.extent[i]
        })
        this.target = target
        const slots = this.slots()
        this.o.elements.forEach((el, i) => {
            if (i !== d) {
                this.set(el, slots[i] - this.natural[i], true)
            }
        })
        const first = this.natural[0]
        const last = y
        const free = Math.max(first - 6, Math.min(last + 6, this.pointer() - this.grab))
        this.set(this.o.elements[d], free - this.natural[d], false)
    }

    private set (el: HTMLElement, dy: number, animate: boolean): void {
        el.style.transition = animate && !this.reduced ? `transform ${SORT_GLIDE_MS}ms ${EASE}, scale ${SORT_GLIDE_MS}ms ${EASE}, box-shadow ${SORT_GLIDE_MS}ms ${EASE}, background ${SORT_GLIDE_MS}ms ${EASE}` : `scale ${SORT_GLIDE_MS}ms ${EASE}, box-shadow ${SORT_GLIDE_MS}ms ${EASE}, background ${SORT_GLIDE_MS}ms ${EASE}`
        el.style.transform = dy ? `translateY(${dy}px)` : ''
    }

    /** Scrolls the list while the pointer rests near its top or bottom edge. */
    private loop (): void {
        this.frame = requestAnimationFrame(() => {
            const box = this.o.list.getBoundingClientRect()
            const step = this.clientY < box.top + EDGE ? -EDGE_SPEED : this.clientY > box.bottom - EDGE ? EDGE_SPEED : 0
            if (step) {
                const before = this.o.list.scrollTop
                this.o.list.scrollTop += step
                if (this.o.list.scrollTop !== before) {
                    this.layout()
                }
            }
            this.loop()
        })
    }
}
