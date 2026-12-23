import type {
  ProjectEntry,
  ServerProviderSkill,
  ServerProviderSlashCommand,
} from "../../t3/contracts.ts";

import type { ModelChoice } from "../../t3/backend.ts";
import { buildBuiltinSlashCommands, type ThreadActionId } from "../keys/threadActions.ts";
import type { DraftState } from "./draft.ts";

export type ComposerTriggerKind = "@" | "/" | "$" | "#";

export interface ActiveMention {
  readonly trigger: ComposerTriggerKind;
  readonly start: number;
  readonly end: number;
  readonly query: string;
}

export interface PullRequestMentionItem {
  readonly number: number;
  readonly title: string;
  readonly url?: string;
  readonly repository?: string;
  readonly headBranch?: string;
  readonly state?: string;
}

export interface MentionCandidate {
  readonly id: string;
  readonly kind: "file" | "model" | "command" | "skill" | "pr";
  readonly label: string;
  readonly detail: string;
  readonly insertText: string;
  readonly builtInAction?: ThreadActionId;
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

  // `/` slash command ONLY at start of prompt (optional leading whitespace) so file paths
  // and URLs mid-message never pop up the command menu.
  const slashMatch = /^\s*\/([^\s/]*)$/.exec(before);
  if (slashMatch) {
    const query = slashMatch[1] ?? "";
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

  // `#` pull request mention at start of input or after whitespace/punctuation
  const prMatch = /(^|[\s([{"'])#([^\s#]*)$/.exec(before);
  if (prMatch) {
    const query = prMatch[2] ?? "";
    const start = safeCursor - query.length - 1;
    return { trigger: "#", start, end: safeCursor, query };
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

const BUILTIN_SLASH_COMMANDS: readonly MentionCandidate[] = buildBuiltinSlashCommands();

export function buildMentionCandidates(input: {
  readonly trigger?: ComposerTriggerKind;
  readonly query: string;
  readonly files: readonly ProjectEntry[];
  readonly models: readonly ModelChoice[];
  readonly slashCommands?: readonly ServerProviderSlashCommand[];
  readonly skills?: readonly ServerProviderSkill[];
  readonly pullRequests?: readonly PullRequestMentionItem[];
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

  if (trigger === "#") {
    const seen = new Set<string>();
    const scored: { readonly score: number; readonly item: MentionCandidate }[] = [];
    for (const pr of input.pullRequests ?? []) {
      const key = `${pr.repository ?? ""}#${pr.number}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const hay = `#${pr.number} ${pr.number} ${pr.title} ${pr.headBranch ?? ""} ${pr.repository ?? ""}`;
      const score = scoreFuzzyMatch(hay, q);
      if (score <= 0) continue;
      const detailParts = [pr.title, pr.headBranch].filter((p): p is string => Boolean(p?.trim()));
      scored.push({
        score,
        item: {
          id: `pr:${key}`,
          kind: "pr",
          label: `#${pr.number}`,
          detail: detailParts.join(" · ") || pr.repository || "pull request",
          insertText: pr.url ? `${pr.url} ` : `#${pr.number} `,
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
