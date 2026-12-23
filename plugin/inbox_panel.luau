--!strict
-- Restricted client-side UI bundle for T3 Code's persistent `sidebar.panel` (aside#sidebar).

local kit: any = tern.kit
local view = kit.view()

type InboxEnvironment = {
	id: string,
	label: string,
	url: string,
	isLocal: boolean?,
	sshHost: string?,
	connected: boolean?,
	activeThreads: number?,
	runningThreads: number?,
	needsYouThreads: number?,
	error: string?,
}

type InboxThread = {
	id: string,
	title: string,
	projectId: string,
	project: string,
	projectInitials: string,
	environmentId: string?,
	environment: string,
	isRemote: boolean?,
	sshHost: string?,
	driver: string,
	providerIcon: string,
	providerTone: string?,
	providerGlyph: string?,
	providerMark: string,
	model: string,
	branch: string?,
	status: string,
	workingLabel: string?,
	statusBadge: string?,
	statusBadgeLabel: string?,
	unread: boolean?,
	receded: boolean?,
	needsYou: boolean,
	running: boolean,
	runningSubagentCount: number,
	prCount: number,
	updatedAtMs: number,
	startedAtMs: number?,
	snoozedUntilMs: number?,
	snoozeForever: boolean,
	settled: boolean,
	pinned: boolean,
}

type PanelModel = {
	connected: boolean?,
	environment: string?,
	activeThreadId: string?,
	needsYouThreads: number?,
	workflowNeedsYou: number?,
	workingCount: number?,
	snoozedCount: number?,
	settledCount: number?,
	environments: { InboxEnvironment }?,
	inbox: { InboxThread }?,
	working: { InboxThread }?,
	snoozed: { InboxThread }?,
	settled: { InboxThread }?,
	nowMs: number?,
	error: string?,
	collapsed: boolean?,
	sidebarWidth: number?,
	groupByProject: boolean?,
	needsOnly: boolean?,
	envFilter: string?,
	jumpOrder: { string }?,
	leaderLabel: string?,
	draftThreadIds: { string }?,
	workingOpen: boolean?,
	snoozedOpen: boolean?,
	settledOpen: boolean?,
	defaultOpenMode: string?,
}

type CtxMenuState = {
	threadId: string,
	bucket: string,
	pos: string, -- "top" | "mid" | "bot"
	confirmArchive: boolean,
}

-- ---------------------------------------------------------------------------
-- Panel State
-- ---------------------------------------------------------------------------

local SIDEBAR_MIN_W = 200
local SIDEBAR_MAX_W = 480
local SIDEBAR_DEFAULT_W = 272
local SIDEBAR_STEP_W = 8

local function snap_sidebar_width(raw: number): number
	local clamped = math.max(SIDEBAR_MIN_W, math.min(SIDEBAR_MAX_W, raw))
	return math.floor((clamped - SIDEBAR_MIN_W) / SIDEBAR_STEP_W + 0.5) * SIDEBAR_STEP_W + SIDEBAR_MIN_W
end

local latest_model: PanelModel = { connected = false }
local query = ""
local needs_only = false
local env_filter: string? = nil
local working_open = true
local snoozed_open = true
local settled_open = false
local group_by_project = false
local draft_thread_set: { [string]: boolean } = {}
local sidebar_width = SIDEBAR_DEFAULT_W
local resizing = false
local drag_start_x = 0
local drag_start_w = SIDEBAR_DEFAULT_W
local drag_scale = 1
local local_selected_id: string? = nil
local last_active_thread_id: string? = nil
local ctx_menu: CtxMenuState? = nil
local clock_offset_ms = 0
local last_model_time_ms = 0
local tick_handle: any = nil
local shortcuts_bound = false
local shell_node_key: string? = nil
local search_input_key: string? = nil
local last_flat_visible: { InboxThread } = {}

local render_panel: (ui: any) -> ()

local function step_sidebar_selection(ui: any, delta: number)
	if #last_flat_visible == 0 then
		return
	end
	local selected_id = local_selected_id or latest_model.activeThreadId
	local cur_idx = 0
	for i, item in ipairs(last_flat_visible) do
		if item.id == selected_id then
			cur_idx = i
			break
		end
	end
	local next_idx = if cur_idx == 0
		then (if delta > 0 then 1 else #last_flat_visible)
		else ((cur_idx - 1 + delta) % #last_flat_visible) + 1
	local target = last_flat_visible[next_idx]
	if target then
		local_selected_id = target.id
		render_panel(ui)
	end
end

-- ---------------------------------------------------------------------------
-- Pure Formatting, Filtering, and Lookup Helpers
-- ---------------------------------------------------------------------------

local AVATAR_TONES = { "av-rose", "av-blue", "av-green", "av-amber", "av-violet", "av-teal" }

local function avatar_tone_class(seed: string): string
	local h = 5381
	for i = 1, #seed do
		h = (h * 33 + string.byte(seed, i)) % 2147483647
	end
	return AVATAR_TONES[(h % #AVATAR_TONES) + 1]
end

local PROVIDER_SVGS: { [string]: string } = {
	claude = [[<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="#D97757"><path d="M12 1.8c.55 0 1 .45 1 1v5.1l3.6-3.6c.39-.39 1.02-.39 1.41 0 .39.39.39 1.02 0 1.41L14.4 9.3l4.9-1.31c.53-.14 1.08.17 1.22.71.14.53-.17 1.08-.71 1.22l-4.9 1.31h5.29c.55 0 1 .45 1 1s-.45 1-1 1h-5.29l4.9 1.31c.53.14.85.69.71 1.22-.14.53-.69.85-1.22.71l-4.9-1.31 3.61 3.59c.39.39.39 1.02 0 1.41-.39.39-1.02.39-1.41 0L13 16.56v4.64c0 .55-.45 1-1 1s-1-.45-1-1v-4.64l-3.6 3.59c-.39.39-1.02.39-1.41 0-.39-.39-.39-1.02 0-1.41l3.61-3.59-4.9 1.31c-.53.14-1.08-.17-1.22-.71-.14-.53.17-1.08.71-1.22l4.9-1.31H3.8c-.55 0-1-.45-1-1s.45-1 1-1h5.29l-4.9-1.31c-.53-.14-.85-.69-.71-1.22.14-.53.69-.85 1.22-.71L9.6 9.3 5.99 5.71c-.39-.39-.39-1.02 0-1.41.39-.39 1.02-.39 1.41 0L11 7.9V2.8c0-.55.45-1 1-1Z"/></svg>]],
	antigravity = [[<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none"><defs><linearGradient id="ag-g" x1="2" y1="21" x2="22" y2="12" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#2563EB"/><stop offset="28%" stop-color="#38BDF8"/><stop offset="52%" stop-color="#34D399"/><stop offset="72%" stop-color="#60A5FA"/><stop offset="100%" stop-color="#3B82F6"/></linearGradient></defs><path d="M12 3.2C9.7 3.2 8.2 5.3 6.5 9.8C5.1 13.5 3.8 16.9 2.7 19.2C2.3 20.1 3.2 20.9 4.1 20.4C6.4 19.1 8.5 16.6 10.1 13.7C10.9 12.2 11.4 11.3 12 11.3C12.6 11.3 13.1 12.2 13.9 13.7C15.5 16.6 17.6 19.1 19.9 20.4C20.8 20.9 21.7 20.1 21.3 19.2C20.2 16.9 18.9 13.5 17.5 9.8C15.8 5.3 14.3 3.2 12 3.2Z" fill="url(#ag-g)"/></svg>]],
	openai = [[<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor"><path d="M22.28 9.82a5.98 5.98 0 0 0-.52-4.91 6.05 6.05 0 0 0-6.51-2.9A6.07 6.07 0 0 0 4.98 4.18a5.98 5.98 0 0 0-4 2.9 6.05 6.05 0 0 0 .74 7.1 5.98 5.98 0 0 0 .51 4.91 6.05 6.05 0 0 0 6.51 2.9A5.98 5.98 0 0 0 13.26 24a6.06 6.06 0 0 0 5.77-4.21 5.99 5.99 0 0 0 4-2.9 6.06 6.06 0 0 0-.75-7.07ZM13.26 22.43a4.48 4.48 0 0 1-2.88-1.04l.14-.08 4.78-2.76a.79.79 0 0 0 .39-.68v-6.74l2.02 1.17a.07.07 0 0 1 .04.05v5.58a4.5 4.5 0 0 1-4.49 4.5ZM3.6 18.3a4.47 4.47 0 0 1-.54-3.01l.14.09 4.78 2.76a.77.77 0 0 0 .78 0l5.84-3.37v2.33a.08.08 0 0 1-.03.06l-4.84 2.79a4.5 4.5 0 0 1-6.13-1.65ZM2.34 7.9a4.49 4.49 0 0 1 2.37-1.97V11.6a.77.77 0 0 0 .39.68l5.81 3.35-2.02 1.17a.08.08 0 0 1-.07 0l-4.83-2.79A4.5 4.5 0 0 1 2.34 7.9Zm16.6 3.86-5.84-3.37 2.02-1.16a.08.08 0 0 1 .07 0l4.83 2.79a4.49 4.49 0 0 1-.68 8.1v-5.68a.79.79 0 0 0-.4-.68Zm2.01-3.02-.14-.09-4.77-2.78a.78.78 0 0 0-.79 0L9.41 9.23V6.9a.07.07 0 0 1 .03-.06l4.83-2.79a4.5 4.5 0 0 1 6.68 4.66ZM8.31 12.86l-2.02-1.16a.08.08 0 0 1-.04-.06V6.07a4.5 4.5 0 0 1 7.38-3.45l-.14.08-4.78 2.76a.79.79 0 0 0-.39.68Zm1.1-2.36 2.6-1.5 2.6 1.5v3l-2.6 1.5-2.6-1.5Z"/></svg>]],
	google = [[<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none"><defs><linearGradient id="gm-g" x1="2" y1="2" x2="22" y2="22" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#4285F4"/><stop offset="50%" stop-color="#9B72CB"/><stop offset="100%" stop-color="#D96570"/></linearGradient></defs><path d="M12 2c.6 5.4 4.6 9.4 10 10-5.4.6-9.4 4.6-10 10-.6-5.4-4.6-9.4-10-10 5.4-.6 9.4-4.6 10-10Z" fill="url(#gm-g)"/></svg>]],
	copilot = [[<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor"><path d="M12 3c-3.9 0-6.8 2.2-7.5 5.6L3 10.5v5l2.2 1.8c1.7 1.4 4.1 2.2 6.8 2.2s5.1-.8 6.8-2.2L21 15.5v-5l-1.5-1.9C18.8 5.2 15.9 3 12 3Zm-3.2 8.2c1.1 0 1.9.9 1.9 2.1s-.8 2.1-1.9 2.1-1.9-.9-1.9-2.1.8-2.1 1.9-2.1Zm6.4 0c1.1 0 1.9.9 1.9 2.1s-.8 2.1-1.9 2.1-1.9-.9-1.9-2.1.8-2.1 1.9-2.1Z"/></svg>]],
	cursor = [[<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor"><path d="M12 2 3 7v10l9 5 9-5V7l-9-5Zm0 2.3L18.7 8 12 11.7 5.3 8 12 4.3ZM5 9.8l6 3.3v6.6l-6-3.3V9.8Zm8 9.9v-6.6l6-3.3v6.6l-6 3.3Z"/></svg>]],
}

local function resolve_provider_svg(t: InboxThread): string?
	local drv = string.lower(t.driver or "")
	local ico = string.lower(t.providerIcon or "")
	if string.find(drv, "antigravity", 1, true) ~= nil then
		return PROVIDER_SVGS.antigravity
	end
	if string.find(drv, "claude", 1, true) ~= nil or string.find(ico, "anthropic", 1, true) ~= nil then
		return PROVIDER_SVGS.claude
	end
	if string.find(drv, "codex", 1, true) ~= nil or string.find(drv, "openai", 1, true) ~= nil or string.find(ico, "openai", 1, true) ~= nil then
		return PROVIDER_SVGS.openai
	end
	if string.find(drv, "copilot", 1, true) ~= nil or string.find(ico, "copilot", 1, true) ~= nil then
		return PROVIDER_SVGS.copilot
	end
	if string.find(drv, "cursor", 1, true) ~= nil then
		return PROVIDER_SVGS.cursor
	end
	if string.find(drv, "gemini", 1, true) ~= nil or string.find(drv, "google", 1, true) ~= nil or string.find(ico, "google", 1, true) ~= nil then
		return PROVIDER_SVGS.google
	end
	return nil
end

local function render_provider_icon(parent: any, t: InboxThread)
	local svg = resolve_provider_svg(t)
	if svg ~= nil then
		kit.el(parent, "pvi", "span", { class = "t3p-prov-ico", svg = svg })
		return
	end
	local glyph = if t.providerGlyph == "cpu" then "cpu" else "sparkle"
	kit.el(parent, "pvi", "span", { class = "t3p-prov-ico", icon = glyph })
end

local function current_now_ms(): number
	if latest_model.nowMs and latest_model.nowMs > 0 then
		return latest_model.nowMs + clock_offset_ms
	end
	return last_model_time_ms + clock_offset_ms
end

local function format_duration(diff_s: number, under_min: string?): string
	if diff_s < 60 then
		return under_min or (tostring(diff_s) .. "s")
	end
	local mins = math.floor(diff_s / 60)
	if mins < 60 then
		return tostring(mins) .. "m"
	end
	local hrs = math.floor(mins / 60)
	if hrs < 24 then
		return tostring(hrs) .. "h"
	end
	return tostring(math.floor(hrs / 24)) .. "d"
end

local function format_age(epoch_ms: number?, now_ms: number): string
	if not epoch_ms or epoch_ms <= 0 or now_ms <= 0 then
		return ""
	end
	return format_duration(math.max(0, math.floor((now_ms - epoch_ms) / 1000)), "<1m")
end

local function format_elapsed(epoch_ms: number?, now_ms: number): string
	if not epoch_ms or epoch_ms <= 0 or now_ms <= 0 then
		return ""
	end
	return format_duration(math.max(0, math.floor((now_ms - epoch_ms) / 1000)), nil)
end

local function format_snooze(t: InboxThread, now_ms: number): string
	if t.snoozeForever or not t.snoozedUntilMs then
		return "∞"
	end
	local rem_s = math.max(60, math.floor((t.snoozedUntilMs - now_ms) / 1000))
	return format_duration(rem_s, nil)
end

local function matches(t: InboxThread, q_lower: string): boolean
	if needs_only and not t.needsYou then
		return false
	end
	if env_filter ~= nil and env_filter ~= "" then
		local tid_env = t.environmentId or t.environment
		if tid_env ~= env_filter and t.environment ~= env_filter then
			return false
		end
	end
	if q_lower == "" then
		return true
	end
	local hay = string.lower(
		(t.title or "")
			.. " "
			.. (t.project or "")
			.. " "
			.. (t.environment or "")
			.. " "
			.. (t.branch or "")
			.. " "
			.. (t.model or "")
	)
	return string.find(hay, q_lower, 1, true) ~= nil
end

local function filter_items(items: { InboxThread }?, q_lower: string): { InboxThread }
	local out: { InboxThread } = {}
	if not items then
		return out
	end
	for _, t in ipairs(items) do
		if matches(t, q_lower) then
			table.insert(out, t)
		end
	end
	return out
end

local function append_threads(dst: { InboxThread }, src: { InboxThread })
	for _, t in ipairs(src) do
		table.insert(dst, t)
	end
end

local function find_thread(tid: string): InboxThread?
	local lists = { latest_model.inbox, latest_model.working, latest_model.snoozed, latest_model.settled }
	for _, list in ipairs(lists) do
		if list then
			for _, t in ipairs(list) do
				if t.id == tid then
					return t
				end
			end
		end
	end
	return nil
end

local function open_card_menu(ui: any, t: InboxThread, bucket: string, ev: any)
	-- Render an in-DOM context menu inside the sidebar instead of calling `ui.menu`
	-- (which triggers Tern 1.0.1's `stencil-freeze` main-thread lockup inside `sidebar.panel`).
	local cy = if type(ev) == "table" and type(ev.clientY) == "number" then ev.clientY else nil
	local pos = if cy ~= nil
		then (if cy < 260 then "top" elseif cy > 500 then "bot" else "mid")
		elseif bucket == "snoozed" or bucket == "settled" then "bot"
		elseif bucket == "working" then "mid"
		else "top"
	local_selected_id = t.id
	ctx_menu = {
		threadId = t.id,
		bucket = bucket,
		pos = pos,
		confirmArchive = false,
	}
	render_panel(ui)
end

local function extract_ev(a: any, b: any): any
	if type(b) == "table" and b.ev ~= nil then
		return b
	end
	return a
end

local function card_handlers(ui: any, t: InboxThread, bucket: string)
	return {
		pointerup = function(a: any, b: any)
			local ev = extract_ev(a, b)
			-- Tern only fires `click` for primary button; middle-click arrives on `pointerup`.
			if type(ev) == "table" and ev.button == "middle" then
				local_selected_id = t.id
				ui.send("thread", "open_tab", t.id)
				render_panel(ui)
			end
		end,
		click = function(a: any, b: any)
			local ev = extract_ev(a, b)
			local_selected_id = t.id
			local verb = if type(ev) == "table" and ev.primary == true then "open_tab" else "select"
			ui.send("thread", verb, t.id)
			render_panel(ui)
		end,
		dblclick = function(_u: any, _ev: any)
			local_selected_id = t.id
			ui.send("thread", "split", t.id)
			render_panel(ui)
		end,
		contextmenu = function(a: any, b: any)
			open_card_menu(ui, t, bucket, extract_ev(a, b))
		end,
	}
end

local function leader_hint(): string
	if type(latest_model.leaderLabel) == "string" and latest_model.leaderLabel ~= "" then
		return latest_model.leaderLabel
	end
	return "Alt+Space"
end

local function build_thread_tooltip(t: InboxThread, bucket: string, now_ms: number, jump_idx: number?): string
	local lines: { string } = { t.title }
	local meta: { string } = { t.project }
	if t.branch and t.branch ~= "" then
		table.insert(meta, t.branch)
	end
	if t.model and t.model ~= "" then
		table.insert(meta, t.model)
	end
	if jump_idx and jump_idx >= 1 and jump_idx <= 9 then
		table.insert(meta, leader_hint() .. " " .. tostring(jump_idx))
	end
	table.insert(lines, table.concat(meta, " · "))

	local state_parts: { string } = {}
	if bucket == "working" then
		local lbl = t.workingLabel or "Working"
		local el = format_elapsed(t.startedAtMs or t.updatedAtMs, now_ms)
		table.insert(state_parts, if el ~= "" then (lbl .. " " .. el) else lbl)
	elseif bucket == "snoozed" then
		table.insert(state_parts, "Snoozed · wakes " .. format_snooze(t, now_ms))
	elseif bucket == "settled" then
		table.insert(state_parts, "Settled · " .. format_age(t.updatedAtMs, now_ms) .. " ago")
	elseif t.statusBadgeLabel and t.statusBadgeLabel ~= "" then
		table.insert(state_parts, t.statusBadgeLabel)
	else
		local age = format_age(t.updatedAtMs, now_ms)
		if age ~= "" then
			table.insert(state_parts, "Updated " .. age .. " ago")
		end
	end
	if t.prCount and t.prCount > 0 then
		table.insert(state_parts, tostring(t.prCount) .. " PR" .. (if t.prCount == 1 then "" else "s"))
	end
	if #state_parts > 0 then
		table.insert(lines, table.concat(state_parts, " · "))
	end
	return table.concat(lines, "\n")
end

-- ---------------------------------------------------------------------------
-- Card, Row, and Section Renderers
-- ---------------------------------------------------------------------------

local function render_card(
	ui: any,
	parent: any,
	t: InboxThread,
	bucket: string,
	selected_id: string?,
	now_ms: number,
	jump_idx: number?
)
	local is_selected = selected_id == t.id
	local card = kit.el(parent, "c_" .. t.id, "div", {
		class = if is_selected then "t3p-card t3p-card-sel" else "t3p-card",
		title = build_thread_tooltip(t, bucket, now_ms, jump_idx),
		swipe = if bucket == "inbox" or bucket == "working"
			then { left = "settle", right = "pin", commit = 0.35 }
			else nil,
		on = card_handlers(ui, t, bucket),
	})

	-- Row 1: square monogram + optional pin + project name + status / age + jump badge
	local r1 = kit.el(card, "r1", "div", { class = "t3p-row1" })
	kit.el(r1, "av", "span", {
		class = "t3p-av " .. avatar_tone_class(t.projectId),
		text = t.projectInitials,
	})
	if t.pinned then
		kit.el(r1, "pin", "span", { class = "t3p-ico-xs t3p-pin-ico", icon = "pin" })
	end
	if draft_thread_set[t.id] then
		kit.el(r1, "drf", "span", {
			class = "t3p-ico-xs t3p-draft-ico",
			icon = "pen",
			title = "Unsent draft saved",
		})
	end
	kit.el(r1, "proj", "span", { class = "t3p-proj", text = t.project })

	if bucket == "working" then
		local lbl = t.workingLabel or "Working"
		local el = format_elapsed(t.startedAtMs or t.updatedAtMs, now_ms)
		local is_wait = lbl == "Waiting"
		local st = kit.el(r1, "st", "span", {
			class = if is_wait then "t3p-status t3p-wait" else "t3p-status t3p-work",
		})
		kit.el(st, "sp", "span", { class = if is_wait then "t3p-spin t3p-spin-muted" else "t3p-spin" })
		kit.el(st, "tx", "span", { text = if el ~= "" then (lbl .. " " .. el) else lbl })
	elseif t.statusBadge == "done" then
		local st = kit.el(r1, "st", "span", { class = "t3p-status t3p-done" })
		kit.el(st, "ic", "span", { class = "t3p-ico-sm", icon = "check" })
		kit.el(st, "tx", "span", { text = t.statusBadgeLabel or "Done" })
	elseif t.statusBadge == "approval" or t.statusBadge == "limited" then
		kit.el(r1, "st", "span", {
			class = "t3p-pill t3p-pill-warn",
			text = t.statusBadgeLabel or "Approval",
		})
	elseif t.statusBadge == "woke" then
		local st = kit.el(r1, "st", "span", { class = "t3p-status t3p-woke" })
		kit.el(st, "ic", "span", { class = "t3p-ico-sm", icon = "clock" })
		kit.el(st, "tx", "span", { text = t.statusBadgeLabel or "Woke" })
	elseif t.statusBadge == "input" or t.statusBadge == "action" then
		kit.el(r1, "st", "span", {
			class = "t3p-pill t3p-pill-acc",
			text = t.statusBadgeLabel or "Needs you",
		})
	elseif t.statusBadge == "failed" then
		kit.el(r1, "st", "span", {
			class = "t3p-pill t3p-pill-err",
			text = t.statusBadgeLabel or "Failed",
		})
	else
		kit.el(r1, "age", "span", { class = "t3p-age", text = format_age(t.updatedAtMs, now_ms) })
	end

	if jump_idx and jump_idx >= 1 and jump_idx <= 9 then
		kit.el(r1, "ji", "span", { class = "t3p-jidx", text = tostring(jump_idx) })
	end

	-- Row 2: title (bold for unread/selected, receded for already read)
	local receded = (not is_selected) and (t.receded == true)
	local strong = is_selected
		or (t.unread == true)
		or (t.statusBadge == "approval")
		or (t.statusBadge == "input")
		or (t.statusBadge == "action")
	local title_cls = if strong
		then "t3p-title t3p-title-strong"
		elseif receded then "t3p-title t3p-title-read"
		else "t3p-title"
	kit.el(card, "r2", "div", { class = title_cls, text = t.title })

	-- Row 3: host icon + environment + right PR / subagents / provider
	local r3 = kit.el(card, "r3", "div", { class = "t3p-row3" })
	local env_wrap = kit.el(r3, "envw", "span", { class = "t3p-envw" })
	kit.el(env_wrap, "eic", "span", {
		class = if t.isRemote then "t3p-ico-xs t3p-acc" else "t3p-ico-xs",
		icon = if t.isRemote then "server" else "laptop",
	})
	kit.el(env_wrap, "etx", "span", { class = "t3p-env", text = t.environment })

	local rmeta = kit.el(r3, "rm", "span", { class = "t3p-rmeta" })
	if t.prCount and t.prCount > 0 then
		local pr = kit.el(rmeta, "pr", "span", { class = "t3p-pr" })
		kit.el(pr, "pic", "span", { class = "t3p-ico-xs", icon = "merge" })
		kit.el(pr, "ptx", "span", { text = "+" .. tostring(t.prCount) })
	end
	if t.runningSubagentCount and t.runningSubagentCount > 0 then
		local sub = kit.el(rmeta, "sub", "span", { class = "t3p-sub" })
		kit.el(sub, "sic", "span", { class = "t3p-ico-xs", icon = "cpu" })
		kit.el(sub, "stx", "span", { text = tostring(t.runningSubagentCount) })
	end
	local has_mark = type(t.providerMark) == "string" and t.providerMark ~= ""
	local prov = kit.el(rmeta, "pv", "span", {
		class = if has_mark then "t3p-prov t3p-prov-marked" else "t3p-prov",
	})
	render_provider_icon(prov, t)
	if has_mark then
		kit.el(prov, "pvm", "span", { class = "t3p-pmark", text = t.providerMark })
	end
end

local function render_compact_row(
	ui: any,
	parent: any,
	t: InboxThread,
	bucket: string,
	selected_id: string?,
	now_ms: number
)
	local is_selected = selected_id == t.id
	local row = kit.el(parent, "r_" .. t.id, "div", {
		class = if is_selected then "t3p-crow t3p-crow-sel" else "t3p-crow",
		title = build_thread_tooltip(t, bucket, now_ms),
		on = card_handlers(ui, t, bucket),
	})
	kit.el(row, "av", "span", {
		class = "t3p-av " .. avatar_tone_class(t.projectId),
		text = t.projectInitials,
	})
	kit.el(row, "ttl", "span", { class = "t3p-ctitle", text = t.title })
	if bucket == "snoozed" then
		local wk = kit.el(row, "wk", "span", { class = "t3p-wake" })
		kit.el(wk, "wic", "span", { class = "t3p-ico-xs", icon = "timer" })
		kit.el(wk, "wtx", "span", { text = format_snooze(t, now_ms) })
	else
		kit.el(row, "age", "span", { class = "t3p-age", text = format_age(t.updatedAtMs, now_ms) })
	end
end

local function render_sec_head(
	ui: any,
	parent: any,
	key: string,
	label: string,
	count: number,
	is_open: boolean,
	on_toggle: () -> ()
)
	local head = kit.el(parent, "sh_" .. key, "button", {
		class = "t3p-sechead",
		on = {
			click = function(_ev: any)
				on_toggle()
				render_panel(ui)
			end,
		},
	})
	kit.el(head, "lbl", "span", { class = "t3p-seclbl", text = label })
	local rhs = kit.el(head, "rhs", "span", { class = "t3p-secrhs" })
	kit.el(rhs, "cnt", "span", { class = "t3p-seccnt", text = tostring(count) })
	kit.el(rhs, "chv", "span", {
		class = "t3p-ico-xs",
		icon = if is_open then "chev" else "chev-r",
	})
end

-- ---------------------------------------------------------------------------
-- Header, Search, Environment Strip, Footer, and Context Menu
-- ---------------------------------------------------------------------------

local function render_header(ui: any, shell: any, m: PanelModel)
	local head = kit.el(shell, "head", "div", { class = "t3p-head" })
	local brand = kit.el(head, "brand", "span", { class = "t3p-brand" })
	kit.el(brand, "hide", "button", {
		class = "t3p-ibtn",
		icon = "sidebar",
		title = "Hide T3 Code sidebar (" .. leader_hint() .. " B)",
		on = { click = function() ui.send("panel", "hide-sidebar", "") end },
	})
	kit.el(brand, "btxt", "span", { text = "T3 Code" })

	local head_actions = kit.el(head, "hacts", "span", { class = "t3p-hacts" })
	if not m.connected then
		kit.el(head_actions, "off", "span", { class = "t3p-pill t3p-pill-muted", text = "Offline" })
	elseif (m.needsYouThreads or 0) > 0 then
		kit.el(head_actions, "ny", "span", {
			class = "t3p-pill t3p-pill-warn",
			text = tostring(m.needsYouThreads) .. "!",
		})
	end
	kit.el(head_actions, "grp", "button", {
		class = if group_by_project then "t3p-ibtn t3p-ibtn-on" else "t3p-ibtn",
		icon = "folder",
		title = if group_by_project then "Grouped by project (click for flat list)" else "Group inbox by project",
		on = {
			click = function()
				group_by_project = not group_by_project
				ui.send("panel", "toggle-group-project", if group_by_project then "1" else "0")
				render_panel(ui)
			end,
		},
	})
	kit.el(head_actions, "flt", "button", {
		class = if needs_only then "t3p-ibtn t3p-ibtn-on" else "t3p-ibtn",
		icon = if needs_only then "funnel-x" else "funnel",
		title = if needs_only then "Showing Needs You only" else "Filter: Needs You",
		on = {
			click = function()
				needs_only = not needs_only
				ui.send("panel", "toggle-needs-only", if needs_only then "1" else "0")
				render_panel(ui)
			end,
		},
	})
	kit.el(head_actions, "new", "button", {
		class = "t3p-ibtn",
		icon = "pen",
		title = "New thread (" .. leader_hint() .. " N)",
		on = { click = function() ui.send("panel", "new-thread", "") end },
	})
end

local function render_search_bar(ui: any, shell: any, on_key: (ev: any, from_search: boolean) -> ())
	local srow = kit.el(shell, "srow", "div", { class = "t3p-search-row" })
	kit.el(srow, "sico", "span", { class = "t3p-ico-xs t3p-muted", icon = "search" })
	local sin = kit.el(srow, "sin", "input", {
		class = "t3p-search-in",
		type = "text",
		placeholder = "Filter… (Alt Alt: Hub)",
		title = "Filter threads · ↑/↓ or Ctrl+J/K move · Enter open · Ctrl+S settle · Esc clear · Alt Alt opens T3 Hub from anywhere",
		value = query,
		on = {
			input = function(a: any, b: any)
				local ev = extract_ev(a, b)
				query = tostring(ev and ev.value or "")
				render_panel(ui)
			end,
			keydown = function(a: any, b: any)
				on_key(extract_ev(a, b), true)
			end,
		},
	})
	if type(sin) == "table" and type(sin.key) == "string" then
		search_input_key = sin.key
	end
	if query ~= "" then
		kit.el(srow, "sclr", "button", {
			class = "t3p-ibtn",
			icon = "x",
			title = "Clear search",
			on = {
				click = function()
					query = ""
					render_panel(ui)
				end,
			},
		})
	end
end

local function render_env_bar(ui: any, shell: any, envs: { InboxEnvironment }?)
	if type(envs) ~= "table" or #envs <= 1 then
		return
	end
	local erow = kit.el(shell, "erow", "div", { class = "t3p-envbar" })
	kit.el(erow, "e_all", "button", {
		class = if env_filter == nil then "t3p-envchip t3p-envchip-on" else "t3p-envchip",
		text = "All",
		title = "Show threads from all environments",
		on = {
			click = function()
				env_filter = nil
				ui.send("panel", "set-env-filter", "")
				render_panel(ui)
			end,
		},
	})
	for _, env_item in ipairs(envs) do
		local active = env_filter == env_item.id
		local tip = env_item.label .. " · " .. (env_item.url or "")
		if not env_item.connected then
			tip = tip .. "\nOffline" .. (if env_item.error then (": " .. env_item.error) else "") .. "\nClick to reconnect"
		end
		local chip = kit.el(erow, "e_" .. env_item.id, "button", {
			class = if active then "t3p-envchip t3p-envchip-on" else "t3p-envchip",
			title = tip,
			on = {
				click = function()
					if not env_item.connected then
						ui.send("panel", "reconnect-host", env_item.id)
						return
					end
					env_filter = if env_filter == env_item.id then nil else env_item.id
					ui.send("panel", "set-env-filter", env_filter or "")
					render_panel(ui)
				end,
			},
		})
		kit.el(chip, "dot", "span", {
			class = if env_item.connected then "t3p-edot t3p-edot-ok" else "t3p-edot t3p-edot-off",
		})
		kit.el(chip, "lbl", "span", { text = env_item.label })
	end
end

local function render_footer(ui: any, shell: any, m: PanelModel, selected_id: string?)
	local foot = kit.el(shell, "foot", "div", { class = "t3p-foot" })
	local fleft = kit.el(foot, "fl", "span", { class = "t3p-fgrp" })
	local wf_needs = m.workflowNeedsYou or 0

	local foot_buttons = {
		{
			key = "fwf",
			icon = "list",
			event = "open-workflows",
			cls = if wf_needs > 0 then "t3p-ibtn t3p-ibtn-on" else "t3p-ibtn",
			title = if wf_needs > 0
				then string.format("Open Workflows tab (%d waiting on you)", wf_needs)
				else "Open Workflows tab",
		},
		{ key = "flim", icon = "chart", event = "open-limits", cls = "t3p-ibtn", title = "Open Limits & Usage tab" },
		{ key = "fsched", icon = "timer", event = "open-schedules", cls = "t3p-ibtn", title = "Open Scheduled Tasks tab" },
		{ key = "fgit", icon = "branch", event = "open-git", cls = "t3p-ibtn", title = "Open Tern Git block for active thread" },
		{ key = "fdiff", icon = "diff", event = "open-review", cls = "t3p-ibtn", title = "Review active thread changes" },
		{ key = "fsh", icon = "terminal", event = "open-shell", cls = "t3p-ibtn", title = "Open worktree shell" },
		{ key = "fhost", icon = "server", event = "connect-host", cls = "t3p-ibtn", title = "Connect remote T3 Code host…" },
	}
	for _, b in ipairs(foot_buttons) do
		kit.el(fleft, b.key, "button", {
			class = b.cls,
			icon = b.icon,
			title = b.title,
			on = { click = function() ui.send("panel", b.event, "") end },
		})
	end

	if not selected_id then
		return
	end
	local sel_t = find_thread(selected_id)
	if not sel_t then
		return
	end
	local fright = kit.el(foot, "fr", "span", { class = "t3p-fgrp" })
	kit.el(fright, "fset", "button", {
		class = "t3p-ibtn",
		icon = if sel_t.settled then "inbox" else "check",
		title = if sel_t.settled then "Move to Inbox" else "Settle thread",
		on = {
			click = function()
				ui.send("thread", if sel_t.settled then "unsettle" else "settle", selected_id)
			end,
		},
	})
	kit.el(fright, "fsnz", "button", {
		class = "t3p-ibtn",
		icon = "timer",
		title = if sel_t.snoozedUntilMs then "Unsnooze" else "Snooze 1h",
		on = {
			click = function()
				ui.send("thread", if sel_t.snoozedUntilMs then "unsnooze" else "snooze1h", selected_id)
			end,
		},
	})
end

local function render_context_menu(ui: any, shell: any)
	if ctx_menu == nil then
		return
	end
	local cm = ctx_menu
	local target = find_thread(cm.threadId)
	if target == nil then
		ctx_menu = nil
		return
	end

	local tid = target.id
	local is_settled = target.settled == true or cm.bucket == "settled"
	local is_snoozed = target.snoozedUntilMs ~= nil or target.snoozeForever == true or cm.bucket == "snoozed"
	local is_running = target.running == true or cm.bucket == "working"
	local is_pinned = target.pinned == true

	local function close_menu()
		ctx_menu = nil
		render_panel(ui)
	end

	kit.el(shell, "ctx_bg", "div", {
		class = "t3p-ctx-backdrop",
		on = { click = close_menu, contextmenu = close_menu },
	})

	local menu = kit.el(shell, "ctx_menu", "div", { class = "t3p-ctx-menu t3p-ctx-" .. cm.pos })
	local mhead = kit.el(menu, "ctx_hd", "div", { class = "t3p-ctx-head" })
	kit.el(mhead, "ctx_ht", "span", { class = "t3p-ctx-title", text = target.title or tid })
	kit.el(mhead, "ctx_hx", "button", {
		class = "t3p-ctx-close",
		icon = "x",
		title = "Close menu",
		on = { click = close_menu },
	})

	local function add_item(id: string, label: string, icon_name: string, verb: string, danger: boolean?)
		local btn = kit.el(menu, "mi_" .. id, "button", {
			class = if danger then "t3p-ctx-item t3p-ctx-danger" else "t3p-ctx-item",
			on = {
				click = function()
					ctx_menu = nil
					ui.send("thread", verb, tid)
					render_panel(ui)
				end,
			},
		})
		kit.el(btn, "ic", "span", { class = "t3p-ico-xs", icon = icon_name })
		kit.el(btn, "lb", "span", { class = "t3p-ctx-lbl", text = label })
	end

	local function add_sep(id: string)
		kit.el(menu, "ms_" .. id, "div", { class = "t3p-ctx-sep" })
	end

	add_item("open_here", "Open in current tab", "message", "open_here", false)
	add_item("open", "Open in new tab", "sparkle", "open_tab", false)
	if latest_model.defaultOpenMode == "acp" then
		add_item("open_tsp", "Open in t3-tern", "terminal", "open_tsp", false)
	else
		add_item("open_acp", "Open in Tern ACP", "sparkle", "open_acp", false)
	end
	add_item("split", "Open in split", "sidebar", "split", false)
	if is_running then
		add_item("stop", "Stop run", "x", "stop", true)
	end

	add_sep("s1")
	if not is_settled and not is_snoozed then
		add_item("pin", if is_pinned then "Unpin" else "Pin to top", "pin", if is_pinned then "unpin" else "pin", false)
	end
	add_item("rename", "Rename…", "pen", "rename", false)
	add_item("fork", "Fork thread", "branch", "fork", false)
	if not is_settled and not is_snoozed and target.unread ~= true then
		add_item("unread", "Mark unread", "inbox", "mark_unread", false)
	end

	add_sep("s2")
	if is_settled then
		add_item("unsettle", "Move to Inbox", "inbox", "unsettle", false)
	else
		add_item("settle", "Settle", "check", "settle", false)
	end
	if is_snoozed then
		add_item("unsnooze", "Unsnooze", "timer", "unsnooze", false)
	else
		add_item("snz1h", "Snooze 1h", "timer", "snooze1h", false)
		add_item("snzinf", "Snooze forever (∞)", "timer", "snoozeinf", false)
	end

	add_sep("s3")
	if cm.confirmArchive then
		local crow = kit.el(menu, "mi_arch_conf", "div", { class = "t3p-ctx-confirm" })
		local yes_btn = kit.el(crow, "yes", "button", {
			class = "t3p-ctx-cbtn t3p-ctx-cbtn-bad",
			on = {
				click = function()
					ctx_menu = nil
					ui.send("thread", "archive", tid)
					render_panel(ui)
				end,
			},
		})
		kit.el(yes_btn, "lb", "span", { text = "Confirm archive" })
		local no_btn = kit.el(crow, "no", "button", {
			class = "t3p-ctx-cbtn",
			on = {
				click = function()
					if ctx_menu then
						ctx_menu.confirmArchive = false
					end
					render_panel(ui)
				end,
			},
		})
		kit.el(no_btn, "lb", "span", { text = "Cancel" })
	else
		local arch_btn = kit.el(menu, "mi_arch", "button", {
			class = "t3p-ctx-item t3p-ctx-danger",
			on = {
				click = function()
					if ctx_menu then
						ctx_menu.confirmArchive = true
					end
					render_panel(ui)
				end,
			},
		})
		kit.el(arch_btn, "ic", "span", { class = "t3p-ico-xs", icon = "x" })
		kit.el(arch_btn, "lb", "span", { class = "t3p-ctx-lbl", text = "Archive…" })
	end
end

-- ---------------------------------------------------------------------------
-- Main Panel Render
-- ---------------------------------------------------------------------------

render_panel = function(ui: any)
	view.render(ui, "", nil, function(root: any)
		local m = latest_model
		local now_ms = current_now_ms()
		local q_lower = string.lower(query)
		local selected_id = local_selected_id or m.activeThreadId

		if m.collapsed == true then
			local mini = kit.el(root, "root", "div", { class = "t3p-collapsed" })
			kit.el(mini, "show", "button", {
				class = "t3p-ibtn t3p-reopen-btn",
				icon = "sidebar",
				title = "Show T3 Code sidebar (" .. leader_hint() .. " B)",
				on = { click = function() ui.send("panel", "show-sidebar", "") end },
			})
			return
		end

		local inbox_items = filter_items(m.inbox, q_lower)
		local working_items = filter_items(m.working, q_lower)
		local snoozed_items = filter_items(m.snoozed, q_lower)
		local settled_items = filter_items(m.settled, q_lower)

		local inbox_groups_order: { string } = {}
		local inbox_groups_map: { [string]: { InboxThread } } = {}
		local flat_visible: { InboxThread } = {}
		if group_by_project then
			for _, t in ipairs(inbox_items) do
				local gname = if t.project and t.project ~= "" then t.project else "No project"
				if not inbox_groups_map[gname] then
					inbox_groups_map[gname] = {}
					table.insert(inbox_groups_order, gname)
				end
				table.insert(inbox_groups_map[gname], t)
			end
			for _, gname in ipairs(inbox_groups_order) do
				append_threads(flat_visible, inbox_groups_map[gname])
			end
		else
			append_threads(flat_visible, inbox_items)
		end
		if working_open then append_threads(flat_visible, working_items) end
		if snoozed_open then append_threads(flat_visible, snoozed_items) end
		if settled_open then append_threads(flat_visible, settled_items) end
		last_flat_visible = flat_visible

		local function run_selected_thread_action(act: string)
			if not selected_id then
				return
			end
			local cur = find_thread(selected_id)
			if not cur then
				return
			end
			if act == "settle" then
				ui.send("thread", if cur.settled then "unsettle" else "settle", selected_id)
			elseif act == "snooze" then
				ui.send("thread", if cur.snoozedUntilMs then "unsnooze" else "snooze1h", selected_id)
			elseif act == "pin" then
				ui.send("thread", if cur.pinned then "unpin" else "pin", selected_id)
			elseif act == "rename" then
				ui.send("thread", "rename", selected_id)
			end
		end

		local function handle_sidebar_key(ev: any, from_search: boolean)
			local k = tostring(if ev and ev.value ~= nil then ev.value else (ev and ev.key or ""))
			local k_low = string.lower(k)
			local has_primary = ev and (ev.primary == true or ev.ctrlKey == true or ev.metaKey == true)
			local has_alt = ev and (ev.alt == true or ev.altKey == true)
			if k == "ArrowDown" or (has_primary and not has_alt and k_low == "j") then
				step_sidebar_selection(ui, 1)
				return
			elseif k == "ArrowUp" or (has_primary and not has_alt and k_low == "k") then
				step_sidebar_selection(ui, -1)
				return
			elseif k == "Enter" then
				local target_id = selected_id or (if #flat_visible > 0 then flat_visible[1].id else nil)
				if target_id then
					local_selected_id = target_id
					ui.send("thread", "select", target_id)
					render_panel(ui)
				end
				return
			elseif k == "Escape" then
				if resizing then
					resizing = false
					sidebar_width = drag_start_w
					render_panel(ui)
				elseif ctx_menu ~= nil then
					ctx_menu = nil
					render_panel(ui)
				elseif query ~= "" then
					query = ""
					render_panel(ui)
				end
				return
			end
			-- Triage chords that work while typing in the sidebar Search input (aligned with thread tab: Ctrl+S settle)
			if has_primary and not has_alt and (k_low == "s" or k_low == "e") then
				run_selected_thread_action("settle")
				return
			elseif has_alt and not has_primary and k_low == "e" then
				run_selected_thread_action("settle")
				return
			end
			if from_search or has_primary or has_alt or (ev and ev.secondary == true) then
				return
			end
			if k == "j" then
				step_sidebar_selection(ui, 1)
			elseif k == "k" then
				step_sidebar_selection(ui, -1)
			elseif k == "/" then
				if ui.focus and search_input_key then
					pcall(ui.focus, search_input_key)
				end
			elseif k == "e" then
				run_selected_thread_action("settle")
			elseif k == "s" then
				run_selected_thread_action("snooze")
			elseif k == "p" then
				run_selected_thread_action("pin")
			elseif k == "r" then
				run_selected_thread_action("rename")
			end
		end

		local shell_class = "t3p-root t3p-sidebar t3p-w-" .. tostring(sidebar_width) .. (if resizing then " t3p-resizing" else "")
		local shell = kit.el(root, "root", "div", {
			class = shell_class,
			tabindex = "0",
			on = { keydown = function(a: any, b: any) handle_sidebar_key(extract_ev(a, b), false) end },
		})
		if type(shell) == "table" and type(shell.key) == "string" then
			shell_node_key = shell.key
		end

		render_header(ui, shell, m)
		render_search_bar(ui, shell, handle_sidebar_key)
		render_env_bar(ui, shell, m.environments)

		-- Badge indices 1..9 come strictly from the window-computed `jumpOrder` when unfiltered by text,
		-- guaranteeing that `<leader> 1..9` always opens the exact card carrying that badge.
		local jump_idx_by_id: { [string]: number } = {}
		if query == "" and type(m.jumpOrder) == "table" then
			for idx, tid in ipairs(m.jumpOrder) do
				if idx <= 9 and type(tid) == "string" then
					jump_idx_by_id[tid] = idx
				end
			end
		end
		local function take_jump_idx(tid: string): number?
			return jump_idx_by_id[tid]
		end

		-- Main Inbox scroller
		local inbox_box = kit.el(shell, "inbox", "div", {
			class = "t3p-inbox",
			motion = { flip = 180 },
		})
		if not m.connected then
			kit.el(inbox_box, "emp", "div", {
				class = "t3p-empty",
				text = m.error or "Connecting to T3 Code…",
			})
		elseif #inbox_items == 0 then
			kit.el(inbox_box, "emp", "div", {
				class = "t3p-empty",
				text = if query ~= ""
					then "No matching threads"
					elseif needs_only then "Nothing waiting on you"
					else "Inbox clear",
			})
		else
			if group_by_project then
				for gi, gname in ipairs(inbox_groups_order) do
					local gitems = inbox_groups_map[gname]
					local ghead = kit.el(inbox_box, "pg_" .. tostring(gi), "div", { class = "t3p-pgrp" })
					kit.el(ghead, "pgl", "span", { class = "t3p-pgrp-lbl", text = gname })
					kit.el(ghead, "pgc", "span", { class = "t3p-pgrp-cnt", text = tostring(#gitems) })
					for _, t in ipairs(gitems) do
						render_card(ui, inbox_box, t, "inbox", selected_id, now_ms, take_jump_idx(t.id))
					end
				end
			else
				for _, t in ipairs(inbox_items) do
					render_card(ui, inbox_box, t, "inbox", selected_id, now_ms, take_jump_idx(t.id))
				end
			end
		end

		-- Bottom pinned collapsible sections
		local is_filtered = query ~= "" or needs_only or (env_filter ~= nil and env_filter ~= "")
		local working_total = if is_filtered then #working_items else (m.workingCount or #working_items)
		local snoozed_total = if is_filtered then #snoozed_items else (m.snoozedCount or #snoozed_items)
		local settled_total = if is_filtered then #settled_items else (m.settledCount or #settled_items)

		if working_total > 0 or snoozed_total > 0 or settled_total > 0 then
			local bottom = kit.el(shell, "bottom", "div", { class = "t3p-bottom" })

			if working_total > 0 then
				render_sec_head(ui, bottom, "work", "Working", working_total, working_open, function()
					working_open = not working_open
					ui.send("panel", "section-toggle", "working")
				end)
				if working_open then
					local wlist = kit.el(bottom, "wlist", "div", { class = "t3p-sublist t3p-wlist" })
					for _, t in ipairs(working_items) do
						render_card(ui, wlist, t, "working", selected_id, now_ms, take_jump_idx(t.id))
					end
				end
			end

			if snoozed_total > 0 then
				render_sec_head(ui, bottom, "snz", "Snoozed", snoozed_total, snoozed_open, function()
					snoozed_open = not snoozed_open
					ui.send("panel", "section-toggle", "snoozed")
				end)
				if snoozed_open then
					local slist = kit.el(bottom, "slist", "div", { class = "t3p-sublist t3p-slist" })
					for _, t in ipairs(snoozed_items) do
						render_compact_row(ui, slist, t, "snoozed", selected_id, now_ms)
					end
				end
			end

			if settled_total > 0 then
				render_sec_head(ui, bottom, "set", "Settled", settled_total, settled_open, function()
					settled_open = not settled_open
					ui.send("panel", "section-toggle", "settled")
				end)
				if settled_open then
					local dlist = kit.el(bottom, "dlist", "div", { class = "t3p-sublist t3p-dlist" })
					for _, t in ipairs(settled_items) do
						render_compact_row(ui, dlist, t, "settled", selected_id, now_ms)
					end
				end
			end
		end

		render_footer(ui, shell, m, selected_id)
		render_context_menu(ui, shell)

		local function handle_resize_move(a: any, b: any)
			if not resizing then
				return
			end
			local ev = extract_ev(a, b)
			local cx = tonumber(ev and ev.clientX)
			if not cx then
				return
			end
			local next_w = snap_sidebar_width(drag_start_w + (cx - drag_start_x) / drag_scale)
			if next_w ~= sidebar_width then
				sidebar_width = next_w
				render_panel(ui)
			end
		end

		local function handle_resize_end(a: any, b: any)
			if not resizing then
				return
			end
			handle_resize_move(a, b)
			resizing = false
			ui.send("panel", "resize-sidebar", tostring(sidebar_width))
			render_panel(ui)
		end

		kit.el(shell, "resizer", "div", {
			class = if resizing then "t3p-resizer t3p-resizer-on" else "t3p-resizer",
			title = "Drag to resize sidebar · Double-click to reset",
			on = {
				pointerdown = function(a: any, b: any)
					local ev = extract_ev(a, b)
					if ev and (ev.button == "secondary" or ev.button == "middle") then
						return
					end
					local cx = tonumber(ev and ev.clientX) or sidebar_width
					resizing = true
					drag_start_x = cx
					drag_start_w = sidebar_width
					drag_scale = if cx > 40 and sidebar_width > 0 then (cx / sidebar_width) else 1
					render_panel(ui)
				end,
				pointermove = handle_resize_move,
				pointerup = handle_resize_end,
				pointercancel = handle_resize_end,
				dblclick = function()
					resizing = false
					sidebar_width = SIDEBAR_DEFAULT_W
					ui.send("panel", "resize-sidebar", tostring(sidebar_width))
					render_panel(ui)
				end,
			},
		})

		if resizing then
			kit.el(shell, "resize_pill", "div", {
				class = "t3p-resize-pill",
				text = tostring(sidebar_width) .. "px",
			})
			kit.el(shell, "resize_mask", "div", {
				class = "t3p-resize-mask",
				on = {
					pointermove = handle_resize_move,
					pointerup = handle_resize_end,
					pointercancel = handle_resize_end,
				},
			})
		end
	end)

	if latest_model.collapsed ~= true and not shortcuts_bound and ui.shortcut and shell_node_key then
		shortcuts_bound = true
		pcall(ui.shortcut, shell_node_key, "ctrl+j", "next", { label = "Next sidebar thread", category = "T3 Code Sidebar" })
		pcall(ui.shortcut, shell_node_key, "ctrl+k", "prev", { label = "Previous sidebar thread", category = "T3 Code Sidebar" })
		pcall(ui.shortcut, shell_node_key, "ctrl+s", "settle", { label = "Settle / unsettle thread", category = "T3 Code Sidebar" })
	end
end

-- ---------------------------------------------------------------------------
-- Lifecycle Entrypoints
-- ---------------------------------------------------------------------------

local function apply_model(model: PanelModel)
	latest_model = model or { connected = false }
	clock_offset_ms = 0
	if latest_model.nowMs and latest_model.nowMs > 0 then
		last_model_time_ms = latest_model.nowMs
	end
	if not resizing and type(latest_model.sidebarWidth) == "number" then
		sidebar_width = snap_sidebar_width(latest_model.sidebarWidth)
	end
	if type(latest_model.groupByProject) == "boolean" then
		group_by_project = latest_model.groupByProject
	end
	if type(latest_model.needsOnly) == "boolean" then
		needs_only = latest_model.needsOnly
	end
	if latest_model.envFilter ~= nil then
		env_filter = if latest_model.envFilter ~= "" then latest_model.envFilter else nil
	end
	draft_thread_set = {}
	if type(latest_model.draftThreadIds) == "table" then
		for _, id in ipairs(latest_model.draftThreadIds) do
			if type(id) == "string" then
				draft_thread_set[id] = true
			end
		end
	end
	if type(latest_model.workingOpen) == "boolean" then
		working_open = latest_model.workingOpen
	end
	if type(latest_model.snoozedOpen) == "boolean" then
		snoozed_open = latest_model.snoozedOpen
	end
	if type(latest_model.settledOpen) == "boolean" then
		settled_open = latest_model.settledOpen
	end
end

return {
	mount = function(ui: any, model: PanelModel)
		apply_model(model)
		last_active_thread_id = latest_model.activeThreadId
		if local_selected_id == nil and latest_model.activeThreadId then
			local_selected_id = latest_model.activeThreadId
		end
		render_panel(ui)
		tick_handle = ui.every(15000, function(u: any)
			clock_offset_ms += 15000
			render_panel(u)
		end)
	end,

	update = function(ui: any, model: PanelModel)
		apply_model(model)
		local next_active = latest_model.activeThreadId
		if next_active ~= last_active_thread_id then
			last_active_thread_id = next_active
			if next_active then
				local_selected_id = next_active
			end
		end
		render_panel(ui)
	end,

	event = function(ui: any, ev: any)
		if type(ev) == "table" then
			if ev.ev == "swipe" and type(ev.key) == "string" then
				local val = tostring(ev.value or "")
				local tid = string.match(ev.key, "/c_(.+)$") or string.match(ev.key, "^c_(.+)$")
				if tid then
					local cur = find_thread(tid)
					if cur then
						if val == "commit left settle" then
							ui.send("thread", if cur.settled then "unsettle" else "settle", tid)
							return
						elseif val == "commit right pin" then
							ui.send("thread", if cur.pinned then "unpin" else "pin", tid)
							return
						end
					end
				end
			elseif ev.ev == "shortcut" then
				local act = tostring(ev.value or "")
				if act == "next" then
					step_sidebar_selection(ui, 1)
					return
				elseif act == "prev" then
					step_sidebar_selection(ui, -1)
					return
				elseif act == "search" then
					if ui.focus and search_input_key then
						pcall(ui.focus, search_input_key)
					end
					return
				end
				local sid = local_selected_id or latest_model.activeThreadId
				if sid then
					local cur = find_thread(sid)
					if cur then
						if act == "settle" then
							ui.send("thread", if cur.settled then "unsettle" else "settle", sid)
							return
						elseif act == "snooze" then
							ui.send("thread", if cur.snoozedUntilMs then "unsnooze" else "snooze1h", sid)
							return
						elseif act == "pin" then
							ui.send("thread", if cur.pinned then "unpin" else "pin", sid)
							return
						elseif act == "rename" then
							ui.send("thread", "rename", sid)
							return
						end
					end
				end
			end
		end
		view.event(ui, ev)
	end,

	unmount = function(ui: any)
		if tick_handle ~= nil then
			ui.cancel(tick_handle)
			tick_handle = nil
		end
	end,
}
