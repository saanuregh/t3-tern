/** @jsxImportSource @stencil-hq/tern */
import { node, type ActionEvent, type EditEvent, type JSX } from "@stencil-hq/tern";
import type {
  OrchestrationV2PendingBackgroundTask,
  OrchestrationV2PromptSuggestion,
  OrchestrationV2ThreadProjection,
  ProviderInteractionMode,
  RunId,
  RuntimeMode,
  ThreadId,
  ThreadIssueLink,
  ThreadPullRequestLink,
} from "../../t3/contracts.ts";

import { computeDraftDecorations, type DraftState } from "../composer/draft.ts";
import {
  deriveContextMeterProps,
  renderMinimalSubagentStrip,
  renderOmpActivityRow,
  renderOmpQueuedRunsRow,
  renderQuietSubagentsPill,
  renderRuntimeModeSelect,
  type ResolvedEffortControl,
  type ResolvedFastModeControl,
} from "../composer/ompDock.tsx";
import type { PendingAsk } from "../keys/ask.ts";
import { actionHint } from "../keys/threadActions.ts";
import type { StagedPendingAttachment } from "./assets.ts";
import { withTspProps } from "../tern/tspProps.ts";

export const THREAD_SURFACE_CSS = `
[data-role="t3.composer.pending"] {
  margin-bottom: 0 !important;
  gap: 0 !important;
}
[data-role="t3.q.panel"] {
  border-bottom: 1px solid var(--l1);
  padding: 0;
  gap: 0;
}
[data-role="t3.q.head"] {
  padding: 8px 12px 4px 16px;
  min-height: 28px;
  gap: 6px;
  align-items: center;
}
[data-role="t3.q.head_toggle"] {
  min-width: 0;
  flex: 1 1 0;
  gap: 6px;
  align-items: center;
  cursor: pointer;
}
[data-role="t3.q.hdr"] {
  font-size: 12px;
  font-weight: 500;
  color: var(--t3);
  white-space: nowrap;
}
[data-role="t3.q.sep"] {
  font-size: 12px;
  color: var(--t4);
}
[data-role="t3.q.snip"] {
  font-size: 12px;
  color: var(--t2);
}
[data-role="t3.q.cnt"] {
  font-size: 11.5px;
  color: var(--t3);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
[data-role="t3.q.head_toggle"] .sf-icon,
[data-role="t3.q.head_toggle"] svg {
  width: 13px;
  height: 13px;
  color: var(--t3);
}
[data-role="t3.q.body"] {
  padding: 2px 16px 10px 16px;
  gap: 6px;
  max-height: 290px;
  overflow-y: auto;
}
[data-role="t3.q.prompt"] {
  font-size: 13.5px;
  line-height: 1.45;
  color: var(--t1);
  white-space: pre-wrap;
}
[data-role="t3.q.options"] {
  gap: 2px;
  margin-top: 2px;
}
[data-role="t3.q.opt"],
[data-role="t3.q.opt-on"] {
  width: 100%;
  box-sizing: border-box;
  padding: 6px 8px;
  border-radius: 7px;
  gap: 10px;
  align-items: flex-start;
  cursor: pointer;
  transition: background 110ms ease, color 110ms ease;
}
[data-role="t3.q.opt"] {
  background: transparent;
}
[data-role="t3.q.opt"]:hover,
[data-role="t3.q.opt-on"] {
  background: var(--fill-1);
}
[data-role="t3.q.radio"],
[data-role="t3.q.radio-on"],
[data-role="t3.q.check"],
[data-role="t3.q.check-on"] {
  width: 15px;
  height: 15px;
  min-width: 15px;
  min-height: 15px;
  margin-top: 2px;
  flex: none;
  align-items: center;
  justify-content: center;
  box-sizing: border-box;
}
[data-role="t3.q.radio"],
[data-role="t3.q.radio-on"] {
  border-radius: 999px;
}
[data-role="t3.q.check"],
[data-role="t3.q.check-on"] {
  border-radius: 4px;
}
[data-role="t3.q.radio"],
[data-role="t3.q.check"] {
  border: 1.5px solid var(--t3);
  background: transparent;
}
[data-role="t3.q.radio-on"],
[data-role="t3.q.check-on"] {
  border: 1.5px solid var(--accent);
  background: var(--accent);
  color: var(--grad-ink, #fff);
}
[data-role="t3.q.dot"] {
  width: 6px;
  height: 6px;
  min-width: 6px;
  min-height: 6px;
  border-radius: 999px;
  background: var(--grad-ink, #fff);
  font-size: 1px;
  line-height: 1px;
  overflow: hidden;
}
[data-role="t3.q.mk_sp"] {
  font-size: 1px;
  line-height: 1px;
  width: 1px;
  height: 1px;
  overflow: hidden;
}
[data-role="t3.q.check-on"] .sf-icon,
[data-role="t3.q.check-on"] svg {
  width: 11px;
  height: 11px;
  color: var(--grad-ink, #fff);
}
[data-role="t3.q.text"] {
  min-width: 0;
  gap: 2px;
}
[data-role="t3.q.label"] {
  font-size: 13.5px;
  font-weight: 500;
  line-height: 1.38;
  color: var(--t1);
}
[data-role="t3.q.desc"] {
  font-size: 12px;
  line-height: 1.38;
  color: var(--t2);
}
[data-role="t3.q.preview"] {
  font-size: 12px;
  line-height: 1.38;
  color: var(--t2);
  margin-top: 2px;
  white-space: pre-wrap;
}
[data-role="t3.q.key"] {
  flex: none;
  margin-top: 1px;
  opacity: 0.72;
}
[data-role="t3.composer.right"] {
  flex: none;
  gap: 8px !important;
  align-items: center;
}
[data-role="t3.composer.trigger"] {
  height: 28px;
  padding: 0 8px;
  border-radius: 8px;
  gap: 5px;
  align-items: center;
  cursor: pointer;
}
[data-role="t3.composer.trigger"]:hover {
  background: var(--fill-2);
}
[data-role="t3.composer.prov"],
[data-role="t3.composer.prov-marked"] {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 17px;
  height: 17px;
  flex: none;
}
[data-role="t3.composer.prov-marked"] {
  margin-right: 6px;
}
[data-role="t3.composer.pmark"] {
  position: absolute;
  right: -6px;
  bottom: -3px;
  padding: 0.5px 2.5px;
  border-radius: 3px;
  font-size: 7.5px;
  line-height: 1.15;
  font-weight: 700;
  letter-spacing: 0.02em;
  background: var(--bg-1);
  color: var(--t1);
  border: 1px solid var(--l2);
  pointer-events: none;
}
[data-role="t3.composer.send"] {
  flex: none;
  gap: 6px !important;
  align-items: center;
}
[data-role="t3.composer.send"] button:not([data-role="t3.composer.pill_btn"]) {
  width: 28px !important;
  height: 28px !important;
  min-width: 28px !important;
  padding: 0 !important;
  border-radius: 999px !important;
}
[data-role="t3.composer.pill_btn"] {
  width: auto !important;
  min-width: 0 !important;
  height: 28px !important;
  padding: 0 12px !important;
  border-radius: 999px !important;
  font-weight: 500;
}
[data-role="t3.composer.model_lbl"] {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
[data-role="t3.composer.effort_lbl"] {
  flex: none;
  white-space: nowrap;
}
/* Direct bar groups use role="omp.composer.mode" so Tern's native .sf-folded hides them cleanly
   beneath .sf-caption; restore normal color/alignment when unfolded. */
.sf-row[data-role="omp.composer.bar"] > [data-role="omp.composer.mode"] {
  align-self: center;
  color: inherit;
}
.sf-row[data-role="omp.composer.bar"] > [data-role="omp.composer.mode"]:has([data-role="t3.composer.send"]) {
  flex: none;
  gap: 8px !important;
  align-items: center;
}
/* Hide our desktop attach button whenever Tern's touch host injects its native .sf-attach (+) */
.sf-row[data-role="omp.composer.bar"]:has(> .sf-attach) [data-role="t3.composer.attach"] {
  display: none;
}

/* ---------- Narrow / phone viewport (<= 520px): touch targets, wrapping bar, mobile sheets */
@media (max-width: 520px) {
  /* Hide desktop keyboard-only hints and keycaps on narrow/touch viewports */
  [data-role="t3.q.key"],
  [data-role="t3.kbd.hint"],
  [data-role="omp.autocomplete"] .sf-ov-meta {
    display: none;
  }

  /* Editor line: comfortable tap height */
  .sf-row[data-role="omp.composer.line"] .sf-editor {
    min-height: 36px;
  }

  /* Composer bar: wrap cleanly on 390px without clipping Send/Submit; finger-sized targets */
  .sf-row[data-role="omp.composer.bar"] {
    flex-wrap: wrap;
    row-gap: 8px;
    column-gap: 6px;
    padding-top: 2px;
  }
  .sf-row[data-role="omp.composer.bar"] > .sf-spacer {
    min-width: 0;
    flex: 1 1 0;
  }
  .sf-row[data-role="omp.composer.bar"] > [data-role="omp.composer.mode"] {
    flex-wrap: wrap;
    min-width: 0;
    max-width: 100%;
    gap: 6px !important;
  }
  .sf-row[data-role="omp.composer.bar"] > [data-role="omp.composer.mode"] > button {
    min-height: 36px;
    height: 36px;
    padding: 0 12px;
    border-radius: var(--ctl-r-touch, 18px);
    font-size: 14px;
  }
  .sf-row[data-role="omp.composer.bar"] [data-role="t3.composer.attach"] {
    width: 36px;
    min-width: 36px;
    padding: 0;
  }
  .sf-row[data-role="omp.composer.bar"] > [data-role="omp.composer.mode"]:has([data-role="t3.composer.send"]) {
    flex: 0 1 auto;
    min-width: 0;
    max-width: 100%;
    margin-left: auto;
    gap: 6px !important;
    flex-wrap: nowrap;
  }
  [data-role="t3.composer.trigger"] {
    min-height: 36px;
    height: 36px;
    min-width: 0;
    max-width: 100%;
    flex: 0 1 auto;
    padding: 0 10px;
    border-radius: var(--ctl-r-touch, 18px);
    font-size: 14px;
  }
  /* Inline 11px provider mark pill on phone (readable & avoids <11px tiny-text audit findings) */
  [data-role="t3.composer.prov-marked"] {
    width: auto;
    height: auto;
    margin-right: 0;
    gap: 4px;
  }
  [data-role="t3.composer.pmark"] {
    position: static;
    right: auto;
    bottom: auto;
    padding: 1px 5px;
    border-radius: 5px;
    font-size: 11px;
    line-height: 1.2;
    font-weight: 600;
    background: var(--fill-2);
    border: 1px solid var(--l2);
  }
  [data-role="t3.composer.send"] {
    flex: none;
    gap: 6px !important;
  }
  [data-role="t3.composer.send"] button:not([data-role="t3.composer.pill_btn"]) {
    width: 36px !important;
    height: 36px !important;
    min-width: 36px !important;
  }
  [data-role="t3.composer.pill_btn"] {
    min-height: 36px !important;
    height: 36px !important;
    padding: 0 14px !important;
    font-size: 14px;
    white-space: nowrap;
  }

  /* Footer status strip: 44px touch height + home-indicator clearance */
  [data-role="t3.composer.foot"] {
    height: auto;
    min-height: 44px;
    padding-bottom: max(0px, calc(var(--tn-home, 0px) * 0.45));
    background: var(--tv-bg, var(--bg-2));
  }
  [data-role="t3.composer.foot"] .sf-st-row,
  [data-role="t3.composer.foot"] :is(.sf-st-l, .sf-st-r) {
    align-self: stretch;
    align-items: stretch;
  }
  [data-role="t3.composer.foot"] .sf-seg {
    height: 44px;
    align-items: center;
    padding: 0 8px;
    font-size: 12.5px;
  }

  /* Question card: finger-sized header, dismiss button, and option rows */
  [data-role="t3.q.head"] {
    min-height: 44px;
    padding: 2px 6px 2px 16px;
    gap: 4px;
  }
  [data-role="t3.q.head_toggle"] {
    min-height: 44px;
  }
  [data-role="t3.q.dismiss"] {
    width: 44px !important;
    min-width: 44px !important;
    height: 44px !important;
    min-height: 44px !important;
    padding: 0 !important;
  }
  [data-role="t3.q.hdr"],
  [data-role="t3.q.snip"],
  [data-role="t3.q.cnt"] {
    font-size: 13px;
  }
  [data-role="t3.q.body"] {
    padding: 2px 14px 12px 14px;
    gap: 8px;
    max-height: 36vh;
  }
  [data-role="t3.q.prompt"] {
    font-size: 15px;
    line-height: 1.4;
    padding: 0 2px;
  }
  [data-role="t3.q.options"] {
    gap: 6px;
  }
  [data-role="t3.q.opt"],
  [data-role="t3.q.opt-on"] {
    min-height: 52px;
    padding: 10px 12px;
    border-radius: 14px;
    gap: 12px;
    background: var(--fill-1);
  }
  [data-role="t3.q.opt-on"] {
    background: var(--fill-2);
  }
  [data-role="t3.q.radio"],
  [data-role="t3.q.radio-on"],
  [data-role="t3.q.check"],
  [data-role="t3.q.check-on"] {
    width: 20px;
    height: 20px;
    min-width: 20px;
    min-height: 20px;
    margin-top: 1px;
  }
  [data-role="t3.q.dot"] {
    width: 8px;
    height: 8px;
    min-width: 8px;
    min-height: 8px;
  }
  [data-role="t3.q.label"] {
    font-size: 15px;
    line-height: 1.35;
  }
  [data-role="t3.q.desc"],
  [data-role="t3.q.preview"] {
    font-size: 13px;
    line-height: 1.4;
  }

  /* Subagent pill, exit bar, waiting banner, and sheets: touch-sized */
  [data-role="t3.agents.pill"],
  [data-role="t3.waiting"] {
    min-height: 36px;
    padding: 0 10px;
  }
  [data-role="t3.composer.exit_bar"] button {
    min-height: 36px;
  }
  .sf-overlay .sf-ov-head button,
  .sf-overlay .sf-ov-body button {
    min-height: 36px;
    min-width: 36px;
  }
  [data-role="t3.agents.rtop"] {
    min-height: 44px;
  }
}
`;

export interface ComposerToastNotice {
  readonly id: number;
  readonly text: string;
  readonly tone?: "success" | "info" | "warning" | "error";
  readonly action?: string;
  readonly label?: string;
  readonly onAction?: () => void;
}
export interface ThreadComposerDockProps {
  readonly activeThreadId: ThreadId | null;
  readonly draftMode?: boolean;
  readonly draftLaunching?: boolean;
  readonly draftProjectTitle?: string;
  readonly draftWorkspaceMode?: "root" | "worktree";
  readonly onOpenProjectPicker?: () => void;
  readonly onToggleDraftWorkspaceMode?: () => void;
  readonly threadTitle: string;
  readonly running: boolean;
  readonly forceStopArmed: boolean;
  readonly activeRunStartedAt: number | null;
  readonly pendingBackgroundTasks?: readonly OrchestrationV2PendingBackgroundTask[];
  readonly waitingStartedAtMs?: number | null;
  readonly bgDetailsOpen?: boolean;
  readonly onToggleBgDetails?: () => void;
  readonly projection: OrchestrationV2ThreadProjection | null;
  readonly childShellsById: ReadonlyMap<ThreadId, { readonly title: string }>;
  readonly pendingRequestNodes: readonly JSX.Element[];
  readonly pendingAsk?: PendingAsk | null;
  readonly waitingChildThread?: {
    readonly id: ThreadId;
    readonly title: string;
    readonly kind: "approval" | "question";
    readonly model?: string;
    readonly count: number;
  } | null;
  readonly parentThreadId: ThreadId | null;
  readonly parentThreadTitle: string;
  readonly pendingAttachments: readonly StagedPendingAttachment[];
  readonly draft: DraftState;
  readonly hasDraftContent: boolean;
  readonly promptSuggestion: OrchestrationV2PromptSuggestion;
  readonly interactionMode: ProviderInteractionMode;
  readonly runtimeMode: RuntimeMode;
  readonly modelLabel: string;
  readonly modelIcon?: string;
  readonly providerMark?: string;
  readonly providerLabel?: string;
  readonly effortControl: ResolvedEffortControl | null;
  readonly fastModeControl: ResolvedFastModeControl | null;
  readonly isRemoteEnv: boolean;
  readonly remoteSshHost?: string;
  readonly hostLabel: string;
  readonly hostUrl: string;
  readonly currentCwd: string | null;
  readonly checkoutKindLabel: string;
  readonly ctxMeter: ReturnType<typeof deriveContextMeterProps>;
  readonly primaryPr?: Pick<ThreadPullRequestLink, "number" | "url" | "snapshot" | "watch">;
  readonly primaryIssue?: Pick<ThreadIssueLink, "displayKey" | "title" | "url">;
  readonly linkedIssues?: readonly Pick<ThreadIssueLink, "displayKey" | "title" | "url">[];
  readonly branchLabel?: string;
  readonly reconnectingNotice?: string | null;
  readonly lastError?: string | null;
  readonly onDismissError?: () => void;
  readonly lastToast: ComposerToastNotice | null;
  readonly onStopRun: () => void;
  readonly onPromoteQueuedToSteer: (queuedRunId: RunId, targetRunId: RunId) => void;
  readonly onCancelQueuedRun: (queuedRunId: RunId) => void;
  readonly onOpenAgentsSheet: () => void;
  readonly onOpenChildThread: (childId: ThreadId) => void;
  readonly onOpenRemoteChild?: (
    remote: import("../../t3/contracts.ts").OrchestrationV2RemoteTaskChild,
  ) => void;
  readonly onStopChildThread: (childId: ThreadId) => void;
  readonly onSelectParentThread: (parentId: ThreadId) => void;
  readonly onRemovePendingAttachment: (id: string) => void;
  readonly onFocusEditor: () => void;
  readonly onEditDraft: (ev: EditEvent) => void;
  readonly onUndoDraft: () => void;
  readonly onSendDraft: (text: string, mode?: "auto" | "steer" | "queue") => void;
  readonly onAttachFiles: () => void;
  readonly onTogglePlanMode: () => void;
  readonly onOpenRuntimePicker: () => void;
  readonly onToggleFastMode: () => void;
  readonly onOpenModelPicker: () => void;
  readonly onOpenThreadPicker: () => void;
  readonly onOpenPrefs: () => void;
  readonly onOpenShell: (cwd: string) => void;
  readonly onOpenBranchSheet: () => void;
  readonly onQuestionPrevious?: () => void;
  readonly onQuestionAdvanceOrSubmit?: () => void;
  readonly canAdvanceOrSubmitQuestion?: boolean;
}

export function renderThreadComposerDock(props: ThreadComposerDockProps): JSX.Element {
  const {
    activeThreadId,
    threadTitle,
    running,
    forceStopArmed,
    activeRunStartedAt,
    projection,
    childShellsById,
    pendingRequestNodes,
    parentThreadId,
    parentThreadTitle,
    pendingAttachments,
    draft,
    hasDraftContent,
    promptSuggestion,
    interactionMode,
    runtimeMode,
    modelLabel,
    modelIcon,
    providerMark,
    providerLabel,
    effortControl,
    fastModeControl,
    isRemoteEnv,
    remoteSshHost,
    hostLabel,
    hostUrl,
    currentCwd,
    checkoutKindLabel,
    ctxMeter,
    primaryPr,
    primaryIssue,
    linkedIssues,
    branchLabel,
    lastToast,
  } = props;

  const quietAgentsPill = renderQuietSubagentsPill({
    projection,
    onOpenSheet: () => props.onOpenAgentsSheet(),
  });
  const activityRow = renderOmpActivityRow({
    running: running && !props.pendingAsk,
    startedAtMs: activeRunStartedAt,
    projection,
    pendingBackgroundTasks: props.pendingBackgroundTasks,
    waitingStartedAtMs: props.waitingStartedAtMs,
    bgDetailsOpen: props.bgDetailsOpen,
    onToggleBgDetails: props.onToggleBgDetails,
    onStop: () => props.onStopRun(),
    trailingNode: quietAgentsPill,
  });
  const showSeparateAgentsStrip = !(activityRow !== null && quietAgentsPill !== null);
  const composerActive = Boolean(activeThreadId || props.draftMode);

  const editorGhost =
    composerActive &&
    !running &&
    !props.draftLaunching &&
    draft.text.length === 0 &&
    promptSuggestion?.text
      ? promptSuggestion.text
      : undefined;
  const editorDecor = computeDraftDecorations(draft.text, draft.cursor);

  return (
    <col key="dock">
      {props.reconnectingNotice ? (
        <card key="reconn" role="omp.error" head="Connection interrupted" tone="warn">
          <row key="reconn_row" gap="sm" align="center">
            <spinner key="reconn_sp" />
            <text key="reconn_msg" tone="warn">
              {props.reconnectingNotice}
            </text>
          </row>
        </card>
      ) : null}
      {props.lastError ? (
        <card key="err" role="omp.error" head="Connection / RPC error" tone="error">
          <row key="err_row" gap="sm" align="center">
            <text key="emsg">{props.lastError}</text>
            <spacer key="esp" grow={1} />
            {props.onDismissError ? (
              <button
                key="edism"
                size="sm"
                variant="quiet"
                onClick={() => props.onDismissError?.()}
              >
                Dismiss
              </button>
            ) : null}
          </row>
        </card>
      ) : null}

      {activityRow}

      {renderOmpQueuedRunsRow({
        projection,
        onPromoteToSteer: (q, t) => props.onPromoteQueuedToSteer(q, t),
        onCancelQueuedRun: (q) => props.onCancelQueuedRun(q),
      })}

      {showSeparateAgentsStrip
        ? renderMinimalSubagentStrip({
            projection,
            childShellsById,
            onOpenSheet: () => props.onOpenAgentsSheet(),
            onOpenChildThread: (childId) => props.onOpenChildThread(childId),
            onOpenRemoteChild: props.onOpenRemoteChild,
            onStopChildThread: (childId) => props.onStopChildThread(childId),
          })
        : null}

      {withTspProps(
        <col key="composer" role="omp.editor" tone={running ? "pending" : undefined}>
          {pendingRequestNodes.length > 0 ? (
            <col key="pending_reqs" role="t3.composer.pending" gap="xs">
              {pendingRequestNodes}
              {props.pendingAsk && props.pendingAsk.pendingCount > 1 ? (
                <text key="pending_more" tone="muted">
                  {`${props.pendingAsk.pendingCount - 1} more waiting — Ctrl+1…${props.pendingAsk.options.length} targets the first card`}
                </text>
              ) : null}
            </col>
          ) : props.waitingChildThread ? (
            <agent
              key="waiting_child"
              name={props.waitingChildThread.title}
              agent="Subagent"
              badges={[
                {
                  text:
                    props.waitingChildThread.kind === "approval"
                      ? "Needs approval"
                      : "Needs answer",
                  tone: "info",
                },
              ]}
              task={
                props.waitingChildThread.count > 1
                  ? `+${props.waitingChildThread.count - 1} more waiting — click to open`
                  : "Click to open"
              }
              status="parked"
              model={props.waitingChildThread.model}
              actions={{ click: "open-child" }}
              onAction={{
                "open-child": () => props.onOpenChildThread(props.waitingChildThread!.id),
              }}
            />
          ) : null}

          {parentThreadId ? (
            <row key="sub_exit_bar" role="t3.composer.exit_bar" gap="xs" align="center">
              {withTspProps(
                <button
                  key="sub_exit"
                  size="sm"
                  variant="quiet"
                  icon="arrow-left"
                  title={`Return to ${parentThreadTitle}`}
                  onClick={() => props.onSelectParentThread(parentThreadId)}
                >
                  {parentThreadTitle}
                </button>,
                { composerPart: "exit" },
              )}
              <text key="sub_sep" tone="muted">
                ›
              </text>
              {withTspProps(
                <text key="sub_crumb" tone="muted" truncate="end">
                  {threadTitle}
                </text>,
                { composerPart: "crumb" },
              )}
            </row>
          ) : null}

          {pendingAttachments.length > 0
            ? withTspProps(
                <row key="pending_imgs" role="t3.composer.attachments" gap="xs" align="center" wrap>
                  {pendingAttachments.map((att) => (
                    <attachment
                      key={att.id}
                      variant="chip"
                      name={att.name}
                      mime={att.mimeType}
                      size={att.sizeBytes}
                      blob={att.blobId}
                      path={att.localPath}
                      removable
                      onAction={{
                        remove: () => props.onRemovePendingAttachment(att.id),
                      }}
                    />
                  ))}
                </row>,
                { composerPart: "attachments" },
              )
            : null}

          <row key="line" role="omp.composer.line" align="center">
            {withTspProps(
              <editor
                key="ed"
                text={draft.text}
                cursor={draft.cursor}
                sendable={props.pendingAsk?.kind !== "question"}
                maxLines={8}
                placeholder={
                  !composerActive
                    ? `Pick a thread (${actionHint("threads")}) or start a new one (${actionHint("newThread")})…`
                    : props.draftLaunching
                      ? "Starting thread…"
                      : props.pendingAsk?.kind === "question"
                        ? (props.pendingAsk.questionIndex ?? 0) + 1 <
                          (props.pendingAsk.questionCount ?? 1)
                          ? "Or type a custom answer… (Enter for next)"
                          : "Or type a custom answer… (Enter to submit)"
                        : props.pendingAsk?.kind === "approval"
                          ? "Type feedback to decline, or pick an option above…"
                          : props.pendingAsk?.kind === "secret"
                            ? "Open the masked secret sheet above, or decline"
                            : running
                              ? "Steer turn (Enter) or queue next (Alt+Enter)…"
                              : `Ask anything · @ files · / commands · ${actionHint("palette")}`
                }
                onFocus={() => props.onFocusEditor()}
                onEdit={(ev) => props.onEditDraft(ev)}
                onUndo={() => props.onUndoDraft()}
                onSend={(ev) => props.onSendDraft(ev.text)}
              />,
              {
                markdown: true,
                ...(editorGhost ? { ghost: editorGhost } : {}),
                ...(editorDecor.length > 0
                  ? {
                      decor: editorDecor.map((d) => ({
                        from: d.from,
                        to: d.to,
                        s: d.s,
                        ...(d.atomic ? { atomic: true } : {}),
                        ...(d.plain ? { plain: d.plain } : {}),
                      })),
                    }
                  : {}),
              },
            )}
          </row>

          {withTspProps(
            <row key="bar" role="omp.composer.bar" gap="xs" align="center">
              {composerActive ? (
                <>
                  <row key="left_ctrls" role="omp.composer.mode" gap="xs" align="center">
                    <button
                      key="attach_btn"
                      role="t3.composer.attach"
                      size="sm"
                      variant="quiet"
                      icon="plus"
                      title={`Attach files (${actionHint("attachFile")})`}
                      onClick={() => props.onAttachFiles()}
                    />
                    {interactionMode === "plan" ? (
                      <button
                        key="plan_pill"
                        size="sm"
                        variant="primary"
                        icon="compass"
                        on
                        title={`Plan mode ON — click or press ${actionHint("plan")} to exit`}
                        onClick={() => props.onTogglePlanMode()}
                      >
                        Plan
                      </button>
                    ) : null}
                    {runtimeMode !== "full-access"
                      ? renderRuntimeModeSelect({
                          value: runtimeMode,
                          onOpen: () => props.onOpenRuntimePicker(),
                        })
                      : null}
                    {fastModeControl?.active ? (
                      <button
                        key="fast_pill"
                        size="sm"
                        variant="quiet"
                        icon="bolt"
                        on
                        title="Fast mode ON — click to turn off"
                        onClick={() => props.onToggleFastMode()}
                      >
                        {fastModeControl.label}
                      </button>
                    ) : null}
                  </row>
                  <spacer key="sp" grow={1} />
                  <row key="right_ctrls" role="omp.composer.mode" gap="sm" align="center">
                    <row
                      key="model_trigger"
                      role="t3.composer.trigger"
                      gap="xs"
                      align="center"
                      title={
                        providerLabel
                          ? `${providerLabel} · ${modelLabel} — model, effort, speed & permissions (${actionHint("model")})`
                          : `Model, effort, speed & permissions (${actionHint("model")})`
                      }
                      onClick={() => props.onOpenModelPicker()}
                    >
                      <row
                        key="mprov"
                        role={providerMark ? "t3.composer.prov-marked" : "t3.composer.prov"}
                        align="center"
                      >
                        <icon key="mic" name={modelIcon ?? "sparkles"} />
                        {providerMark ? (
                          <text key="pmark" role="t3.composer.pmark" wrap="none">
                            {providerMark}
                          </text>
                        ) : null}
                      </row>
                      <text key="mlbl" role="t3.composer.model_lbl">
                        {modelLabel}
                      </text>
                      {effortControl ? (
                        <text key="ef_lbl" role="t3.composer.effort_lbl" tone="muted">
                          {effortControl.currentLabel}
                        </text>
                      ) : null}
                      {fastModeControl?.active ? <icon key="fast_ic" name="bolt" /> : null}
                    </row>
                    <row key="send_grp" role="t3.composer.send" gap="sm" align="center">
                      {props.pendingAsk?.kind === "question" ? (
                        <>
                          {(props.pendingAsk.questionIndex ?? 0) > 0 && props.onQuestionPrevious ? (
                            <button
                              key="q_prev"
                              role="t3.composer.pill_btn"
                              size="sm"
                              variant="quiet"
                              onClick={() => props.onQuestionPrevious?.()}
                            >
                              Previous
                            </button>
                          ) : null}
                          <button
                            key="q_submit"
                            role="t3.composer.pill_btn"
                            size="sm"
                            variant={
                              props.canAdvanceOrSubmitQuestion === false ? "default" : "primary"
                            }
                            disabled={
                              props.canAdvanceOrSubmitQuestion === false
                                ? "Pick an option or type an answer"
                                : undefined
                            }
                            onClick={() => props.onQuestionAdvanceOrSubmit?.()}
                          >
                            {(props.pendingAsk.questionIndex ?? 0) + 1 <
                            (props.pendingAsk.questionCount ?? 1)
                              ? "Next question"
                              : (props.pendingAsk.questionCount ?? 1) > 1
                                ? "Submit answers"
                                : "Submit answer"}
                          </button>
                          {running ? (
                            <button
                              key="stop_inline"
                              role={forceStopArmed ? "t3.composer.pill_btn" : undefined}
                              size="sm"
                              variant="danger"
                              icon="stop"
                              title={
                                forceStopArmed
                                  ? `Force stop stuck agent process (${actionHint("stop")})`
                                  : `Stop running turn (${actionHint("stop")})`
                              }
                              onClick={() => props.onStopRun()}
                            >
                              {forceStopArmed ? "Force stop" : undefined}
                            </button>
                          ) : null}
                        </>
                      ) : running ? (
                        <>
                          {hasDraftContent ? (
                            <>
                              {props.pendingAsk?.kind !== "approval" ? (
                                <button
                                  key="queue_btn"
                                  size="sm"
                                  variant="quiet"
                                  icon="clock"
                                  title="Queue for after current turn (Alt+Enter)"
                                  onClick={() => props.onSendDraft(draft.text, "queue")}
                                />
                              ) : null}
                              <button
                                key="steer_btn"
                                size="sm"
                                variant="primary"
                                icon="arrow-up"
                                title={
                                  props.pendingAsk?.kind === "approval"
                                    ? "Decline with feedback (Enter)"
                                    : "Steer running turn (Enter)"
                                }
                                onClick={() =>
                                  props.onSendDraft(
                                    draft.text,
                                    props.pendingAsk?.kind === "approval" ? undefined : "steer",
                                  )
                                }
                              />
                            </>
                          ) : null}
                          <button
                            key="stop_inline"
                            role={forceStopArmed ? "t3.composer.pill_btn" : undefined}
                            size="sm"
                            variant="danger"
                            icon="stop"
                            title={
                              forceStopArmed
                                ? `Force stop stuck agent process (${actionHint("stop")})`
                                : `Stop running turn (${actionHint("stop")})`
                            }
                            onClick={() => props.onStopRun()}
                          >
                            {forceStopArmed ? "Force stop" : undefined}
                          </button>
                        </>
                      ) : (
                        <button
                          key="send_btn"
                          size="sm"
                          variant={hasDraftContent ? "primary" : "default"}
                          icon="arrow-up"
                          busy={props.draftLaunching}
                          disabled={
                            !hasDraftContent || props.draftLaunching
                              ? "Type a message to send"
                              : undefined
                          }
                          title={
                            props.draftMode
                              ? "Start thread (Enter) · Start in background (Ctrl+Enter)"
                              : "Send message (Enter)"
                          }
                          onClick={() => props.onSendDraft(draft.text)}
                        />
                      )}
                    </row>
                  </row>
                </>
              ) : (
                <>
                  <button
                    key="pick_inline"
                    role="omp.composer.mode"
                    size="sm"
                    variant="quiet"
                    icon="list"
                    title={`Browse threads (${actionHint("threads")})`}
                    onClick={() => props.onOpenThreadPicker()}
                  >
                    Browse threads
                  </button>
                  <spacer key="sp_empty" grow={1} />
                </>
              )}
            </row>,
            { composerPart: "bar", hostChips: [] },
          )}
        </col>,
        {
          composerPart: "composer",
        },
      )}

      <status key="composer_foot" role="t3.composer.foot" transparent>
        <seg
          key="foot_env"
          icon={isRemoteEnv ? "server" : "laptop"}
          tone={props.reconnectingNotice ? "warning" : props.lastError ? "error" : undefined}
          priority={2}
          title={
            props.reconnectingNotice
              ? `${props.reconnectingNotice} · Host: ${hostLabel} (${hostUrl})`
              : `Host: ${hostLabel} (${hostUrl}) · Thread options (${actionHint("prefs")})`
          }
          onClick={() => props.onOpenPrefs()}
        >
          {props.reconnectingNotice ? `${hostLabel} · reconnecting` : hostLabel}
        </seg>
        {props.draftMode ? (
          <>
            {props.draftProjectTitle ? (
              <seg
                key="foot_proj"
                icon="folder"
                priority={1}
                title="Switch project for new thread"
                onClick={() => props.onOpenProjectPicker?.()}
              >
                {props.draftProjectTitle}
              </seg>
            ) : null}
            <seg
              key="foot_ws"
              icon={props.draftWorkspaceMode === "worktree" ? "git-branch" : "folder"}
              priority={1}
              title={`Toggle Local checkout / New worktree (${actionHint("toggleWorktree")})`}
              onClick={() => props.onToggleDraftWorkspaceMode?.()}
            >
              {props.draftWorkspaceMode === "worktree" ? "New worktree" : "Local checkout"}
            </seg>
          </>
        ) : activeThreadId && currentCwd ? (
          <seg
            key="foot_co"
            icon="folder"
            priority={1}
            title={
              isRemoteEnv && remoteSshHost
                ? `Open SSH shell on ${remoteSshHost} in ${currentCwd}`
                : `Open shell in ${currentCwd}`
            }
            onClick={() => props.onOpenShell(currentCwd)}
          >
            {checkoutKindLabel}
          </seg>
        ) : null}
        {ctxMeter ? (
          <seg
            key="foot_ctx"
            side="right"
            priority={2}
            title={`Context window: ${ctxMeter.label}${ctxMeter.total ? ` / ${ctxMeter.total}` : ""}`}
          >
            {ctxMeter.label}
          </seg>
        ) : null}
        {primaryPr
          ? (() => {
              const snap = primaryPr.snapshot;
              const watch = primaryPr.watch;
              const isWatching = Boolean(watch && !watch.stoppedAt);
              const failedCount = watch?.failedChecks?.length ?? 0;
              const conflicting =
                watch?.conflicting === true || snap?.mergeability?.toLowerCase() === "conflicting";
              const needsRebase = watch?.rebaseRequired === true || snap?.rebaseRequired === true;
              const checksState = snap?.checksState?.toLowerCase();
              const rawState = snap?.isDraft ? "draft" : snap?.state?.toLowerCase();

              const statusTag =
                failedCount > 0
                  ? `✗ ${failedCount} failed`
                  : conflicting
                    ? "conflicts"
                    : needsRebase
                      ? "rebase"
                      : checksState === "failure" || checksState === "error"
                        ? "checks failed"
                        : watch?.checksPending || checksState === "pending"
                          ? isWatching
                            ? "watching CI"
                            : "checks…"
                          : watch?.passed || checksState === "success"
                            ? "✓"
                            : isWatching
                              ? "watching"
                              : null;

              const prTone: "success" | "error" | "warning" | "accent" | "muted" | undefined =
                failedCount > 0 ||
                conflicting ||
                checksState === "failure" ||
                checksState === "error"
                  ? "error"
                  : needsRebase || snap?.reviewDecision?.toLowerCase() === "changes_requested"
                    ? "warning"
                    : rawState === "merged" || watch?.passed || checksState === "success"
                      ? "success"
                      : isWatching || watch?.checksPending || checksState === "pending"
                        ? "accent"
                        : rawState === "closed" || rawState === "draft"
                          ? "muted"
                          : undefined;

              const labelParts = [`#${primaryPr.number}`, rawState ?? null, statusTag].filter(
                (p): p is string => Boolean(p),
              );

              const prUrl = primaryPr.url?.trim() || undefined;
              const tipParts = [
                `PR #${primaryPr.number}${snap?.title ? ` — ${snap.title}` : ""}`,
                snap?.reviewDecision ? `Review: ${snap.reviewDecision}` : null,
                failedCount > 0
                  ? `Failed checks: ${watch!.failedChecks!.slice(0, 4).join(", ")}`
                  : null,
                isWatching ? `Watching${watch?.until ? ` until ${watch.until}` : ""}` : null,
                prUrl ? "Click to open PR" : null,
              ].filter((p): p is string => Boolean(p));

              return (
                <seg
                  key="foot_pr"
                  side="right"
                  icon="pr"
                  tone={prTone}
                  priority={1}
                  title={tipParts.join(" · ")}
                  href={prUrl}
                  actions={prUrl ? { click: "open", menu: ["open", "copy"] } : undefined}
                >
                  {labelParts.join(" · ")}
                </seg>
              );
            })()
          : null}
        {(linkedIssues && linkedIssues.length > 0
          ? linkedIssues
          : primaryIssue
            ? [primaryIssue]
            : []
        ).map((iss, idx) => {
          const issUrl = iss.url?.trim() || undefined;
          return (
            <seg
              key={`foot_iss_${idx}`}
              side="right"
              icon="link"
              priority={1}
              title={`Open ${iss.displayKey}${iss.title ? ` — ${iss.title}` : ""}`}
              href={issUrl}
              actions={issUrl ? { click: "open", menu: ["open", "copy"] } : undefined}
            >
              {iss.displayKey}
            </seg>
          );
        })}
        {(activeThreadId || props.draftMode) && branchLabel ? (
          <seg
            key="foot_br"
            side="right"
            icon="git-branch"
            priority={3}
            title={
              props.draftMode
                ? `Pick base branch for new thread (${actionHint("branch")})`
                : `Switch branch, launch PR thread, or inspect diffs (${actionHint("branch")})`
            }
            onClick={() => props.onOpenBranchSheet()}
          >
            {branchLabel}
          </seg>
        ) : null}
      </status>

      {lastToast
        ? (node("toast", {
            key: `toast_${lastToast.id}`,
            text: lastToast.text,
            ...(lastToast.tone ? { tone: lastToast.tone } : {}),
            ttl: lastToast.action ? 5500 : 3500,
            ...(lastToast.action
              ? {
                  action: lastToast.action,
                  ...(lastToast.label ? { label: lastToast.label } : {}),
                  onAction: {
                    [lastToast.action]: (_ev: ActionEvent) => {
                      lastToast.onAction?.();
                    },
                  },
                }
              : {}),
          }) as unknown as JSX.Element)
        : null}
    </col>
  );
}
