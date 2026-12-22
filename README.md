# t3-tern

Native [Tern](https://github.com/stencil-hq/tern) UI (via the Tern Surface Protocol, `@stencil-hq/tern`, and companion Luau plugin) for the [T3 Code](https://github.com/pingdotgg/t3code) server, powered by a zero-dependency pure-TypeScript WebSocket JSON-RPC client (`@stencil-hq/tern` is the sole runtime dependency).

![t3-tern inside Tern with the persistent T3 Code Inbox sidebar, active thread transcript, checkpoint actions, and composer](docs/screenshot.png)

## Thread-as-Tabs Workflow

- **Persistent T3 Code Inbox sidebar**: Mounted directly into Tern's native left sidebar (drag the right edge `200px–480px` with double-click reset, toggle **Group by project**, swipe cards left/right to settle or pin, or collapse to a single top-left button via click or `Alt+Shift+B`), keeping Tern's horizontal tabs on top and aligning with Tern's Files pane at any UI zoom.
- **One Tern tab per thread**: Clicking a thread in the sidebar focuses its existing Tern tab (never duplicating it) or opens a dedicated pinned `omp.session` tab for it. Switching top tabs syncs the sidebar selection and marks visited threads read automatically.
- **T3-style Draft Threads**: Pressing `Alt+Shift+N`, `Ctrl+N`, or the sidebar **New** button picks a project and immediately opens a Draft Thread tab (`t3-tern new`) with the real composer (model, thinking effort, Local checkout vs New worktree via `Ctrl+W`, attachments). No thread is created on the server until you send the first message.
- **Inbox Zero Triage & Direct Jump**: Sidebar rows show `1`–`9` badges (`Alt+Shift+1..9`) and unsent-draft indicators (`pen`), `Alt+[` / `Alt+]` step threads, `Alt+-` / `Alt+=` walk recent thread history, `Alt+Shift+J` jumps to the next waiting/unread thread, `Alt+Shift+D` settles & jumps immediately, and `Alt+Shift+A` approves or denies pending T3 requests from any Tern tab.
- **Workflows & Limits tabs (multi-host)**: Dedicated native Tern screens aggregating questions/runs (`t3-tern workflows` — supports `1..9` choices, custom free-text answers, and `Enter` to jump to the agent thread) and live provider rate-limit meters, pace ticks, ticking reset countdowns, per-host spend breakdown, and daily spend charts (`t3-tern limits`) across all connected hosts (press `h` to filter by host).

## CLI Usage

Build with Bun 1.5's **Ahead-of-Time (AOT) compiler** for ~11ms cold startup. The Tern plugin automatically prefers `dist/t3-tern` (standalone native executable) → `dist/t3-tern.aot` (compact ~5.8 MB AOT program) → `dist/t3-tern.js` → `src/cli.tsx`:

```sh
bun install
bun run build             # ~5.8 MB native AOT program (dist/t3-tern.aot, ~11ms cold start)
bun run build:standalone  # self-contained native binary (dist/t3-tern)
bun run build:js          # JS bundle fallback (dist/t3-tern.js)
```

Run inside Tern for native StencilKit GPU rendering (outside Tern, `ls` and `check` fall back to plain text):

```sh
# Open a thread tab or jump straight to a thread
bun --aot-program-file dist/t3-tern.aot
bun --aot-program-file dist/t3-tern.aot thread <thread-id|latest> [--pinned]

# Open a Draft Thread tab (no server thread created until first message)
bun --aot-program-file dist/t3-tern.aot new [--project <id>] [--worktree|--local] [--branch <name>] [--pinned]

# Dedicated Workflows and Limits & Usage tabs
bun --aot-program-file dist/t3-tern.aot workflows
bun --aot-program-file dist/t3-tern.aot limits

# Native Tern flow table of threads & health diagnostics
bun --aot-program-file dist/t3-tern.aot ls [--all]
bun --aot-program-file dist/t3-tern.aot check [thread-id]

# Multi-environment / multi-host management (tokens stored in OS secret store)
bun --aot-program-file dist/t3-tern.aot env ls
bun --aot-program-file dist/t3-tern.aot env add https://my-vps.ts.net:3774 --pair <pairing-code> [--label prod-vps] [--ssh my-vps]
bun --aot-program-file dist/t3-tern.aot env sync
bun --aot-program-file dist/t3-tern.aot env remove <id|label>

# Target a specific host with --env / -e
bun --aot-program-file dist/t3-tern.aot --env prod-vps thread <thread-id|latest>
bun --aot-program-file dist/t3-tern.aot --env prod-vps ls

# Send a message / review note to a thread (used by the Tern plugin)
bun --aot-program-file dist/t3-tern.aot send latest "Please review this diff"
```

### Shared Local Connection Mux

By default, `t3-tern` auto-starts a lightweight local Unix-socket daemon (`t3-tern daemon`) so all open Tern thread tabs, the sidebar, and the footer widgets share **one** WebSocket connection and shell cache per T3 Code server (including remote hosts). The daemon embeds a build fingerprint so clients automatically restart a stale daemon after `bun run build`, and open `MuxT3Client` tabs auto-reconnect with subscription replay (showing a pinned reconnecting banner in the composer dock) if the daemon or upstream socket ever drops. Set `T3_TERN_DEBUG=1` to write rolling diagnostics to `~/.cache/t3-tern/mux.log`, or pass `--direct` to bypass the mux.

### Multi-Host, Peer Sync & OS Secret Store

- **Local discovery**: Auto-discovered read-only from `~/.t3/userdata/server-runtime.json` with a scoped token issued via `t3 auth session issue`.
- **Remote hosts**: Pair with `t3-tern env add <url> --pair <code>` (or `--token <tok>`) or auto-sync machines linked in T3 Code via `t3-tern env sync` (pairs newly linked peers and prunes removed `peer-link` entries while keeping `manual` entries intact).
- **OS secret store**: Remote bearer tokens are stored in your OS keyring (`Bun.secrets` on macOS Keychain / Windows Credential Manager / Linux `libsecret`, plus a zero-dependency Linux Freedesktop Secret Service D-Bus client for KeePassXC, GNOME Keyring, KWallet, and `oo7`). Only non-secret metadata is written to `~/.config/t3-tern/environments.json`; headless hosts fall back to `0600` file storage and auto-migrate whenever a keyring becomes available.
- **Auto-reconnect & remote actions**: Offline remote hosts reconnect automatically with exponential backoff (or click an offline host pill in the sidebar to retry immediately). Remote worktree shells and file/stacktrace clicks open over SSH in Tern splits when `--ssh <host>` is set, or route to T3's RPC-backed Diff Sheet (`Ctrl+D`).
- **One-off remote URL**:

```sh
bun --aot-program-file dist/t3-tern.aot --url https://your-t3-host --token <bearer-token>
```

## Native Tern Features & Shortcuts

![Composer-anchored Model & Effort sheet with provider icon rail, GPU-shaded Thinking slider, and permission/mode strip](docs/screenshot-model-picker.png)

- **Rich Tern Surface Protocol elements**:
  - **Native Model & Effort sheet (`Ctrl+M` / `Ctrl+E`)**: Composer-anchored `<picker>` with provider icon rail, GPU-shaded Thinking Effort slider (`←`/`→`), and toggle chips (`Plan`, `Fast`, `Ultracode`, `Ask`/`Auto`/`Full`).
  - **Composer polish & draft persistence**: Native `editor.ghost` prompt suggestions (`Tab` to accept), atomic `@file` / `$skill` / `/command` chip decorations, prompt history (`↑`/`↓`), draft preservation on RPC failure, persistent per-thread unsent drafts (`~/.cache/t3-tern/drafts.json`), pinned connection/error banners right above the composer, and interactive **Undo** toasts on Settle and Pin.
  - **Interactive plan review (`<doc>`)**: Proposed plans render as Tern `<doc>` blocks where you can select text to add margin comments and send them back to the agent alongside **Implement plan**.
  - **Live HTML visuals & MCP Apps (`<web>`)**: `html_render` charts/diagrams and MCP App frames embed live inside the transcript with **Open beside** and **PiP** actions.
  - **Interactive tools & diagnostics**: Structured tool payloads render as expandable `<json>` trees, bash commands carry `lang: "bash"` + live streaming tail preview + start timestamps, `file_change` items and `error` stacktraces include one-click **Ask agent** / **Ask agent to fix** actions, and checkpoints show **Diff** / **Restore** buttons right on the transcript hairline.
  - **Native attachments & Image Annotator**: `+` opens the native OS file picker (XDG Desktop Portal on Linux/Wayland, `osascript` on macOS, or Tern picker fallback); paste screenshots via `Ctrl+V` (`OSC 5522`) or right-click any inline image → **Annotate**.
  - **Waiting HUD & Minimal Subagents view**: Running turns and idle threads with pending background tasks tick live every second (`Waiting · <task> <elapsed>` with Details & Stop); delegated child threads show a quiet single-line strip above the composer (`N agents`) and open a slide-over drawer (`/agents` or click) with status filters, Open thread, and Stop.
  - **Zero-SSH remote file viewer & Git branch/PR switcher**: Clicking a file on a remote host previews it immediately over T3 RPC (with one-click **Open via SSH**), and clicking the branch in the composer footer (or `/branch`, `/pr`) switches git refs or prepares a worktree thread straight from a GitHub PR URL / `#number`.
- **Thread Tab**:
  - `Enter` / `Ctrl+Enter` / `Ctrl+Alt+Enter` / `Alt+Enter` / `Shift+Enter` — send (or steer when running) / send & jump to next waiting thread (or steer when running) / send & open new Draft Thread / queue for next turn / newline
  - `↑` / `↓` (when empty / cycling) — recall previously sent prompts
  - `@<query>` / `/<cmd>` / `$<skill>` — caret-anchored fuzzy completion (includes built-in `/plan`, `/model`, `/diff`, `/agents`, `/find`, `/fold`, `/branch`, `/pr`, `/fork`, `/pin`, `/settle`, `/stop`, `/unread`)
  - `Tab` (when idle & empty) — accept T3 Code's predicted next-prompt suggestion
  - `Ctrl+K` — Thread switcher (`Active` / `Needs you` / `All`) with server-side full-text message search, inline triage (`Ctrl+E` settle, `Alt+P` pin, `Alt+S` snooze 1h), and **Load older settled** pagination
  - `Ctrl+F` — In-thread server search bar (`Enter` / `Shift+Enter` to step matches)
  - `Ctrl+Shift+O` — Fold or expand all tool & reasoning blocks in the thread
  - `Ctrl+N` — Open a new Draft Thread tab (and `Ctrl+W` inside Draft mode toggles Local checkout vs New worktree)
  - `Ctrl+M` / `Ctrl+E` — Composer-anchored Model, Thinking Effort, Speed & Provider Options picker
  - `Ctrl+R` — Runtime permission mode picker
  - `Ctrl+D` — T3 Checkpoints & turn-diff sheet (`j`/`k` files, `o` open in Tern, `a` ask agent about file)
  - `Shift+Tab` / `Ctrl+P` — Toggle `plan` / `default` interaction mode
  - `Ctrl+X` — Stop active run (press again to **Force stop** a stuck process)
  - `Ctrl+S` — Settle / unsettle thread (with Undo toast)
  - `Ctrl+,` — Native Tern `<prefs>` settings sheet
  - Right-click any message — **Copy Markdown**, **Quote into composer**, **Fork thread from here**
- **Inbox Sidebar** (when focused):
  - `↑`/`↓` (`j`/`k`) — navigate threads (also registered in Tern Command Palette / Keymap)
  - `Enter` — open / focus thread tab
  - `e` / `s` / `p` / `r` — settle / snooze / pin / rename (or swipe card left/right to settle/pin)
  - `/` / `Esc` — focus / clear search
  - Drag right border (or double-click to reset to `272px`) — resize sidebar width (`200px–480px`, persisted in `tern.kv`)

## Install & Companion Tern Plugin

One-command local install (builds the AOT binary, symlinks `bin/t3-tern` into `~/.local/bin/t3-tern`, and links `./plugin` into Tern):

```sh
bun install
bun run install:global
```

Or link the plugin alone from the repository root:

```sh
tern plugin link ./plugin
```

See [plugin/README.md](plugin/README.md) for plugin commands, Inbox Zero hotkeys, widgets, and Carly exports.

## Project Structure

- `src/t3/` — Pure-TS WebSocket JSON-RPC client, contracts, reducers, helpers, inbox projection, multi-host discovery/sync, and OS secret store
- `src/daemon/` — Shared Unix-socket mux daemon (`mux.ts`, `client.ts`, `protocol.ts`), unified multi-host `statusStream.ts`, and debug logger
- `src/ui/` — Structured Tern Surface Protocol UI (`thread/`, `turn/`, `overlays/`, `composer/`, `tabs/`, `tern/`)
- `plugin/` — Native Tern companion plugin (`window.luau`, `commands.luau`, `chrome.luau`, `integrations.luau`, `types.luau`, `inbox_panel.luau`, `chrome.css`, `inbox_panel.css`)

## Development

Uses Bun 1.5's built-in bundler, test runner, formatter (`bun fmt`), and linter (`bun lint`):

```sh
bun install
bun run build
bun run check        # typecheck (TS + Luau) + lint + test
bun run fmt          # format src/ and test/
bun run fmt:check    # verify formatting
```
