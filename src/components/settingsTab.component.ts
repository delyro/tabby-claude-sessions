import { Component } from '@angular/core'
import { ConfigService } from 'tabby-core'

import { MODELS, PERMISSION_MODES } from '../command'
import { stateDir } from '../state'
import { tildify } from '../format'
import { DOCK_SECTIONS, dockOrder, DockSection, moveDock } from '../dock'

@Component({
    selector: 'claude-sessions-settings',
    template: `
<h3 class="mb-3">Claude sessions</h3>

<div class="form-line">
    <div class="header">
        <div class="title">Sidebar position</div>
    </div>
    <select class="form-control" [(ngModel)]="s.sidebarSide" (ngModelChange)="config.save()">
        <option value="right">Right</option>
        <option value="left">Left</option>
    </select>
</div>

<div class="form-line">
    <div class="header">
        <div class="title">Track session status</div>
        <div class="description">Sessions started from Tabby report when Claude is working, needs you, or has finished, plus context use and plan limits. This adds hooks and a status line to those sessions only; your Claude settings files are not changed. If you have your own status line, it keeps working.</div>
    </div>
    <toggle [(ngModel)]="s.trackStatus" (ngModelChange)="config.save()"></toggle>
</div>

<div class="form-line">
    <div class="header">
        <div class="title">Show usage</div>
        <div class="description">Pins plan limits (5-hour and weekly) to the bottom of the sidebar, with estimated spend when that is on.</div>
    </div>
    <toggle [(ngModel)]="s.showUsage" (ngModelChange)="config.save()"></toggle>
</div>

<div class="form-line">
    <div class="header">
        <div class="title">Show estimated cost</div>
        <div class="description">Spend estimated at Claude API list prices: today and the last 7 days under the plan limits, and per session in its tooltip. A Pro or Max subscription is not billed per token; turn this off and tooltips show token counts only.</div>
    </div>
    <toggle [ngModel]="s.showCost !== false" (ngModelChange)="s.showCost = $event; config.save()"></toggle>
</div>

<div class="form-line dock-settings">
    <div class="header">
        <div class="title">Session details</div>
        <div class="description">Sections shown under the session list for the selected session, top to bottom. Hidden sections are not read at all, so Git does not run while Git is off.</div>
    </div>
</div>
<div class="dock-list" role="list" aria-label="Session detail sections">
    <div class="dock-row" role="listitem" *ngFor="let id of order; let first = first; let last = last">
        <div class="dock-text" [class.off]="!isVisible(id)">
            <div class="dock-name">{{ info(id).label }}</div>
            <div class="dock-desc">{{ info(id).description }}</div>
        </div>
        <button class="btn btn-link" [disabled]="first" (click)="move(id, -1)" [attr.aria-label]="'Move ' + info(id).label + ' up'" title="Move up"><i class="fas fa-arrow-up"></i></button>
        <button class="btn btn-link" [disabled]="last" (click)="move(id, 1)" [attr.aria-label]="'Move ' + info(id).label + ' down'" title="Move down"><i class="fas fa-arrow-down"></i></button>
        <toggle [ngModel]="isVisible(id)" (ngModelChange)="setVisible(id, $event)" [attr.aria-label]="'Show ' + info(id).label"></toggle>
    </div>
</div>

<div class="form-line">
    <div class="header">
        <div class="title">Open output files in</div>
        <div class="description">What a click on a file under Outputs does. The terminal editor is vim, which ships with macOS, read-only and with syntax highlighting in your colour scheme.</div>
    </div>
    <select class="form-control" [(ngModel)]="s.outputOpener" (ngModelChange)="config.save()">
        <option value="terminal">Terminal editor</option>
        <option value="default">Default app</option>
    </select>
</div>

<div class="form-line" *ngIf="s.outputOpener === 'terminal'">
    <div class="header">
        <div class="title">Editor command</div>
        <div class="description">Leave empty to use the vim that ships with macOS; it starts directly, so it works whatever your shell setup. Your own command runs in your login shell. The file path is appended, or put <code>{{ '{' }}file{{ '}' }}</code> where it goes. Examples: <code>vim -R -c 'syntax on'</code>, <code>nvim -R</code>, <code>less</code>, <code>bat --paging=always</code>.</div>
    </div>
    <input class="form-control" type="text" [(ngModel)]="s.outputCommand" (ngModelChange)="config.save()" placeholder="/usr/bin/vim -R">
</div>

<div class="form-line">
    <div class="header">
        <div class="title">Notifications</div>
        <div class="description">Show a macOS notification when a session needs you or finishes while Tabby is in the background.</div>
    </div>
    <toggle [(ngModel)]="s.notifications" (ngModelChange)="config.save()"></toggle>
</div>

<div class="form-line">
    <div class="header">
        <div class="title">Claude executable</div>
        <div class="description">Command or absolute path. It runs inside your login shell, so your PATH applies.</div>
    </div>
    <input class="form-control" [(ngModel)]="s.claudePath" (ngModelChange)="config.save()" placeholder="claude">
</div>

<div class="form-line">
    <div class="header">
        <div class="title">Shell</div>
        <div class="description">Leave empty to use {{ defaultShell }}.</div>
    </div>
    <input class="form-control" [(ngModel)]="s.shell" (ngModelChange)="config.save()" [placeholder]="defaultShell">
</div>

<div class="form-line">
    <div class="header">
        <div class="title">Extra arguments</div>
        <div class="description">Added to every launch, for example --verbose or --add-dir ../shared.</div>
    </div>
    <input class="form-control" [(ngModel)]="s.extraArgs" (ngModelChange)="config.save()">
</div>

<div class="form-line">
    <div class="header">
        <div class="title">Default model for new sessions</div>
    </div>
    <select class="form-control" [(ngModel)]="s.model" (ngModelChange)="config.save()">
        <option *ngFor="let m of models" [value]="m">{{ m || 'Claude Code default' }}</option>
    </select>
</div>

<div class="form-line">
    <div class="header">
        <div class="title">Default permissions for new sessions</div>
    </div>
    <select class="form-control" [(ngModel)]="s.permissionMode" (ngModelChange)="config.save()">
        <option *ngFor="let m of modes" [value]="m">{{ m }}</option>
    </select>
</div>

<div class="form-line">
    <div class="header">
        <div class="title">Keep the shell open after Claude exits</div>
        <div class="description">The tab drops into a regular shell in the project folder instead of closing.</div>
    </div>
    <toggle [(ngModel)]="s.keepShellAfterExit" (ngModelChange)="config.save()"></toggle>
</div>

<div class="form-line">
    <div class="header">
        <div class="title">Switch to the open tab when resuming</div>
        <div class="description">Turn off to always open another tab.</div>
    </div>
    <toggle [(ngModel)]="s.focusOpenTab" (ngModelChange)="config.save()"></toggle>
</div>

<div class="form-line">
    <div class="header">
        <div class="title">Sessions folder</div>
        <div class="description">Where Claude Code stores transcripts. Leave empty for ~/.claude/projects (or $CLAUDE_CONFIG_DIR/projects).</div>
    </div>
    <input class="form-control" [(ngModel)]="s.projectsDir" (ngModelChange)="config.save()" placeholder="~/.claude/projects">
</div>

<p class="text-muted mt-4">Pins, archive, renames and the status spool live in {{ statePath }}. Claude's transcripts are never modified.</p>
`,
    styles: [`
        .dock-list { margin: 0 0 16px; }
        .dock-row { display: flex; align-items: center; gap: 4px; padding: 6px 0 6px 12px; border-top: 1px solid rgba(127, 127, 127, .15); }
        .dock-row:last-child { border-bottom: 1px solid rgba(127, 127, 127, .15); }
        .dock-text { flex: 1 1 auto; min-width: 120px; }
        .dock-text.off { opacity: .5; }
        .dock-name { font-weight: 500; }
        .dock-desc { font-size: .85em; opacity: .7; }
        .dock-row .btn-link { flex: none; padding: 4px 8px; color: inherit; opacity: .7; }
        .dock-row .btn-link:disabled { opacity: .2; }
        .dock-row toggle { flex: none; margin-left: 8px; }
    `],
})
export class ClaudeSessionsSettingsTabComponent {
    readonly models = MODELS
    readonly modes = PERMISSION_MODES
    readonly defaultShell = process.env.SHELL || '/bin/zsh'
    readonly statePath = tildify(stateDir())

    constructor (public config: ConfigService) { }

    get s (): any {
        return this.config.store.claudeSessions
    }

    get order (): DockSection[] {
        return dockOrder(this.s.dockOrder)
    }

    info (id: DockSection): { label: string, description: string } {
        return DOCK_SECTIONS.find(x => x.id === id)!
    }

    isVisible (id: DockSection): boolean {
        return !(Array.isArray(this.s.dockHidden) && this.s.dockHidden.includes(id))
    }

    setVisible (id: DockSection, visible: boolean): void {
        const hidden = (Array.isArray(this.s.dockHidden) ? this.s.dockHidden : []).filter((x: string) => x !== id)
        this.s.dockHidden = visible ? hidden : [...hidden, id]
        void this.config.save()
    }

    move (id: DockSection, step: -1 | 1): void {
        this.s.dockOrder = moveDock(this.s.dockOrder, id, step)
        void this.config.save()
    }
}
