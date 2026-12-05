import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const { shortModel, modelLabel, modelTag } = require('../dist/format.js')

test('model names shorten for labels and row tags', () => {
    assert.equal(shortModel('claude-opus-5-5'), 'Opus 5.5')
    assert.equal(shortModel('claude-haiku-5-5-20261001'), 'Haiku 5.5')
    assert.equal(modelLabel('claude-opus-5-5', 'high'), 'Opus 5.5 · high effort')
    assert.equal(modelLabel(null, 'low'), 'low effort')
    assert.equal(modelTag('claude-sonnet-5-5', 'medium'), 'Sonnet 5.5 · medium')
    assert.equal(modelTag('Claude Opus 5.5', null), 'Opus 5.5', "the status line's display name")
    assert.equal(modelTag(null, null), '')
})
