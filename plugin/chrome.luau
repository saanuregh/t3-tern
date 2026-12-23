--!strict
-- Chrome widgets, tab title formatter, and Carly integration for the T3 Code Tern plugin.

local types = require("./types")
export type PluginApi = types.PluginApi
export type PluginFlows = types.PluginFlows

local M = {}

function M.register(api: PluginApi, flows: PluginFlows)
	-- Clean tab titles for tracked T3 Code thread tabs (avoid flashing raw `env`/`bun` command text while booting)
	pcall(tern.chrome.program_icon, "t3-tern", "sparkle")

	tern.chrome.tab_title(function(tab: any): string?
		if type(tab) ~= "table" or type(tab.pane) ~= "number" then
			return nil
		end
		local tid = api.get_thread_for_pane(tab.pane)
		if tid then
			local meta = api.find_thread_meta(tid)
			if type(meta) == "table" and type(meta.title) == "string" then
				local prefix = if meta.needsYou then "● " elseif meta.statusBadge == "done" then "✓ " else ""
				local proj = tostring(meta.project or "")
				if proj ~= "" then
					return prefix .. proj .. " · " .. meta.title
				end
				return prefix .. meta.title
			end
		end
		local special = api.get_special_kind_for_pane(tab.pane)
		if special == "workflows" then
			return "T3 Code · Workflows"
		elseif special == "limits" then
			return "T3 Code · Limits & Usage"
		elseif special == "schedules" then
			return "T3 Code · Scheduled Tasks"
		end
		return nil
	end)

	-- Native Widget Bar: T3 Code status widget (`t3code/t3`) — shares window.luau's single status-stream
	pcall(tern.chrome.widget, "t3", {
		name = "T3 Code",
		description = "Live T3 Code active threads, running agents, and items waiting on you",
		icon = "sparkle",
		styles = { "text" :: "text" },
		render = function(_pane: any): WidgetView?
			local st = api.get_status()
			if not st.connected then
				return {
					text = "T3 offline",
					tone = "muted",
					title = tostring(st.error or "Waiting for T3 Code server"),
					command = "plugin.t3code.toggle_sidebar_panel",
				}
			end

			local needs = (tonumber(st.needsYouThreads) or 0) + (tonumber(st.workflowNeedsYou) or 0)
			local running = tonumber(st.runningThreads) or 0
			local active = tonumber(st.activeThreads) or 0

			local text = ""
			local tone: string? = nil
			if needs > 0 then
				text = string.format("T3 · %d need you", needs)
				tone = "warn"
			elseif running > 0 then
				text = string.format("T3 · %d running", running)
				tone = "accent"
			else
				text = string.format("T3 · %d active", active)
			end

			local rows: { any } = {
				{
					text = string.format(
						"%s · v%s",
						tostring(st.environment or "T3 Code"),
						tostring(st.serverVersion or "?")
					),
					heading = true,
				},
				{
					id = "_actions",
					label = "Quick actions",
					text = "Open views",
					actions = {
						{ id = "new_tab", label = "New thread" },
						{ id = "latest_tab", label = "Latest thread" },
					},
				},
			}

			local threads = st.threads
			if type(threads) == "table" then
				for i = 1, math.min(#threads, 8) do
					local t = threads[i]
					if type(t) == "table" and type(t.id) == "string" then
						local row_tone: string? = nil
						if t.needsYou then
							row_tone = "warn"
						elseif t.running then
							row_tone = "accent"
						end
						table.insert(rows, {
							id = "thread:" .. t.id,
							label = tostring(t.project or ""),
							text = tostring(t.title or t.id),
							tone = row_tone,
							actions = {
								{ id = "open", label = "Open" },
							},
						})
					end
				end
			end

			return {
				text = text,
				tone = tone,
				command = "plugin.t3code.toggle_sidebar_panel",
				card = rows,
			}
		end,
	})

	-- Native Widget Bar: Provider Limits widget (`t3code/limits`) with interactive hover card
	pcall(tern.chrome.widget, "limits", {
		name = "T3 Code Limits",
		description = "Live provider quota remaining with interactive hover card meters",
		icon = "chart",
		styles = { "bar", "ring", "text" } :: { "bar" | "graph" | "ring" | "text" },
		render = function(_pane: any): WidgetView?
			local st = api.get_status()
			local limits = st.limits
			if type(limits) ~= "table" or #limits == 0 then
				return nil
			end
			local min_rem = 100
			local card: { any } = {
				{
					id = "hdr",
					heading = true,
					text = "Provider Rate Limits",
					label = tostring(st.environment or "T3 Code"),
				},
			}
			for i, w in ipairs(limits) do
				if i > 12 then
					break
				end
				if type(w) == "table" then
					local rem = tonumber(w.remainingPercent) or 100
					if rem < min_rem then
						min_rem = rem
					end
					local used = tonumber(w.usedPercent) or (100 - rem)
					local tone: string? = nil
					if used >= 90 then
						tone = "error"
					elseif used >= 75 then
						tone = "warn"
					end
					table.insert(card, {
						id = "w_" .. tostring(i),
						label = tostring(w.provider or ""),
						text = string.format("%s · %d%% left", tostring(w.label or "Window"), rem),
						meter = math.max(0, math.min(1, rem / 100)),
						tone = tone,
					})
				end
			end
			table.insert(card, {
				id = "actions",
				text = "Actions",
				actions = {
					{ id = "open_limits", label = "Open Limits" },
					{ id = "refresh", label = "Refresh" },
				},
			})
			local bar_tone: string? = nil
			if min_rem <= 10 then
				bar_tone = "error"
			elseif min_rem <= 25 then
				bar_tone = "warn"
			end
			return {
				text = string.format("%d%%", min_rem),
				value = math.max(0, math.min(1, min_rem / 100)),
				tone = bar_tone,
				command = "plugin.t3code.open_limits",
				card = card,
			}
		end,
	})

	tern.on("widget_action", function(ev: any, cx: any): boolean?
		if type(ev) ~= "table" then
			return nil
		end
		if ev.widget == "t3" then
			if ev.row == "_actions" then
				if ev.act == "new_tab" then
					if cx then
						flows.run_quick_new_thread(cx)
					else
						api.open_in_tab(cx, { "--pinned" }, nil)
					end
				elseif ev.act == "latest_tab" then
					api.open_in_tab(cx, { "thread", "latest", "--pinned" }, nil)
				end
				return true
			end
			if type(ev.row) == "string" and string.sub(ev.row, 1, 7) == "thread:" then
				api.open_or_focus_thread(cx, string.sub(ev.row, 8), nil)
				return true
			end
			return nil
		end
		if ev.widget ~= "limits" then
			return nil
		end
		if ev.act == "open_limits" then
			api.open_or_focus_special_tab(cx, "limits", "limits", "T3 Code · Limits & Usage")
			return true
		elseif ev.act == "refresh" then
			api.send_stream_cmd({ cmd = "refresh_limits" })
			if cx then
				cx:toast("info", "T3 Code", "Refreshing provider limits…")
			end
			return true
		end
		return nil
	end)

	-- Zero-setup status bar segments for focused T3 thread panes and Tern native GitHub blocks
	pcall(tern.chrome.status, function(pane: any): { any }?
		local pid = if type(pane) == "table" then (pane.pane or pane.id) else nil
		if type(pid) ~= "number" then
			return nil
		end
		local tid = api.get_thread_for_pane(pid)
		if not tid then
			local url = if type(pane.url) == "string" then pane.url else ""
			if url == "" or not string.match(url, "^https?://github%.com/[^/]+/[^/]+/") then
				return nil
			end
			local linked = api.find_threads_for_github_url(url)
			if #linked > 0 then
				local lead = linked[1]
				local title = tostring(lead.title or lead.id)
				if #title > 32 then
					title = string.sub(title, 1, 31) .. "…"
				end
				local suffix = if #linked > 1 then string.format(" (+%d)", #linked - 1) else ""
				local tone: string? = nil
				local icon = "sparkle"
				if lead.needsYou then
					tone = "warn"
					icon = "alert"
				elseif lead.running then
					tone = "accent"
					icon = "refresh"
				end
				return {
					{
						text = "T3 · " .. title .. suffix,
						icon = icon,
						tone = tone,
						command = "plugin.t3code.open_linked_thread",
					},
				}
			end
			if
				string.match(url, "/pull/%d+")
				or string.match(url, "/issues/%d+")
				or string.match(url, "/actions/runs/%d+")
			then
				return {
					{
						text = "T3 · Send / Worktree",
						icon = "sparkle",
						tone = "muted",
						command = "plugin.t3code.send_context",
					},
				}
			end
			return nil
		end
		local meta = api.find_thread_meta(tid)
		if not meta then
			return nil
		end
		local segs: { any } = {}
		if meta.model and meta.model ~= "" then
			table.insert(segs, {
				text = tostring(meta.model),
				icon = "sparkle",
				command = "plugin.t3code.quick_switch",
			})
		end
		if meta.branch and meta.branch ~= "" then
			table.insert(segs, {
				text = tostring(meta.branch),
				icon = "branch",
				tone = "muted",
				command = "plugin.t3code.git_block",
			})
		end
		local pr_count = tonumber(meta.prCount) or 0
		if pr_count > 0 then
			table.insert(segs, {
				text = if pr_count == 1 then "PR" else string.format("%d PRs", pr_count),
				icon = "branch",
				tone = "muted",
				command = "plugin.t3code.open_github_block",
			})
		end
		if meta.needsYou then
			table.insert(segs, {
				text = tostring(meta.statusBadgeLabel or "Needs you"),
				icon = "alert",
				tone = "warn",
				command = "plugin.t3code.approve_pending",
			})
		elseif meta.running then
			table.insert(segs, {
				text = tostring(meta.workingLabel or "Working"),
				icon = "refresh",
				tone = "accent",
			})
		end
		return if #segs > 0 then segs else nil
	end)

	-- Native Carly integration: let Carly see live T3 Code thread summary and control threads
	pcall(tern.carly.context, function(_cx: any): string?
		local st = api.get_status()
		if not st.connected then
			return nil
		end
		return string.format(
			"T3 Code (%s): %d active threads, %d working, %d needing input, %d workflow questions.",
			tostring(st.environment or "local"),
			tonumber(st.activeThreads) or 0,
			tonumber(st.runningThreads) or 0,
			tonumber(st.needsYouThreads) or 0,
			tonumber(st.workflowNeedsYou) or 0
		)
	end)

	pcall(tern.carly.export, "threads", {
		sig = "threads() -> { { id, title, project, status, needsYou, running } }",
		doc = "List active T3 Code threads across Inbox and Working shelves.",
	}, function(_cx: any)
		local out: { any } = {}
		for _, t in ipairs(api.all_listed_threads()) do
			if not t.settled then
				table.insert(out, {
					id = t.id,
					title = t.title,
					project = t.project,
					status = t.status,
					needsYou = t.needsYou == true,
					running = t.running == true,
				})
			end
		end
		return out
	end)

	pcall(tern.carly.export, "open_thread", {
		sig = "open_thread(thread_id: string) -> boolean",
		doc = "Focus or open a pinned Tern tab for the given T3 Code thread id.",
	}, function(thread_id: any, ...: any)
		if type(thread_id) ~= "string" or thread_id == "" then
			return false
		end
		local n = select("#", ...)
		local cx = if n >= 2 then select(n - 1, ...) elseif n == 1 then select(1, ...) else nil
		api.open_or_focus_thread(cx, thread_id, nil)
		return true
	end)

	pcall(tern.carly.export, "send_to_thread", {
		sig = "send_to_thread(thread_id: string, text: string) -> boolean",
		doc = "Send a message or steering prompt to a T3 Code thread.",
	}, function(thread_id: any, text: any, _cx: any)
		if type(thread_id) ~= "string" or thread_id == "" or type(text) ~= "string" or text == "" then
			return false
		end
		local meta = api.find_thread_meta(thread_id)
		return api.send_stream_cmd({
			cmd = "send",
			threadId = thread_id,
			environmentId = if meta then api.thread_env_id(meta) else nil,
			text = text,
		})
	end)

	pcall(tern.carly.export, "start_thread", {
		sig = "start_thread(project_id: string?, prompt: string?, workspace_mode: string?) -> boolean",
		doc = "Launch a new T3 Code thread (workspace_mode: 'root' or 'worktree').",
	}, function(project_id: any, prompt: any, workspace_mode: any, _cx: any)
		return api.send_stream_cmd({
			cmd = "new_thread",
			projectId = if type(project_id) == "string" and project_id ~= "" then project_id else nil,
			prompt = if type(prompt) == "string" and prompt ~= "" then prompt else nil,
			workspaceMode = if workspace_mode == "worktree" then "worktree" else "root",
		})
	end)

	pcall(tern.carly.export, "approve_request", {
		sig = "approve_request(thread_id: string, decision: string?) -> boolean",
		doc = "Approve ('accept' | 'acceptForSession') or deny ('decline') a pending approval on a T3 thread.",
	}, function(thread_id: any, decision: any, _cx: any)
		if type(thread_id) ~= "string" or thread_id == "" then
			return false
		end
		local meta = api.find_thread_meta(thread_id)
		local req = if type(meta) == "table" and type(meta.pendingRequest) == "table"
			then meta.pendingRequest
			else nil
		if not req or req.kind ~= "approval" or type(req.id) ~= "string" or req.id == "" then
			return false
		end
		local dec = if decision == "acceptForSession" or decision == "decline" then decision else "accept"
		return api.send_stream_cmd({
			cmd = "approve",
			threadId = thread_id,
			environmentId = api.thread_env_id(meta),
			approvalRequestId = req.id,
			decision = dec,
		})
	end)

	pcall(tern.carly.export, "settle_thread", {
		sig = "settle_thread(thread_id: string, settled: boolean?) -> boolean",
		doc = "Settle (default true) or reopen a T3 Code thread.",
	}, function(thread_id: any, settled: any, _cx: any)
		if type(thread_id) ~= "string" or thread_id == "" then
			return false
		end
		local meta = api.find_thread_meta(thread_id)
		return api.send_stream_cmd({
			cmd = if settled == false then "unsettle" else "settle",
			threadId = thread_id,
			environmentId = if meta then api.thread_env_id(meta) else nil,
		})
	end)

	pcall(tern.carly.export, "sync_peers", {
		sig = "sync_peers() -> boolean",
		doc = "Trigger peer-linked remote T3 Code environment sync.",
	}, function(_cx: any)
		return api.send_stream_cmd({ cmd = "env_sync_peers" })
	end)
end

return M
