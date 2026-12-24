--!strict
-- Window entrypoint for the T3 Code Tern plugin.
-- Owns core state, CLI/stream lifecycle, pane/thread tracking, tab colors & notifications,
-- and sidebar panel mounting. Delegates chrome widgets/Carly to `chrome.luau` and
-- commands/pickers/link routes to `commands.luau`.

local types = require("./types")
local keymap_mod = require("./keymap")
local chrome_mod = require("./chrome")
local commands_mod = require("./commands")
local integrations_mod = require("./integrations")

type LastCmdInfo = types.LastCmdInfo
type PluginApi = types.PluginApi
type PluginFlows = types.PluginFlows
type WaitingTarget = types.WaitingTarget

local keymap = keymap_mod.create()

-- ---------------------------------------------------------------------------
-- CLI & Process Helpers
-- ---------------------------------------------------------------------------

local function resolve_bun(): string
	local home = tern.getenv("HOME") or ""
	if home ~= "" and tern.fs.exists(home .. "/.bun/bin/bun") then
		return home .. "/.bun/bin/bun"
	end
	return "bun"
end

local function resolve_repo_dir(): string
	local direct = tern.plugin.dir .. "/.."
	if tern.fs.exists(direct .. "/src/cli.tsx") then
		return direct
	end
	local env_cli = tern.getenv("T3_TERN_CLI")
	if env_cli and env_cli ~= "" then
		local stripped = string.gsub(env_cli, "/src/cli%.tsx$", "")
		if tern.fs.exists(stripped .. "/src/cli.tsx") then
			return stripped
		end
	end
	return direct
end

local bun_bin = resolve_bun()
local repo_dir = resolve_repo_dir()
local cli_path = repo_dir .. "/src/cli.tsx"
local dist_bin_path = repo_dir .. "/dist/t3-tern"
local dist_aot_path = repo_dir .. "/dist/t3-tern.aot"
local dist_cli_path = repo_dir .. "/dist/t3-tern.js"

local function build_cli_argv(subargs: { string }): { string }
	local out: { string } = {}
	local env_bin = tern.getenv("T3_TERN_BIN")
	if env_bin and env_bin ~= "" and tern.fs.exists(env_bin) then
		table.insert(out, env_bin)
	elseif tern.fs.exists(dist_bin_path) then
		table.insert(out, dist_bin_path)
	elseif tern.fs.exists(dist_aot_path) then
		table.insert(out, bun_bin)
		table.insert(out, "--aot-program-file")
		table.insert(out, dist_aot_path)
	elseif tern.fs.exists(dist_cli_path) then
		table.insert(out, bun_bin)
		table.insert(out, dist_cli_path)
	elseif tern.fs.exists(cli_path) then
		table.insert(out, bun_bin)
		table.insert(out, "--cwd")
		table.insert(out, repo_dir)
		table.insert(out, "run")
		table.insert(out, cli_path)
	else
		local home = tern.getenv("HOME") or ""
		local local_bin = if home ~= "" then (home .. "/.local/bin/t3-tern") else ""
		if local_bin ~= "" and tern.fs.exists(local_bin) then
			table.insert(out, local_bin)
		else
			table.insert(out, "t3-tern")
		end
	end
	for _, a in subargs do
		table.insert(out, a)
	end
	return out
end

local function quote_arg(s: string): string
	if string.match(s, "^[%w%._/%-%+=:,@]+$") then
		return s
	end
	return "'" .. string.gsub(s, "'", "'\\''") .. "'"
end

local function build_cmd(subargs: { string }): string
	local parts: { string } = {}
	local t3_home = tern.getenv("T3CODE_HOME")
	if t3_home and t3_home ~= "" then
		table.insert(parts, "env")
		table.insert(parts, "T3CODE_HOME=" .. quote_arg(t3_home))
	end
	for _, a in ipairs(build_cli_argv(subargs)) do
		table.insert(parts, quote_arg(a))
	end
	return table.concat(parts, " ")
end

local function run_tern_spawn(tern_args: { string }, subargs: { string })
	local argv: { string } = {}
	for _, a in ipairs(tern_args) do
		table.insert(argv, a)
	end
	table.insert(argv, "--")
	for _, a in ipairs(build_cli_argv(subargs)) do
		table.insert(argv, a)
	end
	tern.process.run(argv)
end

-- ---------------------------------------------------------------------------
-- Core Plugin State
-- ---------------------------------------------------------------------------

local SIDEBAR_MIN_W = 200
local SIDEBAR_MAX_W = 480
local SIDEBAR_DEFAULT_W = 272
local SIDEBAR_STEP_W = 8

local function clamp_sidebar_width(raw: number): number
	local clamped = math.max(SIDEBAR_MIN_W, math.min(SIDEBAR_MAX_W, raw))
	return math.floor((clamped - SIDEBAR_MIN_W) / SIDEBAR_STEP_W + 0.5) * SIDEBAR_STEP_W + SIDEBAR_MIN_W
end

local sidebar_mounted = false
local whichkey_mounted = false
local sidebar_collapsed = false
local sidebar_width = SIDEBAR_DEFAULT_W
local sidebar_group_project = false
local sidebar_needs_only = false
local sidebar_env_filter: string? = nil
local default_open_mode: string = "tsp"
local section_open = { working = true, snoozed = true, settled = false }
do
	local ok, saved = pcall(tern.kv.get, "sidebar_collapsed")
	if ok and type(saved) == "boolean" then
		sidebar_collapsed = saved
	end
	local ok_w, saved_w = pcall(tern.kv.get, "sidebar_width")
	if ok_w and type(saved_w) == "number" then
		sidebar_width = clamp_sidebar_width(saved_w)
	end
	local ok_gp, saved_gp = pcall(tern.kv.get, "sidebar_group_project")
	if ok_gp and type(saved_gp) == "boolean" then
		sidebar_group_project = saved_gp
	end
	local ok_om, saved_om = pcall(tern.kv.get, "default_open_mode")
	if ok_om and (saved_om == "tsp" or saved_om == "acp") then
		default_open_mode = saved_om
	end
	local ok_sec, saved_sec = pcall(tern.kv.get, "sidebar_sections")
	if ok_sec and type(saved_sec) == "table" then
		if type(saved_sec.working) == "boolean" then section_open.working = saved_sec.working end
		if type(saved_sec.snoozed) == "boolean" then section_open.snoozed = saved_sec.snoozed end
		if type(saved_sec.settled) == "boolean" then section_open.settled = saved_sec.settled end
	end
end

local latest_status: { [string]: any } = { connected = false }
local stream_child: any = nil
local stream_restarting = false

-- Bidirectional mapping between T3 Code thread IDs (and special tabs) and open Tern pane IDs
local pane_by_thread: { [string]: number } = {}
local thread_by_pane: { [number]: string } = {}
local pane_mode_by_pane: { [number]: string } = {}
local special_panes: { [string]: number } = {}
local tab_color_applied: { [number]: string } = {}

-- Hydrate pane<->thread bindings persisted across plugin reloads
do
	local ok_pt, saved_pt = pcall(tern.kv.get, "pane_threads")
	if ok_pt and type(saved_pt) == "table" then
		for k, tid in pairs(saved_pt) do
			local pid = tonumber(k)
			if type(pid) == "number" and type(tid) == "string" and tid ~= "" then
				thread_by_pane[pid] = tid
				pane_by_thread[tid] = pid
			end
		end
	end
end

-- Recently visited thread stack for Alt+- / Alt+= back/forward navigation
local recent_thread_history: { string } = {}
local recent_history_idx = 0
local navigating_history = false

-- Previous thread states for edge-triggered OS notifications (skip first snapshot)
local prev_snapshot_seen = false
local prev_needs_you: { [string]: boolean } = {}
local prev_done_badge: { [string]: boolean } = {}
local prev_wf_needs = 0

-- Latest finished shell command per pane for "Send Last Terminal Output"
local last_cmd_by_pane: { [number]: LastCmdInfo } = {}

-- Registered interactive flows populated by `commands.register(api)`
local flows: PluginFlows? = nil

-- ---------------------------------------------------------------------------
-- Thread, Pane, and History Helpers
-- ---------------------------------------------------------------------------

local function persist_sidebar_collapsed(val: boolean)
	sidebar_collapsed = val
	pcall(tern.kv.set, "sidebar_collapsed", val)
end

local function record_thread_visit_history(tid: string)
	if navigating_history or tid == "" then
		return
	end
	if recent_history_idx > 0 and recent_thread_history[recent_history_idx] == tid then
		return
	end
	while #recent_thread_history > recent_history_idx do
		table.remove(recent_thread_history)
	end
	table.insert(recent_thread_history, tid)
	if #recent_thread_history > 40 then
		table.remove(recent_thread_history, 1)
	end
	recent_history_idx = #recent_thread_history
end

local function collect_threads(groups: { any }): { any }
	local out: { any } = {}
	for _, g in ipairs(groups) do
		if type(g) == "table" then
			for _, t in ipairs(g) do
				if type(t) == "table" and type(t.id) == "string" then
					table.insert(out, t)
				end
			end
		end
	end
	return out
end

local function all_listed_threads(): { any }
	return collect_threads({ latest_status.inbox, latest_status.working, latest_status.snoozed, latest_status.settled })
end

local function truncate_utf8(text: string, max_chars: number, suffix: string?): string
	local suf = if suffix ~= nil then suffix else "…"
	if max_chars <= 0 then
		return ""
	end
	if #text <= max_chars then
		return text
	end
	local ok_off, cut_pos = pcall(utf8.offset, text, max_chars + 1)
	if ok_off then
		if cut_pos == nil or cut_pos > #text then
			return text
		end
		return string.sub(text, 1, cut_pos - 1) .. suf
	end
	-- Fallback for strings containing malformed UTF-8: step back off continuation bytes (0x80..0xBF)
	local i = math.min(#text, max_chars)
	while i > 0 do
		local next_b = string.byte(text, i + 1)
		if next_b == nil or next_b < 128 or next_b >= 192 then
			break
		end
		i -= 1
	end
	return string.sub(text, 1, i) .. suf
end

local function normalize_github_item_url(url: string): string?
	local low = string.lower(url)
	local owner, repo, num = string.match(low, "^https?://github%.com/([^/%s]+)/([^/%s]+)/pull/(%d+)")
	if owner and repo and num then
		return "https://github.com/" .. owner .. "/" .. repo .. "/pull/" .. num
	end
	owner, repo, num = string.match(low, "^https?://github%.com/([^/%s]+)/([^/%s]+)/issues/(%d+)")
	if owner and repo and num then
		return "https://github.com/" .. owner .. "/" .. repo .. "/issues/" .. num
	end
	return nil
end

local function find_threads_for_github_url(url: string): { any }
	local target = normalize_github_item_url(url)
	if not target then
		return {}
	end
	local matched: { any } = {}
	for _, t in ipairs(all_listed_threads()) do
		local found = false
		if type(t.prUrls) == "table" then
			for _, u in ipairs(t.prUrls) do
				if type(u) == "string" and normalize_github_item_url(u) == target then
					found = true
					break
				end
			end
		end
		if not found and type(t.issueUrls) == "table" then
			for _, u in ipairs(t.issueUrls) do
				if type(u) == "string" and normalize_github_item_url(u) == target then
					found = true
					break
				end
			end
		end
		if found then
			table.insert(matched, t)
		end
	end
	return matched
end

local function matches_sidebar_filters(t: any): boolean
	if sidebar_needs_only and t.needsYou ~= true then
		return false
	end
	if sidebar_env_filter ~= nil and sidebar_env_filter ~= "" then
		local tid_env = t.environmentId or t.environment
		if tid_env ~= sidebar_env_filter and t.environment ~= sidebar_env_filter then
			return false
		end
	end
	return true
end

local function sidebar_jump_list(): { any }
	local out: { any } = {}
	local inbox_raw = if type(latest_status.inbox) == "table" then latest_status.inbox else {}
	local inbox_filtered: { any } = {}
	for _, t in ipairs(inbox_raw) do
		if type(t) == "table" and type(t.id) == "string" and matches_sidebar_filters(t) then
			table.insert(inbox_filtered, t)
		end
	end
	if sidebar_group_project then
		local order: { string } = {}
		local groups: { [string]: { any } } = {}
		for _, t in ipairs(inbox_filtered) do
			local gname = if type(t.project) == "string" and t.project ~= "" then t.project else "No project"
			if not groups[gname] then
				groups[gname] = {}
				table.insert(order, gname)
			end
			table.insert(groups[gname], t)
		end
		for _, gname in ipairs(order) do
			for _, t in ipairs(groups[gname]) do
				table.insert(out, t)
			end
		end
	else
		for _, t in ipairs(inbox_filtered) do
			table.insert(out, t)
		end
	end
	if section_open.working then
		local working_raw = if type(latest_status.working) == "table" then latest_status.working else {}
		for _, t in ipairs(working_raw) do
			if type(t) == "table" and type(t.id) == "string" and matches_sidebar_filters(t) then
				table.insert(out, t)
			end
		end
	end
	return out
end

local function recent_thread_ids(): { string }
	local out: { string } = {}
	local seen: { [string]: boolean } = {}
	for i = #recent_thread_history, 1, -1 do
		local tid = recent_thread_history[i]
		if not seen[tid] then
			seen[tid] = true
			table.insert(out, tid)
		end
	end
	return out
end

local function is_thread_focused(cx: any, tid: string): boolean
	if not cx or not cx.session then
		return false
	end
	local ok, focused = pcall(function()
		return cx.session:focused()
	end)
	return ok and type(focused) == "number" and thread_by_pane[focused] == tid
end

local function thread_local_cwd(meta: any): string?
	if type(meta) ~= "table" or meta.isRemote == true then
		return nil
	end
	local dir = meta.worktreePath or meta.cwd
	return if type(dir) == "string" and dir ~= "" then dir else nil
end

local function thread_env_id(meta: any): string?
	if type(meta) == "table" and type(meta.environmentId) == "string" and meta.environmentId ~= "" then
		return meta.environmentId
	end
	return nil
end

local function find_thread_meta(tid: string): any
	for _, t in ipairs(all_listed_threads()) do
		if t.id == tid then
			return t
		end
	end
	return nil
end

local function strip_title_env_prefix(title: string): string
	return (string.gsub(title, "^%[[^%]]+%] ", ""))
end

local function find_thread_id_by_title(title: string): string?
	if title == "" then
		return nil
	end
	local clean = strip_title_env_prefix(title)
	for _, t in ipairs(all_listed_threads()) do
		if type(t.title) == "string" then
			local full = tostring(t.project or "") .. " · " .. t.title
			if clean == full or clean == t.title then
				return tostring(t.id)
			end
		end
	end
	return nil
end

local function find_active_thread_id(cx: any): string?
	if cx and cx.session then
		local ok, focused = pcall(function()
			return cx.session:focused()
		end)
		if ok and type(focused) == "number" then
			local tid = thread_by_pane[focused]
			if type(tid) == "string" and tid ~= "" then
				return tid
			end
		end
	end
	if type(latest_status.activeThreadId) == "string" and latest_status.activeThreadId ~= "" then
		return latest_status.activeThreadId
	end
	return nil
end

local function extract_pane_id(res: any): number?
	if type(res) == "number" then
		return res
	end
	if type(res) == "table" then
		if type(res.pane) == "number" then
			return res.pane
		end
		if type(res.id) == "number" then
			return res.id
		end
	end
	return nil
end

local function live_panes_by_id(cx: any): { [number]: any }
	local out: { [number]: any } = {}
	if not cx or not cx.session then
		return out
	end
	for _, p in cx.session:panes() do
		local pid = p.pane or p.id
		if type(pid) == "number" then
			out[pid] = p
		end
	end
	return out
end

local function open_in_tab(cx: any, subargs: { string }, cwd: string?): number?
	if not cx or not cx.layout then
		run_tern_spawn({ "tern", "new", "tab" }, subargs)
		return nil
	end
	local opts: { [string]: any } = { command = build_cmd(subargs) }
	if type(cwd) == "string" and cwd ~= "" then
		opts.cwd = cwd
	end
	return extract_pane_id(cx.layout:new_tab(opts))
end

local function open_in_split(cx: any, subargs: { string }, cwd: string?): number?
	local opts: { [string]: any } = { command = build_cmd(subargs) }
	if type(cwd) == "string" and cwd ~= "" then
		opts.cwd = cwd
	end
	local focused = cx.session:focused()
	if type(focused) == "number" then
		return extract_pane_id(cx.layout:split(focused, "right", opts))
	end
	return open_in_tab(cx, subargs, cwd)
end

local function open_remote_ssh_pane(cx: any, ssh_host: string, dir: string, direction: string, extra_cmd: string?)
	local escaped = string.gsub(dir, "'", "'\\''")
	local remote_body = "cd '" .. escaped .. "'"
	if type(extra_cmd) == "string" and extra_cmd ~= "" then
		remote_body = remote_body .. " && " .. extra_cmd
	end
	remote_body = remote_body .. " && exec $SHELL -l"
	local ssh_cmd = "ssh -t " .. quote_arg(ssh_host) .. " " .. quote_arg(remote_body)
	local focused = cx.session:focused()
	if type(focused) == "number" then
		cx.layout:split(focused, direction, { command = ssh_cmd })
	else
		cx.layout:new_tab({ command = ssh_cmd })
	end
end

local function persist_pane_threads()
	local out: { [string]: string } = {}
	for pid, tid in pairs(thread_by_pane) do
		out[tostring(pid)] = tid
	end
	pcall(tern.kv.set, "pane_threads", out)
end

local function bind_pane_thread(pane_id: number, tid: string)
	local prev_tid = thread_by_pane[pane_id]
	if prev_tid and prev_tid ~= tid and pane_by_thread[prev_tid] == pane_id then
		pane_by_thread[prev_tid] = nil
	end
	pane_by_thread[tid] = pane_id
	thread_by_pane[pane_id] = tid
	persist_pane_threads()
end

local function unbind_pane(pane_id: number)
	local tid = thread_by_pane[pane_id]
	if tid and pane_by_thread[tid] == pane_id then
		pane_by_thread[tid] = nil
	end
	thread_by_pane[pane_id] = nil
	pane_mode_by_pane[pane_id] = nil
	last_cmd_by_pane[pane_id] = nil
	for key, pid in pairs(special_panes) do
		if pid == pane_id then
			special_panes[key] = nil
		end
	end
	if tid ~= nil then
		persist_pane_threads()
	end
end

local function find_pane_for_thread(cx: any, tid: string): number?
	if not cx or not cx.session then
		return nil
	end
	local live_by_id = live_panes_by_id(cx)
	local tracked = pane_by_thread[tid]
	if type(tracked) == "number" and live_by_id[tracked] ~= nil then
		return tracked
	end
	if tracked ~= nil then
		pane_by_thread[tid] = nil
	end

	local meta = find_thread_meta(tid)
	if meta and type(meta.title) == "string" then
		local expected_full = tostring(meta.project or "") .. " · " .. meta.title
		for pid, p in pairs(live_by_id) do
			local title = strip_title_env_prefix(tostring(p.title or ""))
			if title == expected_full or title == meta.title then
				bind_pane_thread(pid, tid)
				return pid
			end
		end
	end
	return nil
end

-- ---------------------------------------------------------------------------
-- Panel Model, IPC, and Navigation
-- ---------------------------------------------------------------------------

local function build_panel_model(): { [string]: any }
	local out: { [string]: any } = {}
	for k, v in pairs(latest_status) do
		out[k] = v
	end
	local jump_ids: { string } = {}
	for i, t in ipairs(sidebar_jump_list()) do
		if i > 9 then
			break
		end
		if type(t) == "table" and type(t.id) == "string" then
			table.insert(jump_ids, t.id)
		end
	end
	out.collapsed = sidebar_collapsed
	out.sidebarWidth = sidebar_width
	out.groupByProject = sidebar_group_project
	out.needsOnly = sidebar_needs_only
	out.envFilter = sidebar_env_filter
	out.jumpOrder = jump_ids
	out.leaderLabel = keymap.format_leader()
	out.workingOpen = section_open.working
	out.snoozedOpen = section_open.snoozed
	out.settledOpen = section_open.settled
	out.defaultOpenMode = default_open_mode
	out.nowMs = os.time() * 1000
	return out
end

local last_provider_accent_css = ""

local function sync_provider_accent_css()
	local accents: { [string]: string } = {}
	local keys: { string } = {}
	local function collect(list: any)
		if type(list) ~= "table" then
			return
		end
		for _, t in ipairs(list) do
			if type(t) == "table" and type(t.providerAccentColor) == "string" then
				local hex = string.match(
					string.lower(t.providerAccentColor),
					"^#([0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f])$"
				)
				if hex and accents[hex] == nil then
					local fg = if t.providerAccentForeground == "#000000" then "#000000" else "#ffffff"
					accents[hex] = fg
					table.insert(keys, hex)
				end
			end
		end
	end
	collect(latest_status.inbox)
	collect(latest_status.working)
	table.sort(keys)
	local parts: { string } = {}
	for _, hex in ipairs(keys) do
		table.insert(
			parts,
			string.format(".t3p-pmark.t3p-pa-%s{background:#%s;color:%s;}", hex, hex, accents[hex])
		)
	end
	local css = table.concat(parts, "\n")
	if css ~= last_provider_accent_css then
		last_provider_accent_css = css
		pcall(tern.css, "t3-provider-accents", css)
	end
end

local function push_panel_updates()
	sync_provider_accent_css()
	if sidebar_mounted then
		pcall(tern.ui.update, "t3_sidebar", build_panel_model())
	end
end

local function send_stream_cmd(payload: { [string]: any }): boolean
	if stream_child == nil then
		return false
	end
	local enc_ok, encoded = pcall(tern.json.encode, payload)
	if not enc_ok or type(encoded) ~= "string" then
		return false
	end
	return pcall(function()
		stream_child:write(encoded .. "\n")
	end)
end

local function toast_from_stream(level: string, msg: string)
	tern.timer(0, function(cx: any)
		if cx then
			cx:toast(level, "T3 Code", msg)
		end
	end)
end

local function is_t3_thread_pane(pid: number, info: any): boolean
	if thread_by_pane[pid] ~= nil then
		return true
	end
	if type(info) == "table" and type(info.title) == "string" then
		local clean = strip_title_env_prefix(info.title)
		if clean == "New thread" or string.sub(clean, 1, 13) == "New thread · " then
			return true
		end
		local matched_tid = find_thread_id_by_title(info.title)
		if matched_tid then
			bind_pane_thread(pid, matched_tid)
			return true
		end
	end
	return false
end

local function find_t3_pane_in_current_tab(cx: any): (number?, number?)
	if not cx or not cx.session then
		return nil, nil
	end
	local focused = cx.session:focused()
	if type(focused) ~= "number" then
		return nil, nil
	end
	local live_by_id = live_panes_by_id(cx)
	local focused_info = live_by_id[focused]
	if is_t3_thread_pane(focused, focused_info) then
		return focused, focused
	end
	local cur_tab = if type(focused_info) == "table" then focused_info.tab else nil
	if type(cur_tab) == "number" then
		for pid, p in pairs(live_by_id) do
			if p.tab == cur_tab and is_t3_thread_pane(pid, p) then
				return pid, focused
			end
		end
	end
	return nil, focused
end

local function open_thread_in_current_tab(cx: any, tid: string, explicit_cwd: string?, explicit_env_id: string?)
	record_thread_visit_history(tid)
	latest_status.activeThreadId = tid
	push_panel_updates()
	local meta = find_thread_meta(tid)
	local env_id = explicit_env_id or thread_env_id(meta)
	local subargs = { "thread", tid, "--pinned" }
	if env_id then
		table.insert(subargs, "--env")
		table.insert(subargs, env_id)
	end
	if not cx or not cx.session then
		run_tern_spawn({ "tern", "split", "@focused", "right" }, subargs)
		return
	end

	local is_remote = type(meta) == "table" and meta.isRemote == true
	local cwd = if is_remote then nil else (explicit_cwd or thread_local_cwd(meta))
	local target_pane, focused = find_t3_pane_in_current_tab(cx)

	if type(target_pane) == "number" then
		local cur_tid = thread_by_pane[target_pane]
		if cur_tid == tid then
			cx.layout:focus(target_pane)
			return
		end
		local cur_meta = if type(cur_tid) == "string" then find_thread_meta(cur_tid) else nil
		local cur_env = thread_env_id(cur_meta)
		local local_env: string? = nil
		if type(latest_status.environments) == "table" then
			for _, e in ipairs(latest_status.environments) do
				if type(e) == "table" and e.isLocal == true and type(e.id) == "string" and e.id ~= "" then
					local_env = e.id
					break
				end
			end
		end
		local norm_cur_env = cur_env or local_env or "local"
		local norm_target_env = env_id or local_env or "local"
		if pane_mode_by_pane[target_pane] ~= "acp" and norm_cur_env == norm_target_env then
			-- Instant in-place switch inside the existing T3 thread pane via mux nav
			local sent = send_stream_cmd({
				cmd = "switch_pane",
				threadId = tid,
				paneId = target_pane,
				environmentId = env_id,
			})
			if sent then
				bind_pane_thread(target_pane, tid)
				cx.layout:focus(target_pane)
				return
			end
		end
		-- Different host/environment, ACP pane, or stream offline: atomically replace pane in current tab
		local opts: { [string]: any } = { command = build_cmd(subargs) }
		if type(cwd) == "string" and cwd ~= "" then
			opts.cwd = cwd
		end
		local opened = extract_pane_id(cx.layout:split(target_pane, "right", opts))
		if type(opened) == "number" then
			unbind_pane(target_pane)
			pcall(function()
				cx.layout:close(target_pane)
			end)
			pane_mode_by_pane[opened] = "tsp"
			bind_pane_thread(opened, tid)
			cx.layout:focus(opened)
			return
		end
	end

	-- Current tab has no T3 thread pane yet: open in a split inside the current tab
	if type(focused) == "number" then
		local opened = open_in_split(cx, subargs, cwd)
		if type(opened) == "number" then
			pane_mode_by_pane[opened] = "tsp"
			bind_pane_thread(opened, tid)
			cx.layout:focus(opened)
			return
		end
	end

	local opened = open_in_tab(cx, subargs, cwd)
	if type(opened) == "number" then
		pane_mode_by_pane[opened] = "tsp"
		bind_pane_thread(opened, tid)
	end
end

local function open_thread_in_tsp(cx: any, tid: string, explicit_cwd: string?, explicit_env_id: string?)
	record_thread_visit_history(tid)
	latest_status.activeThreadId = tid
	push_panel_updates()
	local meta = find_thread_meta(tid)
	local env_id = explicit_env_id or thread_env_id(meta)
	local subargs = { "thread", tid, "--pinned" }
	if env_id then
		table.insert(subargs, "--env")
		table.insert(subargs, env_id)
	end
	if not cx then
		run_tern_spawn({ "tern", "new", "tab" }, subargs)
		return
	end
	local existing = find_pane_for_thread(cx, tid)
	if type(existing) == "number" and pane_mode_by_pane[existing] ~= "acp" then
		cx.layout:focus(existing)
		return
	end
	local is_remote = type(meta) == "table" and meta.isRemote == true
	local cwd = if is_remote then nil else (explicit_cwd or thread_local_cwd(meta))
	local opened = open_in_tab(cx, subargs, cwd)
	if type(opened) == "number" then
		pane_mode_by_pane[opened] = "tsp"
		bind_pane_thread(opened, tid)
	end
end

local function open_thread_in_acp(cx: any, tid: string, explicit_cwd: string?, explicit_env_id: string?)
	record_thread_visit_history(tid)
	latest_status.activeThreadId = tid
	push_panel_updates()
	local meta = find_thread_meta(tid)
	local is_remote = type(meta) == "table" and meta.isRemote == true
	if is_remote then
		if cx then
			cx:toast("info", "T3 Code", "Remote threads open in t3-tern tab")
		end
		open_thread_in_tsp(cx, tid, explicit_cwd, explicit_env_id)
		return
	end
	local cwd = explicit_cwd or thread_local_cwd(meta)
	local acp_cmd = "tern acp t3 --resume " .. quote_arg(tid)
	if not cx then
		tern.process.run({ "tern", "new", "tab", "--", "tern", "acp", "t3", "--resume", tid })
		return
	end
	local existing = find_pane_for_thread(cx, tid)
	if type(existing) == "number" and pane_mode_by_pane[existing] == "acp" then
		cx.layout:focus(existing)
		return
	end
	local opts: { [string]: any } = { command = acp_cmd }
	if type(cwd) == "string" and cwd ~= "" then
		opts.cwd = cwd
	end
	local opened = extract_pane_id(cx.layout:new_tab(opts))
	if type(opened) == "number" then
		pane_mode_by_pane[opened] = "acp"
		bind_pane_thread(opened, tid)
	end
end

local function open_or_focus_thread(cx: any, tid: string, explicit_cwd: string?, explicit_env_id: string?)
	if cx then
		local existing = find_pane_for_thread(cx, tid)
		if type(existing) == "number" then
			record_thread_visit_history(tid)
			latest_status.activeThreadId = tid
			push_panel_updates()
			cx.layout:focus(existing)
			return
		end
	end
	local meta = find_thread_meta(tid)
	local is_remote = type(meta) == "table" and meta.isRemote == true
	if default_open_mode == "acp" and not is_remote then
		open_thread_in_acp(cx, tid, explicit_cwd, explicit_env_id)
		return
	end
	open_thread_in_tsp(cx, tid, explicit_cwd, explicit_env_id)
end

local function toggle_default_open_mode(): string
	default_open_mode = if default_open_mode == "acp" then "tsp" else "acp"
	pcall(tern.kv.set, "default_open_mode", default_open_mode)
	push_panel_updates()
	return default_open_mode
end

local function open_thread_from_meta(cx: any, meta: any): boolean
	if type(meta) ~= "table" or type(meta.id) ~= "string" then
		return false
	end
	open_or_focus_thread(cx, meta.id, thread_local_cwd(meta), thread_env_id(meta))
	return true
end

local function open_or_focus_special_tab(cx: any, kind: string, subcmd: string, expected_title: string)
	if not cx or not cx.session then
		run_tern_spawn({ "tern", "new", "tab" }, { subcmd })
		return
	end
	local live_by_id = live_panes_by_id(cx)
	local tracked = special_panes[kind]
	if type(tracked) == "number" and live_by_id[tracked] ~= nil then
		cx.layout:focus(tracked)
		return
	end
	for pid, p in pairs(live_by_id) do
		if tostring(p.title or "") == expected_title then
			special_panes[kind] = pid
			cx.layout:focus(pid)
			return
		end
	end
	local opened = open_in_tab(cx, { subcmd }, nil)
	if type(opened) == "number" then
		special_panes[kind] = opened
	end
end

local function pick_next_waiting(exclude_tid: string?): WaitingTarget?
	local inbox_list = if type(latest_status.inbox) == "table" then latest_status.inbox else {}
	-- Scan ALL inbox + working threads regardless of collapsed sections or sidebar filters
	-- so Alt+J never misses a waiting question when Working is collapsed.
	local combined = collect_threads({ latest_status.inbox, latest_status.working })

	local function pick_cyclic(items: { any }, pred: (any) -> boolean): any
		local matched: { any } = {}
		local cur_idx = 0
		for _, t in ipairs(items) do
			if pred(t) then
				table.insert(matched, t)
				if exclude_tid and t.id == exclude_tid then
					cur_idx = #matched
				end
			end
		end
		if #matched == 0 then
			return nil
		end
		if cur_idx > 0 then
			if #matched == 1 then
				return nil
			end
			return matched[(cur_idx % #matched) + 1]
		end
		return matched[1]
	end

	-- 1. Pending approval / question / actionable plan (cycles if already on one)
	local urgent = pick_cyclic(combined, function(t)
		return t.needsYou == true
			or t.statusBadge == "approval"
			or t.statusBadge == "input"
			or t.statusBadge == "action"
	end)
	if urgent then
		return { kind = "thread", thread = urgent }
	end

	-- 2. Unread / newly Done threads in Inbox
	local unread = pick_cyclic(inbox_list, function(t)
		return type(t) == "table" and type(t.id) == "string" and (t.unread == true or t.statusBadge == "done")
	end)
	if unread then
		return { kind = "thread", thread = unread }
	end

	-- 3. Workflow questions waiting on you
	if (tonumber(latest_status.workflowNeedsYou) or 0) > 0 then
		return { kind = "workflows", thread = nil }
	end

	-- 4. Next remaining Inbox thread
	local next_inbox = pick_cyclic(inbox_list, function(t)
		return type(t) == "table" and type(t.id) == "string"
	end)
	if next_inbox then
		return { kind = "thread", thread = next_inbox }
	end
	return nil
end

local function open_waiting_target(cx: any, target: WaitingTarget)
	if target.kind == "workflows" then
		open_or_focus_special_tab(cx, "workflows", "workflows", "T3 Code · Workflows")
	else
		open_thread_from_meta(cx, target.thread)
	end
end

local function jump_to_next_waiting(cx: any, exclude_tid: string?, empty_toast: string?)
	local target = pick_next_waiting(exclude_tid)
	if not target then
		if cx then
			cx:toast("info", "T3 Code", empty_toast or "Inbox Zero — nothing waiting on you")
		end
		return
	end
	open_waiting_target(cx, target)
end

local function step_sidebar_thread(cx: any, delta: number)
	local list = sidebar_jump_list()
	if #list == 0 then
		return
	end
	local cur = find_active_thread_id(cx)
	local cur_idx = 0
	for i, t in ipairs(list) do
		if t.id == cur then
			cur_idx = i
			break
		end
	end
	local next_idx = if cur_idx == 0
		then (if delta > 0 then 1 else #list)
		else (((cur_idx - 1 + delta) % #list) + #list) % #list + 1
	open_thread_from_meta(cx, list[next_idx])
end

local function step_recent_history(cx: any, delta: number)
	if #recent_thread_history < 2 then
		return
	end
	local idx = recent_history_idx + delta
	while idx >= 1 and idx <= #recent_thread_history do
		local tid = recent_thread_history[idx]
		local meta = find_thread_meta(tid)
		if type(meta) == "table" then
			recent_history_idx = idx
			navigating_history = true
			open_thread_from_meta(cx, meta)
			navigating_history = false
			return
		end
		idx = idx + delta
	end
end

-- ---------------------------------------------------------------------------
-- Tab Colors & Edge-Triggered OS Notifications
-- ---------------------------------------------------------------------------

local function sync_tab_colors_and_notifications(cx: any)
	if not cx or not cx.session or not cx.layout then
		return
	end

	-- 1. Live tab color indicator (orange = needs approval/input > green = unseen done > nil)
	-- Aggregate across all T3 panes in each tab so multi-pane tabs never oscillate,
	-- and only clear tab colors that we previously applied so manual user colors stay intact.
	local focused_pane = cx.session:focused()
	local desired_by_tab: { [number]: string } = {}
	local color_priority: { [string]: number } = { orange = 2, green = 1 }
	for tid, pid in pairs(pane_by_thread) do
		local ok_tab, tab_id = pcall(function()
			return cx.session:tab_of(pid)
		end)
		if ok_tab and type(tab_id) == "number" then
			local meta = find_thread_meta(tid)
			local desired: string? = nil
			if type(meta) == "table" then
				if meta.needsYou then
					desired = "orange"
				elseif meta.statusBadge == "done" and pid ~= focused_pane then
					desired = "green"
				end
			end
			if desired ~= nil then
				local prev = desired_by_tab[tab_id]
				if prev == nil or (color_priority[desired] or 0) > (color_priority[prev] or 0) then
					desired_by_tab[tab_id] = desired
				end
			end
		end
	end

	for tab_id, desired in pairs(desired_by_tab) do
		if tab_color_applied[tab_id] ~= desired then
			tab_color_applied[tab_id] = desired
			pcall(function()
				cx.layout:color_tab(tab_id, desired)
			end)
		end
	end

	local tabs_to_clear: { number } = {}
	for tab_id, applied in pairs(tab_color_applied) do
		if applied ~= nil and applied ~= "" and desired_by_tab[tab_id] == nil then
			table.insert(tabs_to_clear, tab_id)
		end
	end
	for _, tab_id in ipairs(tabs_to_clear) do
		tab_color_applied[tab_id] = nil
		pcall(function()
			cx.layout:color_tab(tab_id, nil)
		end)
	end

	-- 2. Edge-triggered native OS notifications
	-- Keep prior state for threads whose host is temporarily offline so reconnecting never
	-- triggers a duplicate notification storm; only clear when a thread is seen not needing/done.
	for _, t in ipairs(all_listed_threads()) do
		local tid = tostring(t.id)
		local is_needs = t.needsYou == true
		local is_done = t.statusBadge == "done"

		if prev_snapshot_seen then
			if is_needs and not prev_needs_you[tid] then
				local existing = find_pane_for_thread(cx, tid)
				pcall(function()
					cx:notify({
						id = "t3_thread:" .. tid,
						title = "Approval needed · " .. tostring(t.project or "T3 Code"),
						body = tostring(t.title or "A thread is waiting for your input"),
						pane = existing,
					})
				end)
			elseif is_done and not prev_done_badge[tid] then
				local existing = find_pane_for_thread(cx, tid)
				-- Skip duplicate OS Done toast when the thread's pane is already focused.
				if not (existing ~= nil and existing == focused_pane) then
					pcall(function()
						cx:notify({
							id = "t3_thread:" .. tid,
							title = "Done · " .. tostring(t.project or "T3 Code"),
							body = tostring(t.title or "Turn finished"),
							sound = false,
							pane = existing,
						})
					end)
				end
			end
		end

		prev_needs_you[tid] = is_needs
		prev_done_badge[tid] = is_done
	end

	local wf_needs = tonumber(latest_status.workflowNeedsYou) or 0
	if prev_snapshot_seen and wf_needs > prev_wf_needs then
		pcall(function()
			cx:notify({
				id = "t3_workflows",
				title = "T3 Code Workflow needs you",
				body = string.format("%d workflow question(s) or paused run(s) waiting", wf_needs),
				pane = special_panes["workflows"],
			})
		end)
	end

	prev_wf_needs = wf_needs
	prev_snapshot_seen = true
end

-- ---------------------------------------------------------------------------
-- Status Stream Subprocess
-- ---------------------------------------------------------------------------

local function start_window_stream()
	if stream_child ~= nil then
		return
	end
	local function schedule_stream_reconnect()
		if not stream_restarting then
			stream_restarting = true
			tern.timer(5000, function()
				stream_restarting = false
				start_window_stream()
			end)
		end
	end
	local last_stderr: string? = nil
	local ok, handle = pcall(tern.process.spawn, build_cli_argv({ "status-stream" }), {
		cwd = repo_dir,
		split = "lines" :: "lines",
		stdout = function(line: string)
			local dec_ok, msg = pcall(tern.json.decode, line)
			if not dec_ok or type(msg) ~= "table" then
				return
			end
			if msg.event == "thread_created" and type(msg.threadId) == "string" then
				local tid = tostring(msg.threadId)
				local cwd = if type(msg.cwd) == "string" then msg.cwd else nil
				local env_id = if type(msg.environmentId) == "string" then msg.environmentId else nil
				tern.timer(0, function(cx: any)
					if cx then
						open_or_focus_thread(cx, tid, cwd, env_id)
					end
				end)
				return
			elseif msg.event == "thread_create_error" then
				toast_from_stream("error", tostring(msg.error or "Failed to create thread"))
				return
			elseif msg.event == "env_added" then
				toast_from_stream("info", "Connected to " .. tostring(msg.label or msg.environmentId or "remote host"))
				return
			elseif msg.event == "env_error" then
				toast_from_stream("error", tostring(msg.error or "Failed to connect remote host"))
				return
			elseif msg.event == "env_synced" then
				local paired_n = tonumber(msg.pairedCount) or 0
				local removed_n = tonumber(msg.removedCount) or 0
				local summary = if removed_n > 0
					then string.format("Peer sync complete (%d paired, %d removed)", paired_n, removed_n)
					else string.format("Peer sync complete (%d newly paired)", paired_n)
				toast_from_stream("info", summary)
				return
			elseif msg.event == "open_thread" and type(msg.threadId) == "string" then
				local tid = tostring(msg.threadId)
				local env_id = if type(msg.environmentId) == "string" then msg.environmentId else nil
				tern.timer(0, function(cx: any)
					if cx then
						open_or_focus_thread(cx, tid, nil, env_id)
					end
				end)
				return
			elseif msg.event == "send_ok" then
				toast_from_stream("success", tostring(msg.message or "Sent to T3 Code thread"))
				return
			elseif msg.event == "send_error" then
				toast_from_stream("error", tostring(msg.error or "Failed to send"))
				return
			elseif msg.event == "approval_sent" then
				return
			elseif msg.event == "approval_error" then
				toast_from_stream("error", tostring(msg.error or "Failed to send approval"))
				return
			elseif msg.event == "search_threads_result" then
				local query_str = tostring(msg.query or "")
				local raw_matches = if type(msg.matches) == "table" then msg.matches else {}
				local err_str = if type(msg.error) == "string" then msg.error else nil
				tern.timer(0, function(cx: any)
					if not cx then
						return
					end
					if err_str and err_str ~= "" then
						cx:toast("error", "T3 Code", "Search failed: " .. err_str)
						return
					end
					if #raw_matches == 0 then
						cx:toast("info", "T3 Code", string.format("No message matches for “%s”", query_str))
						return
					end
					local pick_items: { any } = {}
					for _, m in ipairs(raw_matches) do
						if type(m) == "table" and type(m.threadId) == "string" then
							local proj = tostring(m.project or "")
							local ttl = tostring(m.title or m.threadId)
							local snip = truncate_utf8((string.gsub(tostring(m.snippet or ""), "%s+", " ")), 89, "…")
							table.insert(pick_items, {
								label = if proj ~= "" then (ttl .. " · " .. proj) else ttl,
								detail = snip,
								icon = "search",
								threadId = m.threadId,
								environmentId = m.environmentId,
							})
						end
					end
					cx:pick({
						placeholder = string.format("Matches for “%s” (%d)…", query_str, #pick_items),
						icon = "search",
						action = "open",
						items = pick_items,
					}):next(function(choice: any, _cerr: any, ncx: any)
						if type(choice) == "table" and type(choice.threadId) == "string" and ncx then
							open_or_focus_thread(ncx, choice.threadId, nil, choice.environmentId)
						end
					end)
				end)
				return
			elseif msg.event == "cmd_error" then
				toast_from_stream("error", tostring(msg.error or "Command failed"))
				return
			elseif msg.event == "triage_undone" then
				toast_from_stream("info", tostring(msg.label or "Undone"))
				return
			elseif msg.event == "triage_undo_error" then
				toast_from_stream("info", tostring(msg.error or "Nothing to undo"))
				return
			elseif msg.event == "next_waiting_thread" then
				local exclude_tid = if type(msg.excludeThreadId) == "string" then msg.excludeThreadId else nil
				tern.timer(0, function(cx: any)
					if cx then
						jump_to_next_waiting(cx, exclude_tid, "Sent · Inbox Zero!")
					end
				end)
				return
			elseif msg.event == "new_thread_prompt" then
				local pid = if type(msg.projectId) == "string" and msg.projectId ~= "" then msg.projectId else nil
				local eid = if type(msg.environmentId) == "string" and msg.environmentId ~= "" then msg.environmentId else nil
				tern.timer(0, function(cx: any)
					if cx and flows then
						flows.run_quick_new_thread(cx, pid, eid)
					end
				end)
				return
			end

			-- Plugin owns `activeThreadId` (updated on focus/open/split) so status ticks
			-- and multi-host merges never overwrite the last-focused thread with the last-opened one.
			local prev_active = latest_status.activeThreadId
			latest_status = msg
			if type(prev_active) == "string" and prev_active ~= "" then
				latest_status.activeThreadId = prev_active
			end
			push_panel_updates()
			pcall(tern.chrome.refresh)
			tern.timer(0, function(cx: any)
				sync_tab_colors_and_notifications(cx)
			end)
		end,
		stderr = function(line: string)
			if line ~= "" and not string.match(line, "^Bun v") then
				last_stderr = line
			end
		end,
		exit = function(res: any)
			stream_child = nil
			latest_status = {
				connected = false,
				error = last_stderr or ("status stream exited (" .. tostring(res.status) .. ")"),
			}
			push_panel_updates()
			pcall(tern.chrome.refresh)
			schedule_stream_reconnect()
		end,
	})
	if ok then
		stream_child = handle
	else
		latest_status = { connected = false, error = tostring(handle) }
		push_panel_updates()
		pcall(tern.chrome.refresh)
		schedule_stream_reconnect()
	end
end

-- ---------------------------------------------------------------------------
-- Sidebar & Popover Panel Events & Mounting
-- ---------------------------------------------------------------------------

local THREAD_ACTION_CMDS: { [string]: { cmd: string, hours: number? } } = {
	settle = { cmd = "settle" },
	unsettle = { cmd = "unsettle" },
	snooze1h = { cmd = "snooze", hours = 1 },
	snoozeinf = { cmd = "snooze" },
	unsnooze = { cmd = "unsnooze" },
	stop = { cmd = "stop" },
	archive = { cmd = "archive" },
	pin = { cmd = "pin" },
	unpin = { cmd = "unpin" },
	mark_unread = { cmd = "mark_unread" },
	fork = { cmd = "fork" },
}

local function handle_panel_event(ev: any, cx: any)
	if type(ev) ~= "table" then
		return
	end
	local key = tostring(ev.key or "")
	local action = tostring(ev.ev or "")
	local value = tostring(ev.value or "")

	if key == "panel" then
		if action == "hide-sidebar" then
			persist_sidebar_collapsed(true)
			push_panel_updates()
			return
		elseif action == "show-sidebar" then
			persist_sidebar_collapsed(false)
			push_panel_updates()
			return
		elseif action == "resize-sidebar" then
			local parsed = tonumber(value)
			if parsed then
				sidebar_width = clamp_sidebar_width(parsed)
				pcall(tern.kv.set, "sidebar_width", sidebar_width)
			end
			return
		elseif action == "toggle-group-project" then
			sidebar_group_project = (value == "1")
			pcall(tern.kv.set, "sidebar_group_project", sidebar_group_project)
			push_panel_updates()
			return
		elseif action == "toggle-needs-only" then
			sidebar_needs_only = (value == "1")
			push_panel_updates()
			return
		elseif action == "set-env-filter" then
			sidebar_env_filter = if value ~= "" then value else nil
			push_panel_updates()
			return
		elseif action == "section-toggle" then
			if value == "working" then
				section_open.working = not section_open.working
			elseif value == "snoozed" then
				section_open.snoozed = not section_open.snoozed
			elseif value == "settled" then
				section_open.settled = not section_open.settled
			end
			pcall(tern.kv.set, "sidebar_sections", section_open)
			push_panel_updates()
			return
		elseif action == "refresh" then
			send_stream_cmd({ cmd = "refresh" })
		elseif action == "new-thread" then
			if cx and flows then
				flows.run_quick_new_thread(cx)
			else
				run_tern_spawn({ "tern", "new", "tab" }, { "--pinned" })
			end
		elseif action == "open-workflows" then
			open_or_focus_special_tab(cx, "workflows", "workflows", "T3 Code · Workflows")
		elseif action == "open-limits" then
			open_or_focus_special_tab(cx, "limits", "limits", "T3 Code · Limits & Usage")
		elseif action == "open-schedules" then
			open_or_focus_special_tab(cx, "schedules", "schedules", "T3 Code · Scheduled Tasks")
		elseif action == "open-git" then
			if cx then cx:action("plugin.t3code.git_block") end
		elseif action == "open-review" then
			if cx then cx:action("plugin.t3code.review_changes") end
		elseif action == "open-shell" then
			if cx then cx:action("plugin.t3code.open_worktree_shell") end
		elseif action == "connect-host" then
			if cx and flows then
				flows.run_connect_remote_host(cx)
			end
		elseif action == "reconnect-host" then
			send_stream_cmd({ cmd = "env_reconnect", environmentId = if value ~= "" then value else nil })
		end
		return
	end

	if key ~= "thread" or value == "" then
		return
	end

	local meta = find_thread_meta(value)
	local env_id = thread_env_id(meta)
	local cwd = thread_local_cwd(meta)

	if action == "select" then
		-- If the current tab already has a T3 thread/draft pane and this thread isn't open elsewhere,
		-- switch in-place in the current tab; otherwise focus its existing tab or open a new tab.
		local t3_pane, _ = find_t3_pane_in_current_tab(cx)
		local existing = find_pane_for_thread(cx, value)
		if type(t3_pane) == "number" and existing == nil then
			open_thread_in_current_tab(cx, value, cwd, env_id)
		else
			open_or_focus_thread(cx, value, cwd, env_id)
		end
	elseif action == "open_here" then
		open_thread_in_current_tab(cx, value, cwd, env_id)
	elseif action == "open_tab" then
		open_or_focus_thread(cx, value, cwd, env_id)
	elseif action == "open_acp" then
		open_thread_in_acp(cx, value, cwd, env_id)
	elseif action == "open_tsp" then
		open_thread_in_tsp(cx, value, cwd, env_id)
	elseif action == "split" then
		latest_status.activeThreadId = value
		push_panel_updates()
		local subargs = { "thread", value, "--pinned" }
		if env_id then
			table.insert(subargs, "--env")
			table.insert(subargs, env_id)
		end
		if cx then
			local opened = open_in_split(cx, subargs, cwd)
			if type(opened) == "number" then
				bind_pane_thread(opened, value)
			end
		else
			run_tern_spawn({ "tern", "split", "@focused", "right" }, subargs)
		end
	elseif action == "rename" then
		if flows then
			flows.prompt_rename_thread(cx, value)
		end
	else
		local spec = THREAD_ACTION_CMDS[action]
		if spec then
			local payload: { [string]: any } = { cmd = spec.cmd, threadId = value }
			if spec.hours ~= nil then
				payload.hours = spec.hours
			end
			send_stream_cmd(payload)
		end
	end
end

local function mount_sidebar_panel()
	if sidebar_mounted then
		return
	end
	local ok = pcall(tern.ui.mount, "t3_sidebar", {
		ui = "main",
		slot = "sidebar.panel" :: "sidebar.panel",
		model = build_panel_model(),
		event = handle_panel_event,
		closed = function(_reason: any)
			sidebar_mounted = false
		end,
	})
	if ok then
		sidebar_mounted = true
	end
end

local function adjust_sidebar_width(delta: number?)
	if delta == nil then
		sidebar_width = SIDEBAR_DEFAULT_W
	else
		sidebar_width = clamp_sidebar_width(sidebar_width + delta)
	end
	pcall(tern.kv.set, "sidebar_width", sidebar_width)
	if sidebar_collapsed then
		persist_sidebar_collapsed(false)
	end
	push_panel_updates()
	return sidebar_width
end

local function unmount_whichkey()
	if whichkey_mounted then
		whichkey_mounted = false
		pcall(tern.ui.unmount, "t3_whichkey")
	end
end

local function build_whichkey_model(cx: any): { [string]: any }
	local wk_data = keymap.build_whichkey_data()
	local active_tid = find_active_thread_id(cx)
	local active_meta = if active_tid then find_thread_meta(active_tid) else nil
	local jumps: { any } = {}
	for i, t in ipairs(sidebar_jump_list()) do
		if i > 9 then
			break
		end
		if type(t) == "table" and type(t.id) == "string" then
			table.insert(jumps, {
				idx = i,
				id = t.id,
				title = tostring(t.title or t.id),
				needsYou = t.needsYou == true,
			})
		end
	end
	return {
		leaderChord = keymap.get_leader(),
		leaderLabel = keymap.format_leader(),
		activeThreadTitle = if type(active_meta) == "table" then active_meta.title else nil,
		activeThreadProject = if type(active_meta) == "table" then active_meta.project else nil,
		needsYouCount = tonumber(latest_status.needsYouThreads) or 0,
		columns = wk_data.columns,
		jumps = jumps,
		keyMap = wk_data.keyMap,
	}
end

local function open_whichkey(cx: any)
	if whichkey_mounted then
		unmount_whichkey()
		-- Pressing the leader chord again while Which-Key is open jumps straight to T3 Hub
		tern.timer(0, function(tcx: any)
			if tcx then
				keymap.run_command_by_id(tcx, "quick_switch")
			end
		end)
		return
	end
	local ok = pcall(tern.ui.mount, "t3_whichkey", {
		ui = "whichkey",
		slot = "overlay.modal" :: "overlay.modal",
		model = build_whichkey_model(cx),
		event = function(ev: any, _ecx: any)
			if type(ev) ~= "table" then
				return
			end
			if ev.ev == "close" then
				unmount_whichkey()
				return
			end
			if ev.ev == "run" and type(ev.value) == "string" and ev.value ~= "" then
				local cmd_id = ev.value
				unmount_whichkey()
				tern.timer(0, function(tcx: any)
					if tcx then
						keymap.run_command_by_id(tcx, cmd_id)
					end
				end)
			end
		end,
		closed = function(_reason: any)
			whichkey_mounted = false
		end,
	})
	if ok then
		whichkey_mounted = true
	end
end

local function toggle_sidebar_panel()
	if not sidebar_mounted then
		persist_sidebar_collapsed(false)
		mount_sidebar_panel()
	else
		persist_sidebar_collapsed(not sidebar_collapsed)
		push_panel_updates()
	end
end

-- ---------------------------------------------------------------------------
-- Window Event Listeners
-- ---------------------------------------------------------------------------

tern.on("notification_action", function(ev: any, cx: any)
	if type(ev) ~= "table" or not cx then
		return
	end
	local nid = tostring(ev.id or "")
	if nid == "t3_workflows" then
		open_or_focus_special_tab(cx, "workflows", "workflows", "T3 Code · Workflows")
		return
	end
	local tid = string.match(nid, "^t3_thread:(.+)$")
	if tid then
		open_or_focus_thread(cx, tid, nil)
	end
end)

tern.on("command_finished", function(ev: any, cx: any)
	if type(ev) ~= "table" or type(ev.pane) ~= "number" then
		return
	end
	local cwd: string? = nil
	if cx and cx.session then
		local info = cx.session:pane(ev.pane)
		if info and type(info.cwd) == "string" then
			cwd = info.cwd
		end
	end
	last_cmd_by_pane[ev.pane] = {
		command = tostring(ev.command or ev.line or ""),
		status = if type(ev.status) == "number" then ev.status else nil,
		cwd = cwd,
	}
end)

tern.on("focus", function(ev: any, cx: any)
	if type(ev) ~= "table" or type(ev.pane) ~= "number" then
		return
	end
	local tid: string? = thread_by_pane[ev.pane]
	if not tid and cx and cx.session then
		local info = cx.session:pane(ev.pane)
		if info and type(info.title) == "string" then
			local matched = find_thread_id_by_title(info.title)
			if matched then
				tid = matched
				bind_pane_thread(ev.pane, matched)
			end
		end
	end
	if not tid then
		return
	end
	local active_tid: string = tid
	record_thread_visit_history(active_tid)
	if latest_status.activeThreadId ~= active_tid then
		latest_status.activeThreadId = active_tid
		push_panel_updates()
	end
	local meta = find_thread_meta(active_tid)
	if type(meta) == "table" and (meta.unread == true or meta.statusBadge == "done") then
		send_stream_cmd({ cmd = "visit", threadId = tid })
	end
	local ok_tab, tab_id = pcall(function()
		return cx.session:tab_of(ev.pane)
	end)
	if ok_tab and type(tab_id) == "number" and tab_color_applied[tab_id] == "green" then
		local keep_green = false
		for other_tid, other_pid in pairs(pane_by_thread) do
			if other_pid ~= ev.pane then
				local ok_ot, other_tab = pcall(function()
					return cx.session:tab_of(other_pid)
				end)
				if ok_ot and other_tab == tab_id then
					local other_meta = find_thread_meta(other_tid)
					if type(other_meta) == "table" and other_meta.statusBadge == "done" then
						keep_green = true
						break
					end
				end
			end
		end
		if not keep_green then
			tab_color_applied[tab_id] = nil
			pcall(function()
				cx.layout:color_tab(tab_id, nil)
			end)
		end
	end
end)

tern.on("title", function(ev: any, cx: any)
	if type(ev) ~= "table" or type(ev.pane) ~= "number" or type(ev.title) ~= "string" then
		return
	end
	if ev.title == "T3 Code · Workflows" then
		special_panes["workflows"] = ev.pane
		return
	elseif ev.title == "T3 Code · Limits & Usage" then
		special_panes["limits"] = ev.pane
		return
	elseif ev.title == "T3 Code · Scheduled Tasks" then
		special_panes["schedules"] = ev.pane
		return
	end
	local pid = ev.pane
	local bound_tid = thread_by_pane[pid]
	if bound_tid == nil then
		return
	end
	local tid = find_thread_id_by_title(ev.title)
	if tid and tid ~= bound_tid then
		bind_pane_thread(pid, tid)
		bound_tid = tid
	end
	if cx and cx.session then
		local ok_f, focused = pcall(function()
			return cx.session:focused()
		end)
		if ok_f and focused == pid and latest_status.activeThreadId ~= bound_tid then
			latest_status.activeThreadId = bound_tid
			push_panel_updates()
		end
	end
end)

tern.on("pane_closed", function(ev: any, _cx: any)
	if type(ev) == "table" and type(ev.pane) == "number" then
		unbind_pane(ev.pane)
	end
end)

tern.on("window_start", function(cx)
	mount_sidebar_panel()
	tern.timer(400, function(tcx: any)
		if tcx then
			keymap.run_check_keybinds(tcx, true)
		end
	end)
end)

tern.on("unload", function()
	unmount_whichkey()
	if sidebar_mounted then
		pcall(tern.ui.unmount, "t3_sidebar")
		sidebar_mounted = false
	end
	if stream_child ~= nil then
		pcall(function()
			stream_child:close_stdin()
			stream_child:kill()
		end)
		stream_child = nil
	end
end)

-- ---------------------------------------------------------------------------
-- Wire Modules & Boot
-- ---------------------------------------------------------------------------

local api: PluginApi = {
	keymap = keymap,
	truncate_utf8 = truncate_utf8,
	build_cli_argv = build_cli_argv,
	get_status = function()
		return latest_status
	end,
	get_thread_for_pane = function(pane_id: number): string?
		return thread_by_pane[pane_id]
	end,
	get_special_kind_for_pane = function(pane_id: number): string?
		for kind, pid in pairs(special_panes) do
			if pid == pane_id then
				return kind
			end
		end
		return nil
	end,
	get_last_cmd = function(pane_id: number)
		return last_cmd_by_pane[pane_id]
	end,
	recent_thread_ids = recent_thread_ids,
	all_listed_threads = all_listed_threads,
	find_threads_for_github_url = find_threads_for_github_url,
	sidebar_jump_list = sidebar_jump_list,
	find_thread_meta = find_thread_meta,
	find_active_thread_id = find_active_thread_id,
	is_thread_focused = is_thread_focused,
	thread_local_cwd = thread_local_cwd,
	thread_env_id = thread_env_id,
	open_in_tab = open_in_tab,
	open_in_split = open_in_split,
	open_remote_ssh_pane = open_remote_ssh_pane,
	open_or_focus_thread = open_or_focus_thread,
	open_thread_in_current_tab = open_thread_in_current_tab,
	open_thread_in_acp = open_thread_in_acp,
	open_thread_in_tsp = open_thread_in_tsp,
	get_default_open_mode = function(): string
		return default_open_mode
	end,
	toggle_default_open_mode = toggle_default_open_mode,
	open_thread_from_meta = open_thread_from_meta,
	open_or_focus_special_tab = open_or_focus_special_tab,
	pick_next_waiting = pick_next_waiting,
	open_waiting_target = open_waiting_target,
	jump_to_next_waiting = jump_to_next_waiting,
	step_sidebar_thread = step_sidebar_thread,
	step_recent_history = step_recent_history,
	send_stream_cmd = send_stream_cmd,
	toggle_sidebar_panel = toggle_sidebar_panel,
	adjust_sidebar_width = adjust_sidebar_width,
	on_leader_changed = function()
		push_panel_updates()
	end,
}

local registered_flows = commands_mod.register(api)
flows = registered_flows
integrations_mod.register(api, registered_flows)
keymap.register_handler("leader_menu", open_whichkey)
keymap.register_all()
chrome_mod.register(api, registered_flows)

start_window_stream()
mount_sidebar_panel()
