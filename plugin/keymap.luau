--!strict
-- Single-source-of-truth global keymap loader, leader switcher, and live conflict checker.
-- Reads `plugin/keymap.json` (shared with Bun tests and `t3-tern keys`), registers every
-- command via `tern.command({ keys = ... })`, and validates leaders against `cx.actions:keys()`.

export type KeymapPreset = {
	chord: string,
	label: string,
	detail: string,
}

export type KeymapCommandSpec = {
	id: string,
	title: string,
	description: string?,
	icon: string?,
	group: string?,
	isLeaderTrigger: boolean?,
	direct: { string }?,
	leader: string?,
	leaderRepeat: boolean?,
	category: string?,
}

export type KeymapCatalog = {
	version: number,
	defaultLeader: string,
	leaderPresets: { KeymapPreset },
	commands: { KeymapCommandSpec },
}

export type KeymapConflict = {
	id: string,
	chord: string,
	heldBy: string,
}

export type WhichKeyItem = {
	id: string,
	key: string,
	keyLabel: string,
	label: string,
	danger: boolean?,
}

export type WhichKeyColumn = {
	title: string,
	items: { WhichKeyItem },
}

export type KeymapRuntime = {
	catalog: KeymapCatalog,
	get_leader: () -> string,
	format_chord: (raw: string) -> string,
	format_leader: () -> string,
	primary_hint: (id: string, live_by_action: { [string]: string }?) -> string,
	build_whichkey_data: () -> { columns: { WhichKeyColumn }, keyMap: { [string]: string } },
	live_keys_by_action: (cx: any) -> { [string]: string },
	register_handler: (id: string, fn: (cx: any) -> ()) -> (),
	register_all: () -> (),
	run_command_by_id: (cx: any, id: string) -> boolean,
	check_conflicts: (cx: any, candidate_leader: string?) -> { KeymapConflict },
	run_check_keybinds: (cx: any, quiet_if_ok: boolean) -> (),
	run_change_leader: (cx: any, on_changed: (() -> ())?) -> (),
}

local M = {}

local DISPLAY_TOKEN: { [string]: string } = {
	ctrl = "Ctrl",
	control = "Ctrl",
	alt = "Alt",
	opt = "Alt",
	option = "Alt",
	shift = "Shift",
	cmd = "Cmd",
	meta = "Cmd",
	super = "Super",
	space = "Space",
	tab = "Tab",
	enter = "Enter",
	escape = "Esc",
	esc = "Esc",
	backspace = "Backspace",
	delete = "Del",
	up = "↑",
	down = "↓",
	left = "←",
	right = "→",
}

local function format_single_chord(raw: string): string
	local parts: { string } = {}
	for tok in string.gmatch(raw, "[^+]+") do
		local low = string.lower(tok)
		if string.sub(low, 1, 6) == "digit_" and #low == 7 then
			table.insert(parts, string.sub(low, 7, 7))
		elseif string.sub(low, 1, 4) == "key_" and #low == 5 then
			table.insert(parts, string.upper(string.sub(low, 5, 5)))
		elseif DISPLAY_TOKEN[low] then
			table.insert(parts, DISPLAY_TOKEN[low])
		elseif #low == 1 then
			table.insert(parts, string.upper(low))
		else
			table.insert(parts, tok)
		end
	end
	return table.concat(parts, "+")
end

local function format_chord(raw: string): string
	local steps: { string } = {}
	for step in string.gmatch(raw, "[^>]+") do
		table.insert(steps, format_single_chord(step))
	end
	return table.concat(steps, " ")
end

local function split_steps(seq: string): { string }
	local out: { string } = {}
	for step in string.gmatch(string.lower(seq), "[^>]+") do
		local trimmed = string.match(step, "^%s*(.-)%s*$") or ""
		if trimmed ~= "" then
			table.insert(out, trimmed)
		end
	end
	return out
end

-- Exact prefix/overlap check matching Tern's `Keymap layering` rejection rule.
local function sequences_overlap(a: string, b: string): boolean
	local sa = split_steps(a)
	local sb = split_steps(b)
	if #sa == 0 or #sb == 0 then
		return false
	end
	local n = math.min(#sa, #sb)
	for i = 1, n do
		if sa[i] ~= sb[i] then
			return false
		end
	end
	return true
end

local WK_KEY_LABELS: { [string]: string } = {
	space = "␣",
	backspace = "⌫",
	tab = "⇥",
	["shift+a"] = "⇧A",
	["shift+s"] = "⇧S",
}

local WK_SHORT_LABELS: { [string]: string } = {
	quick_switch = "T3 Hub",
	hub_commands = "All commands",
	new_thread_tab = "Picker tab",
	approve_pending = "Answer request",
	settle_and_next = "Done & next",
	settle_thread = "Settle / Inbox",
	snooze_thread = "Snooze…",
	pin_thread = "Pin / unpin",
	toggle_read_thread = "Read / unread",
	triage_inbox = "Triage loop…",
	undo_triage = "Undo triage",
	new_thread = "New draft…",
	thread_pane = "Open split",
	rename_thread = "Rename…",
	fork_thread = "Fork thread",
	stop_thread = "Stop run",
	archive_thread = "Archive…",
	open_workflows = "Workflows",
	open_limits = "Limits",
	open_schedules = "Schedules",
	git_block = "Git block",
	review_changes = "Review diff",
	open_worktree_shell = "Worktree shell",
	board_block = "Kanban board",
	send_context = "Send context",
	pick_browser_element_to_thread = "Browser element",
	toggle_sidebar_panel = "Toggle sidebar",
	narrow_sidebar = "Narrow sidebar",
	widen_sidebar = "Widen sidebar",
	reset_sidebar_width = "Reset width",
	float_thread = "Float / dock",
	park_settled_tabs = "Park settled",
	connect_host = "Connect host…",
	change_leader = "Change leader…",
}

-- Global Tern keybinds: only `leader_menu` (the single leader chord) + explicit `direct` chords
-- are bound in Tern's keymap layer; leader sub-keys are dispatched live by the Which-Key overlay.
local function expand_keys(spec: KeymapCommandSpec, leader: string): { string }
	local out: { string } = {}
	local seen: { [string]: boolean } = {}
	local function add(k: string)
		local low = string.lower(k)
		if low ~= "" and not seen[low] then
			seen[low] = true
			table.insert(out, low)
		end
	end

	if spec.isLeaderTrigger == true and leader ~= "" then
		add(leader)
	end

	if type(spec.direct) == "table" then
		for _, k in ipairs(spec.direct) do
			add(k)
		end
	end

	return out
end

local function load_catalog(): KeymapCatalog
	local path = tern.plugin.dir .. "/keymap.json"
	local ok_read, raw = pcall(tern.fs.read, path)
	if ok_read and type(raw) == "string" and raw ~= "" then
		local ok_dec, parsed = pcall(tern.json.decode, raw)
		if ok_dec and type(parsed) == "table" and type(parsed.commands) == "table" then
			return parsed :: KeymapCatalog
		end
	end
	return {
		version = 1,
		defaultLeader = "alt+space",
		leaderPresets = {
			{ chord = "alt+space", label = "Alt+Space", detail = "Default leader" },
			{ chord = "alt+;", label = "Alt+;", detail = "Home-row leader" },
			{ chord = "alt+x", label = "Alt+X", detail = "Emacs-style leader" },
		},
		commands = {},
	}
end

local function read_effective_keymap(cx: any): { [string]: string }
	local out: { [string]: string } = {}
	if not cx or not cx.actions or not cx.actions.keys then
		return out
	end
	local ok, raw = pcall(function()
		return cx.actions:keys()
	end)
	if not ok or type(raw) ~= "table" then
		return out
	end
	for k, v in pairs(raw) do
		if type(k) == "string" then
			if type(v) == "string" then
				out[string.lower(k)] = v
			elseif type(v) == "table" and type(v[1]) == "string" then
				out[string.lower(k)] = v[1]
			end
		end
	end
	return out
end

local function read_user_keybinds(cx: any): { [string]: boolean }
	local out: { [string]: boolean } = {}
	if not cx or not cx.settings or not cx.settings.keybinds then
		return out
	end
	local ok, raw = pcall(function()
		return cx.settings:keybinds()
	end)
	if not ok or type(raw) ~= "table" then
		return out
	end
	for k, _ in pairs(raw) do
		if type(k) == "string" then
			out[string.lower(k)] = true
		end
	end
	return out
end

function M.create(): KeymapRuntime
	local catalog = load_catalog()
	local active_leader = catalog.defaultLeader or "alt+space"
	do
		local ok, saved = pcall(tern.kv.get, "leader")
		if ok and type(saved) == "string" and saved ~= "" then
			active_leader = string.lower(saved)
		end
	end

	local handlers: { [string]: (cx: any) -> () } = {}
	local spec_by_id: { [string]: KeymapCommandSpec } = {}
	for _, spec in ipairs(catalog.commands) do
		spec_by_id[spec.id] = spec
	end

	local function register_all()
		for _, spec in ipairs(catalog.commands) do
			local handler = handlers[spec.id]
			if handler then
				local keys = expand_keys(spec, active_leader)
				local def: { [string]: any } = {
					id = spec.id,
					title = spec.title,
					description = spec.description,
					icon = spec.icon,
					group = spec.group or "T3 Code",
					run = handler,
				}
				if #keys > 0 then
					def.keys = keys
				end
				tern.command(def :: any)
			end
		end
	end

	local function live_keys_by_action(cx: any): { [string]: string }
		local by_action: { [string]: string } = {}
		local effective = read_effective_keymap(cx)
		for chord, action_name in pairs(effective) do
			if string.sub(action_name, 1, 14) == "plugin.t3code." then
				-- Prefer the shortest / non-held-Alt chord when multiple exist
				local prev = by_action[action_name]
				if prev == nil or #chord < #prev then
					by_action[action_name] = chord
				end
			end
		end
		return by_action
	end

	local function primary_hint(id: string, live_by_action: { [string]: string }?): string
		local action_name = "plugin.t3code." .. id
		if live_by_action and type(live_by_action[action_name]) == "string" then
			return format_chord(live_by_action[action_name])
		end
		local spec = spec_by_id[id]
		if not spec then
			return ""
		end
		if type(spec.direct) == "table" and #spec.direct > 0 then
			return format_chord(spec.direct[1])
		end
		if type(spec.leader) == "string" and spec.leader ~= "" then
			return format_chord(active_leader .. ">" .. spec.leader)
		end
		if spec.isLeaderTrigger == true then
			return format_chord(active_leader)
		end
		return ""
	end

	local function build_whichkey_data(): { columns: { WhichKeyColumn }, keyMap: { [string]: string } }
		local key_map: { [string]: string } = {}
		local col_defs: { { title: string, cats: { [string]: boolean } } } = {
			{ title = "Triage", cats = { Triage = true } },
			{ title = "Thread & Find", cats = { Thread = true, Find = true } },
			{ title = "Views & Send", cats = { Views = true, Send = true } },
			{ title = "Layout & Setup", cats = { Layout = true, Setup = true } },
		}
		local cols: { WhichKeyColumn } = {}
		for _, cd in ipairs(col_defs) do
			table.insert(cols, { title = cd.title, items = {} })
		end

		for _, spec in ipairs(catalog.commands) do
			if type(spec.leader) == "string" and spec.leader ~= "" then
				local raw_k = string.lower(spec.leader)
				key_map[raw_k] = spec.id
				-- Skip digit_1..9 from the 4-column grid (they render in the live Jump strip below)
				if string.sub(raw_k, 1, 6) ~= "digit_" then
					local cat = spec.category or "Setup"
					local target_col = cols[4]
					for ci, cd in ipairs(col_defs) do
						if cd.cats[cat] then
							target_col = cols[ci]
							break
						end
					end
					local k_label = WK_KEY_LABELS[raw_k] or raw_k
					local short_lbl = WK_SHORT_LABELS[spec.id] or spec.title
					table.insert(target_col.items, {
						id = spec.id,
						key = raw_k,
						keyLabel = k_label,
						label = short_lbl,
						danger = spec.id == "archive_thread",
					})
				end
			end
		end

		return { columns = cols, keyMap = key_map }
	end

	local function check_conflicts(cx: any, candidate_leader: string?): { KeymapConflict }
		local leader = string.lower(candidate_leader or active_leader)
		local effective = read_effective_keymap(cx)
		local user_binds = read_user_keybinds(cx)
		local conflicts: { KeymapConflict } = {}

		-- Collect non-t3code bindings from the live effective keymap
		local external_binds: { { chord: string, action: string } } = {}
		for chord, action_name in pairs(effective) do
			if string.sub(action_name, 1, 14) ~= "plugin.t3code." then
				table.insert(external_binds, { chord = chord, action = action_name })
			end
		end

		-- Collect T3's own direct chords so a candidate leader cannot collide with them
		local t3_direct_binds: { { id: string, chord: string } } = {}
		for _, spec in ipairs(catalog.commands) do
			if type(spec.direct) == "table" then
				for _, d in ipairs(spec.direct) do
					local low = string.lower(d)
					if low ~= "" then
						table.insert(t3_direct_binds, { id = spec.id, chord = low })
					end
				end
			end
		end

		for _, spec in ipairs(catalog.commands) do
			local keys = expand_keys(spec, leader)
			for _, k in ipairs(keys) do
				local found_clash: string? = nil
				if spec.isLeaderTrigger == true then
					for _, own in ipairs(t3_direct_binds) do
						if own.id ~= spec.id and sequences_overlap(k, own.chord) then
							found_clash = "plugin.t3code." .. own.id .. " (" .. format_chord(own.chord) .. ")"
							break
						end
					end
				end
				-- If the user explicitly customized this chord in settings.json, skip external check
				if found_clash == nil and not user_binds[k] then
					for _, ext in ipairs(external_binds) do
						if sequences_overlap(k, ext.chord) then
							found_clash = ext.action .. " (" .. format_chord(ext.chord) .. ")"
							break
						end
					end
				end
				if found_clash then
					table.insert(conflicts, {
						id = spec.id,
						chord = k,
						heldBy = found_clash,
					})
				end
			end
		end

		return conflicts
	end

	local function validate_leader_chord(raw: string): (string?, string?)
		local trimmed = string.lower(string.match(raw, "^%s*(.-)%s*$") or "")
		if trimmed == "" then
			return nil, "Leader cannot be empty"
		end
		if string.find(trimmed, ">", 1, true) ~= nil then
			return nil, "Leader must be a single chord (no '>')"
		end
		if string.find(trimmed, "+", 1, true) == nil then
			return nil, "Leader must include a modifier (e.g. alt+space, alt+;, alt+x)"
		end
		if string.match(trimmed, "^ctrl%+[a-z]$") ~= nil then
			return nil, "Bare Ctrl+letter collides with terminal/editor shortcuts; use Alt+… or Ctrl+; instead"
		end
		return trimmed, nil
	end

	local function apply_leader(cx: any, raw_chord: string, on_changed: (() -> ())?)
		local chord, err = validate_leader_chord(raw_chord)
		if not chord then
			cx:toast("error", "T3 Code", err or "Invalid leader chord")
			return
		end
		-- Pre-check against Tern's live keymap and T3's own direct chords BEFORE saving or re-registering;
		-- only block on conflicts affecting the candidate leader chord itself (not unrelated direct chords).
		local conflicts = check_conflicts(cx, chord)
		local leader_conflict: KeymapConflict? = nil
		for _, c in ipairs(conflicts) do
			local c_spec = spec_by_id[c.id]
			if (c_spec ~= nil and c_spec.isLeaderTrigger == true) or sequences_overlap(c.chord, chord) then
				leader_conflict = c
				break
			end
		end
		if leader_conflict ~= nil then
			cx:toast(
				"error",
				"T3 Code",
				string.format(
					"Cannot use %s: conflicts with %s",
					format_chord(chord),
					leader_conflict.heldBy
				)
			)
			return
		end
		active_leader = chord
		pcall(tern.kv.set, "leader", active_leader)
		register_all()
		if on_changed then
			on_changed()
		end
		cx:toast("success", "T3 Code", "T3 leader set to " .. format_chord(active_leader))
	end

	local function run_change_leader(cx: any, on_changed: (() -> ())?)
		if not cx then
			return
		end
		local items: { any } = {}
		for _, preset in ipairs(catalog.leaderPresets) do
			table.insert(items, {
				label = preset.label,
				detail = preset.detail,
				icon = "sliders",
				current = string.lower(preset.chord) == active_leader,
				chord = preset.chord,
			})
		end
		table.insert(items, {
			label = "Custom chord…",
			detail = "Enter any free Tern chord (e.g. alt+;, alt+x, ctrl+;)",
			icon = "pen",
			chord = "__custom__",
		})
		cx:pick({
			placeholder = "Choose T3 Code leader prefix (current: " .. format_chord(active_leader) .. ")…",
			icon = "sliders",
			action = "set leader",
			items = items,
		}):next(function(choice: any, _err: any, ncx: any)
			if type(choice) ~= "table" or not ncx then
				return
			end
			if choice.chord == "__custom__" then
				ncx:prompt({
					title = "Custom T3 Code leader chord",
					value = active_leader,
					placeholder = "e.g. alt+space, alt+;, alt+x, ctrl+;",
					icon = "sliders",
					action = "apply",
				}):next(function(typed: any, perr: any, ncx2: any)
					if not perr and type(typed) == "string" and ncx2 then
						apply_leader(ncx2, typed, on_changed)
					end
				end)
				return
			end
			if type(choice.chord) == "string" then
				apply_leader(ncx, choice.chord, on_changed)
			end
		end)
	end

	local function run_check_keybinds(cx: any, quiet_if_ok: boolean)
		if not cx then
			return
		end
		local effective = read_effective_keymap(cx)
		local has_effective = next(effective) ~= nil
		if not has_effective then
			if not quiet_if_ok then
				cx:toast("info", "T3 Code", "Live keymap inspection unavailable in this Tern build")
			end
			return
		end
		local user_binds = read_user_keybinds(cx)
		local missing: { { id: string, chord: string, heldBy: string } } = {}
		for _, spec in ipairs(catalog.commands) do
			if handlers[spec.id] then
				local keys = expand_keys(spec, active_leader)
				if #keys > 0 then
					local primary = keys[1]
					local expected_action = "plugin.t3code." .. spec.id
					local actual = effective[primary]
					if actual ~= expected_action and not user_binds[primary] then
						table.insert(missing, {
							id = spec.id,
							chord = primary,
							heldBy = actual or "unbound",
						})
					end
				end
			end
		end

		if #missing == 0 then
			if not quiet_if_ok then
				cx:toast(
					"success",
					"T3 Code",
					string.format("All T3 keybinds active (leader: %s)", format_chord(active_leader))
				)
			end
			return
		end

		local first = missing[1]
		cx:toast(
			"warning",
			"T3 Code Keybinds",
			string.format(
				"%d bind(s) shadowed (e.g. %s held by %s) — run Change T3 Leader Key",
				#missing,
				format_chord(first.chord),
				first.heldBy
			)
		)
	end

	return {
		catalog = catalog,
		get_leader = function()
			return active_leader
		end,
		format_chord = format_chord,
		format_leader = function()
			return format_chord(active_leader)
		end,
		primary_hint = primary_hint,
		build_whichkey_data = build_whichkey_data,
		live_keys_by_action = live_keys_by_action,
		register_handler = function(id: string, fn: (cx: any) -> ())
			handlers[id] = fn
		end,
		register_all = register_all,
		run_command_by_id = function(cx: any, id: string): boolean
			local fn = handlers[id]
			if fn then
				fn(cx)
				return true
			end
			return false
		end,
		check_conflicts = check_conflicts,
		run_check_keybinds = run_check_keybinds,
		run_change_leader = run_change_leader,
	}
end

return M
