import {
  toEpochMs,
  type ExecutionEnvironmentDescriptor,
  type OrchestrationV2ShellSnapshot,
  type OrchestrationV2ThreadShell,
  type ServerConfig,
  type WorkflowRunsSnapshot,
} from "./contracts.ts";
import {
  backgroundWorkHoldsCompletion,
  isListedThreadLineage,
  isProviderNativeSubagentThread,
  planUsageWindows,
  projectMonogram,
  remainingPercent,
} from "./helpers.ts";

import { isActiveRunStatus, type StatusSummary, type StatusSummaryThread } from "./backend.ts";
import { isLoopbackUrl } from "./discover.ts";

export const SNOOZE_FOREVER_ISO = "2999-01-01T00:00:00.000Z";
const SNOOZE_FOREVER_THRESHOLD_MS = 365 * 24 * 60 * 60 * 1000;

export type InboxRowBadgeKind =
  "done" | "approval" | "input" | "action" | "failed" | "limited" | "woke" | null;

export interface InboxPendingRequestSummary {
  readonly id: string;
  readonly kind: "approval" | "user_input" | "secret" | "other";
  readonly summary: string;
  readonly multiline?: boolean;
  readonly truncated?: boolean;
}

export interface InboxThreadItem {
  readonly id: string;
  readonly title: string;
  readonly projectId: string;
  readonly project: string;
  readonly projectInitials: string;
  readonly environmentId: string;
  readonly environment: string;
  readonly isRemote?: boolean;
  readonly sshHost?: string;
  readonly driver: string;
  readonly providerIcon: string;
  readonly providerTone?: "claude" | "google" | "openai" | "default";
  readonly providerGlyph?: "sparkle" | "cpu";
  /** Short discriminator shown beside the provider icon (e.g. CL vs CP when multiple Claude instances exist). Empty when unambiguous. */
  readonly providerMark: string;
  /** Optional validated #RRGGBB provider instance accent color from T3 Code. */
  readonly providerAccentColor?: string;
  /** WCAG contrast foreground (#000000 or #ffffff) paired with providerAccentColor. */
  readonly providerAccentForeground?: "#000000" | "#ffffff";
  readonly model: string;
  readonly branch?: string;
  readonly worktreePath?: string;
  readonly cwd?: string;
  readonly status: string;
  readonly workingLabel?: "Setting up" | "Compacting" | "Working" | "Waiting";
  readonly statusBadge: InboxRowBadgeKind;
  readonly statusBadgeLabel?: string;
  readonly unread: boolean;
  readonly receded: boolean;
  readonly needsYou: boolean;
  readonly pendingRequest?: InboxPendingRequestSummary;
  readonly running: boolean;
  readonly runningSubagentCount: number;
  readonly prCount: number;
  readonly prUrls?: readonly string[];
  readonly issueUrls?: readonly string[];
  readonly updatedAtMs: number;
  readonly startedAtMs: number | null;
  readonly snoozedUntilMs: number | null;
  readonly snoozeForever: boolean;
  readonly settled: boolean;
  readonly pinned: boolean;
}

export interface InboxProjectSummary {
  readonly id: string;
  readonly title: string;
  readonly workspaceRoot: string;
  readonly environmentId: string;
  readonly environment: string;
  readonly isRemote?: boolean;
}

export interface InboxLimitWindowSummary {
  readonly id: string;
  readonly environmentId: string;
  readonly environment: string;
  readonly provider: string;
  readonly label: string;
  readonly usedPercent: number;
  readonly remainingPercent: number;
  readonly resetsAt?: string;
}

export interface InboxEnvironmentSummary {
  readonly id: string;
  readonly label: string;
  readonly url: string;
  readonly isLocal: boolean;
  readonly sshHost?: string;
  readonly connected: boolean;
  readonly activeThreads: number;
  readonly runningThreads: number;
  readonly needsYouThreads: number;
  readonly workflowNeedsYou: number;
  readonly error?: string;
}

export interface InboxSnapshot extends StatusSummary {
  readonly activeThreadId: string | null;
  readonly activeEnvironmentId?: string | null;
  readonly connectedChatPanes: number;
  readonly workingCount: number;
  readonly snoozedCount: number;
  readonly settledCount: number;
  readonly environments?: readonly InboxEnvironmentSummary[];
  readonly projects: readonly InboxProjectSummary[];
  readonly limits: readonly InboxLimitWindowSummary[];
  readonly inbox: readonly InboxThreadItem[];
  readonly working: readonly InboxThreadItem[];
  readonly snoozed: readonly InboxThreadItem[];
  readonly settled: readonly InboxThreadItem[];
}

export { toEpochMs };

export function computeProjectInitials(name: string): string {
  return projectMonogram(name);
}

const GRAPHEME_SEGMENTER = new Intl.Segmenter(undefined, { granularity: "grapheme" });

function splitGraphemes(text: string): string[] {
  const out: string[] = [];
  for (const { segment } of GRAPHEME_SEGMENTER.segment(text)) {
    if (!/^[\p{M}\u200d]+$/u.test(segment)) out.push(segment);
  }
  return out;
}

function splitProviderWords(displayName: string): string[] {
  const cleanWords = (s: string) =>
    s
      .split(/\s+/u)
      .map((w) => w.replace(/^['’]+|['’]+$/gu, ""))
      .filter(Boolean);
  let words = cleanWords(displayName.normalize("NFC").replace(/[^\P{P}'’]+/gu, " "));
  if (words.length === 1) {
    words = cleanWords(words[0]!.replace(/(\p{Ll})(\p{Lu})/gu, "$1 $2"));
  }
  return words;
}

/** Matches T3 Code 0.1.17 `providerInstanceInitials` (Unicode grapheme + camelCase aware). */
export function providerInstanceInitials(displayName: string): string {
  const words = splitProviderWords(displayName);
  if (words.length === 0) return "";
  if (words.length === 1) {
    return splitGraphemes(words[0]!).slice(0, 2).join("").toUpperCase();
  }
  return words
    .slice(0, 2)
    .map((w) => (splitGraphemes(w)[0] ?? "").toUpperCase())
    .join("");
}

/** Matches T3 Code 0.1.17 `normalizeProviderAccentColor`. */
export function normalizeProviderAccentColor(raw: string | undefined): string | undefined {
  const trimmed = raw?.trim();
  if (!trimmed) return undefined;
  return /^#[0-9a-fA-F]{6}$/u.test(trimmed) ? trimmed : undefined;
}

/** Matches T3 Code 0.1.17 `providerAccentForegroundColor` (WCAG relative luminance). */
export function providerAccentForegroundColor(hex: string): "#000000" | "#ffffff" {
  const chan = (offset: number) => {
    const v = Number.parseInt(hex.slice(offset, offset + 2), 16) / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  const lum = 0.2126 * chan(1) + 0.7152 * chan(3) + 0.0722 * chan(5);
  return (lum + 0.05) / 0.05 >= 1.05 / (lum + 0.05) ? "#000000" : "#ffffff";
}

export interface ProviderInstanceBadgeInput {
  readonly instanceId: string;
  readonly driver: string;
  readonly enabled?: boolean;
  readonly displayName?: string;
  readonly badgeLabel?: string;
  readonly accentColor?: string;
}

function isSameDriverPeer(
  target: ProviderInstanceBadgeInput,
  candidate: ProviderInstanceBadgeInput,
): boolean {
  if (candidate.driver !== target.driver) return false;
  if ((target.enabled ?? true) && candidate.enabled === false) return false;
  return true;
}

/** Matches T3 Code 0.1.17 `shouldShowInstanceBadge` (+ explicit `badgeLabel` support). */
export function shouldShowProviderInstanceBadge(
  target: ProviderInstanceBadgeInput,
  allProviders: readonly ProviderInstanceBadgeInput[],
): boolean {
  if (normalizeProviderAccentColor(target.accentColor)) return true;
  if (target.badgeLabel?.trim()) return true;
  let sameCount = 0;
  for (const candidate of allProviders) {
    if (isSameDriverPeer(target, candidate) && ++sameCount > 1) return true;
  }
  return false;
}

function disambiguationCandidates(targetName: string, collidingNames: readonly string[]): string[] {
  const lowerLists = collidingNames.map((name) =>
    splitProviderWords(name).map((w) => w.toLowerCase()),
  );
  const first = lowerLists[0] ?? [];
  const rest = lowerLists.slice(1);
  let prefixLen = 0;
  while (prefixLen < first.length && rest.every((words) => words[prefixLen] === first[prefixLen])) {
    prefixLen++;
  }
  const words = splitProviderWords(targetName);
  const suffix = words.slice(prefixLen);
  if (prefixLen === 0 || suffix.length === 0) return [];
  const firstChar = (w: string) => (splitGraphemes(w)[0] ?? "").toUpperCase();
  return [
    providerInstanceInitials(suffix.join(" ")),
    firstChar(words[0]!) + firstChar(suffix[0]!),
    firstChar(words[prefixLen - 1]!) + firstChar(suffix[0]!),
  ];
}

/** Matches T3 Code 0.1.17 collision-aware profile badge initials (`resolveProviderInstanceBadgeText`). */
export function resolveProviderInstanceBadgeText(
  target: ProviderInstanceBadgeInput,
  allProviders: readonly ProviderInstanceBadgeInput[],
): string {
  const explicit = target.badgeLabel?.trim();
  if (explicit) return explicit.slice(0, 3).toUpperCase();

  const targetDisplay = target.displayName?.trim() || target.driver;
  const peers = allProviders.filter((candidate) => isSameDriverPeer(target, candidate));
  if (peers.length === 0) return providerInstanceInitials(targetDisplay);

  const peerNames = peers.map((p) => p.displayName?.trim() || p.driver);
  const baseMarks = peerNames.map((name) => providerInstanceInitials(name));
  const used = new Set(baseMarks);

  for (let idx = 0; idx < peers.length; idx++) {
    const peer = peers[idx]!;
    const base = baseMarks[idx]!;
    const collidingNames = peerNames.filter((_, j) => baseMarks[j] === base);
    const chosen =
      collidingNames.length > 1
        ? (disambiguationCandidates(peerNames[idx]!, collidingNames).find(
            (cand) => cand.length > 0 && !used.has(cand),
          ) ?? base)
        : base;
    used.add(chosen);
    if (peer.instanceId === target.instanceId) return chosen;
  }
  return providerInstanceInitials(targetDisplay);
}

function computeProviderBadgeMark(displayName: string, badgeLabel?: string): string {
  const explicit = badgeLabel?.trim();
  if (explicit) return explicit.slice(0, 3).toUpperCase();
  return providerInstanceInitials(displayName);
}

export interface ProviderInstanceVisual {
  readonly icon: string;
  readonly mark: string;
  readonly accentColor?: string;
  readonly accentForeground?: "#000000" | "#ffffff";
}

export function resolveProviderInstanceVisual(
  target: ProviderInstanceBadgeInput,
  allProviders: readonly ProviderInstanceBadgeInput[],
  options?: { readonly model?: string },
): ProviderInstanceVisual {
  const showBadge = shouldShowProviderInstanceBadge(target, allProviders);
  const accentColor = normalizeProviderAccentColor(target.accentColor);
  const resolvedMark = showBadge ? resolveProviderInstanceBadgeText(target, allProviders) : "";
  const base = resolveProviderVisual(target.driver, {
    displayName: target.displayName,
    model: options?.model,
    multipleOfDriver: false,
  });
  return {
    icon: base.icon,
    mark: resolvedMark || base.mark,
    ...(accentColor
      ? {
          accentColor,
          accentForeground: providerAccentForegroundColor(accentColor),
        }
      : {}),
  };
}

export function resolveProviderVisual(
  driver: string,
  options?: {
    readonly badgeLabel?: string;
    readonly displayName?: string;
    readonly model?: string;
    readonly multipleOfDriver?: boolean;
  },
): { readonly icon: string; readonly mark: string } {
  const d = driver.toLowerCase();
  const m = (options?.model ?? "").toLowerCase();
  const explicitBadge = options?.badgeLabel?.trim();
  const showMark = Boolean(explicitBadge) || Boolean(options?.multipleOfDriver);
  const computedMark = showMark
    ? computeProviderBadgeMark(options?.displayName || driver, explicitBadge)
    : "";

  if (d.includes("antigravity")) {
    return { icon: "provider:google-antigravity", mark: computedMark };
  }
  if (d.includes("copilot")) {
    return { icon: "provider:github-copilot", mark: computedMark };
  }
  if (d.includes("claude") || d.includes("anthropic")) {
    return { icon: "provider:anthropic", mark: computedMark };
  }
  if (d.includes("codex") || d.includes("openai")) {
    return { icon: "provider:openai", mark: computedMark };
  }
  if (d.includes("gemini") || d.includes("google")) {
    return { icon: "provider:google", mark: computedMark };
  }
  if (d.includes("cursor")) {
    return { icon: "provider:cursor", mark: computedMark };
  }
  if (d.includes("opencode")) {
    return { icon: "provider:opencode", mark: computedMark };
  }
  if (d.includes("kiro")) {
    return { icon: "provider:kiro", mark: computedMark };
  }
  if (m.includes("claude")) {
    return { icon: "provider:anthropic", mark: computedMark };
  }
  if (m.includes("gpt") || m.includes("o3") || m.includes("o4")) {
    return { icon: "provider:openai", mark: computedMark };
  }
  if (m.includes("gemini")) {
    return { icon: "provider:google", mark: computedMark };
  }
  return {
    icon: "sparkle",
    mark: computedMark || computeProviderBadgeMark(options?.displayName || driver || "AI"),
  };
}

export function resolveProviderTone(providerIcon: string): {
  readonly tone: "claude" | "google" | "openai" | "default";
  readonly glyph: "sparkle" | "cpu";
} {
  if (providerIcon === "provider:anthropic") return { tone: "claude", glyph: "sparkle" };
  if (providerIcon === "provider:google" || providerIcon === "provider:google-antigravity") {
    return { tone: "google", glyph: "sparkle" };
  }
  if (providerIcon === "provider:openai") return { tone: "openai", glyph: "cpu" };
  return { tone: "default", glyph: "sparkle" };
}

function normalizeExternalUrl(url: string | undefined | null): string | null {
  if (typeof url !== "string") return null;
  const trimmed = url.trim().replace(/\/+$/, "");
  return trimmed.length > 0 ? trimmed : null;
}

function collectPullRequestUrls(thread: OrchestrationV2ThreadShell): string[] {
  const seen = new Set<string>();
  const add = (url: string | undefined | null) => {
    const norm = normalizeExternalUrl(url);
    if (norm) seen.add(norm);
  };
  for (const pr of thread.pullRequests ?? []) {
    add(pr?.url);
  }
  add(thread.linkedPullRequest?.url);
  add(
    typeof thread.branchPullRequest === "object" && thread.branchPullRequest !== null
      ? (thread.branchPullRequest as { readonly url?: string }).url
      : undefined,
  );
  return [...seen];
}

function collectIssueUrls(thread: OrchestrationV2ThreadShell): string[] {
  const seen = new Set<string>();
  for (const issue of thread.issues ?? []) {
    const norm = normalizeExternalUrl(issue?.url);
    if (norm) seen.add(norm);
  }
  return [...seen];
}

function countPullRequests(thread: OrchestrationV2ThreadShell): number {
  const prs = thread.pullRequests ?? [];
  if (prs.length > 0) return prs.length;
  if (thread.linkedPullRequest || thread.branchPullRequest) return 1;
  return 0;
}

function hasUnseenCompletionForShell(thread: OrchestrationV2ThreadShell): boolean {
  if (thread.latestRunQuiet === true) return false;
  if (thread.status === "interrupted" || thread.status === "cancelled") return false;
  const completedAtMs = toEpochMs(thread.latestRunCompletedAt);
  if (completedAtMs === null) return false;
  const visitedAtMs = toEpochMs(thread.lastVisitedAt);
  if (visitedAtMs === null) return false;
  return completedAtMs > visitedAtMs;
}

function resolveRowBadge(input: {
  readonly thread: OrchestrationV2ThreadShell;
  readonly isWorking: boolean;
  readonly unread: boolean;
  readonly now: number;
}): { readonly kind: InboxRowBadgeKind; readonly label?: string } {
  const req = input.thread.pendingRuntimeRequest;
  if (req) {
    if (req.kind === "user_input") {
      return { kind: "input", label: "Input" };
    }
    return { kind: "approval", label: "Approval" };
  }
  if ((input.thread.pendingBackgroundTasks ?? []).some((task) => task.needsUserAction === true)) {
    return { kind: "action", label: "Needs you" };
  }
  if (input.isWorking) return { kind: null };
  if (input.thread.status === "failed") {
    if (input.thread.lastErrorClass === "usage_limit") {
      return { kind: "limited", label: "Limited" };
    }
    const completedAtMs = toEpochMs(input.thread.latestRunCompletedAt);
    const visitedAtMs = toEpochMs(input.thread.lastVisitedAt);
    if (completedAtMs === null || visitedAtMs === null || completedAtMs > visitedAtMs) {
      return { kind: "failed", label: "Failed" };
    }
  }
  // Woke from snooze recently (snoozedUntil passed after lastVisitedAt)
  const snoozedUntilMs = toEpochMs(input.thread.snoozedUntil);
  const visitedAtMs = toEpochMs(input.thread.lastVisitedAt);
  if (
    snoozedUntilMs !== null &&
    snoozedUntilMs <= input.now &&
    input.thread.settledOverride !== "settled" &&
    (visitedAtMs === null || visitedAtMs < snoozedUntilMs)
  ) {
    return { kind: "woke", label: "Woke" };
  }
  if (input.unread) {
    return { kind: "done", label: "Done" };
  }
  return { kind: null };
}

function extractPendingRequestSummary(
  thread: OrchestrationV2ThreadShell,
): InboxPendingRequestSummary | undefined {
  const req = thread.pendingRuntimeRequest;
  if (!req) return undefined;
  const rawId = req.id ?? (req as { readonly requestId?: unknown }).requestId;
  const id = typeof rawId === "string" ? rawId : "";
  if (!id) return undefined;
  const kind: InboxPendingRequestSummary["kind"] =
    req.kind === "user_input"
      ? "user_input"
      : req.kind === "secret"
        ? "secret"
        : req.kind === "approval" || req.kind === "command" || req.kind === "file-change"
          ? "approval"
          : "other";
  const inputObj =
    req.input && typeof req.input === "object" ? (req.input as Record<string, unknown>) : undefined;
  const rawText =
    (typeof req.detail === "string" && req.detail.trim()) ||
    (typeof inputObj?.command === "string" && inputObj.command.trim()) ||
    (typeof inputObj?.description === "string" && inputObj.description.trim()) ||
    (typeof req.questions?.[0]?.question === "string" && req.questions[0].question.trim()) ||
    "";
  const multiline = rawText.includes("\n");
  const singleLine = rawText.replace(/\s+/g, " ").trim();
  const truncated = singleLine.length > 140;
  const summary = truncated ? `${singleLine.slice(0, 139)}…` : singleLine;
  return {
    id,
    kind,
    summary,
    ...(multiline ? { multiline: true } : {}),
    ...(truncated ? { truncated: true } : {}),
  };
}

export function computeInboxSnapshot(input: {
  readonly descriptor: ExecutionEnvironmentDescriptor;
  readonly serverConfig?: ServerConfig | null;
  readonly serverUrl: string;
  readonly shell: OrchestrationV2ShellSnapshot | null;
  readonly workflows: WorkflowRunsSnapshot | null;
  readonly activeThreadId?: string | null;
  readonly connectedChatPanes?: number;
  readonly sshHost?: string;
  readonly nowMs?: number;
}): InboxSnapshot {
  const now = input.nowMs ?? Date.now();
  const isRemote = !isLoopbackUrl(input.serverUrl);
  const envId = String(input.descriptor.environmentId);
  const projectsById = new Map<string, string>(
    (input.shell?.projects ?? []).map((p) => [p.id, p.title]),
  );
  const projectRootsById = new Map<string, string>(
    (input.shell?.projects ?? []).map((p) => [p.id, p.workspaceRoot]),
  );

  const allProviders = input.serverConfig?.providers ?? [];
  const providersById = new Map(allProviders.map((p) => [p.instanceId, p]));

  // Match T3 Code's filterVisibleThreadListThreads: exclude deleted, archived, side chats,
  // subagents, and provider-native subagents.
  const allThreads = input.shell?.threads ?? [];
  const listedIds = new Set<string>();
  const prelimVisible = allThreads.filter((t) => {
    if (t.deletedAt !== null || t.archivedAt !== null) return false;
    if (t.lineage && !isListedThreadLineage(t.lineage)) return false;
    if (t.lineage && isProviderNativeSubagentThread(t)) return false;
    listedIds.add(t.id);
    return true;
  });

  // Hide departed handoff copies whose continuation is also listed
  const movedAwaySources = new Set<string>();
  for (const t of prelimVisible) {
    if (
      t.handoff &&
      "role" in t.handoff &&
      t.handoff.role === "target" &&
      "peerThreadId" in t.handoff &&
      typeof t.handoff.peerThreadId === "string" &&
      listedIds.has(t.handoff.peerThreadId)
    ) {
      movedAwaySources.add(t.handoff.peerThreadId);
    }
  }
  const visibleThreads = prelimVisible.filter((t) => !movedAwaySources.has(t.id));

  const inboxItems: InboxThreadItem[] = [];
  const workingItems: InboxThreadItem[] = [];
  const snoozedItems: InboxThreadItem[] = [];
  const settledItems: InboxThreadItem[] = [];

  for (const t of visibleThreads) {
    const project = projectsById.get(t.projectId) ?? "No project";
    const providerMeta = providersById.get(t.providerInstanceId);
    const driver = providerMeta?.driver ?? String(t.providerInstanceId);
    const visual: ProviderInstanceVisual = providerMeta
      ? resolveProviderInstanceVisual(providerMeta, allProviders, {
          model: t.modelSelection.model,
        })
      : resolveProviderVisual(driver, {
          model: t.modelSelection.model,
        });

    const updatedAtMs = toEpochMs(t.updatedAt) ?? now;
    const snoozedUntilMs = toEpochMs(t.snoozedUntil);
    const settled = t.settledOverride === "settled" || t.settledAt !== null;
    const snoozed = !settled && snoozedUntilMs !== null && snoozedUntilMs > now;
    const snoozeForever =
      snoozed && snoozedUntilMs !== null && snoozedUntilMs - now >= SNOOZE_FOREVER_THRESHOLD_MS;

    const subagents = t.runningSubagentCount ?? 0;
    const pendingBg = t.pendingBackgroundTasks ?? [];
    // Match T3 Code's shellRuntime() + resolveThreadListStatus():
    // Background tasks holding completion (e.g. an awaited background shell/monitor/subagent)
    // park the thread in Working with status "Waiting" rather than marking it Done.
    const parkAtIdle = backgroundWorkHoldsCompletion(pendingBg) && t.status !== "failed";
    const effectiveStatus = parkAtIdle ? "idle" : (t.activityRunStatus ?? t.status);
    const startedAtMs = parkAtIdle
      ? (toEpochMs(t.latestRunCompletedAt) ??
        toEpochMs(t.activityRunStartedAt) ??
        toEpochMs(t.latestRunStartedAt))
      : (toEpochMs(t.activityRunStartedAt) ?? toEpochMs(t.latestRunStartedAt));

    const needsYou = Boolean(
      t.pendingRuntimeRequest !== null ||
      t.hasActionableProposedPlan ||
      pendingBg.some((task) => task.needsUserAction === true),
    );

    // Match T3 Code: any thread needing user action (question, approval, actionable plan,
    // or blocked background task) moves out of Working and into Inbox immediately.
    const isWorking =
      !settled &&
      !snoozed &&
      !needsYou &&
      (parkAtIdle ||
        isActiveRunStatus(t.status) ||
        isActiveRunStatus(t.activityRunStatus ?? undefined) ||
        subagents > 0 ||
        Boolean(t.blockedOnThreadWait));
    const pendingRequest = extractPendingRequestSummary(t);
    const workingLabel: "Setting up" | "Compacting" | "Working" | "Waiting" | undefined = isWorking
      ? effectiveStatus === "preparing"
        ? "Setting up"
        : effectiveStatus === "compacting"
          ? "Compacting"
          : parkAtIdle ||
              Boolean(t.blockedOnThreadWait) ||
              effectiveStatus === "waiting" ||
              effectiveStatus === "idle"
            ? "Waiting"
            : "Working"
      : undefined;

    const unread = !isWorking && hasUnseenCompletionForShell(t);
    const badge = resolveRowBadge({ thread: t, isWorking, unread, now });
    const isActiveSelection = input.activeThreadId === t.id;
    // Match T3 Code's shouldRecedeThreadListRow: read & idle rows step back visually
    const receded =
      !isActiveSelection &&
      badge.kind !== "approval" &&
      badge.kind !== "input" &&
      badge.kind !== "action" &&
      badge.kind !== "failed" &&
      badge.kind !== "limited" &&
      (isWorking || (!unread && badge.kind !== "woke"));

    const prUrls = collectPullRequestUrls(t);
    const issueUrls = collectIssueUrls(t);

    const item: InboxThreadItem = {
      id: t.id,
      title: t.title,
      projectId: t.projectId,
      project,
      projectInitials: computeProjectInitials(project),
      environmentId: envId,
      environment: input.descriptor.label,
      ...(isRemote ? { isRemote: true } : {}),
      ...(input.sshHost ? { sshHost: input.sshHost } : {}),
      driver,
      providerIcon: visual.icon,
      providerTone: resolveProviderTone(visual.icon).tone,
      providerGlyph: resolveProviderTone(visual.icon).glyph,
      providerMark: visual.mark,
      ...(visual.accentColor ? { providerAccentColor: visual.accentColor } : {}),
      ...(visual.accentForeground ? { providerAccentForeground: visual.accentForeground } : {}),
      model: t.modelSelection.model,
      ...(t.branch ? { branch: t.branch } : {}),
      ...(t.worktreePath ? { worktreePath: t.worktreePath } : {}),
      ...(t.worktreePath || projectRootsById.get(t.projectId)
        ? { cwd: t.worktreePath ?? projectRootsById.get(t.projectId) }
        : {}),
      status: t.status,
      ...(workingLabel ? { workingLabel } : {}),
      statusBadge: badge.kind,
      ...(badge.label ? { statusBadgeLabel: badge.label } : {}),
      unread,
      receded,
      needsYou,
      ...(pendingRequest ? { pendingRequest } : {}),
      running: isWorking,
      runningSubagentCount: subagents,
      prCount: countPullRequests(t),
      ...(prUrls.length > 0 ? { prUrls } : {}),
      ...(issueUrls.length > 0 ? { issueUrls } : {}),
      updatedAtMs,
      startedAtMs,
      snoozedUntilMs: snoozed ? snoozedUntilMs : null,
      snoozeForever,
      settled,
      pinned: t.pinnedAt !== null && t.pinnedAt !== undefined,
    };

    if (snoozed) {
      snoozedItems.push(item);
    } else if (settled) {
      settledItems.push(item);
    } else if (isWorking && !item.pinned) {
      workingItems.push(item);
    } else {
      inboxItems.push(item);
    }
  }

  inboxItems.sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    return b.updatedAtMs - a.updatedAtMs;
  });

  workingItems.sort((a, b) => {
    const aWaiting = a.workingLabel === "Waiting" ? 1 : 0;
    const bWaiting = b.workingLabel === "Waiting" ? 1 : 0;
    if (aWaiting !== bWaiting) return aWaiting - bWaiting;
    return (b.startedAtMs ?? b.updatedAtMs) - (a.startedAtMs ?? a.updatedAtMs);
  });

  snoozedItems.sort((a, b) => {
    if (a.snoozeForever !== b.snoozeForever) return a.snoozeForever ? 1 : -1;
    if (!a.snoozeForever && a.snoozedUntilMs !== null && b.snoozedUntilMs !== null) {
      return a.snoozedUntilMs - b.snoozedUntilMs;
    }
    return b.updatedAtMs - a.updatedAtMs;
  });

  settledItems.sort((a, b) => b.updatedAtMs - a.updatedAtMs);

  const combinedActive = [...inboxItems, ...workingItems];
  const runningThreads = combinedActive.filter((t) => t.running).length;
  const needsYouThreads = combinedActive.filter((t) => t.needsYou).length;
  const workflowNeedsYou =
    (input.workflows?.questions.length ?? 0) +
    (input.workflows?.runs.filter((r) => r.status === "paused").length ?? 0);
  const topThreads: StatusSummaryThread[] = [...combinedActive]
    .sort((a, b) => {
      if (a.needsYou !== b.needsYou) return a.needsYou ? -1 : 1;
      if (a.running !== b.running) return a.running ? -1 : 1;
      return b.updatedAtMs - a.updatedAtMs;
    })
    .slice(0, 12)
    .map((t) => ({
      id: t.id,
      title: t.title,
      project: t.project,
      ...(t.branch ? { branch: t.branch } : {}),
      ...(t.worktreePath ? { worktreePath: t.worktreePath } : {}),
      ...(t.worktreePath || projectRootsById.get(t.projectId)
        ? { cwd: t.worktreePath ?? projectRootsById.get(t.projectId) }
        : {}),
      status: t.status,
      needsYou: t.needsYou,
      running: t.running,
    }));

  const projects: InboxProjectSummary[] = (input.shell?.projects ?? []).map((p) => ({
    id: p.id,
    title: p.title,
    workspaceRoot: p.workspaceRoot,
    environmentId: envId,
    environment: input.descriptor.label,
    ...(isRemote ? { isRemote: true } : {}),
  }));

  const limits: InboxLimitWindowSummary[] = [];
  for (const p of input.serverConfig?.providers ?? []) {
    if (!p.enabled || !p.usageLimits) continue;
    const providerName = p.displayName ?? p.badgeLabel ?? p.driver;
    const wins = planUsageWindows(p.driver, p.usageLimits.windows);
    for (const w of wins) {
      limits.push({
        id: `${envId}:${p.instanceId}:${w.id}`,
        environmentId: envId,
        environment: input.descriptor.label,
        provider: providerName,
        label: w.label,
        usedPercent: Math.round(w.usedPercent),
        remainingPercent: remainingPercent(w),
        ...(w.resetsAt ? { resetsAt: w.resetsAt } : {}),
      });
    }
  }

  const envSummary: InboxEnvironmentSummary = {
    id: envId,
    label: input.descriptor.label,
    url: input.serverUrl,
    isLocal: !isRemote,
    ...(input.sshHost ? { sshHost: input.sshHost } : {}),
    connected: true,
    activeThreads: inboxItems.length + workingItems.length,
    runningThreads,
    needsYouThreads,
    workflowNeedsYou,
  };

  return {
    connected: true,
    environment: input.descriptor.label,
    serverUrl: input.serverUrl,
    serverVersion: input.descriptor.serverVersion,
    activeThreadId: input.activeThreadId ?? null,
    activeEnvironmentId: envId,
    connectedChatPanes: input.connectedChatPanes ?? 0,
    activeThreads: inboxItems.length + workingItems.length,
    runningThreads,
    needsYouThreads,
    workflowNeedsYou,
    workingCount: workingItems.length,
    snoozedCount: snoozedItems.length,
    settledCount: settledItems.length,
    environments: [envSummary],
    projects,
    limits,
    inbox: inboxItems.slice(0, 60),
    working: workingItems.slice(0, 40),
    snoozed: snoozedItems.slice(0, 40),
    settled: settledItems.slice(0, 50),
    threads: topThreads,
    updatedAt: now,
  };
}

export interface MultiEnvInboxSource {
  readonly id: string;
  readonly label: string;
  readonly url: string;
  readonly isLocal: boolean;
  readonly sshHost?: string;
  readonly snapshot: InboxSnapshot | null;
  readonly error?: string;
}

/**
 * Merges live InboxSnapshots from multiple connected (and disconnected) T3 Code environments
 * into a single unified multi-host snapshot for the sidebar, footer widgets, and Quick Switch.
 */
export function mergeMultiEnvInboxSnapshots(
  sources: readonly MultiEnvInboxSource[],
  options?: {
    readonly activeThreadId?: string | null;
    readonly activeEnvironmentId?: string | null;
    readonly nowMs?: number;
  },
): InboxSnapshot {
  const now = options?.nowMs ?? Date.now();
  const ordered = [...sources].sort((a, b) => {
    if (a.isLocal !== b.isLocal) return a.isLocal ? -1 : 1;
    return a.label.localeCompare(b.label);
  });

  const environments: InboxEnvironmentSummary[] = [];
  const inbox: InboxThreadItem[] = [];
  const working: InboxThreadItem[] = [];
  const snoozed: InboxThreadItem[] = [];
  const settled: InboxThreadItem[] = [];
  const projects: InboxProjectSummary[] = [];
  const limits: InboxLimitWindowSummary[] = [];

  let anyConnected = false;
  let totalActiveThreads = 0;
  let totalRunningThreads = 0;
  let totalNeedsYou = 0;
  let totalWfNeedsYou = 0;
  let totalWorkingCount = 0;
  let totalSnoozedCount = 0;
  let totalSettledCount = 0;
  let connectedChatPanes = 0;
  let primaryConnected: MultiEnvInboxSource | null = null;

  for (const src of ordered) {
    const snap = src.snapshot;
    if (snap && snap.connected) {
      anyConnected = true;
      primaryConnected ??= src;
      totalActiveThreads += snap.activeThreads;
      totalRunningThreads += snap.runningThreads;
      totalNeedsYou += snap.needsYouThreads;
      totalWfNeedsYou += snap.workflowNeedsYou;
      totalWorkingCount += snap.workingCount;
      totalSnoozedCount += snap.snoozedCount;
      totalSettledCount += snap.settledCount;
      connectedChatPanes += snap.connectedChatPanes;

      inbox.push(...snap.inbox);
      working.push(...snap.working);
      snoozed.push(...snap.snoozed);
      settled.push(...snap.settled);
      projects.push(...snap.projects);
      limits.push(...snap.limits);

      environments.push({
        id: src.id,
        label: snap.environment || src.label,
        url: src.url,
        isLocal: src.isLocal,
        ...(src.sshHost ? { sshHost: src.sshHost } : {}),
        connected: true,
        activeThreads: snap.activeThreads,
        runningThreads: snap.runningThreads,
        needsYouThreads: snap.needsYouThreads,
        workflowNeedsYou: snap.workflowNeedsYou,
      });
    } else {
      environments.push({
        id: src.id,
        label: src.label,
        url: src.url,
        isLocal: src.isLocal,
        ...(src.sshHost ? { sshHost: src.sshHost } : {}),
        connected: false,
        activeThreads: 0,
        runningThreads: 0,
        needsYouThreads: 0,
        workflowNeedsYou: 0,
        ...(src.error ? { error: src.error } : {}),
      });
    }
  }

  inbox.sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    return b.updatedAtMs - a.updatedAtMs;
  });

  working.sort((a, b) => {
    const aWaiting = a.workingLabel === "Waiting" ? 1 : 0;
    const bWaiting = b.workingLabel === "Waiting" ? 1 : 0;
    if (aWaiting !== bWaiting) return aWaiting - bWaiting;
    return (b.startedAtMs ?? b.updatedAtMs) - (a.startedAtMs ?? a.updatedAtMs);
  });

  snoozed.sort((a, b) => {
    if (a.snoozeForever !== b.snoozeForever) return a.snoozeForever ? 1 : -1;
    if (!a.snoozeForever && a.snoozedUntilMs !== null && b.snoozedUntilMs !== null) {
      return a.snoozedUntilMs - b.snoozedUntilMs;
    }
    return b.updatedAtMs - a.updatedAtMs;
  });

  settled.sort((a, b) => b.updatedAtMs - a.updatedAtMs);

  const combinedActive = [...inbox, ...working];
  const topThreads: StatusSummaryThread[] = [...combinedActive]
    .sort((a, b) => {
      if (a.needsYou !== b.needsYou) return a.needsYou ? -1 : 1;
      if (a.running !== b.running) return a.running ? -1 : 1;
      return b.updatedAtMs - a.updatedAtMs;
    })
    .slice(0, 16)
    .map((t) => ({
      id: t.id,
      title: t.title,
      project: t.project,
      environmentId: t.environmentId,
      environment: t.environment,
      ...(t.branch ? { branch: t.branch } : {}),
      ...(t.worktreePath ? { worktreePath: t.worktreePath } : {}),
      ...(t.cwd ? { cwd: t.cwd } : {}),
      status: t.status,
      needsYou: t.needsYou,
      running: t.running,
    }));

  const connectedCount = environments.filter((e) => e.connected).length;
  const envLabel =
    connectedCount > 1
      ? `${primaryConnected?.snapshot?.environment ?? primaryConnected?.label ?? "T3 Code"} +${connectedCount - 1}`
      : (primaryConnected?.snapshot?.environment ?? ordered[0]?.label ?? "T3 Code");

  return {
    connected: anyConnected,
    environment: envLabel,
    serverUrl: primaryConnected?.url ?? ordered[0]?.url ?? "",
    serverVersion: primaryConnected?.snapshot?.serverVersion ?? "",
    activeThreadId: options?.activeThreadId ?? primaryConnected?.snapshot?.activeThreadId ?? null,
    activeEnvironmentId: options?.activeEnvironmentId ?? primaryConnected?.id ?? null,
    connectedChatPanes,
    activeThreads: totalActiveThreads,
    runningThreads: totalRunningThreads,
    needsYouThreads: totalNeedsYou,
    workflowNeedsYou: totalWfNeedsYou,
    workingCount: totalWorkingCount,
    snoozedCount: totalSnoozedCount,
    settledCount: totalSettledCount,
    environments,
    projects,
    limits,
    inbox: inbox.slice(0, 100),
    working: working.slice(0, 60),
    snoozed: snoozed.slice(0, 60),
    settled: settled.slice(0, 80),
    threads: topThreads,
    updatedAt: now,
  };
}

const MAX_SNOOZE_TIMER_MS = 2_147_000_000;

/**
 * Returns milliseconds until the earliest finite snoozed thread should wake back into Inbox,
 * or `null` when no finite snooze is pending. Clamped below Node/Bun's 32-bit timer ceiling.
 */
export function computeNextSnoozeWakeDelayMs(
  snapshot: Pick<InboxSnapshot, "snoozed"> | null | undefined,
  nowMs = Date.now(),
): number | null {
  if (!snapshot || snapshot.snoozed.length === 0) return null;
  let earliest: number | null = null;
  for (const t of snapshot.snoozed) {
    if (t.snoozeForever || t.snoozedUntilMs === null) continue;
    if (earliest === null || t.snoozedUntilMs < earliest) {
      earliest = t.snoozedUntilMs;
    }
  }
  if (earliest === null) return null;
  // +50ms pad ensures `Date.now() >= snoozedUntilMs` when the wakeup fires.
  return Math.min(MAX_SNOOZE_TIMER_MS, Math.max(100, earliest - nowMs + 50));
}
