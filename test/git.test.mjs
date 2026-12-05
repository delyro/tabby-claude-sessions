import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseStatus, applyNumstat, gitFailure, isGitMissing } from '../dist/git.js'

test('git status porcelain v2 with branch, renames, untracked and conflicts', () => {
    const text = [
        '# branch.oid 1234567890abcdef',
        '# branch.head main',
        '# branch.upstream origin/main',
        '# branch.ab +2 -1',
        '1 .M N... 100644 100644 100644 aaa bbb src/app file.ts',
        '1 A. N... 000000 100644 100644 000 ccc src/new.ts',
        '1 D. N... 100644 000000 000000 ddd 000 old.ts',
        '2 R. N... 100644 100644 100644 eee eee R100 src/renamed.ts\tsrc/before.ts',
        'u UU N... 100644 100644 100644 100644 a b c both.ts',
        '? notes.md',
        '',
    ].join('\n')
    const s = parseStatus(text)
    assert.equal(s.branch, 'main'); assert.equal(s.detached, null)
    assert.equal(s.upstream, 'origin/main'); assert.equal(s.ahead, 2); assert.equal(s.behind, 1)
    assert.deepEqual(s.files.map(f => [f.path, f.change, f.staged]), [
        ['src/app file.ts', 'modified', false], ['src/new.ts', 'added', true], ['old.ts', 'deleted', true],
        ['src/renamed.ts', 'renamed', true], ['both.ts', 'conflict', false], ['notes.md', 'untracked', false],
    ])
    applyNumstat(s.files, '3\t1\tsrc/app file.ts\n10\t0\tsrc/new.ts\n-\t-\timage.png\n0\t0\tsrc/{before.ts => renamed.ts}\n')
    assert.deepEqual(s.files.slice(0, 2).map(f => [f.added, f.removed]), [[3, 1], [10, 0]])
})

test('detached HEAD', () => {
    const s = parseStatus('# branch.oid abcdef1234567\n# branch.head (detached)\n')
    assert.equal(s.branch, null); assert.equal(s.detached, 'abcdef1')
})

test('why a session has no git details', () => {
    const notRepo = Object.assign(new Error('fatal: not a git repository'), { code: 128 })
    assert.deepEqual(gitFailure(notRepo, true), { missing: 'repo' })
    assert.deepEqual(gitFailure(notRepo, false), { missing: 'folder' }, 'the session folder was deleted')
    assert.deepEqual(gitFailure(Object.assign(new Error('spawn git ENOENT'), { code: 'ENOENT' }), true), { missing: 'git' }, 'git not installed')
    assert.deepEqual(gitFailure(Object.assign(new Error('timeout'), { killed: true, signal: 'SIGTERM' }), true), { missing: 'git' }, 'git timed out')
    assert.equal(isGitMissing({ missing: 'repo' }), true)
    assert.equal(isGitMissing(null), false)
})
