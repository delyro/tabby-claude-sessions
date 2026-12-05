import { Injectable } from '@angular/core'
import { ToolbarButton, ToolbarButtonProvider } from 'tabby-core'
import { SettingsTabProvider } from 'tabby-settings'

import { ClaudeSessionsSettingsTabComponent } from './components/settingsTab.component'
import { ClaudeSidebarService } from './sidebar.service'

@Injectable()
export class ClaudeSessionsToolbarProvider extends ToolbarButtonProvider {
    constructor (private sidebar: ClaudeSidebarService) {
        super()
    }

    provide (): ToolbarButton[] {
        return [{
            icon: '<svg viewBox="0 0 16 16" xmlns="http://www.w3.org/2000/svg"><g stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path d="M8 1.8v12.4M2.6 4.9l10.8 6.2M2.6 11.1l10.8-6.2"/></g></svg>',
            title: 'Claude sessions',
            weight: 5,
            click: () => this.sidebar.toggle(),
        }]
    }
}

@Injectable()
export class ClaudeSessionsSettingsProvider extends SettingsTabProvider {
    id = 'claude-sessions'
    icon = 'asterisk'
    title = 'Claude sessions'
    weight = 20

    getComponentType (): any {
        return ClaudeSessionsSettingsTabComponent
    }
}
