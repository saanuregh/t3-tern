import type { JSX } from "@stencil-hq/tern";
import type { ProviderInteractionMode, RuntimeMode } from "../../t3/contracts.ts";

import type { DraftEditorMode } from "../composer/draftEditor.ts";
import { actionHint } from "../keys/threadActions.ts";
import { RUNTIME_MODES } from "./modals.tsx";

export interface ThreadPrefsCallbacks {
  readonly onChangeRuntimeMode: (mode: RuntimeMode) => void;
  readonly onTogglePlanMode: (enabled: boolean) => void;
  readonly onChangeDraftEditorMode?: (mode: DraftEditorMode) => void;
  readonly onOpenModelPicker: () => void;
  readonly onToggleSettle: () => void;
  readonly onTogglePin?: () => void;
  readonly onForkThread?: () => void;
  readonly onMarkUnread?: () => void;
  readonly onSnooze1h?: () => void;
  readonly onArchive?: () => void;
  readonly onNewThread?: () => void;
  readonly onOpenShell?: () => void;
  readonly onClose: () => void;
}

export function renderThreadPrefs(input: {
  readonly environmentLabel: string;
  readonly serverUrl: string;
  readonly viaMux: boolean;
  readonly modelLabel: string;
  readonly runtimeMode: RuntimeMode;
  readonly supportedRuntimeModes?: readonly RuntimeMode[];
  readonly interactionMode: ProviderInteractionMode;
  readonly supportsPlanMode?: boolean;
  readonly draftEditorMode?: DraftEditorMode;
  readonly isSettled: boolean;
  readonly isPinned?: boolean;
  readonly hasWorktree?: boolean;
  readonly page: "thread" | "connection";
  readonly focusRowId?: string;
  readonly onPage: (page: "thread" | "connection") => void;
  readonly callbacks: ThreadPrefsCallbacks;
}): JSX.Element {
  const allowedRuntimeModes =
    input.supportedRuntimeModes && input.supportedRuntimeModes.length > 0
      ? RUNTIME_MODES.filter(
          (m) => input.supportedRuntimeModes!.includes(m.id) || m.id === input.runtimeMode,
        )
      : RUNTIME_MODES;
  const runtimeOptions = (allowedRuntimeModes.length > 0 ? allowedRuntimeModes : RUNTIME_MODES).map(
    (m) => ({
      value: m.id,
      label: m.label,
      detail: m.detail,
    }),
  );

  return (
    <prefs
      key="t3_prefs"
      title="T3 Code Preferences"
      lead={`${input.environmentLabel} · ${input.serverUrl}`}
      page={input.page}
      focus={input.focusRowId}
      pages={[
        { id: "thread", label: "Thread", icon: "sliders" },
        { id: "connection", label: "Connection", icon: "server" },
      ]}
      sections={
        input.page === "thread"
          ? [
              {
                id: "agent",
                title: "Agent behavior",
                rows: [
                  {
                    id: "runtime_mode",
                    label: "Runtime permission mode",
                    hint: "Controls when the coding agent asks for approval before edits or commands.",
                    control: {
                      k: "choice",
                      value: input.runtimeMode,
                      options: runtimeOptions,
                    },
                  },
                  ...(input.supportsPlanMode !== false
                    ? [
                        {
                          id: "plan_mode",
                          label: "Plan mode",
                          hint: "Ask the agent to produce a plan before editing files.",
                          control: { k: "switch" as const, on: input.interactionMode === "plan" },
                        },
                      ]
                    : []),
                  {
                    id: "model",
                    label: "Model",
                    hint: `Current: ${input.modelLabel}`,
                    control: { k: "action", act: "pick-model", label: "Switch model…" },
                  },
                  ...(input.callbacks.onChangeDraftEditorMode
                    ? [
                        {
                          id: "draft_editor",
                          label: "Draft editor",
                          hint: `Used by Edit draft in editor (${actionHint("editInEditor")} / /edit).`,
                          control: {
                            k: "choice" as const,
                            value: input.draftEditorMode ?? "tern",
                            options: [
                              {
                                value: "tern",
                                label: "Tern Editor",
                                detail: "Native Tern File block beside this tab (default)",
                              },
                              {
                                value: "external",
                                label: "External ($EDITOR)",
                                detail: "Open in $VISUAL / $EDITOR split",
                              },
                            ],
                          },
                        },
                      ]
                    : []),
                ],
              },
              {
                id: "triage",
                title: "Thread & workspace",
                rows: [
                  {
                    id: "settle",
                    label: input.isSettled ? "Thread is settled" : "Thread is active",
                    hint: `Settled threads move out of your active inbox (${actionHint("settle")}).`,
                    control: {
                      k: "action",
                      act: "toggle-settle",
                      label: input.isSettled ? "Unsettle" : "Settle",
                    },
                  },
                  ...(input.callbacks.onTogglePin
                    ? [
                        {
                          id: "pin",
                          label: input.isPinned ? "Thread is pinned" : "Pin thread",
                          hint: "Pinned threads stay at the top of your inbox.",
                          control: {
                            k: "action" as const,
                            act: "toggle-pin",
                            label: input.isPinned ? "Unpin" : "Pin",
                          },
                        },
                      ]
                    : []),
                  ...(input.callbacks.onForkThread
                    ? [
                        {
                          id: "fork",
                          label: "Fork thread",
                          hint: "Branch a new thread from the current state.",
                          control: {
                            k: "action" as const,
                            act: "fork-thread",
                            label: "Fork…",
                          },
                        },
                      ]
                    : []),
                  ...(input.callbacks.onMarkUnread
                    ? [
                        {
                          id: "unread",
                          label: "Mark unread",
                          hint: "Restore the unread indicator in Inbox.",
                          control: {
                            k: "action" as const,
                            act: "mark-unread",
                            label: "Mark unread",
                          },
                        },
                      ]
                    : []),
                  ...(input.callbacks.onSnooze1h
                    ? [
                        {
                          id: "snooze",
                          label: "Snooze thread",
                          hint: "Hide from active inbox for 1 hour.",
                          control: {
                            k: "action" as const,
                            act: "snooze-1h",
                            label: "Snooze 1h",
                          },
                        },
                      ]
                    : []),
                  ...(input.callbacks.onOpenShell
                    ? [
                        {
                          id: "shell",
                          label: "Worktree shell",
                          hint: "Open a split shell in this thread's workspace directory.",
                          disabled:
                            input.hasWorktree === false
                              ? "Thread has no local workspace path"
                              : undefined,
                          control: {
                            k: "action" as const,
                            act: "open-shell",
                            label: "Open shell",
                          },
                        },
                      ]
                    : []),
                  ...(input.callbacks.onNewThread
                    ? [
                        {
                          id: "new_thread",
                          label: "New thread",
                          hint: `Launch a new thread or worktree (${actionHint("newThread")}).`,
                          control: {
                            k: "action" as const,
                            act: "new-thread",
                            label: "New thread…",
                          },
                        },
                      ]
                    : []),
                  ...(input.callbacks.onArchive
                    ? [
                        {
                          id: "archive",
                          label: "Archive thread",
                          hint: "Move this thread out of active and settled lists.",
                          control: {
                            k: "action" as const,
                            act: "archive",
                            label: "Archive",
                          },
                        },
                      ]
                    : []),
                ],
              },
            ]
          : [
              {
                id: "transport",
                title: "Server connection",
                rows: [
                  {
                    id: "env",
                    label: "Environment",
                    hint: input.environmentLabel,
                    control: { k: "action", act: "close", label: "Done" },
                  },
                  {
                    id: "mux",
                    label: "Transport",
                    hint: input.viaMux
                      ? "Shared local Unix-socket mux daemon (1 WebSocket per T3 server)"
                      : "Direct WebSocket connection (--direct)",
                    control: { k: "action", act: "close", label: "Close" },
                  },
                ],
              },
            ]
      }
      onChange={(ev) => {
        if (ev.item === "runtime_mode" && typeof ev.value === "string") {
          input.callbacks.onChangeRuntimeMode(ev.value as RuntimeMode);
        } else if (ev.item === "plan_mode" && typeof ev.value === "boolean") {
          input.callbacks.onTogglePlanMode(ev.value);
        } else if (ev.item === "draft_editor" && (ev.value === "tern" || ev.value === "external")) {
          input.callbacks.onChangeDraftEditorMode?.(ev.value);
        }
      }}
      onAction={{
        page: (ev) => {
          if (ev.value === "thread" || ev.value === "connection") {
            input.onPage(ev.value);
          }
        },
        "pick-model": () => input.callbacks.onOpenModelPicker(),
        "toggle-settle": () => input.callbacks.onToggleSettle(),
        "toggle-pin": () => input.callbacks.onTogglePin?.(),
        "fork-thread": () => input.callbacks.onForkThread?.(),
        "mark-unread": () => input.callbacks.onMarkUnread?.(),
        "snooze-1h": () => input.callbacks.onSnooze1h?.(),
        archive: () => input.callbacks.onArchive?.(),
        "new-thread": () => input.callbacks.onNewThread?.(),
        "open-shell": () => input.callbacks.onOpenShell?.(),
        close: () => input.callbacks.onClose(),
      }}
    />
  );
}
