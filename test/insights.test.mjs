import { test } from 'node:test'
import assert from 'node:assert/strict'
import { InsightsBuilder, contextBreakdown, mcpServerOf, connectorLabel, serverId } from '../dist/insights.js'
import { sessionColorCss, isSessionColor } from '../dist/colors.js'

const at = '2026-12-03T10:00:00.000Z'

test('mcp server names', () => {
    assert.equal(mcpServerOf('mcp__claude_ai_Gmail__search'), 'claude_ai_Gmail')
    assert.equal(mcpServerOf('Bash'), null)
    assert.equal(connectorLabel('claude_ai_Google_Drive'), 'claude.ai Google Drive')
    assert.equal(connectorLabel('plugin_playwright_playwright'), 'playwright')
    assert.equal(serverId('claude.ai Claude Docs'), 'claude_ai_Claude_Docs')
})

test('context parts, connectors and deferred tools', () => {
    const b = new InsightsBuilder()
    b.add({ type: 'api-request-shape', shape: {
        system: [{ type: 'text', text: 'x'.repeat(4000) }],
        tools: [{ name: 'Bash', description: 'd'.repeat(390) }, { name: 'mcp__easel__chart', description: 'e'.repeat(790) }],
    } })
    b.add({ type: 'attachment', attachment: { type: 'mcp_instructions_delta', addedNames: ['claude.ai Gmail'], addedBlocks: ['g'.repeat(400)], removedNames: [] } })
    b.add({ type: 'attachment', attachment: { type: 'deferred_tools_delta', addedNames: ['mcp__claude_ai_Gmail__search', 'mcp__easel__chart', 'CronList'], removedNames: [], failedMcpServers: ['easel'] } })
    b.add({ type: 'attachment', attachment: { type: 'skill_listing', content: 's'.repeat(800), isInitial: true } })
    b.add({ type: 'attachment', attachment: { type: 'instructions', files: [{ path: '/p/CLAUDE.md', type: 'Project', content: 'm'.repeat(1200) }] } })
    b.add({ type: 'assistant', timestamp: at, message: { content: [{ type: 'tool_use', id: 't1', name: 'mcp__claude_ai_Gmail__search', input: {} }] } })
    const r = b.result()
    const tokens = Object.fromEntries(r.fixed.map(p => [p.key, p.tokens]))
    assert.equal(tokens.systemPrompt, Math.round(4000 / 3.1))
    assert.equal(tokens.skills, Math.round(800 / 3.1))
    assert.equal(tokens.memory, Math.round(1200 / 3.1))
    assert.equal(tokens.mcpInstructions, Math.round(400 / 3.1))
    assert.ok(tokens.mcpTools > tokens.systemTools)
    assert.equal(r.deferredMcpTools, 1, 'easel chart is loaded, so not deferred')
    assert.equal(r.deferredSystemTools, 1)
    const gmail = r.connectors.find(c => c.id === 'claude_ai_Gmail')
    assert.deepEqual([gmail.label, gmail.calls, gmail.deferred, gmail.status], ['claude.ai Gmail', 1, 1, 'connected'])
    assert.equal(r.connectors.find(c => c.id === 'easel').status, 'failed')

    const { parts, free } = contextBreakdown(r.fixed, 10_000, 100_000)
    assert.equal(parts[0].key, 'messages')
    assert.equal(parts.reduce((a, p) => a + p.tokens, 0), 10_000)
    assert.equal(free, 90_000)
    const tight = contextBreakdown(r.fixed, 500, 1000).parts
    assert.ok(tight.reduce((a, p) => a + p.tokens, 0) <= 501, 'estimates never exceed the measured fill')
})

test('outputs count written lines and ignore other tools', () => {
    const b = new InsightsBuilder()
    b.add({ type: 'assistant', timestamp: at, message: { content: [
        { type: 'tool_use', id: 'w', name: 'Write', input: { file_path: '/p/new.md', content: 'a\nb\nc\n' } },
        { type: 'tool_use', id: 'e', name: 'Edit', input: { file_path: '/p/app.ts' } },
        { type: 'tool_use', id: 'r', name: 'Read', input: { file_path: '/p/read.ts' } },
    ] } })
    b.add({ type: 'user', timestamp: at, toolUseResult: { type: 'create', filePath: '/p/new.md', content: 'a\nb\nc\n', structuredPatch: [] },
        message: { content: [{ type: 'tool_result', tool_use_id: 'w' }] } })
    b.add({ type: 'user', timestamp: '2026-12-03T10:05:00.000Z', toolUseResult: { filePath: '/p/app.ts', structuredPatch: [{ lines: [' x', '-old', '+new', '+more'] }] },
        message: { content: [{ type: 'tool_result', tool_use_id: 'e' }] } })
    b.add({ type: 'user', timestamp: at, toolUseResult: { type: 'text', file: { filePath: '/p/read.ts' } },
        message: { content: [{ type: 'tool_result', tool_use_id: 'r' }] } })
    const out = b.result().outputs
    assert.deepEqual(out.map(o => [o.path, o.added, o.removed, o.created]), [['/p/app.ts', 2, 1, false], ['/p/new.md', 3, 0, true]])
})

test('session colours come from the terminal scheme', () => {
    const store = { terminal: { colorScheme: { colors: ['#000', '#ff0000', '#00ff00', '#ffff00', '#0000ff', '#ff00ff', '#00ffff'] } } }
    assert.equal(sessionColorCss(store, 'red'), '#ff0000')
    assert.equal(sessionColorCss(store, 'cyan'), '#00ffff')
    assert.equal(sessionColorCss({}, 'blue'), '#61afef')
    assert.equal(sessionColorCss(store, 'url(x)'), null)
    assert.equal(sessionColorCss({ terminal: { colorScheme: { colors: ['', 'url(javascript:x)'] } } }, 'red'), '#e06c75')
    assert.ok(isSessionColor('green') && !isSessionColor('pink'))
})

test('internal Claude Desktop servers are hidden and UUID connectors get a short name', () => {
    const b = new InsightsBuilder()
    b.add({ type: 'attachment', attachment: { type: 'deferred_tools_delta', addedNames: ['mcp__ccd_session__x', 'mcp__1a59c906-04da-521d-bda7-7f71b9f9e01c__y'], removedNames: [] } })
    const r = b.result()
    assert.deepEqual(r.connectors.map(c => c.label), ['Connector 1a59c906'])
})

test('plan tasks from TaskCreate/TaskUpdate, TodoWrite and the approved plan', () => {
    const b = new InsightsBuilder()
    const call = (id, name, input) => b.add({ type: 'assistant', timestamp: at, message: { content: [{ type: 'tool_use', id, name, input }] } })
    const result = (id, toolUseResult) => b.add({ type: 'user', timestamp: at, toolUseResult, message: { content: [{ type: 'tool_result', tool_use_id: id }] } })
    call('c1', 'TaskCreate', { subject: 'Install deps', activeForm: 'Installing deps' }); result('c1', { task: { id: '1' } })
    call('c2', 'TaskCreate', { subject: 'Write code' }); result('c2', { task: { id: '2' } })
    call('c3', 'TaskCreate', { subject: 'Scrap me' }); result('c3', { task: { id: '3' } })
    call('u1', 'TaskUpdate', { taskId: '1', status: 'completed' })
    call('u2', 'TaskUpdate', { taskId: '2', status: 'in_progress' })
    call('u3', 'TaskUpdate', { taskId: '3', status: 'deleted' })
    call('p', 'ExitPlanMode', { plan: '# Ship the sidebar\n\n1. Do it' })
    let plan = b.result().plan
    assert.deepEqual(plan.tasks.map(t => [t.id, t.status]), [['1', 'completed'], ['2', 'in_progress']])
    assert.equal(plan.title, 'Ship the sidebar')

    call('t', 'TodoWrite', { todos: [{ content: 'A', status: 'completed', activeForm: 'Doing A' }, { content: 'B', status: 'in_progress' }] })
    plan = b.result().plan
    assert.deepEqual(plan.tasks.map(t => [t.subject, t.status]), [['A', 'completed'], ['B', 'in_progress']])
})

test('/context report parsed from the transcript', async () => {
    const { parseContextReport, reportParts } = await import('../dist/insights.js')
    const text = '## Context Usage\n\n**Model:** claude-opus-5-5  \n**Tokens:** 359.4k / 400k (90%)\n\n### Estimated usage by category\n\n| Category | Tokens | Percentage |\n|----------|--------|------------|\n| System prompt | 2.9k | 0.7% |\n| System tools | 12.3k | 3.1% |\n| MCP tools | 6.7k | 1.7% |\n| Messages | 326.7k | 81.7% |\n| Autocompact buffer | 33k | 8.3% |\n\n### MCP Tools\n\n| Tool | Server | Tokens |\n|---|---|---|\n| a | b | 1.3k |\n'
    const r = parseContextReport(text, 1)
    assert.equal(r.used, 359400); assert.equal(r.window, 400000); assert.equal(r.model, 'claude-opus-5-5')
    assert.equal(r.categories['System tools'], 12300); assert.equal(r.categories['Autocompact buffer'], 33000)
    assert.equal(r.categories.a, undefined, 'only the category table')
    assert.deepEqual(reportParts(r).map(p => p.key), ['mcpTools', 'systemTools', 'systemPrompt'])
    assert.equal(parseContextReport('## Context Usage\nnothing', 1), null)
})

test('estimate calibrated with a /context report', async () => {
    const { calibrationFrom, applyCalibration } = await import('../dist/insights.js')
    const fixed = [{ key: 'systemTools', label: 'System tools', tokens: 11000 }, { key: 'memory', label: 'Memory files', tokens: 300 }, { key: 'mcpTools', label: 'MCP tools', tokens: 1000 }]
    const report = { at: 5, used: 1, window: 10, categories: { 'System tools': 12100, 'Memory files': 1500, 'MCP tools': 9000 } }
    const c = calibrationFrom(fixed, report)
    assert.equal(c.factors.systemTools, 1.1)
    assert.equal(c.factors.memory, undefined, 'too small to learn from')
    assert.equal(c.factors.mcpTools, 2, 'clamped')
    assert.deepEqual(applyCalibration(fixed, c).map(p => p.tokens), [12100, 300, 2000])
    assert.equal(calibrationFrom(fixed, null), null)
})

test('incremental reader matches a full read, including a line cut mid-write', async () => {
    const { InsightsReader, readInsights } = await import('../dist/insights.js')
    const fs = await import('node:fs')
    const os = await import('node:os')
    const path = await import('node:path')
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'tcs-')), 'x.jsonl')
    const rec = (id, name, input, extra = {}) => JSON.stringify({ type: 'assistant', timestamp: '2026-01-01T00:00:00Z', message: { content: [{ type: 'tool_use', id, name, input }] }, ...extra })
    const res = (id, toolUseResult) => JSON.stringify({ type: 'user', timestamp: '2026-01-01T00:00:01Z', toolUseResult, message: { content: [{ type: 'tool_result', tool_use_id: id }] } })
    fs.writeFileSync(file, rec('c1', 'TaskCreate', { subject: 'One' }) + '\n' + res('c1', { task: { id: '1' } }) + '\n')
    const reader = new InsightsReader(file)
    assert.equal((await reader.read()).plan.tasks.length, 1)
    const second = rec('c2', 'TaskCreate', { subject: 'Two' })
    fs.appendFileSync(file, second.slice(0, 20))
    assert.equal((await reader.read()).plan.tasks.length, 1, 'a half-written line waits')
    fs.appendFileSync(file, second.slice(20) + '\n' + res('c2', { task: { id: '2' } }) + '\n' + rec('u', 'TaskUpdate', { taskId: '1', status: 'completed' }) + '\n')
    const incremental = await reader.read()
    assert.deepEqual(incremental.plan, (await readInsights(file)).plan)
    assert.deepEqual(incremental.plan.tasks.map(t => [t.subject, t.status]), [['One', 'completed'], ['Two', 'pending']])
    assert.equal(await reader.read(), incremental, 'unchanged file returns the cached result')
})
