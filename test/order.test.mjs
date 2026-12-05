import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const { applyOrder, moveKey } = require('../dist/order.js')

test('manual order with new items first', () => {
    const id = x => x
    assert.deepEqual(applyOrder(['a', 'b', 'c'], id, undefined), ['a', 'b', 'c'])
    assert.deepEqual(applyOrder(['new', 'a', 'b', 'c'], id, ['c', 'a', 'b', 'gone']), ['new', 'c', 'a', 'b'])
})

test('moving a key before or after another', () => {
    assert.deepEqual(moveKey(['a', 'b', 'c', 'd'], 'a', 'c', true), ['b', 'c', 'a', 'd'])
    assert.deepEqual(moveKey(['a', 'b', 'c', 'd'], 'd', 'b', false), ['a', 'd', 'b', 'c'])
    assert.deepEqual(moveKey(['a', 'b'], 'a', 'a', true), ['a', 'b'])
    assert.deepEqual(moveKey(['a', 'b'], 'a', 'x', true), ['a', 'b'])
})
