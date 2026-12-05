import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
const require = createRequire(import.meta.url)
const { AgentsReader, agentActivity, mergeAgents, parseAgentMeta, subagentsDir } = require('../dist/agents.js')
const { InsightsBuilder } = require('../dist/insights.js')
const { reduce } = require('../dist/hooks.js')

const SESSION = '30ad8dae-bddf-4fdb-9d9d-05503f2a3163'
function session () {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tcs-agents-'))
    const file = path.join(dir, `${SESSION}.jsonl`)
    fs.writeFileSync(file, '')
    fs.mkdirSync(subagentsDir(file), { recursive: true })
    return file
}
const line = (type, ts, extra = {}) => JSON.stringify({ type, timestamp: ts, isSidechain: true, agentId: 'a1', ...extra }) + '\n'
const toolUse = { message: { content: [{ type: 'tool_use', id: 't', name: 'Grep', input: {} }, { type: 'tool_use', id: 'u', name: 'Read', input: {} }] } }

test('meta parsing keeps plain bounded fields only', () => {
    assert.deepEqual(parseAgentMeta('{"agentType":"Explore","description":"  Find   auth ","toolUseId":"toolu_1","model":"haiku","finished":true,"prompt":"secret"}'),
        { type: 'Explore', description: 'Find auth', toolUseId: 'toolu_1', model: 'haiku', finished: true })
    assert.equal(parseAgentMeta('{"finished":"yes"}').finished, false)
    assert.equal(parseAgentMeta('{broken').type, null)
})

test('reader follows an agent transcript incrementally and reads its meta', async () => {
    const file = session()
    const dir = subagentsDir(file)
    const agent = path.join(dir, 'agent-a1.jsonl')
    fs.writeFileSync(path.join(dir, 'agent-a1.meta.json'), JSON.stringify({ agentType: 'Explore', description: 'Find auth', toolUseId: 'toolu_1', finished: false }))
    fs.writeFileSync(agent, line('user', '2026-12-04T10:00:00.000Z') + line('assistant', '2026-12-04T10:00:05.000Z', toolUse))
    fs.writeFileSync(path.join(dir, 'notes.txt'), 'ignored')
    const reader = new AgentsReader()
    let [run] = await reader.read(file)
    assert.equal(run.type, 'Explore')
    assert.equal(run.finished, false)
    assert.equal(run.toolUses, 2)
    assert.equal(run.lastAt - run.startedAt, 5000)
    const tail = line('assistant', '2026-12-04T10:01:00.000Z', { message: { content: [{ type: 'tool_use', id: 'v', name: 'Glob', input: {} }] } })
    fs.appendFileSync(agent, tail.slice(0, 30))
    fs.writeFileSync(path.join(dir, 'agent-a1.meta.json'), JSON.stringify({ agentType: 'Explore', description: 'Find auth', finished: true }))
    ;[run] = await reader.read(file)
    assert.equal(run.toolUses, 2, 'a half-written line waits')
    assert.equal(run.finished, true)
    fs.appendFileSync(agent, tail.slice(30))
    ;[run] = await reader.read(file)
    assert.equal(run.toolUses, 3)
    assert.equal(run.lastAt - run.startedAt, 60000)
    assert.equal(run.transcript, agent)
    assert.equal(run.model, null, 'no reply named a model yet')
    fs.appendFileSync(agent, line('assistant', '2026-12-04T10:02:00.000Z', { effort: 'medium', message: { model: 'claude-haiku-5-5', content: [] } }))
    ;[run] = await reader.read(file)
    assert.equal(run.model, 'claude-haiku-5-5', 'the model that replied replaces the alias from meta')
    assert.equal(run.effort, 'medium')
})

test('activity reports only unfinished agents', async () => {
    const file = session()
    const dir = subagentsDir(file)
    assert.equal(await agentActivity(file), null)
    fs.writeFileSync(path.join(dir, 'agent-a1.jsonl'), line('user', '2026-12-04T10:00:00.000Z'))
    fs.writeFileSync(path.join(dir, 'agent-a1.meta.json'), '{"finished":true}')
    assert.equal(await agentActivity(file), null)
    fs.writeFileSync(path.join(dir, 'agent-a2.jsonl'), line('user', '2026-12-04T10:00:00.000Z'))
    fs.writeFileSync(path.join(dir, 'agent-a2.meta.json'), '{"finished":false}')
    assert.ok(await agentActivity(file) > 0)
    assert.equal(await agentActivity(path.join(os.tmpdir(), 'missing', `${SESSION}.jsonl`)), null)
})

test('session transcript records agent calls: background launch and returned result', () => {
    const b = new InsightsBuilder()
    const call = (id, input, sidechain = false) => b.add({ type: 'assistant', timestamp: '2026-12-04T10:00:00Z', isSidechain: sidechain, message: { content: [{ type: 'tool_use', id, name: id === 'old' ? 'Task' : 'Agent', input }] } })
    const result = (id, toolUseResult, isError = false) => b.add({ type: 'user', timestamp: '2026-12-04T10:00:09Z', toolUseResult, message: { content: [{ type: 'tool_result', tool_use_id: id, is_error: isError }] } })
    call('bg', { description: 'Sample run', subagent_type: 'Explore', prompt: 'do not keep me' })
    call('old', { description: 'Legacy', subagent_type: 'general-purpose' })
    call('bad', { description: 'Breaks' })
    call('nested', { description: 'Inside an agent' }, true)
    result('bg', { isAsync: true, status: 'async_launched', agentId: 'a1' })
    result('old', { status: 'completed', totalDurationMs: 4200, totalToolUseCount: 3 })
    result('bad', 'Error', true)
    const agents = b.result().agents
    assert.deepEqual(agents.map(a => [a.toolUseId, a.type, a.finished, a.failed, a.agentId, a.durationMs, a.toolUses]), [
        ['bg', 'Explore', false, false, 'a1', null, null],
        ['old', 'general-purpose', true, false, null, 4200, 3],
        ['bad', 'general-purpose', true, true, null, null, null],
    ])
    assert.ok(!JSON.stringify(agents).includes('do not keep me'), 'prompts are not kept')
})

test('merge joins disk agents with transcript calls and keeps call-only ones', () => {
    const runs = [{ id: 'a1', type: 'Explore', description: '', toolUseId: 'bg', model: 'haiku', finished: true, startedAt: 2000, lastAt: 7000, toolUses: 4, transcript: '/x/agent-a1.jsonl' }]
    const calls = [
        { toolUseId: 'bg', type: 'Explore', description: 'Sample run', at: 1990, agentId: 'a1', finished: false, failed: false, durationMs: null, toolUses: null },
        { toolUseId: 'old', type: 'general-purpose', description: 'Legacy', at: 1000, agentId: null, finished: true, failed: false, durationMs: 4200, toolUses: 3 },
    ]
    const rows = mergeAgents(runs, calls)
    assert.deepEqual(rows.map(r => [r.key, r.description, r.finished, r.durationMs, r.toolUses, !!r.transcript]), [
        ['old', 'Legacy', true, 4200, 3, false],
        ['a1', 'Sample run', true, 5000, 4, true],
    ])
})

test('hooks: agents keep a finished session busy, and their tool events do not override it', () => {
    const ev = (event, extra = {}) => ({ sessionId: SESSION, event, launchId: 'l', at: Date.now(), notificationType: null, toolName: null, message: null, detail: null, agentId: null, ...extra })
    let s = reduce(undefined, ev('UserPromptSubmit'))
    s = reduce(s, ev('SubagentStart', { agentId: 'a1' }))
    s = reduce(s, ev('Stop'))
    assert.equal(s.state, 'done')
    assert.deepEqual(s.agents, ['a1'])
    s = reduce(s, ev('PostToolUse', { agentId: 'a1', toolName: 'Grep' }))
    assert.equal(s.state, 'done', 'an agent tool call does not reopen the main turn')
    s = reduce(s, ev('PermissionRequest', { agentId: 'a1', toolName: 'Bash' }))
    assert.equal(s.state, 'needs-input')
    s = reduce(s, ev('PostToolUse', { agentId: 'a1', toolName: 'Bash' }))
    assert.equal(s.state, 'done', 'after the agent was allowed, back to what the main thread was doing')
    s = reduce(s, ev('SubagentStop', { agentId: 'a1' }))
    assert.deepEqual(s.agents, [])
    s = reduce(s, ev('SessionEnd'))
    assert.equal(s.state, 'ended')
})
