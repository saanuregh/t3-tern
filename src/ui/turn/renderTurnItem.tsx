import type { AgentStatus, Json, JSX, Status } from "@stencil-hq/tern";
import {
  toEpochMs,
  type OrchestrationV2ProjectedTurnItem,
  type OrchestrationV2TurnItem,
  type ProviderApprovalDecision,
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
import {
  extractMarkdownLocalMedia,
  extractThreadIdFromLink,
  isMediaFilePath,
  renderLinkedMd,
  renderMarkdownLocalMedia,
  renderMessageAttachments,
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

export function extractPlanDocItemId(nodeId: string): string | null {
  const match = /(?:^|\.)ti_([^.]+)\.pc\.plan_doc$/.exec(nodeId);
  return match?.[1] ?? null;
}

export function formatPlanCommentsPrompt(comments: readonly PlanDocComment[]): string {
  const lines = ["Please revise the proposed plan based on these review comments:"];
  comments.forEach((c, idx) => {
    const quote = c.quote.trim().replace(/\s+/g, " ");
    lines.push("");
    lines.push(`${idx + 1}. On "${quote}":`);
    lines.push(`   ${c.note.trim()}`);
  });
  return lines.join("\n");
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
  /** Live ANSI output streams for expanded running `command_execution` items, keyed by `row.sourceItemId`. */
  readonly liveCommandOutputs?: ReadonlyMap<string, string>;
  /** Pending runtime request IDs from `projection.runtimeRequests`, ensuring active prompts never collapse as answered. */
  readonly pendingRuntimeRequestIds?: ReadonlySet<RuntimeRequestId>;
  /** When true, pending approval/question items are omitted from the transcript so the caller can pin them above the composer. */
  readonly deferPendingRequestsToDock?: boolean;
  readonly collapsedOverrides: ReadonlyMap<string, boolean>;
  readonly questionDrafts: ReadonlyMap<string, Record<string, string | readonly string[]>>;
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
  readonly onQuestionSubmit: (
    requestId: RuntimeRequestId,
    answers: ProviderUserInputAnswers,
  ) => void;
  readonly onSecretDraftChange?: (turnItemId: TurnItemId, fieldKey: string, value: string) => void;
  readonly onAnswerSecretRequest?: (
    turnItemId: TurnItemId,
    answer: SecretRequestAnswerPayload,
  ) => void;
  readonly onOpenSubagentThread: (childThreadId: ThreadId) => void;
  readonly onOpenFile?: (
    filePath: string,
    options?: { readonly line?: number; readonly placement?: TernBlockPlacement },
  ) => void;
  readonly onOpenUrl?: (url: string, how?: "beside" | "below" | "over" | "pip") => void;
  readonly onOpenShell?: () => void;
  readonly onOpenThreadLink?: (threadId: ThreadId) => void;
  readonly onAnnotatedImage?: (event: AnnotatedImageEvent) => void;
  readonly onImplementPlan?: (markdown: string) => void;
  readonly onSendPlanComments?: (
    sourceItemId: string,
    markdown: string,
    comments: readonly PlanDocComment[],
  ) => void;
  readonly onOpenCheckpointDiffs?: (tab: "thread" | "checkpoints") => void;
  readonly onCopyText?: (text: string) => void;
  readonly onQuoteText?: (text: string) => void;
  readonly onAskAbout?: (promptText: string) => void;
  readonly onForkFromRun?: (runId: RunId) => void;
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
      return "queued";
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

function formatShortTime(value: unknown): string | undefined {
  const ms = toEpochMs(value);
  if (ms === null) return undefined;
  return new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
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
  const time = formatShortTime(item.startedAt ?? item.updatedAt);
  const useOmp = (cb.skin ?? "omp") === "omp";

  switch (item.type) {
    case "user_message": {
      const attachments = item.attachments ?? [];
      const renderedAttachments = renderMessageAttachments(
        attachments,
        cb.attachmentBlobs,
        cb.onAnnotatedImage,
      );
      const userMenu =
        item.text.length > 0 &&
        (cb.onCopyText || cb.onQuoteText || (cb.onForkFromRun && item.runId))
          ? {
              menu: [
                ...(cb.onCopyText
                  ? [{ id: "copy-msg", label: "Copy message", icon: "copy" as const }]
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
              ],
            }
          : undefined;
      const userActionHandlers = userMenu
        ? {
            "copy-msg": () => cb.onCopyText?.(item.text),
            "quote-msg": () => cb.onQuoteText?.(item.text),
            ...(item.runId ? { "fork-here": () => cb.onForkFromRun?.(item.runId!) } : {}),
          }
        : undefined;
      if (useOmp) {
        return withTspProps(
          <card key={key} role="omp.user" actions={userMenu} onAction={userActionHandlers}>
            {item.text.length > 0
              ? renderLinkedMd({
                  key: "md",
                  text: item.text,
                  onOpenThreadLink: cb.onOpenThreadLink,
                })
              : null}
            {renderedAttachments}
          </card>,
          { chatPart: "prompt" },
        );
      }
      return (
        <message key={key} variant="auto" side="end" author="You" time={time}>
          {item.text.length > 0
            ? renderLinkedMd({
                key: "md",
                text: item.text,
                onOpenThreadLink: cb.onOpenThreadLink,
              })
            : null}
          {renderedAttachments}
        </message>
      );
    }

    case "assistant_message": {
      const renderedAttachments = renderMessageAttachments(
        item.attachments ?? [],
        cb.attachmentBlobs,
        cb.onAnnotatedImage,
      );
      const renderedMdMedia = item.streaming ? null : renderMarkdownLocalMedia(item.text, cb);
      const mdEl = renderLinkedMd({
        key: "md",
        text: item.text.length > 0 ? item.text : item.streaming ? "…" : "",
        stream: item.streaming,
        onOpenThreadLink: cb.onOpenThreadLink,
      });
      const asstMenu =
        !item.streaming &&
        item.text.length > 0 &&
        (cb.onCopyText || cb.onQuoteText || (cb.onForkFromRun && item.runId))
          ? {
              menu: [
                ...(cb.onCopyText
                  ? [{ id: "copy-msg", label: "Copy Markdown", icon: "copy" as const }]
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
              ],
            }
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
      const defaultCollapsed = !item.streaming;
      const collapsed = cb.collapsedOverrides.get(key) ?? defaultCollapsed;
      if (useOmp) {
        return withTspProps(
          <section
            key={key}
            role={item.streaming ? "omp.thinking.live" : "omp.thinking"}
            head={item.streaming ? "Thinking…" : "Thought"}
            collapsible
            collapsed={collapsed}
            onToggle={(ev) => cb.onToggleCollapse(key, ev.collapsed ?? !collapsed)}
          >
            {item.text.trim().length > 0 ? (
              <md key="md" stream={item.streaming}>
                {item.text}
              </md>
            ) : null}
          </section>,
          { chatPart: "thought", ...(item.streaming ? { live: true } : {}) },
        );
      }
      return (
        <trace
          key={key}
          variant="card"
          title={item.streaming ? "Thinking…" : "Thought"}
          status={item.streaming ? "running" : "done"}
          open={!collapsed}
          onToggle={(ev) => cb.onToggleCollapse(key, ev.open === false)}
        >
          {item.text.trim().length > 0 ? (
            <md key="md" stream={item.streaming}>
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
      const collapsed = cb.collapsedOverrides.get(key) ?? !isRunning;
      const liveOut = cb.liveCommandOutputs?.get(row.sourceItemId);
      const rawOutput = liveOut && liveOut.length > 0 ? liveOut : (item.output ?? "");
      const output = rawOutput.length > 0 ? truncateText(rawOutput, 12_000) : "";
      const parsedTrace =
        status === "error" && rawOutput.length > 0 ? parseStacktrace(rawOutput) : null;
      const timing = computeToolTiming(item);
      return withTspProps(
        <tool
          key={key}
          name="bash"
          title={item.description ?? "Run"}
          target={item.input}
          targetKind="command"
          exit={item.exitCode}
          status={status}
          age={timing.age}
          took={timing.took}
          collapsible
          collapsed={collapsed}
          preview={isRunning ? { tail: 8 } : { tail: 6 }}
          actions={
            cb.onOpenShell
              ? {
                  menu: [
                    { id: "copy", label: "Copy command", icon: "copy" },
                    { id: "open-shell", label: "Open worktree shell", icon: "terminal" },
                  ],
                }
              : undefined
          }
          onAction={
            cb.onOpenShell
              ? {
                  "open-shell": () => cb.onOpenShell?.(),
                }
              : undefined
          }
          onToggle={(ev) => cb.onToggleCollapse(key, ev.collapsed ?? !collapsed)}
        >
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
          {output.length > 0 ? <ansi key="out">{output}</ansi> : null}
        </tool>,
        {
          lang: "bash",
          ...(item.input ? { command: item.input } : {}),
          ...(timing.at !== undefined ? { at: timing.at } : {}),
        },
      );
    }

    case "file_change": {
      const status = mapToolStatus(item.status);
      const collapsed = cb.collapsedOverrides.get(key) ?? true;
      const meta: string[] = [];
      if (item.additions !== undefined && item.additions > 0) meta.push(`+${item.additions}`);
      if (item.deletions !== undefined && item.deletions > 0) meta.push(`−${item.deletions}`);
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
      return withTspProps(
        <tool
          key={key}
          name={item.operation === "create" ? "write" : "edit"}
          title={verb}
          target={item.fileName}
          targetKind="path"
          href={fileHref}
          meta={meta.length > 0 ? meta : undefined}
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
            canOpen
              ? {
                  menu: [
                    { id: "open-file", label: "Open in File block", icon: "file" },
                    { id: "preview-file", label: "Preview beside chat", icon: "eye" },
                    { id: "open-file-split", label: "Open in new split", icon: "split" },
                    { id: "open-file-tab", label: "Open in new tab", icon: "tabs-h" },
                    ...(cb.onAskAbout
                      ? [
                          "-" as const,
                          { id: "ask-file", label: "Ask agent about file", icon: "message" },
                        ]
                      : []),
                    "-",
                    { id: "copy", label: "Copy path", icon: "copy" },
                  ],
                }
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
                }
              : undefined
          }
          onToggle={(ev) => cb.onToggleCollapse(key, ev.collapsed ?? !collapsed)}
        >
          {isMediaFilePath(item.fileName) ? (
            <media key="media" path={item.fileName} />
          ) : item.diffStr ? (
            <diff key="diff" path={item.fileName} text={truncateText(item.diffStr, 8000)} />
          ) : item.newStr ? (
            <code key="code" path={item.fileName}>
              {truncateText(item.newStr, 4000)}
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
      return (
        <tool
          key={key}
          name="search"
          title="Search files"
          target={item.pattern ?? ""}
          targetKind="pattern"
          meta={count > 0 ? [`${count} match${count === 1 ? "" : "es"}`] : undefined}
          status={mapToolStatus(item.status)}
          frame={count > 0 ? "card" : "inline"}
          collapsible={count > 0}
          collapsed={collapsed}
          onToggle={(ev) => cb.onToggleCollapse(key, ev.collapsed ?? !collapsed)}
        >
          {count > 0 ? (
            <col key="fs_res" gap="none">
              {results.slice(0, 20).map((match, idx) => (
                <button
                  key={`m_${idx}`}
                  size="sm"
                  variant="quiet"
                  icon="file"
                  href={cb.isRemote ? undefined : toFileHref(match.fileName, cb.cwd, match.line)}
                  onClick={() =>
                    cb.onOpenFile?.(match.fileName, {
                      line: match.line,
                      placement: "default",
                    })
                  }
                >
                  {match.line ? `${match.fileName}:${match.line}` : match.fileName}
                </button>
              ))}
            </col>
          ) : null}
        </tool>
      );
    }

    case "web_search": {
      const query = item.patterns?.join(", ") ?? "";
      const count = item.results?.length;
      return (
        <tool
          key={key}
          name="web"
          title="Web search"
          target={query}
          targetKind="query"
          meta={count !== undefined ? [`${count} result${count === 1 ? "" : "s"}`] : undefined}
          status={mapToolStatus(item.status)}
          frame="inline"
        />
      );
    }

    case "dynamic_tool":
      return renderDynamicToolItem(item, {
        key,
        time,
        useOmp,
        cb,
        mapToolStatus,
        computeToolTiming,
        formatJsonPreview,
        isInteractiveJsonValue,
      });

    case "checkpoint": {
      const fileCount = item.filesTotal?.count ?? item.files.length;
      return (
        <rule
          key={key}
          variant="pin"
          icon="git-commit"
          label={`Checkpoint · ${fileCount} file${fileCount === 1 ? "" : "s"}`}
          time={time}
          end={
            cb.onOpenCheckpointDiffs ? (
              <buttons key="cp_end" size="sm">
                <button
                  key="cp_diff"
                  size="sm"
                  variant="quiet"
                  icon="diff"
                  onClick={() => cb.onOpenCheckpointDiffs?.("thread")}
                >
                  Diff
                </button>
                <button
                  key="cp_rev"
                  size="sm"
                  variant="quiet"
                  icon="revert"
                  onClick={() => cb.onOpenCheckpointDiffs?.("checkpoints")}
                >
                  Restore
                </button>
              </buttons>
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
      return withTspProps(
        <rule
          key={key}
          variant="note"
          icon={item.level === "error" ? "alert-circle" : "info"}
          label={item.message}
          time={time}
        />,
        { chatPart: "notice" },
      );
    }

    case "compaction": {
      return withTspProps(
        <rule
          key={key}
          variant="note"
          icon="layers"
          label={
            item.summary ? `Compacted · ${truncateText(item.summary, 120)}` : "Context compacted"
          }
          time={time}
        />,
        { chatPart: "notice" },
      );
    }

    case "run_interrupt_request":
    case "run_interrupt_result": {
      return withTspProps(
        <rule
          key={key}
          variant="note"
          icon="stop"
          label={`Stopped · ${item.message}`}
          time={time}
        />,
        { chatPart: "notice" },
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
