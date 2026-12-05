import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const { fileRows, filterWords, walkFiles, readFileList } = require('../dist/files.js')

const PATHS = ['README.md', 'src/index.ts', 'src/components/a.ts', 'src/components/b.ts', 'src/util/x/y/z.ts', 'test/a.test.mjs']
const names = rows => rows.map(r => `${'  '.repeat(r.depth)}${r.kind === 'dir' ? r.name + '/' : r.name}`)

test('files tree starts closed: folders first, then files, by name', () => {
    const { rows, matches, capped } = fileRows(PATHS, new Set())
    assert.deepEqual(names(rows), ['src/', 'test/', 'README.md'])
    assert.deepEqual(rows.map(r => r.files), [4, 1, 1])
    assert.equal(matches, 6); assert.equal(capped, false)
    assert.ok(rows[0].collapsed)
})

test('open folders show their content; a folder with one folder shares its row', () => {
    const { rows } = fileRows(PATHS, new Set(['src', 'src/util/x/y']))
    assert.deepEqual(names(rows), ['src/', '  components/', '  util/x/y/', '    z.ts', '  index.ts', 'test/', 'README.md'])
    assert.equal(rows.find(r => r.name === 'util/x/y').key, 'src/util/x/y')
})

test('a filter opens every folder with a match and needs every word', () => {
    const { rows, matches } = fileRows(PATHS, new Set(), 'COMPON a')
    assert.deepEqual(names(rows), ['src/components/', '  a.ts'])
    assert.equal(matches, 1)
    assert.deepEqual(filterWords('  Foo  bar '), ['foo', 'bar'])
    assert.equal(fileRows(PATHS, new Set(), 'nothing').matches, 0)
})

test('rows are capped and numbers sort naturally', () => {
    const many = Array.from({ length: 30 }, (_, i) => `f${30 - i}.txt`)
    const { rows, capped } = fileRows(many, new Set(), '', 10)
    assert.equal(rows.length, 10); assert.equal(capped, true)
    assert.deepEqual(rows.slice(0, 3).map(r => r.name), ['f1.txt', 'f2.txt', 'f3.txt'])
})

test('walking skips dependency and build folders and respects the limit', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'files-'))
    try {
        for (const f of ['a.txt', 'src/b.ts', 'node_modules/p/i.js', 'dist/o.js', '.git/HEAD']) {
            fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true })
            fs.writeFileSync(path.join(dir, f), '')
        }
        assert.deepEqual((await walkFiles(dir)).files.sort(), ['a.txt', 'src/b.ts'])
        const cut = await walkFiles(dir, 1)
        assert.equal(cut.files.length, 1); assert.equal(cut.truncated, true)
        // Not a Git checkout: the walk is used. A missing folder gives null.
        assert.deepEqual((await readFileList(dir)).files.sort(), ['a.txt', 'src/b.ts'])
        assert.equal(await readFileList(path.join(dir, 'gone')), null)
    } finally {
        fs.rmSync(dir, { recursive: true, force: true })
    }
})
