import { mkdir, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, resolve } from "node:path";
import type { T3Backend } from "../../t3/backend.ts";
import type {
  AgentToolsListResult,
  ModelSelection,
  OrchestrationV2SearchThreadResult,
  OrchestrationV2ShellSnapshot,
  OrchestrationV2ThreadShell,
  RunId,
  ThreadId,
  ThreadIssueLink,
  ThreadPullRequestLink,
  ThreadToolOverrides,
} from "../../t3/contracts.ts";
import { providerSupportsManualCompaction } from "../composer/contextSheet.tsx";
import { clearDraft } from "../composer/draft.ts";
import type { ThreadModalKind } from "./keys.ts";
import type { ThreadPaneState } from "./state.ts";

export interface ConfirmActionState {
  readonly title: string;
  readonly body: string;
  readonly confirmLabel: string;
  readonly danger?: boolean;
  readonly onConfirm: () => Promise<void>;
}

export interface QuickFlowsDeps {
  readonly client: T3Backend;
  readonly state: ThreadPaneState;
  readonly getCurrentCwd: () => string | null;
  readonly getCurrentModelSelection: () => ModelSelection | undefined;
  readonly isCurrentThreadRunning: () => boolean;
  readonly selectThread: (threadId: ThreadId) => Promise<void>;
  readonly openNewThreadDialog: () => void;
  readonly setModal: (next: ThreadModalKind) => void;
  readonly focusEditor: () => void;
  readonly render: () => void;
  readonly notify: (
    message: string,
    opts?: { readonly tone?: "info" | "success" | "warning" | "error" },
  ) => void;
}

export interface ThreadQuickFlowsController {
  // Rename thread
  renameDraft: string;
  renameSaving: boolean;
  renameError: string | null;
  openRenameModal(): void;
  renameDirect(title: string): Promise<void>;
  submitRename(): Promise<void>;

  // Save proposed plan
  savePlanPath: string;
  savePlanSaving: boolean;
  savePlanError: string | null;
  openSavePlanModal(markdown: string): void;
  submitSavePlan(): Promise<void>;

  // Destructive action confirmation
  readonly getConfirmAction: () => ConfirmActionState | null;
  confirmBusy: boolean;
  requestDeleteThread(thread?: Pick<OrchestrationV2ThreadShell, "id" | "title"> | null): void;
  runConfirmAction(): Promise<void>;
  cancelConfirmAction(): void;

  // In-thread search (/find)
  searchQuery: string;
  searchLoading: boolean;
  searchError: string | null;
  searchResult: OrchestrationV2SearchThreadResult | null;
  searchSelectedIndex: number;
  openFindInThread(initialQuery?: string): void;
  setFindQuery(query: string): void;
  stepFindMatch(delta: -1 | 1): void;
  selectFindIndex(index: number): void;

  // Archived threads
  archivedQuery: string;
  archivedSelectedId: string | undefined;
  archivedLoading: boolean;
  archivedError: string | null;
  readonly getArchivedSnapshot: () => OrchestrationV2ShellSnapshot | null;
  openArchivedThreads(): void;
  unarchiveAndOpen(thread: OrchestrationV2ThreadShell): Promise<void>;

  // Queued run edit
  beginEditQueuedRun(runId: RunId, text: string): void;
  cancelEditQueuedRun(): void;
  saveEditedQueuedRun(text: string): Promise<boolean>;

  // Context & compaction
  openContextModal(): void;
  compactCurrentThread(): Promise<void>;

  // Automations, PR/Issue controls, & Worktree retry
  readonly getAgentTools: () => AgentToolsListResult | null;
  loadAgentTools(): void;
  toggleAutoSettle(enabled?: boolean): Promise<void>;
  toggleMcpServer(name: string, enabled: boolean): Promise<void>;
  toggleSkill(name: string, enabled: boolean): Promise<void>;
  toggleWatchPr(pr: ThreadPullRequestLink, watching: boolean): Promise<void>;
  unlinkPr(pr: ThreadPullRequestLink): Promise<void>;
  unlinkIssue(issue: ThreadIssueLink): Promise<void>;
  retryWorktreeSetup(): Promise<void>;
}

export function createThreadQuickFlows(deps: QuickFlowsDeps): ThreadQuickFlowsController {
  const { client, state } = deps;

  let savePlanMarkdown = "";
  let confirmAction: ConfirmActionState | null = null;
  let searchSeq = 0;
  let searchTimer: ReturnType<typeof setTimeout> | null = null;
  let archivedSnapshot: OrchestrationV2ShellSnapshot | null = null;
  let archivedSeq = 0;
  let agentTools: AgentToolsListResult | null = null;
  let agentToolsSeq = 0;

  const setError = (err: unknown) => {
    state.lastError = err instanceof Error ? err.message : String(err);
    deps.render();
  };

  const runSearchNow = (query: string, index?: number): void => {
    const tid = state.activeThreadId;
    const trimmed = query.trim();
    if (!tid || trimmed.length === 0 || !client.searchThread) {
      ctrl.searchLoading = false;
      ctrl.searchError = null;
      ctrl.searchResult = null;
      ctrl.searchSelectedIndex = 0;
      deps.render();
      return;
    }
    const seq = ++searchSeq;
    ctrl.searchLoading = true;
    ctrl.searchError = null;
    deps.render();
    void client
      .searchThread(tid, trimmed, index !== undefined ? { index } : undefined)
      .then((res) => {
        if (seq !== searchSeq) return;
        ctrl.searchLoading = false;
        ctrl.searchResult = res;
        ctrl.searchSelectedIndex = res.activeIndex ?? index ?? 0;
        deps.render();
      })
      .catch((err) => {
        if (seq !== searchSeq) return;
        ctrl.searchLoading = false;
        ctrl.searchError = err instanceof Error ? err.message : String(err);
        deps.render();
      });
  };

  const ctrl: ThreadQuickFlowsController = {
    renameDraft: "",
    renameSaving: false,
    renameError: null,
    openRenameModal() {
      if (!state.activeThreadId) return;
      const curTitle =
        state.threadState?.projection?.thread.title ??
        state.shellSnapshot?.threads.find((t) => t.id === state.activeThreadId)?.title ??
        "";
      ctrl.renameDraft = curTitle;
      ctrl.renameSaving = false;
      ctrl.renameError = null;
      deps.setModal("rename");
    },
    async renameDirect(title: string) {
      const tid = state.activeThreadId;
      const clean = title.trim();
      if (!tid || !clean) {
        ctrl.openRenameModal();
        return;
      }
      try {
        await client.renameThread(tid, clean);
        deps.notify(`Renamed thread to "${clean}"`, { tone: "success" });
      } catch (err) {
        setError(err);
      }
    },
    async submitRename() {
      const tid = state.activeThreadId;
      const clean = ctrl.renameDraft.trim();
      if (!tid || !clean || ctrl.renameSaving) return;
      ctrl.renameSaving = true;
      ctrl.renameError = null;
      deps.render();
      try {
        await client.renameThread(tid, clean);
        ctrl.renameSaving = false;
        deps.setModal("none");
        deps.notify(`Renamed thread to "${clean}"`, { tone: "success" });
      } catch (err) {
        ctrl.renameSaving = false;
        ctrl.renameError = err instanceof Error ? err.message : String(err);
        deps.render();
      }
    },

    savePlanPath: "plan.md",
    savePlanSaving: false,
    savePlanError: null,
    openSavePlanModal(markdown: string) {
      savePlanMarkdown = markdown;
      ctrl.savePlanPath = "plan.md";
      ctrl.savePlanSaving = false;
      ctrl.savePlanError = null;
      deps.setModal("save-plan");
    },
    async submitSavePlan() {
      const cwd = deps.getCurrentCwd();
      const rawPath = ctrl.savePlanPath.trim();
      if (!cwd || !rawPath || ctrl.savePlanSaving) return;
      ctrl.savePlanSaving = true;
      ctrl.savePlanError = null;
      deps.render();
      try {
        const target = isAbsolute(rawPath) ? rawPath : resolve(cwd, rawPath);
        await mkdir(dirname(target), { recursive: true });
        await writeFile(target, `${savePlanMarkdown.trimEnd()}\n`, "utf8");
        ctrl.savePlanSaving = false;
        deps.setModal("none");
        deps.notify(`Saved plan to ${rawPath}`, { tone: "success" });
      } catch (err) {
        ctrl.savePlanSaving = false;
        ctrl.savePlanError = err instanceof Error ? err.message : String(err);
        deps.render();
      }
    },

    getConfirmAction: () => confirmAction,
    confirmBusy: false,
    requestDeleteThread(target) {
      const activeId = state.activeThreadId;
      const resolved =
        target ??
        (activeId
          ? {
              id: activeId,
              title:
                state.threadState?.projection?.thread.title ??
                state.shellSnapshot?.threads.find((t) => t.id === activeId)?.title ??
                activeId,
            }
          : null);
      if (!resolved || !client.deleteThread) {
        deps.notify("Thread deletion is not supported by this server.", { tone: "warning" });
        return;
      }
      confirmAction = {
        title: "Delete thread?",
        body: `Delete “${resolved.title}”? This permanently removes the thread and cannot be undone.`,
        confirmLabel: "Delete thread",
        danger: true,
        onConfirm: async () => {
          await client.deleteThread!(resolved.id);
          if (archivedSnapshot) {
            archivedSnapshot = {
              ...archivedSnapshot,
              threads: archivedSnapshot.threads.filter((t) => t.id !== resolved.id),
            };
          }
          if (state.activeThreadId === resolved.id) {
            const next = state.shellSnapshot?.threads.find((t) => t.id !== resolved.id);
            if (next) {
              await deps.selectThread(next.id);
            } else {
              deps.openNewThreadDialog();
            }
          }
          deps.notify(`Deleted "${resolved.title}"`, { tone: "success" });
        },
      };
      ctrl.confirmBusy = false;
      deps.setModal("confirm");
    },
    async runConfirmAction() {
      if (!confirmAction || ctrl.confirmBusy) return;
      ctrl.confirmBusy = true;
      deps.render();
      try {
        await confirmAction.onConfirm();
        confirmAction = null;
        ctrl.confirmBusy = false;
        deps.setModal("none");
      } catch (err) {
        ctrl.confirmBusy = false;
        confirmAction = null;
        deps.setModal("none");
        setError(err);
      }
    },
    cancelConfirmAction() {
      confirmAction = null;
      ctrl.confirmBusy = false;
      deps.setModal("none");
    },

    searchQuery: "",
    searchLoading: false,
    searchError: null,
    searchResult: null,
    searchSelectedIndex: 0,
    openFindInThread(initialQuery) {
      if (!state.activeThreadId) return;
      if (typeof initialQuery === "string") {
        ctrl.searchQuery = initialQuery;
      }
      ctrl.searchError = null;
      deps.setModal("find");
      if (ctrl.searchQuery.trim().length > 0) {
        runSearchNow(ctrl.searchQuery, 0);
      }
    },
    setFindQuery(query: string) {
      ctrl.searchQuery = query;
      ctrl.searchSelectedIndex = 0;
      if (searchTimer !== null) clearTimeout(searchTimer);
      if (query.trim().length === 0) {
        runSearchNow("");
        return;
      }
      deps.render();
      searchTimer = setTimeout(() => {
        searchTimer = null;
        runSearchNow(query, 0);
      }, 140);
    },
    stepFindMatch(delta: -1 | 1) {
      const total = ctrl.searchResult?.totalMatches ?? ctrl.searchResult?.total ?? 0;
      if (total <= 0) return;
      const next = (ctrl.searchSelectedIndex + delta + total) % total;
      ctrl.searchSelectedIndex = next;
      runSearchNow(ctrl.searchQuery, next);
    },
    selectFindIndex(index: number) {
      ctrl.searchSelectedIndex = index;
      deps.render();
    },

    archivedQuery: "",
    archivedSelectedId: undefined,
    archivedLoading: false,
    archivedError: null,
    getArchivedSnapshot: () => archivedSnapshot,
    openArchivedThreads() {
      ctrl.archivedError = null;
      deps.setModal("archived");
      if (!client.getArchivedShellSnapshot) {
        ctrl.archivedError = "Archived thread browsing is not supported by this server.";
        deps.render();
        return;
      }
      const seq = ++archivedSeq;
      ctrl.archivedLoading = true;
      deps.render();
      void client
        .getArchivedShellSnapshot()
        .then((snap) => {
          if (seq !== archivedSeq) return;
          archivedSnapshot = snap;
          ctrl.archivedLoading = false;
          ctrl.archivedSelectedId = snap.threads[0]?.id;
          deps.render();
        })
        .catch((err) => {
          if (seq !== archivedSeq) return;
          ctrl.archivedLoading = false;
          ctrl.archivedError = err instanceof Error ? err.message : String(err);
          deps.render();
        });
    },
    async unarchiveAndOpen(thread: OrchestrationV2ThreadShell) {
      if (!client.unarchiveThread) {
        deps.notify("Unarchive is not supported by this server.", { tone: "warning" });
        return;
      }
      try {
        await client.unarchiveThread(thread.id);
        if (archivedSnapshot) {
          archivedSnapshot = {
            ...archivedSnapshot,
            threads: archivedSnapshot.threads.filter((t) => t.id !== thread.id),
          };
        }
        deps.setModal("none");
        await deps.selectThread(thread.id);
        deps.notify(`Restored "${thread.title}"`, { tone: "success" });
      } catch (err) {
        setError(err);
      }
    },

    beginEditQueuedRun(runId: RunId, text: string) {
      const prevDraftText = state.editingQueuedRun
        ? state.editingQueuedRun.prevDraftText
        : state.draft.text;
      state.editingQueuedRun = { runId, originalText: text, prevDraftText };
      state.draft.text = text;
      state.draft.cursor = text.length;
      state.draft.undoStack.length = 0;
      deps.render();
      deps.focusEditor();
    },
    cancelEditQueuedRun() {
      const cur = state.editingQueuedRun;
      if (!cur) return;
      state.editingQueuedRun = null;
      state.draft.text = cur.prevDraftText;
      state.draft.cursor = cur.prevDraftText.length;
      state.draft.undoStack.length = 0;
      deps.render();
      deps.focusEditor();
    },
    async saveEditedQueuedRun(text: string): Promise<boolean> {
      const cur = state.editingQueuedRun;
      const tid = state.activeThreadId;
      if (!cur || !tid) return false;
      const clean = text.trim();
      if (!clean) {
        deps.notify("Queued message cannot be empty (Esc cancels).", { tone: "warning" });
        return true;
      }
      try {
        if (client.editQueuedRun) {
          await client.editQueuedRun(tid, cur.runId, clean, {
            modelSelection: deps.getCurrentModelSelection(),
          });
        } else {
          // Graceful fallback on servers without `queued-run.edit`
          await client.cancelQueuedRun(tid, cur.runId);
          await client.sendMessage(tid, clean, {
            dispatchMode: "queue",
            modelSelection: deps.getCurrentModelSelection(),
          });
        }
        state.editingQueuedRun = null;
        if (cur.prevDraftText) {
          state.draft.text = cur.prevDraftText;
          state.draft.cursor = cur.prevDraftText.length;
          state.draft.undoStack.length = 0;
        } else {
          clearDraft(state.draft);
        }
        deps.notify("Updated queued message", { tone: "success" });
        deps.render();
      } catch (err) {
        setError(err);
      }
      return true;
    },

    openContextModal() {
      deps.setModal("context");
    },
    async compactCurrentThread() {
      const tid = state.activeThreadId;
      if (!tid) return;
      if (deps.isCurrentThreadRunning()) {
        deps.notify("Wait for the active turn to finish before compacting.", { tone: "warning" });
        return;
      }
      if (
        !providerSupportsManualCompaction(state.liveServerConfig, deps.getCurrentModelSelection())
      ) {
        deps.notify("Manual /compact is not supported by the current provider.", {
          tone: "warning",
        });
        return;
      }
      deps.setModal("none");
      try {
        await client.sendMessage(tid, "/compact", {
          dispatchMode: "auto",
          modelSelection: deps.getCurrentModelSelection(),
        });
        deps.notify("Compacting conversation context…", { tone: "info" });
      } catch (err) {
        setError(err);
      }
    },

    getAgentTools: () => agentTools,
    loadAgentTools() {
      if (!client.listAgentTools) return;
      const tid = state.activeThreadId;
      const shell =
        tid && state.shellSnapshot
          ? state.shellSnapshot.threads.find((t) => t.id === tid)
          : undefined;
      const projectId = shell?.projectId ?? state.draftProjectId ?? undefined;
      const seq = ++agentToolsSeq;
      void client
        .listAgentTools({
          ...(tid ? { threadId: tid } : {}),
          ...(projectId ? { projectId } : {}),
        })
        .then((res) => {
          if (seq !== agentToolsSeq) return;
          agentTools = res;
          deps.render();
        })
        .catch(() => {});
    },
    async toggleAutoSettle(enabled?: boolean) {
      const tid = state.activeThreadId;
      if (!tid || !client.setThreadAutoSettle) return;
      const shell = state.shellSnapshot?.threads.find((t) => t.id === tid);
      const currentlyEnabled = !shell?.autoSettleDisabledAt;
      const next = enabled ?? !currentlyEnabled;
      try {
        await client.setThreadAutoSettle(tid, next);
        deps.notify(next ? "Auto-settle enabled" : "Auto-settle disabled", { tone: "success" });
      } catch (err) {
        setError(err);
      }
    },
    async toggleMcpServer(name: string, enabled: boolean) {
      const tid = state.activeThreadId;
      if (!tid || !client.setThreadToolOverrides) return;
      const shell = state.shellSnapshot?.threads.find((t) => t.id === tid);
      const prev = shell?.toolOverrides ?? {};
      const next: ThreadToolOverrides = {
        ...prev,
        mcpServers: { ...(prev.mcpServers ?? {}), [name]: enabled },
      };
      try {
        await client.setThreadToolOverrides(tid, next);
        ctrl.loadAgentTools();
        deps.notify(`${enabled ? "Enabled" : "Disabled"} MCP server ${name}`, { tone: "success" });
      } catch (err) {
        setError(err);
      }
    },
    async toggleSkill(name: string, enabled: boolean) {
      const tid = state.activeThreadId;
      if (!tid || !client.setThreadToolOverrides) return;
      const shell = state.shellSnapshot?.threads.find((t) => t.id === tid);
      const prev = shell?.toolOverrides ?? {};
      const next: ThreadToolOverrides = {
        ...prev,
        skills: { ...(prev.skills ?? {}), [name]: enabled },
      };
      try {
        await client.setThreadToolOverrides(tid, next);
        ctrl.loadAgentTools();
        deps.notify(`${enabled ? "Enabled" : "Disabled"} skill ${name}`, { tone: "success" });
      } catch (err) {
        setError(err);
      }
    },
    async toggleWatchPr(pr: ThreadPullRequestLink, watching: boolean) {
      const tid = state.activeThreadId;
      if (!tid || !client.watchPullRequest) return;
      try {
        await client.watchPullRequest(
          tid,
          { host: pr.host, repository: pr.repository, number: pr.number },
          watching,
        );
        deps.notify(watching ? `Watching PR #${pr.number}` : `Stopped watching PR #${pr.number}`, {
          tone: "success",
        });
      } catch (err) {
        setError(err);
      }
    },
    async unlinkPr(pr: ThreadPullRequestLink) {
      const tid = state.activeThreadId;
      if (!tid || !client.unlinkPullRequest) return;
      try {
        await client.unlinkPullRequest(tid, {
          host: pr.host,
          repository: pr.repository,
          number: pr.number,
        });
        deps.notify(`Unlinked PR #${pr.number}`, { tone: "success" });
      } catch (err) {
        setError(err);
      }
    },
    async unlinkIssue(issue: ThreadIssueLink) {
      const tid = state.activeThreadId;
      if (!tid || !client.unlinkIssue || !issue.tracker || !issue.scope || !issue.key) return;
      try {
        await client.unlinkIssue(tid, {
          tracker: issue.tracker,
          host: issue.host,
          scope: issue.scope,
          key: issue.key,
        });
        deps.notify(`Unlinked ${issue.displayKey}`, { tone: "success" });
      } catch (err) {
        setError(err);
      }
    },
    async retryWorktreeSetup() {
      const tid = state.activeThreadId;
      if (!tid || !client.retryWorkspacePreparation) return;
      const runs = state.threadState?.projection?.runs ?? [];
      const failedRun =
        runs.findLast((r) => r.status === "failed" || r.status === "preparing") ??
        runs[runs.length - 1];
      if (!failedRun) return;
      try {
        await client.retryWorkspacePreparation(tid, failedRun.id);
        deps.notify("Retrying workspace setup…", { tone: "info" });
      } catch (err) {
        setError(err);
      }
    },
  };

  return ctrl;
}
