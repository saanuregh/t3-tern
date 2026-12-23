/**
 * Pure TypeScript domain helpers extracted from T3 Code client-runtime & shared.
 * Zero external dependencies.
 */

import {
  formatIsoTimestamp,
  type ModelSelection,
  type OrchestrationV2AppThreadLineage,
  type OrchestrationV2PendingBackgroundTask,
  type OrchestrationV2ProviderThread,
  type OrchestrationV2ProviderTurn,
  type OrchestrationV2ProviderTurnTokenUsage,
  type OrchestrationV2Run,
  type OrchestrationV2RunAttempt,
  type OrchestrationV2TurnItem,
  type ProviderOptionChoice,
  type ProviderOptionDescriptor,
  type ServerProviderUsageWindow,
  type ThreadTokenUsageSnapshot,
} from "./contracts.ts";

// ---------------------------------------------------------------------------
// Structural equality (plain JSON objects & arrays)
// ---------------------------------------------------------------------------

export function sameData(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (typeof left !== "object" || typeof right !== "object" || left === null || right === null) {
    return false;
  }
  if (Array.isArray(left)) {
    if (!Array.isArray(right) || left.length !== right.length) return false;
    for (let i = 0; i < left.length; i += 1) {
      if (left[i] !== right[i] && !sameData(left[i], right[i])) return false;
    }
    return true;
  }
  if (Array.isArray(right)) return false;
  const a = left as Record<string, unknown>;
  const b = right as Record<string, unknown>;
  for (const key in a) {
    if (a[key] !== b[key] && !sameData(a[key], b[key])) return false;
  }
  for (const key in b) {
    if (b[key] !== undefined && !Object.hasOwn(a, key)) return false;
  }
  return true;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// ---------------------------------------------------------------------------
// Thread lineage & background work
// ---------------------------------------------------------------------------

export function isListedThreadLineage(
  lineage: OrchestrationV2AppThreadLineage | undefined,
): boolean {
  if (!lineage) return true;
  return (
    lineage.relationshipToParent !== "subagent" &&
    lineage.sideChat !== true &&
    lineage.workflowStep !== true
  );
}

export function isProviderNativeSubagentThread(thread: {
  readonly lineage: Pick<OrchestrationV2AppThreadLineage, "relationshipToParent">;
  readonly creationSource?: string;
}): boolean {
  return thread.lineage.relationshipToParent === "subagent" && thread.creationSource === "provider";
}

export function backgroundWorkHoldsCompletion(
  tasks: ReadonlyArray<Pick<OrchestrationV2PendingBackgroundTask, "kind" | "awaited">>,
): boolean {
  return tasks.some(
    (task) => task.awaited === true || task.kind === "subagent" || task.kind === "background_task",
  );
}

export function turnItemIsWithdrawnReply(item: OrchestrationV2TurnItem): boolean {
  return (
    item.type === "assistant_message" &&
    item.status === "cancelled" &&
    item.text.length === 0 &&
    !item.attachments?.length
  );
}

// ---------------------------------------------------------------------------
// Project monogram (zero-dep Intl.Segmenter / Unicode)
// ---------------------------------------------------------------------------

const SINGLE_GLYPH_SCRIPT = /^[\p{scx=Han}\p{scx=Hiragana}\p{scx=Katakana}\p{scx=Hangul}]/u;
const WORD_RE = /[\p{L}\p{N}][\p{L}\p{N}\p{M}]*/gu;
const graphemeSegmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });

function splitGraphemes(text: string): string[] {
  const out: string[] = [];
  for (const seg of graphemeSegmenter.segment(text)) {
    out.push(seg.segment);
  }
  return out;
}

export function projectMonogram(projectName: string): string {
  const normalized = projectName.replace(/[^\u0E33\u0EB3]+/gu, (part) => part.normalize("NFKC"));
  const words = normalized.trim().match(WORD_RE) ?? [];
  const firstWord = words[0];
  if (!firstWord) return "PR";

  const glyphs = splitGraphemes(firstWord);
  const first = glyphs[0] ?? "P";
  if (SINGLE_GLYPH_SCRIPT.test(first)) return first;
  const second =
    glyphs.slice(1).find((g) => /\p{N}/u.test(g)) ??
    (words.length > 1 ? splitGraphemes(words.at(-1) ?? "")[0] : glyphs.at(-1)) ??
    first;
  const up = (g: string) => splitGraphemes(g.toUpperCase())[0] ?? g;
  return `${up(first)}${up(second)}`;
}

// ---------------------------------------------------------------------------
// Usage limits & pacing
// ---------------------------------------------------------------------------

const MINUTE_MS = 60_000;

export type LimitPace = "ahead" | "on" | "under";

export function planUsageWindows(
  driver: string | undefined,
  windows: ReadonlyArray<ServerProviderUsageWindow>,
): ReadonlyArray<ServerProviderUsageWindow> {
  return driver === "codex" && windows.some(({ id }) => id === "primary" || id === "secondary")
    ? windows.filter(({ id }) => id !== "individual")
    : windows;
}

export function remainingPercent(window: ServerProviderUsageWindow): number {
  return Math.round(100 - Math.max(0, Math.min(100, window.usedPercent)));
}

export function usageLimitDisplayPercent(remaining: number, showUsed: boolean): number {
  return showUsed ? 100 - remaining : remaining;
}

function resetMillis(window: ServerProviderUsageWindow): number | null {
  if (window.resetsAt === undefined) return null;
  const at = Date.parse(window.resetsAt);
  return Number.isFinite(at) ? at : null;
}

export function elapsedShare(window: ServerProviderUsageWindow, now: number): number | null {
  const resetsAt = resetMillis(window);
  if (resetsAt === null || window.windowDurationMins === undefined) return null;
  const length = window.windowDurationMins * MINUTE_MS;
  if (length <= 0) return null;
  return Math.max(0, Math.min(1, (length - (resetsAt - now)) / length));
}

export function paceRemainingPercent(
  window: ServerProviderUsageWindow,
  now: number,
): number | null {
  const elapsed = elapsedShare(window, now);
  return elapsed === null ? null : Math.round((1 - elapsed) * 100);
}

export function paceOf(window: ServerProviderUsageWindow, now: number): LimitPace | null {
  const elapsed = elapsedShare(window, now);
  if (elapsed === null) return null;
  const gap = window.usedPercent - elapsed * 100;
  if (gap > 5) return "ahead";
  if (gap < -5) return "under";
  return "on";
}

// ---------------------------------------------------------------------------
// Model short names, traits & subagent display
// ---------------------------------------------------------------------------

const DRIVER_MODEL_FAMILIES: Readonly<Record<string, readonly string[]>> = {
  claudeAgent: ["Claude "],
  codex: ["OpenAI ", "GPT-"],
  antigravity: ["Gemini "],
  gemini: ["Gemini "],
};

export function resolveModelShortName(
  model: { readonly name: string; readonly shortName?: string | undefined },
  driverKind: string | null | undefined,
): string | undefined {
  if (model.shortName) return model.shortName;
  const families = driverKind ? DRIVER_MODEL_FAMILIES[driverKind] : undefined;
  if (!families) return model.name;
  for (const prefix of families) {
    if (model.name.startsWith(prefix) && model.name.length > prefix.length) {
      return model.name.slice(prefix.length);
    }
  }
  return model.name;
}

export function formatSubagentDisplayTitle(title: string): string {
  const displayTitle = title.replace(/^Subagent:\s*/i, "");
  const path = /^\/root\/(?:[^/]+\/)*([^/]+)\/?$/u.exec(displayTitle);
  if (path === null) return displayTitle;
  const name = path[1]!.replace(/[_\s]+/gu, " ").trim();
  return name.replace(/(^|\s)\S/gu, (letter) => letter.toUpperCase()) || displayTitle;
}

const REASONING_EFFORT_OPTION_IDS: ReadonlyArray<string> = [
  "reasoningEffort",
  "effort",
  "reasoning",
  "variant",
  "reasoning_effort",
  "thinking_level",
  "thought_level",
  "thinking",
];

const DEFAULT_VARIANT_CHOICE_ID = "default";

function getReportedOptionValue(
  descriptorId: string,
  selection?: ModelSelection | null,
  reportedSelection?: ModelSelection | null,
): string | boolean | undefined {
  if (!reportedSelection) return undefined;
  if (selection && selection.model !== reportedSelection.model) return undefined;
  if (selection?.options?.some((opt) => opt.id === descriptorId)) return undefined;
  return reportedSelection.options?.find((opt) => opt.id === descriptorId)?.value;
}

export function getProviderOptionCurrentValue(
  descriptor: ProviderOptionDescriptor | null | undefined,
  selection?: ModelSelection | null,
  reportedSelection?: ModelSelection | null,
): string | boolean | undefined {
  if (!descriptor) return undefined;
  const explicit = selection?.options?.find((opt) => opt.id === descriptor.id);
  if (explicit !== undefined) return explicit.value;
  const reportedValue = getReportedOptionValue(descriptor.id, selection, reportedSelection);
  if (reportedValue !== undefined) return reportedValue;
  if (
    descriptor.type === "select" &&
    descriptor.id === "variant" &&
    selection &&
    descriptor.options.some((opt) => opt.id === DEFAULT_VARIANT_CHOICE_ID)
  ) {
    return DEFAULT_VARIANT_CHOICE_ID;
  }
  if (descriptor.id === "variant" && selection) return undefined;
  if (descriptor.type === "boolean") return descriptor.currentValue;
  if (descriptor.currentValue) return descriptor.currentValue;
  return descriptor.options.find((opt) => opt.isDefault)?.id;
}

export function isReasoningControl(descriptor: ProviderOptionDescriptor): boolean {
  return (
    (descriptor.type === "select" && descriptor.role === "reasoning") ||
    REASONING_EFFORT_OPTION_IDS.includes(descriptor.id)
  );
}

export function isReasoningSelect(
  descriptor: ProviderOptionDescriptor,
): descriptor is Extract<ProviderOptionDescriptor, { readonly type: "select" }> {
  return descriptor.type === "select" && isReasoningControl(descriptor);
}

export function getDescriptorStringValue(
  descriptor: Extract<ProviderOptionDescriptor, { readonly type: "select" }> | null,
  selection?: ModelSelection | null,
  reportedSelection?: ModelSelection | null,
): string | null {
  if (!descriptor) return null;
  const value = getProviderOptionCurrentValue(descriptor, selection, reportedSelection);
  return typeof value === "string" ? value : null;
}

export function selectableProviderOptionChoices(
  descriptor: Extract<ProviderOptionDescriptor, { readonly type: "select" }>,
): readonly ProviderOptionChoice[] {
  return descriptor.options.filter(
    (option) => !descriptor.promptInjectedValues?.includes(option.id),
  );
}

// ---------------------------------------------------------------------------
// Context window derivation
// ---------------------------------------------------------------------------

type NullableContextWindowUsage = {
  readonly [Key in keyof ThreadTokenUsageSnapshot]: undefined extends ThreadTokenUsageSnapshot[Key]
    ? Exclude<ThreadTokenUsageSnapshot[Key], undefined> | null
    : ThreadTokenUsageSnapshot[Key];
};

export type ContextWindowSnapshot = NullableContextWindowUsage & {
  readonly remainingTokens: number | null;
  readonly usedPercentage: number | null;
  readonly remainingPercentage: number | null;
  readonly updatedAt: string;
};

function asFiniteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

export function keptProviderTurns(projection: {
  readonly providerTurns: readonly OrchestrationV2ProviderTurn[];
  readonly runs: readonly OrchestrationV2Run[];
  readonly attempts: readonly OrchestrationV2RunAttempt[];
}): readonly OrchestrationV2ProviderTurn[] {
  const rolledBackRuns = new Set(
    projection.runs.filter((run) => run.status === "rolled_back").map((run) => run.id),
  );
  if (rolledBackRuns.size === 0) return projection.providerTurns;
  const discardedAttempts = new Set(
    projection.attempts
      .filter((attempt) => rolledBackRuns.has(attempt.runId))
      .map((attempt) => attempt.id),
  );
  return projection.providerTurns.filter(
    (turn) => turn.runAttemptId === null || !discardedAttempts.has(turn.runAttemptId),
  );
}

export function latestProviderTurnTokenUsage(
  turns: ReadonlyArray<Pick<OrchestrationV2ProviderTurn, "providerThreadId" | "tokenUsage">>,
  projection?: {
    readonly thread: {
      readonly id: string;
      readonly modelSelection: ModelSelection;
      readonly forkedFrom?: {
        readonly type: string;
        readonly threadId: string;
        readonly runId?: string;
      } | null;
    };
    readonly contextTransfers: readonly {
      readonly type?: string;
      readonly targetThreadId?: string;
      readonly sourceThreadId?: string;
      readonly sourcePoint?: { readonly runId?: string };
      readonly sourceProviderInstanceId?: string;
      readonly status?: string;
      readonly resolution?: { readonly strategy?: string };
      readonly sourceTokenUsage?: OrchestrationV2ProviderTurnTokenUsage;
    }[];
  } | null,
  providerThread?: Pick<OrchestrationV2ProviderThread, "id" | "contextUsage"> | null,
): OrchestrationV2ProviderTurnTokenUsage | null {
  let latest: OrchestrationV2ProviderTurnTokenUsage | null = null;
  let latestMs = 0;
  for (const { providerThreadId, tokenUsage } of turns) {
    if (tokenUsage === undefined) continue;
    if (providerThread != null && providerThreadId !== providerThread.id) continue;
    const ms = Date.parse(tokenUsage.updatedAt);
    if (latest === null || ms >= latestMs) {
      latest = tokenUsage;
      latestMs = ms;
    }
  }
  if (latest !== null || projection == null || providerThread?.contextUsage != null) return latest;
  const forkedFrom = projection.thread.forkedFrom;
  if (forkedFrom?.type !== "run") return null;
  return (
    projection.contextTransfers.find(
      (transfer) =>
        transfer.type === "fork" &&
        transfer.targetThreadId === projection.thread.id &&
        transfer.sourceThreadId === forkedFrom.threadId &&
        transfer.sourcePoint?.runId === forkedFrom.runId &&
        transfer.sourceProviderInstanceId === projection.thread.modelSelection.instanceId &&
        (transfer.status === "pending" || transfer.resolution?.strategy === "native_fork"),
    )?.sourceTokenUsage ?? null
  );
}

type CompactionItem = Extract<OrchestrationV2TurnItem, { readonly type: "compaction" }>;

function compactionSnapshot(
  item: CompactionItem,
  maxTokens: number | null,
  updatedAt: string,
): ContextWindowSnapshot | null {
  const usedTokens = asFiniteNumber(item.afterTokenCount);
  if (usedTokens === null || usedTokens < 0) return null;
  const usedPercentage =
    maxTokens !== null && maxTokens > 0 ? Math.min(100, (usedTokens / maxTokens) * 100) : null;
  return {
    usedTokens,
    totalProcessedTokens: asFiniteNumber(item.beforeTokenCount),
    maxTokens,
    remainingTokens: maxTokens !== null ? Math.max(0, Math.round(maxTokens - usedTokens)) : null,
    usedPercentage,
    remainingPercentage: usedPercentage !== null ? Math.max(0, 100 - usedPercentage) : null,
    inputTokens: null,
    cachedInputTokens: null,
    outputTokens: null,
    reasoningOutputTokens: null,
    lastUsedTokens: null,
    lastInputTokens: null,
    lastCachedInputTokens: null,
    lastOutputTokens: null,
    lastReasoningOutputTokens: null,
    toolUses: null,
    durationMs: null,
    compactsAutomatically: true,
    autoCompactThreshold: null,
    cost: null,
    updatedAt,
  };
}

export function deriveLatestContextWindowSnapshot(
  entries: ReadonlyArray<{ readonly item: OrchestrationV2TurnItem }>,
  liveUsage?: OrchestrationV2ProviderTurnTokenUsage | null,
  providerThread?: Pick<OrchestrationV2ProviderThread, "id" | "contextUsage" | "updatedAt"> | null,
): ContextWindowSnapshot | null {
  const isRetired = (item: CompactionItem) =>
    providerThread != null &&
    item.providerThreadId != null &&
    item.providerThreadId !== providerThread.id;

  const latestCompletedCompaction = entries.findLast(
    (entry): entry is { readonly item: CompactionItem } =>
      entry.item.type === "compaction" &&
      entry.item.status === "completed" &&
      !isRetired(entry.item),
  )?.item;

  const usageUpdatedAt =
    liveUsage?.updatedAt ??
    (providerThread?.contextUsage != null ? formatIsoTimestamp(providerThread.updatedAt) : null);

  if (latestCompletedCompaction !== undefined) {
    const compactedAt = formatIsoTimestamp(
      latestCompletedCompaction.completedAt ?? latestCompletedCompaction.updatedAt,
    );
    if (usageUpdatedAt === null || Date.parse(compactedAt) > Date.parse(usageUpdatedAt)) {
      return compactionSnapshot(
        latestCompletedCompaction,
        liveUsage?.maxTokens ?? asFiniteNumber(providerThread?.contextUsage?.maxTokens),
        compactedAt,
      );
    }
  }

  if (liveUsage != null) {
    const usedTokens = Math.max(0, liveUsage.usedTokens);
    const maxTokens = liveUsage.maxTokens ?? null;
    const usedPercentage =
      maxTokens !== null && maxTokens > 0 ? Math.min(100, (usedTokens / maxTokens) * 100) : null;
    const remainingTokens =
      maxTokens !== null ? Math.max(0, Math.round(maxTokens - usedTokens)) : null;
    const remainingPercentage = usedPercentage !== null ? Math.max(0, 100 - usedPercentage) : null;
    return {
      usedTokens,
      totalProcessedTokens: null,
      maxTokens,
      remainingTokens,
      usedPercentage,
      remainingPercentage,
      inputTokens: liveUsage.inputTokens ?? null,
      cachedInputTokens: liveUsage.cachedInputTokens ?? null,
      outputTokens: liveUsage.outputTokens ?? null,
      reasoningOutputTokens: liveUsage.reasoningOutputTokens ?? null,
      lastUsedTokens: null,
      lastInputTokens: null,
      lastCachedInputTokens: null,
      lastOutputTokens: null,
      lastReasoningOutputTokens: null,
      toolUses: null,
      durationMs: null,
      compactsAutomatically: true,
      autoCompactThreshold: liveUsage.autoCompactThreshold ?? null,
      cost: null,
      updatedAt: liveUsage.updatedAt,
    };
  }

  const providerUsage = providerThread?.contextUsage;
  const providerUsageUpdatedAt = providerThread?.updatedAt;
  if (providerUsage != null && providerUsageUpdatedAt !== undefined) {
    const maxTokens = asFiniteNumber(providerUsage.maxTokens);
    const usedTokens = providerUsage.usedTokens;
    const usedPercentage =
      maxTokens !== null && maxTokens > 0 ? Math.min(100, (usedTokens / maxTokens) * 100) : null;
    return {
      usedTokens,
      totalProcessedTokens: asFiniteNumber(providerUsage.totalProcessedTokens),
      maxTokens,
      remainingTokens: maxTokens === null ? null : Math.max(0, Math.round(maxTokens - usedTokens)),
      usedPercentage,
      remainingPercentage: usedPercentage === null ? null : Math.max(0, 100 - usedPercentage),
      inputTokens: asFiniteNumber(providerUsage.inputTokens),
      cachedInputTokens: asFiniteNumber(providerUsage.cachedInputTokens),
      outputTokens: asFiniteNumber(providerUsage.outputTokens),
      reasoningOutputTokens: asFiniteNumber(providerUsage.reasoningOutputTokens),
      lastUsedTokens: asFiniteNumber(providerUsage.lastUsedTokens),
      lastInputTokens: asFiniteNumber(providerUsage.lastInputTokens),
      lastCachedInputTokens: asFiniteNumber(providerUsage.lastCachedInputTokens),
      lastOutputTokens: asFiniteNumber(providerUsage.lastOutputTokens),
      lastReasoningOutputTokens: asFiniteNumber(providerUsage.lastReasoningOutputTokens),
      toolUses: asFiniteNumber(providerUsage.toolUses),
      durationMs: asFiniteNumber(providerUsage.durationMs),
      compactsAutomatically: providerUsage.compactsAutomatically ?? null,
      cost: providerUsage.cost ?? null,
      autoCompactThreshold: providerUsage.autoCompactThreshold ?? null,
      updatedAt: formatIsoTimestamp(providerUsageUpdatedAt),
    };
  }

  for (let i = entries.length - 1; i >= 0; i -= 1) {
    const item = entries[i]?.item;
    if (item?.type !== "compaction" || isRetired(item)) continue;
    const snap = compactionSnapshot(
      item,
      null,
      formatIsoTimestamp(item.startedAt ?? item.updatedAt),
    );
    if (snap !== null) return snap;
  }

  return null;
}

// ---------------------------------------------------------------------------
// HTML renders, MCP apps & tool outputs
// ---------------------------------------------------------------------------

export const HTML_RENDER_TOOL_NAME = "html_render";
export const HTML_RENDER_MIN_HEIGHT = 80;
export const HTML_RENDER_MAX_HEIGHT = 2000;
export const HTML_RENDER_MAX_FIT_HEIGHT = 20_000;
export const HTML_RENDER_MAX_TITLE_LENGTH = 200;
export const HTML_RENDER_COLUMN_WIDTH = 728;

export const MCP_APP_DEFAULT_HEIGHT = 320;
export const MCP_APP_OUTPUT_KEY = "t3McpApp";
const MCP_APP_RESOURCE_SCHEME = "ui://";

export interface HtmlRenderReference {
  readonly attachmentId: string;
  readonly title: string;
  readonly height: number;
  readonly heights?: ReadonlyArray<readonly [width: number, height: number]>;
}

export interface McpAppReference {
  readonly attachmentId: string;
  readonly server: string;
  readonly tool: string;
  readonly resourceUri: string;
  readonly prefersBorder?: boolean;
}

export function clampHtmlRenderHeight(height: number): number {
  return Math.min(HTML_RENDER_MAX_HEIGHT, Math.max(HTML_RENDER_MIN_HEIGHT, Math.round(height)));
}

function measuredHeight(heights: NonNullable<HtmlRenderReference["heights"]>, width: number) {
  const above = heights.findIndex(([measuredWidth]) => measuredWidth >= width);
  if (above === -1) return heights[heights.length - 1]![1];
  const low = heights[above]![0] === width ? above : Math.max(0, above - 1);
  return Math.max(heights[low]![1], heights[above]![1]);
}

export function htmlRenderFrameHeight(
  reference: HtmlRenderReference,
  width: number,
  contentHeight?: number,
): number {
  if (contentHeight !== undefined) {
    return Math.min(
      HTML_RENDER_MAX_FIT_HEIGHT,
      Math.max(HTML_RENDER_MIN_HEIGHT, Math.ceil(contentHeight)),
    );
  }
  const heights = reference.heights;
  if (heights === undefined || heights.length === 0) {
    return clampHtmlRenderHeight(reference.height);
  }
  const cap =
    measuredHeight(heights, HTML_RENDER_COLUMN_WIDTH) > reference.height
      ? reference.height
      : HTML_RENDER_MAX_HEIGHT;
  return clampHtmlRenderHeight(Math.min(cap, measuredHeight(heights, width)));
}

export function htmlRenderFileName(title: string): string {
  const name = title
    .replace(/[\\/:*?"<>|\p{Cc}]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120)
    .replace(/\p{Surrogate}$/u, "")
    .trim();
  return `${name || "Page"}.html`;
}

export function mcpAppFileName(reference: McpAppReference): string {
  const name = reference.tool.replace(/[^\w.-]+/g, "-").slice(0, 80) || "app";
  return `${name}.html`;
}

function readHtmlRenderReference(value: unknown): HtmlRenderReference | undefined {
  if (!isRecord(value)) return undefined;
  const { attachmentId, title, height, heights } = value;
  if (
    typeof attachmentId !== "string" ||
    attachmentId.length === 0 ||
    attachmentId.length > 256 ||
    typeof title !== "string" ||
    typeof height !== "number" ||
    !Number.isFinite(height)
  ) {
    return undefined;
  }
  let measured: Array<readonly [number, number]> | undefined;
  if (Array.isArray(heights) && heights.length > 0 && heights.length <= 24) {
    const parsed = heights.flatMap((entry) =>
      Array.isArray(entry) &&
      entry.length === 2 &&
      Number.isInteger(entry[0]) &&
      entry[0] >= 1 &&
      entry[0] <= 10_000 &&
      typeof entry[1] === "number" &&
      Number.isFinite(entry[1])
        ? [[entry[0] as number, clampHtmlRenderHeight(entry[1])] as const]
        : [],
    );
    if (parsed.length === heights.length) {
      measured = [...parsed].sort((a, b) => a[0] - b[0]);
    }
  }
  return {
    attachmentId,
    title: title.trim().slice(0, HTML_RENDER_MAX_TITLE_LENGTH) || "HTML",
    height: clampHtmlRenderHeight(height),
    ...(measured ? { heights: measured } : {}),
  };
}

function readMcpAppReference(value: unknown): McpAppReference | undefined {
  if (!isRecord(value)) return undefined;
  const attachmentId = typeof value.attachmentId === "string" ? value.attachmentId.trim() : "";
  const server = typeof value.server === "string" ? value.server.trim() : "";
  const tool = typeof value.tool === "string" ? value.tool.trim() : "";
  const resourceUri = typeof value.resourceUri === "string" ? value.resourceUri : "";
  if (!attachmentId || !server || !tool || !resourceUri.startsWith(MCP_APP_RESOURCE_SCHEME)) {
    return undefined;
  }
  return {
    attachmentId,
    server,
    tool,
    resourceUri,
    ...(typeof value.prefersBorder === "boolean" ? { prefersBorder: value.prefersBorder } : {}),
  };
}

const T3_MCP_SERVER_ALIASES = new Set([
  "t3-code",
  "t3_code",
  "t3code",
  "t3-code-direct",
  "t3_code_direct",
]);

const KNOWN_T3_MCP_TOOLS = new Set([
  "orchestrator_capabilities",
  "delegate_task",
  "task_status",
  "task_cancel",
  "schedule_task",
  "t3_thread_launch",
  "create_threads",
  "t3_thread_list",
  "t3_thread_read",
  "t3_thread_send",
  "t3_thread_wait",
  "t3_thread_interrupt",
  "t3_thread_organize",
  "t3_thread_fork",
  "t3_thread_handoff",
  "t3_thread_search",
  "t3_project_list",
  "t3_project_read",
  "t3_environment_links",
  "t3_environment_link",
  "t3_theme_set",
  "t3_widget_set",
  "t3_mcp_server_update",
  "request_secret",
  "send_to_user",
  "html_preview",
  "html_render",
  "preview_status",
  "preview_open",
  "preview_recording_stop",
  "pull_request_create",
  "pull_request_list",
  "link_pull_request",
  "link_pull_requests",
  "watch_pull_request",
  "unwatch_pull_request",
  "link_issue",
  "ci_logs",
  "ci_rerun",
  "tool_search",
  "tool_call",
]);

export function resolveT3McpToolId(toolName: string | null | undefined): string | null {
  if (!toolName) return null;
  const label = toolName.trim();
  const mcpMatch = /^mcp__(?<server>.+?)__(?<tool>.+)$/i.exec(label);
  if (mcpMatch?.groups) {
    const server = mcpMatch.groups.server?.toLowerCase();
    const tool = mcpMatch.groups.tool;
    if (server && tool && T3_MCP_SERVER_ALIASES.has(server)) return tool;
    return null;
  }
  const nsMatch =
    /^(?<server>t3[-_]code[-_]direct|t3-code|t3_code|t3code)(?:[.:/]|\s*·\s*)(?<tool>.+)$/i.exec(
      label,
    );
  if (nsMatch?.groups?.tool) return nsMatch.groups.tool;
  const prefixed = /^(?:mcp[-_]{1,2})?t3[-_ ]?code(?:__|[-_.:/ ])(?<tool>.+)$/i.exec(label);
  const candidate = prefixed?.groups?.tool ?? label;
  if (KNOWN_T3_MCP_TOOLS.has(candidate)) return candidate;
  return null;
}

const JSON_ENVELOPE_START = /^[\t\n\r ]*[{["]/;
const TERMINAL_OUTPUT_MARKER = "\nCommand output:\n";

export interface CompactToolOutput {
  isError?: true;
  threadId?: string;
  messageId?: string;
  taskId?: string;
  scheduledTaskId?: string;
  status?: "rolled_back";
  htmlRender?: HtmlRenderReference;
  [MCP_APP_OUTPUT_KEY]?: McpAppReference;
  thread?: { threadId: string; title?: string; link?: string };
  threads?: Array<{ threadId?: string; status?: "rolled_back" }>;
  linkedCount?: number;
  unlinkedCount?: number;
  created?: boolean;
  state?: "open" | "closed" | "merged";
  sentMessage?: string;
  homeWidgetId?: string;
}

function readResultEnvelope(
  value: unknown,
  depth = 0,
): { data?: Record<string, unknown>; failed: boolean } {
  if (depth > 4) return { failed: false };
  if (typeof value === "string") {
    if (value.length > 131_072 || !JSON_ENVELOPE_START.test(value)) return { failed: false };
    try {
      return readResultEnvelope(JSON.parse(value), depth + 1);
    } catch {
      return { failed: false };
    }
  }
  if (Array.isArray(value)) {
    let data: Record<string, unknown> | undefined;
    let failed = false;
    for (const block of value.slice(0, 32)) {
      const text = isRecord(block) ? block.text : undefined;
      const res = readResultEnvelope(isRecord(text) ? (text.text ?? text) : text, depth + 1);
      data ??= res.data;
      failed ||= res.failed;
    }
    return { ...(data ? { data } : {}), failed };
  }
  if (!isRecord(value)) return { failed: false };
  const failed =
    value.isError === true ||
    value.is_error === true ||
    value._tag === "OrchestratorMcpFailure" ||
    value.error != null;
  const terminal = typeof value.output === "string" ? value.output : "";
  const marker = terminal.indexOf(TERMINAL_OUTPUT_MARKER);
  const content =
    value.structuredContent ??
    value.content ??
    (marker === -1 ? undefined : terminal.slice(marker + TERMINAL_OUTPUT_MARKER.length));
  if (content !== undefined) {
    const nested = readResultEnvelope(content, depth + 1);
    return { ...nested, failed: failed || nested.failed };
  }
  return { data: value, failed };
}

function boundedId(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() !== "" && value.length <= 256
    ? value
    : undefined;
}

export function compactDynamicToolOutput(
  value: unknown,
  _toolName?: string | null,
): CompactToolOutput | undefined {
  const result = readResultEnvelope(value);
  const output: CompactToolOutput = result.failed ? { isError: true } : {};
  const data = result.data;
  if (data !== undefined) {
    for (const key of ["threadId", "messageId", "taskId", "scheduledTaskId"] as const) {
      const id = boundedId(data[key]);
      if (id !== undefined) output[key] = id;
    }
    if (data.status === "rolled_back") output.status = "rolled_back";
    for (const key of ["linkedCount", "unlinkedCount"] as const) {
      const count = data[key];
      if (typeof count === "number" && Number.isSafeInteger(count)) output[key] = count;
    }
    if (typeof data.created === "boolean") output.created = data.created;
    if (data.state === "open" || data.state === "closed" || data.state === "merged") {
      output.state = data.state;
    }
    if (typeof data.sentMessage === "string" && data.sentMessage.trim() !== "") {
      output.sentMessage = data.sentMessage.slice(0, 4000);
    }
    const homeWidgetId = boundedId(isRecord(data.widget) ? data.widget.id : data.homeWidgetId);
    if (homeWidgetId !== undefined) output.homeWidgetId = homeWidgetId;
    const htmlRender = readHtmlRenderReference(data.htmlRender);
    if (htmlRender !== undefined) output.htmlRender = htmlRender;
    const mcpApp = readMcpAppReference(data[MCP_APP_OUTPUT_KEY]);
    if (mcpApp !== undefined) output[MCP_APP_OUTPUT_KEY] = mcpApp;
    const thread = isRecord(data.thread) ? data.thread : undefined;
    const nestedThreadId = boundedId(thread?.threadId);
    if (nestedThreadId !== undefined) {
      output.thread = {
        threadId: nestedThreadId,
        ...(typeof thread?.title === "string" && thread.title.trim()
          ? { title: thread.title.trim() }
          : {}),
        ...(typeof thread?.link === "string" ? { link: thread.link } : {}),
      };
    }
  }
  return Object.keys(output).length === 0 ? undefined : output;
}

export function htmlRenderFromToolItem(item: {
  readonly toolName: string | null | undefined;
  readonly output?: unknown;
}): HtmlRenderReference | undefined {
  if (item.toolName !== "execute" && resolveT3McpToolId(item.toolName) !== HTML_RENDER_TOOL_NAME) {
    return undefined;
  }
  const output = compactDynamicToolOutput(item.output);
  return output?.isError ? undefined : output?.htmlRender;
}

export function sentMessageFromToolItem(item: {
  readonly toolName: string | null | undefined;
  readonly output?: unknown;
}): string | undefined {
  if (item.toolName !== "execute" && resolveT3McpToolId(item.toolName) !== "send_to_user") {
    return undefined;
  }
  const output = compactDynamicToolOutput(item.output);
  return output?.isError ? undefined : output?.sentMessage;
}

export interface HomeWidgetReference {
  readonly id: string;
  readonly title?: string;
  readonly summary?: string;
  readonly kind?: string;
}

export function homeWidgetFromToolItem(item: {
  readonly toolName: string | null | undefined;
  readonly input?: unknown;
  readonly output?: unknown;
}): HomeWidgetReference | undefined {
  if (item.toolName !== "execute" && resolveT3McpToolId(item.toolName) !== "t3_widget_set") {
    return undefined;
  }
  const compact = compactDynamicToolOutput(item.output);
  if (compact?.isError || !compact?.homeWidgetId) return undefined;
  const result = readResultEnvelope(item.output);
  const widgetObj = isRecord(result.data?.widget) ? result.data.widget : undefined;
  const inputObj = isRecord(item.input) ? item.input : undefined;
  const pick = (...vals: readonly unknown[]): string | undefined => {
    for (const v of vals) {
      if (typeof v === "string" && v.trim().length > 0) return v.trim();
    }
    return undefined;
  };
  return {
    id: compact.homeWidgetId,
    title: pick(widgetObj?.title, inputObj?.title, inputObj?.name),
    summary: pick(
      widgetObj?.summary,
      widgetObj?.subtitle,
      widgetObj?.description,
      inputObj?.summary,
      inputObj?.subtitle,
      inputObj?.description,
    ),
    kind: pick(widgetObj?.kind, widgetObj?.type, inputObj?.kind, inputObj?.type),
  };
}

export function previewRecordingIdFromToolItem(item: {
  readonly toolName: string | null | undefined;
  readonly output?: unknown;
}): string | undefined {
  if (resolveT3McpToolId(item.toolName) !== "preview_recording_stop") return undefined;
  const result = readResultEnvelope(item.output);
  return result.failed ? undefined : boundedId(result.data?.id);
}

function claudeMcpToolName(server: string, tool: string): string {
  const norm = (s: string) => s.replace(/[^a-zA-Z0-9_-]/g, "_");
  return `mcp__${norm(server)}__${norm(tool)}`;
}

export function mcpAppFromToolItem(item: {
  readonly toolName: string | null | undefined;
  readonly output?: unknown;
}): McpAppReference | undefined {
  const toolName = item.toolName;
  if (
    item.output == null ||
    !toolName ||
    (!toolName.includes(".") && !toolName.startsWith("mcp__"))
  ) {
    return undefined;
  }
  const app = compactDynamicToolOutput(item.output)?.[MCP_APP_OUTPUT_KEY];
  return app !== undefined &&
    (toolName === `${app.server}.${app.tool}` ||
      toolName === claudeMcpToolName(app.server, app.tool))
    ? app
    : undefined;
}

const FAILURE_HINT =
  /enoent|no such|no files found|not found|commandnotfound|not recognized|cannot (?:find path|be found)|exit/i;

export function toolOutputIndicatesFailure(text: string): boolean {
  return (
    FAILURE_HINT.test(text) &&
    (/file not found|no files found|enoent|no such file|commandnotfoundexception|command not found|is not recognized as the name of a cmdlet|a parameter cannot be found that matches parameter name/i.test(
      text,
    ) ||
      (/cannot find path/i.test(text) && /because it does not exist/i.test(text)) ||
      (/is not recognized/i.test(text) && /the term '/i.test(text)) ||
      /exit(?:ed)? with exit code\s+[1-9]\d*/i.test(text) ||
      /^[ \t]*(?:(?:command|process)[ \t]+)?exit(?:ed)? with code[ \t]+[1-9]\d*\.?[ \t]*\r?$/im.test(
        text,
      ) ||
      /exit code\s*[:\s]\s*[1-9]\d*\b/i.test(text))
  );
}

export function commandIndicatesFailure(command: {
  readonly exitCode?: number | undefined;
  readonly outputIndicatesFailure?: boolean | undefined;
  readonly output?: string | undefined;
}): boolean {
  if (command.exitCode !== undefined) return command.exitCode !== 0;
  const output = command.output ?? "";
  return (
    command.outputIndicatesFailure === true ||
    toolOutputIndicatesFailure(output.slice(0, 32_768)) ||
    (output.length > 32_768 && toolOutputIndicatesFailure(output.slice(-32_768)))
  );
}

export interface ToolOutputImage {
  readonly mimeType: string;
  readonly data?: string;
}

const SUPPORTED_RASTER_IMAGE_MIMES = new Set([
  "image/png",
  "image/jpeg",
  "image/jpg",
  "image/gif",
  "image/webp",
]);

function readToolOutputImage(block: unknown): ToolOutputImage | null {
  if (!isRecord(block) || block.type !== "image") return null;
  const source = isRecord(block.source) ? block.source : undefined;
  if (source !== undefined && source.type !== "base64") return null;
  const mimeType = source === undefined ? block.mimeType : source.media_type;
  const data = source === undefined ? block.data : source.data;
  if (typeof mimeType !== "string" || !SUPPORTED_RASTER_IMAGE_MIMES.has(mimeType.toLowerCase())) {
    return null;
  }
  const image = { mimeType: mimeType.toLowerCase() };
  return typeof data === "string" ? { ...image, data } : image;
}

export function toolOutputImages(value: unknown): ReadonlyArray<ToolOutputImage> {
  const blocks = Array.isArray(value)
    ? value
    : isRecord(value) && Array.isArray(value.content)
      ? value.content
      : [value];
  const images: ToolOutputImage[] = [];
  for (const block of blocks) {
    const img = readToolOutputImage(block);
    if (!img) continue;
    images.push(img);
    if (images.length >= 8) break;
  }
  return images;
}

// ---------------------------------------------------------------------------
// Compact pure-TS terminal output buffer (replaces 62 KB terminalOutput.ts)
// ---------------------------------------------------------------------------

export interface TerminalOutputState {
  readonly text: string;
  readonly lines: readonly string[];
  readonly pendingCarriageReturn?: boolean;
}

export const EMPTY_TERMINAL_OUTPUT: TerminalOutputState = {
  text: "",
  lines: [],
  pendingCarriageReturn: false,
};

// Strips ANSI CSI/OSC escape sequences while preserving clean human-readable output,
// handling `\r` carriage-return line overwrites (progress bars, spinners) and bounded tail.
const ANSI_ESCAPE_RE =
  // eslint-disable-next-line no-control-regex
  /\x1b(?:\][^\x07\x1b]*(?:\x07|\x1b\\)|\[[0-?]*[ -/]*[@-~]|[@-Z\\-_])/g;

const MAX_TERMINAL_LINES = 600;

export function appendTerminalOutput(
  state: TerminalOutputState,
  chunk: string,
): TerminalOutputState {
  if (!chunk) return state;
  const cleaned = chunk.replace(ANSI_ESCAPE_RE, "");
  if (!cleaned) return state;
  const lines = state.lines.length > 0 ? state.lines.slice() : [""];
  let pendingCR = state.pendingCarriageReturn === true;

  for (let i = 0; i < cleaned.length; i += 1) {
    const ch = cleaned[i]!;
    if (ch === "\r") {
      pendingCR = true;
    } else if (ch === "\n") {
      pendingCR = false;
      lines.push("");
    } else {
      if (pendingCR) {
        pendingCR = false;
        lines[lines.length - 1] = "";
      }
      if (ch === "\b") {
        const cur = lines[lines.length - 1]!;
        if (cur.length > 0) lines[lines.length - 1] = cur.slice(0, -1);
      } else {
        lines[lines.length - 1] += ch;
      }
    }
  }

  const trimmed = lines.length > MAX_TERMINAL_LINES ? lines.slice(-MAX_TERMINAL_LINES) : lines;
  return {
    lines: trimmed,
    text: trimmed.join("\n"),
    pendingCarriageReturn: pendingCR,
  };
}
