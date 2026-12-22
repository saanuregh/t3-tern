# AGENTS.md — t3-tern

Guidance for coding agents working in `/home/sr/projects/personal/t3-tern`.

## Overview & Architecture

`t3-tern` is a native [Tern](https://github.com/stencil-hq/tern) UI and companion Luau plugin for the [T3 Code](https://github.com/pingdotgg/t3code) server, shipped as a standalone Bun 1.5 AOT binary (`dist/t3-tern`).

## Target Versions & Reference Docs

- **Target versions**: T3 Code **`0.1.17`** (Orchestration Protocol v2), Tern **`1.0.1`**, `@stencil-hq/tern` **`^0.2.0`**, Bun **`1.5+`**.
- **Tern plugin, CLI & TSP docs**: Online at [docs.stencil.so/tern](https://docs.stencil.so/tern/), and built into the CLI via `tern docs` (list pages), `tern docs search <words>`, `tern docs <page>`, and `tern <cmd> --help`. Key pages:
  - `protocol/input` — pointer actions (`open`, `copy`, `toggle`, `zoom`, `menu`), key handling
  - `elements/index`, `elements/chrome`, `elements/input`, `elements/data`, `elements/work` — TSP node kinds, `Tone` values (`neutral`, `accent`, `info`, `success`, `warning`, `error`, `pending`, `muted`, `user`), `seg`, `tool`, `rule`, `picker`
  - `guides/views` — surfaces, actions/events, layout transitions
  - `reference/api-window`, `reference/cli`, `scripts/browser` — Luau window APIs (`cx.*`), CLI syntax (`tern split <BLOCK> right|down`, `tern new tab`, `tern browser`), and browser automation
- **Typed API definitions**:
  - Luau plugin types: `plugin/tern.d.luau` (regenerated via `tern plugin types ./plugin`)
  - TSP TypeScript SDK types: `node_modules/@stencil-hq/tern/dist/props.d.ts`, `ui.d.ts`, `nodes.d.ts`

- **`src/t3/`** — Zero-dependency pure-TypeScript T3 Code v2 client:
  - `contracts.ts` — JSON-native wire protocol types & WS method constants
  - `rpcClient.ts` — WebSocket JSON-RPC client (split frames, chunk streams, batched acks, OAuth token exchange)
  - `client.ts` & `backend.ts` — `T3Client` and shared `T3Backend` interface
  - `reducers.ts` & `helpers.ts` — Shell, thread projection, text-delta, and workflow reducers + formatting helpers
  - `inbox.ts` — Multi-host Inbox / Working / Snoozed / Settled projection and provider visuals
  - `discover.ts`, `environments.ts`, `secretStore.ts`, `dbus.ts` — Local runtime discovery, remote pairing/peer sync, OS keyring (`Bun.secrets` + pure-TS Freedesktop Secret Service D-Bus client)
- **`src/daemon/`** — Shared Unix-socket mux daemon (`mux.ts`, `client.ts`, `protocol.ts`, `statusStream.ts`, `debugLog.ts`) sharing one upstream WS per T3 host across tabs, sidebar, and widgets.
- **`src/ui/`** — Tern Surface Protocol (`@stencil-hq/tern`) TSX UI:
  - `keys/` — Single-source-of-truth Thread Tab keymap (`chord.ts`, `threadActions.ts`, `ask.ts`, `dispatch.ts`, `sheets.ts`)
  - `thread/` — Thread tab controller (`pane.tsx`, `paneAskAndPalette.ts`, `state.ts`, `render.tsx`, `composer.tsx`, `overlays.tsx`, `keys.ts`, `actions.ts`, `workspaceSheets.ts`, `search.ts`, `assets.ts`, `commandOutput.ts`, `helpers.tsx`, `itemCallbacks.ts`)
  - `turn/` — Turn-item renderers (`renderTurnItem.tsx`, `interactiveItems.tsx`, `dynamicTool.tsx`, `media.tsx`, `cache.ts`, `stacktrace.ts`)
  - `composer/` — Draft editor, persistence, mentions, OSC 5522 paste, native file picker, model/effort controls, activity HUD
  - `overlays/` — Modals, sheets, diff viewer, preferences, subagent views
  - `tabs/` — Dedicated `workflowsTab.tsx`, `limitsTab.tsx`, and shared `tabHarness.tsx`
  - `tern/` — Tern block spawning & TSP prop helpers
- **`plugin/`** — Strict Luau Tern companion plugin (`window.luau`, `keymap.luau`, `keymap.json`, `commands.luau`, `chrome.luau`, `integrations.luau`, `types.luau`, `inbox_panel.luau`, `chrome.css`, `inbox_panel.css`, `icons/`, `plugin.toml`, `.luaurc`).
- **`test/`** — Bun unit test suite (`bun test ./test/`).
- **`.github/workflows/`** — `ci.yml` (check + 4-platform binary builds) and `release.yml` (tagged releases + `SHA256SUMS.txt`).

## Core Invariants

1. **Single runtime dependency**: `@stencil-hq/tern` is the only runtime dependency in `package.json`. Keep `src/t3/` and `src/t3/dbus.ts` dependency-free (do not add Effect, `@t3tools/contracts`, or native bindings). `src/t3/dbus.ts` is required on Linux hosts without `secret-tool` / `zenity` / `kdialog`.
2. **Read-only T3 discovery & safe tests**: Never write to `~/.t3/userdata` and never write test secrets into the user's real OS keyring / KeePassXC.
3. **File hygiene**: Keep source files modular (aim ≤ ~1,000 lines). Never commit `dist/`, `node_modules/`, or generated `plugin/tern.d.luau`.
4. **Never kill processes by pattern**: Use `t3-tern daemon restart` / `stop` or specific PIDs, never `pkill -f`.

## Commands

Uses Bun 1.5's built-in bundler, test runner, formatter, and linter:

```sh
bun run fmt              # format src/ and test/
bun run fmt:check        # verify formatting
bun run check            # tsc --noEmit + luau-lsp analyze + bun lint + bun test
bun run build:standalone # build standalone native binary -> dist/t3-tern
bun run build            # build compact Bun AOT program -> dist/t3-tern.aot
t3-tern daemon restart   # restart shared mux daemon after binary rebuild
t3-tern check            # end-to-end health check against live T3 server
tern plugin reload t3code
```

`scripts/check-luau.sh` regenerates `plugin/tern.d.luau` via `tern plugin types ./plugin` and runs `luau-lsp analyze` (falling back to `nix run nixpkgs#luau-lsp` when not on `PATH`).

## Tern Surface Protocol & Luau Plugin Rules

- **Strict Luau API names** (verified against `plugin/tern.d.luau`):
  - `cx.session:panes()` (not `:list()`), `PaneInfo.pane` / `StatusPaneInfo.pane` (not `.id`), `cx.session:focused(): number?` (returns a pane ID, not a table).
  - `CommandDef.group` (not `.category`); `cx:toast("warning", ...)` (not `"warn"`).
  - `BlockSelection` has no `.path` — resolve via `cx.session:pane(sel.pane)`.
- **Restricted `sidebar.panel` (`plugin/inbox_panel.luau`)**:
  - `tern.kit.view()` scopes element keys as `parent.key .. "/" .. key`. Always declare `motion` and `swipe` as `kit.el` props and pass the returned node's `.key` to `ui.shortcut` / `ui.focus` (never raw unscoped keys).
  - `kit.el` `icon` only accepts Tern's base UI icons, not `provider:*` — render provider brand logos via inline `svg` (`PROVIDER_SVGS`).
  - Keep card context menus in-DOM rather than calling `ui.menu` inside `sidebar.panel` (avoids Tern's main-thread freeze).
- **TSP `<tool>`, `<rule>` & link elements**:
  - Keep `<tool>` header `target` single-line (`compactSingleLineTarget`, ≤ 72 chars). Move long or multiline shell commands into `<code key="cmd" lang="bash">` inside the `<tool>` body and omit the `command` TSP prop when doing so (Tern wraps expanded `command`/`target` headers across multiple lines).
  - Prefer `<rule variant="line">` for transcript lifecycle markers (checkpoints, compaction, handoffs, notices) — avoid wrapping important notices in `variant="note"` + `{ chatPart: "notice" }`, which `omp` chat reader visually suppresses.
  - Prefer native `href={url}` + `actions={{ click: "open", menu: ["open", "copy"] }}` on clickable link nodes (like footer `<seg>`s) so Tern routes links per the user's `Settings › General › Links` preference without spawning subprocesses. When spawning Tern CLI commands imperatively, always pass a `<BLOCK>` target to `tern split <BLOCK> right|down`, use `tern new tab` (not `tern tab new`), and pass numeric `owner` to `tern browser`.
- **Keymap single source of truth & conflict checks**:
  - Global plugin chords live solely in `plugin/keymap.json` (loaded by `plugin/keymap.luau`, `t3-tern keys`, and `test/keymap.test.ts`). Never hardcode `keys = { ... }` or call `tern.bind(...)` in other `plugin/*.luau` files. Note: Tern 1.0.1 reserves `alt+t` (`disasm.search_text`), `alt+k` (`lsp_hover`), and `alt+i` (`disasm.search_immediate`) on PC; re-dump real presets with `bun scripts/dump-tern-keymap.ts` when targeting a new Tern release.
  - Thread Tab chords and `/` slash commands live solely in `src/ui/keys/threadActions.ts`, with exhaustive modal handlers in `src/ui/keys/sheets.ts`. Never shadow readline editing keys (`Ctrl+A/E/U/W/Z`, `Alt+B/F/D`) or Tern-swallowed keys (`Ctrl+G`, `Ctrl+,`, `Ctrl+0`, `Alt+1..9`).
- **Non-Tern CLI output**: Guard `@stencil-hq/tern`'s `print()` behind `isTernTty()` in `src/cli.tsx` so non-Tern PTYs never receive raw `tsp;q;...` APC probes.

## UI Verification

For visual changes, verify rendered dark and light themes via `tern shot` with an isolated throwaway mock T3 server (`T3_URL`, `T3_TOKEN`, `T3_TERN_ENVS_FILE`, `T3_TERN_SOCKET`, `T3_TERN_NO_TOKEN_CACHE=1`) so real user threads/hostnames are never exposed in screenshots. Keep scratch capture scripts outside the repository.
