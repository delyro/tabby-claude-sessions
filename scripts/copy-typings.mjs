// Copies Tabby's published plugin typings so the plugin type-checks against the
// exact Tabby build the user runs. Override the source with TABBY_TYPINGS_DIR.
import fs from 'fs'
import path from 'path'
import os from 'os'

const candidates = [
    process.env.TABBY_TYPINGS_DIR,
    '/Applications/Tabby.app/Contents/Resources/builtin-plugins',
    path.join(os.homedir(), 'Applications/Tabby.app/Contents/Resources/builtin-plugins'),
    '/opt/Tabby/resources/builtin-plugins',
    path.join(process.env.LOCALAPPDATA ?? '', 'Programs/Tabby/resources/builtin-plugins'),
].filter(Boolean)

const source = candidates.find(dir => fs.existsSync(path.join(dir, 'tabby-core', 'typings')))
if (!source) {
    console.error('Tabby typings not found. Install Tabby or set TABBY_TYPINGS_DIR to its builtin-plugins directory.')
    process.exit(1)
}

const target = path.resolve('vendor-typings')
fs.rmSync(target, { recursive: true, force: true })
for (const plugin of ['tabby-core', 'tabby-settings', 'tabby-terminal', 'tabby-local']) {
    const from = path.join(source, plugin, 'typings')
    if (fs.existsSync(from)) {
        fs.cpSync(from, path.join(target, plugin), { recursive: true })
    }
}
console.log(`Typings copied from ${source}`)
