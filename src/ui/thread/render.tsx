import type { CommentEvent, Surface, UncommentEvent } from "@stencil-hq/tern";
import { isActiveRunStatus, type T3Backend } from "../../t3/backend.ts";
import {
  resolveProviderInstanceVisual,
  resolveProviderVisual,
  type ProviderInstanceVisual,
} from "../../t3/inbox.ts";
import {
  toEpochMs,
  type ModelSelection,
  type OrchestrationV2ShellSnapshot,
  type ProjectId,
  type RunId,
  type RuntimeRequestId,
  type ThreadId,
} from "../../t3/contracts.ts";
import { applyNativeEdit, undoDraft } from "../composer/draft.ts";
import {
  renderEditingQueuedBanner,
  renderPlanFollowUpBanner,
  renderProviderOrLimitBanner,
  resolveActivePlanFollowUp,
  resolveProviderAndLimitBanner,
} from "../composer/banners.tsx";
import { deriveContextMeterAndUsage } from "../composer/modelOptions.ts";
import {
  resolveEffortControl,
  resolveExtraModelOptions,
  resolveFastModeControl,
  resolveModelDisplayLabel,
  resolveProviderCapabilities,
} from "../composer/ompDock.tsx";
import {
  formatImplementPlanPrompt,
  isRuntimeRequestTurnItemPending,
  isSecretRequestTurnItemPending,
  renderProjectedTurnItem,
  type TurnItemRenderCallbacks,
} from "../turn/renderTurnItem.tsx";
import type { ThreadActions } from "./actions.ts";
import type { ThreadAssetManager } from "./assets.ts";
import type { CommandOutputManager } from "./commandOutput.ts";
import type { ItemDetailManager } from "./itemDetails.ts";
import { renderThreadComposerDock, type ComposerToastNotice } from "./composer.tsx";
import { renderThreadMainBlocks } from "./helpers.tsx";
import { buildTurnItemCallbacks } from "./itemCallbacks.ts";
import { derivePendingAsk } from "../keys/ask.ts";
import type { PaletteItem, SecretFieldDescriptor } from "../keys/sheets.ts";
import type { ThreadModalKind } from "./keys.ts";
import { renderThreadOverlayLayer } from "./overlays.tsx";
import type { ThreadQuickFlowsController } from "./quickFlows.ts";
import type { ThreadSearchController } from "./search.ts";
import { isDraftActive, type ThreadPaneState, type ThreadPickerUiState } from "./state.ts";
import type { CheckpointRestoreController } from "./checkpointRestore.ts";
import type { WorkspaceSheetsController } from "./workspaceSheets.ts";

export type { ThreadPickerUiState };

export interface RenderThreadSurfaceInput {
  readonly surface: Surface;
  readonly editorNodeId: string;
  readonly client: T3Backend;
  readonly isRemoteEnv: boolean;
  readonly remoteSshHost?: string;
  readonly supportsWebNode: boolean;
  readonly supportsDocNode: boolean;
  readonly supportsJsonNode: boolean;
  readonly supportsTray?: boolean;
  readonly supportsWindow?: boolean;
  readonly supportsPickerTap?: boolean;
  readonly hour12?: boolean;
  readonly onPlanEdit?: (
    sourceItemId: string,
    nextMarkdown: string,
    originalMarkdown: string,
  ) => void;
  readonly onPlanResetEdit?: (sourceItemId: string) => void;
  readonly onPlanEditingChange?: (sourceItemId: string, editing: boolean) => void;
  readonly onPlanComment?: (sourceItemId: string, event: CommentEvent) => void;
  readonly onPlanUncomment?: (sourceItemId: string, event: UncommentEvent) => void;
  readonly state: ThreadPaneState;
  readonly assets: ThreadAssetManager;
  readonly commandOutput: CommandOutputManager;
  readonly itemDetails: ItemDetailManager;
  readonly workspaceSheets: WorkspaceSheetsController;
  readonly checkpointRestore: CheckpointRestoreController;
  readonly search: ThreadSearchController;
  readonly actions: ThreadActions;
  readonly quickFlows?: ThreadQuickFlowsController;
  readonly stashedCount?: number;
  readonly onOpenStash?: () => void;
  readonly ensureDraftDefaults: () => void;
  readonly getDraftProject: () => OrchestrationV2ShellSnapshot["projects"][number] | undefined;
  readonly getCurrentCwd: () => string | null;
  readonly getCurrentModelSelection: () => ModelSelection | undefined;
  readonly getCurrentModelId: () => string | undefined;
  readonly isCurrentThreadRunning: () => boolean;
  readonly syncLiveCommandOutputSubs: () => void;
  readonly selectThread: (threadId: ThreadId) => Promise<void>;
  readonly openRemoteSubagent?: (
    remote: import("../../t3/contracts.ts").OrchestrationV2RemoteTaskChild,
  ) => void;
  readonly loadEarlierTurns: () => Promise<void>;
  readonly expandDeferredWork: (cursor: string) => Promise<void>;
  readonly cancelWorktreeSetup: () => Promise<void>;
  readonly openNewThreadDialog: () => void;
  readonly openThreadHub: () => void;
  readonly openTernReview: () => void;
  readonly openTernGit: () => void;
  readonly openProjectPicker: () => void;
  readonly pickDraftProject: (projectId: ProjectId) => void;
  readonly toggleDraftWorkspaceMode: () => void;
  readonly openModelPicker: () => void;
  readonly openRuntimePicker: () => void;
  readonly openAgentsSheet: () => void;
  readonly openSnoozePicker: () => void;
  readonly openThreadShell: (cwd: string) => void;
  readonly setDraftEditorMode?: (
    mode: import("../composer/draftEditor.ts").DraftEditorMode,
  ) => void;
  readonly openDiffFileInEditor: (relPath: string) => void;
  readonly askAboutDiffFile: (relPath: string) => void;
  readonly openSecretSheet: (turnItemId: import("../../t3/contracts.ts").TurnItemId) => void;
  readonly consumePendingAttachments?: () => readonly import("../../t3/backend.ts").PendingChatAttachment[];
  readonly handleQuestionComposerSubmit?: (text: string) => boolean;
  readonly onQuestionPrevious?: () => void;
  readonly onQuestionAdvanceOrSubmit?: () => void;
  readonly canAdvanceOrSubmitQuestion?: () => boolean;
  readonly getPaletteTitle?: () => string | undefined;
  readonly getPaletteItems: () => readonly PaletteItem[];
  readonly getSecretSheetView: () => {
    readonly label: string;
    readonly reason?: string;
    readonly fields: readonly SecretFieldDescriptor[];
    readonly values: Readonly<Record<string, string>>;
    readonly canSubmit: boolean;
    readonly setFieldValue: (fieldKey: string, next: string) => void;
    readonly submit: () => void;
    readonly decline: () => void;
  } | null;
  readonly setModal: (next: ThreadModalKind) => void;
  readonly focusEditor: () => void;
  readonly render: () => void;
  readonly notify: (message: string, opts?: Omit<ComposerToastNotice, "id" | "text">) => void;
}

export function renderThreadSurface(ctx: RenderThreadSurfaceInput): void {
  const {
    surface,
    client,
    isRemoteEnv,
    remoteSshHost,
    state,
    assets,
    commandOutput,
    itemDetails,
    workspaceSheets,
    search,
    actions,
  } = ctx;
  const {
    liveServerConfig,
    shellSnapshot,
    activeThreadId,
    threadState,
    activeModal,
    ui,
    draftMode,
    draftLaunching,
    draftWorkspaceMode,
    draftBranch,
    draftRuntimeMode,
    draftInteractionMode,
    resolvedGitBranch,
    draft,
    savedDrafts,
  } = state;
  const { pendingAttachments } = assets;
  const setError = (msg: string | null) => {
    state.lastError = msg;
  };

  const projects = shellSnapshot?.projects ?? [];
  const projectsById = new Map(projects.map((project) => [project.id, project.title]));
  const shellThread =
    activeThreadId && shellSnapshot
      ? shellSnapshot.threads.find((t) => t.id === activeThreadId)
      : undefined;
  const projection = threadState?.projection ?? null;
  const thread = projection?.thread;
  const running = ctx.isCurrentThreadRunning();
  ctx.ensureDraftDefaults();
  const isDraft = isDraftActive(state);
  const draftProject = isDraft ? ctx.getDraftProject() : undefined;
  const projectTitle =
    draftProject?.title ??
    (thread?.projectId && projectsById.get(thread.projectId)) ??
    (shellThread?.projectId && projectsById.get(shellThread.projectId)) ??
    "No project";
  const threadTitle = isDraft
    ? draftProject
      ? `New thread in ${draftProject.title}`
      : "New thread"
    : (thread?.title ?? shellThread?.title ?? "Select a thread");
  const currentSel = ctx.getCurrentModelSelection();
  const modelLabel = resolveModelDisplayLabel(liveServerConfig, currentSel);
  const allProviders = liveServerConfig?.providers ?? [];
  const activeProvider = allProviders.find((p) => p.instanceId === currentSel?.instanceId);
  const providerVisual: ProviderInstanceVisual = currentSel
    ? activeProvider
      ? resolveProviderInstanceVisual(activeProvider, allProviders, {
          model: currentSel.model,
        })
      : resolveProviderVisual(currentSel.instanceId, {
          model: currentSel.model,
        })
    : { icon: "sparkles", mark: "" };
  const modelIcon = providerVisual.icon;
  const providerMark = providerVisual.mark || undefined;
  const providerAccentCss =
    providerMark && providerVisual.accentColor
      ? `[data-role="t3.composer.pmark"] { background: ${providerVisual.accentColor}; color: ${providerVisual.accentForeground ?? "#ffffff"}; }`
      : "";
  if (
    typeof surface.stylesheet === "function" &&
    providerAccentCss !== (state.lastProviderAccentCss ?? "")
  ) {
    state.lastProviderAccentCss = providerAccentCss;
    surface.stylesheet("t3-ui-accent", providerAccentCss);
  }
  const providerLabel =
    activeProvider?.displayName ?? activeProvider?.badgeLabel ?? activeProvider?.driver;
  const branchLabel = isDraft
    ? (draftBranch ?? resolvedGitBranch ?? "main")
    : (thread?.branch ?? shellThread?.branch ?? resolvedGitBranch ?? undefined);
  const interactionMode = isDraft
    ? draftInteractionMode
    : (thread?.interactionMode ?? shellThread?.interactionMode ?? "default");
  const runtimeMode = isDraft
    ? draftRuntimeMode
    : (thread?.runtimeMode ?? shellThread?.runtimeMode ?? "auto-accept-edits");
  const isSettled = Boolean(shellThread?.settledAt);

  const visibleItems = projection?.visibleTurnItems ?? [];
  const authorLabel = modelLabel !== "—" ? modelLabel : "Assistant";
  const currentCwd = ctx.getCurrentCwd();
  const pendingRuntimeRequestIds = new Set<RuntimeRequestId>(
    (projection?.runtimeRequests ?? [])
      .filter((req) => req.status === "pending")
      .map((req) => req.id),
  );
  const pendingAsk = derivePendingAsk({
    visibleItems,
    pendingRuntimeRequestIds,
    hasActionableProposedPlan: Boolean(shellThread?.hasActionableProposedPlan),
    questionDrafts: state.questionDrafts,
    questionStepIndex: state.questionSteps,
    planComments: state.planComments,
    isRunning: running,
  });

  const turnItemCallbacks = buildTurnItemCallbacks({
    client,
    activeThreadId,
    authorLabel,
    currentCwd,
    isRemoteEnv,
    remoteSshHost,
    hour12: ctx.hour12,
    interactionMode,
    running,
    supportsWebNode: ctx.supportsWebNode,
    supportsDocNode: ctx.supportsDocNode,
    supportsJsonNode: ctx.supportsJsonNode,
    attachmentBlobs: assets.attachmentBlobs,
    assetUrls: assets.assetUrls,
    planComments: state.planComments,
    planEdits: state.planEdits,
    liveCommandOutputs: commandOutput.liveCommandOutputs,
    itemDetails: itemDetails.itemDetails,
    pendingRuntimeRequestIds,
    primaryPendingAskId: pendingAsk?.id ?? null,
    onOpenSecretSheet: (turnItemId) => ctx.openSecretSheet(turnItemId),
    collapsedOverrides: state.collapsedOverrides,
    questionDrafts: state.questionDrafts,
    questionAttachments: state.questionAttachments,
    questionSteps: state.questionSteps,
    consumePendingAttachments: ctx.consumePendingAttachments,
    secretDrafts: state.secretDrafts,
    draft,
    diffState: workspaceSheets.diffState,
    syncLiveCommandOutputSubs: ctx.syncLiveCommandOutputSubs,
    selectThread: ctx.selectThread,
    openRemoteSubagent: ctx.openRemoteSubagent,
    openFileViewerSheet: (filePath, line) => workspaceSheets.openFileViewerSheet(filePath, line),
    onSavePlan: ctx.quickFlows
      ? (markdown) => ctx.quickFlows?.openSavePlanModal(markdown)
      : undefined,
    onPlanEdit: ctx.onPlanEdit,
    onPlanResetEdit: ctx.onPlanResetEdit,
    onPlanEditingChange: ctx.onPlanEditingChange,
    onPlanComment: ctx.onPlanComment,
    onPlanUncomment: ctx.onPlanUncomment,
    loadDiffs: (tab) => workspaceSheets.loadDiffs(tab),
    forkCurrentThread: (runId) => actions.forkCurrentThread(runId),
    editAndRewindPrompt: (text, prevRunId) => actions.editAndRewindPrompt(text, prevRunId),
    openThreadShell: ctx.openThreadShell,
    queuePendingImage: (ev) => assets.queuePendingImage(ev),
    setModal: ctx.setModal,
    focusEditor: ctx.focusEditor,
    render: ctx.render,
    notify: (msg) => ctx.notify(msg),
    setError,
  });

  const activeRunIds = new Set<RunId>(
    (projection?.runs ?? []).filter((r) => isActiveRunStatus(r.status)).map((r) => r.id),
  );
  const transcriptCallbacks: TurnItemRenderCallbacks = {
    ...turnItemCallbacks,
    deferPendingRequestsToDock: true,
    activeRunIds,
    expandingDeferredCursors: state.expandingDeferredCursors,
    onExpandDeferredWork: (cursor) => void ctx.expandDeferredWork(cursor),
  };

  const dockRequestCallbacks: TurnItemRenderCallbacks = {
    ...turnItemCallbacks,
    pendingInDock: true,
  };
  const pendingRequestNodes = visibleItems
    .filter(
      (row) =>
        ((row.item.type === "approval_request" || row.item.type === "user_input_request") &&
          isRuntimeRequestTurnItemPending(row.item, pendingRuntimeRequestIds)) ||
        isSecretRequestTurnItemPending(row.item),
    )
    .map((row) => renderProjectedTurnItem(row, dockRequestCallbacks))
    .filter((node) => node !== null);

  const renderedItems = state.turnItemCache.renderList(
    visibleItems,
    transcriptCallbacks,
    state.assetsVersion,
    projection
      ? {
          runs: projection.runs,
          attempts: projection.attempts,
          providerTurns: projection.providerTurns,
        }
      : undefined,
  );
  const restartNotices = (projection?.runs ?? [])
    .filter(
      (r) =>
        Array.isArray(r.restartCancelledBackgroundWork) &&
        r.restartCancelledBackgroundWork.length > 0,
    )
    .map((r) => {
      const items = r.restartCancelledBackgroundWork!;
      const summary =
        items.length === 1
          ? `${items[0]!.kind}: ${items[0]!.label.slice(0, 72)}`
          : `${items.length} background tasks`;
      return (
        <rule
          key={`rcbw_${r.id}`}
          variant="line"
          icon="warn"
          tone="warning"
          label={
            [
              "Server restart cancelled background work",
              { t: ` · ${summary}`, s: ["muted"] },
            ] as unknown as string
          }
        />
      );
    });
  const combinedTranscriptItems = [...renderedItems, ...restartNotices];

  const mainBlocks = renderThreadMainBlocks({
    activeThreadId,
    draftMode,
    draftProject,
    draftWorkspaceMode,
    environmentLabel: client.descriptor.label,
    projection,
    threadTitle,
    projectTitle,
    branchLabel,
    renderedItems: combinedTranscriptItems,
    worktreeSetup: state.worktreeSetup,
    cancellingWorktreeSetup: state.cancellingWorktreeSetup,
    onCancelWorktreeSetup: client.cancelWorktreeSetup
      ? () => void ctx.cancelWorktreeSetup()
      : undefined,
    onRetryWorktreeSetup:
      client.retryWorkspacePreparation && ctx.quickFlows
        ? () => void ctx.quickFlows?.retryWorktreeSetup()
        : undefined,
    hasEarlierHistory: Boolean(
      threadState?.historyCursor && typeof client.getThreadHistoryPage === "function",
    ),
    loadingEarlierHistory: state.loadingEarlierHistory,
    onOpenThreadPicker: () => ctx.openThreadHub(),
    onOpenNewThread: () => ctx.openNewThreadDialog(),
    onSubmitSuggestion: (text) => void actions.submitText(text),
    onLoadEarlierTurns: () => void ctx.loadEarlierTurns(),
  });

  const mentionCandidates = activeModal === "none" ? search.getMentionCandidates() : [];
  const childShellsById = new Map(
    (shellSnapshot?.threads ?? []).map((t) => [t.id, { title: t.title }]),
  );
  const effortControl = resolveEffortControl(liveServerConfig, currentSel);
  const fastModeControl = resolveFastModeControl(liveServerConfig, currentSel);
  const providerCaps = resolveProviderCapabilities(liveServerConfig, currentSel);
  const extraModelOptions = resolveExtraModelOptions(liveServerConfig, currentSel);

  const allPrs =
    thread?.pullRequests && thread.pullRequests.length > 0
      ? thread.pullRequests
      : shellThread?.pullRequests && shellThread.pullRequests.length > 0
        ? shellThread.pullRequests
        : [];
  const linkedIssues = (thread?.issues ?? shellThread?.issues ?? []).slice(0, 3);
  const autoSettleEnabled = !shellThread?.autoSettleDisabledAt;

  const layerContent = renderThreadOverlayLayer(ctx, {
    projects,
    projectsById,
    childShellsById,
    projection,
    draftProject,
    threadTitle,
    modelLabel,
    branchLabel,
    runtimeMode,
    interactionMode,
    isSettled,
    isPinned: Boolean(shellThread?.pinnedAt),
    autoSettleEnabled,
    linkedPullRequests: allPrs,
    linkedIssues,
    currentCwd,
    effortControl,
    fastModeControl,
    extraModelOptions,
    supportedRuntimeModes: providerCaps.supportedRuntimeModes,
    supportsPlanMode: providerCaps.supportsPlanMode,
    mentionCandidates,
  });

  const activeRunObj = projection?.runs.findLast((r) => isActiveRunStatus(r.status));
  const activeRunId = activeRunObj?.id ?? activeThreadId ?? null;
  const forceStopArmed = actions.isForceStopArmed(running, activeRunId);
  const activeRunStartedAt = toEpochMs(
    activeRunObj?.startedAt ?? shellThread?.latestRunStartedAt ?? null,
  );
  const pendingBackgroundTasks = shellThread?.pendingBackgroundTasks ?? [];
  const activeWatchedPrs = allPrs.filter((pr) => Boolean(pr.watch && !pr.watch.stoppedAt));
  const primaryPr =
    activeWatchedPrs.find(
      (pr) => (pr.watch?.failedChecks?.length ?? 0) > 0 || pr.watch?.conflicting === true,
    ) ??
    activeWatchedPrs[0] ??
    allPrs[0] ??
    thread?.linkedPullRequest ??
    shellThread?.linkedPullRequest ??
    undefined;
  const waitingStartedAtMs = (() => {
    let earliest: number | null = null;
    for (const task of pendingBackgroundTasks) {
      const ms = toEpochMs(task.startedAt);
      if (ms !== null && (earliest === null || ms < earliest)) earliest = ms;
    }
    if (earliest !== null) return earliest;
    for (const pr of activeWatchedPrs) {
      const ms = toEpochMs(pr.watch?.startedAt ?? null);
      if (ms !== null && (earliest === null || ms < earliest)) earliest = ms;
    }
    if (earliest !== null) return earliest;
    return toEpochMs(
      shellThread?.latestRunCompletedAt ??
        projection?.runs.at(-1)?.completedAt ??
        shellThread?.activityRunStartedAt ??
        shellThread?.latestRunStartedAt ??
        null,
    );
  })();
  const { meter: ctxMeter, usage: ctxUsage } = deriveContextMeterAndUsage(projection);
  const hasDraftContent = draft.text.trim().length > 0 || pendingAttachments.length > 0;
  const isWorktree = Boolean(thread?.worktreePath ?? shellThread?.worktreePath);
  const checkoutKindLabel = isRemoteEnv
    ? isWorktree
      ? "Remote worktree"
      : "Remote checkout"
    : isWorktree
      ? "Worktree"
      : "Local checkout";
  const primaryIssue = linkedIssues[0];
  const activePlanFollowUp = resolveActivePlanFollowUp({
    projection,
    running,
    draftMode: isDraft,
    hasPendingRequests:
      pendingRequestNodes.length > 0 || (pendingAsk !== null && pendingAsk.kind !== "plan"),
    editingQueued: Boolean(state.editingQueuedRun),
    dismissedPlanItemIds: state.dismissedPlanFollowUpIds,
  });
  const providerLimitBanner = resolveProviderAndLimitBanner({
    serverConfig: liveServerConfig,
    modelSelection: currentSel,
    threadShell: shellThread ?? null,
    dismissedKeys: state.dismissedBannerKeys,
  });
  const bannerNodes: import("@stencil-hq/tern").JSX.Element[] = [];
  if (providerLimitBanner) {
    bannerNodes.push(
      renderProviderOrLimitBanner({
        banner: providerLimitBanner,
        onSwitchModel: () => ctx.openModelPicker(),
        onDismiss: () => {
          state.dismissedBannerKeys.add(providerLimitBanner.key);
          ctx.render();
        },
      }),
    );
  }
  if (state.editingQueuedRun && ctx.quickFlows) {
    bannerNodes.push(
      renderEditingQueuedBanner({
        onCancel: () => ctx.quickFlows?.cancelEditQueuedRun(),
      }),
    );
  } else if (activePlanFollowUp && activeThreadId) {
    bannerNodes.push(
      renderPlanFollowUpBanner({
        plan: activePlanFollowUp,
        draftEmpty: !hasDraftContent,
        onImplement: () => {
          state.dismissedPlanFollowUpIds.add(activePlanFollowUp.itemId);
          const prompt = formatImplementPlanPrompt(state.planEdits.get(activePlanFollowUp.itemId));
          void (async () => {
            try {
              if (interactionMode === "plan") {
                await client.setInteractionMode(activeThreadId, "default");
              }
              await client.sendMessage(activeThreadId, prompt, {
                dispatchMode: "auto",
              });
            } catch (err) {
              setError(err instanceof Error ? err.message : String(err));
              ctx.render();
            }
          })();
        },
        onDismiss: () => {
          state.dismissedPlanFollowUpIds.add(activePlanFollowUp.itemId);
          ctx.render();
        },
      }),
    );
  }
  const aboveComposerBanners =
    bannerNodes.length > 0 ? (
      <col key="above_banners" gap="xs">
        {bannerNodes}
      </col>
    ) : null;
  const parentThreadId = (thread?.lineage?.parentThreadId ??
    shellThread?.lineage?.parentThreadId ??
    null) as ThreadId | null;
  const parentThreadTitle =
    parentThreadId && shellSnapshot
      ? (shellSnapshot.threads.find((t) => t.id === parentThreadId)?.title ?? "Parent thread")
      : "Parent thread";
  const waitingChildren =
    activeThreadId && shellSnapshot && pendingRequestNodes.length === 0
      ? shellSnapshot.threads.filter(
          (t) =>
            t.deletedAt === null &&
            t.archivedAt === null &&
            t.lineage?.parentThreadId === activeThreadId &&
            t.pendingRuntimeRequest !== null,
        )
      : [];
  const firstWaitingChild = waitingChildren[0];
  const waitingChildThread = firstWaitingChild
    ? {
        id: firstWaitingChild.id,
        title: firstWaitingChild.title,
        kind:
          firstWaitingChild.pendingRuntimeRequest?.kind === "user_input"
            ? ("question" as const)
            : ("approval" as const),
        model: firstWaitingChild.modelSelection?.model,
        count: waitingChildren.length,
      }
    : null;

  surface.render({
    main: <col key="root">{mainBlocks}</col>,
    dock: renderThreadComposerDock({
      activeThreadId,
      draftMode: isDraft,
      draftLaunching,
      draftProjectTitle: draftProject?.title,
      draftWorkspaceMode,
      onOpenProjectPicker: () => ctx.openProjectPicker(),
      onToggleDraftWorkspaceMode: () => ctx.toggleDraftWorkspaceMode(),
      threadTitle,
      running,
      forceStopArmed,
      activeRunStartedAt,
      pendingBackgroundTasks,
      waitingStartedAtMs,
      bgDetailsOpen: ui.bgDetailsOpen,
      onToggleBgDetails: () => {
        ui.bgDetailsOpen = !ui.bgDetailsOpen;
        ctx.render();
      },
      projection,
      childShellsById,
      pendingRequestNodes,
      pendingAsk,
      waitingChildThread,
      parentThreadId,
      parentThreadTitle,
      pendingAttachments,
      draft,
      hasDraftContent,
      promptSuggestion: state.promptSuggestion,
      promptSuggestionsEnabled: liveServerConfig.settings?.promptSuggestionsEnabled !== false,
      dismissedPromptSuggestionRunIds: state.dismissedPromptSuggestionRunIds,
      interactionMode,
      runtimeMode,
      supportedRuntimeModes: providerCaps.supportedRuntimeModes,
      supportsPlanMode: providerCaps.supportsPlanMode,
      supportsTray: ctx.supportsTray,
      draftEditorMode: state.draftEditorMode,
      isSettled,
      isPinned: Boolean(shellThread?.pinnedAt),
      modelLabel,
      modelIcon,
      providerMark,
      providerLabel,
      effortControl,
      fastModeControl,
      isRemoteEnv,
      remoteSshHost,
      hostLabel: client.descriptor.label,
      hostUrl: client.endpoint.httpBaseUrl,
      currentCwd,
      checkoutKindLabel,
      ctxMeter,
      ctxUsage,
      primaryPr,
      primaryIssue,
      linkedIssues,
      branchLabel,
      reconnectingNotice: state.reconnectingNotice,
      lastError: state.lastError,
      onDismissError: () => {
        setError(null);
        ctx.render();
      },
      lastToast: state.lastToast,
      aboveComposerBanners,
      editingQueuedRunId: state.editingQueuedRun?.runId ?? null,
      hasActivePlanFollowUp: Boolean(activePlanFollowUp),
      stashedCount: ctx.stashedCount,
      onOpenStash: ctx.onOpenStash,
      onOpenContextBreakdown: ctx.quickFlows ? () => ctx.quickFlows?.openContextModal() : undefined,
      onStopRun: () => void actions.stopActiveRun(),
      onPromoteQueuedToSteer: (queuedRunId, targetRunId) => {
        if (!activeThreadId) return;
        void client.promoteQueuedToSteer(activeThreadId, queuedRunId, targetRunId).catch((err) => {
          setError(err instanceof Error ? err.message : String(err));
          ctx.render();
        });
      },
      onEditQueuedRun: ctx.quickFlows
        ? (queuedRunId, text) => ctx.quickFlows?.beginEditQueuedRun(queuedRunId, text)
        : undefined,
      onCancelQueuedRun: (queuedRunId) => {
        if (!activeThreadId) return;
        if (state.editingQueuedRun?.runId === queuedRunId) {
          ctx.quickFlows?.cancelEditQueuedRun();
        }
        void client.cancelQueuedRun(activeThreadId, queuedRunId).catch((err) => {
          setError(err instanceof Error ? err.message : String(err));
          ctx.render();
        });
      },
      onOpenAgentsSheet: () => ctx.openAgentsSheet(),
      onOpenChildThread: (childId) => void ctx.selectThread(childId),
      onOpenRemoteChild: ctx.openRemoteSubagent,
      onStopChildThread: (childId) => {
        void client.stopThread(childId).catch((err) => {
          setError(err instanceof Error ? err.message : String(err));
          ctx.render();
        });
      },
      onSelectParentThread: (parentId) => void ctx.selectThread(parentId),
      onRemovePendingAttachment: (id) => {
        const idx = pendingAttachments.findIndex((p) => p.id === id);
        if (idx >= 0) {
          pendingAttachments.splice(idx, 1);
          ctx.render();
        }
      },
      onFocusEditor: () => {
        state.editingPlanDocItemId = null;
        if (activeModal === "none") ctx.focusEditor();
      },
      onEditDraft: (ev) => {
        applyNativeEdit(draft, ev);
        actions.resetPromptHistoryNav();
        const draftKey = activeThreadId ?? (isDraft ? "__draft__" : null);
        if (draftKey) savedDrafts.set(draftKey, draft.text, draft.cursor);
        search.refreshMentions();
        ctx.render();
      },
      onUndoDraft: () => {
        if (undoDraft(draft)) {
          const draftKey = activeThreadId ?? (isDraft ? "__draft__" : null);
          if (draftKey) savedDrafts.set(draftKey, draft.text, draft.cursor);
          search.refreshMentions();
          ctx.render();
        }
      },
      onSendDraft: (text, mode) => {
        if (!mode) {
          const candidates = search.getMentionCandidates();
          if (search.getActiveMention() && candidates.length > 0) {
            const picked = candidates[search.mentionSelectedIdx] ?? candidates[0];
            if (picked) {
              search.pickMentionCandidate(picked);
              return;
            }
          }
          if (ctx.handleQuestionComposerSubmit?.(text)) {
            return;
          }
        }
        void actions.submitText(text, mode);
      },
      onAttachFiles: () => void workspaceSheets.openFilePickerForAttach(),
      onTogglePlanMode: () => void actions.togglePlanMode(),
      onOpenRuntimePicker: () => ctx.openRuntimePicker(),
      onPickRuntimeMode: (mode) => void actions.pickRuntimeMode(mode),
      onChangeDraftEditorMode: ctx.setDraftEditorMode,
      onToggleFastMode: () => void actions.toggleFastMode(),
      onOpenModelPicker: () => ctx.openModelPicker(),
      onOpenThreadPicker: () => ctx.openThreadHub(),
      onOpenPrefs: () => {
        ctx.quickFlows?.loadAgentTools();
        ctx.setModal("prefs");
      },
      onOpenConnectionPrefs: () => {
        ui.prefsPage = "connection";
        ui.prefsFocusRowId = undefined;
        ctx.quickFlows?.loadAgentTools();
        ctx.setModal("prefs");
      },
      onToggleSettle: () => void actions.toggleSettleThread(),
      onTogglePin: () => void actions.togglePinThread(),
      autoSettleEnabled,
      onToggleAutoSettle: ctx.quickFlows
        ? () => void ctx.quickFlows?.toggleAutoSettle()
        : undefined,
      onRenameThread: ctx.quickFlows ? () => ctx.quickFlows?.openRenameModal() : undefined,
      onFindInThread: ctx.quickFlows ? () => ctx.quickFlows?.openFindInThread() : undefined,
      onForkThread: () => void actions.forkCurrentThread(),
      onMarkUnread: () => {
        if (!activeThreadId) return;
        state.manuallyMarkedUnread = true;
        void client.markThreadUnread(activeThreadId).catch((err) => {
          setError(err instanceof Error ? err.message : String(err));
          ctx.render();
        });
      },
      onSnooze: () => ctx.openSnoozePicker(),
      onArchive: () => {
        if (!activeThreadId) return;
        void client.archiveThread(activeThreadId).catch((err) => {
          setError(err instanceof Error ? err.message : String(err));
          ctx.render();
        });
      },
      onDeleteThread: ctx.quickFlows ? () => ctx.quickFlows?.requestDeleteThread() : undefined,
      onNewThread: () => ctx.openNewThreadDialog(),
      onOpenShell: (cwd) => ctx.openThreadShell(cwd),
      onOpenBranchSheet: () => workspaceSheets.openBranchSheet("branches"),
      onQuestionPrevious: ctx.onQuestionPrevious,
      onQuestionAdvanceOrSubmit: ctx.onQuestionAdvanceOrSubmit,
      canAdvanceOrSubmitQuestion: ctx.canAdvanceOrSubmitQuestion?.(),
    }),
    layer: layerContent,
  });
}
