/**
 * A tab that follows one subagent's run: the task the session gave it, each message it wrote and
 * each tool call it made (click one for the start of its output), and its result. It reads the
 * agent's own transcript as it grows; the transcript is untrusted and is shown as text only.
 */
import { ChangeDetectionStrategy, ChangeDetectorRef, Component, ElementRef, Injector, NgZone, ViewChild } from '@angular/core'
import * as fs from 'fs'
import { BaseTabComponent, PlatformService } from 'tabby-core'

import { AgentRunReader, agentMetaFile, RunEntry, RunStep } from '../agentDetail'
import { parseAgentMeta } from '../agents'
import { duration, modelLabel, tildify } from '../format'

const POLL_MS = 1000
/** An unfinished agent silent this long is shown as no longer active. */
const QUIET_MS = 10 * 60_000

type RunState = 'running' | 'quiet' | 'finished' | 'missing'

@Component({
    selector: 'claude-agent-tab',
    changeDetection: ChangeDetectionStrategy.OnPush,
    template: `
<div class="page" #scroller (scroll)="onScroll()">
    <header>
        <div class="kicker">
            <span class="type">{{ type }}</span>
            <span class="state" [attr.data-state]="state">
                <span class="spin" *ngIf="state === 'running'"></span>{{ stateLabel }}
            </span>
        </div>
        <h1>{{ description || type }}</h1>
        <div class="meta num">{{ metaLine }}</div>
        <div class="actions">
            <button (click)="showInFolder()">Show in folder</button>
        </div>
    </header>

    <p class="note" *ngIf="state === 'missing'">The transcript is gone: Claude Code removed it, or it was moved.</p>

    <section class="task" *ngIf="run.task">
        <div class="label">Task</div>
        <div class="text" [class.clamped]="longTask && !taskOpen">{{ run.task }}</div>
        <button class="more" *ngIf="longTask" (click)="taskOpen = !taskOpen">{{ taskOpen ? 'Show less' : 'Show all' }}</button>
    </section>

    <p class="note" *ngIf="run.hidden">{{ run.hidden > 0 ? run.hidden + ' earlier entries are' : 'The start of this long run is' }} not shown.</p>

    <ol class="run">
        <li *ngFor="let e of run.entries; trackBy: trackEntry" [attr.data-kind]="e.kind" [class.final]="e === finalEntry">
            <ng-container *ngIf="e.kind === 'text'">
                <div class="label" *ngIf="e === finalEntry">Result</div>
                <div class="text">{{ $any(e).text }}</div>
            </ng-container>
            <ng-container *ngIf="e.kind === 'step'">
                <button class="step" [class.error]="$any(e).error" [class.open]="opened.has(e.seq)" [disabled]="!$any(e).result"
                    (click)="toggle(e)" [title]="$any(e).result ? 'Show what the tool returned' : ($any(e).done ? '' : 'Waiting for the tool')">
                    <span class="step-mark">
                        <span class="spin" *ngIf="!$any(e).done && state === 'running'"></span>
                        <ng-container *ngIf="$any(e).done || state !== 'running'">{{ $any(e).error ? '✕' : '→' }}</ng-container>
                    </span>
                    <span class="step-label">{{ $any(e).label }}</span>
                    <span class="at num">{{ offset(e.at) }}</span>
                </button>
                <pre class="result" *ngIf="opened.has(e.seq)">{{ $any(e).result }}</pre>
            </ng-container>
        </li>
    </ol>

    <p class="note end" *ngIf="state === 'running'">Following the transcript as the agent works.</p>
    <p class="note end" *ngIf="state === 'quiet'">No activity since {{ lastClock }}. The session may have stopped before the agent finished.</p>
</div>
`,
    styles: [`
:host { display: block; height: 100%; overflow: hidden; background: var(--theme-bg, var(--body-bg)); color: var(--theme-fg, var(--bs-body-color)); }
.page { height: 100%; overflow-y: auto; padding: 22px 28px 40px; font-size: 13px; line-height: 1.5; user-select: text; }
.page > * { max-width: 860px; }
button { font: inherit; color: inherit; background: none; border: 0; padding: 0; }
:focus-visible { outline: 1px solid var(--theme-primary); outline-offset: 1px; }
.num { font-variant-numeric: tabular-nums; }
header { margin-bottom: 18px; }
.kicker { display: flex; align-items: center; gap: 10px; font-size: 12px; color: var(--theme-fg-less-2, rgba(204, 204, 204, .6)); }
.type { color: var(--theme-fg); font-weight: 600; }
.state { display: inline-flex; align-items: center; gap: 6px; }
.state[data-state="finished"] { color: var(--theme-success, #5fbf6f); }
h1 { font-size: 18px; font-weight: 600; margin: 4px 0 2px; }
.meta { font-size: 12px; color: var(--theme-fg-less-2, rgba(204, 204, 204, .6)); }
.actions { display: flex; gap: 14px; margin-top: 8px; font-size: 12px; }
.actions button { color: var(--theme-primary); }
.actions button:hover { text-decoration: underline; }
.label { font-size: 11px; color: var(--theme-fg-less-2, rgba(204, 204, 204, .6)); margin-bottom: 2px; }
.task { padding: 10px 12px; margin-bottom: 16px; border-radius: 6px; background: color-mix(in srgb, var(--theme-fg, #ccc) 6%, transparent); }
.text { white-space: pre-wrap; overflow-wrap: anywhere; }
.text.clamped { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 5; overflow: hidden; }
.more { margin-top: 4px; font-size: 12px; color: var(--theme-primary); }
.more:hover { text-decoration: underline; }
.run { list-style: none; margin: 0; padding: 0; }
.run li[data-kind="text"] { margin: 10px 0; }
.run li.final { margin-top: 16px; padding-top: 12px; border-top: 1px solid color-mix(in srgb, var(--theme-fg, #ccc) 12%, transparent); }
.step { display: flex; align-items: baseline; gap: 8px; width: 100%; text-align: left; padding: 1px 6px; margin-left: -6px; border-radius: 4px; font-family: var(--cs-mono, ui-monospace, Menlo, monospace); font-size: 12px; color: var(--theme-fg-less-1, inherit); }
.step:not(:disabled) { cursor: pointer; }
.step:not(:disabled):hover, .step.open { background: color-mix(in srgb, var(--theme-fg, #ccc) 7%, transparent); }
.step:disabled { cursor: default; }
.step.error .step-mark, .step.error .step-label { color: var(--theme-danger, #e5534b); }
.step-mark { flex: none; width: 12px; display: inline-flex; justify-content: center; color: var(--theme-fg-less-2, rgba(204, 204, 204, .6)); }
.step-label { flex: 1; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.at { flex: none; font-size: 11px; color: var(--theme-fg-less-2, rgba(204, 204, 204, .5)); }
.result { margin: 2px 0 8px 18px; padding: 8px 10px; max-height: 320px; overflow: auto; border-radius: 4px; font-size: 11.5px; white-space: pre-wrap; overflow-wrap: anywhere; background: rgba(0, 0, 0, .2); color: var(--theme-fg); }
.note { font-size: 12px; color: var(--theme-fg-less-2, rgba(204, 204, 204, .6)); }
.note.end { margin-top: 16px; }
.spin { display: inline-block; width: 9px; height: 9px; border-radius: 50%; border: 1.6px solid var(--theme-primary); border-right-color: transparent; animation: cs-agent-spin 1s linear infinite; }
@keyframes cs-agent-spin { to { transform: rotate(360deg); } }
@media (prefers-reduced-motion: reduce) { .spin { animation-duration: 3s; } }
`],
})
export class ClaudeAgentTabComponent extends BaseTabComponent {
    /** Set by the opener: the agent's transcript. */
    transcript: string

    run: AgentRunReader
    type = 'Agent'
    description = ''
    model: string | null = null
    effort: string | null = null
    finished = false
    state: RunState = 'running'
    opened = new Set<number>()
    taskOpen = false
    finalEntry: RunEntry | null = null

    @ViewChild('scroller', { static: true }) scroller: ElementRef<HTMLElement>
    private stuckToEnd = true
    private timer: any = null
    private busy = false
    private stopped = false

    constructor (
        injector: Injector,
        private cdr: ChangeDetectorRef,
        private zone: NgZone,
        private platform: PlatformService,
    ) {
        super(injector)
        this.icon = 'fas fa-robot'
    }

    ngOnInit (): void {
        this.run = new AgentRunReader(this.transcript)
        this.setTitle('Agent')
        void this.refresh(true)
        this.zone.runOutsideAngular(() => {
            this.timer = setInterval(() => void this.refresh(false), POLL_MS)
        })
        this.destroyed$.subscribe(() => this.stop())
    }

    ngOnDestroy (): void {
        this.stop()
        super.ngOnDestroy()
    }

    private stop (): void {
        this.stopped = true
        clearInterval(this.timer)
        this.timer = null
    }

    private async refresh (first: boolean): Promise<void> {
        if (this.busy || this.stopped) {
            return
        }
        this.busy = true
        try {
            const wasFinished = this.finished
            this.readMeta()
            const changed = await this.run.update()
            if (this.stopped) {
                return
            }
            if (changed || first || this.finished !== wasFinished) {
                this.model = this.run.model ?? this.model
                this.effort = this.run.effort ?? this.effort
                this.finalEntry = this.finished ? [...this.run.entries].reverse().find(e => e.kind === 'text') ?? null : null
            }
            const state = this.stateNow()
            if (changed || first || state !== this.state) {
                this.state = state
                this.zone.run(() => {
                    this.setTitle(`${this.type}${this.description ? ': ' + this.description : ''}`)
                    this.cdr.markForCheck()
                })
                this.afterRender(first)
            }
            // The meta file says finished after the last transcript line, so one more read suffices.
            if (this.finished && wasFinished && !changed) {
                this.stop()
            }
        } catch {
            if (!this.stopped) {
                this.zone.run(() => {
                    this.state = 'missing'
                    this.cdr.markForCheck()
                })
                this.stop()
            }
        } finally {
            this.busy = false
        }
    }

    private readMeta (): void {
        try {
            const meta = parseAgentMeta(fs.readFileSync(agentMetaFile(this.transcript), 'utf8').slice(0, 64 * 1024))
            this.type = meta.type ?? this.type
            this.description = meta.description ?? this.description
            this.model ??= meta.model
            this.finished = meta.finished
        } catch { /* no meta: older Claude Code */ }
    }

    private stateNow (): RunState {
        if (this.finished) {
            return 'finished'
        }
        return Date.now() - (this.run.lastAt ?? 0) > QUIET_MS ? 'quiet' : 'running'
    }

    /** New lines scroll into view while you are at the end; a running agent opens at its end. */
    private afterRender (first: boolean): void {
        const el = this.scroller.nativeElement
        const toEnd = first ? this.state === 'running' : this.stuckToEnd
        if (toEnd) {
            setTimeout(() => { el.scrollTop = el.scrollHeight })
        }
    }

    onScroll (): void {
        const el = this.scroller.nativeElement
        this.stuckToEnd = el.scrollHeight - el.scrollTop - el.clientHeight < 60
    }

    /** A task longer than a few lines starts folded. */
    get longTask (): boolean {
        const t = this.run.task ?? ''
        return t.length > 420 || t.split('\n').length > 5
    }

    get stateLabel (): string {
        return { running: 'Working', quiet: 'Not active', finished: 'Finished', missing: 'Missing' }[this.state]
    }

    get metaLine (): string {
        const start = this.run.startedAt
        const end = this.finished || this.state !== 'running' ? this.run.lastAt : Date.now()
        return [
            modelLabel(this.model, this.effort),
            start && end ? duration(Math.max(0, end - start)) : '',
            `${this.run.steps} tool ${this.run.steps === 1 ? 'call' : 'calls'}`,
        ].filter(Boolean).join(' · ')
    }

    get lastClock (): string {
        return this.run.lastAt ? new Date(this.run.lastAt).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }) : ''
    }

    /** Time since the agent started, as m:ss. */
    offset (at: number | null): string {
        if (at === null || this.run.startedAt === null) {
            return ''
        }
        const s = Math.max(0, Math.round((at - this.run.startedAt) / 1000))
        return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
    }

    toggle (e: RunEntry): void {
        if (this.opened.has(e.seq)) {
            this.opened.delete(e.seq)
        } else if ((e as RunStep).result) {
            this.opened.add(e.seq)
        }
    }

    trackEntry (_i: number, e: RunEntry): number {
        return e.seq
    }

    showInFolder (): void {
        this.platform.showItemInFolder(this.transcript)
    }

    get path (): string {
        return tildify(this.transcript)
    }
}
