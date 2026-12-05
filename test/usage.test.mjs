import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { createRequire } from 'module'

const require = createRequire(import.meta.url)
const { costOf, priceFor, totalOf } = require('../dist/pricing.js')
const { UsageTracker, IDLE_GAP } = require('../dist/usage.js')
const { buildClaudeSettings, parseHookEvent, parseStatus, reduce, spoolPaths } = require('../dist/hooks.js')

const ID = '11111111-2222-3333-4444-555555555555'
const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} != ${b}`)

test('prices Opus 5.5 usage with 5m and 1h cache writes', () => {
    const c = costOf('claude-opus-5-5', {
        input_tokens: 1_000_000, output_tokens: 1_000_000, cache_read_input_tokens: 1_000_000,
        cache_creation_input_tokens: 2_000_000,
        cache_creation: { ephemeral_5m_input_tokens: 1_000_000, ephemeral_1h_input_tokens: 1_000_000 },
    })
    close(c.input, 4); close(c.output, 20); close(c.cacheRead, 0.2); close(c.cacheWrite, 4 * 1.25 + 4 * 2)
})

test('fast mode doubles, unknown models fall back, Haiku 5.5 long prompts switch tier', () => {
    close(totalOf(costOf('claude-opus-5-5', { output_tokens: 1_000_000, speed: 'fast' })), 40)
    assert.equal(priceFor('claude-future-9').known, false)
    assert.equal(priceFor('us.anthropic.claude-sonnet-4-6').known, true)
    close(costOf('claude-haiku-5-5', { input_tokens: 200_000 }).input, 0.1)
})

test('tracker dedupes repeated usage, follows appends, measures context and active time', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cs-u-'))
    const file = path.join(dir, `${ID}.jsonl`)
    const t = (m) => new Date(Date.UTC(2026, 11, 1, 10, m)).toISOString()
    const usage = { input_tokens: 100, output_tokens: 1000, cache_read_input_tokens: 9000, cache_creation_input_tokens: 0 }
    const asst = (m, id) => ({ type: 'assistant', timestamp: t(m), requestId: 'r' + id, message: { id: 'm' + id, model: 'claude-opus-5-5', usage } })
    const lines = [
        { type: 'user', timestamp: t(0), message: { content: 'hi' } },
        asst(1, 1), asst(1, 1), // same response written twice (two content blocks)
    ]
    fs.writeFileSync(file, lines.map(l => JSON.stringify(l)).join('\n') + '\n')
    const tracker = new UsageTracker(file)
    await tracker.update()
    assert.equal(tracker.usage.requests, 1)
    assert.equal(tracker.usage.contextTokens, 10100)
    assert.equal(tracker.usage.contextWindow, 1_000_000)

    // Append a later turn after a long idle gap, plus a partial trailing line.
    fs.appendFileSync(file, JSON.stringify({ type: 'user', timestamp: t(120), message: { content: 'back' } }) + '\n' + JSON.stringify(asst(121, 2)).slice(0, 20))
    assert.equal(await tracker.update(), true)
    assert.equal(tracker.usage.requests, 1)
    fs.appendFileSync(file, JSON.stringify(asst(121, 2)).slice(20) + '\n')
    await tracker.update()
    assert.equal(tracker.usage.requests, 2)
    assert.equal(tracker.usage.activeMs, 60_000 + IDLE_GAP + 60_000)
    assert.equal(tracker.usage.runStartedAt, Date.parse(t(120)))
    assert.equal(await tracker.update(), false)
})

test('hook events drive needs-input, working and done', () => {
    const ev = (event, extra = '') => parseHookEvent(`{"session_id":"${ID}","hook_event_name":"${event}"${extra}`, `1700000000-123-abc123.json`, Date.now())
    let s = reduce(undefined, ev('SessionStart'))
    assert.equal(s.launchId, 'abc123')
    s = reduce(s, ev('UserPromptSubmit'))
    assert.equal(s.state, 'working')
    s = reduce(s, ev('PermissionRequest', ',"tool_name":"Bash","tool_input":{"command":"rm'))
    assert.equal(s.state, 'needs-input')
    assert.equal(s.reason, 'Wants to use Bash')
    s = reduce(s, ev('PostToolUse'))
    assert.equal(s.state, 'working')
    s = reduce(s, ev('Stop'))
    assert.equal(s.state, 'done')
    assert.equal(s.unseen, true)
    s = reduce(s, ev('Notification', ',"notification_type":"idle_prompt"'))
    assert.equal(s.state, 'done')
    assert.equal(parseHookEvent('{"session_id":"nope","hook_event_name":"Stop"}', 'x.json', 0), null)
})

test('status snapshot reads context and plan limits', () => {
    const raw = JSON.stringify({ session_id: ID, model: { display_name: 'Opus 5.5' }, context_window: { used_percentage: 42, total_input_tokens: 420000, context_window_size: 1000000 }, rate_limits: { five_hour: { used_percentage: 38, resets_at: 1800000000 }, seven_day: { used_percentage: 61, resets_at: 1800300000 } } })
    const s = parseStatus(raw, 'abc', 1)
    assert.equal(s.contextUsedPercentage, 42)
    assert.deepEqual(s.fiveHour, { usedPercentage: 38, resetsAt: 1800000000000 })
    assert.equal(s.sevenDay.usedPercentage, 61)
})

test('injected settings write into the spool and chain the user status line', () => {
    const paths = spoolPaths('/tmp/cs spool')
    const settings = buildClaudeSettings(paths, 'my-statusline --fancy')
    assert.ok(settings.hooks.PermissionRequest[0].hooks[0].command.includes("'/tmp/cs spool/events'"))
    assert.ok(settings.statusLine.command.includes('| (my-statusline --fancy\n)'))
    assert.equal(Object.keys(settings.hooks).length, 13)
})

test('editor command for output files', async () => {
    const { editorScript } = await import('../dist/command.js')
    const { strict: assert } = await import('node:assert')
    assert.equal(editorScript('vim -R', '/p/a b.ts'), "vim -R '/p/a b.ts'")
    assert.equal(editorScript('nvim {file} +10', "/p/it's.md"), "nvim '/p/it'\\''s.md' +10")
    assert.equal(editorScript('', '/p/x.ts'), "vim -R -c 'syntax on' /p/x.ts")
})

test('what a waiting session asks for', () => {
    const ID = '11111111-2222-3333-4444-555555555555'
    const ev = (event, extra = '') => parseHookEvent(`{"session_id":"${ID}","hook_event_name":"${event}"${extra}}`, '1700000000-123-abc123.json', Date.now())
    let s = reduce(undefined, ev('PermissionRequest', ',"tool_name":"Bash","tool_input":{"command":"npm run build\\nnpm test","description":"Build"}'))
    assert.equal(s.state, 'needs-input')
    assert.equal(s.reason, 'Wants to use Bash')
    assert.equal(s.detail, 'npm run build', 'first line of the command')
    s = reduce(s, ev('Notification', ',"notification_type":"permission_prompt","message":"Claude needs your permission to use Bash"'))
    assert.equal(s.detail, 'npm run build', 'the notification keeps the known command')
    s = reduce(s, ev('PostToolUse'))
    assert.equal(s.detail, null)
    s = reduce(s, ev('PreToolUse', ',"tool_name":"AskUserQuestion","tool_input":{"questions":[{"question":"Which database?"}]}'))
    assert.deepEqual([s.state, s.reason, s.detail], ['needs-input', 'Has a question for you', 'Which database?'])
})
