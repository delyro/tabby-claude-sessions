/**
 * Ledger: one line per session, limits as two hairline bars on top, spend at the
 * bottom. Colours and type come from the active Tabby theme only.
 */
export const SIDEBAR_STYLES = `
:host {
    --line: color-mix(in srgb, var(--theme-fg, #ccc) 9%, transparent);
    --hover: color-mix(in srgb, var(--theme-fg, #ccc) 6%, transparent);
    --muted: var(--theme-fg-less-2, rgba(204, 204, 204, .55));
    position: relative;
    display: flex;
    flex-direction: column;
    flex: none;
    width: 240px;
    min-width: 200px;
    max-width: 480px;
    height: 100%;
    background: var(--theme-bg-more-2, var(--body-bg));
    border-left: 1px solid var(--theme-secondary, var(--line));
    color: var(--theme-fg, var(--bs-body-color));
    font-size: 12.5px;
    line-height: 1.4;
    user-select: none;
    container: sidebar / inline-size;
}
:host(.side-left) { border-left: 0; border-right: 1px solid var(--theme-secondary, var(--line)); }
.resize { position: absolute; top: 0; bottom: 0; left: -3px; width: 6px; cursor: col-resize; z-index: 2; }
:host(.side-left) .resize { left: auto; right: -3px; }
button { font: inherit; color: inherit; background: none; border: 0; padding: 0; }
:focus-visible { outline: 1px solid var(--theme-primary); outline-offset: -1px; }

.top { flex: none; display: flex; align-items: center; gap: 4px; padding: 7px 6px 4px 8px; }
.search { flex: 1; min-width: 0; position: relative; }
.search i { position: absolute; left: 8px; top: 50%; transform: translateY(-50%); font-size: 10px; color: var(--muted); pointer-events: none; }
.search input {
    width: 100%; padding: 2px 8px 2px 24px; border-radius: 4px; font: inherit; font-size: 12px;
    border: 1px solid var(--line); background: rgba(0, 0, 0, .15); color: var(--theme-fg); outline: none;
}
.search input:focus { border-color: var(--theme-primary); }

.list { flex: 1; min-height: 0; overflow-y: auto; padding: 4px 0 8px; }
/* Scrolls by wheel or trackpad without showing a scrollbar. */
.list, .dock-body { scrollbar-width: none; }
.list::-webkit-scrollbar, .dock-body::-webkit-scrollbar { display: none; }
.group { display: flex; align-items: center; gap: 6px; height: 24px; margin-top: 4px; padding: 0 10px 0 8px; cursor: default; white-space: nowrap; font-weight: 600; font-size: 12px; }
.group:hover { background: var(--hover); }
.group .chevron { width: 9px; font-size: 8px; color: var(--muted); }
.group .swatch { width: 8px; height: 8px; border-radius: 2px; flex: none; background: var(--tone, var(--muted)); }
.group .swatch.none { background: none !important; box-shadow: inset 0 0 0 1.5px var(--muted); }
.group .kind { font-size: 9.5px; width: 9px; color: var(--muted); }
.group .name { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
.group-state { margin-left: auto; display: grid; place-items: center; width: 9px; height: 9px; }
[data-tone="primary"] { --tone: var(--theme-primary); }
[data-tone="success"] { --tone: var(--theme-success); }
[data-tone="warning"] { --tone: var(--theme-warning); }
[data-tone="info"]    { --tone: var(--theme-info); }
[data-tone="danger"]  { --tone: var(--theme-danger); }
.entry { display: flex; align-items: center; gap: 7px; height: 24px; padding: 0 10px 0 23px; cursor: default; white-space: nowrap; }
.entry:hover { background: var(--hover); }
.entry.quiet .title { color: var(--theme-fg-less, var(--theme-fg)); opacity: .8; }
.entry.unseen .title { font-weight: 600; }
.title { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
.hint { flex: none; max-width: 40%; overflow: hidden; text-overflow: ellipsis; font-size: 11px; color: var(--theme-warning); }
.trail { margin-left: auto; padding-left: 6px; flex: none; font-size: 11px; color: var(--muted); font-variant-numeric: tabular-nums; }
.edit { flex: 1; min-width: 0; height: 20px; padding: 0 5px; font: inherit; border: 1px solid var(--theme-primary); border-radius: 3px; background: rgba(0, 0, 0, .2); color: var(--theme-fg); outline: none; }

.glyph { width: 9px; height: 9px; flex: none; display: grid; place-items: center; }
.dot { width: 7px; height: 7px; border-radius: 50%; }
.dot.needs { background: var(--theme-warning); box-shadow: 0 0 0 2px color-mix(in srgb, var(--theme-warning) 25%, transparent); }
.dot.done { background: var(--theme-success); }
.dot.ring { box-shadow: inset 0 0 0 1.5px var(--muted); }
.dot.idle { width: 5px; height: 5px; background: var(--muted); opacity: .5; }
.spin { width: 9px; height: 9px; border-radius: 50%; border: 1.6px solid var(--theme-primary); border-right-color: transparent; animation: cs-spin 1s linear infinite; }
.spin.slow { animation-duration: 1.8s; opacity: .7; }
@keyframes cs-spin { to { transform: rotate(360deg); } }

.more { display: block; width: 100%; text-align: left; padding: 2px 10px 2px 39px; font-size: 11px; color: var(--muted); }
.more:hover { color: var(--theme-fg); }
.agent-more { padding-left: 24px; }
.empty { margin: 0; padding: 16px 12px; color: var(--muted); font-size: 12px; }

.icon { flex: none; width: 24px; height: 24px; border-radius: 4px; display: grid; place-items: center; color: var(--muted); font-size: 11px; }
.icon:hover { background: var(--hover); color: var(--theme-fg); }

.usage { flex: none; display: flex; flex-direction: column; gap: 6px; padding: 7px 10px 8px; border-top: 1px solid var(--line); font-size: 11px; color: var(--muted); }
.limits { display: flex; flex-direction: column; gap: 6px; }
.limit { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 3px; }
.limit-line { display: flex; justify-content: space-between; gap: 6px; white-space: nowrap; }
.limit-line > span { overflow: hidden; text-overflow: ellipsis; }
.resets { opacity: .75; }
.usage b { color: var(--theme-fg); font-weight: 500; font-variant-numeric: tabular-nums; }
.bar { height: 4px; border-radius: 2px; background: var(--line); overflow: hidden; }
.bar i { display: block; height: 100%; min-width: 2px; border-radius: 2px; background: var(--theme-primary); transition: width .4s ease; }
[data-level="warn"] .bar i { background: var(--theme-warning); }
[data-level="critical"] .bar i { background: var(--theme-danger); }
[data-level="critical"] .limit-line b { color: var(--theme-danger); }
.spend { display: flex; justify-content: space-between; gap: 12px; white-space: nowrap; }

/* session colour: the whole row tinted, with a full-height bar on its edge */
.entry { position: relative; }
/* ---------- details dock ---------- */
.entry.expanded { background: var(--hover); }
.entry.colored { background: color-mix(in srgb, var(--session) 14%, transparent); }
.entry.colored:hover, .entry.colored.expanded { background: color-mix(in srgb, var(--session) 22%, transparent); }
.entry.colored::before { content: ''; position: absolute; left: 0; top: 0; bottom: 0; width: 2px; background: var(--session); }
.dock { position: relative; flex: none; display: flex; flex-direction: column; max-height: 55%; border-top: 1px solid var(--line); background: color-mix(in srgb, var(--theme-fg, #ccc) 3%, transparent); }
.dock-body { flex: 1; min-height: 0; overflow-y: auto; padding: 4px 10px 8px 10px; }
.sec { display: flex; align-items: center; gap: 6px; width: 100%; height: 22px; text-align: left; font-size: 11.5px; white-space: nowrap; }
/* A hairline between Plan, Context, MCP and Outputs; ng-container leaves them siblings. */
.dock-body .sec ~ .sec { box-sizing: border-box; height: 29px; margin-top: 4px; padding-top: 6px; border-top: 1px solid var(--line); }
.sec:hover .sec-name { color: var(--theme-fg); }
.sec .chevron, .node .chevron { width: 8px; flex: none; font-size: 7.5px; color: var(--muted); }
.sec-name { font-weight: 600; color: var(--theme-fg-less, var(--theme-fg)); }
.sec-sum { margin-left: auto; color: var(--muted); font-size: 11px; overflow: hidden; text-overflow: ellipsis; }
.sec-sum .add, .sec-sum .del { margin-left: 5px; }
.sec-sum .add { color: var(--theme-success); }
.sec-sum .del { color: var(--theme-danger); }
.sec-sum.warn { color: var(--theme-warning); }
.sec-body { padding: 0 0 4px 14px; }
.stack { margin: 0 0 4px 14px; }
.node { display: flex; align-items: center; gap: 5px; width: 100%; height: 20px; border-radius: 3px; text-align: left; font-size: 11.5px; white-space: nowrap; }
.node:hover { background: var(--hover); }
.node .k { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; color: var(--theme-fg-less, var(--theme-fg)); }
.node.dir .k { color: var(--theme-fg); }
.node .v { color: var(--muted); font-size: 10.5px; }
.ficon { width: 14px; height: 14px; flex: none; fill: none; stroke: currentColor; stroke-width: 1.25; stroke-linecap: round; stroke-linejoin: round; color: var(--muted); }
.twisty { display: grid; place-items: center; width: 10px; flex: none; margin-right: -2px; }
.twisty .ficon { width: 10px; height: 10px; stroke-width: 1.6; }
.node:hover .ficon { color: var(--theme-fg-less, var(--theme-fg)); }
.node { gap: 6px; height: 22px; }
.node .add, .node .del { flex: none; font-size: 10.5px; text-align: right; }
.node .add { min-width: 30px; }
.node .del { min-width: 26px; padding-right: 2px; }
.num { font-variant-numeric: tabular-nums; }
.stack { display: flex; height: 4px; border-radius: 3px; overflow: hidden; background: var(--line); }
.stack i { display: block; height: 100%; min-width: 0; }
.stack i + i { box-shadow: inset 1px 0 0 var(--theme-bg-more-2, #000); }
[data-part="messages"], [data-part="used"] { background: var(--theme-primary); }
[data-part="mcpTools"] { background: var(--theme-warning); }
[data-part="systemTools"] { background: var(--theme-success); }
[data-part="systemPrompt"] { background: var(--theme-info); }
[data-part="skills"] { background: var(--theme-danger); }
[data-part="mcpInstructions"] { background: color-mix(in srgb, var(--theme-fg, #ccc) 45%, transparent); }
[data-part="buffer"] { background: color-mix(in srgb, var(--theme-fg, #ccc) 18%, transparent); }
[data-part="memory"] { background: color-mix(in srgb, var(--theme-fg, #ccc) 30%, transparent); }
.stack [data-part="free"] { background: transparent; }
.kv { display: flex; align-items: center; gap: 7px; width: 100%; min-height: 20px; font-size: 11.5px; text-align: left; white-space: nowrap; }
.kv .k { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; color: var(--theme-fg-less, var(--theme-fg)); }
.kv .v { flex: none; color: var(--theme-fg); }
.kv .p { flex: none; min-width: 38px; text-align: right; color: var(--muted); }
.kv.dim .k, .kv.dim .v { color: var(--muted); }
.kv .mono { font-family: var(--terminal-font, monospace); font-size: 11px; overflow: hidden; text-overflow: ellipsis; min-width: 0; }
.sq { width: 8px; height: 8px; flex: none; border-radius: 2px; }
.sq[data-part="free"] { box-shadow: inset 0 0 0 1px var(--muted); }
.sq:not([data-part]) { box-shadow: inset 0 0 0 1px var(--line); }
.sq.none { box-shadow: none; }
.conn > i { width: 10px; flex: none; text-align: center; font-size: 10px; color: var(--muted); }
.conn[data-status="failed"] > i { color: var(--theme-danger); }
.conn[data-status="pending"] > i { color: var(--theme-warning); }
.add { color: var(--theme-success); }
.add { min-width: 34px; text-align: right; }
.del { color: var(--theme-danger); min-width: 30px; }
.conn .p { min-width: 0; }
.note { margin: 4px 0 2px; font-size: 10.5px; color: var(--muted); line-height: 1.35; white-space: normal; }

/* ---------- waiting for you ---------- */
.act { flex: none; display: inline-flex; align-items: center; height: 20px; padding: 0 8px; border-radius: 4px; font-size: 11px; background: var(--hover); white-space: nowrap; }
.act.primary { background: var(--theme-primary); color: var(--theme-primary-fg, #fff); }
.act.primary:hover { filter: brightness(1.1); }
.waiting { margin: 2px 0 6px; padding: 6px 8px; border-radius: 5px; background: color-mix(in srgb, var(--theme-warning) 10%, transparent); border: 1px solid color-mix(in srgb, var(--theme-warning) 30%, transparent); }
.waiting-head { display: flex; align-items: center; gap: 7px; }
.waiting-reason { flex: 1; min-width: 0; font-weight: 600; font-size: 12px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.waiting-detail { display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden; margin-top: 5px; padding: 0; background: none; color: var(--theme-fg); font-family: var(--terminal-font, monospace); font-size: 11px; white-space: pre-wrap; overflow-wrap: anywhere; }

/* ---------- plan ---------- */
.plan-bar [data-part="done"] { background: var(--theme-success); }
.task { display: flex; align-items: center; gap: 7px; min-height: 20px; font-size: 11.5px; white-space: nowrap; }
.task .k { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; color: var(--theme-fg-less, var(--theme-fg)); }
.task[data-status="in_progress"] .k { color: var(--theme-fg); font-weight: 600; }
.task[data-status="completed"] .k { color: var(--muted); text-decoration: line-through; text-decoration-color: color-mix(in srgb, var(--theme-fg, #ccc) 30%, transparent); }
.task-mark { width: 12px; height: 12px; flex: none; display: grid; place-items: center; }
.task-mark .ring { width: 9px; height: 9px; border-radius: 50%; box-shadow: inset 0 0 0 1.25px var(--muted); }
.task-mark .ring.half { background: linear-gradient(90deg, var(--muted) 50%, transparent 50%); }
.task-mark .cross { font-size: 9px; line-height: 1; color: var(--theme-danger, #e06c75); }
.agent .agent-type { color: var(--theme-fg); }
.agent[data-status="interrupted"] .k, .agent[data-status="failed"] .k { opacity: .75; }
.agent[aria-expanded="true"] { background: var(--hover); }
.where { flex: 0 1 auto; min-width: 0; max-width: 38%; font-size: 11px; color: var(--muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.where::before { content: ''; display: inline-block; width: 6px; height: 6px; margin: 0 4px 1px 0; border-radius: 2px; background: var(--tone, var(--muted)); }
.wt-tag { flex: 0 1 auto; min-width: 0; max-width: 30%; font-size: 10.5px; color: var(--muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.wt-tag.gone { text-decoration: line-through; opacity: .7; }
/* The title keeps its room; project, worktree and model give way, and go when the sidebar is narrow. */
.entry .title { flex: 0 1 auto; min-width: 35%; }
.entry .where, .entry .wt-tag { flex-shrink: 3; }
@container sidebar (max-width: 330px) {
    .entry .model-tag, .entry .where { display: none; }
}
@container sidebar (max-width: 260px) {
    .entry .wt-tag { display: none; }
}
.entry .model-tag { margin-left: auto; }
.entry .model-tag + .trail { margin-left: 0; }
.model-tag { flex: none; font-size: 10.5px; line-height: 14px; white-space: nowrap; color: var(--muted); padding: 0 4px; border: 1px solid var(--line); border-radius: 3px; }
.agent-peek { margin: 0 0 6px 18px; padding: 4px 0 2px 8px; border-left: 1px solid var(--line); }
.peek-k { font-size: 10.5px; color: var(--muted); margin-top: 4px; }
.peek-text { font-size: 11.5px; white-space: pre-wrap; overflow-wrap: anywhere; user-select: text; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 6; overflow: hidden; }
.peek-step { display: flex; align-items: center; gap: 6px; margin-top: 5px; font-size: 11px; color: var(--muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.peek-step .spin { flex: none; }
.peek-foot { display: flex; align-items: center; gap: 8px; margin-top: 5px; font-size: 11px; color: var(--muted); }
.peek-open { margin-left: auto; color: var(--theme-primary); font-size: 11px; }
.peek-open:hover { text-decoration: underline; }
.peek-open.next { margin-left: 10px; }
.agents-running { color: var(--theme-fg); }
.task-mark .check svg { width: 11px; height: 11px; fill: none; stroke: var(--theme-success); stroke-width: 1.8; stroke-linecap: round; stroke-linejoin: round; display: block; }
.plan-file { margin-top: 2px; }

.tree-filter { margin: 2px 0 4px; }
.tree-filter input {
    width: 100%; padding: 1px 8px; border-radius: 4px; font: inherit; font-size: 11.5px;
    border: 1px solid var(--line); background: rgba(0, 0, 0, .15); color: var(--theme-fg); outline: none;
}
.tree-filter input:focus { border-color: var(--theme-primary); }
.sec-body .note.empty { margin-left: 0; }
/* Empty-state line under a section header: aligned with the section name (chevron 8px + gap 6px), without the padding of the generic .empty. */
.note.empty { margin: 2px 0 6px 14px; padding: 0; }

/* ---------- drag and drop ("lift", see sortable.ts) ---------- */
.group, .entry, .gblock { position: relative; }
.lifted { z-index: 2; }
.entry.lifted, .gblock.lifted > .group { scale: 1.012; border-radius: 4px;
    background: color-mix(in srgb, var(--theme-fg, #ccc) 9%, var(--theme-bg-more-2, #1e1e1e));
    box-shadow: 0 6px 18px rgba(0, 0, 0, .45), 0 0 0 1px color-mix(in srgb, var(--theme-primary) 35%, transparent); }
.gblock.folded > :not(.group) { display: none; }
/* Inset the raised row so it grows inside the sidebar; the padding keeps its content in place. */
.entry.lifted { margin: 0 8px; padding-left: 15px; padding-right: 2px; }
.gblock.lifted > .group { margin-left: 8px; margin-right: 8px; padding-left: 0; padding-right: 2px; }
:host-context(body.claude-sorting) .entry:hover:not(.lifted), :host-context(body.claude-sorting) .group:hover { background: transparent; }

/* ---------- git ---------- */
.sec-sum .branch { color: var(--theme-fg-less, var(--theme-fg)); }
.git-v { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; text-align: right; }
.dim { color: var(--muted); }
.git-files { margin-top: 4px; }
.git-head { display: flex; justify-content: space-between; height: 20px; align-items: center; font-size: 11px; color: var(--muted); }
.git-letter { width: 12px; flex: none; text-align: center; font-family: var(--terminal-font, monospace); font-size: 10.5px; font-weight: 600; }
.git-file[data-change="modified"] .git-letter { color: var(--theme-warning); }
.git-file[data-change="added"] .git-letter, .git-file[data-change="untracked"] .git-letter { color: var(--theme-success); }
.git-file[data-change="deleted"] .git-letter, .git-file[data-change="conflict"] .git-letter { color: var(--theme-danger); }
.git-file[data-change="renamed"] .git-letter { color: var(--theme-info, var(--theme-primary)); }
.git-file[data-change="deleted"] .k { text-decoration: line-through; color: var(--muted); }
.git-file:disabled { cursor: default; }
.git-file .k .dim { font-size: 10.5px; }
.note code { font-size: inherit; color: var(--theme-fg); background: none; padding: 0; }

@media (prefers-reduced-motion: reduce) {
    .spin { animation: none; }
    .bar i { transition: none; }
}
`
