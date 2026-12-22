/**
 * Modal and global keyboard dispatcher for `pane.tsx`.
 */

import { join } from "node:path";
import type { Key } from "@stencil-hq/tern";
import type { ModelChoice } from "../../t3/backend.ts";
import type {
  OrchestrationProjectShell,
  OrchestrationThreadSearchMatch,
  OrchestrationV2PromptSuggestion,
  OrchestrationV2SearchThreadResult,
  OrchestrationV2ThreadShell,
  ProjectEntry,
  ProjectId,
  RuntimeMode,
  ThreadId,
  VcsRef,
} from "../../t3/contracts.ts";
import { applyDraftKey, type DraftState } from "../composer/draft.ts";
import type { ActiveMention, MentionCandidate } from "../composer/mentions.ts";
import type { ResolvedEffortControl } from "../composer/ompDock.tsx";
import type { DiffPanelState, DiffSourceTab } from "../overlays/diffSheet.tsx";
import { filterThreadsForPicker, RUNTIME_MODES } from "../overlays/modals.tsx";

export type ThreadModalKind =
  | "none"
  | "threads"
  | "projects"
  | "models"
  | "runtime"
  | "diffs"
  | "prefs"
  | "agents"
  | "tape"
  | "attach-file"
  | "find"
  | "file-view"
  | "branch";

export interface ModalKeyUiSlice {
  projectPickerQuery: string;
  projectPickerSelectedId: ProjectId | undefined;
  modelPickerQuery: string;
  modelPickerScope: string;
  modelPickerSelectedId: string | undefined;
  effortPickerSelectedId: string | undefined;
  runtimePickerSelected: RuntimeMode;
}

export interface ModalKeySearchSlice {
  threadPickerQuery: string;
  threadPickerTab: "active" | "needs-you" | "all";
  threadPickerSelectedId: string | undefined;
  findQuery: string;
  getMergedShellThreads(): OrchestrationV2ThreadShell[];
  getServerSearchThreads(): readonly OrchestrationV2ThreadShell[];
  getServerSearchMatches(): readonly OrchestrationThreadSearchMatch[];
  scheduleServerThreadSearch(q: string): void;
  getFindResult(): OrchestrationV2SearchThreadResult | null;
  clearFindResult(): void;
  runInThreadFind(
    query: string,
    opts?: { readonly index?: number; readonly offset?: number },
  ): void;
}

export interface ModalKeySheetsSlice {
  readonly diffState: DiffPanelState;
  loadDiffs(tab?: DiffSourceTab): Promise<void>;
  attachPickerQuery: string;
  attachPickerSelectedPath: string | undefined;
  getAttachPickerEntries(): readonly ProjectEntry[];
  refreshAttachFilePicker(): void;
  branchSheetTab: "branches" | "pr";
  branchQuery: string;
  branchSelectedRef: string | undefined;
  prReference: string;
  clearBranchError(): void;
  getBranchRefs(): readonly VcsRef[];
  refreshBranchRefs(q?: string): void;
  switchToBranch(name: string): Promise<void>;
  launchPrThread(): Promise<void>;
}

export interface ThreadModalKeyContext {
  readonly activeModal: ThreadModalKind;
  readonly setModal: (next: ThreadModalKind) => void;
  readonly render: () => void;
  readonly ui: ModalKeyUiSlice;
  readonly search: ModalKeySearchSlice;
  readonly sheets: ModalKeySheetsSlice;
  readonly projects: readonly OrchestrationProjectShell[];
  readonly availableModels: readonly ModelChoice[];
  readonly getCurrentEffortControl: () => ResolvedEffortControl | null;
  readonly getCurrentCwd: () => string | null;
  readonly pickDraftProject: (id: ProjectId) => void;
  readonly openNewThreadDialog: () => void;
  readonly selectThread: (id: ThreadId) => Promise<void>;
  readonly triagePickerThread?: (
    id: ThreadId,
    action: "settle" | "pin" | "snooze",
  ) => Promise<void>;
  readonly pickModelChoice: (choice: ModelChoice, keepOpen: boolean) => Promise<void>;
  readonly pickEffortChoice: (id: string, close: boolean) => Promise<void>;
  readonly pickRuntimeMode: (mode: RuntimeMode) => Promise<void>;
  readonly openDiffFileInEditor?: (relPath: string) => void;
  readonly askAboutDiffFile?: (relPath: string) => void;
  readonly attachLocalFilePaths: (paths: readonly string[]) => Promise<void>;
}

function stepListKey<T>(
  key: Key,
  ids: readonly T[],
  current: T | undefined,
  setSelected: (id: T) => void,
  onChanged: () => void,
  opts?: { readonly ctrlNP?: boolean; readonly vimJK?: boolean },
): boolean {
  const isDown =
    key.name === "down" ||
    (opts?.ctrlNP && key.ctrl && key.name === "n") ||
    (opts?.vimJK && key.name === "j" && !key.ctrl && !key.alt && !key.meta);
  const isUp =
    key.name === "up" ||
    (opts?.ctrlNP && key.ctrl && key.name === "p") ||
    (opts?.vimJK && key.name === "k" && !key.ctrl && !key.alt && !key.meta);
  if (!isDown && !isUp) return false;
  if (ids.length > 0) {
    const idx = current !== undefined ? ids.indexOf(current) : -1;
    setSelected(ids[isDown ? (idx + 1) % ids.length : (idx <= 0 ? ids.length : idx) - 1]!);
    onChanged();
  }
  return true;
}

function editQueryKey<K extends string>(
  key: Key,
  obj: Record<K, string>,
  prop: K,
  onChanged: (next: string) => void,
): boolean {
  if (key.ctrl && key.name === "u") {
    obj[prop] = "";
    onChanged("");
    return true;
  }
  if (key.name === "backspace") {
    obj[prop] = obj[prop].slice(0, -1);
    onChanged(obj[prop]);
    return true;
  }
  if (key.text && !key.ctrl && !key.alt && !key.meta) {
    obj[prop] += key.text;
    onChanged(obj[prop]);
    return true;
  }
  return false;
}

export function dispatchThreadModalKey(key: Key, ctx: ThreadModalKeyContext): boolean {
  if (key.name === "escape") {
    ctx.setModal("none");
    return true;
  }

  const { activeModal, ui, search, sheets } = ctx;

  if (activeModal === "threads") {
    const projectsById = new Map(ctx.projects.map((p) => [p.id, p.title]));
    const threadsById = new Map(search.getMergedShellThreads().map((t) => [t.id, t]));
    for (const t of search.getServerSearchThreads()) {
      if (!threadsById.has(t.id)) threadsById.set(t.id, t);
    }
    const tab = search.threadPickerTab;
    const list = filterThreadsForPicker(
      [...threadsById.values()],
      projectsById,
      search.threadPickerQuery,
      tab,
    );
    const seenList = new Set(list.map((t) => t.id));
    if (search.threadPickerQuery.trim().length >= 2) {
      for (const m of search.getServerSearchMatches()) {
        if (seenList.has(m.threadId)) continue;
        const hit = threadsById.get(m.threadId);
        if (!hit || (tab === "needs-you" && hit.pendingRuntimeRequest === null)) continue;
        seenList.add(hit.id);
        list.push(hit);
      }
    }
    const visibleList = list.slice(0, 80);

    if (key.ctrl && key.name === "k") {
      ctx.setModal("none");
      return true;
    }
    if (key.ctrl && key.name === "n") {
      ctx.openNewThreadDialog();
      return true;
    }
    if (key.name === "tab") {
      search.threadPickerTab =
        tab === "active" ? "needs-you" : tab === "needs-you" ? "all" : "active";
      ctx.render();
      return true;
    }
    if (
      stepListKey(
        key,
        visibleList.map((t) => t.id),
        search.threadPickerSelectedId as ThreadId | undefined,
        (id) => {
          search.threadPickerSelectedId = id;
        },
        ctx.render,
        { ctrlNP: true },
      )
    ) {
      return true;
    }
    const picked =
      visibleList.find((t) => t.id === search.threadPickerSelectedId)?.id ?? visibleList[0]?.id;
    if (key.name === "enter") {
      if (picked) void ctx.selectThread(picked);
      return true;
    }
    if (ctx.triagePickerThread && picked && (key.ctrl || key.alt)) {
      const action =
        key.ctrl && key.name === "e"
          ? "settle"
          : key.alt && key.name === "p"
            ? "pin"
            : key.alt && key.name === "s"
              ? "snooze"
              : null;
      if (action) {
        void ctx.triagePickerThread(picked, action);
        return true;
      }
    }
    editQueryKey(key, search, "threadPickerQuery", (next) =>
      search.scheduleServerThreadSearch(next),
    );
    return true;
  }

  if (activeModal === "projects") {
    const q = ui.projectPickerQuery.trim().toLowerCase();
    const filtered = ctx.projects.filter((p) =>
      q.length === 0 ? true : `${p.title} ${p.workspaceRoot}`.toLowerCase().includes(q),
    );
    if (
      stepListKey(
        key,
        filtered.map((p) => p.id),
        ui.projectPickerSelectedId,
        (id) => {
          ui.projectPickerSelectedId = id;
        },
        ctx.render,
        { ctrlNP: true },
      )
    ) {
      return true;
    }
    if (key.name === "enter") {
      const picked = filtered.find((p) => p.id === ui.projectPickerSelectedId) ?? filtered[0];
      if (picked) ctx.pickDraftProject(picked.id);
      return true;
    }
    editQueryKey(key, ui, "projectPickerQuery", ctx.render);
    return true;
  }

  if (activeModal === "models") {
    if (key.ctrl && (key.name === "m" || key.name === "e")) {
      ctx.setModal("none");
      return true;
    }
    const ctrl = ctx.getCurrentEffortControl();
    if ((key.name === "left" || key.name === "right") && ctrl && ctrl.choices.length > 0) {
      const curEffort = ui.effortPickerSelectedId ?? ctrl.currentId;
      const idx = Math.max(
        0,
        ctrl.choices.findIndex((c) => c.id === curEffort),
      );
      const nextChoice =
        ctrl.choices[
          key.name === "right" ? Math.min(ctrl.choices.length - 1, idx + 1) : Math.max(0, idx - 1)
        ];
      if (nextChoice && nextChoice.id !== curEffort) {
        ui.effortPickerSelectedId = nextChoice.id;
        void ctx.pickEffortChoice(nextChoice.id, false);
      }
      return true;
    }
    if (key.name === "tab") {
      const providerLabels = [...new Set(ctx.availableModels.map((m) => m.providerLabel))];
      if (providerLabels.length > 1) {
        const scopes = ["all", ...providerLabels];
        ui.modelPickerScope =
          scopes[(scopes.indexOf(ui.modelPickerScope) + 1) % scopes.length] ?? "all";
        ctx.render();
      }
      return true;
    }
    const q = ui.modelPickerQuery.trim().toLowerCase();
    const filtered = ctx.availableModels.filter((m) => {
      if (ui.modelPickerScope !== "all" && m.providerLabel !== ui.modelPickerScope) return false;
      return q.length === 0
        ? true
        : `${m.providerLabel} ${m.driver} ${m.model} ${m.name}`.toLowerCase().includes(q);
    });
    if (
      stepListKey(
        key,
        filtered.map((m) => m.id),
        ui.modelPickerSelectedId,
        (id) => {
          ui.modelPickerSelectedId = id;
        },
        ctx.render,
        { ctrlNP: true },
      )
    ) {
      return true;
    }
    if (key.name === "enter") {
      const picked = filtered.find((m) => m.id === ui.modelPickerSelectedId) ?? filtered[0];
      if (picked && picked.ready) void ctx.pickModelChoice(picked, false);
      return true;
    }
    editQueryKey(key, ui, "modelPickerQuery", ctx.render);
    return true;
  }

  if (activeModal === "runtime") {
    if (
      stepListKey(
        key,
        RUNTIME_MODES.map((m) => m.id),
        ui.runtimePickerSelected,
        (id) => {
          ui.runtimePickerSelected = id;
        },
        ctx.render,
      )
    ) {
      return true;
    }
    if (key.name === "enter") void ctx.pickRuntimeMode(ui.runtimePickerSelected);
    return true;
  }

  if (activeModal === "diffs") {
    const { diffState } = sheets;
    if (key.ctrl && key.name === "d") {
      ctx.setModal("none");
      return true;
    }
    const tabs: readonly DiffSourceTab[] = [
      "working-tree",
      "branch-range",
      "thread",
      "checkpoints",
    ];
    if (key.name === "tab") {
      void sheets.loadDiffs(tabs[(tabs.indexOf(diffState.tab) + 1) % tabs.length]!);
      return true;
    }
    if (key.name === "r" && !key.ctrl) {
      void sheets.loadDiffs(diffState.tab);
      return true;
    }
    if (
      stepListKey(
        key,
        diffState.files.map((f) => f.path),
        diffState.selectedFile ?? undefined,
        (path) => {
          diffState.selectedFile = path;
        },
        ctx.render,
        { vimJK: true },
      )
    ) {
      return true;
    }
    if (!key.ctrl && !key.alt && !key.meta && diffState.selectedFile) {
      if (key.name === "o") ctx.openDiffFileInEditor?.(diffState.selectedFile);
      else if (key.name === "a") ctx.askAboutDiffFile?.(diffState.selectedFile);
    }
    return true;
  }

  if (activeModal === "attach-file") {
    const files = sheets.getAttachPickerEntries().filter((e) => e.kind === "file");
    if (
      stepListKey(
        key,
        files.map((f) => f.path),
        sheets.attachPickerSelectedPath,
        (path) => {
          sheets.attachPickerSelectedPath = path;
        },
        ctx.render,
      )
    ) {
      return true;
    }
    if (key.name === "enter") {
      const picked =
        files.find((f) => f.path === sheets.attachPickerSelectedPath)?.path ?? files[0]?.path;
      if (picked) {
        ctx.setModal("none");
        void ctx.attachLocalFilePaths([join(ctx.getCurrentCwd() ?? process.cwd(), picked)]);
      }
      return true;
    }
    editQueryKey(key, sheets, "attachPickerQuery", () => sheets.refreshAttachFilePicker());
    return true;
  }

  if (activeModal === "find") {
    if (key.ctrl && key.name === "f") {
      ctx.setModal("none");
      return true;
    }
    if (key.name === "enter" || key.name === "down" || key.name === "up") {
      search.runInThreadFind(search.findQuery, {
        index: search.getFindResult()?.activeIndex ?? 0,
        offset: key.name === "up" || key.shift ? -1 : 1,
      });
      return true;
    }
    editQueryKey(key, search, "findQuery", (next) => {
      if (next.length === 0) {
        search.clearFindResult();
        ctx.render();
      } else {
        search.runInThreadFind(next, { index: 0 });
      }
    });
    return true;
  }

  if (activeModal === "file-view") return true;

  if (activeModal === "branch") {
    if (key.name === "tab") {
      sheets.branchSheetTab = sheets.branchSheetTab === "branches" ? "pr" : "branches";
      sheets.clearBranchError();
      ctx.render();
      if (sheets.branchSheetTab === "branches" && sheets.getBranchRefs().length === 0) {
        sheets.refreshBranchRefs(sheets.branchQuery);
      }
      return true;
    }
    if (sheets.branchSheetTab === "branches") {
      const q = sheets.branchQuery.trim().toLowerCase();
      const filtered = sheets
        .getBranchRefs()
        .filter((r) => (q.length === 0 ? true : r.name.toLowerCase().includes(q)));
      if (
        stepListKey(
          key,
          filtered.map((r) => r.name),
          sheets.branchSelectedRef,
          (ref) => {
            sheets.branchSelectedRef = ref;
          },
          ctx.render,
        )
      ) {
        return true;
      }
      if (key.name === "enter") {
        const picked =
          filtered.find((r) => r.name === sheets.branchSelectedRef)?.name ?? filtered[0]?.name;
        if (picked) void sheets.switchToBranch(picked);
        return true;
      }
      editQueryKey(key, sheets, "branchQuery", (next) => sheets.refreshBranchRefs(next));
    } else {
      if (key.name === "enter") {
        void sheets.launchPrThread();
        return true;
      }
      editQueryKey(key, sheets, "prReference", ctx.render);
    }
    return true;
  }

  return false;
}

export interface ThreadGlobalKeyContext {
  readonly draft: DraftState;
  readonly activeMention: ActiveMention | null;
  readonly mentionCandidates: readonly MentionCandidate[];
  getMentionSelectedIdx: () => number;
  setMentionSelectedIdx: (idx: number) => void;
  readonly clearMentions: () => void;
  readonly pickMentionCandidate: (candidate: MentionCandidate) => void;
  readonly promptSuggestion: OrchestrationV2PromptSuggestion;
  readonly acceptPromptSuggestion: (text: string) => void;
  readonly isCurrentThreadRunning: () => boolean;
  readonly togglePlanMode: () => Promise<void>;
  readonly openThreadPicker: () => void;
  readonly openNewThreadDialog: () => void;
  readonly openModelPicker: () => void;
  readonly openRuntimePicker: () => void;
  readonly openDiffSheet: () => void;
  readonly openAgentsSheet: () => void;
  readonly openFindBar: () => void;
  readonly toggleFoldAllTools?: () => void;
  readonly recallPromptHistory?: (direction: -1 | 1) => boolean;
  readonly resetPromptHistoryNav?: () => void;
  readonly stopActiveRun: () => Promise<void>;
  readonly toggleSettleThread: () => Promise<void>;
  readonly isDraftMode: () => boolean;
  readonly toggleDraftWorkspaceMode: () => void;
  readonly openPrefs: () => void;
  readonly submitText: (text: string, mode?: "auto" | "steer" | "queue") => Promise<void>;
  readonly submitAndNextThread: () => Promise<void>;
  readonly submitAndNewThread: () => Promise<void>;
  readonly refreshMentions: () => void;
  readonly render: () => void;
}

export function dispatchThreadGlobalKey(key: Key, ctx: ThreadGlobalKeyContext): void {
  if (ctx.activeMention && ctx.mentionCandidates.length > 0) {
    if (key.name === "down" || key.name === "up") {
      const n = ctx.mentionCandidates.length;
      const cur = ctx.getMentionSelectedIdx();
      ctx.setMentionSelectedIdx(key.name === "down" ? (cur + 1) % n : (cur <= 0 ? n : cur) - 1);
      ctx.render();
      return;
    }
    if (key.name === "tab" || (key.name === "enter" && !key.shift)) {
      const picked = ctx.mentionCandidates[ctx.getMentionSelectedIdx()] ?? ctx.mentionCandidates[0];
      if (picked) {
        ctx.pickMentionCandidate(picked);
        return;
      }
    }
    if (key.name === "escape") {
      ctx.clearMentions();
      ctx.render();
      return;
    }
  }

  if (
    key.name === "tab" &&
    !key.shift &&
    !key.ctrl &&
    !key.alt &&
    ctx.draft.text.length === 0 &&
    !ctx.isCurrentThreadRunning() &&
    ctx.promptSuggestion?.text
  ) {
    ctx.acceptPromptSuggestion(ctx.promptSuggestion.text);
    return;
  }

  if (key.shift && key.name === "tab") return void ctx.togglePlanMode();
  if (key.ctrl && key.shift && key.name === "o") return void ctx.toggleFoldAllTools?.();
  if (key.ctrl && !key.alt && !key.shift) {
    if (key.name === "k") return ctx.openThreadPicker();
    if (key.name === "n") return ctx.openNewThreadDialog();
    if (key.name === "m" || key.name === "e") return ctx.openModelPicker();
    if (key.name === "r") return ctx.openRuntimePicker();
    if (key.name === "d") return ctx.openDiffSheet();
    if (key.name === "g") return ctx.openAgentsSheet();
    if (key.name === "f") return ctx.openFindBar();
    if (key.name === "p") return void ctx.togglePlanMode();
    if (key.name === "x") return void ctx.stopActiveRun();
    if (key.name === "w" && ctx.isDraftMode()) return ctx.toggleDraftWorkspaceMode();
    if (key.name === "s") return void ctx.toggleSettleThread();
    if (key.text === ",") return ctx.openPrefs();
  }

  if (
    (key.name === "up" || key.name === "down") &&
    !key.ctrl &&
    !key.alt &&
    !key.meta &&
    !key.shift &&
    ctx.recallPromptHistory?.(key.name === "up" ? -1 : 1)
  ) {
    ctx.refreshMentions();
    ctx.render();
    return;
  }

  if (key.name === "enter" && !key.shift) {
    if (key.ctrl && key.alt) return void ctx.submitAndNewThread();
    if (key.ctrl) {
      return void (ctx.isCurrentThreadRunning()
        ? ctx.submitText(ctx.draft.text, "steer")
        : ctx.submitAndNextThread());
    }
    if (key.alt) return void ctx.submitText(ctx.draft.text, "queue");
    return void ctx.submitText(ctx.draft.text);
  }

  if (applyDraftKey(ctx.draft, key)) {
    ctx.resetPromptHistoryNav?.();
    ctx.refreshMentions();
    ctx.render();
  }
}
