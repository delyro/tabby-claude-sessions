import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
const require = createRequire(import.meta.url)
const { loadState, saveState, isGroupCollapsed, setGroupCollapsed } = require('../dist/state.js')

test('an idle project starts folded until you open it, then stays open', () => {
    const state = { version: 1, sessions: {}, collapsedProjects: [] }
    assert.equal(isGroupCollapsed(state, 'project:old', true), true)
    assert.equal(isGroupCollapsed(state, 'project:new', false), false)
    setGroupCollapsed(state, 'project:old', false)
    assert.equal(isGroupCollapsed(state, 'project:old', true), false)
    setGroupCollapsed(state, 'project:old', true)
    assert.equal(isGroupCollapsed(state, 'project:old', false), true, 'folding it again wins')
    assert.deepEqual(state.expandedGroups, [])
})

test('opened groups survive a save and load, and stay bounded', () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'tcs-state-')), 'state.json')
    const state = { version: 1, sessions: {}, collapsedProjects: [] }
    for (let i = 0; i < 250; i++) {
        setGroupCollapsed(state, `project:p${i}`, false)
    }
    assert.equal(state.expandedGroups.length, 200)
    saveState(state, file)
    const loaded = loadState(file)
    assert.equal(isGroupCollapsed(loaded, 'project:p249', true), false)
    assert.equal(isGroupCollapsed(loaded, 'project:p0', true), true)
})
