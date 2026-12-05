# Contributing

Issues and pull requests are welcome. For a larger change, open an issue first, so we can agree on the approach before you write the code.

## Setup

You need [Tabby](https://tabby.sh) installed, because the build copies the plugin typings Tabby ships with into `vendor-typings/`, so the plugin type-checks against the Tabby you run. If Tabby lives somewhere unusual, point `TABBY_TYPINGS_DIR` at its `builtin-plugins` folder. You also need Node.js 18 or newer.

```sh
npm install
npm run build      # copies Tabby's typings and compiles src/ to dist/
npm test           # builds, then runs the tests in test/
npm run link       # links this checkout into Tabby's plugin folder; restart Tabby
```

To run Tabby with the plugin without linking it:

```sh
TABBY_PLUGINS=$(pwd) /Applications/Tabby.app/Contents/MacOS/Tabby
```

`npm run watch` recompiles on every save. Restart Tabby, or reload its window, to pick up the changes.

## How the code is laid out

- `src/index.ts` is the Angular module Tabby loads.
- `src/components/` holds the sidebar, the settings page and the agent tab. Templates and styles are inline strings.
- `src/parser.ts`, `src/agents.ts`, `src/agentDetail.ts` and `src/insights.ts` read Claude Code's transcripts.
- `src/hooks.ts` and `src/status.service.ts` handle the live status that Claude Code hooks report for sessions started from the sidebar.
- `src/launcher.service.ts` and `src/command.ts` start, resume and fork sessions in Tabby tabs.

## Implementation notes

- The plugin is compiled with plain `tsc` and loaded in Angular's JIT mode, so no webpack setup is needed.
- Transcript files are read in bounded slices: the first 128 KB and last 256 KB for the list, and at most 48 MB streamed for the details view.
- Transcript text is untrusted. It is rendered only through Angular interpolation. Session ids are validated as UUIDs before they reach a shell command, and every argument is single-quoted.
- The plugin makes no network requests. Its own files live in `~/.config/tabby-claude-sessions` (or `$XDG_CONFIG_HOME`), written with mode 600.
- Every behaviour change comes with a test in `test/`. Tests use sample data only, never real transcripts.
