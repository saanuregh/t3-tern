/** @jsxImportSource @stencil-hq/tern */
import { node, type ActionEvent, type EditEvent, type JSX } from "@stencil-hq/tern";
import type {
  OrchestrationV2PendingBackgroundTask,
  OrchestrationV2ProjectedTurnItem,
  OrchestrationV2PromptSuggestion,
  OrchestrationV2SearchThreadResult,
  OrchestrationV2ThreadProjection,
  ProviderInteractionMode,
  RunId,
  RuntimeMode,
  ThreadId,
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
import type { StagedPendingAttachment } from "./assets.ts";
import { withTspProps } from "../tern/tspProps.ts";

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
  readonly visibleItems: readonly OrchestrationV2ProjectedTurnItem[];
  readonly childShellsById: ReadonlyMap<ThreadId, { readonly title: string }>;
  readonly pendingRequestNodes: readonly JSX.Element[];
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
  readonly effortControl: ResolvedEffortControl | null;
  readonly fastModeControl: ResolvedFastModeControl | null;
  readonly isRemoteEnv: boolean;
  readonly remoteSshHost?: string;
  readonly hostLabel: string;
  readonly hostUrl: string;
  readonly currentCwd: string | null;
  readonly checkoutKindLabel: string;
  readonly ctxMeter: ReturnType<typeof deriveContextMeterProps>;
  readonly primaryPr?: {
    readonly number: number;
    readonly url: string;
    readonly snapshot?: { readonly title?: string; readonly state?: string } | null;
  };
  readonly primaryIssue?: {
    readonly displayKey: string;
    readonly title: string;
    readonly url: string;
  };
  readonly branchLabel?: string;
  readonly reconnectingNotice?: string | null;
  readonly lastError?: string | null;
  readonly onDismissError?: () => void;
  readonly lastToast: ComposerToastNotice | null;
  readonly findOpen: boolean;
  readonly findQuery: string;
  readonly findLoading: boolean;
  readonly findResult: OrchestrationV2SearchThreadResult | null;
  readonly onClearFind: () => void;
  readonly onStepFind: (offset: -1 | 1) => void;
  readonly onCloseFind: () => void;
  readonly onStopRun: () => void;
  readonly onPromoteQueuedToSteer: (queuedRunId: RunId, targetRunId: RunId) => void;
  readonly onCancelQueuedRun: (queuedRunId: RunId) => void;
  readonly onOpenAgentsSheet: () => void;
  readonly onOpenChildThread: (childId: ThreadId) => void;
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
  readonly onOpenUrl: (url: string) => void;
  readonly onOpenBranchSheet: () => void;
}

export function renderThreadComposerDock(props: ThreadComposerDockProps): JSX.Element {
  const {
    activeThreadId,
    threadTitle,
    running,
    forceStopArmed,
    activeRunStartedAt,
    projection,
    visibleItems,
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
    branchLabel,
    lastToast,
    findOpen,
    findQuery,
    findLoading,
    findResult,
  } = props;

  const quietAgentsPill = renderQuietSubagentsPill({
    projection,
    onOpenSheet: () => props.onOpenAgentsSheet(),
  });
  const activityRow = renderOmpActivityRow({
    running,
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
      {findOpen ? (
        <card key="find_bar" head="Find in thread">
          <col key="fb_col" gap="xs">
            <row key="fb_row" gap="xs" align="center">
              <input
                key="fb_in"
                icon="search"
                clear
                placeholder="Type to search messages… (Enter next, Shift+Enter prev, Esc close)"
                text={findQuery}
                cursor={findQuery.length}
                onAction={{ clear: () => props.onClearFind() }}
              />
              <badge
                key="fb_cnt"
                tone={findResult && findResult.totalMatches > 0 ? "accent" : "muted"}
              >
                {findLoading
                  ? "searching…"
                  : findResult
                    ? findResult.totalMatches > 0
                      ? `${findResult.activeIndex + 1} / ${findResult.totalMatches}`
                      : "0 matches"
                    : "type query"}
              </badge>
              <button
                key="fb_prev"
                size="sm"
                variant="quiet"
                disabled={!findResult || findResult.totalMatches === 0}
                onClick={() => props.onStepFind(-1)}
              >
                Prev
              </button>
              <button
                key="fb_next"
                size="sm"
                variant="quiet"
                disabled={!findResult || findResult.totalMatches === 0}
                onClick={() => props.onStepFind(1)}
              >
                Next
              </button>
              <button
                key="fb_close"
                size="sm"
                variant="quiet"
                icon="x"
                onClick={() => props.onCloseFind()}
              />
            </row>
            {(() => {
              const matchedEntryId = findResult?.match?.entryId;
              if (!matchedEntryId) return null;
              const hitRow = visibleItems.find((r) => r.sourceItemId === matchedEntryId);
              if (!hitRow) return null;
              const item = hitRow.item;
              const preview =
                "text" in item && typeof item.text === "string"
                  ? item.text
                  : "output" in item && typeof item.output === "string"
                    ? item.output
                    : "input" in item && typeof item.input === "string"
                      ? item.input
                      : "";
              const snippet = preview.replace(/\s+/g, " ").trim().slice(0, 180);
              return snippet ? (
                <text key="fb_snip" tone="muted">
                  {`Match (${item.type}): ${snippet}`}
                </text>
              ) : null;
            })()}
          </col>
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
            onStopChildThread: (childId) => props.onStopChildThread(childId),
          })
        : null}

      {pendingRequestNodes.length > 0 ? (
        <col key="pending_reqs" role="t3.composer.pending" gap="xs">
          {pendingRequestNodes}
        </col>
      ) : null}

      {withTspProps(
        <col key="composer" role="omp.editor" tone={running ? "pending" : undefined}>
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
                sendable
                maxLines={8}
                placeholder={
                  !composerActive
                    ? "Pick a thread (Ctrl+K) or start a new one (Ctrl+N)…"
                    : props.draftLaunching
                      ? "Starting thread…"
                      : running
                        ? "Steer turn (Enter) or queue next (Alt+Enter)…"
                        : "Ask anything. @ files, $ skills, / commands"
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
                  <button
                    key="attach_btn"
                    role="t3.composer.attach"
                    size="sm"
                    variant="quiet"
                    icon="plus"
                    title="Attach files (opens file picker)"
                    onClick={() => props.onAttachFiles()}
                  />
                  {interactionMode === "plan" ? (
                    <button
                      key="plan_pill"
                      size="sm"
                      variant="primary"
                      icon="compass"
                      on
                      title="Plan mode ON — click or press Shift+Tab to exit"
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
                  <spacer key="sp" grow={1} />
                  <row key="right_ctrls" role="t3.composer.right" gap="xs" align="center">
                    <row
                      key="model_trigger"
                      role="t3.composer.trigger"
                      gap="xs"
                      align="center"
                      title="Model, effort, speed & permissions (Ctrl+M)"
                      onClick={() => props.onOpenModelPicker()}
                    >
                      <icon key="mic" name={modelIcon ?? "sparkles"} />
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
                    <row key="send_grp" role="t3.composer.send" gap="xs" align="center">
                      {running ? (
                        <>
                          {hasDraftContent ? (
                            <>
                              <button
                                key="queue_btn"
                                size="sm"
                                variant="quiet"
                                icon="clock"
                                title="Queue for after current turn (Alt+Enter)"
                                onClick={() => props.onSendDraft(draft.text, "queue")}
                              />
                              <button
                                key="steer_btn"
                                size="sm"
                                variant="primary"
                                icon="arrow-up"
                                title="Steer running turn (Enter)"
                                onClick={() => props.onSendDraft(draft.text, "steer")}
                              />
                            </>
                          ) : null}
                          <button
                            key="stop_inline"
                            size="sm"
                            variant="danger"
                            icon="stop"
                            title={
                              forceStopArmed
                                ? "Force stop stuck agent process (Ctrl+X)"
                                : "Stop running turn (Ctrl+X)"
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
                    size="sm"
                    variant="quiet"
                    icon="list"
                    title="Browse threads (Ctrl+K)"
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
          ...(pendingRequestNodes.length > 0 ? { folded: true } : {}),
        },
      )}

      <status key="composer_foot" role="t3.composer.foot" transparent>
        <seg
          key="foot_env"
          icon={isRemoteEnv ? "server" : "laptop"}
          tone={props.reconnectingNotice ? "warn" : props.lastError ? "error" : undefined}
          priority={2}
          title={
            props.reconnectingNotice
              ? `${props.reconnectingNotice} · Host: ${hostLabel} (${hostUrl})`
              : `Host: ${hostLabel} (${hostUrl}) · Thread options (Ctrl+,)`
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
              title="Toggle Local checkout / New worktree (Ctrl+W)"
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
        {primaryPr ? (
          <seg
            key="foot_pr"
            side="right"
            icon="pr"
            priority={1}
            title={`Open PR #${primaryPr.number}${primaryPr.snapshot?.title ? ` — ${primaryPr.snapshot.title}` : ""} in Tern Browser`}
            onClick={() => props.onOpenUrl(primaryPr.url)}
          >
            {primaryPr.snapshot?.state
              ? `#${primaryPr.number} · ${primaryPr.snapshot.state}`
              : `PR #${primaryPr.number}`}
          </seg>
        ) : primaryIssue ? (
          <seg
            key="foot_iss"
            side="right"
            icon="link"
            priority={1}
            title={`Open ${primaryIssue.displayKey}${primaryIssue.title ? ` — ${primaryIssue.title}` : ""} in Tern Browser`}
            onClick={() => props.onOpenUrl(primaryIssue.url)}
          >
            {primaryIssue.displayKey}
          </seg>
        ) : null}
        {(activeThreadId || props.draftMode) && branchLabel ? (
          <seg
            key="foot_br"
            side="right"
            icon="git-branch"
            priority={3}
            title={
              props.draftMode
                ? "Pick base branch for new thread"
                : "Switch branch, launch PR thread, or inspect diffs"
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
