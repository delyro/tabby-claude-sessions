import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const { worktreeOf, projectKeyOf, validWorktreeName } = require('../dist/worktree.js')
const { claudeArgs } = require('../dist/command.js')

test('a folder inside a Claude worktree maps to its repository', () => {
    assert.deepEqual(worktreeOf('/Users/me/proj/.claude/worktrees/bright-running-fox'), {
        name: 'bright-running-fox', path: '/Users/me/proj/.claude/worktrees/bright-running-fox', root: '/Users/me/proj', branch: 'worktree-bright-running-fox',
    })
    assert.equal(worktreeOf('/Users/me/proj/.claude/worktrees/pr-12/src/api').name, 'pr-12', 'a subfolder of the worktree')
    assert.equal(worktreeOf('/Users/me/proj'), null)
    assert.equal(worktreeOf('/Users/me/proj/.claude/worktrees/'), null)
    assert.equal(worktreeOf(null), null)
    assert.equal(projectKeyOf('/Users/me/my.proj'), '-Users-me-my-proj')
})

test('new sessions ask Claude for a worktree, named only when the name is safe', () => {
    assert.deepEqual(claudeArgs({ mode: 'new', newSessionId: '11111111-1111-4111-8111-111111111111', worktree: '' }), ['--session-id', '11111111-1111-4111-8111-111111111111', '--worktree'])
    assert.deepEqual(claudeArgs({ mode: 'resume', sessionId: '11111111-1111-4111-8111-111111111111', worktree: 'retry-cap' }), ['--resume', '11111111-1111-4111-8111-111111111111', '--worktree', 'retry-cap'])
    assert.deepEqual(claudeArgs({ mode: 'new', worktree: '--evil' }), ['--worktree'])
    assert.equal(validWorktreeName('a b'), false)
})
