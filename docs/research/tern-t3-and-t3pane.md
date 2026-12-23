# Research Notes: Lessons from `rcnsh/tern-t3` & `spiritledsoftware/t3pane`

> **Audit snapshot (2026-12-23)**
>
> | Repository | Audited Commit | Date |
> | --- | --- | --- |
> | [`rcnsh/tern-t3`](https://github.com/rcnsh/tern-t3) | `d0605062f8e4c983f643b33f9b74d2efaf4e15aa` | 2026-12-21 |
> | [`spiritledsoftware/t3pane`](https://github.com/spiritledsoftware/t3pane) | `1633904cdf085adec47dffc4386a61b27db236fa` | 2026-12-21 |
> | `t3-tern` (local baseline) | `a227d1b0e9ed347626918c654801662ae7c3cde4` (`v0.2.1`) | 2026-12-22 |

---

## 1. Architectural Positioning

| Dimension | `rcnsh/tern-t3` | `spiritledsoftware/t3pane` | `t3-tern` |
| --- | --- | --- | --- |
| **UI Layer** | Tern Luau `tern.block.define` (`host.luau`) + Tern's native Agent pane (ACP) | OpenTUI (`@opentui/solid`) ANSI cell-grid TUI (single daemon, multi-renderer) | Tern Surface Protocol (`@stencil-hq/tern` TSX) + native Tern Luau sidebar & chrome plugin |
| **T3 Transport** | Shells out to `t3` CLI (`thread list\|show\|start\|send`) + read-only `sqlite3` on `statev2.sqlite` | Vendors upstream `@t3tools/client-runtime`, `@t3tools/contracts`, `@t3tools/shared`, Effect-TS | Pure-TS zero-dep v2 WebSocket JSON-RPC client (`src/t3/`) + shared Unix-socket mux daemon (`src/daemon/`) |
| **Multiplexer Scope** | Tern only | Rex, Tern (direct daemon protobuf IPC), herdr, herdr-app, tmux, zellij, `--single` | Tern-native (TSP blocks, native sidebar panel, Browser/Notebook/Board integrations) |
| **Packaging** | Plain Luau + Node 22 `.mjs` script | Bun standalone binary / npm / Homebrew | Standalone Bun 1.5 AOT native binary (`@stencil-hq/tern` sole runtime dep) |

---

## 2. Detailed Findings from `rcnsh/tern-t3`

### 2.1 ACP Adapter (`t3-tern acp` Opportunity)

`tern-t3` ships a standalone JSON-RPC-over-stdio [Agent Client Protocol (ACP)](https://agentclientprotocol.com) adapter (`acp/t3-acp.mjs` + `acp/catalog.mjs`) so users can pick **T3 Code** inside Tern's built-in Agent pane (`⇧⌘A` / `tern acp t3` via `agents.custom` in Tern's `settings.json`):

```json
{
  "agents": {
    "custom": [
      {
        "id": "t3",
        "name": "T3 Code",
        "command": "t3-tern",
        "args": ["acp"]
      }
    ]
  }
}
```

**Why `t3-tern acp` would strictly beat `tern-t3`'s adapter:**
- `tern-t3` polls `t3 thread show` every 1 s, so it can only emit whole completed messages (no token streaming, no tool calls, no thinking traces), cannot interrupt a run on `Esc`, cannot change project/model after the first message, and cannot answer interactive prompts or reach remote hosts.
- `t3-tern` already speaks T3 Code Orchestration v2 WebSockets via the shared mux daemon (`src/daemon/client.ts`), so `t3-tern acp` can deliver:
  - True incremental streaming (`agent_message_chunk`, thinking/tool call updates).
  - Real `session/cancel` wired to T3 `turn.interrupt`.
  - Mid-thread model/effort switching and multi-host / remote environment targeting.
  - Shared connection pool with existing `t3-tern` tabs and sidebar.

**Tern ACP quirks documented by `tern-t3` (design around these):**
1. **Reserved agent IDs**: `claude`, `codex`, and `copilot` are taken in `agents.custom`.
2. **Process lifetime**: A Tern chat pane keeps one agent process alive across `/new`; edits only reload when the chat pane is closed and reopened.
3. **Config chips under the composer**: Tern renders only the `model` and `mode` config categories as chips under the composer (`Shift+Tab` cycles `mode`). All other categories are hidden inside `/config`. `tern-t3` maps Project selection to `category: "mode"`.
4. **Single-choice chip hiding**: Tern hides a chip when it has only one option (keep the full option list present even if read-only).
5. **Optimistic chip mutation**: Tern visually switches the chip *before* `session/set_config_option` resolves. If the agent rejects a change, it **must** emit a `session/update` with `sessionUpdate: "config_option_update"` containing the real values to snap the chip back.
6. **Pre-thread sessions**: `session/new` arrives before the first prompt exists. Issue an ephemeral ID (e.g. `t3-new-<uuid>`), map it to the real `threadId` once created, persist the mapping so `session/load` and `session/resume` work across restarts, and guard concurrent first-message starts so cancelling during startup doesn't spawn duplicate threads on retry.
7. **ACP schema reference**: Tern installs `@agentclientprotocol/sdk` (`schema/v1/schema.json`) inside its managed agents directory (`~/Library/Application Support/Tern/agents/claude/node_modules` on macOS).
8. **Prompt content blocks**: Handle `text`, `resource_link` (`file:` URI → local path `@<path>`), and embedded `resource` text blocks.
9. **Capabilities**: Advertise `loadSession: true`, `promptCapabilities: { embeddedContext: true }`, and `sessionCapabilities: { list, resume, close, delete }`.

### 2.2 T3 Code Link Schemes Missing in `t3-tern`

**Current gap in `plugin/commands.luau` (`parse_t3_thread_url`)**:
- Currently parses only `t3://threads?/<id>`, `conversation://<id>`, and `<serverUrl>/threads?/<id>`.
- Does **not** parse the actual link formats emitted by T3 Code in agent replies, CLI output, and desktop deep links.

**Formats verified from `tern-t3` (`common.luau` & `window.luau`):**
- `t3-thread://v2/<environment>/<id>` (current T3 Code format; components may be percent-encoded, and thread IDs can contain `:`, e.g. `mcp:<uuid>`).
- `t3-thread://v1/<id>` (older T3 Code builds).
- `t3code://threads/<env>/<id>` (T3 Code desktop app deep link; local `<env>` is stored in `${T3CODE_HOME:-~/.t3}/userdata/environment-id`).
- **Cmd-click behavior (`link.mods.cmd`)**: Regular click opens/focuses the thread tab inside Tern; Cmd-click (or a thread belonging to an environment not configured in `t3-tern`) routes to `{ url = "t3code://threads/<env>/<id>" }` to open in the T3 Code desktop app.

### 2.3 Tern Luau Plugin Quirks & Helpers

- **Window half self-reloads without `window_start`**: Tern reloads `window.luau` (e.g. on settings reload) without firing `window_start`. Keep persistent cross-window/cross-reload state in `tern.kv` and start recurring timers/streams at module load (note: `t3-tern` already calls `start_window_stream()` and `mount_sidebar_panel()` at module load, and persists `pane_threads` in `tern.kv`).
- **Short-lived `cx`**: Each `:next(fn)` callback gets a fresh `cx`; process callbacks can receive `cx == nil` — always guard before calling `cx:toast(...)`.
- **`cx.git:repo(project.root)`**: Tern's `WindowCx` exposes git repo metadata (`repo.branch`, etc.) asynchronously without shelling out to `git`.
- **`pane.last` metadata on terminal output capture**: `pane.last` provides `line`, `status`, and `took_ms`. When `last.status ~= 0`, pre-filling `"Why did this fail? Fix it."` makes sending failed terminal output one-keystroke frictionless.
- **Windows `t3.cmd` shim parsing**: On Windows, `execFile` cannot execute `.cmd` directly without `cmd.exe` (which corrupts quoting for paths/refs). Parsing `~/.t3/bin/t3.cmd` for the `:run` line (`"<exe>" "<entry>.mjs" %*`) and spawning the Electron binary with `ELECTRON_RUN_AS_NODE=1`, `T3CODE_DESKTOP_CLI_LAUNCHER=1`, `T3CODE_HOME`, and `T3CODE_CLI_PATH` keeps argv intact.
- **T3 CLI quirks**:
  - `t3 thread list --project <unknown-id>` silently falls back to `cwd`'s project rather than failing.
  - A thread briefly reports `status == "waiting"` after a reply even with `pendingRequestCount == 0`; only `pendingRequestCount > 0` means it is genuinely blocked on user input.
  - Passing `-` as the prompt argument reads the message from stdin, avoiding shell/argv length and flag-parsing issues (also reject branch/ref strings starting with `-`).

### 2.4 Automated Live Tern Window Testing (`tern --control` + `tern ctl`)

`tern-t3`'s `AGENTS.md` documents a deterministic live-window automation workflow (usable alongside `t3-tern`'s isolated mock T3 server):

```sh
tern --control /tmp/t3.sock <project-dir> &
tern ctl --control /tmp/t3.sock ready
tern ctl --control /tmp/t3.sock palette T3 worktree
tern ctl --control /tmp/t3.sock key enter
tern ctl --control /tmp/t3.sock type '"a message with spaces"'
tern ctl --control /tmp/t3.sock tree '#statusline'   # DOM/element text as JSON
tern ctl --control /tmp/t3.sock shot NAME            # PNG under target/shots/
tern ctl --control /tmp/t3.sock quit
```

Useful tips:
- Pass `--open-url 't3-thread://...'` to `tern --control` to test `tern.route.link` end-to-end.
- `type` takes one argument — wrap spaces in `"..."` inside `'...'`.
- Toasts auto-dismiss quickly; poll `tern ctl ... tree` for toast text and take `shot` immediately.
- Clean up test tabs (`tab <n>` then `tab close`) before `quit` since Tern persists session layout.
- `tern plugin reload` only reaches a running `tern serve` daemon; in a standalone control window, run **Reload plugins** via the palette.

### 2.5 Existing T3-as-ACP Ecosystem & ACP v1 vs v2 Compatibility

Verified against source (2026-12-23):
- **Upstream T3 Code (`pingdotgg/t3code`)**: Speaks **ACP v2 preview** (with automatic fallback to v1) as an ACP *client*, and does **not** plan to expose itself as an ACP agent (`pingdotgg/t3code#39555`).
- **Tern (`stencil-hq/tern`, `1.0.1`)**: Strictly **ACP v1** (`agent-client-protocol-schema = "=1.13.0"`, `app/tern-acpchat/src/app/answers.rs` rejects `protocol_version != ProtocolVersion::V1`), with `unstable_session_fork`, `unstable_plan_operations`, `unstable_subagents`, plus Tern-specific `quota/status` (`agentCapabilities.quota`, wired into Tern widgets in PR `#401`) and `_meta.steering.supported`. No Tern issue or PR exists for ACP v2.
- **[`rosebled/t3-acp-adapter`](https://github.com/rosebled/t3-acp-adapter)** (`b1628780`, MIT, 1 runtime dep `@agentclientprotocol/sdk@2.15.0`): By far the most complete T3-as-ACP adapter — speaks **direct T3 v2 WebSocket RPC** + **ACP v1** (`protocolVersion: 1`) + unstable `subagents`, `session/fork`, `session/rewind`, `session/set_title`, elicitation forms, parsed unified diffs, race-safe approvals, bidirectional image attachments, dynamic `/` commands & `$skill` mentions, `/undo-edits`, and a `/.well-known/t3/environment` + unknown-item/status drift detector (`src/t3/health.ts`). Gaps vs `t3-tern`: single-host default `127.0.0.1:3773` (no `server-runtime.json` discovery or remote multi-host mux), plaintext `0600` credential file, no Tern `quota/status` or `_meta.steering`.
- **[`benero/t3code-acp`](https://github.com/benero/t3code-acp)** (`7e8c8829`, Python stdlib): CLI send + 150 ms read-only `statev2.sqlite` tailing, tailored to IM/channel routing (sticky windows, LLM router).
- **[`nickbreaton/t3code-send`](https://github.com/nickbreaton/t3code-send)** (`dbfb9eed`): One-way Zed → T3 handoff only (no responses returned).

---

## 3. Detailed Findings from `spiritledsoftware/t3pane`

> **Verification note**: Tern daemon protobuf IPC details in §3.1 come from `t3pane`'s audit of Tern `v1.0.0` (`f9b02152`) and should be re-verified against the live target Tern release before implementing any direct-IPC client. Items actually implemented in `t3-tern` below were verified directly against installed `tern 1.0.1 (5803524)`, `tern docs`, and `stencil-hq/tern` `app/tern-acpchat/src/osc.rs`.

### 3.1 Tern v1 Daemon Internals & Direct Protobuf IPC

Audited from `t3pane`'s ADR 0003, `docs/research/tern-v1-mux.md` (audited against `stencil-hq/tern` `v1.0.0` / `main` `f9b02152`), `src/mux/providers/tern.ts`, `ternProto.ts`, and `ternLayout.ts`.

#### Binary & Socket Resolution
- **Binary resolution order**:
  1. `$TERN_EXE` (injected by Tern into every daemon-spawned pane — guarantees version parity even for dev/unlinked builds; currently `src/ui/tern/ternBlocks.ts` hardcodes `"tern"`).
  2. `tern` on `PATH`.
  3. macOS: `/Applications/Tern.app/Contents/MacOS/tern`, `~/Applications/Tern.app/Contents/MacOS/tern`.
  4. Unix: `~/.local/bin/tern`.
- **Daemon socket resolution order** (`Script::socket()`):
  1. `$TERN_DAEMON_SOCKET`
  2. `$TERN_PANE_SOCKET`
  3. Unix with absolute `$XDG_RUNTIME_DIR`: `$XDG_RUNTIME_DIR/tern/daemon.sock` (**lowercase `tern`!**)
  4. `$TERN_CONFIG_DIR/daemon.sock`
  5. Platform default:
     - macOS: `~/Library/Application Support/Tern/daemon.sock`
     - Linux: `${XDG_CONFIG_HOME:-~/.config}/tern/daemon.sock`
     - Windows: `\\.\pipe\tern-%USERNAME%` (`-admin` suffix when elevated)
- **Key environment variables injected by Tern**:
  - `TERM_PROGRAM="tern"`, `TERM_PROGRAM_VERSION`, `TERM="xterm-kitty"`, `COLORTERM="truecolor"`
  - `TERN_PANE` (decimal `u64`), `TERN_PANE_SOCKET`, `TERN_WINDOW_KEY` (**empty string `""` for the first window** — never test truthiness!), `TERN_IDENTITY` (`{"hops":[...]}`), `TERN_EXE`, `TERN_BLOB_DIR`, `TERN_LENSES`, `TERN_COMPLETE`, `TERN_ACP`
  - `TERN_TSP=0` (or `tern plain <cmd>`) disables TSP interception if needed.
  - Cross-daemon guard: `TERN_PANE` and `TERN_WINDOW_KEY` only belong to a socket when `TERN_PANE_SOCKET` is unset or equals that socket path.

#### Direct Daemon Protobuf Protocol (`proto/daemon.proto`, `VERSION = 88`)
- **Why direct IPC beats `tern split` CLI** for programmatic pane management:
  - `tern split` hardcodes `ratio: 0.5`, only accepts `right|down` (`left|up` needs `split` + `move`, causing a layout flash), and executes `-- argv...` through `$SHELL -c`.
  - `tern ctl resize-pane` only nudges the currently focused pane by hardcoded `RESIZE_STEP = 0.05` and fails when no local Tern window is attached.
  - Direct IPC over the local Unix socket takes `< 1 ms`, passes `program` + `args[]` directly without shell quoting (`program: ""` launches Tern's configured `login_shell`), sets arbitrary `Split.ratio` (`0.1..=0.9`), and does atomic `left|up` splits in a single CAS `SwapLayout`.
- **Framing**: 4-byte little-endian `u32` payload length prefix + proto3 message (daemon max 256 MiB; defensive client cap 64 MiB). Unknown fields/reply kinds are skipped cleanly per Tern's append-only wire contract.
- **Feature-gate protocol levels**:
  - `CONTROL_LEVEL = 34` (`Request::Control` / `tern ctl` relay)
  - `SWAP_LEVEL = 62` (CAS `Request::SwapLayout` / `Reply::LayoutSwapped`)
- **Minimal client wire tags** (~480 lines zero-dep TS in `ternProto.ts`):
  - `Request` outer fields: `Hello(1)` `{ version:1, clientKind:3 (=2 CLI), window:4, fresh:5, every:6 }`, `Spawn(2)` `{ pane:1, cwd:2, program:3, args:4 (repeated), cols:5, rows:6, keepOpen:8 }`, `Kill(5)` `{ pane:1 }`, `Inspect(15)` `{ id:1 }`, `Control(53)` `{ id:1, line:2 }`, `SwapLayout(74)` `{ id:1, base:2, json:3 }`.
  - `Reply` outer fields: `Welcome(1)` `{ ids:1, version:7, window:9 }`, `Layout(6)`, `Failed(7)` `{ pane:1, error:2 }`, `Inspect(11)` `{ id:1, layout:2, panes:3, clients:4, revision:5 }`, `Error(15)` `{ id:1, error:2 }`, `Event(16)`, `Control(44)` `{ id:1, reply:2 }`, `LayoutSwapped(61)` `{ id:1, swapped:2, revision:3 }`.
- **Critical operational semantics**:
  1. **Single decoder from socket creation**: attach `data`/`error`/`close` listeners *before* `connect` completes so frames coalesced with `Reply::Welcome` are never dropped.
  2. **Follow moved panes across windows**: if `targetPane` is absent from the initial window key's `Inspect`, scan `inspect.clients[].window` to find the window now owning it (mirrors Tern's `Script::connect_here_in`).
  3. **Fence `Spawn` with `Inspect` inside `Kill`-cleanup `try/catch`**: check `Reply::Failed` after `Inspect`; if `SwapLayout` fails or times out, send `Request::Kill` so no orphan PTY leaks.
  4. **Mutate `Structure` JSON in-place**: preserve unknown fields written by newer Tern builds across `SwapLayout` round-trips; retry on `LayoutSwapped { swapped: false }` up to a deadline.
  5. **`Kill` does NOT update `Structure`**: to close a pane, remove it from `Structure` via `SwapLayout` first (re-owning any PiPs to the heir or promoting the front PiP if last leaf), then send `Request::Kill`.
  6. **Split ratio direction**: `Split.ratio` is child `a`'s share (`Row`: left, `Column`: top). For `right`/`down`, `ratio = 1 - targetRatio`; for `left`/`up`, `ratio = targetRatio` with `a: { Leaf: newPane }`, `b: { Leaf: origin }`.
  7. **Non-splittable origins**: reject if origin is a PiP, inside a Workplane tab (`savedPane.workplane != null` or `tab.sheets.length > 0`), or a fullscreen plugin block (`savedPane.plugin.fullscreen`).
  8. **Close-on-exit**: `keep_open: false` auto-closes panes exiting with status `0`, and keeps them open showing exit status on non-zero exit.
  9. **Directional focus fallback**: `Request::Control("focus left|right|up|down")` works when a local Tern window is attached (never wraps); for headless/remote/web sessions, compute normalized leaf rects from `tab.root` and pick the edge-touching neighbor with largest overlap via `SwapLayout`.
  10. **PiP limitations**: Tern PiP panes are corner-anchored (`tl|tr|bl|br`) to an `owner` split leaf in CSS pixels (min `240×150`), with no centered anchor or cell/fractional sizing — well-suited for floating a thread pane (`<leader> M`), poorly suited for centered modals.

#### Tern Default Keybinding Collisions (Verified vs Tern `keymap.rs`)
- **macOS (`apple:`)**: `Cmd+K` (Palette), `Cmd+P` (OpenFile), `Cmd+B` (vertical-tabs Sidebar only). All `Ctrl+*`, `Alt+*`, `F6`/`Shift+F6` pass through in terminal panes.
- **Linux/Windows (`pc:`)**: `Ctrl+Shift+Q` (`CloseTab`) is global; `Ctrl+K`, `Ctrl+P`, `Ctrl+B`, `Ctrl+J`, `Ctrl+N`, `Ctrl+Q`, `Alt+W`, `Alt+T`, `Alt+Shift+F`, `Alt+[`, `Alt+]`, `F6` are all free in terminal panes (`Alt+Shift+F` is text-file scoped; `Ctrl+B` is git-block scoped unless `keymap: "tmux"`). *(Note: `t3-tern`'s `AGENTS.md` also documents `alt+t`, `alt+k`, `alt+i` reserved by disasm/LSP in PC presets — keep verifying via `bun scripts/dump-tern-keymap.ts`.)*

---

### 3.2 OSC 7501 Program Status Conformance Audit

Comparing `t3pane/src/runtime/osc.ts` + `src/state/programStatus.ts` against `t3-tern`'s `src/ui/tern/ternBlocks.ts` (`formatOsc7501`) and `src/ui/thread/pane.tsx` surfaced four concrete conformance issues to fix in `t3-tern`:

1. **`id` segment length & stale child records**:
   - OSC 7501 grammar: `id := segment ("/" segment)*`, `segment := [A-Za-z0-9_.+-]{1,32}`, max 8 levels deep, max 128 bytes total.
   - `t3-tern` currently sends `id: state.activeThreadId` (sanitized with `_`). UUID / long T3 thread IDs can exceed **32 bytes**, violating the spec, and switching threads writes `writeOsc7501("idle")` to the root record without clearing the previous thread's `id` record.
   - **Fix**: Either emit on the pane's root record (omitting `id`, matching `t3pane`'s per-pane model), or validate `id` segments ≤ 32 bytes and emit `\x1b]7501;state=clear:id=<old>\x1b\\` when switching away.
2. **Clear on teardown (`state=clear`)**:
   - `src/ui/thread/pane.tsx` currently writes `writeOsc7501("idle")` on exit. It should emit `\x1b]7501;state=clear\x1b\\` so the terminal removes the program status record completely on exit.
3. **UTF-8 byte-safe truncation & C1 control stripping**:
   - `sanitizeOscText` in `src/ui/tern/ternBlocks.ts` slices by UTF-16 code units (`.slice(0, maxLen)`), which can split surrogate pairs or exceed UTF-8 byte limits, and only filters C0 (`< 0x20`) + `0x7f`, missing C1 controls (`U+0080–U+009F`).
   - Collapse tabs/CR/LF/spaces, strip C0 + DEL + C1, and truncate on UTF-8 code-point boundaries to byte caps (`192` bytes for `title`, `2048` bytes for `msg`).
4. **Suppression & priority semantics**:
   - Priority order for rollups: `blockedLive (0) < blockedPlan (1) < error (2) < working (3) < done (4) < idle (5)`.
   - Suppress `done` when `latestRunStopRequested === true`.
   - Suppress `failed` / `limited` once visited (`visitedAt >= failureTimestamp`, using `latestRun.completedAt` or `runtime.updatedAt`, never an older completed run).
   - Suppress settled/snoozed threads unless woken by a new approval, question, or failure.
   - Map rolled-up subagent states to `blocked` with `kind: "permission" | "question" | "auth"` (omit `kind` for generic `needsUserAction` waits).

---

### 3.3 Missing T3 Code Parity Surfaces & Features

Features implemented in `t3pane` that `t3-tern` does not yet have:

| Feature | Key Details from `t3pane` | Potential `t3-tern` Fit |
| --- | --- | --- |
| **Pull Requests & Issues** | `t3pane` builds custom PR/Issue TUI surfaces because plain terminals lack them. | **Do NOT duplicate as custom tabs** — Tern 1.0.1 ships native GitHub blocks (`list_pull_requests`, `list_issues`, `list_actions_runs`, plus automatic `github.com` link routing). Instead, extend Tern's native GitHub blocks bidirectionally via our Luau plugin (`plugin/chrome.luau` + `plugin/integrations.luau`). |
| **Scheduled Tasks surface** | List, create/edit, enable/disable, delete, run-now, delivery history & open spawned thread. Schedule types: `interval` (`15m`, `4h`, min 1 min), `fixed_time` (`09:00` daily or weekdays), `once`, `webhook`. Surfaces `blockedByPolicy` warning + run statuses (`succeeded`/`failed`/`running`/`queued`/`never`). | Dedicated `t3-tern schedules` tab (note `scheduledTaskId` is already in `src/t3/contracts.ts`). |
| **`$EDITOR` draft sync & smart `file:line`** | `Ctrl+G` opens the current composer draft in `$VISUAL`/`$EDITOR` in a sibling split with live sync on save. `buildEditorArgv` handles editor-specific line syntax: `-g file:line` (`code`, `cursor`, `windsurf`), `file:line` (`zed`, `hx`/`helix`, `subl`, `micro`), `+line file` (`vim`/`nvim`/`vi`/`nano`/`emacs`/`less`). | Add `Ctrl+G` (or palette action) to open composer draft in a Tern split / `$EDITOR` and watch for saves; use editor-aware `file:line` when opening remote SSH files. |
| **Prompt Stash** | Save/browse/restore/delete stashed prompts independently from auto-saved per-thread drafts. | Composer action + small store alongside `src/ui/composer/draftStore.ts`. |
| **Peer-linked remote subagents** | `subagentReachability.ts` checks both direct connections and `peerLinks.names` (`viaEnvironmentId`) before opening a `remoteChild` subagent thread in a split/tab. | Upgrade `src/ui/overlays/subagentViews.tsx` to support opening remote peer-linked child threads. |
| **Wake-aware visit tracker & server timestamps** | `threadVisits.ts` marks threads read using server-side `max(latestRun.completedAt, updatedAt)` (eliminating local clock skew) and sets a timer for `snoozedUntil` so woken threads update automatically without waiting for a new server event. | Adopt server-timestamp `visitedAt` in `src/ui/thread/pane.tsx` (`recordVisitIfNeeded`) and snooze-wake refresh timers in `src/daemon/statusStream.ts`. |
| **Middle-truncated path highlight remapping** | `truncatePathKeepLeafWithHighlights` keeps the filename/leaf directory readable in narrow pickers (`prefix…/leaf.ts`) and remaps fuzzy-match highlight indices to the truncated string. | Useful in `src/ui/composer/mentions.ts` and narrow file/thread pickers. |

---

### 3.4 Sparse JSONC User Keybinding Overrides (`ADR 0002`)

If `t3-tern` expands user keybinding customization beyond leader-key switching:
- Store **sparse overrides only** (top-level JSONC array layered over defaults with last-match-wins) — avoids needing migration engines whenever default bindings evolve.
- Support `"command": null` tombstones to unbind a specific chord or wipe an entire chord prefix (`{ "key": "<leader>", "command": null }`).
- Expand `<leader>` at compile time from preferences/settings so changing the leader key recompiles active bindings live without rewriting user override files, and dynamically drives both the Which-Key bar and `t3-tern keys`.
- Preserve comments and formatting on UI-driven edits rather than rewriting with `JSON.stringify`.

---

### 3.5 Adversarial / Model-Based Testing Practices

`t3pane` pairs unit tests with stateful model-based tests (`*.tear.ts`) and a reusable live harness (`tests/helpers/liveTuiHarness.ts`). Concrete test patterns worth adopting in `t3-tern/test/` (using plain `bun:test` with zero new runtime deps):

1. **Buffer-reuse frame decoder tests**: Simulate socket pools overwriting a previously emitted `Buffer` slice (`sharedBuf.fill(0xff)`) right after `push(firstSlice)` before the rest of the frame arrives — ensures the decoder copies buffered fragments rather than retaining aliased views.
2. **Split multi-byte UTF-8 across socket chunk boundaries**: Send JSON/NDJSON containing multi-byte codepoints (`🚀`, `café 日本語`) split right in the middle of a 4-byte UTF-8 sequence (with and without trailing newline) across Unix sockets — directly relevant to `src/daemon/protocol.ts`, `src/daemon/mux.ts`, and `src/daemon/statusStream.ts`.
3. **Degenerate numeric / payload fuzzing**: Test `0`, negative numbers, `NaN`, `Infinity`, `-Infinity`, oversized frames, and malformed JSON on daemon & RPC framing.
4. **macOS `sun_path` safety helper (`< 104` bytes)**: Allocate test Unix sockets under a short temp dir validated against `Buffer.byteLength(sockPath) < 104` so macOS CI never flakes on long `$TMPDIR` paths.
5. **Stacked isolated test env guards**: Push/pop `T3_HOME` / `T3CODE_HOME` / `XDG_CONFIG_HOME` / `XDG_STATE_HOME` so parallel/nested tests never leak into `~/.t3` or `~/.config/t3-tern`.

---

## 4. What NOT to Copy

- **Do NOT copy `tern-t3`'s CLI polling or SQLite scraping**: Polling `t3 thread show` loses streaming, tool output, thinking, interrupts, and interactive prompts; shelling out to `sqlite3` on `~/.t3/userdata/statev2.sqlite` breaks on schema changes and violates our read-only discovery & zero-external-tool posture.
- **Do NOT copy `t3pane`'s vendored `@t3tools/client-runtime` + Effect-TS stack**: Violates `t3-tern`'s core invariant of `@stencil-hq/tern` as the single runtime dependency and increases standalone binary weight/coupling.
- **Do NOT copy `t3pane`'s ANSI cell-grid PTY UI**: `t3-tern`'s native TSP widgets (`<doc>` margin-commentable plans, `<web>` live HTML/MCP Apps, GPU `<picker>` + thinking slider, native Tern left sidebar, native Tern Browser/Notebook/Board integrations) are a major ergonomic advantage inside Tern.
- **Do NOT copy `t3pane`'s direct Tern daemon protobuf client (`daemon.proto` / `SwapLayout`)**: Tern's internal daemon wire protocol is undocumented in both `tern docs` and [docs.stencil.so/tern](https://docs.stencil.so/tern/). `t3-tern` already has a native Luau plugin (`cx.layout:*`) and the documented `tern` CLI; coupling to private protobuf tags would be fragile across Tern releases.

---

## 5. Prioritized Backlog for `t3-tern`

### Tier 1 — Quick Wins (Bug Fixes & Low-Risk Polish)
- [x] **Route `t3-thread://v1|v2` & `t3code://` links** in `plugin/commands.luau` (`parse_t3_thread_url` + `tern.route.link`): percent-unescape IDs (supporting `:` like `mcp:<uuid>`), support Cmd-click → `t3code://threads/<env>/<id>` desktop app deep link (reading `~/.t3/userdata/environment-id`), and fall back to desktop app for unknown environments.
- [x] **Fix OSC 7501 conformance** in `src/ui/tern/ternBlocks.ts` & `src/ui/thread/pane.tsx` (verified against `tern 1.0.1` + `app/tern-acpchat/src/osc.rs`):
  - Emit `\x1b]7501;state=clear\x1b\\` on exit instead of `state=idle`.
  - Emit on root record per pane (and enforce 32-byte `id` segment grammar).
  - Strip C1 controls (`U+0080–U+009F`) and truncate `title`/`msg` on UTF-8 byte boundaries; support Tern's `model` and `tokens` fields.
  - Suppress `done` when the latest run ended `interrupted` or `cancelled`.
- [x] **Prefer `$TERN_EXE`** (with fallback to `"tern"`) in `src/ui/tern/ternBlocks.ts` when invoking Tern CLI commands (verified in `tern docs guides/shell`).
- [x] **Server-timestamp read tracking**: Use `max(latestRunCompletedAt, updatedAt, localNow)` in `src/ui/thread/pane.tsx` (`recordVisitIfNeeded`) to prevent local clock skew bugs.
- [x] **Smarter failed-command prompt & `pane.last` fallback**: In `plugin/commands.luau`, fall back to `cx.session:pane(focused).last` (`line`, `status`, `took_ms`) and prefix failed commands (`status ~= 0`) with `"Why did this fail? Fix it."`.
- [x] **Add adversarial framing & OSC 7501 tests** in `test/ternBlocks.test.ts` and `test/mux.test.ts` (reused buffers, mid-UTF-8 chunk splits, C1/UTF-8 truncation, `state=clear`).

### Tier 2 — Medium-Sized High-Leverage Features
- [x] **Implement `t3-tern acp`**: Zero-dependency streaming ACP v1 server over stdio (`src/acp/jsonrpc.ts`, `src/acp/translate.ts`, `src/acp/server.ts`) backed by `T3Backend` / `MuxT3Client`, supporting incremental text/thought/tool/plan streaming, `session/cancel` → `stopThread`, `session/request_permission` approvals, `session/list|load|resume|fork|close|delete`, Tern's `model`/`thought_level`/`mode`/`runtime`/`project`/`workspace` config chips (with optimistic-flip snap-back), `_session/steering`, and `quota/status`.
- [x] **Tern Editor draft sync + optional `$EDITOR` + Prompt Stash**: Open composer drafts in Tern's native File block (`tern open --split right --wait`, live-synced on save) or optional `$VISUAL`/`$EDITOR` toggle in Thread Prefs (`Alt+E` / `/edit`), plus persistent cross-tab Prompt Stash (`/stash` / `/stashes`, `~/.cache/t3-tern/stashes.json`).
- [x] **Automated live Tern window E2E smoke test**: `scripts/e2e-tern.ts` (`bun run test:e2e:tern`) drives real headless `tern 1.0.1` (`tern serve --control <sock>` + `tern ctl --control <sock>`) against an isolated throwaway mock T3 server (`TERN_CONFIG_DIR`, `TERN_DAEMON_SOCKET`, `T3_URL`, `T3_TOKEN`, `T3_TERN_ENVS_FILE`, `T3_TERN_SOCKET`, `T3_TERN_NO_TOKEN_CACHE=1`), verifying `t3-tern check`, plugin discovery, Scheduled Tasks TSP rendering + live `runNow`/`setEnabled` RPCs, Thread Tab TSP rendering, and optional `--shots DIR` dark/light PNG captures.
- [x] **T3 protocol drift warnings**: Check `orchestrationProtocolVersion` on `/.well-known/t3/environment` (surface in `t3-tern check` & Thread Tab toast) and warn once per session on unknown turn-item types or run statuses (`src/t3/health.ts`).
- [x] **Peer-linked remote subagent opening**: Check saved & peer-linked environments (`syncPeerLinkedEnvironments`) and open delegated `remoteChild` subagent threads in a Tern split from the Agents sheet, work-tape overlay, subagent strip, and turn cards (`src/ui/overlays/subagentViews.tsx`, `src/ui/turn/interactiveItems.tsx`, `src/ui/thread/pane.tsx`).

### Tier 3 — Larger Parity Surfaces & Infrastructure
- [x] **Extend Tern's built-in GitHub PR / Issue / Actions blocks via plugin** (`src/t3/inbox.ts`, `src/daemon/statusStream.ts`, `plugin/chrome.luau`, `plugin/integrations.luau`, `plugin/keymap.json`): expose `prUrls`/`issueUrls`, show live clickable T3 thread statusline links inside Tern's native GitHub blocks, upgrade `<leader> C` on PR/Issue/Actions blocks (open linked thread, PR worktree/review thread, solve-issue worktree thread, fix-CI worktree thread), and add `open_github_block` / `open_linked_thread` commands.
- [x] **Dedicated Scheduled Tasks tab (`t3-tern schedules`)**: Multi-host live subscription (`scheduledTasks.subscribe`), interval/fixed-time/once/webhook display & create/edit (`scheduledTasks.upsert`), enable/pause, run-now, delete, `blockedByPolicy` warning cards, and bound-thread jump (`src/ui/tabs/schedulesTab.tsx`, `<leader> Shift+S`, `t3://schedules`, sidebar footer button).
- [x] **Snooze-wake refresh timers**: Schedule a single wakeup timer for the earliest finite `snoozedUntil` in `src/daemon/mux.ts` and `src/daemon/statusStream.ts` (`computeNextSnoozeWakeDelayMs` in `src/t3/inbox.ts`) so snoozed threads move back to Inbox right when their timer expires.
