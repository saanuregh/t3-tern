import {
  isActiveRunStatus,
  resolveDefaultModelSelection,
  type ModelChoice,
  type T3Backend,
} from "../../t3/backend.ts";
import type {
  ModelSelection,
  OrchestrationV2ShellSnapshot,
  ProjectId,
  RunId,
  RuntimeMode,
  ThreadId,
} from "../../t3/contracts.ts";
import { clearDraft } from "../composer/draft.ts";
import {
  applyEffortChoice,
  applyFastModeToggle,
  applyModelOptionValue,
  resolveEffortControl,
  resolveFastModeControl,
  resolveProviderCapabilities,
} from "../composer/ompDock.tsx";
import { sortThreadsForPicker } from "../overlays/modals.tsx";
import { runTernPluginAction } from "../tern/ternBlocks.ts";
import { toPendingChatAttachments, type StagedPendingAttachment } from "./assets.ts";
import type { ComposerToastNotice } from "./composer.tsx";
import type { ThreadModalKind } from "./keys.ts";
import { isDraftActive, type ThreadPaneState } from "./state.ts";

export interface ThreadActionsDeps {
  readonly client: T3Backend;
  readonly pinned?: boolean;
  readonly state: ThreadPaneState;
  readonly pendingAttachments: StagedPendingAttachment[];
  readonly ensureDraftDefaults: () => void;
  readonly getDraftProject: () => OrchestrationV2ShellSnapshot["projects"][number] | undefined;
  readonly getCurrentModelSelection: () => ModelSelection | undefined;
  readonly clearMentions: () => void;
  readonly isCurrentThreadRunning: () => boolean;
  readonly interceptSubmit?: (rawText: string) => Promise<boolean>;
  readonly selectThread: (threadId: ThreadId) => Promise<void>;
  readonly enterDraftMode: (opts?: { readonly projectId?: ProjectId | null }) => Promise<void>;
  readonly setModal: (next: ThreadModalKind) => void;
  readonly focusEditor: () => void;
  readonly render: () => void;
  readonly notify: (message: string, opts?: Omit<ComposerToastNotice, "id" | "text">) => void;
}

export interface ThreadActions {
  launchFromDraft(rawText: string, opts?: { readonly background?: boolean }): Promise<void>;
  submitText(rawText: string, modeOverride?: "auto" | "steer" | "queue"): Promise<boolean>;
  recallPromptHistory(direction: -1 | 1): boolean;
  resetPromptHistoryNav(): void;
  submitAndNextThread(): Promise<void>;
  submitAndNewThread(): Promise<void>;
  forkCurrentThread(runId?: RunId): Promise<void>;
  editAndRewindPrompt(text: string, prevRunId?: RunId): Promise<void>;
  togglePinThread(): Promise<void>;
  togglePlanMode(forChoice?: ModelChoice): Promise<void>;
  toggleSettleThread(): Promise<void>;
  stopActiveRun(): Promise<void>;
  isForceStopArmed(running: boolean, activeRunId: string | null): boolean;
  pickModelChoice(choice: ModelChoice, keepOpenForEffort?: boolean): Promise<void>;
  toggleFastMode(forChoice?: ModelChoice): Promise<void>;
  changeExtraModelOption(
    optionId: string,
    value: string | boolean,
    forChoice?: ModelChoice,
  ): Promise<void>;
  pickEffortChoice(choiceId: string, closeAfter?: boolean, forChoice?: ModelChoice): Promise<void>;
  pickRuntimeMode(mode: RuntimeMode): Promise<void>;
}

export function createThreadActions(deps: ThreadActionsDeps): ThreadActions {
  const { client, state } = deps;
  let stopRequestedRunId: string | null = null;
  const promptHistory: string[] = [];
  let historyIndex = -1;
  let historyStash = "";

  const setError = (err: unknown): void => {
    state.lastError = err instanceof Error ? err.message : String(err);
  };

  const pushPromptHistory = (text: string): void => {
    const trimmed = text.trim();
    if (trimmed.length === 0) return;
    if (promptHistory[promptHistory.length - 1] !== trimmed) {
      promptHistory.push(trimmed);
      if (promptHistory.length > 50) promptHistory.shift();
    }
    historyIndex = -1;
    historyStash = "";
  };

  const applyModelSelectionUpdate = async (
    nextSel: ModelSelection,
    opts: {
      readonly message: string;
      readonly closeModal?: boolean;
      readonly onApplied?: () => void;
    },
  ): Promise<void> => {
    if (isDraftActive(state)) {
      state.draftModelSelection = nextSel;
      opts.onApplied?.();
      if (opts.closeModal) deps.setModal("none");
      deps.render();
      return;
    }
    const tid = state.activeThreadId;
    if (!tid) {
      if (opts.closeModal) deps.setModal("none");
      return;
    }
    try {
      await client.setModelSelection(tid, nextSel);
      opts.onApplied?.();
      if (opts.closeModal) deps.setModal("none");
    } catch (err) {
      setError(err);
      if (opts.closeModal) deps.setModal("none");
      else deps.render();
    }
  };

  const toggleFlagWithUndo = async (
    kind: "pin" | "settle",
    active: boolean,
    tid: ThreadId,
  ): Promise<void> => {
    const isPin = kind === "pin";
    const apply = (set: boolean) =>
      isPin
        ? set
          ? client.pinThread(tid)
          : client.unpinThread(tid)
        : set
          ? client.settleThread(tid)
          : client.unsettleThread(tid);
    const labelFor = (set: boolean) =>
      isPin
        ? set
          ? "Thread pinned"
          : "Thread unpinned"
        : set
          ? "Thread settled"
          : "Moved back to Inbox";
    try {
      await apply(!active);
      deps.notify(labelFor(!active), {
        action: "undo",
        label: "Undo",
        onAction: () => {
          void apply(active)
            .then(() => deps.notify(labelFor(active)))
            .catch((err) => {
              setError(err);
              deps.render();
            });
        },
      });
    } catch (err) {
      setError(err);
      deps.render();
    }
  };

  const actions: ThreadActions = {
    async launchFromDraft(rawText, opts) {
      if (state.draftLaunching) return;
      const text = rawText.trim();
      if (text.length === 0 && deps.pendingAttachments.length === 0) return;
      deps.ensureDraftDefaults();
      const proj = deps.getDraftProject();
      if (!proj) {
        state.lastError = "No projects available on this T3 Code server.";
        deps.render();
        return;
      }
      const modelSel = resolveDefaultModelSelection(
        state.availableModels,
        state.draftModelSelection ?? proj.defaultModelSelection,
      );
      if (!modelSel) {
        state.lastError = "No enabled provider models available.";
        deps.render();
        return;
      }

      const attachmentsToSend = toPendingChatAttachments(deps.pendingAttachments);
      const savedPending = [...deps.pendingAttachments];
      const savedText = state.draft.text;
      const savedCursor = state.draft.cursor;

      state.draftLaunching = true;
      clearDraft(state.draft);
      state.savedDrafts.delete("__draft__");
      deps.pendingAttachments.length = 0;
      deps.clearMentions();
      state.lastError = null;
      deps.render();

      try {
        const createdId = await client.launchThread({
          projectId: proj.id,
          title: "",
          modelSelection: modelSel,
          runtimeMode: state.draftRuntimeMode,
          interactionMode: state.draftInteractionMode,
          workspaceMode: state.draftWorkspaceMode,
          branch: state.draftBranch?.trim() || undefined,
          initialPrompt: text,
          ...(attachmentsToSend.length > 0 ? { attachments: attachmentsToSend } : {}),
        });
        pushPromptHistory(text);
        state.draftLaunching = false;
        if (opts?.background) {
          deps.notify(`Started in background (${proj.title})`);
          deps.render();
          deps.focusEditor();
        } else {
          await deps.selectThread(createdId);
        }
      } catch (err) {
        state.draftLaunching = false;
        if (isDraftActive(state)) {
          if (state.draft.text.length === 0) {
            state.draft.text = savedText;
            state.draft.cursor = savedCursor;
            state.savedDrafts.set("__draft__", savedText, savedCursor);
          }
          deps.pendingAttachments.push(...savedPending);
          setError(err);
          deps.render();
        }
      }
    },

    async submitText(rawText, modeOverride) {
      if (!modeOverride && deps.interceptSubmit) {
        const handled = await deps.interceptSubmit(rawText);
        if (handled) return true;
      }
      if (isDraftActive(state)) {
        await actions.launchFromDraft(rawText);
        return state.lastError === null;
      }
      const threadId = state.activeThreadId;
      const text = rawText.trim();
      if ((text.length === 0 && deps.pendingAttachments.length === 0) || !threadId) return false;
      const dispatchMode = modeOverride ?? (deps.isCurrentThreadRunning() ? "steer" : "auto");
      const attachmentsToSend = toPendingChatAttachments(deps.pendingAttachments);
      const savedPending = [...deps.pendingAttachments];
      const savedText = state.draft.text;
      const savedCursor = state.draft.cursor;
      clearDraft(state.draft);
      state.savedDrafts.delete(threadId);
      state.promptSuggestion = null;
      deps.pendingAttachments.length = 0;
      deps.clearMentions();
      state.lastError = null;
      deps.render();
      try {
        await client.sendMessage(threadId, text, {
          dispatchMode,
          ...(attachmentsToSend.length > 0 ? { attachments: attachmentsToSend } : {}),
        });
        pushPromptHistory(text);
        return true;
      } catch (err) {
        if (state.activeThreadId === threadId) {
          if (state.draft.text.length === 0) {
            state.draft.text = savedText;
            state.draft.cursor = savedCursor;
            state.savedDrafts.set(threadId, savedText, savedCursor);
          }
          deps.pendingAttachments.push(...savedPending);
          setError(err);
          deps.render();
        }
        return false;
      }
    },

    recallPromptHistory(direction) {
      if (promptHistory.length === 0) return false;
      if (direction === -1) {
        if (historyIndex === -1) {
          if (state.draft.text.length > 0) return false;
          historyStash = state.draft.text;
          historyIndex = promptHistory.length - 1;
        } else if (historyIndex > 0) {
          historyIndex -= 1;
        } else {
          return false;
        }
        const entry = promptHistory[historyIndex] ?? "";
        state.draft.text = entry;
        state.draft.cursor = entry.length;
        return true;
      }
      if (historyIndex === -1) return false;
      const entry =
        historyIndex < promptHistory.length - 1
          ? (promptHistory[++historyIndex] ?? "")
          : ((historyIndex = -1), historyStash);
      state.draft.text = entry;
      state.draft.cursor = entry.length;
      return true;
    },

    resetPromptHistoryNav() {
      historyIndex = -1;
      historyStash = "";
    },

    async submitAndNextThread() {
      if (isDraftActive(state)) {
        await actions.launchFromDraft(state.draft.text, { background: true });
        return;
      }
      const curId = state.activeThreadId;
      if (state.draft.text.trim().length > 0 || deps.pendingAttachments.length > 0) {
        const sent = await actions.submitText(state.draft.text, "auto");
        if (!sent) return;
      }
      if (deps.pinned && process.env.TERN_PANE) {
        const handled = await runTernPluginAction("plugin.t3code.next_waiting_thread");
        if (handled) return;
      }
      if (deps.pinned && client.viaMux && curId) {
        void client.notifyActiveThread?.(curId, "triage:next").catch(() => {});
        return;
      }
      const threads = (state.shellSnapshot?.threads ?? []).filter(
        (t) => !t.settledAt && t.id !== curId,
      );
      const next =
        threads.find((t) => t.pendingRuntimeRequest !== null) ?? sortThreadsForPicker(threads)[0];
      if (next) await deps.selectThread(next.id);
      else deps.notify("Sent · Inbox Zero!");
    },

    async submitAndNewThread() {
      if (isDraftActive(state)) {
        await actions.launchFromDraft(state.draft.text, { background: true });
        return;
      }
      const curId = state.activeThreadId;
      const shellThread = curId
        ? state.shellSnapshot?.threads.find((t) => t.id === curId)
        : undefined;
      const curProjectId =
        state.threadState?.projection?.thread.projectId ?? shellThread?.projectId ?? null;
      if (state.draft.text.trim().length > 0 || deps.pendingAttachments.length > 0) {
        const sent = await actions.submitText(state.draft.text, "auto");
        if (!sent) return;
      }
      if (deps.pinned && process.env.TERN_PANE) {
        const handled = await runTernPluginAction("plugin.t3code.new_thread");
        if (handled) return;
      }
      if (deps.pinned && client.viaMux && curId) {
        const src = curProjectId ? `triage:new:${curProjectId}` : "triage:new";
        void client.notifyActiveThread?.(curId, src).catch(() => {});
        return;
      }
      await deps.enterDraftMode({ projectId: curProjectId });
    },

    async forkCurrentThread(runId) {
      const tid = state.activeThreadId;
      if (!tid) return;
      try {
        const res = await client.forkThread(tid, runId ? { runId } : undefined);
        await deps.selectThread(res.threadId);
      } catch (err) {
        setError(err);
        deps.render();
      }
    },

    async editAndRewindPrompt(text, prevRunId) {
      const tid = state.activeThreadId;
      if (!tid) return;
      if (deps.isCurrentThreadRunning()) {
        deps.notify("Stop the running turn before rewinding", { tone: "warning" });
        return;
      }
      try {
        if (prevRunId) {
          const res = await client.forkThread(tid, { runId: prevRunId });
          await deps.selectThread(res.threadId);
        } else {
          const projectId =
            state.threadState?.projection?.thread.projectId ??
            state.shellSnapshot?.threads.find((t) => t.id === tid)?.projectId ??
            null;
          await deps.enterDraftMode({ projectId });
        }
        state.draft.text = text;
        state.draft.cursor = text.length;
        deps.render();
        deps.focusEditor();
      } catch (err) {
        setError(err);
        deps.render();
      }
    },

    async togglePinThread() {
      const tid = state.activeThreadId;
      if (!tid || !state.shellSnapshot) return;
      const pinned = Boolean(state.shellSnapshot.threads.find((t) => t.id === tid)?.pinnedAt);
      await toggleFlagWithUndo("pin", pinned, tid);
    },

    async togglePlanMode(forChoice) {
      const targetSel = forChoice
        ? { instanceId: forChoice.providerInstanceId, model: forChoice.model }
        : deps.getCurrentModelSelection();
      const caps = resolveProviderCapabilities(state.liveServerConfig, targetSel);
      if (!caps.supportsPlanMode) {
        deps.notify("Plan mode is not supported by this provider");
        return;
      }
      if (forChoice) {
        await applyModelSelectionUpdate(
          { instanceId: forChoice.providerInstanceId, model: forChoice.model },
          {
            message: `Model: ${forChoice.name}`,
            closeModal: false,
            onApplied: () => {
              state.ui.modelPickerSelectedId = forChoice.id;
            },
          },
        );
      }
      if (isDraftActive(state)) {
        state.draftInteractionMode = state.draftInteractionMode === "plan" ? "default" : "plan";
        deps.render();
        return;
      }
      const tid = state.activeThreadId;
      if (!tid) return;
      const current = state.threadState?.projection?.thread.interactionMode ?? "default";
      const next = current === "plan" ? "default" : "plan";
      try {
        await client.setInteractionMode(tid, next);
      } catch (err) {
        setError(err);
        deps.render();
      }
    },

    async toggleSettleThread() {
      const tid = state.activeThreadId;
      if (!tid || !state.shellSnapshot) return;
      const settled = Boolean(state.shellSnapshot.threads.find((t) => t.id === tid)?.settledAt);
      await toggleFlagWithUndo("settle", settled, tid);
    },

    async stopActiveRun() {
      const tid = state.activeThreadId;
      if (!tid) return;
      const activeRun = state.threadState?.projection?.runs.findLast((r) =>
        isActiveRunStatus(r.status),
      );
      const activeRunId = activeRun?.id ?? tid;
      try {
        if (stopRequestedRunId === activeRunId && client.forceStopThread) {
          await client.forceStopThread(tid, activeRun?.id);
          stopRequestedRunId = null;
        } else {
          await client.stopThread(tid);
          stopRequestedRunId = activeRunId;
          deps.notify("Stop requested — press Stop again to force kill");
        }
        deps.render();
      } catch (err) {
        setError(err);
        deps.render();
      }
    },

    isForceStopArmed(running, activeRunId) {
      if (!running || (stopRequestedRunId !== null && stopRequestedRunId !== activeRunId)) {
        stopRequestedRunId = null;
      }
      return running && stopRequestedRunId !== null && stopRequestedRunId === activeRunId;
    },

    async pickModelChoice(choice, keepOpenForEffort = false) {
      const nextSel: ModelSelection = {
        instanceId: choice.providerInstanceId,
        model: choice.model,
      };
      const nextEffort = resolveEffortControl(state.liveServerConfig, nextSel);
      const keepOpen = Boolean(keepOpenForEffort && nextEffort);
      await applyModelSelectionUpdate(nextSel, {
        message: `Model: ${choice.name}`,
        closeModal: !keepOpen,
        onApplied: () => {
          state.ui.modelPickerSelectedId = choice.id;
          if (keepOpen && nextEffort) state.ui.effortPickerSelectedId = nextEffort.currentId;
        },
      });
    },

    async toggleFastMode(forChoice) {
      const sel = forChoice
        ? { instanceId: forChoice.providerInstanceId, model: forChoice.model }
        : deps.getCurrentModelSelection();
      const ctrl = resolveFastModeControl(state.liveServerConfig, sel);
      if (!sel || !ctrl) return;
      await applyModelSelectionUpdate(applyFastModeToggle(sel, ctrl), {
        message: `${ctrl.label}: ${ctrl.active ? "Off" : "On"}`,
        onApplied: forChoice
          ? () => {
              state.ui.modelPickerSelectedId = forChoice.id;
            }
          : undefined,
      });
    },

    async changeExtraModelOption(optionId, value, forChoice) {
      const sel = forChoice
        ? { instanceId: forChoice.providerInstanceId, model: forChoice.model }
        : deps.getCurrentModelSelection();
      if (!sel) return;
      const label = typeof value === "boolean" ? (value ? "On" : "Off") : value;
      await applyModelSelectionUpdate(applyModelOptionValue(sel, optionId, value), {
        message: `${optionId}: ${label}`,
        onApplied: forChoice
          ? () => {
              state.ui.modelPickerSelectedId = forChoice.id;
            }
          : undefined,
      });
    },

    async pickEffortChoice(choiceId, closeAfter = false, forChoice) {
      const sel = forChoice
        ? { instanceId: forChoice.providerInstanceId, model: forChoice.model }
        : deps.getCurrentModelSelection();
      const ctrl = resolveEffortControl(state.liveServerConfig, sel);
      if (!sel || !ctrl) {
        deps.setModal("none");
        return;
      }
      const choiceLabel = ctrl.choices.find((c) => c.id === choiceId)?.label ?? choiceId;
      await applyModelSelectionUpdate(applyEffortChoice(sel, ctrl.descriptor, choiceId), {
        message: forChoice
          ? `${forChoice.name} · ${choiceLabel}`
          : `${ctrl.descriptor.label}: ${choiceLabel}`,
        closeModal: closeAfter,
        onApplied: () => {
          if (forChoice) state.ui.modelPickerSelectedId = forChoice.id;
          state.ui.effortPickerSelectedId = choiceId;
        },
      });
    },

    async pickRuntimeMode(mode) {
      const supported = resolveProviderCapabilities(
        state.liveServerConfig,
        deps.getCurrentModelSelection(),
      ).supportedRuntimeModes;
      if (supported.length > 0 && !supported.includes(mode)) {
        deps.notify(`Permission mode "${mode}" is not supported by this provider`, {
          tone: "warning",
        });
        deps.setModal("none");
        return;
      }
      if (isDraftActive(state)) {
        state.draftRuntimeMode = mode;
        deps.setModal("none");
        deps.render();
        return;
      }
      const tid = state.activeThreadId;
      if (!tid) {
        deps.setModal("none");
        return;
      }
      try {
        await client.setRuntimeMode(tid, mode);
        deps.setModal("none");
      } catch (err) {
        setError(err);
        deps.setModal("none");
      }
    },
  };

  return actions;
}
