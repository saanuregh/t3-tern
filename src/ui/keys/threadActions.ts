import type { MentionCandidate } from "../composer/mentions.ts";
import { formatChord } from "./chord.ts";

export type ThreadActionGroup = "General" | "Composer" | "Thread" | "Workspace" | "Triage";

export interface ThreadActionDef {
  readonly title: string;
  readonly detail: string;
  readonly group: ThreadActionGroup;
  readonly chord?: string;
  readonly slash?: string;
  readonly draftOnly?: boolean;
  readonly threadOnly?: boolean;
}

/**
 * Single source of truth for every Thread Tab action, its direct chord, its `/`
 * slash command alias, and its Action Palette entry.
 *
 * Readline keys (`ctrl+a`, `ctrl+e`, `ctrl+u`, `ctrl+w`, `ctrl+z`, `ctrl+y`,
 * `ctrl+j`, `alt+b`, `alt+f`, `alt+d`) and Tern-intercepted keys (`ctrl+g`,
 * `ctrl+,`, `ctrl+0`, `ctrl+shift+*`, `alt+1..9`) are never bound here.
 */
export const THREAD_ACTIONS = {
  palette: {
    title: "Action palette",
    detail: "Search all thread actions and shortcuts",
    group: "General",
    chord: "ctrl+p",
  },
  threads: {
    title: "Switch thread…",
    detail: "Open thread switcher across Inbox, Needs you, and All",
    group: "General",
    chord: "ctrl+k",
  },
  newThread: {
    title: "New draft thread",
    detail: "Open a new Draft Thread tab",
    group: "General",
    chord: "ctrl+n",
  },
  model: {
    title: "Model & thinking effort…",
    detail: "Pick model, thinking effort, speed, and provider options",
    group: "Composer",
    chord: "ctrl+m",
    slash: "model",
  },
  plan: {
    title: "Toggle Plan mode",
    detail: "Switch between Plan and Default interaction mode",
    group: "Composer",
    chord: "shift+tab",
    slash: "plan",
  },
  defaultMode: {
    title: "Switch to Default mode",
    detail: "Exit Plan mode and return to Default interaction mode",
    group: "Composer",
    slash: "default",
  },
  compact: {
    title: "Compact conversation",
    detail: "Summarize earlier context to free up context window space",
    group: "Composer",
    slash: "compact",
    threadOnly: true,
  },
  contextUsage: {
    title: "Context window breakdown…",
    detail: "Inspect token usage, cost, auto-compact threshold, and compact now",
    group: "Composer",
    slash: "usage",
    threadOnly: true,
  },
  runtime: {
    title: "Runtime permissions…",
    detail: "Choose approval / auto-accept / auto / full-access mode",
    group: "Composer",
    chord: "ctrl+r",
  },
  toggleFast: {
    title: "Toggle Fast mode",
    detail: "Toggle provider fast execution mode when supported",
    group: "Composer",
  },
  attachFile: {
    title: "Attach file…",
    detail: "Pick a workspace or local file to attach to this prompt",
    group: "Composer",
    chord: "alt+a",
  },
  editInEditor: {
    title: "Edit draft in editor",
    detail: "Open composer draft in Tern Editor (or $EDITOR) with live sync on save",
    group: "Composer",
    chord: "alt+e",
    slash: "edit",
  },
  stashDraft: {
    title: "Stash composer draft",
    detail: "Save current draft to Prompt Stash and clear the composer",
    group: "Composer",
    slash: "stash",
  },
  popStash: {
    title: "Prompt stash…",
    detail: "Restore or clear stashed prompts",
    group: "Composer",
    slash: "stashes",
  },
  toggleWorktree: {
    title: "Toggle Local / New worktree",
    detail: "Switch between Local checkout and New worktree in Draft mode",
    group: "Workspace",
    chord: "alt+w",
    draftOnly: true,
  },
  pickProject: {
    title: "Change draft project…",
    detail: "Select which project the new Draft Thread targets",
    group: "Workspace",
    draftOnly: true,
  },
  branch: {
    title: "Switch branch / Git ref…",
    detail: "Switch git branch or prepare a worktree from a GitHub PR",
    group: "Workspace",
    chord: "ctrl+b",
    slash: "branch",
  },
  pr: {
    title: "Prepare thread from PR…",
    detail: "Prepare a worktree thread from a GitHub PR URL or #number",
    group: "Workspace",
    slash: "pr",
  },
  diffs: {
    title: "Diffs & checkpoints…",
    detail: "Inspect turn diffs and revert checkpoints",
    group: "Workspace",
    chord: "ctrl+d",
    slash: "diff",
    threadOnly: true,
  },
  openShell: {
    title: "Open worktree shell",
    detail: "Open a native Tern shell split in the thread checkout",
    group: "Workspace",
  },
  agents: {
    title: "Subagents & timeline…",
    detail: "Inspect delegated child threads and work tape",
    group: "Thread",
    chord: "alt+g",
    slash: "agents",
    threadOnly: true,
  },
  foldAll: {
    title: "Fold / expand all tools",
    detail: "Collapse or expand all tool and reasoning blocks",
    group: "Thread",
    chord: "ctrl+o",
    slash: "fold",
    threadOnly: true,
  },
  stop: {
    title: "Stop active run",
    detail: "Interrupt the active run (press again to force-stop)",
    group: "Thread",
    chord: "ctrl+x",
    slash: "stop",
    threadOnly: true,
  },
  prefs: {
    title: "Thread preferences…",
    detail: "Open native thread preferences sheet",
    group: "Thread",
    chord: "alt+,",
  },
  settle: {
    title: "Settle / unsettle thread",
    detail: "Move thread out of Inbox or restore it to Inbox",
    group: "Triage",
    chord: "ctrl+s",
    slash: "settle",
    threadOnly: true,
  },
  pin: {
    title: "Pin / unpin thread",
    detail: "Pin this thread to the top of Inbox",
    group: "Triage",
    slash: "pin",
    threadOnly: true,
  },
  snooze: {
    title: "Snooze thread (1h)",
    detail: "Hide thread from Inbox for 1 hour",
    group: "Triage",
    threadOnly: true,
  },
  markUnread: {
    title: "Mark thread unread",
    detail: "Mark this thread unread in Inbox",
    group: "Triage",
    slash: "unread",
    threadOnly: true,
  },
  fork: {
    title: "Fork thread",
    detail: "Create a forked branch of this thread from here",
    group: "Thread",
    slash: "fork",
    threadOnly: true,
  },
  rename: {
    title: "Rename thread…",
    detail: "Change the title of this thread",
    group: "Thread",
    slash: "rename",
    threadOnly: true,
  },
  findInThread: {
    title: "Find in thread…",
    detail: "Search messages across the full history of this thread",
    group: "Thread",
    slash: "find",
    threadOnly: true,
  },
  archive: {
    title: "Archive thread",
    detail: "Archive this thread out of active lists",
    group: "Triage",
    threadOnly: true,
  },
  archivedThreads: {
    title: "Archived threads…",
    detail: "Browse, restore (unarchive), or delete archived threads",
    group: "Triage",
    slash: "archived",
  },
  deleteThread: {
    title: "Delete thread…",
    detail: "Permanently delete this thread (asks for confirmation)",
    group: "Triage",
    threadOnly: true,
  },
  undoTriage: {
    title: "Undo last triage action",
    detail: "Reverse the most recent settle, snooze, pin, or unread action",
    group: "Triage",
  },
  openParent: {
    title: "Jump to parent thread",
    detail: "Return to the parent thread that spawned this child",
    group: "Thread",
    threadOnly: true,
  },
  loadEarlier: {
    title: "Load earlier history",
    detail: "Fetch older turns for this thread",
    group: "Thread",
    threadOnly: true,
  },
  copyLastReply: {
    title: "Copy last assistant reply",
    detail: "Copy the latest assistant message Markdown to clipboard",
    group: "Thread",
    threadOnly: true,
  },
  dismissError: {
    title: "Dismiss error banner",
    detail: "Clear the current connection or RPC error banner",
    group: "General",
  },
  cancelWorktreeSetup: {
    title: "Cancel worktree setup",
    detail: "Cancel the running worktree setup script",
    group: "Workspace",
    threadOnly: true,
  },
} as const satisfies Record<string, ThreadActionDef>;

export type ThreadActionId = keyof typeof THREAD_ACTIONS;

export type ThreadActionHandlers = {
  readonly [K in ThreadActionId]: () => void;
};

export interface ThreadActionEntry extends ThreadActionDef {
  readonly id: ThreadActionId;
  readonly shortcutLabel?: string;
}

export const THREAD_ACTION_LIST: readonly ThreadActionEntry[] = (
  Object.entries(THREAD_ACTIONS) as [ThreadActionId, ThreadActionDef][]
).map(([id, def]) => ({
  id,
  ...def,
  ...(def.chord ? { shortcutLabel: formatChord(def.chord) } : {}),
}));

export function actionHint(id: ThreadActionId): string {
  const def = THREAD_ACTIONS[id] as ThreadActionDef;
  return def.chord ? formatChord(def.chord) : "";
}

export function buildBuiltinSlashCommands(): readonly MentionCandidate[] {
  const out: MentionCandidate[] = [];
  for (const entry of THREAD_ACTION_LIST) {
    if (!entry.slash) continue;
    const hint = entry.shortcutLabel ? ` (${entry.shortcutLabel})` : "";
    out.push({
      id: `builtin:${entry.slash}`,
      kind: "command",
      label: `/${entry.slash}`,
      detail: `${entry.detail}${hint}`,
      insertText: "",
      builtInAction: entry.id,
    });
  }
  return out;
}
