--!strict
-- Commands, hotkeys, interactive pickers/prompts, link routes, and Files button for T3 Code.

local types = require("./types")
export type PluginApi = types.PluginApi
export type PluginFlows = types.PluginFlows

local M = {}

function M.register(api: PluginApi): PluginFlows
	-- Native Quick Switch Thread picker (`cx:pick`)
	local function run_quick_switch(cx: any)
		if not cx then
			return
		end
		local st = api.get_status()
		local items: { any } = {}
		local function add_group(list: any, group_name: string)
			if type(list) ~= "table" then
				return
			end
			for _, t in ipairs(list) do
				if type(t) == "table" and type(t.id) == "string" then
					local detail = tostring(t.project or "")
					if type(t.environment) == "string" and t.environment ~= "" then
						detail = t.environment .. " · " .. detail
					end
					if type(t.workingLabel) == "string" and t.workingLabel ~= "" then
						detail = detail .. " · " .. t.workingLabel
					elseif type(t.statusBadgeLabel) == "string" and t.statusBadgeLabel ~= "" then
						detail = detail .. " · " .. t.statusBadgeLabel
					end
					table.insert(items, {
						label = tostring(t.title or t.id),
						detail = detail,
						group = group_name,
						icon = if t.needsYou then "alert" elseif t.running then "sparkle" else "message",
						current = t.id == st.activeThreadId,
						threadId = t.id,
						environmentId = t.environmentId,
					})
				end
			end
		end
		add_group(st.inbox, "Inbox")
		add_group(st.working, "Working")
		add_group(st.snoozed, "Snoozed")

		if #items == 0 then
			cx:toast("info", "T3 Code", "No threads available")
			return
		end

		cx:pick({
			placeholder = "Switch to T3 Code thread…",
			icon = "sparkle",
			action = "open tab",
			items = items,
		}):next(function(choice: any, _err: any, ncx: any)
			if choice and type(choice.threadId) == "string" and ncx then
				api.open_or_focus_thread(ncx, choice.threadId, nil, choice.environmentId)
			end
		end)
	end

	-- Interactive 2-step native Connect Remote Host flow (URL -> pairing code / bearer token)
	local function run_connect_remote_host(cx: any)
		if not cx or not cx.prompt then
			return
		end
		cx:prompt({
			title = "Connect Remote T3 Code Host (1/2)",
			placeholder = "https://my-vps.ts.net:3774 or http://100.x.y.z:3774",
			icon = "server",
			action = "next",
		}):next(function(raw_url: any, err: any, ncx: any)
			if err or type(raw_url) ~= "string" or not ncx then
				return
			end
			local url = string.match(raw_url, "^%s*(.-)%s*$") or ""
			if url == "" then
				return
			end
			ncx:prompt({
				title = "Connect Remote T3 Code Host (2/2)",
				placeholder = "Paste pairing code from `t3 pair` (or prefix with token: for bearer token)",
				icon = "key",
				action = "connect",
			}):next(function(raw_cred: any, err2: any, ncx2: any)
				if err2 or type(raw_cred) ~= "string" or not ncx2 then
					return
				end
				local cred = string.match(raw_cred, "^%s*(.-)%s*$") or ""
				if cred == "" then
					return
				end
				local payload: { [string]: any } = { cmd = "env_add", url = url }
				if string.sub(cred, 1, 6) == "token:" then
					payload.token = string.sub(cred, 7)
				else
					payload.pairingCode = cred
				end
				if api.send_stream_cmd(payload) then
					ncx2:toast("info", "T3 Code", "Connecting to " .. url .. "…")
				else
					ncx2:toast("error", "T3 Code", "Status stream offline")
				end
			end)
		end)
	end

	-- Native T3-style New Thread flow: pick project (1 step) -> immediately opens a Draft Thread tab
	-- with the full real composer (model/effort, Local checkout vs New worktree, branch, attachments).
	local function open_draft_thread_tab(cx: any, project_id: string?, env_id: string?, cwd: string?)
		local subargs = { "new", "--pinned" }
		if type(project_id) == "string" and project_id ~= "" then
			table.insert(subargs, "--project")
			table.insert(subargs, project_id)
		end
		if type(env_id) == "string" and env_id ~= "" then
			table.insert(subargs, "--env")
			table.insert(subargs, env_id)
		end
		api.open_in_tab(cx, subargs, cwd)
	end

	local function run_quick_new_thread(cx: any, preset_project_id: string?, preset_env_id: string?)
		if not cx then
			return
		end
		local st = api.get_status()
		local projects = st.projects
		if type(preset_project_id) == "string" and preset_project_id ~= "" then
			local cwd: string? = nil
			if type(projects) == "table" then
				for _, p in ipairs(projects) do
					if type(p) == "table" and p.id == preset_project_id then
						if p.isRemote ~= true and type(p.workspaceRoot) == "string" then
							cwd = p.workspaceRoot
						end
						if not preset_env_id and type(p.environmentId) == "string" then
							preset_env_id = p.environmentId
						end
						break
					end
				end
			end
			open_draft_thread_tab(cx, preset_project_id, preset_env_id, cwd)
			return
		end

		if type(projects) ~= "table" or #projects == 0 then
			open_draft_thread_tab(cx, nil, nil, nil)
			return
		end

		if #projects == 1 then
			local only = projects[1]
			if type(only) == "table" and type(only.id) == "string" then
				local cwd = if only.isRemote == true then nil else only.workspaceRoot
				open_draft_thread_tab(cx, only.id, only.environmentId, cwd)
				return
			end
		end

		local focused_cwd = ""
		local focused_id = cx.session:focused()
		if type(focused_id) == "number" then
			local info = cx.session:pane(focused_id)
			if info and type(info.cwd) == "string" then
				focused_cwd = info.cwd
			end
		end

		local multi_env = type(st.environments) == "table" and #st.environments > 1
		local pick_items: { any } = {}
		for _, p in ipairs(projects) do
			if type(p) == "table" and type(p.id) == "string" then
				local root = tostring(p.workspaceRoot or "")
				local is_remote = p.isRemote == true
				local is_here = (not is_remote)
					and focused_cwd ~= ""
					and root ~= ""
					and string.sub(focused_cwd, 1, #root) == root
				local env_lbl = if type(p.environment) == "string" and p.environment ~= "" then p.environment else nil
				table.insert(pick_items, {
					label = tostring(p.title or p.id),
					detail = if multi_env and env_lbl then (env_lbl .. " · " .. root) else root,
					icon = if is_remote then "server" else "folder",
					current = is_here,
					projectId = p.id,
					environmentId = p.environmentId,
					workspaceRoot = if is_remote then nil else root,
				})
			end
		end

		table.sort(pick_items, function(a: any, b: any)
			if a.current ~= b.current then
				return a.current == true
			end
			return tostring(a.label) < tostring(b.label)
		end)

		cx:pick({
			placeholder = "New thread in project…",
			icon = "sparkle",
			action = "new thread",
			items = pick_items,
		}):next(function(proj: any, _err: any, ncx: any)
			if not proj or not ncx then
				return
			end
			open_draft_thread_tab(ncx, tostring(proj.projectId), proj.environmentId, proj.workspaceRoot)
		end)
	end

	local function prompt_rename_thread(cx: any, tid: string)
		if not cx then
			return
		end
		local meta = api.find_thread_meta(tid)
		local current_title = if type(meta) == "table" and type(meta.title) == "string" then meta.title else ""
		cx:prompt({
			title = "Rename thread",
			value = current_title,
			placeholder = "Rename thread…",
			icon = "pen",
			action = "rename",
		}):next(function(next_title: any, err: any, ncx: any)
			if err or type(next_title) ~= "string" then
				return
			end
			local trimmed = string.match(next_title, "^%s*(.-)%s*$") or ""
			if trimmed == "" or trimmed == current_title then
				return
			end
			api.send_stream_cmd({ cmd = "rename", threadId = tid, title = trimmed })
			if ncx then
				ncx:toast("info", "T3 Code", "Renamed thread")
			end
		end)
	end

	-- Send arbitrary payload to active thread via live status-stream (zero process spawns)
	local function send_payload_to_thread(cx: any, payload: string, success_msg: string)
		local function dispatch(target_id: string, ncx: any)
			local meta = api.find_thread_meta(target_id)
			local env_id = api.thread_env_id(meta)
			local sent = api.send_stream_cmd({
				cmd = "send",
				threadId = target_id,
				environmentId = env_id,
				text = payload,
				successMessage = success_msg,
			})
			if sent then
				return
			end
			-- Fallback when status-stream is offline
			local subargs = { "send", target_id }
			if env_id then
				table.insert(subargs, "--env")
				table.insert(subargs, env_id)
			end
			tern.process.run(api.build_cli_argv(subargs), { stdin = payload, timeout_ms = 12000 }):next(
				function(res: any, err: any, rcx: any)
					if not rcx then
						return
					end
					if err or res.status ~= 0 then
						rcx:toast("error", "T3 Code", tostring(err or res.stderr or "Failed to send"))
					else
						rcx:toast("success", "T3 Code", success_msg)
					end
				end
			)
		end

		local active = api.find_active_thread_id(cx)
		if active then
			dispatch(active, cx)
			return
		end

		local threads = api.get_status().inbox
		if type(threads) == "table" and #threads > 0 then
			local items: { any } = {}
			for _, t in ipairs(threads) do
				if type(t) == "table" and type(t.id) == "string" then
					table.insert(items, {
						label = tostring(t.title or t.id),
						detail = tostring(t.project or ""),
						threadId = t.id,
					})
				end
			end
			if #items > 0 then
				cx:pick({
					placeholder = "Send to which T3 Code thread?",
					icon = "send",
					action = "send",
					items = items,
				}):next(function(choice: any, _err: any, ncx: any)
					if choice and type(choice.threadId) == "string" and ncx then
						dispatch(choice.threadId, ncx)
					end
				end)
				return
			end
		end
		dispatch("latest", cx)
	end

	-- Global link routing: clicking `t3://thread/<id>` or `conversation://<id>` anywhere in Tern opens its thread tab
	local function parse_t3_thread_url(url: string): string?
		local tid = string.match(url, "^t3://threads?/([%w%-%._]+)")
			or string.match(url, "^conversation://([%w%-%._]+)")
		if tid then
			return tid
		end
		local srv = api.get_status().serverUrl
		if type(srv) == "string" and srv ~= "" and string.sub(url, 1, #srv) == srv then
			return string.match(string.sub(url, #srv + 1), "^/threads?/([%w%-%._]+)")
		end
		return nil
	end

	tern.route.link(function(link: any, cx: any)
		if type(link) ~= "table" or type(link.url) ~= "string" then
			return nil
		end
		if link.url == "t3://workflows" then
			api.open_or_focus_special_tab(cx, "workflows", "workflows", "T3 Code · Workflows")
			return { handled = true }
		end
		if link.url == "t3://limits" or link.url == "t3://usage" then
			api.open_or_focus_special_tab(cx, "limits", "limits", "T3 Code · Limits & Usage")
			return { handled = true }
		end
		local tid = parse_t3_thread_url(link.url)
		if tid then
			api.open_or_focus_thread(cx, tid, nil)
			return { handled = true }
		end
		return nil
	end)

	-- Sidebar, Quick Switch, and Thread Navigation commands
	tern.command({
		id = "toggle_sidebar_panel",
		title = "Toggle T3 Code Sidebar",
		description = "Collapse or expand the persistent T3 Code Inbox sidebar",
		icon = "sidebar",
		group = "T3 Code",
		keys = { "alt+shift+b" },
		run = function(_cx)
			api.toggle_sidebar_panel()
		end,
	})

	tern.command({
		id = "quick_switch",
		title = "Quick Switch T3 Code Thread…",
		description = "Pick any T3 Code thread in Tern's native picker and focus or open its tab",
		icon = "sparkle",
		group = "T3 Code",
		keys = { "alt+shift+p" },
		run = function(cx)
			run_quick_switch(cx)
		end,
	})

	-- Direct thread jump 1..9 (Alt+Shift+1..9)
	for jump_i = 1, 9 do
		tern.command({
			id = "jump_thread_" .. tostring(jump_i),
			title = "Jump to T3 Thread " .. tostring(jump_i),
			description = string.format("Focus or open the #%d visible thread in the T3 Code sidebar", jump_i),
			icon = "sparkle",
			group = "T3 Code",
			keys = { "alt+shift+" .. tostring(jump_i) },
			run = function(cx)
				local target = api.sidebar_jump_list()[jump_i]
				if not api.open_thread_from_meta(cx, target) then
					cx:toast("info", "T3 Code", string.format("Fewer than %d active threads in sidebar", jump_i))
				end
			end,
		})
	end

	for _, nav in ipairs({
		{ id = "prev_thread", title = "Previous T3 Thread", desc = "Jump to the previous visible thread in the T3 Code sidebar", icon = "arrow-up", key = "alt+[", fn = function(cx: any) api.step_sidebar_thread(cx, -1) end },
		{ id = "next_thread", title = "Next T3 Thread", desc = "Jump to the next visible thread in the T3 Code sidebar", icon = "arrow-down", key = "alt+]", fn = function(cx: any) api.step_sidebar_thread(cx, 1) end },
		{ id = "recent_prev_thread", title = "Previous Recent T3 Thread", desc = "Go back to the previously visited T3 Code thread", icon = "arrow-left", key = "alt+-", fn = function(cx: any) api.step_recent_history(cx, -1) end },
		{ id = "recent_next_thread", title = "Next Recent T3 Thread", desc = "Go forward to the next visited T3 Code thread", icon = "arrow-right", key = "alt+=", fn = function(cx: any) api.step_recent_history(cx, 1) end },
	}) do
		tern.command({
			id = nav.id,
			title = nav.title,
			description = nav.desc,
			icon = nav.icon,
			group = "T3 Code",
			keys = { nav.key },
			run = nav.fn,
		})
	end

	-- Inbox Zero Triage commands
	tern.command({
		id = "next_waiting_thread",
		title = "Jump to Next Thread Needing You",
		description = "Inbox Zero triage: jump to the next approval, unread Done thread, workflow question, or Inbox item",
		icon = "bell",
		group = "T3 Code",
		keys = { "alt+shift+j" },
		run = function(cx)
			api.jump_to_next_waiting(cx, api.find_active_thread_id(cx), "Inbox Zero — nothing waiting on you")
		end,
	})

	tern.command({
		id = "settle_and_next",
		title = "Settle Active Thread & Jump to Next",
		description = "Inbox Zero triage: settle the active thread and immediately jump to the next waiting or Inbox thread",
		icon = "check",
		group = "T3 Code",
		keys = { "alt+shift+d" },
		run = function(cx)
			local tid = api.find_active_thread_id(cx)
			if not tid then
				api.jump_to_next_waiting(cx, nil, "Inbox Zero — nothing waiting on you")
				return
			end
			api.send_stream_cmd({ cmd = "settle", threadId = tid })
			local target = api.pick_next_waiting(tid)
			if not target then
				cx:toast("info", "T3 Code", "Settled · Inbox Zero!")
				return
			end
			api.open_waiting_target(cx, target)
			if target.kind == "workflows" then
				cx:toast("info", "T3 Code", "Settled · opened Workflows")
			elseif type(target.thread) == "table" then
				cx:toast("info", "T3 Code", "Settled → " .. tostring(target.thread.title or "next thread"))
			end
		end,
	})

	local function with_active_thread(cx: any, fn: (tid: string, meta: any) -> ())
		local tid = api.find_active_thread_id(cx)
		if not tid then
			cx:toast("warning", "T3 Code", "No active T3 Code thread")
			return
		end
		fn(tid, api.find_thread_meta(tid))
	end

	for _, tog in ipairs({
		{ id = "settle_thread", title = "Settle / Unsettle Active T3 Thread", desc = "Toggle settled state on the currently active T3 Code thread", icon = "check", key = "alt+shift+s", field = "settled", on_cmd = "settle", off_cmd = "unsettle", on_toast = "Settled thread", off_toast = "Moved thread back to Inbox" },
		{ id = "pin_thread", title = "Pin / Unpin Active T3 Thread", desc = "Toggle pin state on the currently active T3 Code thread", icon = "pin", key = "alt+shift+y", field = "pinned", on_cmd = "pin", off_cmd = "unpin", on_toast = "Pinned thread to top of Inbox", off_toast = "Unpinned thread" },
		{ id = "toggle_read_thread", title = "Toggle Read / Unread on Active T3 Thread", desc = "Mark the currently active T3 Code thread unread or read", icon = "inbox", key = "alt+shift+u", field = "unread", on_cmd = "mark_unread", off_cmd = "visit", on_toast = "Marked unread", off_toast = "Marked read" },
	}) do
		tern.command({
			id = tog.id,
			title = tog.title,
			description = tog.desc,
			icon = tog.icon,
			group = "T3 Code",
			keys = { tog.key },
			run = function(cx)
				with_active_thread(cx, function(tid, meta)
					local is_on = type(meta) == "table" and meta[tog.field] == true
					api.send_stream_cmd({ cmd = if is_on then tog.off_cmd else tog.on_cmd, threadId = tid })
					cx:toast("info", "T3 Code", if is_on then tog.off_toast else tog.on_toast)
				end)
			end,
		})
	end

	-- Thread & View Launching commands
	tern.command({
		id = "new_thread",
		title = "New T3 Code Worktree Thread…",
		description = "Pick a project and open a new T3 Code draft thread tab",
		icon = "pen",
		group = "T3 Code",
		keys = { "alt+shift+n" },
		run = function(cx)
			run_quick_new_thread(cx)
		end,
	})

	tern.command({
		id = "new_thread_tab",
		title = "Open Thread Picker Tab",
		description = "Open a new Tern tab for a T3 Code thread",
		icon = "sparkle",
		group = "T3 Code",
		keys = { "alt+shift+t" },
		run = function(cx)
			api.open_in_tab(cx, { "--pinned" }, nil)
		end,
	})

	tern.command({
		id = "thread_pane",
		title = "Open Thread in Split",
		description = "Open a T3 Code thread beside the current pane",
		icon = "message",
		group = "T3 Code",
		keys = { "alt+shift+k" },
		run = function(cx)
			api.open_in_split(cx, { "--pinned" }, nil)
		end,
	})

	tern.command({
		id = "open_workflows",
		title = "Open Workflows Tab",
		description = "Open or focus the T3 Code Workflows tab (questions, runs, definitions)",
		icon = "list",
		group = "T3 Code",
		run = function(cx)
			api.open_or_focus_special_tab(cx, "workflows", "workflows", "T3 Code · Workflows")
		end,
	})

	tern.command({
		id = "open_limits",
		title = "Open Limits & Usage Tab",
		description = "Open or focus the T3 Code Limits & Usage tab (provider rate limits and token spend)",
		icon = "chart",
		group = "T3 Code",
		run = function(cx)
			api.open_or_focus_special_tab(cx, "limits", "limits", "T3 Code · Limits & Usage")
		end,
	})

	-- Shell, Editor, Git, and Multi-Host commands
	tern.command({
		id = "send_last_command",
		title = "Send Last Terminal Output to T3 Thread",
		description = "Forward the focused terminal pane's recent command and output to the active T3 Code thread",
		icon = "terminal",
		group = "T3 Code",
		keys = { "alt+shift+e" },
		run = function(cx)
			local focused = cx.session:focused()
			if type(focused) ~= "number" then
				cx:toast("warning", "T3 Code", "Focus a terminal pane first")
				return
			end
			local ok_read, data = pcall(function()
				return cx.session:read(focused, { lines = 120, max_chars = 12000 })
			end)
			local text = ""
			if ok_read then
				if type(data) == "string" then
					text = data
				elseif type(data) == "table" then
					text = tostring(data.text or data.screen or data.output or "")
				end
			end
			if text == "" then
				cx:toast("warning", "T3 Code", "No terminal output found in focused pane")
				return
			end
			local last_cmd = api.get_last_cmd(focused)
			local header = "Terminal output from Tern"
			if last_cmd and last_cmd.command ~= "" then
				header = header .. " (`" .. last_cmd.command .. "`"
				if last_cmd.status ~= nil then
					header = header .. ", exit " .. tostring(last_cmd.status)
				end
				header = header .. ")"
			end
			if last_cmd and last_cmd.cwd and last_cmd.cwd ~= "" then
				header = header .. " in `" .. last_cmd.cwd .. "`"
			end
			send_payload_to_thread(cx, header .. ":\n```\n" .. text .. "\n```", "Sent terminal output to T3 Code thread")
		end,
	})

	tern.command({
		id = "open_worktree_shell",
		title = "Open Active Thread Worktree Shell",
		description = "Split a native Tern shell in the active T3 Code thread's worktree directory",
		icon = "terminal",
		group = "T3 Code",
		run = function(cx)
			local tid = api.find_active_thread_id(cx)
			local target = if tid then api.find_thread_meta(tid) else nil
			local dir = if target then (target.worktreePath or target.cwd) else nil
			local threads = api.get_status().threads
			if (not dir or dir == "") and type(threads) == "table" and #threads > 0 then
				local first = threads[1]
				if type(first) == "table" then
					dir = first.worktreePath or first.cwd
				end
			end
			if not dir or dir == "" then
				cx:toast("warning", "T3 Code", "No active thread worktree available")
				return
			end
			if type(target) == "table" and target.isRemote == true then
				if type(target.sshHost) == "string" and target.sshHost ~= "" then
					api.open_remote_ssh_pane(cx, target.sshHost, dir, "down", nil)
				else
					cx:toast("info", "T3 Code", "Remote path: " .. dir .. " (set --ssh <host> for remote shell)")
				end
				return
			end
			local focused = cx.session:focused()
			if type(focused) == "number" then
				cx.layout:split(focused, "down", { cwd = dir })
			else
				cx.layout:new_tab({ cwd = dir })
			end
		end,
	})

	tern.command({
		id = "connect_host",
		title = "Connect Remote T3 Code Host…",
		description = "Pair and connect a remote T3 Code server by URL and pairing code or bearer token",
		icon = "server",
		group = "T3 Code",
		run = function(cx)
			run_connect_remote_host(cx)
		end,
	})

	tern.command({
		id = "sync_peers",
		title = "Sync Linked Peer Environments",
		description = "Auto-pair all reachable peer-linked T3 Code machines from your local server",
		icon = "repeat",
		group = "T3 Code",
		run = function(cx)
			if api.send_stream_cmd({ cmd = "env_sync_peers" }) then
				cx:toast("info", "T3 Code", "Syncing linked peer environments…")
			else
				cx:toast("error", "T3 Code", "Status stream offline")
			end
		end,
	})

	tern.command({
		id = "rename_thread",
		title = "Rename Active T3 Thread…",
		description = "Rename the currently active T3 Code thread inline",
		icon = "pencil",
		group = "T3 Code",
		run = function(cx)
			with_active_thread(cx, function(tid)
				prompt_rename_thread(cx, tid)
			end)
		end,
	})

	tern.command({
		id = "fork_thread",
		title = "Fork Active T3 Thread",
		description = "Create a forked branch of the currently active T3 Code thread",
		icon = "branch",
		group = "T3 Code",
		run = function(cx)
			with_active_thread(cx, function(tid)
				api.send_stream_cmd({ cmd = "fork", threadId = tid })
				cx:toast("info", "T3 Code", "Forking thread…")
			end)
		end,
	})

	tern.command({
		id = "review_changes",
		title = "Review Active Thread Changes",
		description = "Open Tern's native Review Changes diff overlay for the focused thread checkout",
		icon = "diff",
		group = "T3 Code",
		run = function(cx)
			local tid = api.find_active_thread_id(cx)
			local target = if tid then api.find_thread_meta(tid) else nil
			if type(target) == "table" and target.isRemote == true then
				if tid then
					api.open_or_focus_thread(cx, tid, nil, target.environmentId)
				end
				cx:toast(
					"info",
					"T3 Code",
					"Remote host (" .. tostring(target.environment or "remote") .. "): press Ctrl+D to inspect remote diffs"
				)
				return
			end
			cx:command("review_changes")
		end,
	})

	tern.command({
		id = "git_block",
		title = "Open Git Block for Active Thread",
		description = "Open Tern's native Git block (graph, diffs, staging) beside the focused thread",
		icon = "branch",
		group = "T3 Code",
		run = function(cx)
			local tid = api.find_active_thread_id(cx)
			local target = if tid then api.find_thread_meta(tid) else nil
			if type(target) == "table" and target.isRemote == true then
				local dir = target.worktreePath or target.cwd
				if type(target.sshHost) == "string" and target.sshHost ~= "" and type(dir) == "string" and dir ~= "" then
					api.open_remote_ssh_pane(cx, target.sshHost, dir, "right", "git status -sb")
				else
					cx:toast("info", "T3 Code", "Remote git checkout — set --ssh <host> or press Ctrl+D in the thread tab")
				end
				return
			end
			cx:command("new_git_block")
		end,
	})

	tern.command({
		id = "board_block",
		title = "Open Project Board (TODO.md)",
		description = "Open Tern's native Kanban Board block for the active thread's checkout",
		icon = "kanban",
		group = "T3 Code",
		run = function(cx)
			cx:command("new_board_block")
		end,
	})

	tern.command({
		id = "canvas_block",
		title = "Open Whiteboard Canvas Beside Thread",
		description = "Open Tern's native Canvas block beside the focused thread",
		icon = "canvas",
		group = "T3 Code",
		run = function(cx)
			cx:command("new_canvas_block")
		end,
	})

	tern.command({
		id = "send_selection",
		title = "Send Selection to Active T3 Thread",
		description = "Forward the current Tern editor/diff selection as a review note to your active T3 Code thread",
		icon = "send",
		group = "T3 Code",
		run = function(cx)
			local sel = cx.session:selection()
			if not sel or not sel.text or sel.text == "" then
				cx:toast("warning", "T3 Code", "Select lines in a file or diff pane first")
				return
			end
			local header = "Review note from Tern"
			local sel_pane = if type(sel.pane) == "number" then cx.session:pane(sel.pane) else nil
			local sel_loc = if sel_pane then (sel_pane.path or sel_pane.title) else nil
			if type(sel_loc) == "string" and sel_loc ~= "" then
				header = header .. " (" .. sel_loc .. ")"
			end
			send_payload_to_thread(cx, header .. ":\n```\n" .. tostring(sel.text) .. "\n```", "Sent selection to active T3 Code thread")
		end,
	})

	tern.files.button({
		id = "send_to_t3",
		title = "Send file path to active T3 Code thread",
		icon = "sparkle",
		run = function(files: any, cx: any)
			local paths = files.selection or {}
			if #paths == 0 then
				cx:toast("warning", "T3 Code", "No file selected in Files pane")
				return
			end
			local lines = {}
			for _, p in paths do
				table.insert(lines, "@" .. tostring(p))
			end
			send_payload_to_thread(
				cx,
				"Context from Tern Files pane:\n" .. table.concat(lines, "\n"),
				string.format("Sent %d file reference(s) to T3 Code", #paths)
			)
		end,
	})

	return {
		run_quick_switch = run_quick_switch,
		run_quick_new_thread = run_quick_new_thread,
		run_connect_remote_host = run_connect_remote_host,
		prompt_rename_thread = prompt_rename_thread,
	}
end

return M
