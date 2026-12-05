import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { parseTemplate } = await import('@angular/compiler')

// Tabby compiles templates at runtime (JIT); a parse error disables every third-party plugin.
const templates = {
    sidebar: require('../dist/components/sidebar.template.js').SIDEBAR_TEMPLATE,
}

for (const [name, template] of Object.entries(templates)) {
    test(`${name} template parses`, () => {
        const { errors } = parseTemplate(template, `${name}.html`, { preserveWhitespaces: false })
        assert.deepEqual((errors ?? []).map(e => e.toString()), [])
    })
}
