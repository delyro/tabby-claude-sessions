import { NgModule } from '@angular/core'
import { CommonModule } from '@angular/common'
import { FormsModule } from '@angular/forms'
import { NgbModule } from '@ng-bootstrap/ng-bootstrap'
import TabbyCoreModule, { ConfigProvider, ToolbarButtonProvider } from 'tabby-core'
import { SettingsTabProvider } from 'tabby-settings'

import { ClaudeSessionsConfigProvider } from './config'
import { ClaudeSidebarComponent } from './components/sidebar.component'
import { ClaudeSessionsSettingsTabComponent } from './components/settingsTab.component'
import { ClaudeAgentTabComponent } from './components/agentTab.component'
import { ClaudeSessionsSettingsProvider, ClaudeSessionsToolbarProvider } from './providers'
import { ClaudeSidebarService } from './sidebar.service'

@NgModule({
    imports: [CommonModule, FormsModule, NgbModule, TabbyCoreModule],
    providers: [
        { provide: ConfigProvider, useClass: ClaudeSessionsConfigProvider, multi: true },
        { provide: ToolbarButtonProvider, useClass: ClaudeSessionsToolbarProvider, multi: true },
        { provide: SettingsTabProvider, useClass: ClaudeSessionsSettingsProvider, multi: true },
    ],
    declarations: [ClaudeSidebarComponent, ClaudeSessionsSettingsTabComponent, ClaudeAgentTabComponent],
})
export default class ClaudeSessionsModule {
    // Instantiating the service mounts the sidebar once the app window is ready.
    constructor (_sidebar: ClaudeSidebarService) { }
}

export * from './parser'
