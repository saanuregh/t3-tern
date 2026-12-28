# t3-tern

Native [Tern](https://github.com/stencil-hq/tern) UI, ACP v1 adapter, and companion Luau plugin for [T3 Code](https://github.com/pingdotgg/t3code), shipped as a standalone native binary with no runtime dependencies.

> Targets **T3 Code `0.1.18`** (Orchestration v2) and **Tern `1.0.3+`** ([Tern docs](https://docs.stencil.so/tern/)).

<picture>
  <source media="(prefers-color-scheme: light)" srcset="docs/screenshot-light.png">
  <img alt="T3 Code inbox sidebar beside a chat thread in Tern, with provider profile badges, tool calls, and a checkpoint" src="docs/screenshot.png">
</picture>

## Highlights

- **Persistent Inbox sidebar & Thread-as-Tabs**: Native Tern left sidebar (group by project, swipe to settle/pin, multi-host filter, provider icons with profile badges) with instant in-place tab switching, middle-click/Ctrl-click new tab, double-click split, and Draft Threads (`t3-tern new`, created on first message).
- **Rich native chat UI**: Composer-anchored Model & Effort picker (`Ctrl+M`), unified permissions & thread options menu, `<doc>` plans with margin comments, live `<web>` HTML visuals & MCP Apps, inline image zoom/annotation, interactive checkpoints & diffs (`Ctrl+D`), and subagent drawer (`Alt+G`).
- **Thread tools**: Full-history find (`/find`), context window breakdown (`/usage`), prompt stash (`/stash`, `/stashes`), archived threads (`/archived`), and composer mentions for files (`@`) and pull requests (`#`).
- **Multi-host tabs**: Dedicated `workflows`, `limits`, and `schedules` tabs across local and paired remote T3 Code hosts, plus Tern GitHub block integration and `t3-thread://` / `t3code://` link routing.
- **Shared mux daemon & ACP mode**: Auto-started Unix-socket mux shares one WebSocket per host across tabs, sidebar, and widgets; optional `t3-tern acp install` registers T3 Code inside Tern's built-in Agent pane (`tern acp t3`).

## Install

Requires **Tern `1.0.3+`** and a running **T3 Code** server/app. Linux (`x64`/`arm64`) and macOS (`arm64`/`x64`) — no Bun or Node.js required:

```sh
curl -fsSL https://raw.githubusercontent.com/saanuregh/t3-tern/main/scripts/install.sh | sh
tern plugin reload t3code   # or restart Tern to load the Inbox sidebar
t3-tern check               # verify local T3 Code discovery & connection
```

Or download a tarball from [GitHub Releases](https://github.com/saanuregh/t3-tern/releases):

```sh
tar -xzf t3-tern-<os>-<arch>.tar.gz
install -m 755 t3-tern-<os>-<arch>/t3-tern ~/.local/bin/t3-tern
tern plugin link ./t3-tern-<os>-<arch>/plugin
```

Once installed, the **T3 Code Inbox** appears in Tern's left sidebar (`Alt+Space B` to toggle, `Alt Alt` to open the T3 Hub from anywhere), or run `t3-tern` in any Tern pane.

## Usage

```sh
t3-tern                                     # open T3 Code thread tab
t3-tern thread <id|latest> [--pinned]       # jump to a thread
t3-tern new [--project <id>] [--worktree|--local] [--branch <name>]
t3-tern workflows | limits | schedules      # multi-host dedicated tabs
t3-tern ls [--all] | check | keys           # list threads / diagnostics / full keymap
t3-tern send <id|latest> <message>          # message a thread (reads stdin without <message>)

# Multi-host (get a pairing code in T3 Code Remote Settings, or run `env sync` for linked peers)
t3-tern env add https://host.ts.net:3774 --pair <code> [--label vps] [--ssh host]
t3-tern env ls | sync | remove <id|label>
t3-tern --env vps thread latest             # target a saved host (--ssh enables remote splits/files)
t3-tern --url https://host --token <tok>    # one-off connection without saving

# Shared local Unix-socket mux daemon (pass --direct to bypass; T3_TERN_DEBUG=1 logs to ~/.cache/t3-tern/mux.log)
t3-tern daemon status | restart
```

Tokens are stored in your OS keyring (Keychain / Credential Manager / Secret Service D-Bus), with `0600` file fallback on headless hosts. Local T3 Code is discovered read-only from `~/.t3/userdata/server-runtime.json`.

### Tern Agent Pane (ACP)

Run `t3-tern acp install` to register `t3` in `~/.config/tern/settings.json` (`agents.custom` + `agents.own_tools`):

```sh
t3-tern acp install          # register (use `status` or `uninstall` to manage)
tern acp t3                  # launch Tern's built-in Agent pane backed by T3 Code
t3-tern acp --env vps        # run the stdio ACP v1 server against a specific host
```

You can also open any thread via right-click in the sidebar → **Open in Tern ACP**, or switch the default click behavior via `Alt Alt` → **Toggle Default Thread View (t3-tern / Tern ACP)**.

## Key Shortcuts

Run `t3-tern keys` for the complete live keymap (verified conflict-free against Tern 1.0.3).

- **Global**: `Alt Alt` T3 Hub · `Alt+J` next needing you · `Alt+[` / `Alt+]` prev/next sidebar thread · `Alt+-` / `Alt+=` history · `Alt+Space` Which-Key leader (`1`–`9` jump, `A` approve/answer, `D` settle & next, `N` new draft, `W` workflows, `L` limits, `Shift+S` schedules, `B` sidebar, `C` send pane context).
  - *GNOME / KDE / Windows*: press `Alt Alt` → **Change T3 Leader Key…** (or `Alt+Space ,`) to switch the leader to `Alt+;` or `Alt+X`.
- **Thread Tab**: `Enter` send/steer · `Shift+Enter` newline · `Alt+Enter` queue · `Ctrl+Enter` send & next waiting · `Ctrl+1`–`9` answer active approval/question/plan · `Ctrl+P` action palette · `Ctrl+M` model & effort · `Ctrl+R` permissions · `Shift+Tab` plan mode · `Ctrl+D` diffs & checkpoints · `Ctrl+B` branch & PR · `Ctrl+K` switch thread · `Alt+E` edit draft in Tern Editor · `Alt+A` attach file · `Alt+G` subagents · `Ctrl+X` stop.

## Build from Source

Requires [Bun](https://bun.sh) 1.5+ (`@stencil-hq/tern` is the sole runtime dependency):

```sh
bun install
bun run build:standalone  # standalone binary -> dist/t3-tern
bun run build             # compact Bun AOT program -> dist/t3-tern.aot
bun run install:global    # build, link ~/.local/bin/t3-tern & ./plugin
bun run check             # format check + typecheck (TS + Luau) + lint + test
bun run screenshot        # retake both README screenshots (needs Tern; demo data only)
```
