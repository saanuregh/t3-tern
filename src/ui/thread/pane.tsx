import { connect, type Key, type Surface } from "@stencil-hq/tern";
import pkg from "../../../package.json";
import {
  extractAvailableModels,
  isActiveRunStatus,
  resolveDefaultModelSelection,
  type T3Backend,
  type T3SubscriptionHandle,
} from "../../t3/backend.ts";
import type {
  ModelSelection,
  OrchestrationV2RemoteTaskChild,
  ProjectId,
  ThreadId,
} from "../../t3/contracts.ts";
import { isLoopbackUrl } from "../../t3/discover.ts";
import { loadSavedEnvironments, syncPeerLinkedEnvironments } from "../../t3/environments.ts";
import { createT3DriftTracker } from "../../t3/health.ts";
import {
  mergeDeferredHistoryPage,
  prependThreadHistory,
  type ThreadStreamState,
} from "../../t3/reducers.ts";
import { createOsc5522ClipboardController } from "../composer/clipboardPaste.ts";
import { clearDraft, createDraft, insertDraftText } from "../composer/draft.ts";
import {
  loadDraftEditorMode,
  saveDraftEditorMode,
  startDraftEditorSession,
  type DraftEditorMode,
  type DraftEditorSession,
} from "../composer/draftEditor.ts";
import { createThreadDraftStore } from "../composer/draftStore.ts";
import { createPromptStashStore, formatStashPreview } from "../composer/stashStore.ts";
import {
  extractLatestTodoPhases,
  resolveEffortControl,
  resolveProviderCapabilities,
  resolveVisiblePromptSuggestion,
} from "../composer/ompDock.tsx";
import { sortThreadsForPicker, threadStatusBadge } from "../overlays/modals.tsx";
import {
  openPathInTern,
  openRemoteFileViaSsh,
  openThreadInTern,
  runTernPluginAction,
  writeOsc2,
  writeOsc7,
  writeOsc99,
  writeOsc7501,
} from "../tern/ternBlocks.ts";
import { createRenderScheduler, TurnItemRenderCache } from "../turn/cache.ts";
import { formatImplementPlanPrompt } from "../turn/renderTurnItem.tsx";
import { resolveActivePlanFollowUp } from "../composer/banners.tsx";
import { createThreadActions } from "./actions.ts";
import { createThreadQuickFlows } from "./quickFlows.ts";
import { createThreadAssetManager, writeOsc52Copy } from "./assets.ts";
import { createCommandOutputManager } from "./commandOutput.ts";
import { createCheckpointRestore } from "./checkpointRestore.ts";
import { createItemDetailManager } from "./itemDetails.ts";
import { THREAD_SURFACE_CSS, type ComposerToastNotice } from "./composer.tsx";
import {
  applyPlanCommentEvent,
  applyPlanUncommentEvent,
  openThreadShellForEnv,
  readGitBranchForCwd,
  resolveRemoteSshHost,
} from "./helpers.tsx";
import {
  dispatchSheetPaste,
  dispatchThreadGlobalKey,
  dispatchThreadModalKey,
  type PaletteItem,
  type ThreadModalKeyContext,
  type ThreadModalKind,
} from "./keys.ts";
import type { ThreadActionHandlers, ThreadActionId } from "../keys/threadActions.ts";
import { createPaneAskAndPalette } from "./paneAskAndPalette.ts";
import { renderThreadSurface } from "./render.tsx";
import { createThreadSearchController } from "./search.ts";
import { isDraftActive, type ThreadPaneState } from "./state.ts";
import { createWorkspaceSheetsController } from "./workspaceSheets.ts";

export interface InitialDraftOptions {
  readonly projectId?: ProjectId;
  readonly workspaceMode?: "root" | "worktree";
  readonly branch?: string;
}

export interface ThreadPaneOptions {
  readonly client: T3Backend;
  readonly sshHost?: string;
  readonly initialThreadId?: ThreadId;
  readonly initialDraft?: InitialDraftOptions;
  readonly autoSelectLatest?: boolean;
  readonly includeSettled?: boolean;
  /** When true, this tab stays pinned to its thread and ignores global mux nav switches. */
  readonly pinned?: boolean;
}

export async function runThreadPane(options: ThreadPaneOptions): Promise<void> {
  const { client } = options;
  const isRemoteEnv = !isLoopbackUrl(client.endpoint.httpBaseUrl);
  const remoteSshHost = resolveRemoteSshHost(
    client.endpoint.httpBaseUrl,
    isRemoteEnv,
    options.sshHost,
  );

  let onClipboardImage:
    | ((ev: {
        readonly mimeType: string;
        readonly bytes: Uint8Array;
        readonly name: string;
      }) => void)
    | null = null;
  let onClipboardText: ((text: string) => void) | null = null;

  const clipboard = createOsc5522ClipboardController({
    onImagePaste: (ev) => onClipboardImage?.(ev),
    onTextPaste: (text) => onClipboardText?.(text),
  });

  const session = await connect({
    app: "t3-tern",
    version: pkg.version,
    features: ["edit", "undo", "send"],
    input: process.stdin,
    output: process.stdout,
    exitHooks: true,
  });

  if (!session) {
    clipboard.disable();
    const snapshot = await client.waitForShellSnapshot();
    const projectsById = new Map(snapshot.projects.map((p) => [p.id, p.title]));
    const threads = sortThreadsForPicker(snapshot.threads).slice(0, 20);
    console.log(
      `t3-tern: Tern Surface Protocol not detected (run inside Tern for native UI). Connected to ${client.descriptor.label} (${snapshot.projects.length} projects, ${snapshot.threads.length} threads).`,
    );
    for (const thread of threads) {
      const project = projectsById.get(thread.projectId) ?? "No project";
      console.log(
        `  [${threadStatusBadge(thread).text}] ${project} — ${thread.title} (${thread.id})`,
      );
    }
    return;
  }

  clipboard.enable();

  const surface: Surface = session.open({
    mode: "inline",
    role: "omp.session",
    chat: true,
    font: "sans",
    title: `T3 Code · ${client.descriptor.label}`,
    closable: true,
  });
  surface.stylesheet("t3-ui", THREAD_SURFACE_CSS);

  const EDITOR_NODE_ID = "dock.composer.line.ed";
  const focusEditor = (): void => {
    surface.focus(EDITOR_NODE_ID);
  };

  const state: ThreadPaneState = {
    liveServerConfig: client.serverConfig,
    availableModels: extractAvailableModels(client.serverConfig),
    shellSnapshot: null,
    activeThreadId: options.initialThreadId ?? null,
    threadState: null,
    loadedHistoryPages: [],
    loadingEarlierHistory: false,
    loadedDeferredPages: [],
    expandingDeferredCursors: new Set(),
    worktreeSetup: null,
    cancellingWorktreeSetup: false,
    reconnectingNotice: null,
    lastError: null,
    lastToast: null,
    activeModal: "none",
    resolvedGitBranch: null,
    resolvedGitBranchCwd: null,
    promptSuggestion: null,
    dismissedPromptSuggestionRunIds: new Set(),
    dismissedPlanFollowUpIds: new Set(),
    dismissedBannerKeys: new Set(),
    editingQueuedRun: null,
    manuallyMarkedUnread: false,
    assetsVersion: 0,
    draftMode: Boolean(options.initialDraft && !options.initialThreadId),
    draftProjectId: options.initialDraft?.projectId ?? null,
    draftWorkspaceMode: options.initialDraft?.workspaceMode ?? "root",
    draftBranch: options.initialDraft?.branch?.trim() || null,
    draftModelSelection: null,
    draftRuntimeMode: "auto-accept-edits",
    draftInteractionMode: "default",
    draftEditorMode: loadDraftEditorMode(),
    draftLaunching: false,
    ui: {
      paletteQuery: "",
      paletteSelectedId: undefined,
      prefsPage: "thread",
      prefsFocusRowId: undefined,
      agentsFilter: "all",
      agentsSelectedId: undefined,
      agentsExpandedId: null,
      bgDetailsOpen: false,
      modelPickerQuery: "",
      modelPickerScope: "all",
      modelPickerSelectedId: undefined,
      effortPickerSelectedId: undefined,
      runtimePickerSelected: "auto-accept-edits",
      projectPickerQuery: "",
      projectPickerSelectedId: undefined,
      secretItemId: null,
      secretFocusedFieldIdx: 0,
    },
    draft: createDraft(),
    savedDrafts: createThreadDraftStore(),
    collapsedOverrides: new Map(),
    questionDrafts: new Map(),
    questionSteps: new Map(),
    questionAttachments: new Map(),
    secretDrafts: new Map(),
    planComments: new Map(),
    planEdits: new Map(),
    editingPlanDocItemId: null,
    turnItemCache: new TurnItemRenderCache(),
  };

  const { ui, draft, savedDrafts } = state;
  const promptStash = createPromptStashStore();
  const driftTracker = createT3DriftTracker(client.descriptor);
  let activeDraftEditor: DraftEditorSession | null = null;

  const disposeDraftEditor = (): void => {
    if (activeDraftEditor) {
      activeDraftEditor.dispose();
      activeDraftEditor = null;
    }
  };

  const setDraftEditorMode = (mode: DraftEditorMode): void => {
    state.draftEditorMode = mode;
    saveDraftEditorMode(mode);
    render();
  };

  void client
    .getServerConfig()
    .then((cfg) => {
      state.liveServerConfig = cfg;
      state.availableModels = extractAvailableModels(cfg);
      render();
    })
    .catch(() => {});

  let threadSub: T3SubscriptionHandle | null = null;
  let promptSuggestionSub: T3SubscriptionHandle | null = null;
  let worktreeSetupSub: T3SubscriptionHandle | null = null;
  let threadSwitchSeq = 0;
  let toastSeq = 0;
  let planCommentSeq = 0;
  let lastOscState: "idle" | "working" | "blocked" | "done" | "error" | null = null;
  let lastOscSig: string | null = null;
  let lastWorkingSinceMs: number | null = null;
  let lastOscCwd: string | null = null;
  let lastOscTitle: string | null = null;
  let paneVisible = true;
  let lastVisitedStamp: string | null = null;
  let allToolsFolded = false;

  const supportsWebNode = session.caps.kinds.includes("web");
  const supportsDocNode = session.caps.kinds.includes("doc");
  const supportsJsonNode = session.caps.kinds.includes("json");
  const paneSourceId = `pane_${crypto.randomUUID().slice(0, 8)}`;

  const activeShellThread = () =>
    state.activeThreadId && state.shellSnapshot
      ? state.shellSnapshot.threads.find((t) => t.id === state.activeThreadId)
      : undefined;

  const persistCurrentDraft = (): void => {
    const draftKey = state.activeThreadId ?? (state.draftMode ? "__draft__" : null);
    if (!draftKey) return;
    if (draft.text.length > 0) savedDrafts.set(draftKey, draft.text, draft.cursor);
    else savedDrafts.delete(draftKey);
  };

  const closeSubscription = async (sub: T3SubscriptionHandle | null): Promise<null> => {
    if (sub) await sub.close().catch(() => {});
    return null;
  };

  const notify = (message: string, opts?: Omit<ComposerToastNotice, "id" | "text">): void => {
    state.lastToast = { id: ++toastSeq, text: message, ...opts };
    render();
  };

  const openThreadShell = (cwd: string): void => {
    openThreadShellForEnv(cwd, { isRemoteEnv, remoteSshHost, onNotify: (msg) => notify(msg) });
  };

  const openRemoteSubagent = (remote: OrchestrationV2RemoteTaskChild): void => {
    if (remote.environmentId === client.descriptor.environmentId) {
      void selectThread(remote.threadId);
      return;
    }
    const findSaved = () =>
      loadSavedEnvironments().find(
        (e) => e.id === remote.environmentId || e.label === remote.label,
      );
    const existing = findSaved();
    if (existing) {
      openThreadInTern(remote.threadId, { environmentId: existing.id, placement: "beside" });
      return;
    }
    void syncPeerLinkedEnvironments(client)
      .then(() => {
        const synced = findSaved();
        if (synced) {
          openThreadInTern(remote.threadId, { environmentId: synced.id, placement: "beside" });
        } else {
          notify(
            `Remote host "${remote.label}" is not paired locally — pair it via t3-tern env add`,
            { tone: "warning" },
          );
        }
      })
      .catch((err) => {
        notify(
          `Could not reach peer "${remote.label}": ${err instanceof Error ? err.message : String(err)}`,
          { tone: "warning" },
        );
      });
  };

  const setModal = (next: ThreadModalKind): void => {
    if (next !== "none") state.editingPlanDocItemId = null;
    state.activeModal = next;
    render();
    if (next === "none") focusEditor();
    else surface.focus(null);
  };

  const getDraftProject = () => {
    const projects = state.shellSnapshot?.projects ?? [];
    if (projects.length === 0) return undefined;
    return (
      (state.draftProjectId ? projects.find((p) => p.id === state.draftProjectId) : undefined) ??
      projects.find((p) => p.title !== "No project") ??
      projects[0]
    );
  };

  const ensureDraftDefaults = (): void => {
    if (!state.draftMode) return;
    const proj = getDraftProject();
    if (proj && !state.draftProjectId) state.draftProjectId = proj.id;
    if (!state.draftModelSelection) {
      state.draftModelSelection = resolveDefaultModelSelection(
        state.availableModels,
        proj?.defaultModelSelection,
      );
    }
  };

  const getCurrentCwd = (): string | null => {
    if (isDraftActive(state)) return getDraftProject()?.workspaceRoot ?? null;
    const thread = state.threadState?.projection?.thread;
    const shellThread = activeShellThread();
    const worktree = thread?.worktreePath ?? shellThread?.worktreePath;
    if (worktree) return worktree;
    const projectId = thread?.projectId ?? shellThread?.projectId;
    if (!projectId || !state.shellSnapshot) return null;
    return state.shellSnapshot.projects.find((p) => p.id === projectId)?.workspaceRoot ?? null;
  };

  const getCurrentModelSelection = (): ModelSelection | undefined => {
    if (isDraftActive(state)) {
      ensureDraftDefaults();
      return state.draftModelSelection ?? undefined;
    }
    return (
      state.threadState?.projection?.thread.modelSelection ?? activeShellThread()?.modelSelection
    );
  };

  const getCurrentModelId = (): string | undefined => {
    const sel = getCurrentModelSelection();
    return sel ? `${sel.instanceId}::${sel.model}` : undefined;
  };

  const getCurrentEffortControl = () =>
    resolveEffortControl(state.liveServerConfig, getCurrentModelSelection());

  const isCurrentThreadRunning = (): boolean =>
    isActiveRunStatus(activeShellThread()?.status) ||
    (state.threadState?.projection?.runs.some((run) => isActiveRunStatus(run.status)) ?? false);

  const commandOutput = createCommandOutputManager({
    client,
    getActiveThreadId: () => state.activeThreadId,
    onUpdate: () => scheduleRender(),
  });
  const itemDetails = createItemDetailManager({
    client,
    onUpdate: () => scheduleRender(),
  });
  const syncLiveCommandOutputSubs = (): void => {
    commandOutput.sync(
      state.activeThreadId,
      state.threadState?.projection,
      state.collapsedOverrides,
    );
    itemDetails.sync(
      state.threadState?.projection,
      (id) =>
        state.collapsedOverrides.get(`ti_${id}`) === false &&
        !commandOutput.liveCommandOutputs.get(id),
    );
  };

  const assets = createThreadAssetManager({
    client,
    session,
    isRemoteEnv,
    onUpdate: () => {
      state.assetsVersion += 1;
      scheduleRender();
    },
    onNotify: (msg) => notify(msg),
    onError: (msg) => {
      state.lastError = msg;
    },
  });

  const syncPaneCwd = (): void => {
    const cwd = getCurrentCwd();
    if (!isRemoteEnv && cwd) {
      if (cwd !== state.resolvedGitBranchCwd) {
        state.resolvedGitBranchCwd = cwd;
        state.resolvedGitBranch = null;
        void readGitBranchForCwd(cwd).then((branch) => {
          if (cwd !== state.resolvedGitBranchCwd) return;
          state.resolvedGitBranch = branch;
          render();
        });
      }
      if (cwd !== lastOscCwd) {
        lastOscCwd = cwd;
        writeOsc7(cwd);
      }
    }
    const thread = state.threadState?.projection?.thread;
    const shellThread = activeShellThread();
    const title = thread?.title ?? shellThread?.title;
    const projectId = thread?.projectId ?? shellThread?.projectId;
    const projectTitle =
      projectId && state.shellSnapshot
        ? state.shellSnapshot.projects.find((p) => p.id === projectId)?.title
        : undefined;
    const envPrefix = isRemoteEnv ? `[${client.descriptor.label}] ` : "";
    const draftProj = isDraftActive(state) ? getDraftProject() : undefined;
    const nextTitle = isDraftActive(state)
      ? draftProj
        ? `${envPrefix}New thread · ${draftProj.title}`
        : `${envPrefix}New thread`
      : title
        ? projectTitle
          ? `${envPrefix}${projectTitle} · ${title}`
          : `${envPrefix}${title}`
        : `T3 Code · ${client.descriptor.label}`;
    if (nextTitle !== lastOscTitle) {
      lastOscTitle = nextTitle;
      writeOsc2(nextTitle);
    }
  };

  const preloadImageAttachments = (): void => {
    assets.preloadTurnMedia(
      state.threadState?.projection?.visibleTurnItems,
      state.activeThreadId,
      getCurrentCwd(),
    );
  };

  const openModelPicker = (): void => {
    ui.modelPickerQuery = "";
    ui.modelPickerScope = "all";
    ui.modelPickerSelectedId =
      getCurrentModelId() ?? state.availableModels.find((m) => m.ready)?.id;
    ui.effortPickerSelectedId = getCurrentEffortControl()?.currentId;
    setModal("models");
  };

  const openRuntimePicker = (): void => {
    const supported = resolveProviderCapabilities(
      state.liveServerConfig,
      getCurrentModelSelection(),
    ).supportedRuntimeModes;
    const currentMode = isDraftActive(state)
      ? state.draftRuntimeMode
      : (state.threadState?.projection?.thread.runtimeMode ??
        activeShellThread()?.runtimeMode ??
        "auto-accept-edits");
    ui.runtimePickerSelected = supported.includes(currentMode)
      ? currentMode
      : (supported[0] ?? "auto-accept-edits");
    setModal("runtime");
  };

  const openAgentsSheet = (): void => {
    ui.agentsFilter = "all";
    ui.agentsExpandedId = null;
    setModal("agents");
  };

  const toggleFoldAllTools = (): void => {
    const rows = state.threadState?.projection?.visibleTurnItems ?? [];
    allToolsFolded = !allToolsFolded;
    const foldableTypes = new Set([
      "reasoning",
      "command_execution",
      "file_change",
      "file_search",
      "dynamic_tool",
    ]);
    for (const row of rows) {
      if (foldableTypes.has(row.item.type)) {
        state.collapsedOverrides.set(`ti_${row.sourceItemId}`, allToolsFolded);
      }
    }
    syncLiveCommandOutputSubs();
    render();
  };

  const openDiffFileInEditor = (relPath: string): void => {
    const cwd = getCurrentCwd();
    if (!isRemoteEnv) {
      openPathInTern(relPath, { cwd });
    } else if (client.readProjectFile && cwd) {
      workspaceSheets.openFileViewerSheet(relPath);
    } else if (remoteSshHost) {
      openRemoteFileViaSsh(remoteSshHost, relPath, { cwd, placement: "beside" });
    } else {
      writeOsc52Copy(cwd ? `${cwd}/${relPath}` : relPath);
      notify("Copied remote path (set --ssh <host> to open via SSH)");
    }
  };

  const askAboutDiffFile = (relPath: string): void => {
    const prefix = draft.text.trim().length > 0 ? `${draft.text.trimEnd()}\n\n` : "";
    draft.text = `${prefix}Regarding @${relPath} — `;
    draft.cursor = draft.text.length;
    setModal("none");
    focusEditor();
  };

  const enterDraftMode = async (opts?: {
    readonly projectId?: ProjectId | null;
    readonly workspaceMode?: "root" | "worktree";
    readonly branch?: string | null;
  }): Promise<void> => {
    const switchSeq = ++threadSwitchSeq;
    const wasDraft = isDraftActive(state);
    if (state.activeThreadId || wasDraft) {
      persistCurrentDraft();
    }
    disposeDraftEditor();
    const prevThreadSub = threadSub;
    const prevPromptSub = promptSuggestionSub;
    const prevWorktreeSub = worktreeSetupSub;
    threadSub = null;
    promptSuggestionSub = null;
    worktreeSetupSub = null;
    await closeSubscription(prevThreadSub);
    await closeSubscription(prevPromptSub);
    await closeSubscription(prevWorktreeSub);
    if (switchSeq !== threadSwitchSeq) return;

    if (!wasDraft) {
      const restored = savedDrafts.get("__draft__");
      if (restored) {
        draft.text = restored.text;
        draft.cursor = restored.cursor;
        draft.undoStack.length = 0;
      } else {
        clearDraft(draft);
      }
    }
    assets.pendingAttachments.length = 0;
    search.clearMentions();
    commandOutput.clear();
    itemDetails.clear();
    checkpointRestore.clear();
    state.activeThreadId = null;
    state.threadState = null;
    state.promptSuggestion = null;
    state.worktreeSetup = null;
    state.cancellingWorktreeSetup = false;
    state.loadedDeferredPages = [];
    state.expandingDeferredCursors.clear();
    state.activeModal = "none";
    state.lastError = null;
    ui.bgDetailsOpen = false;
    state.draftMode = true;
    state.draftLaunching = false;
    if (opts?.projectId !== undefined) state.draftProjectId = opts.projectId;
    if (opts?.workspaceMode) state.draftWorkspaceMode = opts.workspaceMode;
    state.draftBranch = opts?.branch?.trim() || null;
    ensureDraftDefaults();
    syncPaneCwd();
    render();
    focusEditor();
  };

  const openProjectPicker = (): void => {
    ui.projectPickerQuery = "";
    ui.projectPickerSelectedId = getDraftProject()?.id;
    setModal("projects");
  };

  const pickDraftProject = (projectId: ProjectId): void => {
    state.draftProjectId = projectId;
    state.draftBranch = null;
    state.resolvedGitBranchCwd = null;
    state.resolvedGitBranch = null;
    const proj = state.shellSnapshot?.projects.find((p) => p.id === projectId);
    if (proj?.defaultModelSelection && !state.draftModelSelection) {
      state.draftModelSelection = proj.defaultModelSelection;
    }
    setModal("none");
    syncPaneCwd();
  };

  const toggleDraftWorkspaceMode = (): void => {
    state.draftWorkspaceMode = state.draftWorkspaceMode === "worktree" ? "root" : "worktree";
    render();
  };

  const openNewThreadDialog = (): void => {
    const curProjectId =
      state.threadState?.projection?.thread.projectId ??
      activeShellThread()?.projectId ??
      getDraftProject()?.id ??
      null;
    if (options.pinned && process.env.TERN_PANE) {
      void runTernPluginAction("plugin.t3code.new_thread").then((handled) => {
        if (handled) return;
        if (client.viaMux) {
          const src = curProjectId ? `triage:new:${curProjectId}` : "triage:new";
          void client
            .notifyActiveThread?.(state.activeThreadId ?? ("draft" as ThreadId), src)
            .catch(() => {});
        } else {
          void enterDraftMode({ projectId: curProjectId });
        }
      });
      return;
    }
    if (options.pinned && client.viaMux) {
      const src = curProjectId ? `triage:new:${curProjectId}` : "triage:new";
      void client
        .notifyActiveThread?.(state.activeThreadId ?? ("draft" as ThreadId), src)
        .catch(() => {});
      return;
    }
    void enterDraftMode({ projectId: curProjectId });
  };

  const updateOscStatus = (): void => {
    const shellThread = activeShellThread();
    const projection = state.threadState?.projection;
    const label = projection?.thread.title ?? shellThread?.title ?? "T3 Code";
    const pendingAsk = askAndPalette.getCurrentPendingAsk();
    const hasPendingRequest =
      pendingAsk !== null ||
      (shellThread?.pendingRuntimeRequest ?? null) !== null ||
      (projection?.runtimeRequests.some((req) => req.status === "pending") ?? false);

    const running = isCurrentThreadRunning();
    const latestRunStatus = projection?.runs[projection.runs.length - 1]?.status;
    let next: "idle" | "working" | "blocked" | "done" | "error";
    if (hasPendingRequest) {
      next = "blocked";
    } else if (running) {
      next = "working";
    } else if (lastOscState === "working" && latestRunStatus === "failed") {
      next = "error";
    } else if (
      lastOscState === "working" &&
      (latestRunStatus === "interrupted" || latestRunStatus === "cancelled")
    ) {
      next = "idle";
    } else if (lastOscState === "working") {
      next = "done";
    } else if (lastOscState === "done" || lastOscState === "error") {
      // Keep done/error reported in Tern's inbox until a new turn starts or thread changes
      next = lastOscState;
    } else {
      next = "idle";
    }

    let kind: "permission" | "question" | "auth" | undefined;
    let msg: string | undefined;
    let progress: number | undefined;

    if (next === "blocked") {
      if (pendingAsk?.kind === "approval") kind = "permission";
      else if (pendingAsk?.kind === "question") kind = "question";
      else if (pendingAsk?.kind === "secret") kind = "auth";
      msg = pendingAsk?.title ?? shellThread?.pendingRuntimeRequest?.detail ?? "Waiting on you";
    } else if (next === "working") {
      if (state.worktreeSetup?.phase === "running") {
        const activeStage = state.worktreeSetup.stages.find((s) => s.status === "running");
        if (typeof activeStage?.percent === "number") progress = activeStage.percent;
        msg = "Setting up worktree";
      } else if (projection) {
        const todo = extractLatestTodoPhases(projection);
        const todoItems = todo ? todo.flatMap((p) => p.items ?? []) : [];
        if (todoItems.length > 0) {
          const done = todoItems.filter((it) => it.status === "done").length;
          progress = Math.round((done / todoItems.length) * 100);
          msg = `${done}/${todoItems.length} tasks`;
        }
      }
    } else if (next === "done") {
      msg = "Turn finished";
    } else if (next === "error") {
      msg = "Run failed";
    }

    const modelId =
      projection?.thread.modelSelection?.model ?? shellThread?.modelSelection?.model ?? undefined;
    const sig = `${next}|${kind ?? ""}|${label}|${msg ?? ""}|${progress ?? ""}|${modelId ?? ""}`;
    if (sig === lastOscSig) return;

    const prev = lastOscState;
    lastOscState = next;
    lastOscSig = sig;
    writeOsc7501(next, {
      kind,
      title: next === "idle" ? undefined : label,
      msg,
      progress,
      model: modelId,
    });

    if (next === "working") {
      lastWorkingSinceMs = Date.now();
    } else if (next === "blocked") {
      if (!options.pinned) writeOsc99("T3 Code · Approval needed", label);
    } else if (
      (next === "done" || next === "idle") &&
      prev === "working" &&
      lastWorkingSinceMs !== null &&
      Date.now() - lastWorkingSinceMs >= 10_000
    ) {
      if (!options.pinned) writeOsc99("T3 Code · Turn finished", label);
      lastWorkingSinceMs = null;
    }
  };

  const recordVisitIfNeeded = (opened: boolean): void => {
    if (!state.activeThreadId || !paneVisible || state.manuallyMarkedUnread) return;
    const shell = activeShellThread();
    const completedRaw =
      shell?.latestRunCompletedAt ?? state.threadState?.projection?.thread.updatedAt ?? "";
    const stamp = `${state.activeThreadId}:${String(completedRaw)}`;
    if (!opened && lastVisitedStamp === stamp) return;
    lastVisitedStamp = stamp;
    const candidates = [
      shell?.latestRunCompletedAt,
      shell?.updatedAt,
      state.threadState?.projection?.thread.updatedAt,
      new Date().toISOString(),
    ];
    let visitedAt: string | undefined;
    let bestMs = Number.NEGATIVE_INFINITY;
    for (const c of candidates) {
      if (typeof c !== "string" || c.length === 0) continue;
      const ms = Date.parse(c);
      if (!Number.isNaN(ms) && ms > bestMs) {
        bestMs = ms;
        visitedAt = c;
      }
    }
    void client.visitThread(state.activeThreadId, { opened, visitedAt }).catch(() => {});
  };

  const handleStreamError = (err: unknown): void => {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.startsWith("Reconnecting to ")) state.reconnectingNotice = msg;
    else state.lastError = msg;
    render();
  };

  const selectThread = async (
    threadId: ThreadId,
    selectOpts?: { readonly broadcast?: boolean },
  ): Promise<void> => {
    if (state.activeThreadId === threadId && threadSub !== null) {
      setModal("none");
      return;
    }

    const switchSeq = ++threadSwitchSeq;
    const switchingFromDifferent =
      (state.activeThreadId !== null && state.activeThreadId !== threadId) || isDraftActive(state);
    if (switchingFromDifferent) {
      persistCurrentDraft();
    }

    disposeDraftEditor();
    const prevThreadSub = threadSub;
    const prevPromptSub = promptSuggestionSub;
    const prevWorktreeSub = worktreeSetupSub;
    threadSub = null;
    promptSuggestionSub = null;
    worktreeSetupSub = null;
    await closeSubscription(prevThreadSub);
    await closeSubscription(prevPromptSub);
    await closeSubscription(prevWorktreeSub);
    if (switchSeq !== threadSwitchSeq) return;

    if (switchingFromDifferent) {
      const restored = savedDrafts.get(threadId);
      if (restored) {
        draft.text = restored.text;
        draft.cursor = restored.cursor;
        draft.undoStack.length = 0;
      } else {
        clearDraft(draft);
      }
      search.clearMentions();
    } else if (draft.text.length === 0) {
      const restored = savedDrafts.get(threadId);
      if (restored) {
        draft.text = restored.text;
        draft.cursor = restored.cursor;
        draft.undoStack.length = 0;
      }
    }
    assets.pendingAttachments.length = 0;

    state.activeThreadId = threadId;
    state.draftMode = false;
    state.draftLaunching = false;
    state.editingQueuedRun = null;
    state.threadState = null;
    state.activeModal = "none";
    // Reset OSC 7501 state when switching threads so the newly selected thread isn't falsely marked done
    lastOscState = "idle";
    lastOscSig = null;
    lastWorkingSinceMs = null;
    writeOsc7501("idle");
    state.lastError = null;
    ui.agentsFilter = "all";
    ui.agentsExpandedId = null;
    ui.bgDetailsOpen = false;
    state.collapsedOverrides.clear();
    state.questionSteps.clear();
    state.planComments.clear();
    state.planEdits.clear();
    state.editingPlanDocItemId = null;
    commandOutput.clear();
    itemDetails.clear();
    checkpointRestore.clear();
    state.promptSuggestion = null;
    state.manuallyMarkedUnread = false;
    lastVisitedStamp = null;
    state.loadedHistoryPages = [];
    state.loadingEarlierHistory = false;
    state.loadedDeferredPages = [];
    state.expandingDeferredCursors.clear();
    state.worktreeSetup = null;
    state.cancellingWorktreeSetup = false;
    state.reconnectingNotice = null;
    state.turnItemCache.clear();
    syncPaneCwd();
    render();
    recordVisitIfNeeded(true);

    if (selectOpts?.broadcast !== false) {
      void client.notifyActiveThread?.(threadId, paneSourceId).catch(() => {});
    }

    const applyLoadedHistoryPages = (base: ThreadStreamState): ThreadStreamState => {
      let merged = base;
      for (const page of state.loadedHistoryPages) {
        merged = prependThreadHistory(merged, page, page.hasMoreHistory ? page.nextCursor : null);
      }
      for (const entry of state.loadedDeferredPages) {
        merged = mergeDeferredHistoryPage(merged, entry.cursor, entry.page);
      }
      return merged;
    };

    threadSub = client.subscribeThread(threadId, {
      onState: (next) => {
        if (state.activeThreadId !== threadId) return;
        state.reconnectingNotice = null;
        state.threadState =
          state.loadedHistoryPages.length > 0 || state.loadedDeferredPages.length > 0
            ? applyLoadedHistoryPages(next)
            : next;
        syncPaneCwd();
        updateOscStatus();
        for (const warning of driftTracker.inspectProjection(state.threadState?.projection)) {
          notify(warning, { tone: "warning" });
        }
        preloadImageAttachments();
        syncLiveCommandOutputSubs();
        checkpointRestore.inspect();
        if (!isCurrentThreadRunning()) recordVisitIfNeeded(false);
        scheduleRender();
      },
      onError: (err) => {
        if (state.activeThreadId !== threadId) return;
        handleStreamError(err);
      },
    });
    if (client.subscribePromptSuggestion) {
      promptSuggestionSub = client.subscribePromptSuggestion(threadId, {
        onSuggestion: (nextSuggestion) => {
          if (state.activeThreadId !== threadId) return;
          state.promptSuggestion = nextSuggestion;
          render();
        },
      });
    }
    if (client.subscribeWorktreeSetup) {
      worktreeSetupSub = client.subscribeWorktreeSetup(threadId, {
        onSnapshot: (nextSetup) => {
          if (state.activeThreadId !== threadId) return;
          state.worktreeSetup = nextSetup;
          if (!nextSetup || nextSetup.phase !== "running") {
            state.cancellingWorktreeSetup = false;
          }
          render();
        },
      });
    }
    focusEditor();
  };

  const expandDeferredWork = async (cursor: string): Promise<void> => {
    const tid = state.activeThreadId;
    if (
      !tid ||
      !cursor ||
      state.expandingDeferredCursors.has(cursor) ||
      !client.getThreadHistoryPage
    ) {
      return;
    }
    state.expandingDeferredCursors.add(cursor);
    render();
    try {
      const page = await client.getThreadHistoryPage(tid, cursor);
      if (state.activeThreadId !== tid || !state.threadState) return;
      state.loadedDeferredPages = [...state.loadedDeferredPages, { cursor, page }];
      state.threadState = mergeDeferredHistoryPage(state.threadState, cursor, page);
      preloadImageAttachments();
    } catch (err) {
      if (state.activeThreadId !== tid) return;
      state.lastError = err instanceof Error ? err.message : String(err);
    } finally {
      if (state.activeThreadId === tid) {
        state.expandingDeferredCursors.delete(cursor);
        render();
      }
    }
  };

  const cancelWorktreeSetup = async (): Promise<void> => {
    const tid = state.activeThreadId;
    if (!tid || state.cancellingWorktreeSetup || !client.cancelWorktreeSetup) return;
    state.cancellingWorktreeSetup = true;
    render();
    try {
      await client.cancelWorktreeSetup(tid);
    } catch (err) {
      if (state.activeThreadId !== tid) return;
      state.lastError = err instanceof Error ? err.message : String(err);
    } finally {
      if (state.activeThreadId === tid) {
        state.cancellingWorktreeSetup = false;
        render();
      }
    }
  };

  const loadEarlierTurns = async (): Promise<void> => {
    const tid = state.activeThreadId;
    const cursor = state.threadState?.historyCursor;
    if (!tid || !cursor || state.loadingEarlierHistory || !client.getThreadHistoryPage) return;
    state.loadingEarlierHistory = true;
    render();
    try {
      const page = await client.getThreadHistoryPage(tid, cursor);
      if (state.activeThreadId !== tid || !state.threadState) return;
      state.loadedHistoryPages = [...state.loadedHistoryPages, page];
      state.threadState = prependThreadHistory(
        state.threadState,
        page,
        page.hasMoreHistory ? page.nextCursor : null,
      );
      preloadImageAttachments();
    } catch (err) {
      if (state.activeThreadId !== tid) return;
      state.lastError = err instanceof Error ? err.message : String(err);
    } finally {
      if (state.activeThreadId === tid) {
        state.loadingEarlierHistory = false;
        render();
      }
    }
  };

  const workspaceSheets = createWorkspaceSheetsController({
    client,
    state,
    isRemoteEnv,
    getCurrentCwd,
    getCurrentModelSelection,
    attachLocalFilePaths: (paths) => assets.attachLocalFilePaths(paths),
    selectThread: (id) => selectThread(id),
    setModal,
    focusEditor,
    render: () => render(),
    notify: (msg) => notify(msg),
  });

  const checkpointRestore = createCheckpointRestore({
    client,
    diffState: workspaceSheets.diffState,
    getThread: () => {
      const projection = state.threadState?.projection;
      return state.activeThreadId && projection
        ? { threadId: state.activeThreadId, projection }
        : null;
    },
    notify,
    render: () => render(),
  });

  const search = createThreadSearchController({
    client,
    state,
    getCurrentCwd,
    getCurrentModelSelection,
    focusEditor,
    render: () => render(),
    onBuiltInAction: (actionId: ThreadActionId) => {
      actionHandlers[actionId]();
    },
  });

  const quickFlows = createThreadQuickFlows({
    client,
    state,
    getCurrentCwd,
    getCurrentModelSelection,
    isCurrentThreadRunning,
    selectThread: (id) => selectThread(id),
    openNewThreadDialog,
    setModal,
    focusEditor,
    render: () => render(),
    notify: (msg, opts) => notify(msg, opts?.tone ? { tone: opts.tone } : undefined),
  });

  const actions = createThreadActions({
    client,
    pinned: options.pinned,
    state,
    pendingAttachments: assets.pendingAttachments,
    ensureDraftDefaults,
    getDraftProject,
    getCurrentModelSelection,
    clearMentions: () => search.clearMentions(),
    isCurrentThreadRunning,
    interceptSubmit: async (rawText) => {
      if (state.editingQueuedRun) {
        return await quickFlows.saveEditedQueuedRun(rawText);
      }
      const trimmed = rawText.trim();
      // Empty submit while an unimplemented proposed plan banner is active implements it
      if (trimmed.length === 0 && assets.pendingAttachments.length === 0 && state.activeThreadId) {
        const curAsk = askAndPalette.getCurrentPendingAsk();
        const plan = resolveActivePlanFollowUp({
          projection: state.threadState?.projection ?? null,
          running: isCurrentThreadRunning(),
          draftMode: isDraftActive(state),
          hasPendingRequests: curAsk !== null && curAsk.kind !== "plan",
          editingQueued: false,
          dismissedPlanItemIds: state.dismissedPlanFollowUpIds,
        });
        if (plan) {
          state.dismissedPlanFollowUpIds.add(plan.itemId);
          const tid = state.activeThreadId;
          const mode =
            state.threadState?.projection?.thread.interactionMode ??
            activeShellThread()?.interactionMode ??
            "default";
          if (mode === "plan") {
            await client.setInteractionMode(tid, "default").catch(() => {});
          }
          const prompt = formatImplementPlanPrompt(state.planEdits.get(plan.itemId));
          await client.sendMessage(tid, prompt, { dispatchMode: "auto" });
          return true;
        }
      }
      // Inline slash commands with optional arguments
      if (/^\/rename(?:\s+|$)/i.test(trimmed)) {
        const nextTitle = trimmed.replace(/^\/rename\s*/i, "").trim();
        clearDraft(draft);
        search.clearMentions();
        render();
        await quickFlows.renameDirect(nextTitle);
        return true;
      }
      if (/^\/find(?:\s+|$)/i.test(trimmed)) {
        const query = trimmed.replace(/^\/find\s*/i, "").trim();
        clearDraft(draft);
        search.clearMentions();
        render();
        quickFlows.openFindInThread(query);
        return true;
      }
      if (/^\/compact$/i.test(trimmed)) {
        clearDraft(draft);
        search.clearMentions();
        render();
        await quickFlows.compactCurrentThread();
        return true;
      }
      if (/^\/default$/i.test(trimmed)) {
        clearDraft(draft);
        search.clearMentions();
        render();
        actionHandlers.defaultMode();
        return true;
      }
      if (/^\/usage$/i.test(trimmed)) {
        clearDraft(draft);
        search.clearMentions();
        render();
        quickFlows.openContextModal();
        return true;
      }
      if (/^\/archived$/i.test(trimmed)) {
        clearDraft(draft);
        search.clearMentions();
        render();
        quickFlows.openArchivedThreads();
        return true;
      }
      return false;
    },
    selectThread: (id) => selectThread(id),
    enterDraftMode,
    setModal,
    focusEditor,
    render: () => render(),
    notify,
  });

  const consumePendingAttachments =
    (): readonly import("../../t3/backend.ts").PendingChatAttachment[] => {
      if (assets.pendingAttachments.length === 0) return [];
      const taken = assets.pendingAttachments.splice(0, assets.pendingAttachments.length);
      return taken.map((att) =>
        att.type === "file"
          ? {
              type: "file" as const,
              name: att.name,
              mimeType: att.mimeType,
              sizeBytes: att.sizeBytes,
              localPath: att.localPath ?? "",
            }
          : {
              type: "image" as const,
              name: att.name,
              mimeType: att.mimeType,
              sizeBytes: att.sizeBytes,
              ...(att.dataUrl ? { dataUrl: att.dataUrl } : {}),
              ...(att.localPath ? { localPath: att.localPath } : {}),
            },
      );
    };

  const askAndPalette = createPaneAskAndPalette({
    client,
    state,
    actions,
    getActiveShellThread: () => activeShellThread(),
    getCurrentModelSelection,
    isCurrentThreadRunning,
    getCurrentCwd,
    openThreadShell,
    setDraftEditorMode,
    setModal,
    render: () => render(),
    notify,
    setError: handleStreamError,
    actionHandlers: () => actionHandlers,
    hasPendingAttachments: () => assets.pendingAttachments.length > 0,
    consumePendingAttachments,
  });

  const openThreadHub = (): void => {
    const projectsById = new Map((state.shellSnapshot?.projects ?? []).map((p) => [p.id, p.title]));
    const threads = sortThreadsForPicker(state.shellSnapshot?.threads ?? []).slice(0, 80);
    const rows: PaletteItem[] = threads.map((t) => {
      const badge = threadStatusBadge(t);
      const proj = projectsById.get(t.projectId) ?? "No project";
      return {
        id: `thread:${t.id}`,
        label: t.title,
        detail: `${proj} · ${badge.text}`,
        group: t.settledAt ? "Settled" : t.pendingRuntimeRequest ? "Needs you" : "Active",
        run: () => {
          void selectThread(t.id);
        },
      };
    });
    rows.push({
      id: "thread:__archived__",
      label: "Browse archived threads…",
      detail: "View, unarchive, or permanently delete archived threads",
      group: "Archived",
      run: () => {
        quickFlows.openArchivedThreads();
      },
    });
    askAndPalette.openRowActions(rows, "Switch thread in current tab");
  };

  const openTernReview = (): void => {
    setModal("none");
    void runTernPluginAction("plugin.t3code.review_changes").then((ok) => {
      if (!ok) notify("Tern Review changes requires the Tern plugin (or use <leader> V)");
    });
  };

  const openTernGit = (): void => {
    setModal("none");
    void runTernPluginAction("plugin.t3code.git_block").then((ok) => {
      if (!ok) notify("Tern Git block requires the Tern plugin (or use <leader> G)");
    });
  };

  const actionHandlers: ThreadActionHandlers = {
    palette: () => askAndPalette.openPalette(),
    threads: () => openThreadHub(),
    newThread: () => openNewThreadDialog(),
    model: () => openModelPicker(),
    plan: () => void actions.togglePlanMode(),
    defaultMode: () => {
      if (isDraftActive(state)) {
        state.draftInteractionMode = "default";
        notify("Switched to Default mode");
        render();
        return;
      }
      if (!state.activeThreadId) return;
      void client
        .setInteractionMode(state.activeThreadId, "default")
        .then(() => notify("Switched to Default mode"))
        .catch(handleStreamError);
    },
    compact: () => void quickFlows.compactCurrentThread(),
    contextUsage: () => quickFlows.openContextModal(),
    runtime: () => openRuntimePicker(),
    toggleFast: () => void actions.toggleFastMode(),
    attachFile: () => void workspaceSheets.openFilePickerForAttach(),
    editInEditor: () => {
      if (activeDraftEditor?.isOpen() && activeDraftEditor.mode === state.draftEditorMode) {
        if (activeDraftEditor.focus()) {
          return;
        }
      }
      disposeDraftEditor();
      const draftKey = state.activeThreadId ?? "draft";
      const mode = state.draftEditorMode;
      activeDraftEditor = startDraftEditorSession({
        draftKey,
        initialText: draft.text,
        mode,
        onSync: (nextText) => {
          draft.text = nextText;
          draft.cursor = nextText.length;
          draft.undoStack.length = 0;
          persistCurrentDraft();
          search.refreshMentions();
          render();
        },
        onClosed: (saved) => {
          activeDraftEditor = null;
          if (!saved) {
            notify("Editor closed (unsaved edits discarded)");
          }
          focusEditor();
        },
        onError: (msg) => {
          activeDraftEditor = null;
          state.lastError = `Could not open draft editor: ${msg}`;
          render();
        },
      });
    },
    stashDraft: () => {
      const text = draft.text;
      if (text.trim().length === 0) {
        actionHandlers.popStash();
        return;
      }
      const title =
        state.threadState?.projection?.thread.title ??
        activeShellThread()?.title ??
        (isDraftActive(state) ? "Draft thread" : undefined);
      const saved = promptStash.push(text, {
        threadId: state.activeThreadId ?? undefined,
        threadTitle: title,
      });
      if (!saved) return;
      const originThreadId = state.activeThreadId;
      const originDraftMode = isDraftActive(state);
      clearDraft(draft);
      persistCurrentDraft();
      search.clearMentions();
      notify("Stashed draft", {
        action: "undo-stash",
        label: "Undo",
        onAction: () => {
          const sameTarget = originDraftMode
            ? isDraftActive(state)
            : state.activeThreadId === originThreadId;
          if (!sameTarget) {
            notify("Switched threads — restore from /stash instead");
            return;
          }
          const popped = promptStash.pop(saved.id);
          if (!popped) return;
          draft.text = popped.text;
          draft.cursor = popped.text.length;
          persistCurrentDraft();
          search.refreshMentions();
          render();
          focusEditor();
        },
      });
    },
    popStash: () => {
      const entries = promptStash.list();
      if (entries.length === 0) {
        notify("Prompt stash is empty — use /stash to park a draft");
        return;
      }
      const nowMs = Date.now();
      const items = entries.map((entry) => {
        const preview = formatStashPreview(entry, nowMs);
        return {
          id: `stash:${entry.id}`,
          label: preview.label,
          detail: preview.detail,
          group: "Prompt stash (Enter pops into composer)",
          run: () => {
            const popped = promptStash.pop(entry.id);
            if (!popped) return;
            let stashedPrev = false;
            if (draft.text.trim().length > 0) {
              const curTitle =
                state.threadState?.projection?.thread.title ?? activeShellThread()?.title;
              promptStash.push(draft.text, {
                threadId: state.activeThreadId ?? undefined,
                threadTitle: curTitle,
              });
              stashedPrev = true;
            }
            draft.text = popped.text;
            draft.cursor = popped.text.length;
            draft.undoStack.length = 0;
            persistCurrentDraft();
            search.refreshMentions();
            notify(
              stashedPrev ? "Restored stash (previous draft stashed)" : "Restored stashed prompt",
            );
            focusEditor();
          },
        };
      });
      items.push({
        id: "stash:clear_all",
        label: `Clear all ${entries.length} stashed prompt${entries.length === 1 ? "" : "s"}`,
        detail: "Remove every saved entry from Prompt Stash",
        group: "Manage",
        run: () => {
          const cleared = promptStash.clear();
          notify(`Cleared ${cleared} stashed prompt${cleared === 1 ? "" : "s"}`);
        },
      });
      askAndPalette.openRowActions(items, "Prompt stash");
    },
    toggleWorktree: () => toggleDraftWorkspaceMode(),
    pickProject: () => openProjectPicker(),
    branch: () => workspaceSheets.openBranchSheet("branches"),
    pr: () => workspaceSheets.openBranchSheet("pr"),
    diffs: () => workspaceSheets.openDiffSheet(),
    openShell: () => {
      const cwd = getCurrentCwd();
      if (cwd) openThreadShell(cwd);
    },
    agents: () => openAgentsSheet(),
    foldAll: () => toggleFoldAllTools(),
    stop: () => void actions.stopActiveRun(),
    prefs: () => {
      ui.prefsFocusRowId = undefined;
      quickFlows.loadAgentTools();
      setModal("prefs");
    },
    settle: () => void actions.toggleSettleThread(),
    pin: () => void actions.togglePinThread(),
    snooze: () => {
      const tid = state.activeThreadId;
      if (!tid) return;
      const runSnooze = (msFromNow: number) => {
        void client
          .snoozeThread(tid, new Date(Date.now() + msFromNow).toISOString())
          .catch(handleStreamError);
      };
      const tomorrow9 = new Date();
      tomorrow9.setDate(tomorrow9.getDate() + 1);
      tomorrow9.setHours(9, 0, 0, 0);
      askAndPalette.openRowActions(
        [
          {
            id: "snooze:1h",
            label: "1 hour",
            detail: "Wake in 60 minutes",
            group: "Snooze thread",
            run: () => runSnooze(60 * 60_000),
          },
          {
            id: "snooze:3h",
            label: "3 hours",
            detail: "Wake in 3 hours",
            group: "Snooze thread",
            run: () => runSnooze(3 * 60 * 60_000),
          },
          {
            id: "snooze:tomorrow",
            label: "Tomorrow 9:00 AM",
            detail: "Wake tomorrow morning",
            group: "Snooze thread",
            run: () => runSnooze(Math.max(60_000, tomorrow9.getTime() - Date.now())),
          },
          {
            id: "snooze:forever",
            label: "Until manually unsnoozed",
            detail: "Keep snoozed until you wake it",
            group: "Snooze thread",
            run: () => runSnooze(10 * 365 * 24 * 60 * 60_000),
          },
        ],
        "Snooze thread",
      );
    },
    markUnread: () => {
      if (!state.activeThreadId) return;
      state.manuallyMarkedUnread = true;
      void client.markThreadUnread(state.activeThreadId).catch(handleStreamError);
    },
    fork: () => void actions.forkCurrentThread(),
    rename: () => quickFlows.openRenameModal(),
    findInThread: () => quickFlows.openFindInThread(),
    archive: () => {
      const tid = state.activeThreadId;
      if (!tid) return;
      const title =
        state.threadState?.projection?.thread.title ?? activeShellThread()?.title ?? "this thread";
      askAndPalette.openRowActions(
        [
          {
            id: "archive:confirm",
            label: `Archive “${title.slice(0, 48)}”`,
            detail: "Moves thread out of active lists",
            group: "Confirm archive",
            run: () => {
              void client.archiveThread(tid).catch(handleStreamError);
            },
          },
          {
            id: "archive:cancel",
            label: "Cancel",
            detail: "Keep this thread active",
            group: "Confirm archive",
            run: () => {},
          },
        ],
        "Confirm archive",
      );
    },
    archivedThreads: () => quickFlows.openArchivedThreads(),
    deleteThread: () => quickFlows.requestDeleteThread(),
    undoTriage: () => {
      if (!client.undoLastTriage) {
        notify("Undo triage requires the shared daemon");
        return;
      }
      void client
        .undoLastTriage()
        .then((res) => notify(res.undone ? (res.label ?? "Undone") : "Nothing to undo"))
        .catch(handleStreamError);
    },
    openParent: () => {
      const lin = state.threadState?.projection?.thread.lineage ?? activeShellThread()?.lineage;
      if (lin && lin.kind === "child" && lin.parentThreadId) {
        void selectThread(lin.parentThreadId);
      }
    },
    loadEarlier: () => void loadEarlierTurns(),
    copyLastReply: () => askAndPalette.copyLastAssistantReply(),
    dismissError: () => {
      state.lastError = null;
      render();
    },
    cancelWorktreeSetup: () => void cancelWorktreeSetup(),
  };

  const buildModalCtx = (): ThreadModalKeyContext => ({
    activeModal: state.activeModal,
    setModal,
    render,
    ui,
    sheets: workspaceSheets,
    getCheckpoints: () => state.threadState?.projection?.checkpoints ?? [],
    confirmRevertCheckpoint: (scopeId, cpId) => {
      checkpointRestore.start(scopeId, cpId, true);
    },
    openTernReview: !isRemoteEnv ? openTernReview : undefined,
    openTernGit: !isRemoteEnv ? openTernGit : undefined,
    openFileViewExternal: () => {
      const viewPath = workspaceSheets.getFileViewPath();
      const viewLine = workspaceSheets.getFileViewLine();
      if (!isRemoteEnv) {
        openPathInTern(viewPath, { cwd: getCurrentCwd(), line: viewLine });
        setModal("none");
      } else if (remoteSshHost) {
        openRemoteFileViaSsh(remoteSshHost, viewPath, {
          cwd: getCurrentCwd(),
          line: viewLine,
          placement: "beside",
        });
        setModal("none");
      }
    },
    copyFileViewPath: () => {
      const viewPath = workspaceSheets.getFileViewPath();
      const cwd = getCurrentCwd();
      writeOsc52Copy(cwd ? `${cwd}/${viewPath}` : viewPath);
      notify("Copied file path");
    },
    copyFileViewContents: () => {
      const result = workspaceSheets.getFileViewResult();
      if (result) {
        writeOsc52Copy(result.contents);
        notify("Copied file contents");
      }
    },
    secret: askAndPalette.getSecretSlice(),
    getPaletteItems: () => askAndPalette.getPaletteItems(),
    projects: state.shellSnapshot?.projects ?? [],
    availableModels: state.availableModels,
    revealNode: (nodeId) => surface.reveal(nodeId),
    getSubagents: () => state.threadState?.projection?.subagents ?? [],
    openRemoteSubagent,
    stopChildThread: (childId) => {
      void client.stopThread(childId).catch(handleStreamError);
    },
    getPrefsRowIds: () => askAndPalette.getPrefsRowIds(),
    activatePrefsRow: (rowId, dir) => askAndPalette.activatePrefsRow(rowId, dir),
    getCurrentModelId,
    getCurrentEffortControl,
    getEffortControlForChoice: (choice) =>
      resolveEffortControl(state.liveServerConfig, {
        instanceId: choice.providerInstanceId,
        model: choice.model,
      }),
    getSupportedRuntimeModes: () =>
      resolveProviderCapabilities(state.liveServerConfig, getCurrentModelSelection())
        .supportedRuntimeModes,
    getCurrentCwd,
    pickDraftProject,
    openNewThreadDialog,
    selectThread,
    pickModelChoice: (c, keep) => actions.pickModelChoice(c, keep),
    pickEffortChoice: (id, close, forChoice) => actions.pickEffortChoice(id, close, forChoice),
    pickRuntimeMode: (mode) => actions.pickRuntimeMode(mode),
    openDiffFileInEditor,
    askAboutDiffFile,
    attachLocalFilePaths: (paths) => assets.attachLocalFilePaths(paths),
  });

  onClipboardImage = (ev) => assets.queuePendingImage(ev);
  onClipboardText = (text) => {
    if (text.length === 0) return;
    if (state.activeModal !== "none") {
      dispatchSheetPaste(text, buildModalCtx());
      return;
    }
    insertDraftText(draft, text);
    actions.resetPromptHistoryNav();
    const draftKey = state.activeThreadId ?? (isDraftActive(state) ? "__draft__" : null);
    if (draftKey) savedDrafts.set(draftKey, draft.text, draft.cursor);
    search.refreshMentions();
    render();
  };

  const renderScheduler = createRenderScheduler(() => {
    askAndPalette.syncPendingAskTracking();
    renderThreadSurface({
      surface,
      editorNodeId: EDITOR_NODE_ID,
      client,
      isRemoteEnv,
      remoteSshHost,
      supportsWebNode,
      supportsDocNode,
      supportsJsonNode,
      supportsTray: session.caps.features.includes("tray"),
      supportsWindow: session.caps.features.includes("window"),
      supportsPickerTap: session.caps.features.includes("picker-tap"),
      hour12: session.caps.hour12,
      onPlanEdit: (sourceItemId, nextMarkdown, originalMarkdown) => {
        if (nextMarkdown === originalMarkdown) {
          if (!state.planEdits.delete(sourceItemId)) return;
        } else if (state.planEdits.get(sourceItemId) === nextMarkdown) {
          return;
        } else {
          state.planEdits.set(sourceItemId, nextMarkdown);
        }
        render();
      },
      onPlanResetEdit: (sourceItemId) => {
        if (state.planEdits.delete(sourceItemId)) {
          notify("Restored original plan");
          render();
        }
      },
      onPlanEditingChange: (sourceItemId, editing) => {
        if (editing) {
          state.editingPlanDocItemId = sourceItemId;
        } else if (state.editingPlanDocItemId === sourceItemId) {
          state.editingPlanDocItemId = null;
        }
      },
      onPlanComment: (sourceItemId, ev) => {
        if (
          applyPlanCommentEvent(
            sourceItemId,
            ev,
            state.planComments,
            () => `pc_${++planCommentSeq}`,
          )
        ) {
          render();
        }
      },
      onPlanUncomment: (sourceItemId, ev) => {
        if (applyPlanUncommentEvent(sourceItemId, ev, state.planComments)) {
          render();
        }
      },
      state,
      assets,
      commandOutput,
      itemDetails,
      workspaceSheets,
      search,
      actions,
      quickFlows,
      stashedCount: promptStash.list().length,
      onOpenStash: () => actionHandlers.popStash(),
      ensureDraftDefaults,
      getDraftProject,
      getCurrentCwd,
      getCurrentModelSelection,
      getCurrentModelId,
      isCurrentThreadRunning,
      syncLiveCommandOutputSubs,
      selectThread: (id) => selectThread(id),
      openRemoteSubagent,
      loadEarlierTurns,
      expandDeferredWork,
      cancelWorktreeSetup,
      openNewThreadDialog,
      openThreadHub,
      checkpointRestore,
      openTernReview,
      openTernGit,
      openProjectPicker,
      pickDraftProject,
      toggleDraftWorkspaceMode,
      openModelPicker,
      openRuntimePicker,
      openAgentsSheet,
      openSnoozePicker: () => actionHandlers.snooze(),
      openThreadShell,
      setDraftEditorMode,
      openDiffFileInEditor,
      askAboutDiffFile,
      openSecretSheet: (turnItemId) => askAndPalette.openSecretSheet(turnItemId),
      consumePendingAttachments,
      handleQuestionComposerSubmit: (text) => {
        const ask = askAndPalette.getCurrentPendingAsk();
        if (!ask) return false;
        const trimmed = text.trim();
        if (ask.kind === "approval") {
          if (
            trimmed.length > 0 &&
            !/^[1-9]$/.test(trimmed) &&
            askAndPalette.wasDraftEmptyWhenAskArrived()
          ) {
            askAndPalette.handleAskDeclineFeedback(trimmed);
            return true;
          }
          return false;
        }
        if (ask.kind !== "question") return false;
        if (/^[1-9]$/.test(trimmed)) {
          const option = Number(trimmed);
          if (option >= 1 && option <= ask.options.length) {
            askAndPalette.handleAskOption(option);
            return true;
          }
        }
        if (
          trimmed.length === 0 &&
          (ask.multiSelect || ask.hasSelectedAnswer || assets.pendingAttachments.length > 0)
        ) {
          askAndPalette.handleAskSubmitMulti();
          return true;
        }
        if (trimmed.length > 0 && askAndPalette.wasDraftEmptyWhenAskArrived()) {
          askAndPalette.handleAskSubmitText(trimmed);
          return true;
        }
        return false;
      },
      onQuestionPrevious: () => askAndPalette.stepQuestion(-1),
      onQuestionAdvanceOrSubmit: () => askAndPalette.advanceOrSubmitQuestion(),
      canAdvanceOrSubmitQuestion: () => askAndPalette.canAdvanceOrSubmitQuestion(),
      getPaletteTitle: () => askAndPalette.getPaletteTitle(),
      getPaletteItems: () => askAndPalette.getPaletteItems(),
      getSecretSheetView: () => askAndPalette.getSecretSheetView(),
      setModal,
      focusEditor,
      render,
      notify,
    });
  }, 16);
  const render = (): void => renderScheduler.immediate();
  const scheduleRender = (): void => renderScheduler.coalesced();

  // Tern natively clocks `<elapsed age={...}>` and `<tool age={...}>` on the GPU,
  // so no 1-second full-pane JS re-render interval is needed during silent runs.

  const initialDriftNotice = driftTracker.checkDescriptor(client.descriptor);
  if (initialDriftNotice) {
    notify(initialDriftNotice, { tone: "warning" });
  }

  const shellSub = client.subscribeShell({
    onSnapshot: (snap) => {
      state.reconnectingNotice = null;
      state.shellSnapshot = snap;
      if (isDraftActive(state)) {
        ensureDraftDefaults();
        syncPaneCwd();
        render();
        return;
      }
      if (!state.activeThreadId && options.autoSelectLatest && snap.threads.length > 0) {
        const best =
          sortThreadsForPicker(snap.threads.filter((t) => !t.settledAt))[0] ?? snap.threads[0];
        if (best) {
          void selectThread(best.id);
          return;
        }
      }
      if (state.activeThreadId && threadSub === null) {
        void selectThread(state.activeThreadId);
      } else {
        syncPaneCwd();
        updateOscStatus();
        scheduleRender();
      }
    },
    onError: handleStreamError,
  });

  const paneNavTarget =
    process.env.TERN_PANE && process.env.TERN_PANE.length > 0
      ? `pane:${process.env.TERN_PANE}`
      : null;

  const navSub = client.subscribeNav?.({
    onSelect: (ev) => {
      if (ev.source === paneSourceId) return;
      if (ev.source?.startsWith("pane:")) {
        if (paneNavTarget && ev.source === paneNavTarget) {
          if (ev.threadId === state.activeThreadId && threadSub !== null) return;
          void selectThread(ev.threadId, { broadcast: false });
        }
        return;
      }
      if (ev.source === "triage:draft") {
        if (ev.threadId !== state.activeThreadId) return;
        const fresh = savedDrafts.get(ev.threadId);
        if (fresh) {
          draft.text = fresh.text;
          draft.cursor = fresh.cursor;
          search.refreshMentions();
          render();
          focusEditor();
        }
        return;
      }
      if (options.pinned || ev.source?.startsWith("triage:")) return;
      if (ev.threadId === state.activeThreadId && threadSub !== null) return;
      void selectThread(ev.threadId, { broadcast: false });
    },
  });

  render();
  if (state.activeThreadId) {
    await selectThread(state.activeThreadId);
  } else if (state.draftMode) {
    const restored = savedDrafts.get("__draft__");
    if (restored && draft.text.length === 0) {
      draft.text = restored.text;
      draft.cursor = restored.cursor;
      draft.undoStack.length = 0;
    }
    ensureDraftDefaults();
    syncPaneCwd();
    render();
    focusEditor();
  } else {
    surface.focus(null);
  }

  const handleModalKey = (key: Key): boolean => dispatchThreadModalKey(key, buildModalCtx());

  try {
    for await (const input of session) {
      if (input.type === "clipboard") {
        clipboard.handlePacket(input.bytes);
        continue;
      }
      if (input.type === "event") {
        if (input.event.ev === "error") {
          state.lastError = `Tern TSP error: ${input.event.msg}`;
          render();
        } else if (input.event.ev === "visible") {
          paneVisible = input.event.visible;
          if (paneVisible && !isCurrentThreadRunning()) recordVisitIfNeeded(false);
        } else if (input.event.ev === "features") {
          render();
        }
        continue;
      }
      const { key } = input;
      if (key.ctrl && key.name === "c") break;

      if (state.activeModal !== "none") {
        handleModalKey(key);
        continue;
      }

      if (state.editingPlanDocItemId !== null) {
        const editingId = state.editingPlanDocItemId;
        const stillMounted =
          !state.collapsedOverrides.get(`plan_collapse:${editingId}`) &&
          Boolean(
            state.threadState?.projection?.visibleTurnItems.some(
              (r) => r.sourceItemId === editingId && r.item.type === "proposed_plan",
            ),
          );
        if (stillMounted) continue;
        state.editingPlanDocItemId = null;
      }

      const currentPendingAsk = askAndPalette.getCurrentPendingAsk();
      const visiblePromptSuggestion = resolveVisiblePromptSuggestion({
        suggestion: state.promptSuggestion,
        enabled: state.liveServerConfig.settings?.promptSuggestionsEnabled !== false,
        dismissedRunIds: state.dismissedPromptSuggestionRunIds,
        runs: state.threadState?.projection?.runs,
        isRunning: isCurrentThreadRunning(),
        isDraftMode: isDraftActive(state),
        draftLaunching: state.draftLaunching,
        draftText: draft.text,
        hasPendingAttachments: assets.pendingAttachments.length > 0,
        hasPendingAsk: Boolean(currentPendingAsk),
      });
      dispatchThreadGlobalKey(key, {
        draft,
        activeMention: search.getActiveMention(),
        mentionCandidates: search.getMentionCandidates(),
        getMentionSelectedIdx: () => search.mentionSelectedIdx,
        setMentionSelectedIdx: (idx) => (search.mentionSelectedIdx = idx),
        clearMentions: () => search.dismissMention(),
        pickMentionCandidate: (c) => search.pickMentionCandidate(c),
        promptSuggestion: visiblePromptSuggestion,
        acceptPromptSuggestion: (text) => {
          insertDraftText(draft, text);
          const draftKey = state.activeThreadId ?? (isDraftActive(state) ? "__draft__" : null);
          if (draftKey) state.savedDrafts.set(draftKey, draft.text, draft.cursor);
          state.promptSuggestion = null;
          search.refreshMentions();
          render();
          focusEditor();
        },
        dismissPromptSuggestion: () => {
          if (visiblePromptSuggestion) {
            state.dismissedPromptSuggestionRunIds.add(visiblePromptSuggestion.runId);
            render();
          }
        },
        isEditingQueuedRun: () => Boolean(state.editingQueuedRun),
        cancelQueuedEdit: () => quickFlows.cancelEditQueuedRun(),
        isCurrentThreadRunning,
        isDraftMode: () => isDraftActive(state),
        pendingAsk: currentPendingAsk,
        isAskGuarded: () => askAndPalette.isAskGuarded(currentPendingAsk),
        wasDraftEmptyWhenAskArrived: () => askAndPalette.wasDraftEmptyWhenAskArrived(),
        hasPendingAttachments: () => assets.pendingAttachments.length > 0,
        handleAskOption: (opt) => askAndPalette.handleAskOption(opt),
        handleAskSubmitText: (text) => askAndPalette.handleAskSubmitText(text),
        handleAskSubmitMulti: () => askAndPalette.handleAskSubmitMulti(),
        handleAskDeclineFeedback: (text) => askAndPalette.handleAskDeclineFeedback(text),
        runAction: (id) => actionHandlers[id](),
        recallPromptHistory: (dir) => actions.recallPromptHistory(dir),
        resetPromptHistoryNav: () => actions.resetPromptHistoryNav(),
        submitText: (text, mode) => actions.submitText(text, mode),
        submitAndNextThread: () => actions.submitAndNextThread(),
        submitAndNewThread: () => actions.submitAndNewThread(),
        refreshMentions: () => search.refreshMentions(),
        render,
      });
    }
  } finally {
    disposeDraftEditor();
    persistCurrentDraft();
    savedDrafts.dispose();
    search.dispose();
    renderScheduler.dispose();
    writeOsc7501("clear");
    clipboard.disable();
    commandOutput.clear();
    itemDetails.clear();
    checkpointRestore.clear();
    await closeSubscription(worktreeSetupSub);
    await closeSubscription(promptSuggestionSub);
    await closeSubscription(threadSub);
    if (navSub) await closeSubscription(navSub);
    await closeSubscription(shellSub);
    await session.close();
  }
}
