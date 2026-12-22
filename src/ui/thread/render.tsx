import type { Surface } from "@stencil-hq/tern";
import { isActiveRunStatus, type T3Backend } from "../../t3/backend.ts";
import { resolveProviderVisual } from "../../t3/inbox.ts";
import {
  toEpochMs,
  type ModelSelection,
  type OrchestrationV2ShellSnapshot,
  type ProjectId,
  type RuntimeRequestId,
  type ThreadId,
} from "../../t3/contracts.ts";
import { applyNativeEdit, undoDraft } from "../composer/draft.ts";
import {
  deriveContextMeterProps,
  resolveEffortControl,
  resolveExtraModelOptions,
  resolveFastModeControl,
  resolveModelDisplayLabel,
  resolveProviderCapabilities,
} from "../composer/ompDock.tsx";
import {
  isRuntimeRequestTurnItemPending,
  isSecretRequestTurnItemPending,
  renderProjectedTurnItem,
  type TurnItemRenderCallbacks,
} from "../turn/renderTurnItem.tsx";
import { openUrlInTern } from "../tern/ternBlocks.ts";
import type { ThreadActions } from "./actions.ts";
import type { ThreadAssetManager } from "./assets.ts";
import type { CommandOutputManager } from "./commandOutput.ts";
import { renderThreadComposerDock, type ComposerToastNotice } from "./composer.tsx";
import { renderThreadMainBlocks } from "./helpers.tsx";
import { buildTurnItemCallbacks } from "./itemCallbacks.ts";
import type { ThreadModalKind } from "./keys.ts";
import { renderThreadOverlayLayer } from "./overlays.tsx";
import type { ThreadSearchController } from "./search.ts";
import { isDraftActive, type ThreadPaneState, type ThreadPickerUiState } from "./state.ts";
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
  readonly state: ThreadPaneState;
  readonly assets: ThreadAssetManager;
  readonly commandOutput: CommandOutputManager;
  readonly workspaceSheets: WorkspaceSheetsController;
  readonly search: ThreadSearchController;
  readonly actions: ThreadActions;
  readonly ensureDraftDefaults: () => void;
  readonly getDraftProject: () => OrchestrationV2ShellSnapshot["projects"][number] | undefined;
  readonly getCurrentCwd: () => string | null;
  readonly getCurrentModelSelection: () => ModelSelection | undefined;
  readonly getCurrentModelId: () => string | undefined;
  readonly isCurrentThreadRunning: () => boolean;
  readonly syncLiveCommandOutputSubs: () => void;
  readonly selectThread: (threadId: ThreadId) => Promise<void>;
  readonly loadEarlierTurns: () => Promise<void>;
  readonly openNewThreadDialog: () => void;
  readonly openProjectPicker: () => void;
  readonly pickDraftProject: (projectId: ProjectId) => void;
  readonly toggleDraftWorkspaceMode: () => void;
  readonly openModelPicker: () => void;
  readonly openRuntimePicker: () => void;
  readonly openAgentsSheet: () => void;
  readonly openThreadShell: (cwd: string) => void;
  readonly openDiffFileInEditor: (relPath: string) => void;
  readonly askAboutDiffFile: (relPath: string) => void;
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
  const activeProvider = liveServerConfig?.providers.find(
    (p) => p.instanceId === currentSel?.instanceId,
  );
  const modelIcon = currentSel
    ? resolveProviderVisual(activeProvider?.driver ?? currentSel.instanceId, {
        model: currentSel.model,
      }).icon
    : "sparkles";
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

  const turnItemCallbacks = buildTurnItemCallbacks({
    client,
    activeThreadId,
    authorLabel,
    currentCwd,
    isRemoteEnv,
    remoteSshHost,
    interactionMode,
    running,
    supportsWebNode: ctx.supportsWebNode,
    supportsDocNode: ctx.supportsDocNode,
    supportsJsonNode: ctx.supportsJsonNode,
    attachmentBlobs: assets.attachmentBlobs,
    assetUrls: assets.assetUrls,
    planComments: state.planComments,
    liveCommandOutputs: commandOutput.liveCommandOutputs,
    pendingRuntimeRequestIds,
    collapsedOverrides: state.collapsedOverrides,
    questionDrafts: state.questionDrafts,
    secretDrafts: state.secretDrafts,
    draft,
    diffState: workspaceSheets.diffState,
    syncLiveCommandOutputSubs: ctx.syncLiveCommandOutputSubs,
    selectThread: ctx.selectThread,
    openFileViewerSheet: (filePath, line) => workspaceSheets.openFileViewerSheet(filePath, line),
    loadDiffs: (tab) => workspaceSheets.loadDiffs(tab),
    forkCurrentThread: (runId) => actions.forkCurrentThread(runId),
    openThreadShell: ctx.openThreadShell,
    queuePendingImage: (ev) => assets.queuePendingImage(ev),
    setModal: ctx.setModal,
    focusEditor: ctx.focusEditor,
    render: ctx.render,
    notify: (msg) => ctx.notify(msg),
    setError,
  });

  const transcriptCallbacks: TurnItemRenderCallbacks = {
    ...turnItemCallbacks,
    deferPendingRequestsToDock: true,
  };

  const pendingRequestNodes = visibleItems
    .filter(
      (row) =>
        ((row.item.type === "approval_request" || row.item.type === "user_input_request") &&
          isRuntimeRequestTurnItemPending(row.item, pendingRuntimeRequestIds)) ||
        isSecretRequestTurnItemPending(row.item),
    )
    .map((row) => renderProjectedTurnItem(row, turnItemCallbacks))
    .filter((node) => node !== null);

  const renderedItems = state.turnItemCache.renderList(
    visibleItems,
    transcriptCallbacks,
    state.assetsVersion,
  );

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
    renderedItems,
    hasEarlierHistory: Boolean(threadState?.historyCursor && client.getThreadHistoryPage),
    loadingEarlierHistory: state.loadingEarlierHistory,
    onOpenThreadPicker: () => search.openThreadPicker(),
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
  const waitingStartedAtMs = (() => {
    let earliest: number | null = null;
    for (const task of pendingBackgroundTasks) {
      const ms = toEpochMs(task.startedAt);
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
  const ctxMeter = deriveContextMeterProps(projection);
  const hasDraftContent = draft.text.trim().length > 0 || pendingAttachments.length > 0;
  const isWorktree = Boolean(thread?.worktreePath ?? shellThread?.worktreePath);
  const checkoutKindLabel = isRemoteEnv
    ? isWorktree
      ? "Remote worktree"
      : "Remote checkout"
    : isWorktree
      ? "Worktree"
      : "Local checkout";
  const primaryPr =
    shellThread?.pullRequests?.[0] ??
    (shellThread?.linkedPullRequest
      ? {
          number: shellThread.linkedPullRequest.number,
          url: shellThread.linkedPullRequest.url,
          snapshot: undefined,
        }
      : undefined);
  const primaryIssue = !primaryPr ? shellThread?.issues?.[0] : undefined;
  const parentThreadId = (thread?.lineage?.parentThreadId ??
    shellThread?.lineage?.parentThreadId ??
    null) as ThreadId | null;
  const parentThreadTitle =
    parentThreadId && shellSnapshot
      ? (shellSnapshot.threads.find((t) => t.id === parentThreadId)?.title ?? "Parent thread")
      : "Parent thread";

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
      visibleItems,
      childShellsById,
      pendingRequestNodes,
      parentThreadId,
      parentThreadTitle,
      pendingAttachments,
      draft,
      hasDraftContent,
      promptSuggestion: state.promptSuggestion,
      interactionMode,
      runtimeMode,
      modelLabel,
      modelIcon,
      effortControl,
      fastModeControl,
      isRemoteEnv,
      remoteSshHost,
      hostLabel: client.descriptor.label,
      hostUrl: client.endpoint.httpBaseUrl,
      currentCwd,
      checkoutKindLabel,
      ctxMeter,
      primaryPr,
      primaryIssue,
      branchLabel,
      reconnectingNotice: state.reconnectingNotice,
      lastError: state.lastError,
      onDismissError: () => {
        setError(null);
        ctx.render();
      },
      lastToast: state.lastToast,
      findOpen: activeModal === "find",
      findQuery: search.findQuery,
      findLoading: search.isFindLoading(),
      findResult: search.getFindResult(),
      onClearFind: () => {
        search.findQuery = "";
        search.clearFindResult();
        ctx.render();
      },
      onStepFind: (offset) => {
        search.runInThreadFind(search.findQuery, {
          index: search.getFindResult()?.activeIndex ?? 0,
          offset,
        });
      },
      onCloseFind: () => ctx.setModal("none"),
      onStopRun: () => void actions.stopActiveRun(),
      onPromoteQueuedToSteer: (queuedRunId, targetRunId) => {
        if (!activeThreadId) return;
        void client
          .promoteQueuedToSteer(activeThreadId, queuedRunId, targetRunId)
          .then(() => ctx.notify("Promoted queued message to steer"))
          .catch((err) => {
            setError(err instanceof Error ? err.message : String(err));
            ctx.render();
          });
      },
      onCancelQueuedRun: (queuedRunId) => {
        if (!activeThreadId) return;
        void client
          .cancelQueuedRun(activeThreadId, queuedRunId)
          .then(() => ctx.notify("Cancelled queued message"))
          .catch((err) => {
            setError(err instanceof Error ? err.message : String(err));
            ctx.render();
          });
      },
      onOpenAgentsSheet: () => ctx.openAgentsSheet(),
      onOpenChildThread: (childId) => void ctx.selectThread(childId),
      onStopChildThread: (childId) => {
        void client
          .stopThread(childId)
          .then(() => ctx.notify("Stopped subagent"))
          .catch((err) => {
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
        if (activeModal === "none") ctx.focusEditor();
      },
      onEditDraft: (ev) => {
        applyNativeEdit(draft, ev);
        actions.resetPromptHistoryNav();
        if (activeThreadId) savedDrafts.set(activeThreadId, draft.text, draft.cursor);
        search.refreshMentions();
        ctx.render();
      },
      onUndoDraft: () => {
        if (undoDraft(draft)) {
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
        }
        void actions.submitText(text, mode);
      },
      onAttachFiles: () => void workspaceSheets.openFilePickerForAttach(),
      onTogglePlanMode: () => void actions.togglePlanMode(),
      onOpenRuntimePicker: () => ctx.openRuntimePicker(),
      onToggleFastMode: () => void actions.toggleFastMode(),
      onOpenModelPicker: () => ctx.openModelPicker(),
      onOpenThreadPicker: () => search.openThreadPicker(),
      onOpenPrefs: () => ctx.setModal("prefs"),
      onOpenShell: (cwd) => ctx.openThreadShell(cwd),
      onOpenUrl: (url) => openUrlInTern(url, "beside"),
      onOpenBranchSheet: () => workspaceSheets.openBranchSheet("branches"),
    }),
    layer: layerContent,
  });
}
