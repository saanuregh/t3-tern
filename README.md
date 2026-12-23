# t3-tern

Native [Tern](https://github.com/stencil-hq/tern) UI (via the Tern Surface Protocol, `@stencil-hq/tern`, and companion Luau plugin) for the [T3 Code](https://github.com/pingdotgg/t3code) server, shipped as a standalone native `t3-tern` binary with no runtime dependencies.

> **Compatibility**: Targets **T3 Code `0.1.17`** (Orchestration Protocol v2) and **Tern `1.0+`** (`@stencil-hq/tern ^0.2.0`; [Tern docs](https://docs.stencil.so/tern/)).

![t3-tern inside Tern with the persistent T3 Code Inbox sidebar, active thread transcript, checkpoint actions, and composer](docs/screenshot.png)

## Install

Install the prebuilt standalone `t3-tern` binary and link the companion Tern plugin (Linux `x64`/`arm64`, macOS `arm64`/`x64` — no Bun or Node.js required):

```sh
curl -fsSL https://raw.githubusercontent.com/saanuregh/t3-tern/main/scripts/install.sh | sh
```

Or download an archive directly from [GitHub Releases](https://github.com/saanuregh/t3-tern/releases):

```sh
tar -xzf t3-tern-<os>-<arch>.tar.gz
install -m 755 t3-tern-<os>-<arch>/t3-tern ~/.local/bin/t3-tern
tern plugin link ./t3-tern-<os>-<arch>/plugin
```

Verify your connection to T3 Code:

```sh
t3-tern check
```

## Thread-as-Tabs Workflow

- **Persistent T3 Code Inbox sidebar**: Mounted directly into Tern's native left sidebar (drag the right edge `200px–480px` with double-click reset, toggle **Group by project**, swipe cards left/right to settle or pin, or collapse to a single top-left button via click or `Alt+Space B`), keeping Tern's horizontal tabs on top and aligning with Tern's Files pane at any UI zoom. You never need to click or focus the sidebar from the keyboard — `Alt Alt` opens the unified T3 Hub from anywhere.
- **In-place & multi-tab thread switching**: Clicking a thread in the sidebar while on a T3 tab switches that tab in-place instantly via the local mux daemon (or focuses its existing tab if already open elsewhere); **Middle-click** or **Ctrl/Cmd+click** opens in a new tab, **Double-click** opens in a split, and **Right-click** offers `Open in current tab`, `Open in new tab`, and `Open in split`. Switching top tabs syncs the sidebar selection and marks visited threads read with server-aligned timestamps, while snoozed threads automatically wake back into Inbox right when their timer expires.
- **T3-style Draft Threads**: Pressing `Alt+Space N`, `Ctrl+N`, or the sidebar **New** button picks a project and immediately opens a Draft Thread tab (`t3-tern new`) with the real composer (model, thinking effort, Local checkout vs New worktree via `Alt+W`, attachments via `Alt+A`). No thread is created on the server until you send the first message.
- **Keyboard-First Inbox Zero & Direct Jump**: `Alt Alt` opens the unified T3 Hub (Needs you → Recent → Inbox → Working → Commands with live shortcuts → Snoozed → Settled); `Alt+J` jumps to the next thread needing you; `Alt+[` / `Alt+]` step threads in exact sidebar order; `Alt+-` / `Alt+=` walk recent history; `Alt+Space 1–9` jumps to sidebar badges `1`–`9`; `Alt+Space D` settles & jumps; `Alt+Space A` inspects & approves/denies pending requests (request-id verified) from any tab; `Alt+Space Backspace` undoes the last triage action across tabs and plugin. *(On GNOME, KDE, or Windows where the OS claims `Alt+Space`, run `Alt Alt` → **Change T3 Leader Key…** or `Alt+Space ,` to switch to `Alt+;` or `Alt+X` live.)*
- **Workflows, Limits & Scheduled Tasks tabs (multi-host)**: Dedicated native Tern screens aggregating workflow questions/runs (`t3-tern workflows` — `1..9` / `Ctrl+1..9` choices, `/` custom answer, `j`/`k`, `p` resume, `x` cancel, `Enter` jump to thread), live provider rate-limit meters, pace ticks, ticking reset countdowns, per-host spend & daily charts (`t3-tern limits`), and scheduled tasks (`t3-tern schedules` — interval, fixed-time, one-shot & webhook CRUD, policy-block warnings, `r` run now, `Space`/`e` enable/pause, `Enter` bound thread) across all connected hosts (`h` cycles host).
- **Native Tern GitHub & Link Routing**: Extends Tern's built-in GitHub PR, Issue, and Actions blocks with live clickable T3 thread statusline links and `<leader> C` actions (open linked thread, PR review/worktree thread, solve-issue thread, fix-CI thread), and routes `t3-thread://v1|v2`, `t3code://`, `t3://workflows`, `t3://limits`, and `t3://schedules` links natively (Cmd-click hands off to the T3 Code desktop app).

## CLI Usage

Run `t3-tern` inside Tern for native StencilKit GPU rendering (outside Tern, `ls` and `check` fall back to plain text):

```sh
# Open a thread tab or jump straight to a thread
t3-tern
t3-tern thread <thread-id|latest> [--pinned]

# Open a Draft Thread tab (no server thread created until first message)
t3-tern new [--project <id>] [--worktree|--local] [--branch <name>] [--pinned]

# Dedicated Workflows, Limits & Usage, Scheduled Tasks tabs, and live shortcut cheat sheet
t3-tern workflows
t3-tern limits
t3-tern schedules
t3-tern keys

# Native Tern flow table of threads & health diagnostics
t3-tern ls [--all]
t3-tern check [thread-id]

# Multi-environment / multi-host management (tokens stored in OS secret store)
t3-tern env ls
t3-tern env add https://my-vps.ts.net:3774 --pair <pairing-code> [--label prod-vps] [--ssh my-vps]
t3-tern env sync
t3-tern env remove <id|label>

# Target a specific host with --env / -e
t3-tern --env prod-vps thread <thread-id|latest>
t3-tern --env prod-vps ls

# Send a message / review note to a thread (used by the Tern plugin)
t3-tern send latest "Please review this diff"

# Streaming ACP v1 stdio server for Tern's built-in Agent pane (`agents.custom`)
t3-tern acp [--env <id|label>]
t3-tern acp install|status|uninstall

# Manage the shared local Unix-socket mux daemon
t3-tern daemon status
t3-tern daemon restart
```

### Shared Local Connection Mux

By default, `t3-tern` auto-starts a lightweight local Unix-socket daemon (`t3-tern daemon`) so all open Tern thread tabs, the sidebar, and the footer widgets share **one** WebSocket connection and shell cache per T3 Code server (including remote hosts). The daemon embeds a build fingerprint so clients automatically restart a stale daemon after an upgrade, and open `MuxT3Client` tabs auto-reconnect with subscription replay (showing a pinned reconnecting banner in the composer dock) if the daemon or upstream socket ever drops. Set `T3_TERN_DEBUG=1` to write rolling diagnostics to `~/.cache/t3-tern/mux.log`, or pass `--direct` to bypass the mux.

### Tern Built-In Agent Pane (`t3-tern acp`)

Run `t3-tern acp install` to register `t3` in Tern's `settings.json` (`agents.custom` + `agents.own_tools`), then launch with `tern acp t3`, Tern's Agent picker, or right-click any thread in the T3 sidebar → **Open in Tern ACP** (you can also flip the default thread view via **Toggle Default Thread View (t3-tern / Tern ACP)** in the T3 Hub):

```sh
t3-tern acp install   # registers `t3` in ~/.config/tern/settings.json
tern acp t3           # open Tern's native Agent pane backed by T3 Code
```

`t3-tern acp` speaks ACP v1 over stdio with zero extra dependencies, sharing the local mux daemon connection for:
- Incremental text/thought streaming, native syntax-highlighted `diff` cards (+ Tern's `+ / −` edited-files drawer), and native Bash run boxes (`rawOutput` + exit codes)
- Interactive Ask-User Questions & masked Secret Requests via Tern's native Question Sheet (`elicitation/create` with `<key>__other` and `_meta.codex.isSecret`), plus `session/request_permission` approvals with `$/cancel_request` withdrawal if answered elsewhere
- Live native subagent cards above the composer & `/agents` roster (`subagent_spawned`, child thread streaming, `subagent_state_update`, and subagent `session/cancel`)
- Context-window `usage_update` gauge, turn `_meta.quota` token counts, live `quota/status` + `quota/status_update` meters, `_auth/status_update`, `session_info_update` title sync, native `plan_update`, `compaction_update`, and `notice` cards
- Native composer chips (`model`, `thought_level`, `mode`, plus `runtime`/`project`/`workspace` under Settings) with live sync, mid-turn `_session/steering`, `session/list|load|resume|fork|close|delete`, and `/plan`, `/default`, `/rename`, `/settle`, `/unsettle`, `/pin` slash commands.

### Multi-Host, Peer Sync & OS Secret Store

- **Local discovery**: Auto-discovered read-only from `~/.t3/userdata/server-runtime.json` with a scoped token issued via `t3 auth session issue`.
- **Remote hosts**: Pair with `t3-tern env add <url> --pair <code>` (or `--token <tok>`) or auto-sync machines linked in T3 Code via `t3-tern env sync` (pairs newly linked peers and prunes removed `peer-link` entries while keeping `manual` entries intact).
- **OS secret store**: Remote bearer tokens are stored in your OS keyring (macOS Keychain / Windows Credential Manager / Linux `libsecret`, plus a zero-dependency Linux Freedesktop Secret Service D-Bus client for KeePassXC, GNOME Keyring, KWallet, and `oo7`). Only non-secret metadata is written to `~/.config/t3-tern/environments.json`; headless hosts fall back to `0600` file storage and auto-migrate whenever a keyring becomes available.
- **Auto-reconnect & remote actions**: Offline remote hosts reconnect automatically with exponential backoff (or click an offline host pill in the sidebar to retry immediately). Remote worktree shells and file/stacktrace clicks open over SSH in Tern splits when `--ssh <host>` is set, or route to T3's RPC-backed Diff Sheet (`Ctrl+D`).
- **One-off remote URL**:

```sh
t3-tern --url https://your-t3-host --token <bearer-token>
```

## Native Tern Features & Shortcuts

![Composer-anchored Model & Effort sheet with provider icon rail, GPU-shaded Thinking slider, and permission/mode strip](docs/screenshot-model-picker.png)

- **Rich Tern Surface Protocol elements**:
  - **Native Model & Effort sheet (`Ctrl+M`)**: Composer-anchored `<picker>` with provider icon rail, GPU-shaded Thinking Effort slider (`←`/`→`), and toggle chips (`Plan`, `Fast`, `Ultracode`, `Ask`/`Auto`/`Full`).
  - **Composer polish, Tern Editor sync & Prompt Stash**: Native `editor.ghost` prompt suggestions (`Tab` to accept), provider brand icons, atomic `@file` / `$skill` / `/command` chip decorations, full readline editing (`Ctrl+A`/`E`/`U`/`W`/`Z`, `Ctrl+←/→`, `Alt+B`/`F`/`D`), prompt history (`↑`/`↓`), draft preservation on RPC failure, persistent per-thread unsent drafts (`~/.cache/t3-tern/drafts.json`), live-synced Tern Editor File block (`Alt+E` / `/edit`, or optional `$VISUAL`/`$EDITOR` in Prefs), cross-tab Prompt Stash (`/stash`, `/stashes`, `~/.cache/t3-tern/stashes.json`), pinned connection/error banners, protocol drift warnings, and interactive **Undo** toasts on Settle, Pin, and Stash.
  - **Interactive plan review (`<doc>`)**: Proposed plans render as Tern `<doc>` blocks where you can select text to add margin comments and send them back to the agent alongside **Implement plan** (`Ctrl+1` / `Ctrl+2`).
  - **Live HTML visuals & MCP Apps (`<web>`)**: `html_render` charts/diagrams and MCP App frames embed live inside the transcript with **Open beside** and **PiP** actions.
  - **Interactive tools & diagnostics**: Structured tool payloads render as expandable `<json>` trees, bash commands carry `lang: "bash"` + live streaming tail preview + start timestamps, `file_change` items and `error` stacktraces include one-click **Ask agent** / **Ask agent to fix** actions, and checkpoints show **Diff** / **Restore** buttons right on the transcript hairline.
  - **Native attachments & Image Annotator**: `Alt+A` or `+` opens the native OS file picker (XDG Desktop Portal on Linux/Wayland, `osascript` on macOS, or Tern picker fallback); paste screenshots via `Ctrl+V` (`OSC 5522`) or right-click any inline image → **Annotate**.
  - **Waiting HUD & Minimal Subagents view**: Running turns and idle threads with pending background tasks tick live every second (`Waiting · <task> <elapsed>` with Details & Stop); delegated local and peer-linked remote (`remoteChild`) child threads show a quiet single-line strip above the composer (`N agents`) and open a slide-over drawer (`Alt+G`, `/agents`, or click) with `Tab` filters, `Enter` open (including remote peer splits), `Space` expand, `Ctrl+X` stop, and `t` timeline.
  - **Zero-SSH remote file viewer & Git branch/PR switcher**: Clicking a file on a remote host previews it immediately over T3 RPC (`Enter`/`o` open, `y` copy path, `c` copy contents), and `Ctrl+B` (or `/branch`, `/pr`) switches git refs or prepares a worktree thread straight from a pasted GitHub PR URL / `#number`.
- **Keyboard-First Shortcuts** (run `t3-tern keys` anytime; verified conflict-free against Tern 1.0.1 across all 5 PC presets):
  - **Global (any Tern pane)**:
    - `Alt Alt` — Unified T3 Hub (Needs you → Recent → Inbox → Working → Commands with live keys → Snoozed → Settled)
    - `Alt+J` — Jump to next thread needing you
    - `Alt+[` / `Alt+]` — Previous / next visible sidebar thread · `Alt+-` / `Alt+=` — Back / forward in recent history
    - `Alt+Space` **Which-Key leader overlay** + 1 key (opens a native bottom-docked popup showing the active thread, grouped single-key commands, and live `1`–`9` jump targets; held-`Alt` also works; change leader live via `Alt+Space ,` to `Alt+;` or `Alt+X` on GNOME/KDE/Windows):
      - `Space` Hub · `?` Commands & keybinds · `1`–`9` jump to sidebar thread · `Tab` picker tab
      - `A` answer pending (request-id verified) · `D` done (settle & next) · `S` settle · `Z` snooze · `P` pin · `U` unread · `I` continuous triage loop · `Backspace` undo last triage
      - `N` new draft · `O` open in split · `R` rename · `F` fork · `X` stop run · `Shift+A` archive (confirms)
      - `W` Workflows · `L` Limits · `Shift+S` Schedules · `G` Git block · `V` Review changes · `T` Worktree shell · `K` Kanban board · `C` send context from focused pane (incl. native GitHub PR/Issue/Actions) · `E` pick browser element
      - `B` toggle sidebar · `[` `]` `=` sidebar width · `M` float/dock PiP · `Q` park settled tabs · `H` connect host · `,` change leader
  - **Thread Tab (modeless — typing always edits; readline `Ctrl+A`/`E`/`U`/`W`/`Z`, `Alt+B`/`F`/`D`, `Ctrl+←/→` preserved)**:
    - `Enter` / `Shift+Enter` / `Alt+Enter` — send (or steer) / newline / queue · `Ctrl+Enter` — steer or send & jump to next waiting · `Ctrl+Alt+Enter` — send & open new Draft Thread
    - `Ctrl+1`–`Ctrl+9` — answer the active waiting card (Approval: `Ctrl+1` Allow once, `Ctrl+2` Allow session, `Ctrl+3` Deny; Question: pick/toggle option, or type digit + `Enter`; Plan: Implement / Send comments; Secret: `Ctrl+1` opens masked Secret Sheet, `Ctrl+2` Decline; 400ms swap guard prevents accidental hits)
    - `Ctrl+P` — **Action Palette** (fuzzy search every thread action + shortcuts; inside sheets, opens selected row actions)
    - `Shift+Tab` — Toggle `plan` / `default` mode · `Tab` (idle & empty) — accept prompt suggestion
    - `Ctrl+K` switch thread in current tab · `Ctrl+N` new draft · `Ctrl+M` model & effort · `Ctrl+R` runtime permissions · `Ctrl+B` branch & PR · `Ctrl+D` checkpoints & diffs (`v` Tern review · `g` Git block) · `Ctrl+O` fold/expand all · `Ctrl+S` settle · `Ctrl+X` stop / force-stop · `Ctrl+C` close pane · Tern native `Ctrl+Shift+F` (`⌘F`) scrollback search (auto-unfolds & highlights matches)
    - `Alt+E` edit draft in Tern Editor (`/edit`) · `Alt+G` subagents · `Alt+W` toggle Local/Worktree (Draft) · `Alt+A` attach file · `Alt+,` preferences (`/stash`, `/stashes` also in `Ctrl+P` palette)
    - **Unified Sheet Keys**: `↑`/`↓` move · `Enter` primary action · `Tab`/`Shift+Tab` cycle tabs/scopes · `←`/`→` adjust value · `Ctrl+S` settle (threads) · `Ctrl+P` row actions · paste supported in filters/PR URL/secret sheet · `Esc` or pressing the opener again closes
  - **Workflows Tab (`t3-tern workflows`)**: `Tab` filter · `↑`/`↓` or `j`/`k` move · `1`–`9` / `Ctrl+1`–`9` answer · `/` custom answer (`Esc` leaves) · `Enter` open thread/submit · `p` resume paused · `x` (twice) cancel · `h` host · `q` / `Ctrl+C` close
  - **Limits Tab (`t3-tern limits`)**: `1`/`2`/`3` range (`Today`/`7d`/`30d`) · `u` used/left % · `r` refresh · `h` host · `q` / `Ctrl+C` close
  - **Scheduled Tasks Tab (`t3-tern schedules`)**: `↑`/`↓` or `j`/`k` move · `Tab` filter (`All`/`Enabled`/`Attention`) · `Space`/`e` enable/pause · `r` run now · `n` new · `E` edit · `Enter` open bound thread · `x` (twice) delete · `h` host · `q` / `Ctrl+C` close
  - **Inbox Sidebar** (optional — never needed from the keyboard; when Search is focused: type to filter, `↑`/`↓` or `Ctrl+J`/`K` move, `Enter` open, `Ctrl+S` settle, `Esc` clear)

See [plugin/README.md](plugin/README.md) for all global Tern plugin keybinds, commands, widgets, and Carly exports.

## Build from Source & Development

Requires [Bun](https://bun.sh) 1.5+ (`@stencil-hq/tern` is the sole runtime dependency):

```sh
bun install
bun run build:standalone  # self-contained native binary -> dist/t3-tern
bun run install:global    # build, link ~/.local/bin/t3-tern, and link ./plugin
```

Other build targets and developer checks (`bun fmt` and `bun lint` are built into Bun 1.5):

```sh
bun run build             # compact ~5.8 MB Bun AOT program -> dist/t3-tern.aot
bun run build:js          # JS bundle fallback -> dist/t3-tern.js
bun run check             # typecheck (TS + Luau) + lint + test
bun run test:e2e:tern     # live headless Tern 1.0.1 E2E smoke test (isolated mock T3 server)
bun run fmt               # format src/ and test/
bun run fmt:check         # verify formatting
```

### Project Structure

- `src/t3/` — Pure-TS WebSocket JSON-RPC client, contracts, reducers, helpers, inbox projection, multi-host discovery/sync, and OS secret store
- `src/daemon/` — Shared Unix-socket mux daemon (`mux.ts`, `client.ts`, `protocol.ts`), unified multi-host `statusStream.ts`, and debug logger
- `src/ui/` — Structured Tern Surface Protocol UI (`thread/`, `turn/`, `overlays/`, `composer/`, `tabs/`, `tern/`)
- `plugin/` — Native Tern companion plugin (`window.luau`, `commands.luau`, `chrome.luau`, `integrations.luau`, `types.luau`, `inbox_panel.luau`, `chrome.css`, `inbox_panel.css`, `icons/`)
- `.github/workflows/` — CI (`ci.yml`) and multi-platform binary release (`release.yml`) workflows
