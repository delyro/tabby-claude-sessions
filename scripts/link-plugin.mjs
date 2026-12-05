// Symlinks this checkout into Tabby's user plugin directory so Tabby loads it on next start.
import fs from 'fs'
import path from 'path'
import os from 'os'

const base = process.platform === 'darwin'
    ? path.join(os.homedir(), 'Library/Application Support/tabby')
    : process.platform === 'win32'
        ? path.join(process.env.APPDATA ?? '', 'tabby')
        : path.join(os.homedir(), '.config/tabby')
const modules = path.join(base, 'plugins', 'node_modules')
const link = path.join(modules, 'tabby-claude-sessions')

fs.mkdirSync(modules, { recursive: true })
if (fs.existsSync(link) || fs.lstatSync(link, { throwIfNoEntry: false })) {
    const stat = fs.lstatSync(link)
    if (!stat.isSymbolicLink()) {
        console.error(`${link} exists and is not a symlink; remove it manually first.`)
        process.exit(1)
    }
    fs.unlinkSync(link)
}
fs.symlinkSync(path.resolve('.'), link, 'junction')
console.log(`Linked ${path.resolve('.')} -> ${link}. Restart Tabby to load the plugin.`)
