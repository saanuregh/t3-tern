# T3 Code Tern Companion Plugin

Integrates T3 Code into Tern's native chrome with a **Thread-as-Tabs** workflow, organized into typed Luau modules (`window.luau`, `commands.luau`, `chrome.luau`, `integrations.luau`, `types.luau`) plus the restricted sidebar UI (`inbox_panel.luau`).

- **Persistent T3 Code Inbox Sidebar**: Auto-mounted in Tern's left sidebar (works with horizontal tabs on top and aligns with Tern's Files pane at any UI font size). Drag the right edge to resize (`200px–480px`, double-click to reset, persisted in `tern.kv`), click the folder icon to **Group by project**, or collapse it to a single corner toggle button (`Alt+Shift+B`).
  - Click any thread to focus its existing Tern tab or open a dedicated pinned thread tab (and automatically mark it visited).
  - Double-click or right-click → **Open in split** to view two threads side-by-side.
  - Swipe left/right on Inbox or Working cards (`ui.swipe`) to settle or pin, with FLIP spring transitions (`ui.motion`).
  - Right-click any thread for an in-panel context menu: **Pin / Unpin**, **Rename…**, **Fork thread**, **Mark unread**, **Settle / Move to Inbox**, **Snooze 1h / ∞**, **Unsnooze**, **Stop**, and **Archive…** (with inline confirmation).
  - Visible Inbox + Working cards show `1`–`9` jump badges (`Alt+Shift+1..9`) and a `pen` icon when an unsent draft is saved.
  - Full keyboard navigation (registered via `ui.shortcut` for Tern's Command Palette & Keymap): `↑`/`↓` (`j`/`k`), `Enter` (open), `e` (settle), `s` (snooze), `p` (pin), `r` (rename), `/` (search), `Esc` (clear search / close menu).
  - **Multi-host Inbox**: Automatically unifies threads from your local T3 Code server plus all paired/peer-linked remote hosts, with a host filter chip strip (click an offline chip to retry immediately), remote host badges, and automatic backoff reconnection.
  - Footer icon strip opens **Workflows** (multi-host), **Limits & Usage** (multi-host), **Git block** (local or SSH remote), **Review changes**, **Worktree shell** (local or SSH remote), and **Connect Remote Host…**, plus quick settle/snooze.
- **Native Footer Widgets & Status Segments** (backed by a single shared `status-stream` process):
  - `t3code/t3`: Live environment status, active/running/needs-you counts, and quick thread hover card.
  - `t3code/limits`: Live provider quota remaining with interactive hover-card meters and refresh action.
  - **Automatic status bar segments** (`tern.chrome.status`): Shows the focused T3 thread's model, branch, and running/approval state with zero manual setup.
- **Native Notifications, Tab Colors & Link Routing**:
  - Automatic tab color badges (`orange` = needs approval/input, `green` = unseen done) and OS notifications when backgrounded.
  - Routes `t3://thread/...`, `conversation://...`, `t3://workflows`, and `t3://limits` links anywhere in Tern straight to the corresponding tab.
- **Command Palette & Keybinds**:
  - **Navigation**: `Alt+Shift+1..9` (direct jump), `Alt+[` / `Alt+]` (prev/next sidebar thread), `Alt+-` / `Alt+=` (recent thread history), `Alt+Shift+P` (Quick Switch picker), `Alt+Shift+B` (toggle sidebar), `Widen / Narrow / Reset T3 Code Sidebar`.
  - **Inbox Zero Triage & Approvals**: `Alt+Shift+A` (Approve / Deny pending T3 request from any Tern tab), `Alt+Shift+J` (jump to next waiting/unread thread), `Alt+Shift+D` (settle & jump to next), `Alt+Shift+S` (settle/unsettle), `Alt+Shift+Y` (pin/unpin), `Alt+Shift+U` (toggle read/unread), `Park Settled T3 Code Tabs`, `Float / Dock Active T3 Thread`.
  - **Tern Surface Bridges**: `Start T3 Thread from Board Card…` (`cx.board`), `Send Browser Snapshot to Active T3 Thread` (`cx.browser`), `Pick Browser Element for Active T3 Thread` (`cx.browser` pick), `Send Notebook Cell / Error to Active T3 Thread` (`cx.notebook`), `Alt+Shift+E` (send last terminal output), `Send Selection to Active T3 Thread`.
  - **Threads & Tools**: `Alt+Shift+N` (pick project → Draft Thread tab), `Alt+Shift+T` (open thread tab), `Alt+Shift+K` (open thread in split), `Rename Active T3 Thread…`, `Fork Active T3 Thread`, `Connect Remote T3 Code Host…`, `Sync Linked Peer Environments`, `Open Active Thread Worktree Shell`, `Review Active Thread Changes`, `Open Git Block`, `Open Project Board`, and `Open Whiteboard Canvas`.
- **Files Pane Button**: Click the sparkle button in Tern's Files pane to send selected file path references to your active T3 thread.
- **Carly Integration**: Exposes live T3 Code thread context plus `plugins.t3code.threads()`, `open_thread(id)`, `send_to_thread(id, text)`, `start_thread(project_id?, prompt?, workspace_mode?)`, `approve_request(id, decision?)`, `settle_thread(id, settled?)`, and `sync_peers()`.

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
