import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
const require = createRequire(import.meta.url)
const { readAgentDetail, stepLabel, PEEK_TEXT, AgentRunReader, RUN_ENTRIES_MAX, agentMetaFile } = require('../dist/agentDetail.js')

const rec = (type, content) => JSON.stringify({ type, timestamp: '2026-12-05T10:00:00.000Z', isSidechain: true, message: { role: type, content } }) + '\n'
const tool = (name, input) => ({ type: 'tool_use', id: 'x', name, input })
function transcript (lines) {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'tcs-agent-')), 'agent-a1.jsonl')
    fs.writeFileSync(file, lines.join(''))
    return file
}

test('step labels are one short line per tool call', () => {
    assert.equal(stepLabel('Bash', { command: 'npm test\nnpm run lint' }), 'Bash npm test')
    assert.equal(stepLabel('Read', { file_path: path.join(os.homedir(), 'p/a.ts') }), 'Read ~/p/a.ts')
    assert.equal(stepLabel('Grep', { pattern: 'retry' }), 'Grep retry')
    assert.equal(stepLabel('Task', { description: 'Find auth' }), 'Agent Find auth')
    assert.equal(stepLabel('mcp__github__create_issue', { title: 'x' }), 'github: create_issue')
    assert.equal(stepLabel('TodoWrite', {}), 'TodoWrite')
    assert.ok(stepLabel('Bash', { command: 'x'.repeat(500) }).length <= 160)
})

test('detail reads the task, the latest output and the latest step', async () => {
    const file = transcript([
        rec('user', 'Find every place that sends webhooks'),
        rec('assistant', [{ type: 'text', text: 'Looking at the dispatcher.' }, tool('Read', { file_path: '/src/dispatcher.ts' })]),
        rec('user', [{ type: 'tool_result', tool_use_id: 'x', content: 'file body' }]),
        rec('assistant', [tool('Grep', { pattern: 'sendWebhook' })]),
        rec('assistant', [{ type: 'text', text: 'Three senders: dispatcher, retry job, admin replay.' }]),
    ])
    assert.deepEqual(await readAgentDetail(file), {
        prompt: 'Find every place that sends webhooks',
        output: 'Three senders: dispatcher, retry job, admin replay.',
        lastStep: 'Grep sendWebhook',
    })
})

test('detail clips long text and survives a partial last line', async () => {
    const file = transcript([rec('user', [{ type: 'text', text: 'p'.repeat(5000) }]), rec('assistant', [{ type: 'text', text: 'o'.repeat(5000) }]), '{"type":"assis'])
    const d = await readAgentDetail(file)
    assert.equal(d.prompt.length, PEEK_TEXT)
    assert.equal(d.output.length, PEEK_TEXT)
    assert.equal(d.lastStep, null)
})

test('run reader follows the transcript incrementally and pairs steps with their output', async () => {
    const file = transcript([rec('user', 'Run the tests')])
    const at = s => ({ timestamp: `2026-12-05T10:00:${s}.000Z` })
    const line = (type, content, extra) => JSON.stringify({ type, isSidechain: true, message: { role: type, model: 'claude-haiku-5-5', content }, effort: 'low', ...extra }) + '\n'
    const run = new AgentRunReader(file)
    assert.equal(await run.update(), true)
    assert.equal(run.task, 'Run the tests')
    assert.equal(await run.update(), false)
    fs.appendFileSync(file, line('assistant', [{ type: 'text', text: 'Running them.' }, { type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'npm test' } }], at('05')))
    // A line still being written is held back until it is whole.
    const result = line('user', [{ type: 'tool_result', tool_use_id: 't1', is_error: true, content: Array.from({ length: 30 }, (_, i) => `line ${i}`).join('\n') }], at('09'))
    fs.appendFileSync(file, result.slice(0, 40))
    await run.update()
    assert.deepEqual(run.entries.map(e => e.kind), ['text', 'step'])
    assert.equal(run.entries[1].done, false)
    fs.appendFileSync(file, result.slice(40))
    await run.update()
    const step = run.entries[1]
    assert.equal(step.label, 'Bash npm test')
    assert.equal(step.done, true)
    assert.equal(step.error, true)
    assert.match(step.result, /^line 0\n.*\nline 13\n… 16 more lines$/s)
    assert.equal(run.steps, 1)
    assert.equal(run.model, 'claude-haiku-5-5')
    assert.equal(run.effort, 'low')
    assert.equal(run.lastAt, Date.parse('2026-12-05T10:00:09.000Z'))
})

test('run reader starts over when the transcript is rewritten, and keeps only the latest entries', async () => {
    const file = transcript([rec('user', 'Old task'), rec('assistant', [{ type: 'text', text: 'old' }])])
    const run = new AgentRunReader(file)
    await run.update()
    fs.writeFileSync(file, rec('user', 'New task') + Array.from({ length: RUN_ENTRIES_MAX + 20 }, (_, i) => rec('assistant', [{ type: 'text', text: `m${i}` }])).join(''))
    await run.update()
    assert.equal(run.task, 'New task')
    assert.equal(run.entries.length, RUN_ENTRIES_MAX)
    assert.equal(run.hidden, 20)
    assert.equal(run.entries[0].text, 'm20')
})

test('meta file sits beside the transcript', () => {
    assert.equal(agentMetaFile('/x/subagents/agent-a1.jsonl'), '/x/subagents/agent-a1.meta.json')
})
