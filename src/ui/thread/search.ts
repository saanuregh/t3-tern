import type { T3Backend } from "../../t3/backend.ts";
import {
  toEpochMs,
  type ModelSelection,
  type OrchestrationThreadSearchMatch,
  type OrchestrationV2SearchThreadResult,
  type OrchestrationV2ThreadShell,
  type ProjectEntry,
  type ThreadId,
} from "../../t3/contracts.ts";
import {
  applyMentionInsertion,
  buildMentionCandidates,
  findActiveMention,
  type ActiveMention,
  type MentionCandidate,
} from "../composer/mentions.ts";
import { resolveProviderCommandsAndSkills } from "./helpers.tsx";
import type { ThreadModalKind } from "./keys.ts";
import type { ThreadPaneState } from "./state.ts";

export interface ThreadSearchDeps {
  readonly client: T3Backend;
  readonly state: ThreadPaneState;
  readonly initialIncludeSettled?: boolean;
  readonly initialThreadId?: ThreadId;
  readonly getCurrentCwd: () => string | null;
  readonly getCurrentModelSelection: () => ModelSelection | undefined;
  readonly setModal: (next: ThreadModalKind) => void;
  readonly focusEditor: () => void;
  readonly render: () => void;
  readonly notify: (message: string) => void;
  readonly onBuiltInAction: (action: NonNullable<MentionCandidate["builtInAction"]>) => void;
}

export interface ThreadSearchController {
  // Thread picker state
  threadPickerQuery: string;
  threadPickerTab: "active" | "needs-you" | "all";
  threadPickerSelectedId: string | undefined;
  readonly getServerSearchMatches: () => readonly OrchestrationThreadSearchMatch[];
  readonly getServerSearchThreads: () => readonly OrchestrationV2ThreadShell[];
  readonly isServerSearchLoading: () => boolean;
  readonly isOlderSettledLoading: () => boolean;
  readonly hasMoreOlderSettled: () => boolean;
  openThreadPicker(): void;
  getMergedShellThreads(): OrchestrationV2ThreadShell[];
  scheduleServerThreadSearch(query: string): void;
  loadOlderSettledThreads(): Promise<void>;

  // In-thread Ctrl+F find
  findQuery: string;
  readonly getFindResult: () => OrchestrationV2SearchThreadResult | null;
  readonly isFindLoading: () => boolean;
  clearFindResult(): void;
  runInThreadFind(
    query: string,
    opts?: { readonly index?: number; readonly offset?: number },
  ): void;
  openFindBar(): void;

  // @ / $ composer mentions
  mentionSelectedIdx: number;
  readonly getActiveMention: () => ActiveMention | null;
  clearMentions(): void;
  refreshMentions(): void;
  getMentionCandidates(): MentionCandidate[];
  pickMentionCandidate(candidate: MentionCandidate): void;

  dispose(): void;
}

export function createThreadSearchController(deps: ThreadSearchDeps): ThreadSearchController {
  // Thread picker state (with server full-text search + older settled pagination)
  const olderSettledThreads: OrchestrationV2ThreadShell[] = [];
  let olderSettledLoading = false;
  let hasMoreSettled = true;
  let serverSearchMatches: readonly OrchestrationThreadSearchMatch[] = [];
  let serverSearchThreads: readonly OrchestrationV2ThreadShell[] = [];
  let serverSearchLoading = false;
  let serverSearchTimer: ReturnType<typeof setTimeout> | null = null;
  let serverSearchSeq = 0;

  // In-thread Ctrl+F find state
  let findResult: OrchestrationV2SearchThreadResult | null = null;
  let findLoading = false;
  let findSeq = 0;

  // @ / $ mention completion state
  let activeMention: ActiveMention | null = null;
  let mentionFiles: readonly ProjectEntry[] = [];
  let mentionRequestSeq = 0;

  const ctrl: ThreadSearchController = {
    threadPickerQuery: "",
    threadPickerTab: deps.initialIncludeSettled ? "all" : "active",
    threadPickerSelectedId: deps.initialThreadId,
    getServerSearchMatches: () => serverSearchMatches,
    getServerSearchThreads: () => serverSearchThreads,
    isServerSearchLoading: () => serverSearchLoading,
    isOlderSettledLoading: () => olderSettledLoading,
    hasMoreOlderSettled: () => hasMoreSettled,

    openThreadPicker() {
      ctrl.threadPickerQuery = "";
      serverSearchMatches = [];
      serverSearchThreads = [];
      serverSearchLoading = false;
      ctrl.threadPickerSelectedId = deps.state.activeThreadId ?? undefined;
      deps.setModal("threads");
    },

    getMergedShellThreads() {
      const base = deps.state.shellSnapshot?.threads ?? [];
      if (olderSettledThreads.length === 0) return [...base];
      const byId = new Map<string, OrchestrationV2ThreadShell>();
      for (const t of base) byId.set(t.id, t);
      for (const t of olderSettledThreads) {
        if (!byId.has(t.id)) byId.set(t.id, t);
      }
      return [...byId.values()];
    },

    scheduleServerThreadSearch(query: string) {
      if (serverSearchTimer !== null) {
        clearTimeout(serverSearchTimer);
        serverSearchTimer = null;
      }
      const trimmed = query.trim();
      if (trimmed.length < 2 || !deps.client.searchThreads) {
        serverSearchMatches = [];
        serverSearchThreads = [];
        serverSearchLoading = false;
        deps.render();
        return;
      }
      serverSearchLoading = true;
      deps.render();
      const seq = ++serverSearchSeq;
      serverSearchTimer = setTimeout(() => {
        serverSearchTimer = null;
        void deps.client
          .searchThreads?.(trimmed, { limit: 30 })
          .then((res) => {
            if (seq !== serverSearchSeq) return;
            serverSearchMatches = res.matches ?? [];
            serverSearchThreads = res.threads ?? [];
            serverSearchLoading = false;
            deps.render();
          })
          .catch(() => {
            if (seq !== serverSearchSeq) return;
            serverSearchLoading = false;
            deps.render();
          });
      }, 180);
    },

    async loadOlderSettledThreads() {
      if (olderSettledLoading || !deps.client.getOlderSettledThreads) return;
      const all = ctrl.getMergedShellThreads();
      const settled = all
        .filter((t) => Boolean(t.settledAt))
        .sort((a, b) => String(a.settledAt).localeCompare(String(b.settledAt)));
      const oldest = settled[0];
      const oldestMs = toEpochMs(oldest?.settledAt);
      const beforeIso =
        oldestMs !== null
          ? new Date(oldestMs).toISOString()
          : oldest?.settledAt
            ? String(oldest.settledAt)
            : new Date().toISOString();

      olderSettledLoading = true;
      deps.render();
      try {
        const page = await deps.client.getOlderSettledThreads(
          {
            settledAt: beforeIso,
            ...(oldest ? { threadId: oldest.id } : {}),
          },
          30,
        );
        const existingIds = new Set(all.map((t) => t.id));
        let added = 0;
        for (const t of page.threads) {
          if (!existingIds.has(t.id)) {
            existingIds.add(t.id);
            olderSettledThreads.push(t);
            added += 1;
          }
        }
        hasMoreSettled = page.threads.length >= 30;
        deps.notify(
          added > 0 ? `Loaded ${added} older settled threads` : "No more older settled threads",
        );
      } catch (err) {
        deps.state.lastError = err instanceof Error ? err.message : String(err);
      } finally {
        olderSettledLoading = false;
        deps.render();
      }
    },

    findQuery: "",
    getFindResult: () => findResult,
    isFindLoading: () => findLoading,
    clearFindResult() {
      findResult = null;
    },

    runInThreadFind(query, opts) {
      const tid = deps.state.activeThreadId;
      const trimmed = query.trim();
      if (!tid || trimmed.length === 0 || !deps.client.searchThread) {
        findResult = null;
        findLoading = false;
        deps.render();
        return;
      }
      findLoading = true;
      deps.render();
      const seq = ++findSeq;
      void deps.client
        .searchThread(tid, trimmed, opts)
        .then((res) => {
          if (seq !== findSeq || deps.state.activeThreadId !== tid) return;
          findResult = res;
          findLoading = false;
          if (res.match?.entryId) {
            deps.state.collapsedOverrides.set(`ti_${res.match.entryId}`, false);
          }
          deps.render();
        })
        .catch((err) => {
          if (seq !== findSeq) return;
          findLoading = false;
          deps.state.lastError = err instanceof Error ? err.message : String(err);
          deps.render();
        });
    },

    openFindBar() {
      if (!deps.state.activeThreadId) return;
      deps.setModal("find");
      if (ctrl.findQuery.trim().length > 0) {
        ctrl.runInThreadFind(ctrl.findQuery, { index: findResult?.activeIndex ?? 0 });
      }
    },

    mentionSelectedIdx: 0,
    getActiveMention: () => activeMention,
    clearMentions() {
      activeMention = null;
      mentionFiles = [];
    },

    refreshMentions() {
      const next = findActiveMention(deps.state.draft.text, deps.state.draft.cursor);
      activeMention = next;
      ctrl.mentionSelectedIdx = 0;
      if (!next || next.trigger !== "@") {
        mentionFiles = [];
        return;
      }
      const cwd = deps.getCurrentCwd();
      if (!cwd) {
        mentionFiles = [];
        return;
      }
      const seq = ++mentionRequestSeq;
      void deps.client
        .searchWorkspaceEntries(cwd, next.query, 12)
        .then((entries) => {
          if (seq !== mentionRequestSeq) return;
          mentionFiles = entries;
          deps.render();
        })
        .catch(() => {
          // Ignore transient search errors while typing
        });
    },

    getMentionCandidates() {
      if (!activeMention) return [];
      const { slashCommands, skills } = resolveProviderCommandsAndSkills(
        deps.state.liveServerConfig,
        deps.getCurrentModelSelection(),
        deps.getCurrentCwd(),
      );
      return buildMentionCandidates({
        trigger: activeMention.trigger,
        query: activeMention.query,
        files: mentionFiles,
        models: deps.state.availableModels,
        slashCommands,
        skills,
        limit: activeMention.trigger === "/" ? 20 : 12,
      });
    },

    pickMentionCandidate(candidate: MentionCandidate) {
      if (!activeMention) return;
      if (candidate.builtInAction) {
        const before = deps.state.draft.text.slice(0, activeMention.start);
        const after = deps.state.draft.text.slice(activeMention.end);
        deps.state.draft.text = (before + after).trimStart();
        deps.state.draft.cursor = Math.min(before.length, deps.state.draft.text.length);
        activeMention = null;
        mentionFiles = [];
        deps.render();
        deps.onBuiltInAction(candidate.builtInAction);
        return;
      }
      applyMentionInsertion(deps.state.draft, activeMention, candidate);
      activeMention = null;
      mentionFiles = [];
      deps.render();
      deps.focusEditor();
    },

    dispose() {
      if (serverSearchTimer !== null) {
        clearTimeout(serverSearchTimer);
        serverSearchTimer = null;
      }
    },
  };

  return ctrl;
}
