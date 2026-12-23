--!strict
-- Deeper bidirectional Tern <-> T3 Code integrations:
--   * Request-ID-verified cross-tab Answer / Approve (`approve_pending`)
--   * Context-aware Send Context (`send_context`: selection -> browser -> notebook -> terminal)
--   * Board card -> T3 Code worktree thread (`board_card_to_thread`)
--   * Tern Browser snapshot & element picker -> T3 thread
--   * Jupyter Notebook cell / traceback -> T3 thread
--   * Layout helpers: park settled T3 tabs, float/dock active T3 thread, sidebar width commands
-- All shortcut chords live in `plugin/keymap.json` and are bound via `api.keymap`.

local types = require("./types")
type PluginApi = types.PluginApi
type PluginFlows = types.PluginFlows

local M = {}

local function format_browser_error(res: any, err: any, fallback: string): string
	if type(res) == "table" and res.error ~= nil then
		if type(res.error) == "table" and type(res.error.message) == "string" and res.error.message ~= "" then
			return res.error.message
		end
		return tostring(res.error)
	end
	if err ~= nil then
		if type(err) == "table" and type(err.message) == "string" and err.message ~= "" then
			return err.message
		end
		return tostring(err)
	end
	return fallback
end

local function path_within_root(path: string, root: string): boolean
	local norm_path = if path == "/" then "/" else (string.gsub(path, "/+$", ""))
	local norm_root = if root == "/" then "/" else (string.gsub(root, "/+$", ""))
	if norm_root == "" or norm_path == "" then
		return false
	end
	if norm_root == "/" then
		return string.sub(norm_path, 1, 1) == "/"
	end
	return norm_path == norm_root or string.sub(norm_path, 1, #norm_root + 1) == norm_root .. "/"
end

local function list_pending_waiting_threads(api: PluginApi): { any }
	local out: { any } = {}
	for _, t in ipairs(api.all_listed_threads()) do
		if type(t.pendingRequest) == "table" or t.statusBadge == "approval" or t.needsYou == true then
			table.insert(out, t)
		end
	end
	return out
end

local function send_to_thread(api: PluginApi, tid: string, text: string, source_label: string)
	local meta = api.find_thread_meta(tid)
	local target_title = if type(meta) == "table" and type(meta.title) == "string" and meta.title ~= ""
		then meta.title
		else tid
	api.send_stream_cmd({
		cmd = "stage_context",
		threadId = tid,
		environmentId = if meta then api.thread_env_id(meta) else nil,
		text = text,
		successMessage = string.format("%s → “%s” (composer)", source_label, target_title),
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

function M.register(api: PluginApi, flows: PluginFlows)
	local km = api.keymap

	local function trim_text(text: string, max_len: number): string
		return api.truncate_utf8(text, max_len, "\n…(truncated)")
	end

	-- 1. Request-ID-verified Answer / Approve from any Tern tab (`<leader> A`)
	km.register_handler("approve_pending", function(cx: any)
		local pending = list_pending_waiting_threads(api)
		if #pending == 0 then
			cx:toast("info", "T3 Code", "No pending requests waiting on you")
			return
		end

		local function handle_target(target: any, cur_cx: any)
			local req = if type(target.pendingRequest) == "table" then target.pendingRequest else nil
			local title = tostring(target.title or target.id)
			-- Questions, secrets, plans, or requests missing an id open the thread tab directly
			if not req or req.kind ~= "approval" or type(req.id) ~= "string" or req.id == "" then
				api.open_thread_from_meta(cur_cx, target)
				return
			end

			local summary = tostring(req.summary or "")
			local needs_inspect = (req.multiline == true) or (req.truncated == true) or (summary == "")
			local group_hdr = if summary ~= ""
				then ("Command: " .. summary)
				else ("Approval · " .. title)

			local open_row = {
				label = if needs_inspect
					then "Open thread to read full command"
					else "Open thread tab instead",
				detail = title,
				group = group_hdr,
				icon = "sidebar",
				decision = "open",
			}
			local allow_once = {
				label = "Allow once",
				detail = title,
				group = group_hdr,
				icon = "check",
				decision = "accept",
			}
			local allow_session = {
				label = "Allow for session",
				detail = title,
				group = group_hdr,
				icon = "sparkle",
				decision = "acceptForSession",
			}
			local deny_row = {
				label = "Deny",
				detail = title,
				group = group_hdr,
				icon = "x",
				decision = "decline",
			}

			local items: { any } = if needs_inspect
				then { open_row, allow_once, allow_session, deny_row }
				else { allow_once, allow_session, deny_row, open_row }

			cur_cx:pick({
				placeholder = string.format("Approval on “%s”…", title),
				icon = "check",
				action = "decide",
				items = items,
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
					approvalRequestId = req.id,
					decision = choice.decision,
				})
				if not sent and c2 then
					c2:toast("error", "T3 Code", "Status stream offline — open thread to approve")
				end
			end)
		end

		if #pending == 1 then
			handle_target(pending[1], cx)
			return
		end

		local items: { any } = {}
		for _, t in ipairs(pending) do
			local req = if type(t.pendingRequest) == "table" then t.pendingRequest else nil
			local detail_str = if req and type(req.summary) == "string" and req.summary ~= ""
				then string.format("%s · %s", tostring(t.statusBadgeLabel or "Waiting"), req.summary)
				else tostring(t.statusBadgeLabel or "Needs you")
			table.insert(items, {
				label = tostring(t.title or t.id) .. " · " .. tostring(t.project or "No project"),
				detail = detail_str,
				icon = "bell",
				thread = t,
			})
		end
		cx:pick({
			placeholder = "Select T3 thread needing you…",
			icon = "bell",
			action = "inspect",
			items = items,
		}):next(function(picked: any, _err: any, c2: any)
			if type(picked) == "table" and picked.thread then
				handle_target(picked.thread, c2)
			end
		end)
	end)

	-- Helper: capture browser snapshot -> active thread
	local function run_send_browser_snapshot(cx: any, target_block: number?): boolean
		local tid = api.find_active_thread_id(cx)
		if not tid then
			cx:toast("warning", "T3 Code", "No active T3 Code thread")
			return false
		end
		if not cx.browser or not cx.browser.call then
			return false
		end
		local block = target_block
		if block == nil then
			local bpanes = find_browser_panes(cx)
			block = if #bpanes > 0 then bpanes[1].pane else nil
		end
		if block == nil then
			return false
		end
		local ok_call, aw = pcall(function()
			return cx.browser:call({ op = "snapshot", block = block })
		end)
		if not ok_call or not aw then
			return false
		end
		aw:next(function(res: any, err: any, c2: any)
			local data = if type(res) == "table" and type(res.ok) == "table" then res.ok else nil
			if err or type(res) ~= "table" or res.error or not data then
				if c2 then
					c2:toast("warning", "T3 Code", format_browser_error(res, err, "No browser snapshot available"))
				end
				return
			end
			local url = tostring(data.url or "")
			local title = tostring(data.title or "Tern Browser")
			local snap_text = if type(data.snapshot) == "string"
				then data.snapshot
				elseif type(data.text) == "string" then data.text
				else tern.json.encode(data)
			local payload = string.format(
				"Browser page context from Tern Browser:\n- Title: %s\n- URL: %s\n\n```text\n%s\n```",
				title,
				url,
				trim_text(snap_text, 6000)
			)
			send_to_thread(api, tid, payload, "Sent browser snapshot")
		end)
		return true
	end

	-- Helper: capture notebook cell/traceback -> active thread
	local function run_send_notebook(cx: any): boolean
		local tid = api.find_active_thread_id(cx)
		if not tid then
			return false
		end
		local focused_id = cx.session:focused()
		if type(focused_id) ~= "number" or not cx.notebook or not cx.notebook.cells then
			return false
		end
		local ok_cells, cells = pcall(function()
			return cx.notebook:cells(focused_id)
		end)
		if not ok_cells or type(cells) ~= "table" or #cells == 0 then
			return false
		end
		local ok_info, pane_info = pcall(function()
			return cx.session:pane(focused_id)
		end)
		local nb_title = if ok_info and type(pane_info) == "table" and type(pane_info.title) == "string"
			then pane_info.title
			else "notebook"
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
		send_to_thread(api, tid, table.concat(parts, "\n\n"), "Sent notebook cell")
		return true
	end

	local function read_pane_text(cx: any, pane_id: number, lines: number?): string
		if not cx or not cx.session or not cx.session.read then
			return ""
		end
		local ok_r, raw = pcall(function()
			return cx.session:read(pane_id, {
				as = "text",
				lines = lines or 120,
				max_chars = 6000,
			})
		end)
		if not ok_r then
			return ""
		end
		if type(raw) == "string" then
			return raw
		end
		if type(raw) == "table" and type(raw.text) == "string" then
			return raw.text
		end
		return ""
	end

	local function run_send_github_block(cx: any, pane_id: number, info: any): boolean
		local url = tostring(info.url or "")
		if not string.match(url, "^https?://github%.com/[^/]+/[^/]+/") then
			return false
		end
		local title = tostring(info.title or url)
		local excerpt = read_pane_text(cx, pane_id, 120)
		local is_pr = string.match(url, "/pull/%d+") ~= nil
		local issue_num = string.match(url, "/issues/(%d+)")
		local is_issue = issue_num ~= nil
		local actions_run_id = string.match(url, "/actions/runs/(%d+)")
		local is_actions = actions_run_id ~= nil
		local linked_threads = api.find_threads_for_github_url(url)

		local function send_gh_context(target_cx: any)
			local tid = api.find_active_thread_id(target_cx)
			if not tid then
				target_cx:toast("warning", "T3 Code", "No active T3 Code thread — open one first")
				return
			end
			local body_parts = {
				string.format("GitHub context from Tern (`%s`):\n%s", title, url),
			}
			if excerpt ~= "" then
				table.insert(body_parts, "```text\n" .. trim_text(excerpt, 4500) .. "\n```")
			end
			send_to_thread(api, tid, table.concat(body_parts, "\n\n"), "Sent GitHub context")
		end

		local function resolve_target_context(target_cx: any): (string?, string?, string?)
			local tid = api.find_active_thread_id(target_cx)
			local meta = if tid then api.find_thread_meta(tid) else nil
			local block_cwd = if type(info.cwd) == "string" and info.cwd ~= "" then info.cwd else nil
			if block_cwd ~= nil then
				local matches_active = false
				if type(meta) == "table" and meta.isRemote ~= true then
					local active_cwd = api.thread_local_cwd(meta)
					if active_cwd and path_within_root(block_cwd, active_cwd) then
						matches_active = true
					elseif type(meta.projectId) == "string" then
						local projects = api.get_status().projects
						if type(projects) == "table" then
							for _, p in ipairs(projects) do
								if
									type(p) == "table"
									and p.id == meta.projectId
									and p.isRemote ~= true
									and type(p.workspaceRoot) == "string"
									and path_within_root(block_cwd, p.workspaceRoot)
								then
									matches_active = true
									break
								end
							end
						end
					end
				end
				if matches_active and type(meta) == "table" then
					local project_id = if type(meta.projectId) == "string" then meta.projectId else nil
					return block_cwd, project_id, api.thread_env_id(meta)
				end
				-- Block cwd belongs to a different project/repo: let statusStream resolve by cwd
				return block_cwd, nil, nil
			end
			local cwd = if meta then api.thread_local_cwd(meta) else nil
			local project_id = if type(meta) == "table" and type(meta.projectId) == "string"
				then meta.projectId
				else nil
			local env_id = if meta then api.thread_env_id(meta) else nil
			return cwd, project_id, env_id
		end

		if not is_pr and not is_issue and not is_actions then
			send_gh_context(cx)
			return true
		end

		local items: { any } = {}
		for _, lt in ipairs(linked_threads) do
			local status_lbl = if lt.needsYou
				then tostring(lt.statusBadgeLabel or "Needs you")
				elseif lt.running then tostring(lt.workingLabel or "Working")
				else tostring(lt.project or "T3 thread")
			table.insert(items, {
				label = "Open linked T3 thread: " .. tostring(lt.title or lt.id),
				detail = status_lbl,
				icon = "sparkle",
				mode = "open_linked",
				thread = lt,
			})
		end

		if is_pr then
			table.insert(items, {
				label = "Start new T3 worktree thread for this PR",
				detail = "Checks out PR branch in a new worktree thread",
				icon = "branch",
				mode = "pr_thread",
			})
			table.insert(items, {
				label = "Review this PR in a new T3 worktree thread",
				detail = "Checks out PR branch and asks T3 for a thorough code review",
				icon = "check",
				mode = "pr_review",
			})
			table.insert(items, {
				label = "Send PR context to active T3 thread",
				detail = url,
				icon = "message",
				mode = "send",
			})
		elseif is_issue then
			table.insert(items, {
				label = "Start new T3 worktree thread to solve this issue",
				detail = "Creates a fresh worktree thread seeded with this issue",
				icon = "sparkle",
				mode = "issue_thread",
			})
			table.insert(items, {
				label = "Send issue context to active T3 thread",
				detail = url,
				icon = "message",
				mode = "send",
			})
		elseif is_actions then
			table.insert(items, {
				label = "Start new T3 worktree thread to diagnose & fix CI run",
				detail = "Creates a worktree thread seeded with this Actions run",
				icon = "sparkle",
				mode = "actions_thread",
			})
			table.insert(items, {
				label = "Send CI run context to active T3 thread",
				detail = url,
				icon = "message",
				mode = "send",
			})
		end

		local kind_lbl = if is_pr then "GitHub PR" elseif is_issue then "GitHub Issue" else "GitHub Actions"
		cx:pick({
			placeholder = kind_lbl .. " · " .. title,
			icon = if is_pr then "branch" else "sparkle",
			action = "choose",
			items = items,
		}):next(function(choice: any, _err: any, c2: any)
			if type(choice) ~= "table" or not c2 then
				return
			end
			if choice.mode == "open_linked" and type(choice.thread) == "table" then
				api.open_thread_from_meta(c2, choice.thread)
				return
			end
			if choice.mode == "send" then
				send_gh_context(c2)
				return
			end
			local cwd, project_id, env_id = resolve_target_context(c2)
			if choice.mode == "pr_thread" or choice.mode == "pr_review" then
				local review_prompt = if choice.mode == "pr_review"
					then string.format(
						"Review pull request %s (%s). Inspect the diff, check for bugs, edge cases, and regressions, and summarize concrete findings.",
						url,
						title
					)
					else nil
				local sent = api.send_stream_cmd({
					cmd = "prepare_pr_thread",
					url = url,
					cwd = cwd,
					projectId = project_id,
					environmentId = env_id,
					prompt = review_prompt,
				})
				if not sent then
					c2:toast("error", "T3 Code", "Status stream offline")
				end
				return
			end
			if choice.mode == "issue_thread" then
				local parts = {
					string.format("Investigate and solve GitHub issue #%s (`%s`):\n%s", tostring(issue_num), title, url),
				}
				if excerpt ~= "" then
					table.insert(parts, "```text\n" .. trim_text(excerpt, 4500) .. "\n```")
				end
				local sent = api.send_stream_cmd({
					cmd = "new_thread",
					title = string.format("Issue #%s: %s", tostring(issue_num), title),
					cwd = cwd,
					projectId = project_id,
					environmentId = env_id,
					workspaceMode = "worktree",
					prompt = table.concat(parts, "\n\n"),
				})
				if not sent then
					c2:toast("error", "T3 Code", "Status stream offline")
				end
				return
			end
			if choice.mode == "actions_thread" then
				local parts = {
					string.format("Diagnose and fix the failing GitHub Actions run (`%s`):\n%s", title, url),
				}
				if excerpt ~= "" then
					table.insert(parts, "```text\n" .. trim_text(excerpt, 4500) .. "\n```")
				end
				local sent = api.send_stream_cmd({
					cmd = "new_thread",
					title = string.format("Fix CI #%s: %s", tostring(actions_run_id), title),
					cwd = cwd,
					projectId = project_id,
					environmentId = env_id,
					workspaceMode = "worktree",
					prompt = table.concat(parts, "\n\n"),
				})
				if not sent then
					c2:toast("error", "T3 Code", "Status stream offline")
				end
			end
		end)
		return true
	end

	-- 2a. Open the T3 thread linked to the focused Tern GitHub PR / Issue block
	km.register_handler("open_linked_thread", function(cx: any)
		local focused_id = cx.session:focused()
		if type(focused_id) ~= "number" then
			cx:toast("info", "T3 Code", "Focus a GitHub PR or Issue block first")
			return
		end
		local ok_info, info = pcall(function()
			return cx.session:pane(focused_id)
		end)
		local url = if ok_info and type(info) == "table" and type(info.url) == "string" then info.url else ""
		if url == "" then
			cx:toast("info", "T3 Code", "Focused pane has no GitHub URL")
			return
		end
		local linked = api.find_threads_for_github_url(url)
		if #linked == 0 then
			cx:toast("info", "T3 Code", "No T3 thread linked to this GitHub item yet")
			return
		end
		if #linked == 1 then
			api.open_thread_from_meta(cx, linked[1])
			return
		end
		local items: { any } = {}
		for _, lt in ipairs(linked) do
			table.insert(items, {
				label = tostring(lt.title or lt.id),
				detail = tostring(lt.project or ""),
				icon = "sparkle",
				thread = lt,
			})
		end
		cx:pick({
			placeholder = "Open linked T3 thread…",
			icon = "sparkle",
			action = "open",
			items = items,
		}):next(function(choice: any, _err: any, c2: any)
			if type(choice) == "table" and choice.thread and c2 then
				api.open_thread_from_meta(c2, choice.thread)
			end
		end)
	end)

	-- 2b. Open active T3 thread's linked PR/Issue or Tern's native GitHub PR/Issue/Actions block
	km.register_handler("open_github_block", function(cx: any)
		local tid = api.find_active_thread_id(cx)
		local meta = if tid then api.find_thread_meta(tid) else nil
		local items: { any } = {}
		if type(meta) == "table" then
			if type(meta.prUrls) == "table" then
				for _, u in ipairs(meta.prUrls) do
					if type(u) == "string" and string.match(u, "^https?://") ~= nil then
						local pr_num = string.match(u, "/pull/(%d+)")
						table.insert(items, {
							label = if pr_num then ("Open linked PR #" .. pr_num) else "Open linked PR",
							detail = u,
							group = "Linked to active thread",
							icon = "branch",
							open_url = u,
						})
					end
				end
			end
			if type(meta.issueUrls) == "table" then
				for _, u in ipairs(meta.issueUrls) do
					if type(u) == "string" and string.match(u, "^https?://") ~= nil then
						local iss_num = string.match(u, "/issues/(%d+)")
						table.insert(items, {
							label = if iss_num then ("Open linked Issue #" .. iss_num) else "Open linked Issue",
							detail = u,
							group = "Linked to active thread",
							icon = "list",
							open_url = u,
						})
					end
				end
			end
		end
		table.insert(items, {
			label = "List pull requests (Tern GitHub block)",
			detail = "Open Tern's native Pull Requests block for this repo",
			group = "Tern GitHub blocks",
			icon = "branch",
			tern_cmd = "list_pull_requests",
		})
		table.insert(items, {
			label = "List issues (Tern GitHub block)",
			detail = "Open Tern's native Issues block for this repo",
			group = "Tern GitHub blocks",
			icon = "list",
			tern_cmd = "list_issues",
		})
		table.insert(items, {
			label = "List Actions runs (Tern GitHub block)",
			detail = "Open Tern's native GitHub Actions block for this repo",
			group = "Tern GitHub blocks",
			icon = "refresh",
			tern_cmd = "list_actions_runs",
		})
		cx:pick({
			placeholder = "Open GitHub in Tern…",
			icon = "branch",
			action = "open",
			items = items,
		}):next(function(choice: any, _err: any, c2: any)
			if type(choice) ~= "table" or not c2 then
				return
			end
			if type(choice.open_url) == "string" then
				if string.match(choice.open_url, "^https?://") ~= nil then
					c2:open(choice.open_url, "beside")
				else
					c2:toast("warning", "T3 Code", "Refused to open non-HTTP URL")
				end
				return
			end
			if type(choice.tern_cmd) == "string" then
				local ok = pcall(function()
					c2:command(choice.tern_cmd)
				end)
				if not ok then
					c2:toast("warning", "T3 Code", "Could not run Tern GitHub command: " .. choice.tern_cmd)
				end
			end
		end)
	end)

	local function run_send_file_block(cx: any, pane_id: number, info: any): boolean
		local fpath = tostring(info.path or "")
		if fpath == "" then
			return false
		end
		local tid = api.find_active_thread_id(cx)
		if not tid then
			cx:toast("warning", "T3 Code", "No active T3 Code thread — open one first")
			return true
		end
		local excerpt = read_pane_text(cx, pane_id, 100)
		local payload = if excerpt ~= ""
			then string.format("File from Tern (`%s`):\n```\n%s\n```", fpath, trim_text(excerpt, 5000))
			else string.format("Please look at `%s`.", fpath)
		send_to_thread(api, tid, payload, "Sent file")
		return true
	end

	-- 2. Smart context-aware Send Context (`<leader> C`)
	-- Order: selection -> GitHub PR/Issue/Actions -> File block -> Browser -> Notebook -> Terminal
	km.register_handler("send_context", function(cx: any)
		if flows.send_selection_to_thread(cx) then
			return
		end
		local focused_id = cx.session:focused()
		if type(focused_id) == "number" then
			local ok_info, info = pcall(function()
				return cx.session:pane(focused_id)
			end)
			if ok_info and type(info) == "table" then
				if run_send_github_block(cx, focused_id, info) then
					return
				end
				if info.kind == "file" and run_send_file_block(cx, focused_id, info) then
					return
				end
				if info.kind == "browser" and run_send_browser_snapshot(cx, focused_id) then
					return
				end
				if info.kind == "notebook" and run_send_notebook(cx) then
					return
				end
			end
		end
		if flows.send_last_terminal_output(cx) then
			return
		end
		if run_send_browser_snapshot(cx, nil) then
			return
		end
		cx:toast("warning", "T3 Code", "Nothing to send from the focused pane")
	end)

	-- 3. Board Card -> Start T3 Code Worktree Thread (`cx.board`)
	km.register_handler("board_card_to_thread", function(cx: any)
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
							local card_title = if type(card.text) == "string" and card.text ~= ""
								then card.text
								elseif type(card.title) == "string" and card.title ~= "" then card.title
								else "Untitled card"
							table.insert(card_items, {
								label = card_title,
								detail = lane_title,
								group = lane_title,
								icon = "check",
								card = card,
								cardTitle = card_title,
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
					placeholder = "Start T3 worktree thread from board card…",
					icon = "sparkle",
					action = "start thread",
					items = card_items,
				}):next(function(picked: any, _perr: any, c3: any)
					if type(picked) ~= "table" or not picked.card then
						return
					end
					local card = picked.card
					local card_title = tostring(picked.cardTitle or card.text or card.title or "")
					local lines: { string } = {
						"Work on board task: **" .. card_title .. "** (lane: " .. tostring(picked.lane) .. ", board: `" .. tostring(board_path) .. "`)",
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
					if not sent then
						c3:toast("error", "T3 Code", "Status stream offline")
					end
				end)
			end)
		end)
	end)

	-- 4. Send Tern Browser snapshot -> Active T3 Thread
	km.register_handler("send_browser_to_thread", function(cx: any)
		if not run_send_browser_snapshot(cx, nil) then
			cx:toast("warning", "T3 Code", "No open Tern Browser block found")
		end
	end)

	-- 5. Pick an element in Tern Browser -> Active T3 Thread (`<leader> E`)
	km.register_handler("pick_browser_element_to_thread", function(cx: any)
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
			if err or (type(res) == "table" and res.error) then
				if c2 then
					c2:toast("warning", "T3 Code", format_browser_error(res, err, "Failed to pick browser element"))
				end
				return
			end
			local data = if type(res) == "table" and type(res.ok) == "table" then res.ok else nil
			if not data or data.cancelled or type(data.picked) ~= "table" then
				return
			end
			local p = data.picked
			local payload = string.format(
				"Picked UI element from Tern Browser (%s):\n- Tag: `<%s>` (role: `%s`)\n- Selector: `%s`\n- Text: %s",
				tostring(data.url or ""),
				tostring(p.tag or ""),
				tostring(p.role or ""),
				tostring(p.selector or ""),
				trim_text(tostring(p.text or p.name or ""), 400)
			)
			send_to_thread(api, tid, payload, "Sent picked browser element")
		end)
	end)

	-- 6. Send focused Notebook cell / traceback -> Active T3 Thread
	km.register_handler("send_notebook_to_thread", function(cx: any)
		if not run_send_notebook(cx) then
			cx:toast("warning", "T3 Code", "Focus a loaded Tern Notebook pane first")
		end
	end)

	-- 7. Park all settled T3 thread tabs (`<leader> Q`)
	km.register_handler("park_settled_tabs", function(cx: any)
		local ok, panes = pcall(function()
			return cx.session:panes()
		end)
		if not ok or type(panes) ~= "table" then
			return
		end
		local parked = 0
		for _, p in ipairs(panes) do
			local pid = if type(p) == "table" and p.parked ~= true then p.pane else nil
			if type(pid) == "number" then
				local tid = api.get_thread_for_pane(pid)
				if tid then
					local meta = api.find_thread_meta(tid)
					if meta and meta.settled == true then
						local pok, parked_ok = pcall(function()
							return cx.layout:park(pid)
						end)
						if pok and parked_ok == true then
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
	end)

	-- 8. Float / Dock active T3 thread pane as PiP (`<leader> M`)
	km.register_handler("float_thread", function(cx: any)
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
	end)

	-- 9. Sidebar width commands (`<leader> [`, `<leader> ]`, `<leader> =`)
	local width_specs: { { id: string, delta: number? } } = {
		{ id = "widen_sidebar", delta = 24 },
		{ id = "narrow_sidebar", delta = -24 },
		{ id = "reset_sidebar_width", delta = nil },
	}
	for _, spec in ipairs(width_specs) do
		km.register_handler(spec.id, function(_cx: any)
			api.adjust_sidebar_width(spec.delta)
		end)
	end
end

return M
