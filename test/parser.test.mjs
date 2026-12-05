import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { createRequire } from 'module'

const require = createRequire(import.meta.url)
const { readSummary, promptText, scanProjects } = require('../dist/parser.js')
const { claudeArgs, shellQuote, shellScript, splitArgs } = require('../dist/command.js')

const ID = '11111111-2222-3333-4444-555555555555'

function fixture (lines) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cs-'))
    const project = path.join(dir, '-Users-me-proj')
    fs.mkdirSync(project)
    const file = path.join(project, `${ID}.jsonl`)
    fs.writeFileSync(file, lines.map(l => JSON.stringify(l)).join('\n') + '\n')
    return { dir, file }
}

const t0 = '2026-12-01T10:00:00.000Z'
const t1 = '2026-12-01T10:05:00.000Z'
const records = [
    { type: 'user', cwd: '/Users/me/proj', gitBranch: 'main', version: '2.1.0', timestamp: t0, message: { role: 'user', content: '<command-name>/clear</command-name>' } },
    { type: 'user', cwd: '/Users/me/proj', gitBranch: 'main', timestamp: t0, message: { role: 'user', content: 'Fix the login bug' } },
    { type: 'assistant', timestamp: t1, message: { model: 'claude-opus-5-5', usage: { output_tokens: 42 }, content: [
        { type: 'text', text: 'Looking into it.' },
        { type: 'tool_use', name: 'Edit', input: { file_path: '/Users/me/proj/src/login.ts' } },
    ] } },
    { type: 'user', timestamp: t1, message: { role: 'user', content: [{ type: 'tool_result', content: 'ok' }] } },
    { type: 'ai-title', aiTitle: 'Fix login bug', sessionId: ID },
    { type: 'custom-title', customTitle: 'Login fix', sessionId: ID },
]

test('summary reads cwd, prompt, titles, model', async () => {
    const { file } = fixture(records)
    const s = await readSummary(file, '-Users-me-proj')
    assert.equal(s.id, ID)
    assert.equal(s.cwd, '/Users/me/proj')
    assert.equal(s.firstPrompt, 'Fix the login bug')
    assert.equal(s.customTitle, 'Login fix')
    assert.equal(s.aiTitle, 'Fix login bug')
    assert.equal(s.model, 'claude-opus-5-5')
    assert.equal(s.gitBranch, 'main')
})

test('summary skips sessions with neither prompt nor title', async () => {
    const { file } = fixture([{ type: 'user', timestamp: t0, message: { content: '<local-command-stdout>x</local-command-stdout>' } }])
    assert.equal(await readSummary(file, 'p'), null)
})

test('summary tolerates corrupt lines', async () => {
    const { file } = fixture(records)
    fs.appendFileSync(file, '{not json\n')
    assert.equal((await readSummary(file, 'p')).customTitle, 'Login fix')
})

test('promptText ignores tool results and meta', () => {
    assert.equal(promptText({ type: 'user', isMeta: true, message: { content: 'x' } }), null)
    assert.equal(promptText({ type: 'user', message: { content: [{ type: 'tool_result' }] } }), null)
    assert.equal(promptText({ type: 'user', message: { content: [{ type: 'text', text: ' hi ' }] } }), 'hi')
})

test('scanProjects lists only uuid transcripts', async () => {
    const { dir } = fixture(records)
    fs.writeFileSync(path.join(dir, '-Users-me-proj', 'notes.jsonl'), '')
    const groups = await scanProjects(dir)
    assert.equal(groups.length, 1)
    assert.equal(groups[0].files.length, 1)
})

test('claudeArgs builds resume, fork and new commands', () => {
    assert.deepEqual(claudeArgs({ mode: 'resume', sessionId: ID }), ['--resume', ID])
    assert.deepEqual(claudeArgs({ mode: 'fork', sessionId: ID, newSessionId: ID }), ['--resume', ID, '--fork-session', '--session-id', ID])
    assert.deepEqual(
        claudeArgs({ mode: 'new', newSessionId: ID, model: 'opus', permissionMode: 'plan', prompt: '-rf hi' }, '--verbose'),
        ['--session-id', ID, '--model', 'opus', '--permission-mode', 'plan', '--verbose', '--', '-rf hi'],
    )
    assert.throws(() => claudeArgs({ mode: 'resume', sessionId: 'x; rm -rf ~' }))
})

test('shell quoting neutralises metacharacters', () => {
    assert.equal(shellQuote("it's $(x)"), `'it'\\''s $(x)'`)
    assert.equal(shellScript('claude', ['--', 'a b'], '/bin/zsh', true), "claude -- 'a b'; exec /bin/zsh -l")
    assert.deepEqual(splitArgs('--add-dir "my dir" -v'), ['--add-dir', 'my dir', '-v'])
})

test('summary reads the effort of the latest main-thread reply, not of a sidechain', async () => {
    const { file } = fixture([
        ...records,
        { type: 'assistant', timestamp: t0, effort: 'high', message: { model: 'claude-opus-5-5', content: [] } },
        { type: 'assistant', timestamp: t0, isSidechain: true, effort: 'low', message: { model: 'claude-haiku-5-5', content: [] } },
    ])
    assert.equal((await readSummary(file, 'p')).effort, 'high')
    const { file: odd } = fixture([...records, { type: 'assistant', timestamp: t0, effort: '<script>', message: { content: [] } }])
    assert.equal((await readSummary(odd, 'p')).effort, null)
})
