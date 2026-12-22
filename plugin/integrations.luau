--!strict
-- Deeper bidirectional Tern <-> T3 Code integrations:
--   * Approve/deny pending T3 approvals from any Tern tab (`approve_pending`)
--   * Board card -> T3 Code worktree thread (`board_card_to_thread`)
--   * Tern Browser snapshot & element picker -> T3 thread (`send_browser_to_thread`, `pick_browser_element_to_thread`)
--   * Jupyter Notebook cell / traceback -> T3 thread (`send_notebook_to_thread`)
--   * Layout helpers: park settled T3 tabs, float/dock active T3 thread, sidebar width commands

local types = require("./types")
type PluginApi = types.PluginApi

local M = {}

local function trim_text(text: string, max_len: number): string
	if #text <= max_len then
		return text
	end
	return string.sub(text, 1, max_len) .. "\n…(truncated)"
end

local function list_pending_approval_threads(api: PluginApi): { any }
	local out: { any } = {}
	for _, t in ipairs(api.all_listed_threads()) do
		if t.statusBadge == "approval" or t.needsYou == true then
			table.insert(out, t)
		end
	end
	return out
end

local function send_to_thread(api: PluginApi, tid: string, text: string, ok_msg: string)
	local meta = api.find_thread_meta(tid)
	api.send_stream_cmd({
		cmd = "send",
		threadId = tid,
		environmentId = if meta then api.thread_env_id(meta) else nil,
		text = text,
		successMessage = ok_msg,
	})
end

local function find_browser_panes(cx: any): { any }
	local out: { any } = {}
	local ok, panes = pcall(function()
		return cx.session:panes()
	end)
	if not ok or type(panes) ~= "table" then
		return out
	end
	for _, p in ipairs(panes) do
		if type(p) == "table" and p.kind == "browser" then
			table.insert(out, p)
		end
	end
	return out
end

function M.register(api: PluginApi)
	-- 1. Approve / deny pending T3 approval requests without switching tabs
	tern.command({
		id = "approve_pending",
		title = "Approve / Deny Pending T3 Request…",
		description = "Respond to a pending T3 Code approval prompt from any Tern tab",
		icon = "check",
		group = "T3 Code",
		run = function(cx: any)
			local pending = list_pending_approval_threads(api)
			if #pending == 0 then
				cx:toast("info", "T3 Code", "No pending approval requests")
				return
			end

			local function ask_decision(target: any, cur_cx: any)
				cur_cx:pick({
					title = "Approve request · " .. tostring(target.title or target.id),
					placeholder = "Choose decision…",
					icon = "check",
					items = {
						{
							label = "Allow once",
							detail = "Accept this single tool/command request",
							icon = "check",
							decision = "accept",
						},
						{
							label = "Allow for session",
							detail = "Approve similar requests for the rest of this session",
							icon = "sparkle",
							decision = "acceptForSession",
						},
						{
							label = "Deny",
							detail = "Decline this request",
							icon = "x",
							decision = "decline",
						},
						{
							label = "Open thread tab instead",
							detail = "Inspect full request context in T3 Code",
							icon = "sidebar",
							decision = "open",
						},
					},
				}):next(function(choice: any, _err: any, c2: any)
					if type(choice) ~= "table" then
						return
					end
					if choice.decision == "open" then
						api.open_thread_from_meta(c2, target)
						return
					end
					local sent = api.send_stream_cmd({
						cmd = "approve",
						threadId = target.id,
						environmentId = api.thread_env_id(target),
						decision = choice.decision,
					})
					if not sent and c2 then
						c2:toast("error", "T3 Code", "Status stream offline — open thread to approve")
					end
				end)
			end

			if #pending == 1 then
				ask_decision(pending[1], cx)
				return
			end

			local items: { any } = {}
			for _, t in ipairs(pending) do
				table.insert(items, {
					label = tostring(t.title or t.id),
					detail = string.format("%s · %s", tostring(t.project or "No project"), tostring(t.statusBadgeLabel or "Needs you")),
					icon = "alert",
					thread = t,
				})
			end
			cx:pick({
				title = "Select T3 thread needing approval",
				placeholder = "Filter threads…",
				icon = "alert",
				items = items,
			}):next(function(picked: any, _err: any, c2: any)
				if type(picked) == "table" and picked.thread then
					ask_decision(picked.thread, c2)
				end
			end)
		end,
	})
	pcall(tern.bind, "alt+shift+a", "plugin.t3code.approve_pending")

	-- 2. Board Card -> Start T3 Code Worktree Thread (`cx.board`)
	tern.command({
		id = "board_card_to_thread",
		title = "Start T3 Thread from Board Card…",
		description = "Pick a card from a Tern Markdown task board and launch a T3 worktree thread for it",
		icon = "check",
		group = "T3 Code",
		run = function(cx: any)
			if not cx.board or not cx.board.boards then
				cx:toast("warning", "T3 Code", "Board capability is not available in this window")
				return
			end
			local ok_boards, boards_await = pcall(function()
				return cx.board:boards()
			end)
			if not ok_boards or not boards_await then
				cx:toast("warning", "T3 Code", "Could not list project boards")
				return
			end
			boards_await:next(function(boards: any, err: any, c1: any)
				if err or type(boards) ~= "table" or #boards == 0 then
					if c1 then
						c1:toast("info", "T3 Code", "No Markdown task boards found in open workspaces")
					end
					return
				end
				local board_path = boards[1].path
				local ok_read, snap_await = pcall(function()
					return c1.board:read(board_path, { rows = 100 })
				end)
				if not ok_read or not snap_await then
					c1:toast("warning", "T3 Code", "Failed to read board " .. tostring(board_path))
					return
				end
				snap_await:next(function(snap: any, rerr: any, c2: any)
					if rerr or type(snap) ~= "table" then
						if c2 then
							c2:toast("error", "T3 Code", "Failed to parse board: " .. tostring(rerr or ""))
						end
						return
					end
					local card_items: { any } = {}
					local lanes = if type(snap.lanes) == "table" then snap.lanes else {}
					for _, lane in ipairs(lanes) do
						local lane_title = tostring(lane.title or "Backlog")
						local cards = if type(lane.cards) == "table" then lane.cards else {}
						for _, card in ipairs(cards) do
							if not card.done then
								table.insert(card_items, {
									label = tostring(card.title or "Untitled card"),
									detail = lane_title,
									group = lane_title,
									icon = "check",
									card = card,
									lane = lane_title,
								})
							end
						end
					end
					if #card_items == 0 then
						c2:toast("info", "T3 Code", "No open cards in " .. tostring(board_path))
						return
					end
					c2:pick({
						title = "Start T3 Worktree Thread from Board Card",
						placeholder = "Filter board cards…",
						icon = "sparkle",
						items = card_items,
					}):next(function(picked: any, _perr: any, c3: any)
						if type(picked) ~= "table" or not picked.card then
							return
						end
						local card = picked.card
						local lines: { string } = {
							"Work on board task: **" .. tostring(card.title or "") .. "** (lane: " .. tostring(picked.lane) .. ", board: `" .. tostring(board_path) .. "`)",
						}
						if type(card.notes) == "string" and card.notes ~= "" then
							table.insert(lines, "\nNotes:\n" .. trim_text(card.notes, 2000))
						end
						if type(card.subtasks) == "table" and #card.subtasks > 0 then
							table.insert(lines, "\nSubtasks:")
							for _, st in ipairs(card.subtasks) do
								local mark = if st.done then "[x] " else "[ ] "
								table.insert(lines, "- " .. mark .. tostring(st.text or st.title or ""))
							end
						end
						local active_tid = api.find_active_thread_id(c3)
						local active_meta = if active_tid then api.find_thread_meta(active_tid) else nil
						local sent = api.send_stream_cmd({
							cmd = "new_thread",
							projectId = if active_meta then active_meta.projectId else nil,
							environmentId = if active_meta then api.thread_env_id(active_meta) else nil,
							workspaceMode = "worktree",
							prompt = table.concat(lines, "\n"),
						})
						if sent then
							c3:toast("info", "T3 Code", "Starting worktree thread for card…")
						else
							c3:toast("error", "T3 Code", "Status stream offline")
						end
					end)
				end)
			end)
		end,
	})

	-- 3. Send Tern Browser snapshot -> Active T3 Thread (`cx.browser`)
	tern.command({
		id = "send_browser_to_thread",
		title = "Send Browser Snapshot to Active T3 Thread",
		description = "Capture the active Tern Browser page URL and DOM snapshot and send to T3 Code",
		icon = "globe",
		group = "T3 Code",
		run = function(cx: any)
			local tid = api.find_active_thread_id(cx)
			if not tid then
				cx:toast("warning", "T3 Code", "No active T3 Code thread")
				return
			end
			if not cx.browser or not cx.browser.call then
				cx:toast("warning", "T3 Code", "Browser capability is not available")
				return
			end
			local bpanes = find_browser_panes(cx)
			local target_block = if #bpanes > 0 then bpanes[1].pane else nil
			local ok_call, aw = pcall(function()
				return cx.browser:call({ op = "snapshot", block = target_block })
			end)
			if not ok_call or not aw then
				cx:toast("warning", "T3 Code", "No open Tern Browser block found")
				return
			end
			aw:next(function(res: any, err: any, c2: any)
				if err or type(res) ~= "table" or res.error then
					if c2 then
						c2:toast("warning", "T3 Code", tostring(res and res.error or err or "No browser snapshot available"))
					end
					return
				end
				local url = tostring(res.url or "")
				local title = tostring(res.title or "Tern Browser")
				local snap_text = if type(res.snapshot) == "string"
					then res.snapshot
					elseif type(res.text) == "string" then res.text
					else tern.json.encode(res)
				local payload = string.format(
					"Browser page context from Tern Browser:\n- Title: %s\n- URL: %s\n\n```text\n%s\n```",
					title,
					url,
					trim_text(snap_text, 6000)
				)
				send_to_thread(api, tid, payload, "Sent browser snapshot to T3 thread")
			end)
		end,
	})

	-- 4. Pick an element in Tern Browser -> Active T3 Thread (`cx.browser:call({ op = "pick" })`)
	tern.command({
		id = "pick_browser_element_to_thread",
		title = "Pick Browser Element for Active T3 Thread",
		description = "Click an element in Tern Browser and send its selector, text, and box to T3 Code",
		icon = "globe",
		group = "T3 Code",
		run = function(cx: any)
			local tid = api.find_active_thread_id(cx)
			if not tid then
				cx:toast("warning", "T3 Code", "No active T3 Code thread")
				return
			end
			if not cx.browser or not cx.browser.call then
				cx:toast("warning", "T3 Code", "Browser capability is not available")
				return
			end
			local bpanes = find_browser_panes(cx)
			if #bpanes == 0 then
				cx:toast("info", "T3 Code", "Open a Tern Browser block first")
				return
			end
			cx:toast("info", "T3 Code", "Click an element in Tern Browser (Esc cancels)…")
			cx.browser:call({ op = "pick", block = bpanes[1].pane }):next(function(res: any, err: any, c2: any)
				if err or type(res) ~= "table" or res.cancelled or not res.picked then
					return
				end
				local p = res.picked
				local payload = string.format(
					"Picked UI element from Tern Browser (%s):\n- Tag: `<%s>` (role: `%s`)\n- Selector: `%s`\n- Text: %s",
					tostring(res.url or ""),
					tostring(p.tag or ""),
					tostring(p.role or ""),
					tostring(p.selector or ""),
					trim_text(tostring(p.text or p.name or ""), 400)
				)
				send_to_thread(api, tid, payload, "Sent picked browser element to T3 thread")
			end)
		end,
	})

	-- 5. Send focused Notebook cell / traceback -> Active T3 Thread (`cx.notebook`)
	tern.command({
		id = "send_notebook_to_thread",
		title = "Send Notebook Cell / Error to Active T3 Thread",
		description = "Read cells and error tracebacks from the focused Tern Notebook and send to T3 Code",
		icon = "terminal",
		group = "T3 Code",
		run = function(cx: any)
			local tid = api.find_active_thread_id(cx)
			if not tid then
				cx:toast("warning", "T3 Code", "No active T3 Code thread")
				return
			end
			local focused_id = cx.session:focused()
			if type(focused_id) ~= "number" or not cx.notebook or not cx.notebook.cells then
				cx:toast("warning", "T3 Code", "Focus a Tern Notebook pane first")
				return
			end
			local ok_cells, cells = pcall(function()
				return cx.notebook:cells(focused_id)
			end)
			if not ok_cells or type(cells) ~= "table" or #cells == 0 then
				cx:toast("warning", "T3 Code", "Focused pane is not a loaded notebook")
				return
			end
			local ok_info, pane_info = pcall(function()
				return cx.session:pane(focused_id)
			end)
			local nb_title = if ok_info and type(pane_info) == "table" and type(pane_info.title) == "string"
				then pane_info.title
				else "notebook"
			-- Prefer the last cell with an error output, else the last code cell
			local target_cell = cells[#cells]
			local error_text = ""
			for i = #cells, 1, -1 do
				local cell = cells[i]
				if type(cell.outputs) == "table" then
					for _, out in ipairs(cell.outputs) do
						if type(out) == "table" and out.type == "error" then
							target_cell = cell
							local tb = if type(out.traceback) == "table"
								then table.concat(out.traceback, "\n")
								else ""
							error_text = string.format("%s: %s\n%s", tostring(out.ename or "Error"), tostring(out.evalue or ""), tb)
							break
						end
					end
					if error_text ~= "" then
						break
					end
				end
			end
			local parts: { string } = {
				"Notebook cell from Tern (`" .. nb_title .. "`):",
				"```python\n" .. trim_text(tostring(target_cell.source or ""), 3500) .. "\n```",
			}
			if error_text ~= "" then
				table.insert(parts, "Traceback:\n```text\n" .. trim_text(error_text, 2500) .. "\n```")
			end
			send_to_thread(api, tid, table.concat(parts, "\n\n"), "Sent notebook cell to T3 thread")
		end,
	})

	-- 6. Park all settled T3 thread tabs to declutter the tab bar (`cx.layout:park`)
	tern.command({
		id = "park_settled_tabs",
		title = "Park Settled T3 Code Tabs",
		description = "Park open tabs whose T3 Code thread is settled into Tern's session deck",
		icon = "inbox",
		group = "T3 Code",
		run = function(cx: any)
			local ok, panes = pcall(function()
				return cx.session:panes()
			end)
			if not ok or type(panes) ~= "table" then
				return
			end
			local parked = 0
			for _, p in ipairs(panes) do
				local pid = if type(p) == "table" then p.pane else nil
				if type(pid) == "number" then
					local tid = api.get_thread_for_pane(pid)
					if tid then
						local meta = api.find_thread_meta(tid)
						if meta and meta.settled == true then
							local pok = pcall(function()
								cx.layout:park(pid)
							end)
							if pok then
								parked += 1
							end
						end
					end
				end
			end
			if parked > 0 then
				cx:toast("info", "T3 Code", string.format("Parked %d settled tab%s", parked, if parked == 1 then "" else "s"))
			else
				cx:toast("info", "T3 Code", "No open settled T3 tabs to park")
			end
		end,
	})

	-- 7. Float / Dock active T3 thread pane as PiP over code (`cx.layout:float` / `dock`)
	tern.command({
		id = "float_thread",
		title = "Float / Dock Active T3 Thread",
		description = "Toggle PiP floating overlay for the focused T3 Code thread pane",
		icon = "sidebar",
		group = "T3 Code",
		run = function(cx: any)
			local focused_id = cx.session:focused()
			if type(focused_id) ~= "number" then
				return
			end
			local ok_info, pane_info = pcall(function()
				return cx.session:pane(focused_id)
			end)
			local is_floating = ok_info and type(pane_info) == "table" and pane_info.floating == true
			if is_floating then
				pcall(function()
					cx.layout:dock(focused_id)
				end)
			else
				pcall(function()
					cx.layout:float(focused_id, nil, "br")
				end)
			end
		end,
	})

	-- 8. Sidebar width commands (complements right-edge drag handle)
	local width_cmds: { { id: string, title: string, desc: string, delta: number? } } = {
		{ id = "widen_sidebar", title = "Widen T3 Code Sidebar", desc = "Increase the persistent T3 Code sidebar width by 24px", delta = 24 },
		{ id = "narrow_sidebar", title = "Narrow T3 Code Sidebar", desc = "Decrease the persistent T3 Code sidebar width by 24px", delta = -24 },
		{ id = "reset_sidebar_width", title = "Reset T3 Code Sidebar Width", desc = "Reset the persistent T3 Code sidebar width to 272px", delta = nil },
	}
	for _, spec in ipairs(width_cmds) do
		tern.command({
			id = spec.id,
			title = spec.title,
			description = spec.desc,
			icon = "sidebar",
			group = "T3 Code",
			run = function(cx: any)
				local w = api.adjust_sidebar_width(spec.delta)
				local msg = if spec.delta == nil then string.format("Sidebar width reset (%dpx)", w) else string.format("Sidebar width: %dpx", w)
				cx:toast("info", "T3 Code", msg)
			end,
		})
	end
end

return M
