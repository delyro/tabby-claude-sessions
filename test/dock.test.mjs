import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const { dockOrder, visibleDock, moveDock } = require('../dist/dock.js')

test('dock order cleans up saved values and appends new sections', () => {
    assert.deepEqual(dockOrder(undefined), ['plan', 'agents', 'context', 'mcp', 'files', 'outputs', 'git'])
    assert.deepEqual(dockOrder(['git', 'bogus', 'git', 'mcp']), ['plan', 'agents', 'context', 'git', 'mcp', 'files', 'outputs'])
    // A saved order from before Agents existed gets it right after Plan.
    assert.deepEqual(dockOrder(['git', 'plan', 'context', 'mcp', 'outputs']), ['git', 'plan', 'agents', 'context', 'mcp', 'files', 'outputs'])
    // Files lands right after MCP in an order saved before it existed.
    const saved = dockOrder(['plan', 'mcp', 'git', 'outputs'])
    assert.equal(saved[saved.indexOf('mcp') + 1], 'files')
})

test('hidden sections are left out, order kept', () => {
    assert.deepEqual(visibleDock(['git', 'outputs', 'plan', 'agents', 'context', 'mcp'], ['plan', 'mcp']), ['git', 'outputs', 'agents', 'context', 'files'])
    assert.deepEqual(visibleDock(null, 'nonsense'), ['plan', 'agents', 'context', 'mcp', 'files', 'outputs', 'git'])
})

test('moving stops at the ends', () => {
    assert.deepEqual(moveDock(undefined, 'git', -1), ['plan', 'agents', 'context', 'mcp', 'files', 'git', 'outputs'])
    assert.deepEqual(moveDock(undefined, 'plan', -1), ['plan', 'agents', 'context', 'mcp', 'files', 'outputs', 'git'])
    assert.deepEqual(moveDock(undefined, 'git', 1), ['plan', 'agents', 'context', 'mcp', 'files', 'outputs', 'git'])
})
