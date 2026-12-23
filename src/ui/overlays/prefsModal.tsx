import type { JSX } from "@stencil-hq/tern";
import type {
  AgentToolsListResult,
  ProviderInteractionMode,
  RuntimeMode,
} from "../../t3/contracts.ts";

import type { DraftEditorMode } from "../composer/draftEditor.ts";
import { actionHint } from "../keys/threadActions.ts";
import { RUNTIME_MODES } from "./modals.tsx";

export type ThreadPrefsPage = "thread" | "tools" | "connection";

export interface ThreadPrefsCallbacks {
  readonly onChangeRuntimeMode: (mode: RuntimeMode) => void;
  readonly onTogglePlanMode: (enabled: boolean) => void;
  readonly onChangeDraftEditorMode?: (mode: DraftEditorMode) => void;
  readonly onOpenModelPicker: () => void;
  readonly onToggleSettle: () => void;
  readonly onToggleAutoSettle?: (enabled: boolean) => void;
  readonly onToggleMcpServer?: (name: string, enabled: boolean) => void;
  readonly onToggleSkill?: (name: string, enabled: boolean) => void;
  readonly onTogglePin?: () => void;
  readonly onRenameThread?: () => void;
  readonly onFindInThread?: () => void;
  readonly onForkThread?: () => void;
  readonly onMarkUnread?: () => void;
  readonly onSnooze1h?: () => void;
  readonly onArchive?: () => void;
  readonly onOpenArchived?: () => void;
  readonly onDeleteThread?: () => void;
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
  readonly autoSettleEnabled?: boolean;
  readonly agentTools?: AgentToolsListResult | null;
  readonly hasWorktree?: boolean;
  readonly page: ThreadPrefsPage;
  readonly focusRowId?: string;
  readonly onPage: (page: ThreadPrefsPage) => void;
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

  const hasToolsPage = Boolean(
    input.agentTools &&
    (input.agentTools.mcpServers.length > 0 || input.agentTools.skills.length > 0),
  );
  const activePage: ThreadPrefsPage =
    input.page === "tools" && !hasToolsPage ? "thread" : input.page;

  return (
    <prefs
      key="t3_prefs"
      title="T3 Code Preferences"
      lead={`${input.environmentLabel} · ${input.serverUrl}`}
      page={activePage}
      focus={input.focusRowId}
      pages={[
        { id: "thread", label: "Thread", icon: "sliders" },
        ...(hasToolsPage ? [{ id: "tools", label: "Tools", icon: "tools" as const }] : []),
        { id: "connection", label: "Connection", icon: "server" },
      ]}
      sections={
        activePage === "thread"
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
                  ...(input.callbacks.onToggleAutoSettle
                    ? [
                        {
                          id: "auto_settle",
                          label: "Auto-settle thread",
                          hint: "Automatically settle this thread after a quiet period.",
                          control: {
                            k: "switch" as const,
                            on: input.autoSettleEnabled !== false,
                          },
                        },
                      ]
                    : []),
                  ...(input.callbacks.onRenameThread
                    ? [
                        {
                          id: "rename",
                          label: "Rename thread",
                          hint: "Update the thread title (/rename).",
                          control: {
                            k: "action" as const,
                            act: "rename-thread",
                            label: "Rename…",
                          },
                        },
                      ]
                    : []),
                  ...(input.callbacks.onFindInThread
                    ? [
                        {
                          id: "find",
                          label: "Find in thread",
                          hint: "Search messages across full thread history (/find).",
                          control: {
                            k: "action" as const,
                            act: "find-in-thread",
                            label: "Find…",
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
                  ...(input.callbacks.onOpenArchived
                    ? [
                        {
                          id: "archived_list",
                          label: "Archived threads",
                          hint: "View, restore, or delete archived threads (/archived).",
                          control: {
                            k: "action" as const,
                            act: "open-archived",
                            label: "Browse…",
                          },
                        },
                      ]
                    : []),
                  ...(input.callbacks.onDeleteThread
                    ? [
                        {
                          id: "delete_thread",
                          label: "Delete thread",
                          hint: "Permanently remove this thread (asks for confirmation).",
                          control: {
                            k: "action" as const,
                            act: "delete-thread",
                            label: "Delete…",
                          },
                        },
                      ]
                    : []),
                ],
              },
            ]
          : activePage === "tools"
            ? [
                ...(input.agentTools && input.agentTools.mcpServers.length > 0
                  ? [
                      {
                        id: "mcp_servers",
                        title: "MCP servers (thread override)",
                        rows: input.agentTools.mcpServers.map((srv) => ({
                          id: `mcp:${srv.name}`,
                          label: srv.name,
                          hint: srv.summary || `Defined by ${srv.definedBy}`,
                          control: { k: "switch" as const, on: srv.enabled },
                        })),
                      },
                    ]
                  : []),
                ...(input.agentTools && input.agentTools.skills.length > 0
                  ? [
                      {
                        id: "skills",
                        title: "Skills (thread override)",
                        rows: input.agentTools.skills.map((sk) => ({
                          id: `skill:${sk.name}`,
                          label: sk.name,
                          hint: sk.description || "Agent skill",
                          control: { k: "switch" as const, on: sk.enabled },
                        })),
                      },
                    ]
                  : []),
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
        } else if (ev.item === "auto_settle" && typeof ev.value === "boolean") {
          input.callbacks.onToggleAutoSettle?.(ev.value);
        } else if (ev.item === "draft_editor" && (ev.value === "tern" || ev.value === "external")) {
          input.callbacks.onChangeDraftEditorMode?.(ev.value);
        } else if (
          typeof ev.item === "string" &&
          ev.item.startsWith("mcp:") &&
          typeof ev.value === "boolean"
        ) {
          input.callbacks.onToggleMcpServer?.(ev.item.slice(4), ev.value);
        } else if (
          typeof ev.item === "string" &&
          ev.item.startsWith("skill:") &&
          typeof ev.value === "boolean"
        ) {
          input.callbacks.onToggleSkill?.(ev.item.slice(6), ev.value);
        }
      }}
      onAction={{
        page: (ev) => {
          if (ev.value === "thread" || ev.value === "tools" || ev.value === "connection") {
            input.onPage(ev.value);
          }
        },
        "pick-model": () => input.callbacks.onOpenModelPicker(),
        "toggle-settle": () => input.callbacks.onToggleSettle(),
        "toggle-pin": () => input.callbacks.onTogglePin?.(),
        "rename-thread": () => input.callbacks.onRenameThread?.(),
        "find-in-thread": () => input.callbacks.onFindInThread?.(),
        "fork-thread": () => input.callbacks.onForkThread?.(),
        "mark-unread": () => input.callbacks.onMarkUnread?.(),
        "snooze-1h": () => input.callbacks.onSnooze1h?.(),
        archive: () => input.callbacks.onArchive?.(),
        "open-archived": () => input.callbacks.onOpenArchived?.(),
        "delete-thread": () => input.callbacks.onDeleteThread?.(),
        "new-thread": () => input.callbacks.onNewThread?.(),
        "open-shell": () => input.callbacks.onOpenShell?.(),
        close: () => input.callbacks.onClose(),
      }}
    />
  );
}
