const GLYPH = `
<span class="glyph" [ngSwitch]="states.get(s.id)">
    <span *ngSwitchCase="'working'" class="spin"></span>
    <span *ngSwitchCase="'elsewhere-working'" class="spin"></span>
    <span *ngSwitchCase="'starting'" class="spin slow"></span>
    <span *ngSwitchCase="'needs-input'" class="dot needs"></span>
    <span *ngSwitchCase="'done'" class="dot done"></span>
    <span *ngSwitchCase="'open'" class="dot ring"></span>
    <span *ngSwitchCase="'elsewhere-waiting'" class="dot ring"></span>
    <span *ngSwitchDefault class="dot idle"></span>
</span>`

const EDIT_INPUT = `#titleInput class="edit" [(ngModel)]="editValue" (click)="$event.stopPropagation()"
    (keydown.enter)="commitEdit()" (keydown.escape)="cancelEdit()" (blur)="commitEdit()"`



/* Outline icons drawn on a 16px grid, in the style of Claude Desktop's file lists. */
const CHECK = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3.5 8.5l3 3 6-7"/></svg>'
const SVG = (d: string): string => `<svg class="ficon" viewBox="0 0 16 16" aria-hidden="true">${d}</svg>`
const ICON = {
    chevronRight: SVG('<path d="M6 4l4 4-4 4"/>'),
    chevronDown: SVG('<path d="M4 6l4 4 4-4"/>'),
    folder: SVG('<path d="M2 4.5c0-.6.4-1 1-1h3.2l1.4 1.5H13c.6 0 1 .4 1 1v6c0 .6-.4 1-1 1H3c-.6 0-1-.4-1-1z"/>'),
    folderOpen: SVG('<path d="M2 12V4.5c0-.6.4-1 1-1h3.2l1.4 1.5H12c.6 0 1 .4 1 1V7"/><path d="M2 12l1.6-4.3c.1-.4.5-.7.9-.7H14l-1.7 4.6c-.1.3-.5.6-.9.6H2z"/>'),
    doc: SVG('<path d="M4 2h5l3 3v8.5c0 .3-.2.5-.5.5h-7c-.3 0-.5-.2-.5-.5v-11c0-.3.2-.5.5-.5z"/><path d="M9 2v3h3"/>'),
    code: SVG('<path d="M6 4.5L2.5 8 6 11.5M10 4.5L13.5 8 10 11.5"/>'),
    image: SVG('<rect x="2.5" y="3" width="11" height="10" rx="1"/><circle cx="6" cy="6.5" r="1"/><path d="M13.5 10.5l-3-3-5.5 5.5"/>'),
}

const INLINE = `
<div class="waiting" *ngIf="states.get(s.id) === 'needs-input'" role="alert">
    <div class="waiting-head"><span class="dot needs"></span><span class="waiting-reason">{{ waitingReason(s) }}</span>
        <button class="act primary" (click)="answer(s)">{{ isOpen(s) ? 'Go to tab' : 'Open' }}</button></div>
    <code class="waiting-detail" *ngIf="waitingDetail(s) as d" [title]="d">{{ d }}</code>
</div>

<ng-container *ngFor="let section of dockSections" [ngSwitch]="section">
<ng-container *ngSwitchCase="'plan'">
<ng-container *ngIf="insights?.plan as plan">
<ng-container *ngIf="plan.tasks.length || plan.text">
    <button class="sec" (click)="toggleSection('plan')" [attr.aria-expanded]="sections.has('plan')">
        <i class="fas chevron" [class.fa-chevron-right]="!sections.has('plan')" [class.fa-chevron-down]="sections.has('plan')"></i>
        <span class="sec-name">Plan</span>
        <span class="sec-sum num" *ngIf="plan.tasks.length">{{ planDone() }} / {{ plan.tasks.length }}</span>
    </button>
    <div class="stack plan-bar" *ngIf="plan.tasks.length"><i data-part="done" [style.width.%]="planDone() / plan.tasks.length * 100"></i></div>
    <div class="sec-body" *ngIf="sections.has('plan')">
        <div class="task" *ngFor="let t of plan.tasks" [attr.data-status]="taskStatus(t, s)"
            [title]="t.subject + (taskStatus(t, s) === 'interrupted' ? '\\nStarted, but the session stopped before finishing it' : '')">
            <span class="task-mark" [ngSwitch]="taskStatus(t, s)">
                <span *ngSwitchCase="'completed'" class="check">${CHECK}</span>
                <span *ngSwitchCase="'in_progress'" class="spin"></span>
                <span *ngSwitchCase="'interrupted'" class="ring half"></span>
                <span *ngSwitchDefault class="ring"></span>
            </span>
            <span class="k">{{ taskStatus(t, s) === 'in_progress' && t.activeForm ? t.activeForm : t.subject }}</span>
        </div>
        <button class="node file plan-file" *ngIf="plan.text" (click)="openPlan(s)" title="Open the plan approved in plan mode">
            ${ICON.doc}<span class="k">{{ plan.title || 'Approved plan' }}</span>
        </button>
    </div>
</ng-container>
</ng-container>
</ng-container>
<ng-container *ngSwitchCase="'agents'">
<ng-container *ngIf="agentRows(s) as agents">
<button class="sec" (click)="toggleSection('agents')" [attr.aria-expanded]="sections.has('agents')">
    <i class="fas chevron" [class.fa-chevron-right]="!sections.has('agents')" [class.fa-chevron-down]="sections.has('agents')"></i>
    <span class="sec-name">Agents</span>
    <span class="sec-sum num" *ngIf="agents.length; else noAgents">
        <span class="agents-running" *ngIf="agentsRunning(agents) as n">{{ n }} running · </span>{{ agents.length }} {{ agents.length === 1 ? 'agent' : 'agents' }}
    </span>
    <ng-template #noAgents><span class="sec-sum">{{ agentRuns === null && !insights ? '…' : 'None' }}</span></ng-template>
</button>
<div class="sec-body" *ngIf="sections.has('agents')">
    <p class="note empty" *ngIf="!agents.length && (agentRuns !== null || insights)">This session did not start any agents.</p>
    <ng-container *ngFor="let a of shownAgents(agents); trackBy: trackByAgent">
    <button class="node file agent" [attr.data-status]="a.status" [attr.aria-expanded]="openAgentKey === a.key"
        (click)="toggleAgent(a)" (contextmenu)="agentMenu(a, $event)" [title]="agentTitle(a)">
        <span class="task-mark" [ngSwitch]="a.status">
            <span *ngSwitchCase="'running'" class="spin"></span>
            <span *ngSwitchCase="'completed'" class="check">${CHECK}</span>
            <span *ngSwitchCase="'failed'" class="cross">✕</span>
            <span *ngSwitchDefault class="ring half"></span>
        </span>
        <span class="k"><span class="agent-type">{{ a.type }}</span><span class="dim" *ngIf="a.description"> {{ a.description }}</span></span>
        <span class="model-tag" *ngIf="agentModelTag(a) as m">{{ m }}</span>
        <span class="v num">{{ agentDuration(a) }}</span>
    </button>
    <div class="agent-peek" *ngIf="openAgentKey === a.key">
        <p class="note" *ngIf="!a.transcript">Claude Code kept no transcript for this agent; only the call that started it is known.</p>
        <p class="note" *ngIf="a.transcript && agentDetailLoading && !agentDetail">Reading…</p>
        <ng-container *ngIf="agentDetail as d">
            <div class="peek-k" *ngIf="d.prompt">Task</div>
            <div class="peek-text" *ngIf="d.prompt">{{ d.prompt }}</div>
            <div class="peek-k" *ngIf="d.output">{{ agentOutputLabel(a) }}</div>
            <div class="peek-text" *ngIf="d.output">{{ d.output }}</div>
            <div class="peek-step" *ngIf="a.status === 'running' && d.lastStep"><span class="spin"></span>{{ d.lastStep }}</div>
            <p class="note" *ngIf="!d.output && !d.prompt">The transcript has no messages yet.</p>
        </ng-container>
        <div class="peek-foot">
            <span class="num">{{ agentMeta(a) }}</span>
            <button class="peek-open" (click)="showAgentInSession(a, $event)" title="Shows the session that started this agent; in it, /tasks lists the agent">Show in session</button>
            <button class="peek-open next" *ngIf="a.transcript" (click)="openAgentTranscript(a, $event)" title="Opens the agent's run in a tab that follows it as it works">Open in a tab</button>
        </div>
    </div>
    </ng-container>
    <button class="more agent-more" *ngIf="hiddenAgents(agents) as n" (click)="allAgents = true">Show {{ n }} earlier</button>
    <button class="more agent-more" *ngIf="allAgents && finishedCount(agents) > FINISHED_AGENTS" (click)="allAgents = false">Show fewer</button>
</div>
</ng-container>
</ng-container>
<ng-container *ngSwitchCase="'context'">
<button class="sec" *ngIf="!contextView(s)" (click)="toggleSection('context')" [attr.aria-expanded]="sections.has('context')">
    <i class="fas chevron" [class.fa-chevron-right]="!sections.has('context')" [class.fa-chevron-down]="sections.has('context')"></i>
    <span class="sec-name">Context</span><span class="sec-sum">Unknown</span>
</button>
<p class="note empty" *ngIf="!contextView(s) && sections.has('context')">Claude has not reported context usage for this session yet.</p>
<ng-container *ngIf="contextView(s) as c">
    <button class="sec" (click)="toggleSection('context')" [attr.aria-expanded]="sections.has('context')">
        <i class="fas chevron" [class.fa-chevron-right]="!sections.has('context')" [class.fa-chevron-down]="sections.has('context')"></i>
        <span class="sec-name">Context</span>
        <span class="sec-sum num" [class.warn]="c.percent >= 70">{{ c.percent | number:'1.0-0' }}% · {{ compactNumber(c.used) }} / {{ compactNumber(c.window) }}</span>
    </button>
    <div class="stack" role="img" [attr.aria-label]="(c.percent | number:'1.0-0') + '% of the context window used'">
        <i *ngFor="let r of c.rows" [attr.data-part]="r.key" [style.width.%]="r.percent" [title]="r.label + ': ' + compactNumber(r.tokens)"></i>
    </div>
    <div class="sec-body" *ngIf="sections.has('context')">
        <div class="kv" *ngFor="let r of c.rows" [class.dim]="r.key === 'free'">
            <span class="sq" [attr.data-part]="r.key"></span><span class="k">{{ r.label }}</span>
            <span class="v num" [title]="c.estimated && r.key !== 'free' ? 'Estimated from what Claude Code sent with the last request (prompt, tool definitions, skills, memory). Claude reports only the total.' : ''">{{ c.estimated && r.key !== 'free' ? '≈' : '' }}{{ compactNumber(r.tokens) }}</span><span class="p num">{{ r.percent | number:'1.1-1' }}%</span>
        </div>
        <div class="kv dim" *ngIf="insights?.deferredMcpTools || insights?.deferredSystemTools" title="Loaded only when Claude searches for them; they use no context until then">
            <span class="sq"></span><span class="k">Deferred tools</span><span class="v num">{{ (insights?.deferredMcpTools || 0) + (insights?.deferredSystemTools || 0) }}</span><span class="p"></span>
        </div>
        <div class="kv dim" *ngIf="usageOf(s)?.compactions"><span class="sq none"></span><span class="k">Compacted</span><span class="v num">{{ usageOf(s)!.compactions }}×</span><span class="p"></span></div>
        <p class="note" *ngIf="c.source" [title]="'Run /context in the session to refresh. Its output adds about 2k tokens to the conversation.'">{{ c.source }}</p>
        <p class="note" *ngIf="!c.estimated && !c.source && insights">No breakdown: this session did not record its prompt layout. Run /context in it to get one.</p>
    </div>
</ng-container>
</ng-container>
<ng-container *ngSwitchCase="'mcp'">
<button class="sec" *ngIf="!insights?.connectors?.length" (click)="toggleSection('mcp')" [attr.aria-expanded]="sections.has('mcp')">
    <i class="fas chevron" [class.fa-chevron-right]="!sections.has('mcp')" [class.fa-chevron-down]="sections.has('mcp')"></i>
    <span class="sec-name">MCP</span><span class="sec-sum">{{ insightsLoading ? '…' : 'None' }}</span>
</button>
<p class="note empty" *ngIf="!insights?.connectors?.length && !insightsLoading && sections.has('mcp')">This session did not use any MCP servers.</p>
<ng-container *ngIf="insights?.connectors?.length">
    <button class="sec" (click)="toggleSection('mcp')" [attr.aria-expanded]="sections.has('mcp')">
        <i class="fas chevron" [class.fa-chevron-right]="!sections.has('mcp')" [class.fa-chevron-down]="sections.has('mcp')"></i>
        <span class="sec-name">MCP</span>
        <span class="sec-sum num">{{ insights!.connectors.length }} servers</span>
    </button>
    <div class="sec-body" *ngIf="sections.has('mcp')">
        <div class="kv conn" *ngFor="let k of insights!.connectors" [attr.data-status]="k.status"
            [title]="k.label + '\\n' + k.tools + ' tools loaded, ' + k.deferred + ' deferred\\n' + k.calls + ' calls in this session' + (k.status !== 'connected' ? '\\nStatus: ' + k.status : '')">
            <i class="fas fa-plug"></i><span class="k">{{ k.label }}</span>
            <span class="v num" *ngIf="k.calls">{{ k.calls }} calls</span>
            <span class="p num" *ngIf="k.tools + k.deferred">{{ k.tools + k.deferred }} tools</span>
        </div>
    </div>
</ng-container>
</ng-container>
<ng-container *ngSwitchCase="'files'">
<button class="sec" (click)="toggleFiles(s)" [attr.aria-expanded]="sections.has('files')">
    <i class="fas chevron" [class.fa-chevron-right]="!sections.has('files')" [class.fa-chevron-down]="sections.has('files')"></i>
    <span class="sec-name">Files</span>
    <span class="sec-sum num">{{ fileList ? (fileList.files.length | number) + (fileList.truncated ? '+' : '') + ' files' : filesLoading ? '…' : filesMissing ? 'Folder gone' : '' }}</span>
</button>
<div class="sec-body tree" *ngIf="sections.has('files')">
    <p class="note empty" *ngIf="filesMissing && !filesLoading">This session's folder no longer exists.</p>
    <ng-container *ngIf="fileList">
        <div class="tree-filter">
            <input type="search" placeholder="Filter files" [(ngModel)]="fileQuery" (keydown.escape)="clearFileQuery()" aria-label="Filter files">
        </div>
        <ng-container *ngIf="fileTree() as view">
            <div role="tree" aria-label="Project files">
                <ng-container *ngFor="let r of view.rows; trackBy: trackByRow">
                    <button *ngIf="r.kind === 'dir'" class="node dir" role="treeitem" [attr.aria-expanded]="!r.collapsed" [style.padding-left.px]="r.depth * 14" (click)="toggleFileDir(r.key)" [title]="r.key">
                        <span class="twisty" [ngSwitch]="r.collapsed"><ng-container *ngSwitchCase="true">${ICON.chevronRight}</ng-container><ng-container *ngSwitchDefault>${ICON.chevronDown}</ng-container></span>
                        <ng-container [ngSwitch]="r.collapsed"><ng-container *ngSwitchCase="true">${ICON.folder}</ng-container><ng-container *ngSwitchDefault>${ICON.folderOpen}</ng-container></ng-container>
                        <span class="k">{{ r.name }}</span>
                        <span class="v num" *ngIf="r.collapsed">{{ r.files }}</span>
                    </button>
                    <button *ngIf="r.kind === 'file'" class="node file" role="treeitem" [style.padding-left.px]="r.depth * 14 + 14"
                        (click)="openFile(r.key)" (contextmenu)="fileMenu(r.key, $event)" [title]="r.key + '\\nClick to open in a new tab'">
                        <ng-container [ngSwitch]="fileKind(r.name)">
                            <ng-container *ngSwitchCase="'code'">${ICON.code}</ng-container>
                            <ng-container *ngSwitchCase="'image'">${ICON.image}</ng-container>
                            <ng-container *ngSwitchDefault>${ICON.doc}</ng-container>
                        </ng-container>
                        <span class="k">{{ r.name }}</span>
                    </button>
                </ng-container>
            </div>
            <p class="note" *ngIf="!view.matches">{{ fileQuery.trim() ? 'No file matches the filter.' : 'This folder has no files.' }}</p>
            <p class="note" *ngIf="view.capped">Showing the first {{ view.rows.length }} rows. Type in the filter to narrow them down.</p>
            <p class="note" *ngIf="fileList.truncated">The folder holds more files than the {{ fileList.files.length | number }} listed.</p>
        </ng-container>
    </ng-container>
</div>
</ng-container>
<ng-container *ngSwitchCase="'outputs'">
<button class="sec" *ngIf="!insights?.outputs?.length" (click)="toggleSection('outputs')" [attr.aria-expanded]="sections.has('outputs')">
    <i class="fas chevron" [class.fa-chevron-right]="!sections.has('outputs')" [class.fa-chevron-down]="sections.has('outputs')"></i>
    <span class="sec-name">Outputs</span><span class="sec-sum">{{ insightsLoading ? '…' : 'None' }}</span>
</button>
<p class="note empty" *ngIf="!insights?.outputs?.length && !insightsLoading && sections.has('outputs')">Files Claude creates or edits will appear here.</p>
<ng-container *ngIf="insights?.outputs?.length">
    <button class="sec" (click)="toggleSection('outputs')" [attr.aria-expanded]="sections.has('outputs')">
        <i class="fas chevron" [class.fa-chevron-right]="!sections.has('outputs')" [class.fa-chevron-down]="sections.has('outputs')"></i>
        <span class="sec-name">Outputs</span>
        <span class="sec-sum num">{{ insights!.outputs.length }} files <span class="add">+{{ outputTotals.added }}</span> <span class="del">−{{ outputTotals.removed }}</span></span>
    </button>
    <div class="sec-body tree" *ngIf="sections.has('outputs')" role="tree">
        <ng-container *ngFor="let r of outputTree(s); trackBy: trackByRow">
            <button *ngIf="r.kind === 'dir'" class="node dir" role="treeitem" [attr.aria-expanded]="!r.collapsed" [style.padding-left.px]="r.depth * 14" (click)="toggleDir(r)" [title]="r.key">
                <span class="twisty" [ngSwitch]="r.collapsed"><ng-container *ngSwitchCase="true">${ICON.chevronRight}</ng-container><ng-container *ngSwitchDefault>${ICON.chevronDown}</ng-container></span>
                <ng-container [ngSwitch]="r.collapsed"><ng-container *ngSwitchCase="true">${ICON.folder}</ng-container><ng-container *ngSwitchDefault>${ICON.folderOpen}</ng-container></ng-container>
                <span class="k">{{ r.name }}</span>
                <span class="v num" *ngIf="r.collapsed">{{ r.files }}</span>
                <span class="add num">{{ r.added ? '+' + r.added : '' }}</span><span class="del num">{{ r.removed ? '−' + r.removed : '' }}</span>
            </button>
            <button *ngIf="r.kind === 'file'" class="node file" role="treeitem" [style.padding-left.px]="r.depth * 14 + 14"
                (click)="openOutput(r.output!)" (contextmenu)="outputMenu(r.output!, $event)" [title]="r.output!.path + '\\nClick to open in a new tab'">
                <ng-container [ngSwitch]="fileKind(r.name)">
                    <ng-container *ngSwitchCase="'code'">${ICON.code}</ng-container>
                    <ng-container *ngSwitchCase="'image'">${ICON.image}</ng-container>
                    <ng-container *ngSwitchDefault>${ICON.doc}</ng-container>
                </ng-container>
                <span class="k">{{ r.name }}</span>
                <span class="add num">{{ r.added ? '+' + r.added : '' }}</span><span class="del num">{{ r.removed ? '−' + r.removed : '' }}</span>
            </button>
        </ng-container>
    </div>
</ng-container>
</ng-container>
<ng-container *ngSwitchCase="'git'">
<button class="sec" (click)="toggleGit(s)" [attr.aria-expanded]="sections.has('git')">
    <i class="fas chevron" [class.fa-chevron-right]="!sections.has('git')" [class.fa-chevron-down]="sections.has('git')"></i>
    <span class="sec-name">Git</span>
    <span class="sec-sum num" *ngIf="gitContext as git; else noGit">
        <span class="branch">{{ git.branch || git.detached || 'no branch' }}</span>
        <span *ngIf="git.ahead" title="Commits not pushed yet"> ↑{{ git.ahead }}</span><span *ngIf="git.behind" title="Commits to pull"> ↓{{ git.behind }}</span>
        · {{ git.files.length ? git.files.length + (git.truncated ? '+' : '') + ' changed' : 'clean' }}
    </span>
    <ng-template #noGit><span class="sec-sum">{{ gitLoading ? '…' : gitMissing === 'repo' ? 'Not a repository' : gitMissing === 'folder' ? 'Folder gone' : gitMissing === 'git' ? 'Git unavailable' : 'None' }}</span></ng-template>
</button>
<div class="sec-body" *ngIf="sections.has('git')">
    <ng-container *ngIf="!gitContext && !gitLoading" [ngSwitch]="gitMissing">
        <p class="note empty" *ngSwitchCase="'folder'">This session's folder no longer exists.</p>
        <p class="note empty" *ngSwitchCase="'git'">Git did not run: it is not installed, or it did not answer in time.</p>
        <p class="note empty" *ngSwitchDefault>This session's folder is not a Git repository. Run <code>git init</code> there to start one.</p>
    </ng-container>
    <ng-container *ngIf="gitContext as git">
        <div class="kv" [title]="git.root">
            <span class="k">Branch</span>
            <span class="v git-v">{{ git.branch || ('detached at ' + git.detached) }}<span class="dim" *ngIf="git.upstream"> → {{ git.upstream }}</span></span>
        </div>
        <div class="kv" *ngIf="git.ahead || git.behind">
            <span class="k">Sync</span>
            <span class="v git-v">{{ git.ahead ? git.ahead + ' to push' : '' }}{{ git.ahead && git.behind ? ', ' : '' }}{{ git.behind ? git.behind + ' to pull' : '' }}</span>
        </div>
        <div class="kv" *ngIf="git.lastCommit as c" [title]="c.hash + '  ' + c.subject">
            <span class="k">Last commit</span>
            <span class="v git-v"><span class="dim">{{ c.hash }}</span> {{ c.subject }} <span class="dim">· {{ relativeTime(c.at) }}</span></span>
        </div>
        <div class="git-files" *ngIf="git.files.length" role="list">
            <div class="git-head"><span>Uncommitted</span><span class="num" *ngIf="gitTotals(git).added || gitTotals(git).removed"><span class="add">+{{ gitTotals(git).added }}</span> <span class="del">−{{ gitTotals(git).removed }}</span></span></div>
            <button class="node file git-file" *ngFor="let f of git.files; trackBy: trackByPath" role="listitem" [attr.data-change]="f.change"
                [disabled]="f.change === 'deleted'" (click)="openGitFile(git, f)"
                [title]="f.path + '\\n' + f.change + (f.staged ? ', staged' : '') + (f.change === 'deleted' ? '' : '\\nClick to open')">
                <span class="git-letter">{{ gitLetter(f) }}</span>
                <span class="k">{{ gitName(f) }}<span class="dim" *ngIf="gitDir(f)"> {{ gitDir(f) }}</span></span>
                <span class="add num">{{ f.added ? '+' + f.added : '' }}</span><span class="del num">{{ f.removed ? '−' + f.removed : '' }}</span>
            </button>
            <p class="note" *ngIf="git.truncated">Showing the first {{ git.files.length }} changed files.</p>
        </div>
        <p class="note empty" *ngIf="!git.files.length">Working tree clean.</p>
    </ng-container>
</div>
</ng-container>
</ng-container>
`

export const SIDEBAR_TEMPLATE = `
<div class="resize" (mousedown)="startResize($event)" aria-hidden="true"></div>

<div class="top">
    <div class="search">
        <i class="fas fa-magnifying-glass"></i>
        <input type="search" placeholder="Filter sessions" [(ngModel)]="query" (ngModelChange)="rebuild()"
            (keydown.escape)="clearQuery()" aria-label="Filter sessions">
    </div>
    <button class="icon" (click)="addMenu($event)" title="New session and more" aria-label="New session and more" aria-haspopup="menu"><i class="fas fa-plus"></i></button>
    <button class="icon" (click)="openSettings()" title="Claude sessions settings" aria-label="Claude sessions settings"><i class="fas fa-gear"></i></button>
</div>

<div class="list" role="tree">
    <div class="gblock" *ngFor="let g of groups; trackBy: trackByKey" [attr.data-key]="g.key" [attr.data-movable]="g.kind === 'project' || g.kind === 'label' || g.kind === 'all' ? '' : null">
        <div class="group" role="treeitem" tabindex="0" [attr.aria-expanded]="!g.collapsed" [attr.data-kind]="g.kind" [attr.data-tone]="g.tone"
            (pointerdown)="pointerDown($event, 'group', g.key, g.key)"
            (click)="toggleGroup(g)" (keydown.enter)="toggleGroup(g)" (contextmenu)="groupMenu(g, $event)">
            <i class="fas chevron" [class.fa-chevron-right]="g.collapsed" [class.fa-chevron-down]="!g.collapsed"></i>
            <ng-container [ngSwitch]="g.kind">
                <span *ngSwitchCase="'project'" class="swatch"></span>
                <span *ngSwitchCase="'color'" class="swatch" [class.none]="!g.swatch" [style.background]="g.swatch"></span>
                <i *ngSwitchCase="'label'" class="fas fa-tag kind"></i>
                <i *ngSwitchCase="'pinned'" class="fas fa-thumbtack kind"></i>
                <i *ngSwitchCase="'archived'" class="fas fa-box-archive kind"></i>
            </ng-container>
            <input *ngIf="isEditing('group', g.key); else groupName" ${EDIT_INPUT} aria-label="Group name">
            <ng-template #groupName><span class="name">{{ g.label }}</span></ng-template>
            <span class="group-state" *ngIf="g.collapsed && g.state" [attr.data-state]="g.state">
                <span class="spin" *ngIf="g.state === 'working' || g.state === 'starting' || g.state === 'elsewhere-working'; else dotState"></span>
                <ng-template #dotState><span class="dot" [class.needs]="g.state === 'needs-input'" [class.done]="g.state === 'done'" [class.ring]="g.state === 'open' || g.state === 'elsewhere-waiting'"></span></ng-template>
            </span>
        </div>

        <ng-container *ngIf="!g.collapsed">
            <ng-container *ngFor="let s of g.sessions; trackBy: trackById">
            <div class="entry" role="treeitem" tabindex="0"
                [attr.data-state]="states.get(s.id)" [class.unseen]="isUnseen(s)" [class.quiet]="!states.get(s.id)"
                [class.colored]="!!s.meta.color" [style.--session]="colorCss(s.meta.color)" [class.expanded]="shownId === s.id" [attr.aria-selected]="shownId === s.id"
                [attr.data-key]="s.id" [attr.data-group]="g.key" (pointerdown)="pointerDown($event, 'session', s.id, g.key)"
                (click)="activate(s)" (keydown.enter)="activate(s)" (contextmenu)="menu(s, $event)" (mouseenter)="showTooltip(s, $event)">
                ${GLYPH}
                <input *ngIf="isEditing('title', s.id) || isEditing('label', s.id); else title" ${EDIT_INPUT}
                    [attr.placeholder]="isEditing('label', s.id) ? 'New group name' : null" [attr.aria-label]="isEditing('label', s.id) ? 'New group name' : 'Session name'">
                <ng-template #title>
                    <span class="title">{{ s.title }}</span>
                    <span class="hint" *ngIf="hint(s) as h">{{ h }}</span>
                    <span class="where" *ngIf="g.kind !== 'project'" [attr.data-tone]="s.tone" [title]="s.projectName">{{ s.projectName }}</span>
                </ng-template>
                <span class="wt-tag" *ngIf="s.worktree as w" [class.gone]="!w.exists" [title]="worktreeTitle(s)">⎇ {{ w.name }}</span>
                <span class="model-tag" *ngIf="sessionTag(s) as m" [title]="'Model and effort of its latest reply: ' + sessionModel(s)">{{ m }}</span>
                <span class="trail num">{{ trail(s) }}</span>
            </div>
            </ng-container>
            <button class="more" *ngIf="g.more" (click)="showMore(g)">Show {{ g.more }} more</button>
        </ng-container>
    </div>

    <p class="empty" *ngIf="!groups.length">
        <ng-container *ngIf="query; else none">No session matches “{{ query }}”.</ng-container>
        <ng-template #none>No Claude Code sessions yet.</ng-template>
    </p>
</div>

<section class="dock" *ngIf="detailSession as s" [attr.aria-label]="'Details of ' + s.title">
    <div class="dock-body">${INLINE}</div>
</section>

<footer class="usage" *ngIf="showUsage">
    <div class="limits" *ngIf="limitViews.length; else noLimits">
        <div class="limit" *ngFor="let l of limitViews" [attr.data-level]="l.level" [title]="l.detail">
            <div class="limit-line"><span>{{ l.short }} <span class="resets">· resets {{ l.resets }}</span></span><b>{{ l.left | number:'1.0-0' }}% left</b></div>
            <div class="bar" role="meter" [attr.aria-valuenow]="l.used" aria-valuemin="0" aria-valuemax="100" [attr.aria-label]="l.detail"><i [style.width.%]="l.used"></i></div>
        </div>
    </div>
    <ng-template #noLimits><div class="limits-empty">Plan limits show up after a session started here replies.</div></ng-template>
    <div class="spend" *ngIf="showCost" [title]="spendTooltip"><span>Today <b>{{ money(totals.today) }}</b></span><span>7 days <b>{{ money(totals.week) }}</b></span></div>
</footer>
`
