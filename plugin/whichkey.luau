--!strict
-- Restricted client-side UI bundle for T3 Code's native Which-Key leader overlay (`overlay.modal`).
-- Opens on the configured leader chord (default `Alt+Space`), grabs focus immediately, displays
-- grouped single-key commands + live active thread context + 1..9 jump targets, and dispatches
-- on a single keypress (including when Alt is still held).

local kit: any = tern.kit
local view = kit.view()

type WkItem = {
	id: string,
	key: string, -- raw suffix from keymap.json (e.g. "n", "shift+a", "backspace", "space", "?")
	keyLabel: string, -- short keycap display (e.g. "n", "⇧A", "⌫", "␣", "?")
	label: string,
	danger: boolean?,
}

type WkColumn = {
	title: string,
	items: { WkItem },
}

type WkJump = {
	idx: number,
	id: string,
	title: string,
	needsYou: boolean?,
}

type WkModel = {
	leaderChord: string?,
	leaderLabel: string?,
	activeThreadTitle: string?,
	activeThreadProject: string?,
	needsYouCount: number?,
	columns: { WkColumn }?,
	jumps: { WkJump }?,
	keyMap: { [string]: string }?, -- normalized key token -> command id
}

local latest_model: WkModel = {}
local root_node_key: string? = nil

local function extract_ev(a: any, b: any): any
	if type(b) == "table" and b.ev ~= nil then
		return b
	end
	return a
end

local MODIFIER_ONLY: { [string]: boolean } = {
	alt = true,
	shift = true,
	control = true,
	ctrl = true,
	meta = true,
	super = true,
	os = true,
	altgraph = true,
}

-- Normalize a Tern PaneEvent `keydown` into the lookup token used in `model.keyMap`.
-- Intentionally ignores `ev.alt` so keeping the thumb on Alt after `Alt+Space` still fires!
local function normalize_keydown_token(ev: any): string?
	if type(ev) ~= "table" then
		return nil
	end
	local raw = tostring(ev.value or "")
	if raw == "" then
		return nil
	end
	local low = string.lower(raw)
	if MODIFIER_ONLY[low] then
		return nil
	end
	if low == "escape" or low == "esc" then
		return "__escape__"
	end
	if ev.primary == true then
		return nil
	end

	local shifted = ev.shift == true
	if raw == " " or low == "space" then
		return "space"
	end
	if low == "backspace" then
		return "backspace"
	end
	if low == "tab" then
		return "tab"
	end
	if raw == "?" or (raw == "/" and shifted) then
		return "?"
	end
	if string.match(raw, "^[1-9]$") and not shifted then
		return "digit_" .. raw
	end
	if #raw == 1 and string.match(raw, "^[A-Za-z]$") then
		if shifted then
			return "shift+" .. low
		end
		return low
	end
	return low
end

local function normalize_chord_key(k: string): string
	local low = string.lower(k)
	if low == " " or low == "space" then
		return "space"
	end
	if string.sub(low, 1, 6) == "digit_" and #low == 7 then
		return string.sub(low, 7, 7)
	end
	if string.sub(low, 1, 4) == "key_" and #low == 5 then
		return string.sub(low, 5, 5)
	end
	return low
end

local function matches_leader_chord(ev: any, leader_chord: string?): boolean
	if type(ev) ~= "table" or type(leader_chord) ~= "string" or leader_chord == "" then
		return false
	end
	local raw = tostring(ev.value or "")
	if raw == "" then
		return false
	end
	local ev_key = normalize_chord_key(raw)
	if MODIFIER_ONLY[ev_key] then
		return false
	end

	local want_alt = false
	local want_shift = false
	local want_ctrl = false
	local want_meta = false
	local base_key: string? = nil
	for part in string.gmatch(string.lower(leader_chord), "[^+]+") do
		if part == "alt" or part == "opt" or part == "option" then
			want_alt = true
		elseif part == "shift" then
			want_shift = true
		elseif part == "ctrl" or part == "control" then
			want_ctrl = true
		elseif part == "cmd" or part == "meta" or part == "super" then
			want_meta = true
		else
			base_key = normalize_chord_key(part)
		end
	end
	if not base_key or ev_key ~= base_key then
		return false
	end
	if want_alt ~= (ev.alt == true) then
		return false
	end
	if want_shift ~= (ev.shift == true) then
		return false
	end
	if want_ctrl or want_meta then
		return ev.primary == true or ev.secondary == true
	end
	return ev.primary ~= true and ev.secondary ~= true
end

local function leader_base_key(leader_chord: string?): string?
	if type(leader_chord) ~= "string" or leader_chord == "" then
		return nil
	end
	local last: string? = nil
	for part in string.gmatch(string.lower(leader_chord), "[^+]+") do
		last = part
	end
	return last
end

local function render_wk(ui: any)
	view.render(ui, "", nil, function(root: any)
		local m = latest_model
		local backdrop = kit.el(root, "wk_bg", "div", {
			class = "t3wk-backdrop",
			tabindex = "0",
			on = {
				click = function()
					ui.send("wk", "close", "")
				end,
				keydown = function(a: any, b: any)
					local ev = extract_ev(a, b)
					-- Pressing the exact leader chord a second time (e.g. Alt+X -> Alt+X) always opens
					-- the T3 Hub instead of accidentally firing a single-key command like `x` (stop_thread).
					if matches_leader_chord(ev, m.leaderChord) then
						ui.send("wk", "run", "quick_switch")
						return
					end
					local tok = normalize_keydown_token(ev)
					if not tok then
						return
					end
					if tok == "__escape__" then
						ui.send("wk", "close", "")
						return
					end
					local map = m.keyMap
					local cmd_id = if type(map) == "table" then map[tok] else nil
					-- Pressing an unbound leader base key (e.g. `;` after `Alt+;`) also opens the T3 Hub
					if not cmd_id then
						local base = leader_base_key(m.leaderChord)
						if base and tok == base then
							cmd_id = "quick_switch"
						end
					end
					if type(cmd_id) == "string" and cmd_id ~= "" then
						ui.send("wk", "run", cmd_id)
					else
						ui.send("wk", "close", "")
					end
				end,
			},
		})
		if type(backdrop) == "table" and type(backdrop.key) == "string" then
			root_node_key = backdrop.key
		end

		local card = kit.el(backdrop, "card", "div", {
			class = "t3wk-card",
			on = {
				click = function()
					-- Keep card background clicks from closing unexpectedly; item buttons handle their own clicks
				end,
			},
		})

		-- Header: brand + leader keycap + active thread context + needs-you pill
		local head = kit.el(card, "hd", "div", { class = "t3wk-head" })
		local hleft = kit.el(head, "hl", "div", { class = "t3wk-head-left" })
		kit.el(hleft, "cap", "span", {
			class = "t3wk-leader-cap",
			text = m.leaderLabel or "Alt+Space",
		})
		kit.el(hleft, "br", "span", { class = "t3wk-brand", text = "T3 Code" })
		if type(m.activeThreadTitle) == "string" and m.activeThreadTitle ~= "" then
			local ctx_txt = "· “" .. m.activeThreadTitle .. "”"
			if type(m.activeThreadProject) == "string" and m.activeThreadProject ~= "" then
				ctx_txt = ctx_txt .. " (" .. m.activeThreadProject .. ")"
			end
			kit.el(hleft, "ctx", "span", { class = "t3wk-ctx", text = ctx_txt })
		end
		local ny = tonumber(m.needsYouCount) or 0
		if ny > 0 then
			kit.el(hleft, "ny", "span", {
				class = "t3wk-ny-pill",
				text = tostring(ny) .. " needing you",
			})
		end
		kit.el(head, "hr", "span", {
			class = "t3wk-head-right",
			text = "Space Hub · ? All commands · Esc close",
		})

		-- 4-column grouped command grid
		local grid = kit.el(card, "grid", "div", { class = "t3wk-grid" })
		local cols = if type(m.columns) == "table" then m.columns else {}
		for ci, col in ipairs(cols) do
			local col_el = kit.el(grid, "c" .. tostring(ci), "div", { class = "t3wk-col" })
			kit.el(col_el, "ct", "div", { class = "t3wk-col-title", text = col.title })
			for _, item in ipairs(col.items) do
				local cls = if item.danger then "t3wk-item t3wk-item-danger" else "t3wk-item"
				local btn = kit.el(col_el, "i_" .. item.id, "button", {
					class = cls,
					on = {
						click = function()
							ui.send("wk", "run", item.id)
						end,
					},
				})
				kit.el(btn, "k", "span", { class = "t3wk-key", text = item.keyLabel })
				kit.el(btn, "l", "span", { class = "t3wk-lbl", text = item.label })
			end
		end

		-- Live 1..9 thread jump strip
		local jumps = if type(m.jumps) == "table" then m.jumps else {}
		if #jumps > 0 then
			local jbar = kit.el(card, "jumps", "div", { class = "t3wk-jumps" })
			kit.el(jbar, "jlbl", "span", { class = "t3wk-jumps-lbl", text = "Jump" })
			for _, j in ipairs(jumps) do
				local jcls = if j.needsYou then "t3wk-jbtn t3wk-jbtn-ny" else "t3wk-jbtn"
				local jbtn = kit.el(jbar, "j_" .. tostring(j.idx), "button", {
					class = jcls,
					title = j.title,
					on = {
						click = function()
							ui.send("wk", "run", "jump_thread_" .. tostring(j.idx))
						end,
					},
				})
				kit.el(jbtn, "jn", "span", { class = "t3wk-jnum", text = tostring(j.idx) })
				kit.el(jbtn, "jt", "span", { class = "t3wk-jttl", text = j.title })
			end
		end
	end)

	if root_node_key then
		if ui.layer then
			pcall(ui.layer, root_node_key, "modal", { trap = "modal", focus = root_node_key })
		end
		if ui.focus then
			pcall(ui.focus, root_node_key)
		end
	end
end

return {
	mount = function(ui: any, model: WkModel)
		latest_model = model or {}
		render_wk(ui)
	end,

	update = function(ui: any, model: WkModel)
		latest_model = model or {}
		render_wk(ui)
	end,

	event = function(ui: any, ev: any)
		view.event(ui, ev)
	end,
}
