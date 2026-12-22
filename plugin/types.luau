--!strict
-- Shared structural types between `window.luau`, `commands.luau`, and `chrome.luau`.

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
	run_quick_switch: (cx: any) -> (),
	run_quick_new_thread: (cx: any, preset_project_id: string?, preset_env_id: string?) -> (),
	run_connect_remote_host: (cx: any) -> (),
	prompt_rename_thread: (cx: any, tid: string) -> (),
}

export type PluginApi = {
	build_cli_argv: (subargs: { string }) -> { string },
	get_status: () -> { [string]: any },
	get_thread_for_pane: (pane_id: number) -> string?,
	get_special_kind_for_pane: (pane_id: number) -> string?,
	get_last_cmd: (pane_id: number) -> LastCmdInfo?,
	all_listed_threads: () -> { any },
	sidebar_jump_list: () -> { any },
	find_thread_meta: (tid: string) -> any,
	find_active_thread_id: (cx: any) -> string?,
	thread_local_cwd: (meta: any) -> string?,
	thread_env_id: (meta: any) -> string?,
	open_in_tab: (cx: any, subargs: { string }, cwd: string?) -> number?,
	open_in_split: (cx: any, subargs: { string }, cwd: string?) -> number?,
	open_remote_ssh_pane: (cx: any, ssh_host: string, dir: string, direction: string, extra_cmd: string?) -> (),
	open_or_focus_thread: (cx: any, tid: string, explicit_cwd: string?, explicit_env_id: string?) -> (),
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
}

return {}
