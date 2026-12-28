import type {
  AgentStatus,
  CommentEvent,
  Json,
  JSX,
  Status,
  UncommentEvent,
} from "@stencil-hq/tern";
import {
  toEpochMs,
  type OrchestrationV2ProjectedTurnItem,
  type OrchestrationV2TurnItem,
  type ProviderApprovalDecision,
  type ProviderInteractionMode,
  type ProviderUserInputAnswers,
  type RunId,
  type RuntimeRequestId,
  type ThreadId,
  type TurnItemId,
} from "../../t3/contracts.ts";
import { commandIndicatesFailure, turnItemIsWithdrawnReply } from "../../t3/helpers.ts";

import type { SecretRequestAnswerPayload } from "../../t3/backend.ts";
import { mapChecklistStatus } from "../composer/ompDock.tsx";
import { parseStacktrace } from "./stacktrace.ts";
import { toFileHref, type TernBlockPlacement } from "../tern/ternBlocks.ts";
import { withTspProps } from "../tern/tspProps.ts";
import { renderDynamicToolItem } from "./dynamicTool.tsx";
import { renderItemDetailNotice, type TurnItemDetail, withFetchedBody } from "./itemDetail.tsx";
import {
  compactSingleLineTarget,
  extractMarkdownLocalMedia,
  extractThreadIdFromLink,
  isMediaFilePath,
  renderLinkedMd,
  renderMessageAttachments,
  splitMarkdownLocalMedia,
  type AnnotatedImageEvent,
  type MarkdownLocalMediaEmbed,
} from "./media.tsx";
import { renderInteractiveTurnItem } from "./interactiveItems.tsx";

export {
  extractMarkdownLocalMedia,
  extractThreadIdFromLink,
  isMediaFilePath,
  type AnnotatedImageEvent,
  type MarkdownLocalMediaEmbed,
};

export interface PlanDocComment {
  readonly id: string;
  readonly quote: string;
  readonly at?: number;
  readonly note: string;
}

export function formatPlanCommentsPrompt(
  comments: readonly PlanDocComment[],
  editedMarkdown?: string,
): string {
  const lines = [
    editedMarkdown
      ? "Please revise the proposed plan using my inline edits and these review comments:"
      : "Please revise the proposed plan based on these review comments:",
  ];
  comments.forEach((c, idx) => {
    const quote = c.quote.trim().replace(/\s+/g, " ");
    lines.push("");
    lines.push(`${idx + 1}. On "${quote}":`);
    lines.push(`   ${c.note.trim()}`);
  });
  if (editedMarkdown) {
    lines.push("");
    lines.push("Updated plan draft:");
    lines.push("");
    lines.push(editedMarkdown.trim());
  }
  return lines.join("\n");
}

export function formatImplementPlanPrompt(editedMarkdown?: string): string {
  if (editedMarkdown && editedMarkdown.trim().length > 0) {
    return `Implement this updated plan:\n\n${editedMarkdown.trim()}`;
  }
  return "Implement the plan.";
}

const CODE_LANG_BY_EXT: Readonly<Record<string, string>> = {
  ts: "ts",
  tsx: "tsx",
  mts: "ts",
  cts: "ts",
  js: "js",
  jsx: "jsx",
  mjs: "js",
  cjs: "js",
  json: "json",
  jsonc: "json",
  luau: "lua",
  lua: "lua",
  rs: "rust",
  py: "python",
  go: "go",
  sh: "bash",
  bash: "bash",
  zsh: "bash",
  md: "markdown",
  css: "css",
  scss: "scss",
  html: "html",
  xml: "xml",
  svg: "xml",
  yaml: "yaml",
  yml: "yaml",
  toml: "toml",
  sql: "sql",
  c: "c",
  h: "c",
  cc: "cpp",
  cpp: "cpp",
  hpp: "cpp",
  java: "java",
  kt: "kotlin",
  swift: "swift",
  rb: "ruby",
  nix: "nix",
  zig: "zig",
};

function inferCodeLangFromPath(fileName: string): string | undefined {
  const base = fileName.split("/").pop() ?? fileName;
  const dot = base.lastIndexOf(".");
  if (dot <= 0 || dot === base.length - 1) return undefined;
  return CODE_LANG_BY_EXT[base.slice(dot + 1).toLowerCase()];
}

export function buildSearchCodeExcerpt(
  hits: readonly { readonly line?: number; readonly preview?: string }[],
  limit: number,
): {
  readonly text: string;
  readonly nums: number[];
  readonly marks: { readonly line: number; readonly tone: "accent" }[];
} | null {
  const byLine = new Map<number, string>();
  for (const hit of hits) {
    if (
      typeof hit.line !== "number" ||
      !Number.isInteger(hit.line) ||
      hit.line < 1 ||
      !hit.preview
    ) {
      continue;
    }
    const trimmed = hit.preview.replace(/\r?\n/g, " ").trimEnd();
    if (trimmed.length === 0) continue;
    if (!byLine.has(hit.line)) {
      byLine.set(hit.line, trimmed.length > 200 ? `${trimmed.slice(0, 199)}…` : trimmed);
      if (byLine.size >= limit) break;
    }
  }
  if (byLine.size === 0) return null;
  const sorted = [...byLine.entries()].sort((a, b) => a[0] - b[0]);
  return {
    text: sorted.map(([, lineText]) => lineText).join("\n"),
    nums: sorted.map(([lineNum]) => lineNum),
    marks: sorted.map(([lineNum]) => ({ line: lineNum, tone: "accent" as const })),
  };
}

function isInteractiveJsonValue(value: unknown): value is Json {
  if (value === null || typeof value !== "object") return false;
  try {
    const raw = JSON.stringify(value);
    return raw.length > 2 && raw.length <= 32_000;
  } catch {
    return false;
  }
}

export interface TurnItemRenderCallbacks {
  readonly authorLabel: string;
  /** `"omp"` (default) uses Tern's built-in omp chat roles (Reader/Spine/Console, Fold work, Fold thinking). */
  readonly skin?: "omp" | "message";
  /** Active thread checkout path for resolving relative paths into `file://` hrefs. */
  readonly cwd?: string | null;
  /** True when the thread belongs to a remote T3 Code host (disables local `file://` hrefs). */
  readonly isRemote?: boolean;
  /** Window clock format preference reported by Tern's `hello` reply (`session.caps.hour12`). */
  readonly hour12?: boolean;
  /** Map of T3 attachment IDs (plus `toolimg:<itemId>:<idx>` and `mdimg:<path>`) to Tern session blob IDs. */
  readonly attachmentBlobs?: ReadonlyMap<string, string>;
  /** Map of minted signed asset URLs keyed by `html:<id>`, `mcp:<id>`, `rec:<id>`. */
  readonly assetUrls?: ReadonlyMap<string, string>;
  /** Whether the connected Tern build supports native live `<web>` nodes. */
  readonly supportsWebNode?: boolean;
  /** Whether the connected Tern build supports native `<doc>` review nodes with margin comments. */
  readonly supportsDocNode?: boolean;
  /** Whether the connected Tern build supports interactive `<json>` trees. */
  readonly supportsJsonNode?: boolean;
  /** Active margin comments on `proposed_plan` `<doc>` items, keyed by `row.sourceItemId`. */
  readonly planComments?: ReadonlyMap<string, readonly PlanDocComment[]>;
  /** Edited markdown overrides for `proposed_plan` `<doc edit>` items, keyed by `row.sourceItemId`. */
  readonly planEdits?: ReadonlyMap<string, string>;
  /** Live ANSI output streams for expanded running `command_execution` items, keyed by `row.sourceItemId`. */
  readonly liveCommandOutputs?: ReadonlyMap<string, string>;
  /** On-demand bodies of expanded finished items, keyed by `row.sourceItemId`. */
  readonly itemDetails?: ReadonlyMap<string, TurnItemDetail>;
  /** Pending runtime request IDs from `projection.runtimeRequests`, ensuring active prompts never collapse as answered. */
  readonly pendingRuntimeRequestIds?: ReadonlySet<RuntimeRequestId>;
  /** When true, pending approval/question items are omitted from the transcript so the caller can pin them above the composer. */
  readonly deferPendingRequestsToDock?: boolean;
  /** When true, pending approval requests render as calm native-ACP floating dock cards above the folded composer. */
  readonly pendingInDock?: boolean;
  /** Run IDs that already emitted an explicit `compaction` item (suppresses duplicate `/compact` trigger rows). */
  readonly compactionRunIds?: ReadonlySet<RunId>;
  /** Run IDs that already emitted a `run_interrupt_result` (suppresses duplicate completed `run_interrupt_request`). */
  readonly interruptResultRunIds?: ReadonlySet<RunId>;
  /** Currently active run IDs, used to show live compacting state for `/compact` runs before completion. */
  readonly activeRunIds?: ReadonlySet<RunId>;
  /** Deferred-work cursors currently being expanded via `getThreadHistoryPage`. */
  readonly expandingDeferredCursors?: ReadonlySet<string>;
  readonly onExpandDeferredWork?: (cursor: string) => void;
  readonly collapsedOverrides: ReadonlyMap<string, boolean>;
  readonly questionDrafts: ReadonlyMap<string, Record<string, string | readonly string[]>>;
  readonly questionSteps?: ReadonlyMap<RuntimeRequestId, number>;
  /** Current composer draft text — used as the integrated custom answer input for active questions. */
  readonly composerDraftText?: string;
  /** Clears the composer draft after consuming it as a custom question answer. */
  readonly onConsumeComposerDraft?: () => void;
  readonly secretDrafts?: ReadonlyMap<string, Record<string, string>>;
  readonly onToggleCollapse: (itemId: string, collapsed: boolean) => void;
  readonly onApprovalDecision: (
    requestId: RuntimeRequestId,
    decision: ProviderApprovalDecision,
  ) => void;
  readonly onQuestionChange: (
    requestId: RuntimeRequestId,
    questionId: string,
    value: string | readonly string[],
  ) => void;
  readonly onQuestionStep?: (requestId: RuntimeRequestId, nextStep: number) => void;
  readonly onQuestionSubmit: (
    requestId: RuntimeRequestId,
    answers: ProviderUserInputAnswers,
  ) => void;
  readonly onQuestionDismiss?: (requestId: RuntimeRequestId) => void;
  /** Current thread interaction mode (tracked for cache invalidation of `proposed_plan` closures). */
  readonly interactionMode?: ProviderInteractionMode;
  /** Whether the current thread has an active run (tracked for cache invalidation of `proposed_plan` closures). */
  readonly running?: boolean;
  /** Active primary waiting-card ID so only the first waiting card displays Ctrl+1..9 keycaps. */
  readonly primaryPendingAskId?: string | null;
  /** ID of the very last live streaming item so earlier items never re-flow with `stream={true}`. */
  readonly lastLiveItemId?: string | null;
  /** Map from a runId to the immediately preceding runId in the thread (for Edit & Rewind on user cards). */
  readonly previousRunIdByRun?: ReadonlyMap<RunId, RunId>;
  /** Optional `omp.turn.usage` footer embedded inside the final `omp.assistant` reply of a completed run. */
  readonly turnFooterNode?: JSX.Element | null;
  readonly onEditUserPrompt?: (text: string, prevRunId?: RunId) => void;
  readonly onOpenSecretSheet?: (turnItemId: TurnItemId) => void;
  readonly onSecretDraftChange?: (turnItemId: TurnItemId, fieldKey: string, value: string) => void;
  readonly onAnswerSecretRequest?: (
    turnItemId: TurnItemId,
    answer: SecretRequestAnswerPayload,
  ) => void;
  readonly onAnswerFeedbackRequest?: (turnItemId: TurnItemId, answer: "send" | "decline") => void;
  readonly onHandoffDecision?: (
    turnItemId: TurnItemId,
    action: "start" | "cancel",
    environmentId?: string | null,
    projectId?: string | null,
  ) => void;
  readonly onLinkDecision?: (
    turnItemId: TurnItemId,
    action: "use-existing" | "decline",
    environmentId?: string | null,
  ) => void;
  readonly onOpenSubagentThread: (childThreadId: ThreadId) => void;
  readonly onOpenRemoteSubagent?: (
    remote: import("../../t3/contracts.ts").OrchestrationV2RemoteTaskChild,
  ) => void;
  readonly onOpenFile?: (
    filePath: string,
    options?: { readonly line?: number; readonly placement?: TernBlockPlacement },
  ) => void;
  readonly onOpenUrl?: (url: string, how?: "beside" | "below" | "over" | "pip") => void;
  readonly onOpenShell?: () => void;
  readonly onOpenThreadLink?: (threadId: ThreadId) => void;
  readonly onAnnotatedImage?: (event: AnnotatedImageEvent) => void;
  readonly onImplementPlan?: (markdown: string, edited?: boolean) => void;
  readonly onSavePlan?: (markdown: string) => void;
  readonly onPlanEdit?: (
    sourceItemId: string,
    nextMarkdown: string,
    originalMarkdown: string,
  ) => void;
  readonly onPlanResetEdit?: (sourceItemId: string) => void;
  readonly onPlanEditingChange?: (sourceItemId: string, editing: boolean) => void;
  readonly onPlanComment?: (sourceItemId: string, event: CommentEvent) => void;
  readonly onPlanUncomment?: (sourceItemId: string, event: UncommentEvent) => void;
  readonly onSendPlanComments?: (
    sourceItemId: string,
    markdown: string,
    comments: readonly PlanDocComment[],
    edited?: boolean,
  ) => void;
  readonly onOpenCheckpointDiffs?: (tab: "thread" | "checkpoints") => void;
  readonly onCopyText?: (text: string) => void;
  readonly onQuoteText?: (text: string) => void;
  readonly onAskAbout?: (promptText: string) => void;
  readonly onForkFromRun?: (runId: RunId) => void;
}

export type CompactionTriggerKind = "beforeCacheExpires" | "onReturn" | "manual";

export function detectCompactionTriggerUserMessage(
  item: Extract<OrchestrationV2TurnItem, { readonly type: "user_message" }>,
): CompactionTriggerKind | null {
  if (item.idleCompaction === "beforeCacheExpires") return "beforeCacheExpires";
  if (item.idleCompaction === "onReturn") return "onReturn";
  const trimmed = item.text.trim();
  if (trimmed === "/compact" || trimmed.startsWith("/compact ")) return "manual";
  return null;
}

export function isRuntimeRequestTurnItemPending(
  item: { readonly status: string; readonly requestId: RuntimeRequestId },
  pendingRuntimeRequestIds?: ReadonlySet<RuntimeRequestId>,
): boolean {
  return (
    item.status === "pending" ||
    item.status === "running" ||
    item.status === "waiting" ||
    pendingRuntimeRequestIds?.has(item.requestId) === true
  );
}

export function isSecretRequestTurnItemPending(item: OrchestrationV2TurnItem): boolean {
  return item.type === "secret_request" && item.secretStatus === "pending";
}

function mapToolStatus(status: string): Status {
  switch (status) {
    case "pending":
      return "pending";
    case "running":
    case "in_progress":
    case "waiting":
      return "running";
    case "completed":
      return "done";
    case "failed":
    case "error":
      return "error";
    case "cancelled":
    case "interrupted":
      return "cancelled";
    default:
      return "done";
  }
}

function mapAgentStatus(status: string): AgentStatus {
  switch (status) {
    case "pending":
      return "pending";
    case "running":
    case "in_progress":
    case "waiting":
      return "running";
    case "completed":
      return "done";
    case "failed":
    case "error":
      return "failed";
    case "cancelled":
    case "interrupted":
      return "aborted";
    default:
      return "done";
  }
}

function computeToolTiming(item: {
  readonly status?: string;
  readonly startedAt?: unknown;
  readonly completedAt?: unknown;
  readonly updatedAt?: unknown;
}): { readonly age?: number; readonly took?: number; readonly at?: number } {
  const startMs = toEpochMs(item.startedAt);
  if (startMs === null) return {};
  const status = mapToolStatus(item.status ?? "done");
  if (status === "running" || status === "pending") {
    return { age: Math.max(0, Date.now() - startMs), at: startMs };
  }
  const endMs = toEpochMs(item.completedAt ?? item.updatedAt);
  if (endMs === null || endMs < startMs) return { at: startMs };
  return { took: Math.max(0, endMs - startMs), at: startMs };
}

function formatShortTime(value: unknown, hour12?: boolean): string | undefined {
  const ms = toEpochMs(value);
  if (ms === null) return undefined;
  return new Date(ms).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    ...(hour12 !== undefined ? { hour12 } : {}),
  });
}

function truncateText(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  return `${text.slice(0, maxChars)}\n… (${text.length - maxChars} chars truncated)`;
}

function formatJsonPreview(value: unknown): string {
  if (value === undefined || value === null) return "";
  if (typeof value === "string") return truncateText(value, 3000);
  try {
    return truncateText(JSON.stringify(value, null, 2), 3000);
  } catch {
    return String(value);
  }
}

export function renderProjectedTurnItem(
  row: OrchestrationV2ProjectedTurnItem,
  cb: TurnItemRenderCallbacks,
): JSX.Element | null {
  const item = row.item as OrchestrationV2TurnItem & { readonly type: string };
  if (turnItemIsWithdrawnReply(item)) {
    return null;
  }

  const key = `ti_${row.sourceItemId}`;
  const time = formatShortTime(item.startedAt ?? item.updatedAt, cb.hour12);
  const useOmp = (cb.skin ?? "omp") === "omp";

  if (item.deferredWork && item.deferredWork.cursor && item.deferredWork.itemCount > 0) {
    const dw = item.deferredWork;
    const expanding = cb.expandingDeferredCursors?.has(dw.cursor) === true;
    const noun = dw.deferredTurn ? "folded turn" : "folded step";
    const countLabel = `${dw.itemCount} ${noun}${dw.itemCount === 1 ? "" : "s"}`;
    return (
      <rule
        key={key}
        variant="line"
        icon="layers"
        label={countLabel}
        time={time}
        end={
          cb.onExpandDeferredWork ? (
            <button
              key="dw_exp"
              size="sm"
              variant="quiet"
              icon="chev"
              disabled={expanding ? "Expanding folded steps…" : undefined}
              onClick={() => cb.onExpandDeferredWork?.(dw.cursor)}
            >
              {expanding ? "Loading…" : "Expand"}
            </button>
          ) : undefined
        }
      />
    );
  }

  switch (item.type) {
    case "user_message": {
      const compactTrigger = detectCompactionTriggerUserMessage(item);
      if (compactTrigger !== null) {
        if (item.runId && cb.compactionRunIds?.has(item.runId)) {
          return null;
        }
        const isLive =
          item.status === "running" ||
          item.status === "pending" ||
          Boolean(item.runId && cb.activeRunIds?.has(item.runId));
        if (isLive) {
          const timing = computeToolTiming(item);
          const title =
            compactTrigger === "beforeCacheExpires"
              ? "Compacting before the cache expires…"
              : compactTrigger === "onReturn"
                ? "Compacting context…"
                : "Compacting context…";
          return (
            <tool
              key={key}
              name="compaction"
              title={title}
              status="running"
              age={timing.age}
              frame="inline"
            />
          );
        }
        const doneLabel =
          compactTrigger === "beforeCacheExpires"
            ? "Auto-compacted before cache expiry"
            : compactTrigger === "onReturn"
              ? "Context compacted before sending"
              : "Context compacted";
        return <rule key={key} variant="line" icon="compaction" label={doneLabel} time={time} />;
      }

      const attachments = item.attachments ?? [];
      const renderedAttachments = renderMessageAttachments(
        attachments,
        cb.attachmentBlobs,
        cb.onAnnotatedImage,
      );
      const userMenuEntries =
        item.text.length > 0 &&
        (cb.onCopyText || cb.onQuoteText || (cb.onForkFromRun && item.runId))
          ? [
              ...(cb.onCopyText
                ? [
                    { id: "copy-msg", label: "Copy message", icon: "copy" as const },
                    { id: "copy", hidden: true },
                  ]
                : []),
              ...(cb.onEditUserPrompt && item.text.length > 0
                ? [{ id: "edit-msg", label: "Edit & rewind", icon: "pencil" as const }]
                : []),
              ...(cb.onQuoteText
                ? [{ id: "quote-msg", label: "Quote into composer", icon: "message" as const }]
                : []),
              ...(cb.onForkFromRun && item.runId
                ? [
                    "-" as const,
                    { id: "fork-here", label: "Fork thread from here", icon: "branch" as const },
                  ]
                : []),
            ]
          : undefined;
      const userMenu = userMenuEntries
        ? { menu: userMenuEntries, hold: userMenuEntries }
        : undefined;
      const prevRunForUser = item.runId ? cb.previousRunIdByRun?.get(item.runId) : undefined;
      const userActionHandlers = userMenu
        ? {
            "copy-msg": () => cb.onCopyText?.(item.text),
            "edit-msg": () => cb.onEditUserPrompt?.(displayText, prevRunForUser),
            "quote-msg": () => cb.onQuoteText?.(item.text),
            ...(item.runId ? { "fork-here": () => cb.onForkFromRun?.(item.runId!) } : {}),
          }
        : undefined;
      const scheduledPrefixMatch = /^\[Triggered by schedule task:\s*([^\r\n\]]+)\]\r?\n\r?\n/.exec(
        item.text,
      );
      const displayText = scheduledPrefixMatch
        ? item.text.slice(scheduledPrefixMatch[0].length)
        : item.text;
      const scheduledLabel = scheduledPrefixMatch?.[1]?.trim();

      const attributionRule: JSX.Element | null =
        item.scheduledTaskId || scheduledLabel ? (
          <rule
            key="attr_sched"
            variant="line"
            icon="clock"
            label={
              scheduledLabel
                ? ([
                    "Scheduled task",
                    { t: ` · ${scheduledLabel}`, s: ["muted"] },
                  ] as unknown as string)
                : "Scheduled task"
            }
            time={time}
          />
        ) : item.linkedSender ? (
          <rule
            key="attr_link"
            variant="line"
            icon="server"
            label={
              [
                "From remote thread",
                { t: ` · ${truncateText(item.linkedSender.title, 72)}`, s: ["muted"] },
              ] as unknown as string
            }
            time={time}
          />
        ) : item.senderThreadId ? (
          <rule
            key="attr_sender"
            variant="line"
            icon="message"
            label="From another thread"
            time={time}
            end={
              cb.onOpenThreadLink ? (
                <button
                  key="open_sender"
                  size="sm"
                  variant="quiet"
                  icon="open"
                  onClick={() => cb.onOpenThreadLink?.(item.senderThreadId!)}
                >
                  Open sender
                </button>
              ) : undefined
            }
          />
        ) : item.workflowScript ? (
          <rule key="attr_wf" variant="line" icon="play" label="Workflow step" time={time} />
        ) : null;

      const modelSwitchRule =
        item.modelSwitch?.to?.model &&
        item.modelSwitch.from?.model &&
        item.modelSwitch.from.model !== item.modelSwitch.to.model ? (
          <rule
            key="msw"
            variant="line"
            icon="sparkles"
            label={
              [
                "Switched model",
                {
                  t: ` · ${item.modelSwitch.from.model} → ${item.modelSwitch.to.model}`,
                  s: ["muted"],
                },
              ] as unknown as string
            }
            time={time}
          />
        ) : null;
      const freshContextRule = item.freshContext ? (
        <rule key="fctx" variant="line" icon="sparkles" label="Fresh context" time={time} />
      ) : null;
      const hasLeadingRule = Boolean(attributionRule || modelSwitchRule || freshContextRule);
      const hasUserTools = Boolean(
        (cb.onCopyText || cb.onEditUserPrompt) && displayText.length > 0,
      );
      const userToolsRow = hasUserTools ? (
        <row key="tools" role="omp.user.tools" gap="xs" align="center">
          {cb.onCopyText ? (
            <icon
              key="copy"
              role="omp.user.tool"
              name="copy"
              title="Copy message"
              aria="Copy message"
              actions={{ click: "copy-message" }}
              onClick={() => cb.onCopyText?.(displayText)}
            />
          ) : null}
          {cb.onEditUserPrompt ? (
            <icon
              key="edit"
              role="omp.user.tool"
              name="pencil"
              title="Edit & rewind to this prompt"
              aria="Edit & rewind to this prompt"
              actions={{ click: "edit-message" }}
              onClick={() => cb.onEditUserPrompt?.(displayText, prevRunForUser)}
            />
          ) : null}
          {time ? (
            <text key="dot" tone="muted">
              ·
            </text>
          ) : null}
          {time ? (
            <text key="time" role="omp.user.time" tone="muted">
              {time}
            </text>
          ) : null}
        </row>
      ) : null;

      const cardNode = useOmp ? (
        withTspProps(
          <card
            key={hasLeadingRule ? "umsg" : key}
            role="omp.user"
            tone="user"
            actions={userMenu}
            onAction={userActionHandlers}
          >
            {userToolsRow}
            {displayText.length > 0
              ? renderLinkedMd({
                  key: "md",
                  text: displayText,
                  cwd: cb.cwd,
                  isRemote: cb.isRemote,
                  onOpenThreadLink: cb.onOpenThreadLink,
                })
              : null}
            {renderedAttachments}
          </card>,
          { chatPart: "prompt" },
        )
      ) : (
        <message
          key={hasLeadingRule ? "umsg" : key}
          variant="auto"
          side="end"
          author="You"
          time={time}
        >
          {displayText.length > 0
            ? renderLinkedMd({
                key: "md",
                text: displayText,
                cwd: cb.cwd,
                isRemote: cb.isRemote,
                onOpenThreadLink: cb.onOpenThreadLink,
              })
            : null}
          {renderedAttachments}
        </message>
      );
      if (hasLeadingRule) {
        return (
          <col key={key} gap="xs">
            {attributionRule}
            {modelSwitchRule}
            {freshContextRule}
            {cardNode}
          </col>
        );
      }
      return cardNode;
    }

    case "assistant_message": {
      const renderedAttachments = renderMessageAttachments(
        item.attachments ?? [],
        cb.attachmentBlobs,
        cb.onAnnotatedImage,
      );
      const isLiveStream = Boolean(
        item.streaming && (!cb.lastLiveItemId || cb.lastLiveItemId === row.sourceItemId),
      );
      const { markdown: displayMarkdown, mediaNode: renderedMdMedia } = isLiveStream
        ? { markdown: item.text, mediaNode: null }
        : splitMarkdownLocalMedia(item.text, cb);
      const mdEl =
        displayMarkdown.length > 0 || isLiveStream || !renderedMdMedia
          ? renderLinkedMd({
              key: "md",
              text: displayMarkdown.length > 0 ? displayMarkdown : isLiveStream ? "…" : "",
              stream: isLiveStream,
              cwd: cb.cwd,
              isRemote: cb.isRemote,
              onOpenThreadLink: cb.onOpenThreadLink,
            })
          : null;
      const asstMenuEntries =
        !item.streaming &&
        item.text.length > 0 &&
        (cb.onCopyText || cb.onQuoteText || (cb.onForkFromRun && item.runId))
          ? [
              ...(cb.onCopyText
                ? [
                    { id: "copy-msg", label: "Copy Markdown", icon: "copy" as const },
                    { id: "copy", hidden: true },
                  ]
                : []),
              ...(cb.onQuoteText
                ? [{ id: "quote-msg", label: "Quote into composer", icon: "message" as const }]
                : []),
              ...(cb.onForkFromRun && item.runId
                ? [
                    "-" as const,
                    { id: "fork-here", label: "Fork thread from here", icon: "branch" as const },
                  ]
                : []),
            ]
          : undefined;
      const asstMenu = asstMenuEntries
        ? { menu: asstMenuEntries, hold: asstMenuEntries }
        : undefined;
      const asstActionHandlers = asstMenu
        ? {
            "copy-msg": () => cb.onCopyText?.(item.text),
            "quote-msg": () => cb.onQuoteText?.(item.text),
            ...(item.runId ? { "fork-here": () => cb.onForkFromRun?.(item.runId!) } : {}),
          }
        : undefined;
      if (useOmp) {
        return withTspProps(
          <col key={key} role="omp.assistant" actions={asstMenu} onAction={asstActionHandlers}>
            {mdEl}
            {renderedMdMedia}
            {renderedAttachments}
            {cb.turnFooterNode ?? null}
          </col>,
          { chatPart: "reply" },
        );
      }
      return (
        <message
          key={key}
          variant="auto"
          side="start"
          author={cb.authorLabel}
          time={time}
          pending={item.streaming}
          status={item.streaming ? "Streaming…" : undefined}
        >
          {mdEl}
          {renderedMdMedia}
          {renderedAttachments}
        </message>
      );
    }

    case "reasoning": {
      if (item.text.trim().length === 0 && !item.streaming) return null;
      const isLiveThought = Boolean(
        item.streaming && (!cb.lastLiveItemId || cb.lastLiveItemId === row.sourceItemId),
      );
      const defaultCollapsed = !isLiveThought;
      const collapsed = cb.collapsedOverrides.get(key) ?? defaultCollapsed;
      const timing = computeToolTiming(item);
      const finishedLabel =
        timing.took !== undefined && timing.took >= 1000
          ? `Thought for ${Math.round(timing.took / 1000)}s`
          : "Thought";
      if (useOmp) {
        return withTspProps(
          <col key={key} role="omp.assistant">
            {withTspProps(
              <section
                key="thought"
                role={isLiveThought ? "omp.thinking.live" : "omp.thinking"}
                head={
                  isLiveThought ? (
                    <row key="head" gap="sm" align="center">
                      <spinner key="spin" role="omp.thinking.spin" style="starburst" />
                      <text key="lbl" tone="muted">
                        Thinking…
                      </text>
                      {timing.age !== undefined ? (
                        <elapsed key="age" age={timing.age} format="short" />
                      ) : null}
                    </row>
                  ) : (
                    finishedLabel
                  )
                }
                collapsible
                collapsed={collapsed}
                onToggle={(ev) => cb.onToggleCollapse(key, ev.collapsed ?? !collapsed)}
              >
                {item.text.trim().length > 0 ? (
                  <md
                    key="md"
                    icons
                    stream={isLiveThought}
                    cwd={!cb.isRemote && cb.cwd ? cb.cwd : undefined}
                    run={cb.isRemote ? false : undefined}
                  >
                    {item.text}
                  </md>
                ) : null}
              </section>,
              {
                chatPart: "thought",
                ...(isLiveThought ? { live: true } : {}),
                ...(timing.took !== undefined && timing.took > 0 ? { took: timing.took } : {}),
                ...(timing.at !== undefined ? { at: timing.at } : {}),
              },
            )}
          </col>,
          {
            chatPart: "reply",
            ...(timing.at !== undefined ? { at: timing.at } : {}),
            ...(timing.took !== undefined && timing.took > 0 ? { took: timing.took } : {}),
          },
        );
      }
      return (
        <trace
          key={key}
          variant="card"
          title={isLiveThought ? "Thinking…" : finishedLabel}
          status={isLiveThought ? "running" : "done"}
          open={!collapsed}
          onToggle={(ev) => cb.onToggleCollapse(key, ev.open === false)}
        >
          {item.text.trim().length > 0 ? (
            <md key="md" stream={isLiveThought}>
              {item.text}
            </md>
          ) : null}
        </trace>
      );
    }

    case "command_execution": {
      const rawStatus = mapToolStatus(item.status);
      const isRunning = rawStatus === "running" || rawStatus === "pending";
      const status: Status =
        !isRunning && rawStatus === "done" && commandIndicatesFailure(item) ? "error" : rawStatus;
      const rawCmd = (item.command ?? item.input ?? "").trim();
      const desc = item.description?.trim() ?? "";
      const isMultiline = rawCmd.includes("\n");
      const isLongCmd = isMultiline || rawCmd.length > 72;
      const showCmdInline =
        rawCmd.length > 0 && !isLongCmd && (desc.length === 0 || desc.length + rawCmd.length <= 84);
      const headerTarget =
        rawCmd.length === 0
          ? undefined
          : showCmdInline
            ? rawCmd
            : desc.length > 0
              ? undefined
              : compactSingleLineTarget(rawCmd, 72);
      const showCmdInBody = rawCmd.length > 0 && !showCmdInline;
      const liveOut = cb.liveCommandOutputs?.get(row.sourceItemId);
      const detail = cb.itemDetails?.get(row.sourceItemId);
      const rawOutput =
        liveOut && liveOut.length > 0 ? liveOut : (withFetchedBody(item, detail).output ?? "");
      const output = rawOutput.length > 0 ? truncateText(rawOutput, 12_000) : "";
      const parsedTrace =
        status === "error" && rawOutput.length > 0 ? parseStacktrace(rawOutput) : null;
      const hasBody =
        showCmdInBody || output.length > 0 || parsedTrace !== null || item.outputOmitted === true;
      // Tern opens a row with a preview by itself and sends no toggle, so a withheld body would never
      // be fetched: leave the preview out until there is output to clamp.
      const preview =
        item.outputOmitted && output.length === 0 ? undefined : { tail: isRunning ? 10 : 6 };
      // Keep running commands with no output yet to one crisp header line; auto-expand once output streams in.
      const defaultCollapsed = !(isRunning && output.length > 0);
      const collapsed = cb.collapsedOverrides.get(key) ?? defaultCollapsed;
      const timing = computeToolTiming(item);
      const menuItems = [
        ...(rawCmd.length > 0 && cb.onCopyText
          ? [{ id: "copy", label: "Copy command", icon: "copy" as const }]
          : []),
        ...(cb.onOpenShell
          ? [{ id: "open-shell", label: "Open worktree shell", icon: "terminal" as const }]
          : []),
      ];
      return withTspProps(
        <tool
          key={key}
          role="omp.tool.bash"
          name="bash"
          title={desc || "Bash"}
          target={headerTarget}
          targetKind={headerTarget ? "command" : undefined}
          exit={item.exitCode}
          status={status}
          age={timing.age}
          took={timing.took}
          collapsible={hasBody}
          collapsed={collapsed}
          preview={preview}
          actions={menuItems.length > 0 ? { menu: menuItems, hold: menuItems } : undefined}
          onAction={
            menuItems.length > 0
              ? {
                  ...(rawCmd.length > 0 && cb.onCopyText
                    ? { copy: () => cb.onCopyText?.(rawCmd) }
                    : {}),
                  ...(cb.onOpenShell ? { "open-shell": () => cb.onOpenShell?.() } : {}),
                }
              : undefined
          }
          onToggle={(ev) => cb.onToggleCollapse(key, ev.collapsed ?? !collapsed)}
        >
          {showCmdInBody ? (
            <code key="input" role="omp.tool.bash.command" lang="bash">
              {truncateText(rawCmd, 4000)}
            </code>
          ) : null}
          {parsedTrace ? (
            <stacktrace
              key="st"
              variant="frames"
              error={{
                ...(parsedTrace.type ? { type: parsedTrace.type } : {}),
                message: parsedTrace.message,
              }}
              frames={parsedTrace.frames}
              onActivate={(ev) => {
                const frame = parsedTrace.frames[Number(ev.item)];
                if (frame?.file) {
                  cb.onOpenFile?.(frame.file, { line: frame.line, placement: "default" });
                }
              }}
            />
          ) : null}
          {output.length > 0 ? (
            <ansi
              key="output"
              role="omp.tool.bash.output"
              follow={isRunning}
              preview={{ lines: 10 }}
            >
              {output}
            </ansi>
          ) : (
            renderItemDetailNotice(detail, "output")
          )}
        </tool>,
        {
          lang: "bash",
          ...(showCmdInline ? { command: rawCmd } : {}),
          ...(timing.at !== undefined ? { at: timing.at } : {}),
        },
      );
    }

    case "file_change": {
      const status = mapToolStatus(item.status);
      const collapsed = cb.collapsedOverrides.get(key) ?? true;
      const statParts: string[] = [];
      if (item.additions !== undefined && item.additions > 0) statParts.push(`+${item.additions}`);
      if (item.deletions !== undefined && item.deletions > 0) statParts.push(`−${item.deletions}`);
      // Single "+N −M" token matches Tern's fold.rs Stat parser for the hoverable + / − review drawer
      const meta = statParts.length > 0 ? [statParts.join(" ")] : undefined;
      const verb =
        item.operation === "create"
          ? "Create"
          : item.operation === "delete"
            ? "Delete"
            : item.operation === "move"
              ? "Move"
              : "Edit";
      const fileHref = cb.isRemote ? undefined : toFileHref(item.fileName, cb.cwd);
      const canOpen = Boolean(cb.onOpenFile) && item.operation !== "delete";
      const timing = computeToolTiming(item);
      const fileChangeMenuEntries = canOpen
        ? [
            { id: "open-file", label: "Open in File block", icon: "file" as const },
            { id: "preview-file", label: "Preview beside chat", icon: "eye" as const },
            { id: "open-file-split", label: "Open in new split", icon: "split" as const },
            { id: "open-file-tab", label: "Open in new tab", icon: "tabs-h" as const },
            ...(cb.onAskAbout
              ? [
                  "-" as const,
                  { id: "ask-file", label: "Ask agent about file", icon: "message" as const },
                ]
              : []),
            "-" as const,
            { id: "copy", label: "Copy path", icon: "copy" as const },
          ]
        : undefined;
      const detail = cb.itemDetails?.get(row.sourceItemId);
      const { diffStr, newStr } = withFetchedBody(item, detail);
      const isDiffStreaming = status === "running" || status === "pending";
      return withTspProps(
        <tool
          key={key}
          role={item.operation === "create" ? "omp.tool.write" : "omp.tool.edit"}
          name={item.operation === "create" ? "write" : "edit"}
          title={verb}
          target={item.fileName}
          targetKind="path"
          href={fileHref}
          meta={meta}
          status={status}
          age={timing.age}
          took={timing.took}
          collapsible
          collapsed={collapsed}
          tools={
            canOpen
              ? [
                  { id: "open-file", label: "Open" },
                  { id: "preview-file", label: "Preview" },
                  ...(cb.onAskAbout ? [{ id: "ask-file", label: "Ask agent" }] : []),
                ]
              : cb.onAskAbout
                ? [{ id: "ask-file", label: "Ask agent" }]
                : undefined
          }
          actions={
            fileChangeMenuEntries
              ? { menu: fileChangeMenuEntries, hold: fileChangeMenuEntries }
              : undefined
          }
          onAction={
            canOpen || cb.onAskAbout
              ? {
                  ...(canOpen
                    ? {
                        "open-file": () => cb.onOpenFile?.(item.fileName, { placement: "default" }),
                        "preview-file": () =>
                          cb.onOpenFile?.(item.fileName, { placement: "preview" }),
                        "open-file-split": () =>
                          cb.onOpenFile?.(item.fileName, { placement: "beside" }),
                        "open-file-tab": () => cb.onOpenFile?.(item.fileName, { placement: "tab" }),
                      }
                    : {}),
                  ...(cb.onAskAbout
                    ? {
                        "ask-file": () => cb.onAskAbout?.(`Regarding @${item.fileName} — `),
                      }
                    : {}),
                  ...(cb.onCopyText ? { copy: () => cb.onCopyText?.(item.fileName) } : {}),
                }
              : undefined
          }
          onToggle={(ev) => cb.onToggleCollapse(key, ev.collapsed ?? !collapsed)}
        >
          {!cb.isRemote && item.operation !== "delete" && isMediaFilePath(item.fileName) ? (
            <media key="media" path={item.fileName} />
          ) : diffStr ? (
            <diff
              key="diff"
              path={item.fileName}
              mode="auto"
              stream={isDiffStreaming}
              text={truncateText(diffStr, 8000)}
            />
          ) : newStr ? (
            <code key="code" path={item.fileName}>
              {truncateText(newStr, 4000)}
            </code>
          ) : (
            renderItemDetailNotice(detail, "diff")
          )}
        </tool>,
        timing.at !== undefined ? { at: timing.at } : {},
      );
    }

    case "file_read": {
      const lineRange =
        item.startLine !== undefined
          ? item.endLine !== undefined
            ? `L${item.startLine}-${item.endLine}`
            : `L${item.startLine}`
          : undefined;
      const canOpen = Boolean(cb.onOpenFile && item.fileName);
      const href = !cb.isRemote ? toFileHref(item.fileName, cb.cwd, item.startLine) : undefined;
      const timing = computeToolTiming(item);
      const isImageRead = !cb.isRemote && isMediaFilePath(item.fileName);
      const hasBody = isImageRead || Boolean(item.content && item.content.length > 0);
      const collapsed = cb.collapsedOverrides.get(key) ?? true;
      return withTspProps(
        <tool
          key={key}
          role="omp.tool.read"
          name="read"
          title="Read"
          target={item.fileName}
          targetKind="path"
          href={href}
          meta={lineRange ? [lineRange] : undefined}
          status={mapToolStatus(item.status)}
          age={timing.age}
          took={timing.took}
          frame={hasBody ? "card" : "inline"}
          collapsible={hasBody}
          collapsed={collapsed}
          tools={canOpen ? [{ id: "open-file", label: "Open" }] : undefined}
          onAction={
            canOpen
              ? {
                  "open-file": () =>
                    cb.onOpenFile?.(item.fileName, {
                      line: item.startLine,
                      placement: "default",
                    }),
                }
              : undefined
          }
          onToggle={(ev) => cb.onToggleCollapse(key, ev.collapsed ?? !collapsed)}
        >
          {isImageRead ? (
            <media key="media" role="omp.tool.read.image" path={item.fileName} />
          ) : item.content && item.content.length > 0 ? (
            <code key="code" path={item.fileName} numbers start={item.startLine ?? 1}>
              {truncateText(item.content, 4000)}
            </code>
          ) : null}
        </tool>,
        timing.at !== undefined ? { at: timing.at } : {},
      );
    }

    case "file_search": {
      const results = item.results ?? [];
      const count = results.length;
      const collapsed = cb.collapsedOverrides.get(key) ?? true;
      const target = compactSingleLineTarget(item.pattern ?? item.query ?? item.path, 72);
      const timing = computeToolTiming(item);
      const byFile = new Map<string, { line?: number; preview?: string }[]>();
      for (const m of results) {
        const list = byFile.get(m.fileName);
        if (list) list.push({ line: m.line, preview: m.preview });
        else byFile.set(m.fileName, [{ line: m.line, preview: m.preview }]);
      }
      const fileEntries = [...byFile.entries()];
      const shownFiles = collapsed ? fileEntries.slice(0, 2) : fileEntries.slice(0, 20);
      const metaLabel =
        count > 0
          ? `${count} match${count === 1 ? "" : "es"} · ${fileEntries.length} file${fileEntries.length === 1 ? "" : "s"}`
          : undefined;
      return withTspProps(
        <tool
          key={key}
          role="omp.tool.grep"
          name="grep"
          title="Grep"
          target={target}
          targetKind={target ? "pattern" : undefined}
          meta={metaLabel ? [metaLabel] : undefined}
          status={mapToolStatus(item.status)}
          age={timing.age}
          took={timing.took}
          frame={count > 0 ? "card" : "inline"}
          collapsible={count > 0}
          collapsed={collapsed}
          preview={count > 0 ? { lines: 12 } : undefined}
          onToggle={(ev) => cb.onToggleCollapse(key, ev.collapsed ?? !collapsed)}
        >
          {count > 0 ? (
            <col key="files" role="omp.tool.files" gap="xs">
              {shownFiles.map(([fileName, hits], idx) => {
                const firstLine = hits[0]?.line;
                const href = cb.isRemote ? undefined : toFileHref(fileName, cb.cwd, firstLine);
                return (
                  <col key={`fg_${idx}`} role="omp.tool.search.file" gap="none">
                    <row
                      key="fh"
                      role="omp.tool.file"
                      gap="xs"
                      align="center"
                      href={href}
                      onClick={() =>
                        cb.onOpenFile?.(fileName, { line: firstLine, placement: "default" })
                      }
                    >
                      <icon key="ic" name="file" tone="muted" />
                      <text key="fn" truncate="middle" grow={1}>
                        {fileName}
                      </text>
                      <badge key="cnt" tone="muted">
                        {String(hits.length)}
                      </badge>
                    </row>
                    {(() => {
                      const limit = collapsed ? 2 : 5;
                      const excerpt = buildSearchCodeExcerpt(hits, limit);
                      if (excerpt) {
                        return (
                          <code
                            key="hits"
                            lang={inferCodeLangFromPath(fileName)}
                            nums={excerpt.nums}
                            marks={excerpt.marks}
                          >
                            {excerpt.text}
                          </code>
                        );
                      }
                      return hits.slice(0, limit).map((hit, hIdx) =>
                        hit.preview ? (
                          <text key={`p_${hIdx}`} tone="muted" truncate="end">
                            {hit.line
                              ? `  ${hit.line}: ${hit.preview.trim()}`
                              : `  ${hit.preview.trim()}`}
                          </text>
                        ) : null,
                      );
                    })()}
                  </col>
                );
              })}
              {fileEntries.length > shownFiles.length ? (
                <text key="more" tone="muted">
                  {`… ${fileEntries.length - shownFiles.length} more file${fileEntries.length - shownFiles.length === 1 ? "" : "s"}`}
                </text>
              ) : null}
            </col>
          ) : null}
        </tool>,
        timing.at !== undefined ? { at: timing.at } : {},
      );
    }

    case "web_search": {
      const rawQuery = item.query ?? item.queries?.join(", ") ?? item.patterns?.join(", ") ?? "";
      const query = compactSingleLineTarget(rawQuery, 72);
      const results = item.results ?? [];
      const count = results.length;
      const collapsed = cb.collapsedOverrides.get(key) ?? true;
      const timing = computeToolTiming(item);
      return withTspProps(
        <tool
          key={key}
          role="omp.tool.web_search"
          name="web"
          title="Web search"
          target={query}
          targetKind={query ? "query" : undefined}
          meta={count > 0 ? [`${count} result${count === 1 ? "" : "s"}`] : undefined}
          status={mapToolStatus(item.status)}
          age={timing.age}
          took={timing.took}
          frame={count > 0 ? "card" : "inline"}
          collapsible={count > 0}
          collapsed={collapsed}
          onToggle={(ev) => cb.onToggleCollapse(key, ev.collapsed ?? !collapsed)}
        >
          {count > 0 ? (
            <col key="ws_res" gap="xs">
              {results.slice(0, 12).map((res, idx) => {
                const safeHref =
                  res.url && /^https?:\/\//i.test(res.url.trim()) ? res.url.trim() : undefined;
                const cleanTitle =
                  compactSingleLineTarget(res.title ?? res.url ?? "Result", 84) ?? "Result";
                const cleanSnippet = compactSingleLineTarget(res.snippet, 180);
                if (safeHref) {
                  return (
                    <text
                      key={`wr_${idx}`}
                      cite="pill"
                      spans={[
                        { t: `${idx + 1}. `, s: "muted" },
                        {
                          t: cleanTitle,
                          href: safeHref,
                          cite: {
                            href: safeHref,
                            title: cleanTitle,
                            n: idx + 1,
                            ...(cleanSnippet ? { snippet: cleanSnippet } : {}),
                          },
                        },
                      ]}
                    />
                  );
                }
                return (
                  <row key={`wr_${idx}`} role="omp.tool.source" gap="xs" align="center">
                    <badge key="n" tone="muted">
                      {String(idx + 1)}
                    </badge>
                    <text key="t" truncate="end" grow={1}>
                      {cleanTitle}
                    </text>
                  </row>
                );
              })}
            </col>
          ) : null}
        </tool>,
        timing.at !== undefined ? { at: timing.at } : {},
      );
    }

    case "dynamic_tool":
      return renderDynamicToolItem(item, {
        key,
        time,
        useOmp,
        cb,
        detail: cb.itemDetails?.get(row.sourceItemId),
        mapToolStatus,
        computeToolTiming,
        formatJsonPreview,
        isInteractiveJsonValue,
      });

    case "checkpoint": {
      const fileCount = item.filesTotal?.count ?? item.files.length;
      const label =
        fileCount > 0
          ? ["Checkpoint", { t: ` · ${fileCount} file${fileCount === 1 ? "" : "s"}`, s: ["muted"] }]
          : "Checkpoint";
      return (
        <rule
          key={key}
          variant="line"
          icon="history"
          label={label as unknown as string}
          time={time}
          end={
            cb.onOpenCheckpointDiffs ? (
              <row key="cp_end" gap="xs" align="center">
                {fileCount > 0 ? (
                  <button
                    key="cp_diff"
                    size="sm"
                    variant="quiet"
                    icon="diff"
                    onClick={() => cb.onOpenCheckpointDiffs?.("thread")}
                  >
                    Diff
                  </button>
                ) : null}
                <button
                  key="cp_rev"
                  size="sm"
                  variant="quiet"
                  icon="revert"
                  onClick={() => cb.onOpenCheckpointDiffs?.("checkpoints")}
                >
                  Restore
                </button>
              </row>
            ) : undefined
          }
        />
      );
    }

    case "error": {
      const parsedTrace = parseStacktrace(item.failure.message);
      return (
        <card
          key={key}
          role={useOmp ? "omp.error" : undefined}
          head={item.failure.code ?? "Error"}
          tone="error"
        >
          <col key="err_c" gap="xs">
            {parsedTrace ? (
              <stacktrace
                key="st"
                variant="frames"
                error={{
                  type: parsedTrace.type ?? item.failure.code ?? "Error",
                  message: parsedTrace.message,
                }}
                frames={parsedTrace.frames}
                onActivate={(ev) => {
                  const frame = parsedTrace.frames[Number(ev.item)];
                  if (frame?.file) {
                    cb.onOpenFile?.(frame.file, { line: frame.line, placement: "default" });
                  }
                }}
              />
            ) : (
              <text key="msg">{item.failure.message}</text>
            )}
            {cb.onAskAbout ? (
              <row key="err_bar" gap="xs" align="center">
                <spacer key="sp" grow={1} />
                <button
                  key="ask_fix"
                  size="sm"
                  variant="quiet"
                  icon="message"
                  onClick={() => {
                    const topFrame = parsedTrace?.frames.find((f) => Boolean(f.file));
                    const loc = topFrame?.file
                      ? ` at @${topFrame.file}${topFrame.line ? `:${topFrame.line}` : ""}`
                      : "";
                    const summary = truncateText(item.failure.message.trim(), 280);
                    cb.onAskAbout?.(
                      `Please investigate and fix this error${loc}:\n> ${summary}\n\n`,
                    );
                  }}
                >
                  Ask agent to fix
                </button>
              </row>
            ) : null}
          </col>
        </card>
      );
    }

    case "system_notice": {
      const tone = item.level === "error" ? "error" : item.level === "warn" ? "warning" : undefined;
      const icon = item.level === "error" || item.level === "warn" ? "warn" : "info";
      return (
        <rule
          key={key}
          variant="line"
          icon={icon}
          tone={tone}
          label={truncateText(item.message, 160)}
          time={time}
        />
      );
    }

    case "compaction": {
      const formatTok = (n: number | null | undefined): string | null => {
        if (typeof n !== "number" || !Number.isFinite(n) || n < 0) return null;
        if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
        if (n >= 1_000) return `${Math.round(n / 1_000)}k`;
        return String(Math.round(n));
      };
      const isRunning = item.status === "running" || item.status === "pending";
      const summary = item.summary?.trim() ?? "";
      if (isRunning) {
        const timing = computeToolTiming(item);
        const hasSummary = summary.length > 0;
        const collapsed = hasSummary ? (cb.collapsedOverrides.get(key) ?? false) : undefined;
        return (
          <section
            key={key}
            role="omp.compaction"
            head={
              <row key="head" gap="sm" align="center">
                <spinner key="spin" style="starburst" />
                <text key="label" tone="muted">
                  Compacting context…
                </text>
                {timing.age !== undefined ? (
                  <elapsed key="age" age={timing.age} format="short" />
                ) : null}
              </row>
            }
            collapsible={hasSummary}
            collapsed={collapsed}
            onToggle={
              hasSummary ? (ev) => cb.onToggleCollapse(key, ev.collapsed ?? !collapsed) : undefined
            }
          >
            {hasSummary ? (
              <text key="caption" role="omp.compaction.caption" tone="muted">
                Summary of the earlier conversation
              </text>
            ) : null}
            {hasSummary ? (
              <md key="summary" stream>
                {summary}
              </md>
            ) : null}
          </section>
        );
      }
      if (item.status === "failed") {
        return (
          <section
            key={key}
            role="omp.compaction"
            tone="error"
            head={
              <row key="head" gap="sm" align="center">
                <icon key="ic" name="warn" tone="error" />
                <text key="label" tone="error">
                  Compaction failed
                </text>
              </row>
            }
          >
            {summary.length > 0 ? (
              <text key="err" tone="error" wrap="word">
                {summary}
              </text>
            ) : null}
          </section>
        );
      }
      const before = formatTok(item.beforeTokenCount);
      const after = formatTok(item.afterTokenCount);
      const delta = before && after ? `${before} → ${after}` : after ? `${after} tokens` : null;
      const hasSummary = summary.length > 0;
      const collapsed = hasSummary ? (cb.collapsedOverrides.get(key) ?? true) : undefined;
      return (
        <section
          key={key}
          role="omp.compaction"
          head={
            <row key="head" gap="sm" align="center">
              <text key="label" tone="muted">
                {delta ? `Context compacted · ${delta}` : "Context compacted"}
              </text>
            </row>
          }
          collapsible={hasSummary}
          collapsed={collapsed}
          onToggle={
            hasSummary ? (ev) => cb.onToggleCollapse(key, ev.collapsed ?? !collapsed) : undefined
          }
        >
          {hasSummary ? (
            <text key="caption" role="omp.compaction.caption" tone="muted">
              Summary of the earlier conversation
            </text>
          ) : null}
          {hasSummary ? <md key="summary">{summary}</md> : null}
        </section>
      );
    }

    case "run_interrupt_request": {
      const isLive = item.status === "running" || item.status === "pending";
      if (!isLive && item.runId && cb.interruptResultRunIds?.has(item.runId)) {
        return null;
      }
      if (isLive) {
        const timing = computeToolTiming(item);
        return (
          <tool
            key={key}
            name="stop"
            title="Stopping…"
            target={
              item.message && item.message !== "Stopped by user"
                ? compactSingleLineTarget(item.message, 72)
                : undefined
            }
            status="running"
            age={timing.age}
            frame="inline"
          />
        );
      }
      return (
        <rule key={key} variant="line" icon="stop" label={item.message || "Stopped"} time={time} />
      );
    }

    case "run_interrupt_result": {
      return (
        <rule key={key} variant="line" icon="stop" label={item.message || "Stopped"} time={time} />
      );
    }

    default:
      return renderInteractiveTurnItem(row, item, {
        key,
        time,
        cb,
        mapToolStatus,
        mapAgentStatus,
        mapChecklistStatus,
        computeToolTiming,
        truncateText,
      });
  }
}
