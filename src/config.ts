import { ConfigProvider } from 'tabby-core'

/** @hidden */
export class ClaudeSessionsConfigProvider extends ConfigProvider {
    defaults = {
        claudeSessions: {
            claudePath: 'claude',
            shell: '',
            extraArgs: '',
            projectsDir: '',
            permissionMode: 'default',
            model: '',
            keepShellAfterExit: true,
            focusOpenTab: true,
            sidebarVisible: true,
            sidebarSide: 'right',
            sidebarWidth: 240,
            notifications: true,
            trackStatus: true,
            showUsage: false,
            /** Estimated spend at API list prices: the sidebar footer and the session tooltip. */
            showCost: true,
            /** How idle sessions are grouped: 'date' (the default), 'project' or 'none' (both with your own groups), or 'color'. */
            groupBy: 'date',
            /** How a click on an output file opens it: 'terminal' (vim by default) or 'default' (the default app). */
            outputOpener: 'terminal',
            /** Own editor command for outputs, run in your shell; empty runs macOS's /usr/bin/vim directly. */
            outputCommand: '',
            /** Order of the detail dock's sections; see dock.ts. */
            dockOrder: ['plan', 'agents', 'context', 'mcp', 'files', 'outputs', 'git'],
            /** Dock sections turned off in settings. */
            dockHidden: [],
        },
    }

    platformDefaults = { }
}
