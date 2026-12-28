import { join } from "node:path";
import { resolveDefaultModelSelection, type T3Backend } from "../../t3/backend.ts";
import type {
  CheckpointId,
  ModelSelection,
  ProjectEntry,
  ProjectReadFileResult,
  ThreadId,
  VcsRef,
} from "../../t3/contracts.ts";
import {
  createDiffPanelState,
  extractDiffFromPreviewSources,
  splitUnifiedDiff,
  type DiffPanelState,
  type DiffSourceTab,
} from "../overlays/diffSheet.tsx";
import { pickLocalFiles } from "../composer/filePicker.ts";
import type { ThreadModalKind } from "./keys.ts";
import { isDraftActive, type ThreadPaneState } from "./state.ts";

export interface WorkspaceSheetsDeps {
  readonly client: T3Backend;
  readonly state: ThreadPaneState;
  readonly isRemoteEnv?: boolean;
  readonly getCurrentCwd: () => string | null;
  readonly getCurrentModelSelection: () => ModelSelection | undefined;
  readonly attachLocalFilePaths: (paths: readonly string[]) => Promise<void>;
  readonly selectThread: (threadId: ThreadId) => Promise<void>;
  readonly setModal: (next: ThreadModalKind) => void;
  readonly focusEditor: () => void;
  readonly render: () => void;
  readonly notify: (message: string) => void;
}

export interface WorkspaceSheetsController {
  // Diff & checkpoint sheet
  readonly diffState: DiffPanelState;
  diffSelectedCheckpointId: CheckpointId | undefined;
  loadDiffs(tab?: DiffSourceTab): Promise<void>;
  openDiffSheet(): void;

  // Remote file viewer sheet
  readonly getFileViewPath: () => string;
  readonly getFileViewLine: () => number | undefined;
  readonly isFileViewLoading: () => boolean;
  readonly getFileViewError: () => string | null;
  readonly getFileViewResult: () => ProjectReadFileResult | null;
  openFileViewerSheet(filePath: string, line?: number): void;

  // Git branch switcher & PR thread launcher
  branchSheetTab: "branches" | "pr";
  branchQuery: string;
  branchSelectedRef: string | undefined;
  prReference: string;
  prMode: "worktree" | "local";
  readonly getBranchRefs: () => readonly VcsRef[];
  readonly isBranchLoading: () => boolean;
  readonly isBranchSwitching: () => boolean;
  readonly getBranchError: () => string | null;
  clearBranchError(): void;
  readonly isPrPreparing: () => boolean;
  refreshBranchRefs(query?: string): void;
  openBranchSheet(tab?: "branches" | "pr"): void;
  switchToBranch(refName: string): Promise<void>;
  launchPrThread(): Promise<void>;

  // Attach file picker
  attachPickerQuery: string;
  attachPickerSelectedPath: string | undefined;
  readonly getAttachPickerEntries: () => readonly ProjectEntry[];
  readonly isAttachPickerLoading: () => boolean;
  readonly getAttachPickerWindowRange: () =>
    { readonly at: number; readonly count: number } | undefined;
  setAttachPickerWindowRange(from: number, to: number): void;
  ensureAttachSelectionInWindow(selectedPath: string): void;
  refreshAttachFilePicker(): void;
  openFallbackAttachPicker(): void;
  attachPickedPath(relPath: string): Promise<void>;
  openFilePickerForAttach(): Promise<void>;
}

export function createWorkspaceSheetsController(
  deps: WorkspaceSheetsDeps,
): WorkspaceSheetsController {
  const diffState = createDiffPanelState();
  let diffSeq = 0;

  // Remote file viewer state
  let fileViewPath = "";
  let fileViewLine: number | undefined;
  let fileViewLoading = false;
  let fileViewError: string | null = null;
  let fileViewResult: ProjectReadFileResult | null = null;
  let fileViewSeq = 0;

  // Git branch & PR state
  let branchRefs: readonly VcsRef[] = [];
  let branchLoading = false;
  let branchSwitching = false;
  let branchError: string | null = null;
  let branchRefsSeq = 0;
  let branchSwitchSeq = 0;
  let prPreparing = false;

  // Attach file picker state
  let filePickerOpen = false;
  let attachPickerEntries: readonly ProjectEntry[] = [];
  let attachPickerLoading = false;
  let attachPickerReqSeq = 0;
  let attachPickerWindowRange: { readonly at: number; readonly count: number } | undefined;

  const ctrl: WorkspaceSheetsController = {
    diffState,
    diffSelectedCheckpointId: undefined,

    async loadDiffs(tab: DiffSourceTab = diffState.tab) {
      const seq = ++diffSeq;
      const originThreadId = deps.state.activeThreadId;
      const originDraft = isDraftActive(deps.state);
      const isStillCurrent = () =>
        seq === diffSeq &&
        deps.state.activeThreadId === originThreadId &&
        isDraftActive(deps.state) === originDraft;

      diffState.tab = tab;
      diffState.error = null;
      diffState.restoreResult = null;
      diffState.confirmRevertId = null;

      if (tab === "checkpoints") {
        diffState.loading = false;
        deps.render();
        return;
      }

      diffState.loading = true;
      deps.render();

      try {
        if (tab === "thread") {
          const activeThreadId = deps.state.activeThreadId;
          if (!activeThreadId) {
            diffState.rawDiff = "";
            diffState.files = [];
          } else {
            const checkpoints = deps.state.threadState?.projection?.checkpoints ?? [];
            const maxTurn = checkpoints.reduce(
              (max, cp) => Math.max(max, cp.appRunOrdinal ?? cp.ordinalWithinScope),
              0,
            );
            if (maxTurn <= 0) {
              diffState.rawDiff = "";
              diffState.files = [];
            } else {
              const result = await deps.client.getFullThreadDiff(activeThreadId, maxTurn);
              if (!isStillCurrent()) return;
              diffState.rawDiff = result.diff;
              diffState.files = splitUnifiedDiff(result.diff);
            }
          }
        } else {
          const cwd = deps.getCurrentCwd();
          if (!cwd) {
            diffState.rawDiff = "";
            diffState.files = [];
          } else {
            const sources = await deps.client.getReviewDiffPreview(cwd, tab);
            if (!isStillCurrent()) return;
            const raw = extractDiffFromPreviewSources(sources, tab);
            diffState.rawDiff = raw;
            diffState.files = splitUnifiedDiff(raw);
          }
        }
        if (!isStillCurrent()) return;
        if (!diffState.files.some((f) => f.path === diffState.selectedFile)) {
          diffState.selectedFile = diffState.files[0]?.path ?? null;
        }
      } catch (err) {
        if (!isStillCurrent()) return;
        diffState.error = err instanceof Error ? err.message : String(err);
      } finally {
        if (seq === diffSeq) diffState.loading = false;
        if (isStillCurrent()) deps.render();
      }
    },

    openDiffSheet() {
      deps.setModal("diffs");
      void ctrl.loadDiffs(diffState.tab);
    },

    getFileViewPath: () => fileViewPath,
    getFileViewLine: () => fileViewLine,
    isFileViewLoading: () => fileViewLoading,
    getFileViewError: () => fileViewError,
    getFileViewResult: () => fileViewResult,

    openFileViewerSheet(filePath: string, line?: number) {
      const cwd = deps.getCurrentCwd();
      fileViewPath = filePath;
      fileViewLine = line;
      fileViewError = null;
      fileViewResult = null;
      if (!cwd || !deps.client.readProjectFile) {
        fileViewLoading = false;
        fileViewError = "File preview over RPC is unavailable for this thread.";
        deps.setModal("file-view");
        return;
      }
      fileViewLoading = true;
      deps.setModal("file-view");
      const seq = ++fileViewSeq;
      const originThreadId = deps.state.activeThreadId;
      void deps.client
        .readProjectFile(cwd, filePath)
        .then((res) => {
          if (seq !== fileViewSeq || deps.state.activeThreadId !== originThreadId) return;
          fileViewResult = res;
          fileViewLoading = false;
          deps.render();
        })
        .catch((err) => {
          if (seq !== fileViewSeq || deps.state.activeThreadId !== originThreadId) return;
          fileViewError = err instanceof Error ? err.message : String(err);
          fileViewLoading = false;
          deps.render();
        });
    },

    branchSheetTab: "branches",
    branchQuery: "",
    branchSelectedRef: undefined,
    prReference: "",
    prMode: "worktree",
    getBranchRefs: () => branchRefs,
    isBranchLoading: () => branchLoading,
    isBranchSwitching: () => branchSwitching,
    getBranchError: () => branchError,
    clearBranchError() {
      branchError = null;
    },
    isPrPreparing: () => prPreparing,

    refreshBranchRefs(query = ctrl.branchQuery) {
      const cwd = deps.getCurrentCwd();
      if (!cwd || !deps.client.listVcsRefs) return;
      const seq = ++branchRefsSeq;
      const originThreadId = deps.state.activeThreadId;
      const originDraft = isDraftActive(deps.state);
      const isStillCurrent = () =>
        seq === branchRefsSeq &&
        deps.state.activeThreadId === originThreadId &&
        isDraftActive(deps.state) === originDraft &&
        deps.getCurrentCwd() === cwd;
      branchLoading = true;
      branchError = null;
      deps.render();
      void deps.client
        .listVcsRefs(cwd, query, 60)
        .then((res) => {
          if (!isStillCurrent()) {
            if (seq === branchRefsSeq) branchLoading = false;
            return;
          }
          branchRefs = Array.isArray(res?.refs) ? res.refs : [];
          if (!branchRefs.some((r) => r.name === ctrl.branchSelectedRef)) {
            ctrl.branchSelectedRef = branchRefs.find((r) => r.current)?.name ?? branchRefs[0]?.name;
          }
          branchLoading = false;
          deps.render();
        })
        .catch((err) => {
          if (!isStillCurrent()) {
            if (seq === branchRefsSeq) branchLoading = false;
            return;
          }
          branchError = err instanceof Error ? err.message : String(err);
          branchLoading = false;
          deps.render();
        });
    },

    openBranchSheet(tab: "branches" | "pr" = "branches") {
      if (!deps.getCurrentCwd()) {
        deps.notify("No git checkout for this thread");
        return;
      }
      ctrl.branchSheetTab = tab;
      ctrl.branchQuery = "";
      branchError = null;
      deps.setModal("branch");
      if (tab === "branches") {
        ctrl.refreshBranchRefs("");
      }
    },

    async switchToBranch(refName: string) {
      if (isDraftActive(deps.state)) {
        deps.state.draftBranch = refName;
        deps.setModal("none");
        return;
      }
      const cwd = deps.getCurrentCwd();
      if (!cwd || !deps.client.switchVcsRef || branchSwitching) return;
      const seq = ++branchSwitchSeq;
      const originThreadId = deps.state.activeThreadId;
      const isStillCurrent = () =>
        seq === branchSwitchSeq &&
        deps.state.activeThreadId === originThreadId &&
        !isDraftActive(deps.state) &&
        deps.getCurrentCwd() === cwd;
      branchSwitching = true;
      branchError = null;
      deps.render();
      try {
        const res = await deps.client.switchVcsRef(cwd, refName);
        if (!isStillCurrent()) return;
        deps.state.resolvedGitBranch = res.refName ?? refName;
        deps.state.resolvedGitBranchCwd = cwd;
        if (deps.state.activeModal === "branch") {
          deps.setModal("none");
        }
      } catch (err) {
        if (!isStillCurrent()) return;
        branchError = err instanceof Error ? err.message : String(err);
      } finally {
        if (seq === branchSwitchSeq) branchSwitching = false;
        if (isStillCurrent()) deps.render();
      }
    },

    async launchPrThread() {
      const cwd = deps.getCurrentCwd();
      const ref = ctrl.prReference.trim();
      if (!cwd || !ref || !deps.client.preparePullRequestThread || prPreparing) return;
      const { activeThreadId, shellSnapshot } = deps.state;
      const shellThread =
        activeThreadId && shellSnapshot
          ? shellSnapshot.threads.find((t) => t.id === activeThreadId)
          : undefined;
      const projectId =
        deps.state.threadState?.projection?.thread.projectId ??
        shellThread?.projectId ??
        shellSnapshot?.projects[0]?.id;
      if (!projectId) {
        branchError = "No active project found for launching a PR thread.";
        deps.render();
        return;
      }
      const modelSel = resolveDefaultModelSelection(
        deps.state.availableModels,
        deps.getCurrentModelSelection(),
      );
      if (!modelSel) {
        branchError = "No enabled provider model available.";
        deps.render();
        return;
      }

      prPreparing = true;
      branchError = null;
      deps.render();
      try {
        const prepared = await deps.client.preparePullRequestThread(cwd, ref, ctrl.prMode);
        const pr = prepared.pullRequest;
        const createdId = await deps.client.launchThread({
          projectId,
          title: `PR #${pr.number}: ${pr.title}`.slice(0, 72),
          modelSelection: modelSel,
          runtimeMode: "auto-accept-edits",
          interactionMode: "default",
          workspaceMode: ctrl.prMode === "worktree" ? "worktree" : "root",
          branch: prepared.branch,
          worktreePath: prepared.worktreePath ?? null,
        });
        ctrl.prReference = "";
        prPreparing = false;
        deps.setModal("none");
        await deps.selectThread(createdId);
      } catch (err) {
        branchError = err instanceof Error ? err.message : String(err);
        prPreparing = false;
        deps.render();
      }
    },

    attachPickerQuery: "",
    attachPickerSelectedPath: undefined,
    getAttachPickerEntries: () => attachPickerEntries,
    isAttachPickerLoading: () => attachPickerLoading,
    getAttachPickerWindowRange: () => attachPickerWindowRange,

    setAttachPickerWindowRange(from: number, to: number) {
      if (!Number.isFinite(from) || !Number.isFinite(to)) return;
      const at = Math.max(0, Math.floor(from));
      const count = Math.max(20, Math.ceil(to) - at);
      if (attachPickerWindowRange?.at === at && attachPickerWindowRange?.count === count) {
        return;
      }
      attachPickerWindowRange = { at, count };
      deps.render();
    },

    ensureAttachSelectionInWindow(selectedPath: string) {
      const files = attachPickerEntries.filter((e) => e.kind === "file");
      const idx = files.findIndex((f) => f.path === selectedPath);
      if (idx < 0) return;
      const cur = attachPickerWindowRange ?? { at: 0, count: 60 };
      if (idx < cur.at) {
        attachPickerWindowRange = { at: idx, count: cur.count };
      } else if (idx >= cur.at + cur.count) {
        attachPickerWindowRange = { at: Math.max(0, idx - cur.count + 1), count: cur.count };
      }
    },

    refreshAttachFilePicker() {
      const cwd = deps.getCurrentCwd();
      if (!cwd) {
        attachPickerEntries = [];
        attachPickerLoading = false;
        attachPickerWindowRange = undefined;
        deps.render();
        return;
      }
      const seq = ++attachPickerReqSeq;
      attachPickerLoading = true;
      attachPickerWindowRange = undefined;
      deps.render();
      void deps.client
        .searchWorkspaceEntries(cwd, ctrl.attachPickerQuery, 400)
        .then((entries) => {
          if (seq !== attachPickerReqSeq) return;
          attachPickerEntries = entries;
          attachPickerLoading = false;
          const files = entries.filter((e) => e.kind === "file");
          if (!files.some((f) => f.path === ctrl.attachPickerSelectedPath)) {
            ctrl.attachPickerSelectedPath = files[0]?.path;
          }
          deps.render();
        })
        .catch(() => {
          if (seq !== attachPickerReqSeq) return;
          attachPickerLoading = false;
          deps.render();
        });
    },

    openFallbackAttachPicker() {
      ctrl.attachPickerQuery = "";
      ctrl.attachPickerSelectedPath = undefined;
      attachPickerWindowRange = undefined;
      deps.setModal("attach-file");
      ctrl.refreshAttachFilePicker();
    },

    async attachPickedPath(relPath: string) {
      if (deps.isRemoteEnv) {
        deps.notify("Attaching remote server paths requires @mention or local clipboard paste");
        return;
      }
      await deps.attachLocalFilePaths([join(deps.getCurrentCwd() ?? process.cwd(), relPath)]);
    },

    async openFilePickerForAttach() {
      if (filePickerOpen) return;
      filePickerOpen = true;
      try {
        const result = await pickLocalFiles({
          title: "Attach files to T3 Code",
          startDir: deps.isRemoteEnv ? undefined : (deps.getCurrentCwd() ?? undefined),
          multiple: true,
        });
        if (result.kind === "picked") {
          await deps.attachLocalFilePaths(result.paths);
          deps.focusEditor();
        } else if (result.kind === "cancelled") {
          deps.focusEditor();
        } else {
          ctrl.openFallbackAttachPicker();
        }
      } finally {
        filePickerOpen = false;
      }
    },
  };

  return ctrl;
}
