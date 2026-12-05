# Claude sessions for Tabby

A sidebar for [Tabby](https://tabby.sh) that lists your [Claude Code](https://claude.com/claude-code) sessions, shows which ones are working or waiting for you, and lets you resume any of them in a tab with one click.

![Tabby with the Claude sessions sidebar: one session waits for permission to run a Bash command, others are working, and the details panel shows the plan and the context window](docs/images/overview.png)

> [!NOTE]
> This is a community plugin. It is not made, endorsed or supported by Anthropic or by the Tabby project.

## What it does

- **Every session in one list.** The sidebar reads the transcripts Claude Code keeps in `~/.claude/projects`, so it lists every session, wherever you started it. Group them by date, by project or by colour, or keep your own order and groups.
- **See what needs you.** Sessions you start from the sidebar report their state live: working, waiting for a permission or an answer (with the command it wants to run), or finished. Waiting sessions rise to the top, mark their Tabby tab, and can raise a notification.
- **Resume in one click.** Click a session to resume it in a new tab, or to switch to its tab if it is already open. Fork it, continue the latest session in a project, or start a new one in a git worktree of its own.
- **Know what a session is doing.** The details panel shows its plan, its subagents, how full its context window is, the MCP servers it loaded, a filterable tree of the project's files, the files it changed and the state of its git branch.
- **Follow subagents.** See what each agent was asked to do and what it answered. Open an agent's run in its own tab, which follows it live step by step.
- **Model and limits at a glance.** Each row shows the model and effort, e.g. `Opus 5.5 · high`. Turn on usage in Settings to see how much of your 5-hour and weekly limits is left, with an estimate of what the tokens would cost at API prices.

## Screenshots

| Subagents | Project files |
| --- | --- |
| <img src="docs/images/agents.png" width="420" alt="Agents section with a running agent unfolded: its task, latest message and current step"> | <img src="docs/images/files.png" width="420" alt="Files section filtered by &quot;webhooks&quot;: the matching files in src/webhooks and test/webhooks, with their folders opened"> |
| **Plan and MCP servers** | **Outputs and git** |
| <img src="docs/images/plan-and-mcp.png" width="420" alt="Plan section with two of four tasks done and one in progress, and the MCP servers the session loaded with their call and tool counts"> | <img src="docs/images/outputs-and-git.png" width="420" alt="Outputs as a folder tree with lines added and removed, and the git branch, sync state and last commit"> |

**Starting a session**

<img src="docs/images/new-session.png" width="690" alt="The + menu: New session with a list of recent projects, New session in worktree, Continue latest, and the grouping options">

**An agent's run in its own tab**

![An agent tab showing the task, each tool call with its timing, and the final result](docs/images/agent-tab.png)

**Settings**

![Settings, Claude sessions page: sidebar position, status tracking, usage, estimated cost, and which details sections to show](docs/images/settings.png)

## Requirements

- **Tabby** 1.0 or newer. Developed and tested on Tabby 1.0.238 for macOS. Linux and Windows have not been tested yet.
- **Claude Code** installed and signed in, so the `claude` command works in your shell.
- **Node.js** 18 or newer and npm, to build the plugin.

## Installation

The plugin is not in Tabby's plugin gallery yet, so you build it from source. It takes a minute.

1. Clone the repository and build it:

   ```sh
   git clone https://github.com/delyro/tabby-claude-sessions.git
   cd tabby-claude-sessions
   npm install
   npm run build
   ```

   The build copies Tabby's plugin typings from the installed app. If Tabby is not in the usual place, set `TABBY_TYPINGS_DIR` to its `builtin-plugins` folder first.

2. Link it into Tabby's plugin folder:

   ```sh
   npm run link
   ```

   This puts a link to your checkout in Tabby's plugin folder: `~/Library/Application Support/tabby/plugins/node_modules` on macOS, `~/.config/tabby/plugins/node_modules` on Linux and `%APPDATA%\tabby\plugins\node_modules` on Windows.

3. Restart Tabby. The ✳ button in the tab bar shows and hides the sidebar.

To try the plugin without installing it, start Tabby with it for one run:

```sh
TABBY_PLUGINS=$(pwd) /Applications/Tabby.app/Contents/MacOS/Tabby
```

**Updating:** `git pull`, then `npm install` and `npm run build`, then restart Tabby.

**Uninstalling:** delete the `tabby-claude-sessions` link from the plugin folder above and restart Tabby. To also remove what the plugin remembers (pins, names, groups and colours), delete `~/.config/tabby-claude-sessions`.

## Getting started

- Click a session to resume it. Right-click it to pin, rename, colour, archive or fork it.
- Use **+** to start a new session in a recent project or a folder you choose, and to switch how the list is grouped.
- Live states (working, waiting for you, finished) come from sessions started from the sidebar. Sessions started in another terminal still appear, with their state worked out from the transcript.
- The gear button opens **Settings → Claude sessions**. There you choose the `claude` executable and its arguments, the default model and permission mode, the sidebar's side, and which details sections to show.

Every feature is described in the **[feature reference](docs/features.md)**.

## Privacy

- **Your transcripts are only read.** The plugin never changes them, and it reads only bounded parts of each file.
- **Your Claude settings stay as they are.** Live status comes from hooks and a status line that are passed with `--settings` to the sessions the sidebar starts. Your own status line keeps working.
- **No network requests and no telemetry.** Cost estimates are worked out locally from a built-in price table.
- **Its own data stays on your machine,** in `~/.config/tabby-claude-sessions`, readable only by you.

## Contributing

Bug reports and pull requests are welcome. [CONTRIBUTING.md](CONTRIBUTING.md) explains how to build, test and work on the plugin.

## License

[MIT](LICENSE). Claude is a trademark of Anthropic, PBC.
