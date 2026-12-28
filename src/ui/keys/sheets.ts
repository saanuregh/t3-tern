import { join } from "node:path";
import type { Key } from "@stencil-hq/tern";
import type { ModelChoice } from "../../t3/backend.ts";
import type {
  CheckpointId,
  CheckpointScopeId,
  OrchestrationProjectShell,
  OrchestrationV2Checkpoint,
  OrchestrationV2Subagent,
  ProjectEntry,
  ProjectId,
  RuntimeMode,
  ThreadId,
  VcsRef,
} from "../../t3/contracts.ts";
import { applyDraftKey, createDraft } from "../composer/draft.ts";
import { scoreFuzzyMatch } from "../composer/mentions.ts";
import type { ResolvedEffortControl, SubagentFilterTab } from "../composer/ompDock.tsx";
import { listSheetSubagents, subagentRowNodeId } from "../overlays/subagentViews.tsx";
import type { DiffPanelState, DiffSourceTab } from "../overlays/diffSheet.tsx";
import { filterModelsForPicker, RUNTIME_MODES } from "../overlays/modals.tsx";
import { matchesChord } from "./chord.ts";
import { THREAD_ACTIONS, type ThreadActionId } from "./threadActions.ts";

export type ThreadModalKind =
  | "none"
  | "palette"
  | "projects"
  | "models"
  | "runtime"
  | "diffs"
  | "prefs"
  | "agents"
  | "tape"
  | "attach-file"
  | "file-view"
  | "branch"
  | "secret"
  | "context"
  | "rename"
  | "save-plan"
  | "confirm"
  | "find"
  | "archived";

export interface PaletteItem {
  readonly id: string;
  readonly label: string;
  readonly detail: string;
  readonly group: string;
  readonly shortcut?: string;
  readonly run: () => void;
}

export interface SecretFieldDescriptor {
  readonly key: string;
  readonly label: string;
  readonly optional?: boolean;
}

export interface SecretSheetSlice {
  readonly itemId: string | null;
  readonly fields: readonly SecretFieldDescriptor[];
  focusedFieldIdx: number;
  getFieldValue(fieldKey: string): string;
  setFieldValue(fieldKey: string, next: string): void;
  submit(): void;
  decline(): void;
}

export interface ModalKeyUiSlice {
  paletteQuery: string;
  paletteSelectedId: string | undefined;
  projectPickerQuery: string;
  projectPickerSelectedId: ProjectId | undefined;
  modelPickerQuery: string;
  modelPickerScope: string;
  modelPickerSelectedId: string | undefined;
  effortPickerSelectedId: string | undefined;
  runtimePickerSelected: RuntimeMode;
  agentsFilter: SubagentFilterTab;
  agentsSelectedId: string | undefined;
  agentsExpandedId: string | null;
  prefsPage: "thread" | "tools" | "connection";
  prefsFocusRowId: string | undefined;
}

export interface ModalKeySheetsSlice {
  readonly diffState: DiffPanelState;
  diffSelectedCheckpointId: CheckpointId | undefined;
  loadDiffs(tab?: DiffSourceTab): Promise<void>;
  attachPickerQuery: string;
  attachPickerSelectedPath: string | undefined;
  getAttachPickerEntries(): readonly ProjectEntry[];
  ensureAttachSelectionInWindow?: (selectedPath: string) => void;
  refreshAttachFilePicker(): void;
  attachPickedPath?: (relPath: string) => Promise<void>;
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
  readonly sheets: ModalKeySheetsSlice;
  readonly getCheckpoints?: () => readonly OrchestrationV2Checkpoint[];
  readonly confirmRevertCheckpoint?: (scopeId: CheckpointScopeId, cpId: CheckpointId) => void;
  readonly openTernReview?: () => void;
  readonly openTernGit?: () => void;
  readonly openFileViewExternal?: () => void;
  readonly copyFileViewPath?: () => void;
  readonly copyFileViewContents?: () => void;
  readonly secret?: SecretSheetSlice;
  readonly getPaletteItems?: () => readonly PaletteItem[];
  readonly projects: readonly OrchestrationProjectShell[];
  readonly availableModels: readonly ModelChoice[];
  /** Scrolls a drawn node into view. */
  readonly revealNode?: (nodeId: string) => void;
  readonly getSubagents?: () => readonly OrchestrationV2Subagent[];
  readonly openRemoteSubagent?: (
    remote: import("../../t3/contracts.ts").OrchestrationV2RemoteTaskChild,
  ) => void;
  readonly stopChildThread?: (childId: ThreadId) => void;
  readonly getPrefsRowIds?: () => readonly string[];
  readonly activatePrefsRow?: (rowId: string, dir?: -1 | 1) => void;
  readonly getCurrentModelId?: () => string | undefined;
  readonly getCurrentEffortControl: () => ResolvedEffortControl | null;
  readonly getEffortControlForChoice?: (choice: ModelChoice) => ResolvedEffortControl | null;
  readonly getSupportedRuntimeModes?: () => readonly RuntimeMode[];
  readonly getCurrentCwd: () => string | null;
  readonly pickDraftProject: (id: ProjectId) => void;
  readonly openNewThreadDialog: () => void;
  readonly selectThread: (id: ThreadId) => Promise<void>;
  readonly pickModelChoice: (choice: ModelChoice, keepOpen: boolean) => Promise<void>;
  readonly pickEffortChoice: (id: string, close: boolean, forChoice?: ModelChoice) => Promise<void>;
  readonly pickRuntimeMode: (mode: RuntimeMode) => Promise<void>;
  readonly openDiffFileInEditor?: (relPath: string) => void;
  readonly askAboutDiffFile?: (relPath: string) => void;
  readonly attachLocalFilePaths: (paths: readonly string[]) => Promise<void>;
}

export interface SheetSpec {
  readonly openerAction?: ThreadActionId;
  readonly footerHint: string;
  readonly onKey: (key: Key, ctx: ThreadModalKeyContext) => boolean;
  readonly onPaste?: (text: string, ctx: ThreadModalKeyContext) => boolean;
}

function stepListKey<T>(
  key: Key,
  ids: readonly T[],
  current: T | undefined,
  setSelected: (id: T) => void,
  onChanged: () => void,
  opts?: { readonly vimJK?: boolean },
): boolean {
  const isDown =
    key.name === "down" ||
    (opts?.vimJK && key.name === "j" && !key.ctrl && !key.alt && !key.meta && !key.shift);
  const isUp =
    key.name === "up" ||
    (opts?.vimJK && key.name === "k" && !key.ctrl && !key.alt && !key.meta && !key.shift);
  if (!isDown && !isUp) return false;
  if (ids.length > 0) {
    // Every list highlights its first row until another one is chosen.
    const idx = current === undefined ? 0 : Math.max(0, ids.indexOf(current));
    setSelected(ids[isDown ? (idx + 1) % ids.length : (idx <= 0 ? ids.length : idx) - 1]!);
    onChanged();
  }
  return true;
}

/** Edits a single-line query field using full `applyDraftKey` (supports Ctrl+W, Ctrl+U, Ctrl+A/E, word nav, Backspace). */
function editQueryField<K extends string>(
  key: Key,
  obj: Record<K, string>,
  prop: K,
  onChanged: (next: string) => void,
): boolean {
  if (key.name === "enter" && key.shift && !key.ctrl && !key.alt && !key.meta) {
    return false;
  }
  let effectiveKey: Key = key;
  if (key.name === "paste" || (key.text && /[\r\n]/.test(key.text))) {
    const clean = (key.text ?? "").replace(/[\r\n]+/g, " ").trim();
    if (!clean) return false;
    effectiveKey = { ...key, text: clean };
  }
  const prev = obj[prop];
  const d = createDraft(prev);
  if (!applyDraftKey(d, effectiveKey)) return false;
  if (d.text !== prev) {
    obj[prop] = d.text;
    onChanged(d.text);
  }
  return true;
}

function pasteIntoField<K extends string>(
  text: string,
  obj: Record<K, string>,
  prop: K,
  onChanged: (next: string) => void,
): boolean {
  const clean = text.replace(/[\r\n]+/g, " ").trim();
  if (!clean) return false;
  obj[prop] += clean;
  onChanged(obj[prop]);
  return true;
}

export function filterPaletteItems(
  items: readonly PaletteItem[],
  query: string,
): readonly PaletteItem[] {
  const q = query.trim();
  if (q.length === 0) {
    const groupOrder: string[] = [];
    const byGroup = new Map<string, PaletteItem[]>();
    for (const item of items) {
      let bucket = byGroup.get(item.group);
      if (!bucket) {
        bucket = [];
        byGroup.set(item.group, bucket);
        groupOrder.push(item.group);
      }
      bucket.push(item);
    }
    const grouped: PaletteItem[] = [];
    for (const g of groupOrder) {
      grouped.push(...byGroup.get(g)!);
    }
    return grouped;
  }
  return items
    .map((item) => ({
      item,
      score: Math.max(
        scoreFuzzyMatch(item.label, q) * 2,
        scoreFuzzyMatch(`${item.group} ${item.detail} ${item.shortcut ?? ""}`, q),
      ),
    }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .map((x) => x.item);
}

export const SHEET_SPECS: Readonly<Record<Exclude<ThreadModalKind, "none">, SheetSpec>> = {
  palette: {
    openerAction: "palette",
    footerHint: "↑/↓ move · Enter run · Ctrl+U clear · Esc close",
    onKey: (key, ctx) => {
      const all = ctx.getPaletteItems?.() ?? [];
      const filtered = filterPaletteItems(all, ctx.ui.paletteQuery);
      if (
        stepListKey(
          key,
          filtered.map((i) => i.id),
          ctx.ui.paletteSelectedId,
          (id) => {
            ctx.ui.paletteSelectedId = id;
          },
          ctx.render,
        )
      ) {
        return true;
      }
      if (key.name === "enter" && !key.shift && !key.ctrl && !key.alt) {
        const picked = filtered.find((i) => i.id === ctx.ui.paletteSelectedId) ?? filtered[0];
        if (picked) {
          ctx.setModal("none");
          picked.run();
        }
        return true;
      }
      editQueryField(key, ctx.ui, "paletteQuery", () => {
        ctx.ui.paletteSelectedId = undefined;
        ctx.render();
      });
      return true;
    },
    onPaste: (text, ctx) =>
      pasteIntoField(text, ctx.ui, "paletteQuery", () => {
        ctx.ui.paletteSelectedId = undefined;
        ctx.render();
      }),
  },

  projects: {
    footerHint: "↑/↓ move · Enter pick · Ctrl+U clear · Esc close",
    onKey: (key, ctx) => {
      const { ui } = ctx;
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
        )
      ) {
        return true;
      }
      if (key.name === "enter") {
        const picked = filtered.find((p) => p.id === ui.projectPickerSelectedId) ?? filtered[0];
        if (picked) ctx.pickDraftProject(picked.id);
        return true;
      }
      editQueryField(key, ui, "projectPickerQuery", ctx.render);
      return true;
    },
    onPaste: (text, ctx) => pasteIntoField(text, ctx.ui, "projectPickerQuery", ctx.render),
  },

  models: {
    openerAction: "model",
    footerHint: "↑/↓ model · ←/→ effort · Tab provider · Enter pick · Esc close",
    onKey: (key, ctx) => {
      const { ui } = ctx;
      const currentModelId = ctx.getCurrentModelId?.();
      const { groups, activeScope, filtered } = filterModelsForPicker(
        ctx.availableModels,
        ui.modelPickerScope,
        ui.modelPickerQuery,
        currentModelId,
      );
      const selectedChoice = filtered.find((m) => m.id === ui.modelPickerSelectedId) ?? filtered[0];
      const isBrowsingOtherModel = Boolean(
        selectedChoice && currentModelId && selectedChoice.id !== currentModelId,
      );
      const ctrl =
        isBrowsingOtherModel && selectedChoice && ctx.getEffortControlForChoice
          ? ctx.getEffortControlForChoice(selectedChoice)
          : ctx.getCurrentEffortControl();

      if ((key.name === "left" || key.name === "right") && ctrl && ctrl.choices.length > 0) {
        const curEffort = !isBrowsingOtherModel
          ? (ui.effortPickerSelectedId ?? ctrl.currentId)
          : ctrl.currentId;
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
          const forChoice =
            isBrowsingOtherModel && selectedChoice?.ready ? selectedChoice : undefined;
          void ctx.pickEffortChoice(nextChoice.id, false, forChoice);
        }
        return true;
      }
      if (key.name === "tab") {
        if (groups.length > 1) {
          const scopes = ["all", ...groups.map((g) => g.id)];
          const idx = scopes.indexOf(activeScope);
          ui.modelPickerScope =
            scopes[(idx + (key.shift ? scopes.length - 1 : 1)) % scopes.length] ?? "all";
          ctx.render();
        }
        return true;
      }
      if (
        stepListKey(
          key,
          filtered.map((m) => m.id),
          ui.modelPickerSelectedId,
          (id) => {
            ui.modelPickerSelectedId = id;
          },
          ctx.render,
        )
      ) {
        return true;
      }
      if (key.name === "enter") {
        if (selectedChoice && selectedChoice.ready) void ctx.pickModelChoice(selectedChoice, false);
        return true;
      }
      editQueryField(key, ui, "modelPickerQuery", ctx.render);
      return true;
    },
    onPaste: (text, ctx) => pasteIntoField(text, ctx.ui, "modelPickerQuery", ctx.render),
  },

  runtime: {
    openerAction: "runtime",
    footerHint: "↑/↓ move · Enter pick · Esc close",
    onKey: (key, ctx) => {
      const { ui } = ctx;
      const supported = ctx.getSupportedRuntimeModes?.();
      const filteredModes =
        supported && supported.length > 0
          ? RUNTIME_MODES.filter((m) => supported.includes(m.id)).map((m) => m.id)
          : RUNTIME_MODES.map((m) => m.id);
      const allowedModes =
        filteredModes.length > 0 ? filteredModes : RUNTIME_MODES.map((m) => m.id);
      if (
        stepListKey(
          key,
          allowedModes,
          ui.runtimePickerSelected,
          (id) => {
            ui.runtimePickerSelected = id;
          },
          ctx.render,
        )
      ) {
        return true;
      }
      if (key.name === "enter") {
        const picked = allowedModes.includes(ui.runtimePickerSelected)
          ? ui.runtimePickerSelected
          : allowedModes[0]!;
        void ctx.pickRuntimeMode(picked);
      }
      return true;
    },
  },

  diffs: {
    openerAction: "diffs",
    footerHint:
      "Tab checkpoints/diff · ↑/↓ or j/k select · o open · a ask · Enter revert checkpoint · r refresh · Esc close",
    onKey: (key, ctx) => {
      const { sheets } = ctx;
      const { diffState } = sheets;
      if (key.name === "escape" && diffState.confirmRevertId) {
        diffState.confirmRevertId = null;
        ctx.render();
        return true;
      }
      const tabs: readonly DiffSourceTab[] = ["checkpoints", "thread"];
      if (key.name === "tab") {
        const curIdx = tabs.indexOf(diffState.tab);
        const nextTab = tabs[(curIdx + 1) % tabs.length]!;
        diffState.confirmRevertId = null;
        void sheets.loadDiffs(nextTab);
        return true;
      }
      if (!key.ctrl && !key.alt && !key.meta) {
        if (key.name === "r") {
          void sheets.loadDiffs(diffState.tab);
          return true;
        }
        if (key.name === "v" && ctx.openTernReview) {
          ctx.openTernReview();
          return true;
        }
        if (key.name === "g" && ctx.openTernGit) {
          ctx.openTernGit();
          return true;
        }
      }
      if (diffState.tab === "checkpoints") {
        const cps = [...(ctx.getCheckpoints?.() ?? [])].reverse();
        if (
          stepListKey(
            key,
            cps.map((c) => c.id),
            sheets.diffSelectedCheckpointId,
            (id) => {
              sheets.diffSelectedCheckpointId = id;
              diffState.confirmRevertId = null;
            },
            ctx.render,
            { vimJK: true },
          )
        ) {
          return true;
        }
        const selectedCp = cps.find((c) => c.id === sheets.diffSelectedCheckpointId) ?? cps[0];
        if (key.name === "enter" && selectedCp && selectedCp.status === "ready") {
          if (diffState.restoringId) return true;
          if (diffState.confirmRevertId === selectedCp.id) {
            ctx.confirmRevertCheckpoint?.(selectedCp.scopeId, selectedCp.id);
          } else {
            diffState.confirmRevertId = selectedCp.id;
            ctx.render();
          }
          return true;
        }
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
        if (key.name === "o" || key.name === "enter") {
          ctx.openDiffFileInEditor?.(diffState.selectedFile);
        } else if (key.name === "a") {
          ctx.askAboutDiffFile?.(diffState.selectedFile);
        }
      }
      return true;
    },
  },

  prefs: {
    openerAction: "prefs",
    footerHint: "Tab page · ↑/↓ row · ←/→ or Enter change · Esc close",
    onKey: (key, ctx) => {
      const { ui } = ctx;
      if (key.name === "tab") {
        ui.prefsPage = ui.prefsPage === "thread" ? "connection" : "thread";
        ui.prefsFocusRowId = undefined;
        ctx.render();
        return true;
      }
      const rows = ctx.getPrefsRowIds?.() ?? [];
      if (
        stepListKey(
          key,
          rows,
          ui.prefsFocusRowId ?? rows[0],
          (id) => {
            ui.prefsFocusRowId = id;
          },
          ctx.render,
          { vimJK: true },
        )
      ) {
        return true;
      }
      const activeRow = ui.prefsFocusRowId ?? rows[0];
      if (activeRow && ctx.activatePrefsRow) {
        if (key.name === "left") {
          ctx.activatePrefsRow(activeRow, -1);
          return true;
        }
        if (key.name === "right") {
          ctx.activatePrefsRow(activeRow, 1);
          return true;
        }
        if (key.name === "enter" || key.name === "space") {
          ctx.activatePrefsRow(activeRow);
          return true;
        }
      }
      return true;
    },
  },

  agents: {
    openerAction: "agents",
    footerHint:
      "↑/↓ select · Tab filter · Enter open · Space expand · Ctrl+X stop · t timeline · Esc close",
    onKey: (key, ctx) => {
      const { ui } = ctx;
      if (key.name === "tab") {
        const order: readonly SubagentFilterTab[] = ["all", "active", "failed"];
        const idx = order.indexOf(ui.agentsFilter);
        ui.agentsFilter = order[(idx + (key.shift ? 2 : 1)) % 3]!;
        ctx.render();
        return true;
      }
      if (key.name === "t" && !key.ctrl && !key.alt && !key.meta) {
        ctx.setModal("tape");
        return true;
      }
      const allSubs = ctx.getSubagents?.() ?? [];
      const visible = listSheetSubagents(allSubs, ui.agentsFilter);
      if (
        stepListKey(
          key,
          visible.map((s) => s.id),
          ui.agentsSelectedId,
          (id) => {
            ui.agentsSelectedId = id;
          },
          () => {
            ctx.render();
            if (ui.agentsSelectedId) ctx.revealNode?.(subagentRowNodeId(ui.agentsSelectedId));
          },
          { vimJK: true },
        )
      ) {
        return true;
      }
      const picked = visible.find((s) => s.id === ui.agentsSelectedId) ?? visible[0];
      if (!picked) return true;
      if (key.name === "enter") {
        if (picked.childThreadId) {
          void ctx.selectThread(picked.childThreadId);
          return true;
        }
        if (picked.remoteChild && ctx.openRemoteSubagent) {
          ctx.setModal("none");
          ctx.openRemoteSubagent(picked.remoteChild);
          return true;
        }
      }
      if (key.name === "space") {
        ui.agentsExpandedId = ui.agentsExpandedId === picked.id ? null : picked.id;
        ctx.render();
        return true;
      }
      if (key.ctrl && !key.alt && !key.shift && key.name === "x" && picked.childThreadId) {
        ctx.stopChildThread?.(picked.childThreadId);
        return true;
      }
      return true;
    },
  },

  tape: {
    footerHint: "↑/↓ select · Enter open · Tab back to agents · Esc close",
    onKey: (key, ctx) => {
      if (key.name === "tab") {
        ctx.setModal("agents");
        return true;
      }
      const subs = (ctx.getSubagents?.() ?? []).filter((s) =>
        Boolean(s.childThreadId || s.remoteChild),
      );
      if (
        stepListKey(
          key,
          subs.map((s) => s.id),
          ctx.ui.agentsSelectedId,
          (id) => {
            ctx.ui.agentsSelectedId = id;
          },
          ctx.render,
          { vimJK: true },
        )
      ) {
        return true;
      }
      const picked = subs.find((s) => s.id === ctx.ui.agentsSelectedId) ?? subs[0];
      if (key.name === "enter") {
        if (picked?.childThreadId) {
          void ctx.selectThread(picked.childThreadId);
        } else if (picked?.remoteChild && ctx.openRemoteSubagent) {
          ctx.setModal("none");
          ctx.openRemoteSubagent(picked.remoteChild);
        }
      }
      return true;
    },
  },

  "attach-file": {
    openerAction: "attachFile",
    footerHint: "↑/↓ move · Enter attach · Ctrl+U clear · Esc close",
    onKey: (key, ctx) => {
      const { sheets } = ctx;
      const files = sheets.getAttachPickerEntries().filter((e) => e.kind === "file");
      if (
        stepListKey(
          key,
          files.map((f) => f.path),
          sheets.attachPickerSelectedPath,
          (path) => {
            sheets.attachPickerSelectedPath = path;
            if (path) sheets.ensureAttachSelectionInWindow?.(path);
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
          if (sheets.attachPickedPath) {
            void sheets.attachPickedPath(picked);
          } else {
            void ctx.attachLocalFilePaths([join(ctx.getCurrentCwd() ?? process.cwd(), picked)]);
          }
        }
        return true;
      }
      editQueryField(key, sheets, "attachPickerQuery", () => sheets.refreshAttachFilePicker());
      return true;
    },
    onPaste: (text, ctx) =>
      pasteIntoField(text, ctx.sheets, "attachPickerQuery", () =>
        ctx.sheets.refreshAttachFilePicker(),
      ),
  },

  "file-view": {
    footerHint: "Enter / o open in editor · y copy path · c copy contents · Esc close",
    onKey: (key, ctx) => {
      if (!key.ctrl && !key.alt && !key.meta) {
        if (key.name === "enter" || key.name === "o") {
          ctx.openFileViewExternal?.();
          return true;
        }
        if (key.name === "y") {
          ctx.copyFileViewPath?.();
          return true;
        }
        if (key.name === "c") {
          ctx.copyFileViewContents?.();
          return true;
        }
      }
      return true;
    },
  },

  branch: {
    openerAction: "branch",
    footerHint: "Tab branches/PR · ↑/↓ select · Enter switch/launch · Paste PR URL · Esc close",
    onKey: (key, ctx) => {
      const { sheets } = ctx;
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
        editQueryField(key, sheets, "branchQuery", (next) => sheets.refreshBranchRefs(next));
      } else {
        if (key.name === "enter") {
          void sheets.launchPrThread();
          return true;
        }
        editQueryField(key, sheets, "prReference", ctx.render);
      }
      return true;
    },
    onPaste: (text, ctx) => {
      if (ctx.sheets.branchSheetTab === "pr") {
        return pasteIntoField(text, ctx.sheets, "prReference", ctx.render);
      }
      return pasteIntoField(text, ctx.sheets, "branchQuery", (next) =>
        ctx.sheets.refreshBranchRefs(next),
      );
    },
  },

  secret: {
    footerHint: "Tab next field · Enter save · Esc cancel (does not decline)",
    onKey: (key, ctx) => {
      const sec = ctx.secret;
      if (!sec || sec.fields.length === 0) return true;
      if (key.name === "tab") {
        const n = sec.fields.length;
        sec.focusedFieldIdx = (sec.focusedFieldIdx + (key.shift ? n - 1 : 1)) % n;
        ctx.render();
        return true;
      }
      if (key.name === "enter") {
        if (!key.shift && !key.ctrl && !key.alt) {
          sec.submit();
        }
        return true;
      }
      let effectiveKey: Key = key;
      if (key.name === "paste" || (key.text && /[\r\n]/.test(key.text))) {
        const clean = (key.text ?? "").replace(/[\r\n]+/g, "");
        if (!clean) return true;
        effectiveKey = { ...key, text: clean };
      }
      const field = sec.fields[sec.focusedFieldIdx] ?? sec.fields[0]!;
      const cur = sec.getFieldValue(field.key);
      const d = createDraft(cur);
      if (applyDraftKey(d, effectiveKey) && d.text !== cur) {
        sec.setFieldValue(field.key, d.text);
        ctx.render();
      }
      return true;
    },
    onPaste: (text, ctx) => {
      const sec = ctx.secret;
      if (!sec || sec.fields.length === 0) return false;
      const field = sec.fields[sec.focusedFieldIdx] ?? sec.fields[0]!;
      const clean = text.replace(/[\r\n]+/g, "");
      if (!clean) return false;
      sec.setFieldValue(field.key, sec.getFieldValue(field.key) + clean);
      ctx.render();
      return true;
    },
  },

  context: {
    footerHint: "Esc close",
    onKey: () => true,
  },

  rename: {
    footerHint: "Enter rename · Esc cancel",
    onKey: () => true,
  },

  "save-plan": {
    footerHint: "Enter save · Esc cancel",
    onKey: () => true,
  },

  confirm: {
    footerHint: "Esc cancel",
    onKey: () => true,
  },

  find: {
    footerHint: "Enter next match · Esc close",
    onKey: () => true,
  },

  archived: {
    footerHint: "Enter unarchive · Esc close",
    onKey: () => true,
  },
};

export function dispatchThreadModalKey(key: Key, ctx: ThreadModalKeyContext): boolean {
  if (ctx.activeModal === "none") return false;
  const spec = SHEET_SPECS[ctx.activeModal];

  // Let `diffs` handle Escape first when confirming a checkpoint revert
  if (
    key.name === "escape" &&
    !(ctx.activeModal === "diffs" && ctx.sheets.diffState.confirmRevertId)
  ) {
    ctx.setModal("none");
    return true;
  }

  // Pressing a sheet's opener chord again closes it
  if (spec.openerAction) {
    const chord = (THREAD_ACTIONS[spec.openerAction] as { readonly chord?: string }).chord;
    if (chord && matchesChord(key, chord)) {
      ctx.setModal("none");
      return true;
    }
  }

  return spec.onKey(key, ctx);
}

export function dispatchSheetPaste(text: string, ctx: ThreadModalKeyContext): boolean {
  if (ctx.activeModal === "none") return false;
  const spec = SHEET_SPECS[ctx.activeModal];
  return spec.onPaste ? spec.onPaste(text, ctx) : false;
}
