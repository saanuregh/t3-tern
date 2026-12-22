import type {
  ProjectEntry,
  ServerProviderSkill,
  ServerProviderSlashCommand,
} from "../../t3/contracts.ts";

import type { ModelChoice } from "../../t3/backend.ts";
import type { DraftState } from "./draft.ts";

export type ComposerTriggerKind = "@" | "/" | "$";

export interface ActiveMention {
  readonly trigger: ComposerTriggerKind;
  readonly start: number;
  readonly end: number;
  readonly query: string;
}

export interface MentionCandidate {
  readonly id: string;
  readonly kind: "file" | "model" | "command" | "skill";
  readonly label: string;
  readonly detail: string;
  readonly insertText: string;
  readonly builtInAction?:
    | "toggle-plan"
    | "open-diffs"
    | "open-models"
    | "open-prefs"
    | "open-agents"
    | "open-find"
    | "open-branch"
    | "open-pr"
    | "fork-thread"
    | "toggle-pin"
    | "toggle-settle"
    | "toggle-fold-all"
    | "stop-run"
    | "mark-unread";
}

/** Returns a match score (higher = better) or 0 if `query` does not match `haystack` (substring or fuzzy subsequence). */
export function scoreFuzzyMatch(haystack: string, query: string): number {
  const q = query.trim().toLowerCase();
  if (q.length === 0) return 1;
  const h = haystack.toLowerCase();
  if (h === q) return 100;
  if (h.startsWith(q)) return 80;
  const subIdx = h.indexOf(q);
  if (subIdx >= 0) return 60 - Math.min(subIdx, 30);
  // Fuzzy subsequence match
  let qi = 0;
  let consecutive = 0;
  let maxConsecutive = 0;
  for (let hi = 0; hi < h.length && qi < q.length; hi += 1) {
    if (h[hi] === q[qi]) {
      qi += 1;
      consecutive += 1;
      if (consecutive > maxConsecutive) maxConsecutive = consecutive;
    } else {
      consecutive = 0;
    }
  }
  if (qi < q.length) return 0;
  return 10 + maxConsecutive * 4;
}

export function findActiveMention(text: string, cursor: number): ActiveMention | null {
  const safeCursor = Math.max(0, Math.min(cursor, text.length));
  const before = text.slice(0, safeCursor);

  // `/` slash command at start of input or after whitespace
  const slashMatch = /(^|\s)\/([^\s/]*)$/.exec(before);
  if (slashMatch) {
    const query = slashMatch[2] ?? "";
    const start = safeCursor - query.length - 1;
    return { trigger: "/", start, end: safeCursor, query };
  }

  // `$` skill mention at start of input or after whitespace/punctuation
  const skillMatch = /(^|[\s([{"'])\$([^\s$]*)$/.exec(before);
  if (skillMatch) {
    const query = skillMatch[2] ?? "";
    const start = safeCursor - query.length - 1;
    return { trigger: "$", start, end: safeCursor, query };
  }

  // `@` file or model mention (ignores email addresses)
  const atMatch = /(^|[\s([{"'])@([^\s@]*)$/.exec(before);
  if (atMatch) {
    const query = atMatch[2] ?? "";
    const start = safeCursor - query.length - 1;
    return { trigger: "@", start, end: safeCursor, query };
  }

  return null;
}

const BUILTIN_SLASH_COMMANDS: readonly MentionCandidate[] = [
  {
    id: "builtin:plan",
    kind: "command",
    label: "/plan",
    detail: "Toggle Plan mode (Shift+Tab)",
    insertText: "",
    builtInAction: "toggle-plan",
  },
  {
    id: "builtin:model",
    kind: "command",
    label: "/model",
    detail: "Open Model & Thinking picker (Ctrl+M)",
    insertText: "",
    builtInAction: "open-models",
  },
  {
    id: "builtin:diff",
    kind: "command",
    label: "/diff",
    detail: "Inspect diffs & checkpoints (Ctrl+D)",
    insertText: "",
    builtInAction: "open-diffs",
  },
  {
    id: "builtin:agents",
    kind: "command",
    label: "/agents",
    detail: "Open Subagents panel (Ctrl+G)",
    insertText: "",
    builtInAction: "open-agents",
  },
  {
    id: "builtin:find",
    kind: "command",
    label: "/find",
    detail: "Search messages in this thread (Ctrl+F)",
    insertText: "",
    builtInAction: "open-find",
  },
  {
    id: "builtin:fold",
    kind: "command",
    label: "/fold",
    detail: "Fold or expand all tool & reasoning blocks (Ctrl+Shift+O)",
    insertText: "",
    builtInAction: "toggle-fold-all",
  },
  {
    id: "builtin:branch",
    kind: "command",
    label: "/branch",
    detail: "Switch git branch or ref",
    insertText: "",
    builtInAction: "open-branch",
  },
  {
    id: "builtin:pr",
    kind: "command",
    label: "/pr",
    detail: "Prepare a thread from a GitHub PR URL or #number",
    insertText: "",
    builtInAction: "open-pr",
  },
  {
    id: "builtin:fork",
    kind: "command",
    label: "/fork",
    detail: "Fork a new thread from here",
    insertText: "",
    builtInAction: "fork-thread",
  },
  {
    id: "builtin:pin",
    kind: "command",
    label: "/pin",
    detail: "Pin or unpin this thread",
    insertText: "",
    builtInAction: "toggle-pin",
  },
  {
    id: "builtin:settle",
    kind: "command",
    label: "/settle",
    detail: "Settle or unsettle this thread (Ctrl+S)",
    insertText: "",
    builtInAction: "toggle-settle",
  },
  {
    id: "builtin:stop",
    kind: "command",
    label: "/stop",
    detail: "Stop the running turn (Ctrl+X)",
    insertText: "",
    builtInAction: "stop-run",
  },
  {
    id: "builtin:unread",
    kind: "command",
    label: "/unread",
    detail: "Mark this thread unread in Inbox",
    insertText: "",
    builtInAction: "mark-unread",
  },
];

export function buildMentionCandidates(input: {
  readonly trigger?: ComposerTriggerKind;
  readonly query: string;
  readonly files: readonly ProjectEntry[];
  readonly models: readonly ModelChoice[];
  readonly slashCommands?: readonly ServerProviderSlashCommand[];
  readonly skills?: readonly ServerProviderSkill[];
  readonly limit?: number;
}): MentionCandidate[] {
  const trigger = input.trigger ?? "@";
  const q = input.query.trim().toLowerCase();
  const max = input.limit ?? (trigger === "/" ? 20 : 12);

  if (trigger === "/") {
    const seen = new Set<string>();
    const scored: { readonly score: number; readonly item: MentionCandidate }[] = [];
    for (const cmd of input.slashCommands ?? []) {
      const name = cmd.name.replace(/^\//, "");
      if (seen.has(name.toLowerCase())) continue;
      const score = Math.max(
        scoreFuzzyMatch(name, q),
        scoreFuzzyMatch(`${name} ${cmd.description ?? ""}`, q),
      );
      if (score <= 0) continue;
      seen.add(name.toLowerCase());
      scored.push({
        score,
        item: {
          id: `cmd:${name}`,
          kind: "command",
          label: `/${name}`,
          detail:
            cmd.description ?? (cmd.input?.hint ? `/${name} ${cmd.input.hint}` : "slash command"),
          insertText: `/${name} `,
        },
      });
    }
    for (const builtin of BUILTIN_SLASH_COMMANDS) {
      const name = builtin.label.replace(/^\//, "").toLowerCase();
      if (seen.has(name)) continue;
      const score = Math.max(
        scoreFuzzyMatch(name, q),
        scoreFuzzyMatch(`${builtin.label} ${builtin.detail}`, q),
      );
      if (score <= 0) continue;
      seen.add(name);
      scored.push({ score, item: builtin });
    }
    if (q.length > 0) scored.sort((a, b) => b.score - a.score);
    return scored.slice(0, max).map((s) => s.item);
  }

  if (trigger === "$") {
    const seen = new Set<string>();
    const scored: { readonly score: number; readonly item: MentionCandidate }[] = [];
    for (const skill of input.skills ?? []) {
      if (!skill.enabled) continue;
      const key = skill.name.toLowerCase();
      if (seen.has(key)) continue;
      const score = Math.max(
        scoreFuzzyMatch(skill.name, q),
        scoreFuzzyMatch(`${skill.name} ${skill.displayName ?? ""} ${skill.description ?? ""}`, q),
      );
      if (score <= 0) continue;
      seen.add(key);
      scored.push({
        score,
        item: {
          id: `skill:${skill.name}`,
          kind: "skill",
          label: `$${skill.name}`,
          detail: skill.shortDescription ?? skill.description ?? skill.scope ?? "skill",
          insertText: `$${skill.name} `,
        },
      });
    }
    // Also surface provider slash commands that act as skills when provider lists skills under slashCommands
    for (const cmd of input.slashCommands ?? []) {
      const name = cmd.name.replace(/^\//, "");
      const key = name.toLowerCase();
      if (seen.has(key)) continue;
      const score = Math.max(
        scoreFuzzyMatch(name, q),
        scoreFuzzyMatch(`${name} ${cmd.description ?? ""}`, q),
      );
      if (score <= 0) continue;
      seen.add(key);
      scored.push({
        score,
        item: {
          id: `skill-cmd:${name}`,
          kind: "skill",
          label: `$${name}`,
          detail: cmd.description ?? "skill",
          insertText: `$${name} `,
        },
      });
    }
    if (q.length > 0) scored.sort((a, b) => b.score - a.score);
    return scored.slice(0, max).map((s) => s.item);
  }

  const out: MentionCandidate[] = [];

  for (const file of input.files) {
    if (out.length >= max) break;
    if (q.length > 0 && !file.path.toLowerCase().includes(q)) continue;
    out.push({
      id: `file:${file.path}`,
      kind: "file",
      label: file.path,
      detail: file.kind === "directory" ? "folder" : "file",
      insertText: `@${file.path} `,
    });
  }

  for (const model of input.models) {
    if (out.length >= max) break;
    if (!model.ready) continue;
    const hay = `${model.model} ${model.name} ${model.providerLabel}`.toLowerCase();
    if (q.length > 0 && !hay.includes(q)) continue;
    out.push({
      id: `model:${model.id}`,
      kind: "model",
      label: model.model,
      detail: `${model.providerLabel} model`,
      insertText: `@${model.model} `,
    });
  }

  return out;
}

export function applyMentionInsertion(
  draft: DraftState,
  mention: ActiveMention,
  candidate: MentionCandidate,
): void {
  const before = draft.text.slice(0, mention.start);
  const after = draft.text.slice(mention.end);
  draft.text = before + candidate.insertText + after;
  draft.cursor = before.length + candidate.insertText.length;
}
