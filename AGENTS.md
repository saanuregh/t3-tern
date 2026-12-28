# AGENTS.md — t3-tern

Native [Tern](https://github.com/stencil-hq/tern) UI and Luau plugin for [T3 Code](https://github.com/pingdotgg/t3code), shipped as a Bun 1.5 AOT binary (`dist/t3-tern`).

- **Targets**: T3 Code `0.1.17` (Orchestration v2), Tern `1.0.3`, `@stencil-hq/tern ^1.0.3`, Bun `1.5+`.
- **Refs**: `tern docs` (`search <words>`, `<page>`), `plugin/tern.d.luau` (`tern plugin types ./plugin`), `node_modules/@stencil-hq/tern/dist/props.d.ts`.

## Invariants

1. **Single runtime dependency**: `@stencil-hq/tern` only. Keep `src/t3/` (incl. `dbus.ts`) dependency-free.
2. **Read-only discovery & safe tests**: Never write to `~/.t3/userdata` or real OS keyrings.
3. **File hygiene**: Aim ≤ ~1,000 lines/file. Never commit `dist/`, `node_modules/`, or `plugin/tern.d.luau`.
4. **No pattern kills**: Use `t3-tern daemon restart|stop` or specific PIDs, never `pkill -f`.

## Commands

```sh
bun run fmt && bun run check
bun run build:standalone && bun run build
t3-tern daemon restart
tern plugin reload t3code
```

## Tern & Luau Gotchas

- **Luau API**: `cx.session:panes()` (not `:list()`), `PaneInfo.pane` (not `.id`), `cx.session:focused(): number?`, `CommandDef.group`, `cx:toast("warning", ...)`, resolve `BlockSelection` via `cx.session:pane(sel.pane)`.
- **`sidebar.panel` (`plugin/inbox_panel.luau`)**: `tern.kit.view()` scopes keys as `parent.key .. "/" .. key` — declare `motion`/`swipe` on `kit.el` and pass `.key` to `ui.shortcut`/`ui.focus`. Render provider logos via Tern's built-in hyphenated `provider-<id>` icon names (`NATIVE_PROVIDER_ICONS` — colon aliases like `provider:anthropic` fault in `ui.icon`); never inline custom `PROVIDER_SVGS`. Because Tern renders `provider-*` icons as `<img>` inside `sidebar.panel`, always size `.t3p-prov-ico img` alongside `.t3p-prov-ico svg` in `plugin/inbox_panel.css`. Keep card context menus in-DOM (no `ui.menu` in `sidebar.panel`).
- **TSP nodes**: Keep `<tool>` `target` single-line (`compactSingleLineTarget`, ≤ 72 chars); put multiline shell commands in `<code lang="bash">` and omit `command`. A collapsed `<tool>` with `preview` opens without an `onToggle`, so omit `preview` while its body still has to be fetched (`itemDetails.ts`). Prefer `<rule variant="line">` over `variant="note"`. Use native `href` + `actions={{ click: "open", menu: ["open", "copy"] }}` for links. CLI: `tern split <BLOCK> right|down`, `tern new tab`, numeric `owner` for `tern browser`.
- **Keymaps**: Global chords live solely in `plugin/keymap.json`; thread chords/`/` commands in `src/ui/keys/threadActions.ts` + `sheets.ts`. Tern 1.0.3 reserves `alt+t`/`k`/`i` on PC (`bun scripts/dump-tern-keymap.ts`); never shadow readline (`Ctrl+A/E/U/W/Z`, `Alt+B/F/D`) or `Ctrl+G`, `Ctrl+,`, `Ctrl+0`, `Alt+1..9`.
- **Non-Tern PTYs**: Guard `print()` behind `isTernTty()` in `src/cli.tsx`.
- **UI verification**: Capture dark & light themes via `tern shot` through `scripts/ternHarness.ts` (`withTernHarness`), which isolates a headless Tern and a mock T3 server; never drive Tern without that isolation, because the sidebar's `status-stream` ignores `T3_URL` and finds the real server. When the visible UI changes, run `bun run screenshot` and check both README images; edit `scripts/screenshotDemo.ts` (made-up data only) to change what they show. Keep one-off scratch scripts outside the repo.
