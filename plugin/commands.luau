--!strict
-- Commands, unified T3 Hub, interactive pickers/prompts, triage loop, link routes, and Files button.
-- All shortcut chords live in `plugin/keymap.json` and are bound via `api.keymap`.

local types = require("./types")
export type PluginApi = types.PluginApi
export type PluginFlows = types.PluginFlows

local M = {}

local function thread_name(meta: any, fallback_id: string): string
	if type(meta) == "table" and type(meta.title) == "string" and meta.title ~= "" then
		return meta.title
	end
	return fallback_id
end

function M.register(api: PluginApi): PluginFlows
	local km = api.keymap

	-- Unified T3 Hub (`cx:pick`): Needs you -> Recent (<=5) -> Inbox -> Working -> Commands -> Snoozed -> Settled
	-- When `commands_first` is true (`<leader> ?`), Commands appear first as an interactive which-key cheatsheet.
	local function run_quick_switch(cx: any, commands_first: boolean?)
		if not cx then
			return
		end
		local st = api.get_status()
		local items: { any } = {}
		local seen_threads: { [string]: boolean } = {}
		local live_keys = km.live_keys_by_action(cx)

		local function thread_row(t: any, group_name: string): any
			local proj = tostring(t.project or "")
			local title = tostring(t.title or t.id)
			local label = if proj ~= "" then (title .. " · " .. proj) else title
			local detail_parts: { string } = {}
			if type(t.environment) == "string" and t.environment ~= "" then
				table.insert(detail_parts, t.environment)
			end
			if type(t.branch) == "string" and t.branch ~= "" then
				table.insert(detail_parts, t.branch)
			end
			if type(t.workingLabel) == "string" and t.workingLabel ~= "" then
				table.insert(detail_parts, t.workingLabel)
			elseif type(t.statusBadgeLabel) == "string" and t.statusBadgeLabel ~= "" then
				table.insert(detail_parts, t.statusBadgeLabel)
			end
			local icon = if t.needsYou then "bell" elseif t.running then "sparkle" else "message"
			return {
				kind = "thread",
				label = label,
				detail = table.concat(detail_parts, " · "),
				group = group_name,
				icon = icon,
				current = t.id == st.activeThreadId,
				threadId = t.id,
				environmentId = t.environmentId,
			}
		end

		local function add_thread_group(list: any, group_name: string, pred: ((any) -> boolean)?)
			if type(list) ~= "table" then
				return
			end
			for _, t in ipairs(list) do
				if type(t) == "table" and type(t.id) == "string" and not seen_threads[t.id] then
					if not pred or pred(t) then
						seen_threads[t.id] = true
						table.insert(items, thread_row(t, group_name))
					end
				end
			end
		end

		local function add_commands()
			table.insert(items, {
				kind = "search_messages",
				label = "Search all thread messages…",
				detail = "Server-side full-text search across every thread",
				group = "Commands",
				icon = "search",
			})
			for _, spec in ipairs(km.catalog.commands) do
				if spec.id ~= "quick_switch" and spec.id ~= "hub_commands" then
					local hint = km.primary_hint(spec.id, live_keys)
					local detail = if hint ~= ""
						then hint .. (if spec.category then (" · " .. spec.category) else "")
						else (spec.category or "Command")
					table.insert(items, {
						kind = "command",
						label = spec.title,
						detail = detail,
						group = "Commands",
						icon = spec.icon or "sparkle",
						commandId = spec.id,
					})
				end
			end
		end

		if commands_first then
			add_commands()
		end

		-- 1. Needs you
		add_thread_group(st.inbox, "Needs you", function(t)
			return t.needsYou == true
		end)
		add_thread_group(st.working, "Needs you", function(t)
			return t.needsYou == true
		end)

		-- 2. Recent (up to 5, excluding current active thread)
		local recent_added = 0
		for _, rid in ipairs(api.recent_thread_ids()) do
			if recent_added >= 5 then
				break
			end
			if rid ~= st.activeThreadId and not seen_threads[rid] then
				local meta = api.find_thread_meta(rid)
				if type(meta) == "table" then
					seen_threads[rid] = true
					table.insert(items, thread_row(meta, "Recent"))
					recent_added += 1
				end
			end
		end

		-- 3. Inbox & Working
		add_thread_group(st.inbox, "Inbox", nil)
		add_thread_group(st.working, "Working", nil)

		-- 4. Commands before Snoozed / Settled so long tails never push commands past picker limits
		if not commands_first then
			add_commands()
		end

		-- 5. Snoozed & Settled (makes settled threads reachable to unsettle)
		add_thread_group(st.snoozed, "Snoozed", nil)
		add_thread_group(st.settled, "Settled", nil)

		if #items == 0 then
			cx:toast("info", "T3 Code", "No threads or commands available")
			return
		end

		cx:pick({
			placeholder = if commands_first
				then "T3 Commands & Keybinds (leader: " .. km.format_leader() .. ")…"
				else "T3 Hub: switch thread or run command (leader: " .. km.format_leader() .. ")…",
			icon = if commands_first then "list" else "sparkle",
			action = if commands_first then "run" else "open",
			items = items,
		}):next(function(choice: any, _err: any, ncx: any)
			if type(choice) ~= "table" or not ncx then
				return
			end
			if choice.kind == "search_messages" then
				ncx:prompt({
					title = "Search all T3 Code thread messages",
					placeholder = "Type search query…",
					icon = "search",
					action = "search",
				}):next(function(typed: any, perr: any, ncx2: any)
					if perr or type(typed) ~= "string" then
						return
					end
					local q = string.match(typed, "^%s*(.-)%s*$") or ""
					if q == "" then
						return
					end
					local sent = api.send_stream_cmd({ cmd = "search_threads", query = q })
					if not sent and ncx2 then
						ncx2:toast("error", "T3 Code", "Status stream offline")
					end
				end)
			elseif choice.kind == "command" and type(choice.commandId) == "string" then
				km.run_command_by_id(ncx, choice.commandId)
			elseif type(choice.threadId) == "string" then
				api.open_or_focus_thread(ncx, choice.threadId, nil, choice.environmentId)
			end
		end)
	end

	-- Interactive 2-step native Connect Remote Host flow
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
				if not api.send_stream_cmd(payload) then
					ncx2:toast("error", "T3 Code", "Status stream offline")
				end
			end)
		end)
	end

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
				local norm_root = if root == "/" then "/" else (string.gsub(root, "/+$", ""))
				local norm_cwd = if focused_cwd == "/" then "/" else (string.gsub(focused_cwd, "/+$", ""))
				local is_here = (not is_remote)
					and norm_cwd ~= ""
					and norm_root ~= ""
					and (
						norm_cwd == norm_root
						or (norm_root == "/" and string.sub(norm_cwd, 1, 1) == "/")
						or string.sub(norm_cwd, 1, #norm_root + 1) == norm_root .. "/"
					)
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
		end)
	end

	local function confirm_archive_thread(cx: any, tid: string, meta: any, on_done: ((any) -> ())?)
		local name = thread_name(meta, tid)
		cx:pick({
			placeholder = string.format("Archive “%s”? (cannot be undone)", name),
			icon = "inbox",
			action = "confirm",
			items = {
				{ label = "Cancel", detail = "Keep thread in Inbox", icon = "x", confirm = false },
				{
					label = string.format("Archive “%s”", name),
					detail = "Remove from active and settled lists",
					icon = "inbox",
					confirm = true,
				},
			},
		}):next(function(choice: any, _err: any, ncx: any)
			if type(choice) == "table" and choice.confirm == true then
				api.send_stream_cmd({ cmd = "archive", threadId = tid })
			end
			if on_done and ncx then
				on_done(ncx)
			end
		end)
	end

	local function pick_snooze_for_thread(cx: any, tid: string, meta: any, on_done: ((any) -> ())?)
		local name = thread_name(meta, tid)
		local is_snoozed = type(meta) == "table" and (meta.snoozedUntilMs ~= nil or meta.snoozeForever == true)
		if is_snoozed then
			api.send_stream_cmd({ cmd = "unsnooze", threadId = tid })
			if on_done then
				on_done(cx)
			end
			return
		end
		local snooze_items: { any } = {
			{ label = "1 hour", detail = name, icon = "timer", hours = 1 },
			{ label = "4 hours", detail = name, icon = "timer", hours = 4 },
			{ label = "Tomorrow (24 hours)", detail = name, icon = "timer", hours = 24 },
			{ label = "Indefinitely (∞)", detail = name, icon = "timer", forever = true },
		}
		cx:pick({
			placeholder = string.format("Snooze “%s” for…", name),
			icon = "timer",
			action = "snooze",
			items = snooze_items,
		}):next(function(choice: any, _err: any, ncx: any)
			if type(choice) == "table" and ncx then
				if choice.forever == true then
					api.send_stream_cmd({ cmd = "snooze", threadId = tid })
				elseif type(choice.hours) == "number" then
					api.send_stream_cmd({ cmd = "snooze", threadId = tid, hours = choice.hours })
				end
			end
			if on_done and ncx then
				on_done(ncx)
			end
		end)
	end

	-- Continuous keyboard-first Inbox triage loop (`<leader> I`):
	-- pick a thread -> pick a verb -> returns to thread list until Esc.
	local function run_triage_loop(cx: any)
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
					local proj = tostring(t.project or "")
					local title = tostring(t.title or t.id)
					table.insert(items, {
						label = if proj ~= "" then (title .. " · " .. proj) else title,
						detail = tostring(t.statusBadgeLabel or t.workingLabel or t.environment or ""),
						group = group_name,
						icon = if t.needsYou then "bell" elseif t.running then "sparkle" else "message",
						thread = t,
					})
				end
			end
		end
		add_group(st.inbox, "Inbox")
		add_group(st.working, "Working")
		add_group(st.snoozed, "Snoozed")
		add_group(st.settled, "Settled")

		if #items == 0 then
			cx:toast("info", "T3 Code", "No threads to triage")
			return
		end

		cx:pick({
			placeholder = "Triage thread (Esc to exit loop)…",
			icon = "inbox",
			action = "actions",
			items = items,
		}):next(function(picked: any, _err: any, c1: any)
			if type(picked) ~= "table" or not picked.thread or not c1 then
				return
			end
			local t = picked.thread
			local tid = tostring(t.id)
			local name = thread_name(t, tid)
			local is_settled = t.settled == true
			local is_snoozed = t.snoozedUntilMs ~= nil or t.snoozeForever == true
			local is_pinned = t.pinned == true

			local verbs: { any } = {
				{ label = "Open in tab", detail = name, icon = "sparkle", verb = "open" },
				{ label = "Open in split", detail = name, icon = "sidebar", verb = "split" },
				{
					label = if is_settled then "Move to Inbox" else "Settle",
					detail = name,
					icon = if is_settled then "inbox" else "check",
					verb = if is_settled then "unsettle" else "settle",
				},
				{
					label = if is_snoozed then "Unsnooze" else "Snooze…",
					detail = name,
					icon = "timer",
					verb = "snooze",
				},
				{
					label = if is_pinned then "Unpin" else "Pin to top",
					detail = name,
					icon = "pin",
					verb = if is_pinned then "unpin" else "pin",
				},
				{ label = "Mark unread", detail = name, icon = "inbox", verb = "mark_unread" },
				{ label = "Rename…", detail = name, icon = "pen", verb = "rename" },
				{ label = "Fork thread", detail = name, icon = "branch", verb = "fork" },
			}
			if t.running == true then
				table.insert(verbs, { label = "Stop run", detail = name, icon = "x", verb = "stop" })
			end
			table.insert(verbs, { label = "Archive…", detail = name, icon = "inbox", verb = "archive" })

			c1:pick({
				placeholder = string.format("Action for “%s”…", name),
				icon = "inbox",
				action = "apply",
				items = verbs,
			}):next(function(vchoice: any, _verr: any, c2: any)
				if type(vchoice) ~= "table" then
					if c2 then
						run_triage_loop(c2)
					end
					return
				end
				if not c2 then
					return
				end
				local v = tostring(vchoice.verb or "")
				if v == "open" then
					api.open_thread_from_meta(c2, t)
					return
				elseif v == "split" then
					local subargs = { "thread", tid, "--pinned" }
					local env_id = api.thread_env_id(t)
					if env_id then
						table.insert(subargs, "--env")
						table.insert(subargs, env_id)
					end
					api.open_in_split(c2, subargs, api.thread_local_cwd(t))
					return
				elseif v == "rename" then
					prompt_rename_thread(c2, tid)
					return
				elseif v == "snooze" then
					pick_snooze_for_thread(c2, tid, t, function(c3)
						run_triage_loop(c3)
					end)
					return
				elseif v == "archive" then
					confirm_archive_thread(c2, tid, t, function(c3)
						run_triage_loop(c3)
					end)
					return
				elseif v ~= "" then
					api.send_stream_cmd({ cmd = v, threadId = tid })
					run_triage_loop(c2)
				end
			end)
		end)
	end

	-- Stage context payload into active thread's composer (and focus tab) via live status-stream
	local function send_payload_to_thread(cx: any, payload: string, success_msg: string)
		local function dispatch(target_id: string, ncx: any)
			local meta = api.find_thread_meta(target_id)
			local env_id = api.thread_env_id(meta)
			local label = thread_name(meta, target_id)
			local full_msg = string.format("%s → “%s” (composer)", success_msg, label)
			local sent = api.send_stream_cmd({
				cmd = "stage_context",
				threadId = target_id,
				environmentId = env_id,
				text = payload,
				successMessage = full_msg,
			})
			if sent then
				return
			end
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
						rcx:toast("success", "T3 Code", full_msg)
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
						label = tostring(t.title or t.id) .. " · " .. tostring(t.project or ""),
						detail = tostring(t.environment or ""),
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

	local function send_selection_to_thread(cx: any): boolean
		local sel = cx.session:selection()
		if not sel or not sel.text or sel.text == "" then
			return false
		end
		local header = "Review note from Tern"
		local sel_pane = if type(sel.pane) == "number" then cx.session:pane(sel.pane) else nil
		local sel_loc = if sel_pane then (sel_pane.path or sel_pane.title) else nil
		if type(sel_loc) == "string" and sel_loc ~= "" then
			header = header .. " (" .. sel_loc .. ")"
		end
		send_payload_to_thread(
			cx,
			header .. ":\n```\n" .. tostring(sel.text) .. "\n```",
			"Sent selection"
		)
		return true
	end

	local function send_last_terminal_output(cx: any): boolean
		local focused = cx.session:focused()
		if type(focused) ~= "number" then
			return false
		end
		-- Never send a T3 thread or special tab's own surface back into itself
		if api.get_thread_for_pane(focused) ~= nil or api.get_special_kind_for_pane(focused) ~= nil then
			return false
		end
		local ok_read, data = pcall(function()
			return cx.session:read(focused, { as = "text", lines = 120, max_chars = 12000 })
		end)
		local text = ""
		if ok_read then
			if type(data) == "string" then
				text = data
			elseif type(data) == "table" then
				if type(data.lines) == "table" then
					text = table.concat(data.lines, "\n")
				else
					text = tostring(data.text or data.screen or data.output or "")
				end
			end
		end
		text = string.match(text, "^%s*(.-)%s*$") or ""
		if text == "" then
			return false
		end
		local last_cmd = api.get_last_cmd(focused)
		local took_ms: number? = nil
		if last_cmd == nil then
			local ok_pinfo, pinfo = pcall(function()
				return cx.session:pane(focused)
			end)
			if ok_pinfo and type(pinfo) == "table" and type(pinfo.last) == "table" then
				local p_last = pinfo.last
				last_cmd = {
					command = tostring(p_last.line or ""),
					status = if type(p_last.status) == "number" then p_last.status else nil,
					cwd = if type(pinfo.cwd) == "string" and pinfo.cwd ~= "" then pinfo.cwd else nil,
				}
				if type(p_last.took_ms) == "number" then
					took_ms = p_last.took_ms
				end
			end
		end
		local header = "Terminal output from Tern"
		if last_cmd and last_cmd.command ~= "" then
			header = header .. " (`" .. last_cmd.command .. "`"
			if last_cmd.status ~= nil then
				header = header .. ", exit " .. tostring(last_cmd.status)
			end
			if took_ms ~= nil then
				header = header .. ", " .. tostring(took_ms) .. " ms"
			end
			header = header .. ")"
		end
		if last_cmd and last_cmd.cwd and last_cmd.cwd ~= "" then
			header = header .. " in `" .. last_cmd.cwd .. "`"
		end
		local lead = if last_cmd and last_cmd.status ~= nil and last_cmd.status ~= 0
			then "Why did this fail? Fix it.\n\n"
			else ""
		send_payload_to_thread(cx, lead .. header .. ":\n```\n" .. text .. "\n```", "Sent terminal output")
		return true
	end

	-- Global link routing
	local function url_unescape(s: string): string
		return (string.gsub(s, "%%(%x%x)", function(hex: string)
			local n = tonumber(hex, 16)
			return if n then string.char(n) else ("%" .. hex)
		end))
	end

	local function url_escape(s: string): string
		return (string.gsub(s, "([^%w%-_%.~])", function(c: string)
			return string.format("%%%02X", string.byte(c))
		end))
	end

	local cached_local_env: string? = nil
	local local_env_loaded = false
	local function read_local_env_id(): string?
		if local_env_loaded then
			return cached_local_env
		end
		local_env_loaded = true
		local t3_home = tern.getenv("T3CODE_HOME")
		if not t3_home or t3_home == "" then
			local home = tern.getenv("HOME") or ""
			if home ~= "" then
				t3_home = home .. "/.t3"
			end
		end
		if not t3_home or t3_home == "" then
			return nil
		end
		local ok_r, raw = pcall(tern.fs.read, t3_home .. "/userdata/environment-id", 256)
		if ok_r and type(raw) == "string" then
			local trimmed = string.match(raw, "^%s*(.-)%s*$")
			if trimmed and trimmed ~= "" then
				cached_local_env = trimmed
			end
		end
		return cached_local_env
	end

	local function parse_t3_thread_url(url: string): (string?, string?)
		local env_v2, id_v2 = string.match(url, "^t3%-thread://v2/([^/%s%?#]+)/([^/%s%?#]+)/?$")
		if env_v2 and id_v2 then
			return url_unescape(id_v2), url_unescape(env_v2)
		end
		local id_v1 = string.match(url, "^t3%-thread://v1/([^/%s%?#]+)/?$")
		if id_v1 then
			return url_unescape(id_v1), nil
		end
		local env_app, id_app = string.match(url, "^t3code://threads?/([^/%s%?#]+)/([^/%s%?#]+)/?$")
		if env_app and id_app then
			return url_unescape(id_app), url_unescape(env_app)
		end
		local tid = string.match(url, "^t3://threads?/([^%s%?#]+)")
			or string.match(url, "^conversation://([^%s%?#]+)")
		if tid then
			tid = (string.gsub(tid, "/+$", ""))
			if tid ~= "" then
				return url_unescape(tid), nil
			end
		end

		local function match_web_url(base_raw: any, env_id: string?): (string?, string?)
			if type(base_raw) ~= "string" or base_raw == "" then
				return nil, nil
			end
			local base = (string.gsub(base_raw, "/+$", ""))
			if base == "" or string.sub(url, 1, #base) ~= base then
				return nil, nil
			end
			local rest = string.sub(url, #base + 1)
			local web_tid = string.match(rest, "^/threads?/([^%s%?#]+)")
			if web_tid then
				web_tid = (string.gsub(web_tid, "/+$", ""))
				if web_tid ~= "" then
					return url_unescape(web_tid), env_id
				end
			end
			return nil, nil
		end

		local st = api.get_status()
		if type(st.environments) == "table" then
			for _, e in ipairs(st.environments) do
				if type(e) == "table" and e.connected == true and type(e.url) == "string" and e.url ~= "" then
					local eid = if type(e.id) == "string" and e.id ~= "" then e.id else nil
					local web_tid, web_env = match_web_url(e.url, eid)
					if web_tid then
						return web_tid, web_env
					end
				end
			end
		end
		return match_web_url(st.serverUrl, nil)
	end

	local function find_known_env_id(env_id: string?): (boolean, string?)
		if not env_id or env_id == "" then
			return true, nil
		end
		local st = api.get_status()
		local envs = if type(st.environments) == "table" then st.environments else {}
		for _, e in ipairs(envs) do
			if type(e) == "table" and e.id == env_id then
				return true, env_id
			end
		end
		local local_env = read_local_env_id()
		if local_env ~= nil and env_id == local_env then
			return true, nil
		end
		return false, nil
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
		if link.url == "t3://schedules" or link.url == "t3://schedule" then
			api.open_or_focus_special_tab(cx, "schedules", "schedules", "T3 Code · Scheduled Tasks")
			return { handled = true }
		end
		local tid, link_env = parse_t3_thread_url(link.url)
		if tid then
			local is_cmd = type(link.mods) == "table" and link.mods.cmd == true
			local env_known, matched_env = find_known_env_id(link_env)
			if is_cmd or not env_known then
				local app_env = link_env or read_local_env_id()
				if app_env then
					return { url = "t3code://threads/" .. url_escape(app_env) .. "/" .. url_escape(tid) }
				end
			end
			api.open_or_focus_thread(cx, tid, nil, matched_env)
			return { handled = true }
		end
		return nil
	end)

	local function with_active_thread(cx: any, fn: (tid: string, meta: any) -> ())
		local tid = api.find_active_thread_id(cx)
		if not tid then
			cx:toast("warning", "T3 Code", "No active T3 Code thread")
			return
		end
		fn(tid, api.find_thread_meta(tid))
	end

	-- Register all command handlers in `api.keymap` (keybinds come solely from `keymap.json`)
	km.register_handler("toggle_sidebar_panel", function(_cx)
		api.toggle_sidebar_panel()
	end)

	km.register_handler("quick_switch", function(cx)
		run_quick_switch(cx, false)
	end)

	km.register_handler("hub_commands", function(cx)
		run_quick_switch(cx, true)
	end)

	for jump_i = 1, 9 do
		km.register_handler("jump_thread_" .. tostring(jump_i), function(cx)
			local target = api.sidebar_jump_list()[jump_i]
			api.open_thread_from_meta(cx, target)
		end)
	end

	km.register_handler("prev_thread", function(cx) api.step_sidebar_thread(cx, -1) end)
	km.register_handler("next_thread", function(cx) api.step_sidebar_thread(cx, 1) end)
	km.register_handler("recent_prev_thread", function(cx) api.step_recent_history(cx, -1) end)
	km.register_handler("recent_next_thread", function(cx) api.step_recent_history(cx, 1) end)

	km.register_handler("next_waiting_thread", function(cx)
		api.jump_to_next_waiting(cx, api.find_active_thread_id(cx), "Inbox Zero — nothing waiting on you")
	end)

	km.register_handler("settle_and_next", function(cx)
		local tid = api.find_active_thread_id(cx)
		if not tid then
			api.jump_to_next_waiting(cx, nil, "Inbox Zero — nothing waiting on you")
			return
		end
		local cur_name = thread_name(api.find_thread_meta(tid), tid)
		api.send_stream_cmd({ cmd = "settle", threadId = tid })
		local target = api.pick_next_waiting(tid)
		if not target then
			cx:toast("info", "T3 Code", string.format("Settled “%s” · Inbox Zero!", cur_name))
			return
		end
		api.open_waiting_target(cx, target)
	end)

	km.register_handler("settle_thread", function(cx)
		with_active_thread(cx, function(tid, meta)
			local is_on = type(meta) == "table" and meta.settled == true
			api.send_stream_cmd({ cmd = if is_on then "unsettle" else "settle", threadId = tid })
		end)
	end)

	km.register_handler("snooze_thread", function(cx)
		with_active_thread(cx, function(tid, meta)
			pick_snooze_for_thread(cx, tid, meta, nil)
		end)
	end)

	km.register_handler("pin_thread", function(cx)
		with_active_thread(cx, function(tid, meta)
			local is_on = type(meta) == "table" and meta.pinned == true
			api.send_stream_cmd({ cmd = if is_on then "unpin" else "pin", threadId = tid })
		end)
	end)

	km.register_handler("toggle_read_thread", function(cx)
		with_active_thread(cx, function(tid, meta)
			local is_on = type(meta) == "table" and meta.unread == true
			api.send_stream_cmd({ cmd = if is_on then "visit" else "mark_unread", threadId = tid })
		end)
	end)

	km.register_handler("triage_inbox", function(cx)
		run_triage_loop(cx)
	end)

	km.register_handler("undo_triage", function(cx)
		if not api.send_stream_cmd({ cmd = "undo_triage" }) then
			cx:toast("error", "T3 Code", "Status stream offline")
		end
	end)

	km.register_handler("stop_thread", function(cx)
		with_active_thread(cx, function(tid, meta)
			local name = thread_name(meta, tid)
			if api.is_thread_focused(cx, tid) then
				api.send_stream_cmd({ cmd = "stop", threadId = tid })
				return
			end
			-- Confirm when unfocused so you never stop the wrong background run
			cx:pick({
				placeholder = string.format("Stop background run on “%s”?", name),
				icon = "x",
				action = "confirm",
				items = {
					{ label = "Cancel", detail = "Keep run going", icon = "x", confirm = false },
					{ label = string.format("Stop “%s”", name), detail = "Interrupt running turn", icon = "x", confirm = true },
				},
			}):next(function(choice: any, _err: any, _ncx: any)
				if type(choice) == "table" and choice.confirm == true then
					api.send_stream_cmd({ cmd = "stop", threadId = tid })
				end
			end)
		end)
	end)

	km.register_handler("archive_thread", function(cx)
		with_active_thread(cx, function(tid, meta)
			confirm_archive_thread(cx, tid, meta, nil)
		end)
	end)

	km.register_handler("new_thread", function(cx)
		run_quick_new_thread(cx)
	end)

	km.register_handler("new_thread_tab", function(cx)
		api.open_in_tab(cx, { "--pinned" }, nil)
	end)

	km.register_handler("thread_pane", function(cx)
		api.open_in_split(cx, { "--pinned" }, nil)
	end)

	km.register_handler("open_thread_here", function(cx)
		local threads = api.all_listed_threads()
		if #threads == 0 then
			cx:toast("info", "T3 Code", "No T3 Code threads available")
			return
		end
		local items: { any } = {}
		for _, t in ipairs(threads) do
			if type(t) == "table" and type(t.id) == "string" then
				local proj = tostring(t.project or "")
				local title = tostring(t.title or t.id)
				table.insert(items, {
					label = if proj ~= "" then (title .. " · " .. proj) else title,
					detail = tostring(t.workingLabel or t.statusBadgeLabel or t.environment or ""),
					icon = if t.needsYou then "bell" elseif t.running then "sparkle" else "message",
					threadId = t.id,
					environmentId = t.environmentId,
				})
			end
		end
		cx:pick({
			placeholder = "Open T3 thread in current tab…",
			icon = "message",
			action = "open",
			items = items,
		}):next(function(choice: any, _err: any, ncx: any)
			if type(choice) == "table" and type(choice.threadId) == "string" and ncx then
				api.open_thread_in_current_tab(ncx, choice.threadId, nil, choice.environmentId)
			end
		end)
	end)

	km.register_handler("open_workflows", function(cx)
		api.open_or_focus_special_tab(cx, "workflows", "workflows", "T3 Code · Workflows")
	end)

	km.register_handler("open_limits", function(cx)
		api.open_or_focus_special_tab(cx, "limits", "limits", "T3 Code · Limits & Usage")
	end)

	km.register_handler("open_schedules", function(cx)
		api.open_or_focus_special_tab(cx, "schedules", "schedules", "T3 Code · Scheduled Tasks")
	end)

	km.register_handler("open_in_acp", function(cx)
		with_active_thread(cx, function(tid)
			local meta = api.find_thread_meta(tid)
			api.open_thread_in_acp(cx, tid, api.thread_local_cwd(meta), api.thread_env_id(meta))
		end)
	end)

	km.register_handler("toggle_acp_default", function(cx)
		local mode = api.toggle_default_open_mode()
		cx:toast(
			"info",
			"T3 Code",
			if mode == "acp"
				then "Default thread view: Tern ACP (tern acp t3)"
				else "Default thread view: t3-tern"
		)
	end)

	km.register_handler("send_last_command", function(cx)
		if not send_last_terminal_output(cx) then
			cx:toast("warning", "T3 Code", "Focus a terminal pane with output first")
		end
	end)

	km.register_handler("open_worktree_shell", function(cx)
		local tid = api.find_active_thread_id(cx)
		local target = if tid then api.find_thread_meta(tid) else nil
		local dir = if target then (target.worktreePath or target.cwd) else nil
		local st = api.get_status()
		local threads = st.threads
		if (not dir or dir == "") and type(threads) == "table" and #threads > 0 then
			local first = threads[1]
			if type(first) == "table" then
				dir = first.worktreePath or first.cwd
				local full_meta = if type(first.id) == "string" then api.find_thread_meta(first.id) else nil
				target = full_meta or first
			end
		end
		if not dir or dir == "" then
			cx:toast("warning", "T3 Code", "No active thread worktree available")
			return
		end
		local is_remote = type(target) == "table" and target.isRemote == true
		local ssh_host: string? = if type(target) == "table" and type(target.sshHost) == "string" and target.sshHost ~= ""
			then target.sshHost
			else nil
		if type(target) == "table" and type(target.environmentId) == "string" and type(st.environments) == "table" then
			for _, e in ipairs(st.environments) do
				if type(e) == "table" and e.id == target.environmentId then
					if not is_remote and e.isLocal == false then
						is_remote = true
					end
					if not ssh_host and type(e.sshHost) == "string" and e.sshHost ~= "" then
						ssh_host = e.sshHost
					end
					break
				end
			end
		end
		if is_remote then
			if ssh_host then
				api.open_remote_ssh_pane(cx, ssh_host, dir, "down", nil)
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
	end)

	km.register_handler("connect_host", function(cx)
		run_connect_remote_host(cx)
	end)

	km.register_handler("sync_peers", function(cx)
		if not api.send_stream_cmd({ cmd = "env_sync_peers" }) then
			cx:toast("error", "T3 Code", "Status stream offline")
		end
	end)

	km.register_handler("rename_thread", function(cx)
		with_active_thread(cx, function(tid)
			prompt_rename_thread(cx, tid)
		end)
	end)

	km.register_handler("fork_thread", function(cx)
		with_active_thread(cx, function(tid)
			api.send_stream_cmd({ cmd = "fork", threadId = tid })
		end)
	end)

	km.register_handler("review_changes", function(cx)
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
	end)

	km.register_handler("git_block", function(cx)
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
	end)

	km.register_handler("board_block", function(cx)
		cx:command("new_board_block")
	end)

	km.register_handler("canvas_block", function(cx)
		cx:command("new_canvas_block")
	end)

	km.register_handler("send_selection", function(cx)
		if not send_selection_to_thread(cx) then
			cx:toast("warning", "T3 Code", "Select lines in a file or diff pane first")
		end
	end)

	km.register_handler("change_leader", function(cx)
		km.run_change_leader(cx, api.on_leader_changed)
	end)

	km.register_handler("check_keybinds", function(cx)
		km.run_check_keybinds(cx, false)
	end)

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
				string.format("Sent %d file reference(s)", #paths)
			)
		end,
	})

	return {
		run_quick_switch = run_quick_switch,
		run_quick_new_thread = run_quick_new_thread,
		run_connect_remote_host = run_connect_remote_host,
		prompt_rename_thread = prompt_rename_thread,
		send_payload_to_thread = send_payload_to_thread,
		send_last_terminal_output = send_last_terminal_output,
		send_selection_to_thread = send_selection_to_thread,
	}
end

return M
