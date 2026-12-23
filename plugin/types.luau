--!strict
-- Shared structural types between `window.luau`, `commands.luau`, `integrations.luau`, `keymap.luau`, and `chrome.luau`.

local keymap_mod = require("./keymap")

export type KeymapRuntime = keymap_mod.KeymapRuntime

export type LastCmdInfo = {
	command: string,
	status: number?,
	cwd: string?,
}

export type WaitingTarget = {
	kind: string,
	thread: any?,
}

export type PluginFlows = {
	run_quick_switch: (cx: any, commands_first: boolean?) -> (),
	run_quick_new_thread: (cx: any, preset_project_id: string?, preset_env_id: string?) -> (),
	run_connect_remote_host: (cx: any) -> (),
	prompt_rename_thread: (cx: any, tid: string) -> (),
	send_payload_to_thread: (cx: any, payload: string, success_msg: string) -> (),
	send_last_terminal_output: (cx: any) -> boolean,
	send_selection_to_thread: (cx: any) -> boolean,
}

export type PluginApi = {
	keymap: KeymapRuntime,
	truncate_utf8: (text: string, max_chars: number, suffix: string?) -> string,
	build_cli_argv: (subargs: { string }) -> { string },
	get_status: () -> { [string]: any },
	get_thread_for_pane: (pane_id: number) -> string?,
	get_special_kind_for_pane: (pane_id: number) -> string?,
	get_last_cmd: (pane_id: number) -> LastCmdInfo?,
	recent_thread_ids: () -> { string },
	all_listed_threads: () -> { any },
	find_threads_for_github_url: (url: string) -> { any },
	sidebar_jump_list: () -> { any },
	find_thread_meta: (tid: string) -> any,
	find_active_thread_id: (cx: any) -> string?,
	is_thread_focused: (cx: any, tid: string) -> boolean,
	thread_local_cwd: (meta: any) -> string?,
	thread_env_id: (meta: any) -> string?,
	open_in_tab: (cx: any, subargs: { string }, cwd: string?) -> number?,
	open_in_split: (cx: any, subargs: { string }, cwd: string?) -> number?,
	open_remote_ssh_pane: (cx: any, ssh_host: string, dir: string, direction: string, extra_cmd: string?) -> (),
	open_or_focus_thread: (cx: any, tid: string, explicit_cwd: string?, explicit_env_id: string?) -> (),
	open_thread_in_current_tab: (cx: any, tid: string, explicit_cwd: string?, explicit_env_id: string?) -> (),
	open_thread_in_acp: (cx: any, tid: string, explicit_cwd: string?, explicit_env_id: string?) -> (),
	open_thread_in_tsp: (cx: any, tid: string, explicit_cwd: string?, explicit_env_id: string?) -> (),
	get_default_open_mode: () -> string,
	toggle_default_open_mode: () -> string,
	open_thread_from_meta: (cx: any, meta: any) -> boolean,
	open_or_focus_special_tab: (cx: any, kind: string, subcmd: string, expected_title: string) -> (),
	pick_next_waiting: (exclude_tid: string?) -> WaitingTarget?,
	open_waiting_target: (cx: any, target: WaitingTarget) -> (),
	jump_to_next_waiting: (cx: any, exclude_tid: string?, empty_toast: string?) -> (),
	step_sidebar_thread: (cx: any, delta: number) -> (),
	step_recent_history: (cx: any, delta: number) -> (),
	send_stream_cmd: (payload: { [string]: any }) -> boolean,
	toggle_sidebar_panel: () -> (),
	adjust_sidebar_width: (delta: number?) -> number,
	on_leader_changed: () -> (),
}

return {}
