# T3 Code Tern Companion Plugin

Integrates T3 Code (`0.1.17`) into [Tern](https://docs.stencil.so/tern/)'s native chrome with a **keyboard-first Thread-as-Tabs** workflow, organized into typed Luau modules (`window.luau`, `keymap.luau`, `keymap.json`, `commands.luau`, `chrome.luau`, `integrations.luau`, `types.luau`) plus the restricted sidebar UI (`inbox_panel.luau`).

- **Keyboard-First Global Keymap** (single source of truth in `plugin/keymap.json`; verified conflict-free against Tern 1.0.1 across all 5 PC presets; run `t3-tern keys` for the full table):
  - **6 Direct Chords**: `Alt Alt` (**Unified T3 Hub**: Needs you → Recent → Inbox → Working → Commands with live keys → Snoozed → Settled), `Alt+J` (next thread needing you), `Alt+[` / `Alt+]` (prev/next sidebar thread in exact badge order), `Alt+-` / `Alt+=` (back/forward in recent history).
  - **Interactive Which-Key Leader Overlay (`Alt+Space`, then 1 unshifted key; held-`Alt` also works)**:
    - Pressing `Alt+Space` from any Tern pane opens a native theme-matched Which-Key popup showing the active thread context, grouped single-key commands, and live `1`–`9` thread jump chips (press any key or click a row to execute and dismiss; `Esc` cancels; pressing `Alt+Space` again or `Space` opens the full T3 Hub).
    - *Desktop note*: On GNOME, KDE, or Windows where the OS claims `Alt+Space`, press `Alt Alt` → **Change T3 Leader Key…** (or `Alt+Space ,`) to switch live to `Alt+;`, `Alt+X`, or any free custom chord (validated against Tern's active keymap before applying, persisted in `tern.kv`). Note: Tern 1.0.1 binds `alt+t` on PC (`disasm.search_text`), so `Alt+T` is not offered.
    - **Find**: `Space` Hub · `?` Commands & keybinds · `1`–`9` sidebar thread · `Tab` thread picker tab
    - **Triage**: `A` answer pending request (request-id verified; shows command) · `D` done (settle & next) · `S` settle · `Z` snooze (1h/4h/24h/∞/unsnooze) · `P` pin · `U` read/unread · `I` continuous triage loop · `Backspace` undo last triage (shared with Thread Tabs via the mux daemon)
    - **Thread**: `N` new draft · `O` open in split · `R` rename · `F` fork · `X` stop run (confirms if unfocused) · `Shift+A` archive (always confirms)
    - **Views & Send**: `W` Workflows · `L` Limits · `G` Git block · `V` Review changes · `T` Worktree shell · `K` Kanban board · `C` smart send context (selection → browser → notebook → terminal) · `E` pick browser element
    - **Layout & Setup**: `B` toggle sidebar · `[` `]` `=` sidebar width · `M` float/dock PiP · `Q` park settled tabs · `H` connect remote host · `,` change leader
  - **Startup Self-Check**: Checks registered bindings against `cx.actions:keys()` on startup (and via **Check T3 Keybinds** in the Hub) and warns if a future Tern update shadows a chord. Every command is also individually customizable in Tern `Settings › Keyboard`.
- **Persistent T3 Code Inbox Sidebar**: Auto-mounted in Tern's left sidebar (works with horizontal tabs on top and aligns with Tern's Files pane at any UI font size). Drag the right edge to resize (`200px–480px`, double-click to reset, persisted in `tern.kv`), toggle **Group by project**, swipe cards left/right to settle or pin, or collapse via click or `Alt+Space B`.
  - Sidebar `1`–`9` badges share the exact window-computed jump order with `Alt+Space 1–9` and `Alt+[`/`]`.
  - You never need to click or focus the sidebar from the keyboard — `Alt Alt` and leader triage commands cover every sidebar action. (When Search is focused: type to filter, `↑`/`↓` or `Ctrl+J`/`K` move, `Enter` open, `Ctrl+S` settle, `Esc` clear.)
  - **Multi-host Inbox**: Automatically unifies threads from your local T3 Code server plus all paired/peer-linked remote hosts, with a host filter chip strip (click an offline chip to retry immediately), remote host badges, and automatic backoff reconnection.
- **Native Footer Widgets, Notifications & Link Routing**:
  - `t3code/t3` and `t3code/limits` widgets plus automatic `tern.chrome.status` segments.
  - Automatic tab color badges (`orange` = needs approval/input, `green` = unseen done) and OS notifications when backgrounded.
  - Routes `t3://thread/...`, `conversation://...`, `t3://workflows`, and `t3://limits` links anywhere in Tern straight to the corresponding tab.
- **Files Pane Button & Carly Integration**: Click the sparkle button in Tern's Files pane to send selected file paths to your active thread, and use Carly exports (`plugins.t3code.*`).

## Install / Link

The one-line installer downloads the standalone `t3-tern` binary and links this plugin automatically:

```sh
curl -fsSL https://raw.githubusercontent.com/saanuregh/t3-tern/main/scripts/install.sh | sh
```

Or link the plugin manually after installing the `t3-tern` binary (or from a source checkout):

```sh
tern plugin link ./plugin
```

The plugin resolves `T3_TERN_BIN` → repo `dist/t3-tern` → `~/.local/bin/t3-tern` → `t3-tern` on `PATH` automatically.
