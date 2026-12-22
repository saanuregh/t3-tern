import { connect, type Key, type Surface } from "@stencil-hq/tern";
import {
  extractAvailableModels,
  isActiveRunStatus,
  resolveDefaultModelSelection,
  type T3Backend,
  type T3SubscriptionHandle,
} from "../../t3/backend.ts";
import type { ModelSelection, ProjectId, ThreadId } from "../../t3/contracts.ts";
import { isLoopbackUrl } from "../../t3/discover.ts";
import { prependThreadHistory, type ThreadStreamState } from "../../t3/reducers.ts";
import { createOsc5522FilteredInput } from "../composer/clipboardPaste.ts";
import { clearDraft, createDraft } from "../composer/draft.ts";
import { createThreadDraftStore } from "../composer/draftStore.ts";
import { resolveEffortControl } from "../composer/ompDock.tsx";
import { sortThreadsForPicker, threadStatusBadge } from "../overlays/modals.tsx";
import {
  openPathInTern,
  openRemoteFileViaSsh,
  writeOsc2,
  writeOsc7,
  writeOsc99,
  writeOsc7501,
} from "../tern/ternBlocks.ts";
import { createRenderScheduler, TurnItemRenderCache } from "../turn/cache.ts";
import { createThreadActions } from "./actions.ts";
import { createThreadAssetManager, writeOsc52Copy } from "./assets.ts";
import { createCommandOutputManager } from "./commandOutput.ts";
import type { ComposerToastNotice } from "./composer.tsx";
import {
  applyPlanCommentRawEvent,
  openThreadShellForEnv,
  readGitBranchForCwd,
  resolveRemoteSshHost,
} from "./helpers.tsx";
import { dispatchThreadGlobalKey, dispatchThreadModalKey, type ThreadModalKind } from "./keys.ts";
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

  const filteredPaste = createOsc5522FilteredInput({
    onImagePaste: (ev) => onClipboardImage?.(ev),
    onTextPaste: (text) => onClipboardText?.(text),
  });

  const session = await connect({
    app: "t3-tern",
    version: "0.2.0",
    features: ["edit", "undo", "send"],
    input: filteredPaste.input,
    output: process.stdout,
  });

  if (!session) {
    filteredPaste.dispose();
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

  filteredPaste.enable();

  const surface: Surface = session.open({
    mode: "inline",
    role: "omp.session",
    font: "sans",
    title: `T3 Code · ${client.descriptor.label}`,
    closable: true,
  });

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
    reconnectingNotice: null,
    lastError: null,
    lastToast: null,
    activeModal:
      options.initialThreadId === undefined && !options.autoSelectLatest && !options.initialDraft
        ? "threads"
        : "none",
    resolvedGitBranch: null,
    resolvedGitBranchCwd: null,
    promptSuggestion: null,
    manuallyMarkedUnread: false,
    assetsVersion: 0,
    draftMode: Boolean(options.initialDraft && !options.initialThreadId),
    draftProjectId: options.initialDraft?.projectId ?? null,
    draftWorkspaceMode: options.initialDraft?.workspaceMode ?? "root",
    draftBranch: options.initialDraft?.branch?.trim() || null,
    draftModelSelection: null,
    draftRuntimeMode: "auto-accept-edits",
    draftInteractionMode: "default",
    draftLaunching: false,
    ui: {
      prefsPage: "thread",
      agentsFilter: "all",
      agentsExpandedId: null,
      bgDetailsOpen: false,
      modelPickerQuery: "",
      modelPickerScope: "all",
      modelPickerSelectedId: undefined,
      effortPickerSelectedId: undefined,
      runtimePickerSelected: "auto-accept-edits",
      projectPickerQuery: "",
      projectPickerSelectedId: undefined,
    },
    draft: createDraft(),
    savedDrafts: createThreadDraftStore(),
    collapsedOverrides: new Map(),
    questionDrafts: new Map(),
    secretDrafts: new Map(),
    planComments: new Map(),
    turnItemCache: new TurnItemRenderCache(),
  };

  const { ui, draft, savedDrafts } = state;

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
  let toastSeq = 0;
  let planCommentSeq = 0;
  let lastOscState: "idle" | "working" | "blocked" | null = null;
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
    if (!state.activeThreadId) return;
    if (draft.text.length > 0) savedDrafts.set(state.activeThreadId, draft.text, draft.cursor);
    else savedDrafts.delete(state.activeThreadId);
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

  const setModal = (next: ThreadModalKind): void => {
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
  const syncLiveCommandOutputSubs = (): void => {
    commandOutput.sync(
      state.activeThreadId,
      state.threadState?.projection,
      state.collapsedOverrides,
    );
  };

  const assets = createThreadAssetManager({
    client,
    session,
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
    ui.runtimePickerSelected =
      state.threadState?.projection?.thread.runtimeMode ??
      activeShellThread()?.runtimeMode ??
      "auto-accept-edits";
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
    notify(allToolsFolded ? "Folded all tool & reasoning blocks" : "Expanded all tool blocks");
  };

  const openDiffFileInEditor = (relPath: string): void => {
    const cwd = getCurrentCwd();
    if (!isRemoteEnv) {
      openPathInTern(relPath, { cwd });
      notify(`Opened ${relPath} in Tern`);
    } else if (client.readProjectFile && cwd) {
      workspaceSheets.openFileViewerSheet(relPath);
    } else if (remoteSshHost) {
      openRemoteFileViaSsh(remoteSshHost, relPath, { cwd, placement: "beside" });
      notify(`Opened ${relPath} on ${remoteSshHost} via SSH`);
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

  const triagePickerThread = async (
    tid: ThreadId,
    action: "settle" | "pin" | "snooze",
  ): Promise<void> => {
    const target = search.getMergedShellThreads().find((t) => t.id === tid);
    try {
      if (action === "settle") {
        if (target?.settledAt) {
          await client.unsettleThread(tid);
          notify("Moved back to Inbox");
        } else {
          await client.settleThread(tid);
          notify("Thread settled");
        }
      } else if (action === "pin") {
        if (target?.pinnedAt) {
          await client.unpinThread(tid);
          notify("Thread unpinned");
        } else {
          await client.pinThread(tid);
          notify("Thread pinned");
        }
      } else {
        await client.snoozeThread(tid, new Date(Date.now() + 60 * 60_000).toISOString());
        notify("Snoozed 1 hour");
      }
    } catch (err) {
      state.lastError = err instanceof Error ? err.message : String(err);
      render();
    }
  };

  const enterDraftMode = async (opts?: {
    readonly projectId?: ProjectId | null;
    readonly workspaceMode?: "root" | "worktree";
    readonly branch?: string | null;
  }): Promise<void> => {
    if (state.activeThreadId) {
      persistCurrentDraft();
      clearDraft(draft);
    }
    threadSub = await closeSubscription(threadSub);
    commandOutput.clear();
    promptSuggestionSub = await closeSubscription(promptSuggestionSub);
    state.activeThreadId = null;
    state.threadState = null;
    state.promptSuggestion = null;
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
    if (proj) notify(`Project: ${proj.title}`);
  };

  const toggleDraftWorkspaceMode = (): void => {
    state.draftWorkspaceMode = state.draftWorkspaceMode === "worktree" ? "root" : "worktree";
    notify(
      state.draftWorkspaceMode === "worktree"
        ? "Workspace: New worktree"
        : "Workspace: Local checkout",
    );
    render();
  };

  const openNewThreadDialog = (): void => {
    const curProjectId =
      state.threadState?.projection?.thread.projectId ??
      activeShellThread()?.projectId ??
      getDraftProject()?.id ??
      null;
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
    const hasPendingRequest =
      (shellThread?.pendingRuntimeRequest ?? null) !== null ||
      (projection?.runtimeRequests.some((req) => req.status === "pending") ?? false);
    const next: "idle" | "working" | "blocked" = hasPendingRequest
      ? "blocked"
      : isCurrentThreadRunning()
        ? "working"
        : "idle";
    if (next === lastOscState) return;

    const prev = lastOscState;
    lastOscState = next;
    writeOsc7501(next);

    const label = projection?.thread.title ?? shellThread?.title ?? "T3 Code";
    if (next === "working") {
      lastWorkingSinceMs = Date.now();
    } else if (next === "blocked") {
      if (!options.pinned) writeOsc99("T3 Code · Approval needed", label);
    } else if (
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
    const completedRaw =
      activeShellThread()?.latestRunCompletedAt ??
      state.threadState?.projection?.thread.updatedAt ??
      "";
    const stamp = `${state.activeThreadId}:${String(completedRaw)}`;
    if (!opened && lastVisitedStamp === stamp) return;
    lastVisitedStamp = stamp;
    void client.visitThread(state.activeThreadId, { opened }).catch(() => {});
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

    if (state.activeThreadId && state.activeThreadId !== threadId) {
      persistCurrentDraft();
      const restored = savedDrafts.get(threadId);
      if (restored) {
        draft.text = restored.text;
        draft.cursor = restored.cursor;
        draft.undoStack.length = 0;
      } else {
        clearDraft(draft);
      }
      search.clearMentions();
    } else if (!state.activeThreadId && draft.text.length === 0) {
      const restored = savedDrafts.get(threadId);
      if (restored) {
        draft.text = restored.text;
        draft.cursor = restored.cursor;
        draft.undoStack.length = 0;
      }
    }

    threadSub = await closeSubscription(threadSub);
    promptSuggestionSub = await closeSubscription(promptSuggestionSub);

    state.activeThreadId = threadId;
    state.draftMode = false;
    state.draftLaunching = false;
    state.threadState = null;
    state.activeModal = "none";
    search.threadPickerSelectedId = threadId;
    state.lastError = null;
    ui.agentsFilter = "all";
    ui.agentsExpandedId = null;
    ui.bgDetailsOpen = false;
    state.collapsedOverrides.clear();
    state.planComments.clear();
    commandOutput.clear();
    state.promptSuggestion = null;
    state.manuallyMarkedUnread = false;
    lastVisitedStamp = null;
    state.loadedHistoryPages = [];
    state.loadingEarlierHistory = false;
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
      return merged;
    };

    threadSub = client.subscribeThread(threadId, {
      onState: (next) => {
        state.reconnectingNotice = null;
        state.threadState =
          state.loadedHistoryPages.length > 0 ? applyLoadedHistoryPages(next) : next;
        syncPaneCwd();
        updateOscStatus();
        preloadImageAttachments();
        syncLiveCommandOutputSubs();
        if (!isCurrentThreadRunning()) recordVisitIfNeeded(false);
        scheduleRender();
      },
      onError: handleStreamError,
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
    focusEditor();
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
      notify(`Loaded ${page.items.length} earlier items`);
    } catch (err) {
      state.lastError = err instanceof Error ? err.message : String(err);
    } finally {
      state.loadingEarlierHistory = false;
      render();
    }
  };

  const workspaceSheets = createWorkspaceSheetsController({
    client,
    state,
    getCurrentCwd,
    getCurrentModelSelection,
    attachLocalFilePaths: (paths) => assets.attachLocalFilePaths(paths),
    selectThread: (id) => selectThread(id),
    setModal,
    focusEditor,
    render: () => render(),
    notify: (msg) => notify(msg),
  });

  const search = createThreadSearchController({
    client,
    state,
    initialIncludeSettled: options.includeSettled,
    initialThreadId: options.initialThreadId,
    getCurrentCwd,
    getCurrentModelSelection,
    setModal,
    focusEditor,
    render: () => render(),
    notify: (msg) => notify(msg),
    onBuiltInAction: (action) => {
      switch (action) {
        case "toggle-plan":
          void actions.togglePlanMode();
          return;
        case "open-models":
          openModelPicker();
          return;
        case "open-diffs":
          workspaceSheets.openDiffSheet();
          return;
        case "open-prefs":
          setModal("prefs");
          return;
        case "open-agents":
          openAgentsSheet();
          return;
        case "open-find":
          search.openFindBar();
          return;
        case "open-branch":
          workspaceSheets.openBranchSheet("branches");
          return;
        case "open-pr":
          workspaceSheets.openBranchSheet("pr");
          return;
        case "fork-thread":
          void actions.forkCurrentThread();
          return;
        case "toggle-pin":
          void actions.togglePinThread();
          return;
        case "toggle-settle":
          void actions.toggleSettleThread();
          return;
        case "toggle-fold-all":
          toggleFoldAllTools();
          return;
        case "stop-run":
          void actions.stopActiveRun();
          return;
        case "mark-unread":
          if (state.activeThreadId) {
            state.manuallyMarkedUnread = true;
            void client
              .markThreadUnread(state.activeThreadId)
              .then(() => notify("Marked unread"))
              .catch(handleStreamError);
          }
          return;
      }
    },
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
    selectThread: (id) => selectThread(id),
    enterDraftMode,
    setModal,
    focusEditor,
    render: () => render(),
    notify,
  });

  onClipboardImage = (ev) => assets.queuePendingImage(ev);
  onClipboardText = (text) => {
    if (state.activeModal !== "none" || text.length === 0) return;
    const before = draft.text.slice(0, draft.cursor);
    const after = draft.text.slice(draft.cursor);
    draft.text = `${before}${text}${after}`;
    draft.cursor = before.length + text.length;
    search.refreshMentions();
    render();
  };

  const renderScheduler = createRenderScheduler(() => {
    renderThreadSurface({
      surface,
      editorNodeId: EDITOR_NODE_ID,
      client,
      isRemoteEnv,
      remoteSshHost,
      supportsWebNode,
      supportsDocNode,
      supportsJsonNode,
      state,
      assets,
      commandOutput,
      workspaceSheets,
      search,
      actions,
      ensureDraftDefaults,
      getDraftProject,
      getCurrentCwd,
      getCurrentModelSelection,
      getCurrentModelId,
      isCurrentThreadRunning,
      syncLiveCommandOutputSubs,
      selectThread: (id) => selectThread(id),
      loadEarlierTurns,
      openNewThreadDialog,
      openProjectPicker,
      pickDraftProject,
      toggleDraftWorkspaceMode,
      openModelPicker,
      openRuntimePicker,
      openAgentsSheet,
      openThreadShell,
      openDiffFileInEditor,
      askAboutDiffFile,
      setModal,
      focusEditor,
      render,
      notify,
    });
  }, 16);
  const render = (): void => renderScheduler.immediate();
  const scheduleRender = (): void => renderScheduler.coalesced();

  // Keep running/waiting elapsed timers fresh even during silent command stretches.
  const elapsedTickTimer = setInterval(() => {
    if (!paneVisible || state.activeModal !== "none") return;
    const hasBgWait = (activeShellThread()?.pendingBackgroundTasks?.length ?? 0) > 0;
    if (isCurrentThreadRunning() || hasBgWait) scheduleRender();
  }, 1_000);
  if (typeof (elapsedTickTimer as { unref?: () => void }).unref === "function") {
    (elapsedTickTimer as { unref: () => void }).unref();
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

  const navSub = options.pinned
    ? null
    : client.subscribeNav?.({
        onSelect: (ev) => {
          if (ev.source === paneSourceId || ev.source?.startsWith("triage:")) return;
          if (ev.threadId === state.activeThreadId && threadSub !== null) return;
          void selectThread(ev.threadId, { broadcast: false });
        },
      });

  render();
  if (state.activeThreadId) {
    await selectThread(state.activeThreadId);
  } else if (state.draftMode) {
    ensureDraftDefaults();
    syncPaneCwd();
    render();
    focusEditor();
  } else {
    surface.focus(null);
  }

  const handleModalKey = (key: Key): boolean =>
    dispatchThreadModalKey(key, {
      activeModal: state.activeModal,
      setModal,
      render,
      ui,
      search,
      sheets: workspaceSheets,
      projects: state.shellSnapshot?.projects ?? [],
      availableModels: state.availableModels,
      getCurrentEffortControl,
      getCurrentCwd,
      pickDraftProject,
      openNewThreadDialog,
      selectThread,
      triagePickerThread,
      pickModelChoice: (c, keep) => actions.pickModelChoice(c, keep),
      pickEffortChoice: (id, close) => actions.pickEffortChoice(id, close),
      pickRuntimeMode: (mode) => actions.pickRuntimeMode(mode),
      openDiffFileInEditor,
      askAboutDiffFile,
      attachLocalFilePaths: (paths) => assets.attachLocalFilePaths(paths),
    });

  try {
    for await (const input of session) {
      if (input.type === "event") {
        if (input.event.ev === "error") {
          state.lastError = `Tern TSP error: ${input.event.msg}`;
          render();
        } else if (input.event.ev === "visible") {
          paneVisible = input.event.visible;
          if (paneVisible && !isCurrentThreadRunning()) recordVisitIfNeeded(false);
        } else if (
          applyPlanCommentRawEvent(
            input.event.raw as Record<string, unknown> | undefined,
            state.planComments,
            () => `pc_${++planCommentSeq}`,
          )
        ) {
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

      dispatchThreadGlobalKey(key, {
        draft,
        activeMention: search.getActiveMention(),
        mentionCandidates: search.getMentionCandidates(),
        getMentionSelectedIdx: () => search.mentionSelectedIdx,
        setMentionSelectedIdx: (idx) => (search.mentionSelectedIdx = idx),
        clearMentions: () => search.clearMentions(),
        pickMentionCandidate: (c) => search.pickMentionCandidate(c),
        promptSuggestion: state.promptSuggestion,
        acceptPromptSuggestion: (text) => {
          draft.text = text;
          draft.cursor = text.length;
          state.promptSuggestion = null;
          render();
          focusEditor();
        },
        isCurrentThreadRunning,
        togglePlanMode: () => actions.togglePlanMode(),
        openThreadPicker: () => search.openThreadPicker(),
        openNewThreadDialog,
        openModelPicker,
        openRuntimePicker,
        openDiffSheet: () => workspaceSheets.openDiffSheet(),
        openAgentsSheet,
        openFindBar: () => search.openFindBar(),
        toggleFoldAllTools,
        recallPromptHistory: (dir) => actions.recallPromptHistory(dir),
        resetPromptHistoryNav: () => actions.resetPromptHistoryNav(),
        stopActiveRun: () => actions.stopActiveRun(),
        toggleSettleThread: () => actions.toggleSettleThread(),
        isDraftMode: () => isDraftActive(state),
        toggleDraftWorkspaceMode,
        openPrefs: () => setModal("prefs"),
        submitText: (text, mode) => actions.submitText(text, mode),
        submitAndNextThread: () => actions.submitAndNextThread(),
        submitAndNewThread: () => actions.submitAndNewThread(),
        refreshMentions: () => search.refreshMentions(),
        render,
      });
    }
  } finally {
    persistCurrentDraft();
    savedDrafts.dispose();
    clearInterval(elapsedTickTimer);
    search.dispose();
    renderScheduler.dispose();
    writeOsc7501("idle");
    filteredPaste.dispose();
    commandOutput.clear();
    await closeSubscription(promptSuggestionSub);
    await closeSubscription(threadSub);
    if (navSub) await closeSubscription(navSub);
    await closeSubscription(shellSub);
    await session.close();
  }
}
