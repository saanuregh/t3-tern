import type { PendingChatAttachment, T3Backend } from "../../t3/backend.ts";
import type {
  ModelSelection,
  OrchestrationV2ThreadShell,
  ProviderApprovalDecision,
  ProviderUserInputAnswers,
  RuntimeMode,
  RuntimeRequestId,
  TurnItemId,
} from "../../t3/contracts.ts";
import { clearDraft } from "../composer/draft.ts";
import { resolveProviderCapabilities } from "../composer/ompDock.tsx";
import type { ComposerToastNotice } from "./composer.tsx";
import { derivePendingAsk, isCardGuardActive, type PendingAsk } from "../keys/ask.ts";
import type {
  PaletteItem,
  SecretFieldDescriptor,
  SecretSheetSlice,
  ThreadModalKind,
} from "../keys/sheets.ts";
import {
  THREAD_ACTION_LIST,
  THREAD_ACTIONS,
  type ThreadActionDef,
  type ThreadActionHandlers,
  type ThreadActionId,
} from "../keys/threadActions.ts";
import { RUNTIME_MODES } from "../overlays/modals.tsx";
import { formatImplementPlanPrompt, formatPlanCommentsPrompt } from "../turn/renderTurnItem.tsx";
import type { ThreadActions } from "./actions.ts";
import { writeOsc52Copy } from "./assets.ts";
import { isDraftActive, type ThreadPaneState } from "./state.ts";

export interface PaneAskAndPaletteDeps {
  readonly client: T3Backend;
  readonly state: ThreadPaneState;
  readonly actions: ThreadActions;
  readonly getActiveShellThread: () => OrchestrationV2ThreadShell | undefined;
  readonly getCurrentModelSelection?: () => ModelSelection | undefined;
  readonly isCurrentThreadRunning: () => boolean;
  readonly getCurrentCwd: () => string | null;
  readonly openThreadShell: (cwd: string) => void;
  readonly setDraftEditorMode?: (
    mode: import("../composer/draftEditor.ts").DraftEditorMode,
  ) => void;
  readonly setModal: (next: ThreadModalKind) => void;
  readonly render: () => void;
  readonly notify: (message: string, opts?: Pick<ComposerToastNotice, "tone">) => void;
  readonly setError: (err: unknown) => void;
  readonly actionHandlers: () => ThreadActionHandlers;
  readonly hasPendingAttachments?: () => boolean;
  readonly consumePendingAttachments?: () => readonly PendingChatAttachment[];
}

export interface PaneAskAndPaletteController {
  readonly getCurrentPendingAsk: () => PendingAsk | null;
  readonly syncPendingAskTracking: () => void;
  readonly isAskGuarded: (ask?: PendingAsk | null) => boolean;
  readonly wasDraftEmptyWhenAskArrived: () => boolean;
  readonly handleAskOption: (optionIndex: number) => void;
  readonly handleAskSubmitText: (text: string) => void;
  readonly handleAskSubmitMulti: () => void;
  readonly handleAskDeclineFeedback: (text: string) => void;
  readonly stepQuestion: (delta: -1 | 1) => void;
  readonly advanceOrSubmitQuestion: () => void;
  readonly canAdvanceOrSubmitQuestion: () => boolean;
  readonly openSecretSheet: (turnItemId: TurnItemId) => void;
  readonly getSecretSlice: () => SecretSheetSlice;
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
  readonly openPalette: () => void;
  readonly openRowActions: (items: readonly PaletteItem[], title?: string) => void;
  readonly getPaletteTitle: () => string | undefined;
  readonly getPaletteItems: () => readonly PaletteItem[];
  readonly getPrefsRowIds: () => readonly string[];
  readonly activatePrefsRow: (rowId: string, dir?: -1 | 1) => void;
  readonly copyLastAssistantReply: () => void;
}

export function createPaneAskAndPalette(deps: PaneAskAndPaletteDeps): PaneAskAndPaletteController {
  const { client, state, actions } = deps;
  const questionStepIndex = state.questionSteps;

  let trackedAskId: string | null = null;
  let trackedAskChangedAtMs = 0;
  let draftWasEmptyAtAskArrival = true;
  let customPaletteItems: readonly PaletteItem[] | null = null;
  let customPaletteTitle: string | undefined;

  const getCurrentPendingAsk = (): PendingAsk | null => {
    const projection = state.threadState?.projection ?? null;
    const visibleItems = projection?.visibleTurnItems ?? [];
    const pendingRuntimeRequestIds = new Set<RuntimeRequestId>(
      (projection?.runtimeRequests ?? []).filter((r) => r.status === "pending").map((r) => r.id),
    );
    return derivePendingAsk({
      visibleItems,
      pendingRuntimeRequestIds,
      hasActionableProposedPlan: Boolean(deps.getActiveShellThread()?.hasActionableProposedPlan),
      questionDrafts: state.questionDrafts,
      questionStepIndex,
      planComments: state.planComments,
      isRunning: deps.isCurrentThreadRunning(),
    });
  };

  const syncPendingAskTracking = (): void => {
    const cur = getCurrentPendingAsk();
    const curId = cur?.id ?? null;
    if (curId !== trackedAskId) {
      trackedAskId = curId;
      trackedAskChangedAtMs = Date.now();
      draftWasEmptyAtAskArrival = state.draft.text.trim().length === 0;
    }
  };

  const findSecretItem = (itemId: string | null) => {
    if (!itemId) return null;
    const rows = state.threadState?.projection?.visibleTurnItems ?? [];
    for (const row of rows) {
      if (row.item.type === "secret_request" && row.item.id === itemId) {
        return row.item;
      }
    }
    return null;
  };

  const getSecretFields = (
    item: NonNullable<ReturnType<typeof findSecretItem>>,
  ): SecretFieldDescriptor[] => {
    if (item.fields && item.fields.length > 0) {
      return item.fields.map((f) => ({
        key: f.name,
        label: f.label || f.name,
        optional: f.optional === true,
      }));
    }
    return [{ key: "__single__", label: item.label, optional: false }];
  };

  const openSecretSheet = (turnItemId: TurnItemId): void => {
    state.ui.secretItemId = turnItemId;
    state.ui.secretFocusedFieldIdx = 0;
    deps.setModal("secret");
  };

  const submitSecretSheet = (): void => {
    const tid = state.activeThreadId;
    const item = findSecretItem(state.ui.secretItemId);
    if (!tid || !item) return;
    const fields = getSecretFields(item);
    const values = state.secretDrafts.get(item.id) ?? {};
    const canSubmit = fields.every(
      (f) => f.optional === true || (values[f.key]?.trim().length ?? 0) > 0,
    );
    if (!canSubmit) {
      deps.notify("Enter required secret value first");
      return;
    }
    const payload =
      item.fields && item.fields.length > 0
        ? {
            type: "save" as const,
            values: Object.fromEntries(
              fields
                .map((f) => [f.key, (values[f.key] ?? "").trim()] as const)
                .filter(([, v]) => v.length > 0),
            ),
          }
        : { type: "save" as const, secret: (values.__single__ ?? "").trim() };
    deps.setModal("none");
    state.ui.secretItemId = null;
    void client
      .answerSecretRequest(tid, item.id, payload)
      .then(() => {
        state.secretDrafts.delete(item.id);
      })
      .catch((err) => {
        deps.setError(err);
        deps.render();
      });
  };

  const declineSecretSheet = (): void => {
    const tid = state.activeThreadId;
    const item = findSecretItem(state.ui.secretItemId);
    if (!tid || !item) {
      deps.setModal("none");
      return;
    }
    deps.setModal("none");
    state.ui.secretItemId = null;
    void client
      .answerSecretRequest(tid, item.id, { type: "decline" })
      .then(() => {
        state.secretDrafts.delete(item.id);
      })
      .catch((err) => {
        deps.setError(err);
        deps.render();
      });
  };

  const captureQuestionAttachments = (requestId: RuntimeRequestId, qId?: string): void => {
    if (!qId || !deps.consumePendingAttachments) return;
    const staged = deps.consumePendingAttachments();
    if (staged.length === 0) return;
    const existing = state.questionAttachments?.get(requestId) ?? {};
    const prev = existing[qId] ?? [];
    state.questionAttachments?.set(requestId, {
      ...existing,
      [qId]: [...prev, ...staged],
    });
  };

  const submitQuestionAnswers = (
    requestId: RuntimeRequestId,
    answers: ProviderUserInputAnswers,
  ): void => {
    const tid = state.activeThreadId;
    if (!tid) return;
    const attachmentsByQuestionId = state.questionAttachments?.get(requestId);
    const hasAtts =
      attachmentsByQuestionId !== undefined &&
      Object.values(attachmentsByQuestionId).some((list) => list.length > 0);
    void client
      .respondUserInput(tid, requestId, answers, hasAtts ? attachmentsByQuestionId : undefined)
      .then(() => {
        state.questionDrafts.delete(requestId);
        questionStepIndex.delete(requestId);
        state.questionAttachments?.delete(requestId);
      })
      .catch((err) => {
        deps.setError(err);
        deps.render();
      });
  };

  const toAnswersRecord = (
    existing: Record<string, string | readonly string[]>,
  ): ProviderUserInputAnswers => {
    const answers: Record<string, string | string[]> = {};
    for (const [k, v] of Object.entries(existing)) {
      answers[k] = typeof v === "string" ? v : [...v];
    }
    return answers;
  };

  const recordQuestionAnswer = (
    ask: PendingAsk,
    requestId: RuntimeRequestId,
    qId: string,
    value: string,
  ): void => {
    captureQuestionAttachments(requestId, qId);
    const prev = state.questionDrafts.get(requestId)?.[qId];
    const nextValue: string | readonly string[] =
      ask.multiSelect && Array.isArray(prev) && prev.length > 0
        ? prev.includes(value)
          ? [...prev]
          : [...prev, value]
        : value;
    const existing = { ...(state.questionDrafts.get(requestId) ?? {}), [qId]: nextValue };
    state.questionDrafts.set(requestId, existing);
    const qCount = ask.questionCount ?? 1;
    const qIdx = ask.questionIndex ?? 0;
    if (qIdx + 1 < qCount) {
      questionStepIndex.set(requestId, qIdx + 1);
      deps.render();
    } else {
      submitQuestionAnswers(requestId, toAnswersRecord(existing));
    }
  };

  const handleAskOption = (optionIndex: number): void => {
    const ask = getCurrentPendingAsk();
    const tid = state.activeThreadId;
    if (!ask || !tid) return;
    const opt = ask.options[optionIndex - 1];
    if (!opt) return;

    if (ask.kind === "approval") {
      const decision = (opt.value ?? "accept") as ProviderApprovalDecision;
      const reqId = (ask.requestId ?? ask.id) as RuntimeRequestId;
      void client.respondApproval(tid, reqId, decision).catch((err) => {
        deps.setError(err);
        deps.render();
      });
      return;
    }

    if (ask.kind === "secret") {
      if (opt.value === "open" && ask.secretItem) {
        openSecretSheet(ask.secretItem.id);
      } else if (opt.value === "decline" && ask.secretItem) {
        const secretItemId = ask.secretItem.id;
        void client
          .answerSecretRequest(tid, secretItemId, { type: "decline" })
          .then(() => {
            state.secretDrafts.delete(secretItemId);
          })
          .catch((err) => {
            deps.setError(err);
            deps.render();
          });
      }
      return;
    }

    if (ask.kind === "plan") {
      const sourceItemId = ask.sourceItemId;
      const editedMarkdown = sourceItemId ? state.planEdits.get(sourceItemId) : undefined;
      if (opt.value === "send-comments" && sourceItemId) {
        const comments = state.planComments.get(sourceItemId) ?? [];
        if (comments.length > 0) {
          const prompt = formatPlanCommentsPrompt(comments, editedMarkdown);
          void client
            .sendMessage(tid, prompt, {
              dispatchMode: deps.isCurrentThreadRunning() ? "steer" : "auto",
            })
            .then(() => {
              state.planComments.delete(sourceItemId);
              deps.render();
            })
            .catch((err) => {
              deps.setError(err);
              deps.render();
            });
        }
      } else {
        const prompt = formatImplementPlanPrompt(editedMarkdown);
        void (async () => {
          try {
            const curMode =
              state.threadState?.projection?.thread.interactionMode ??
              deps.getActiveShellThread()?.interactionMode ??
              "default";
            if (curMode === "plan") {
              await client.setInteractionMode(tid, "default");
            }
            await client.sendMessage(tid, prompt, { dispatchMode: "auto" });
          } catch (err) {
            deps.setError(err);
            deps.render();
          }
        })();
      }
      return;
    }

    if (ask.kind === "question") {
      const requestId = ask.requestId;
      const qId = ask.questionId;
      if (!requestId || !qId) return;
      if (/^[1-9]$/.test(state.draft.text.trim())) {
        clearDraft(state.draft);
      }
      const label = opt.value ?? opt.label;
      if (ask.multiSelect) {
        const existing = { ...(state.questionDrafts.get(requestId) ?? {}) };
        const prev = Array.isArray(existing[qId]) ? [...(existing[qId] as readonly string[])] : [];
        const idx = prev.indexOf(label);
        if (idx >= 0) prev.splice(idx, 1);
        else prev.push(label);
        existing[qId] = prev;
        state.questionDrafts.set(requestId, existing);
        deps.render();
        return;
      }
      recordQuestionAnswer(ask, requestId, qId, label);
    }
  };

  const handleAskSubmitText = (text: string): void => {
    const ask = getCurrentPendingAsk();
    if (!ask || ask.kind !== "question") return;
    const requestId = ask.requestId;
    const qId = ask.questionId;
    if (!requestId || !qId) return;
    if (!ask.takesText) {
      const typed = text.trim().toLowerCase();
      const match = ask.options.find((opt) => opt.label.trim().toLowerCase() === typed);
      if (!match) {
        deps.notify(`Choose one of the listed options (Ctrl+1–${ask.options.length})`, {
          tone: "warning",
        });
        return;
      }
      clearDraft(state.draft);
      handleAskOption(match.index);
      return;
    }
    clearDraft(state.draft);
    recordQuestionAnswer(ask, requestId, qId, text);
  };

  const handleAskSubmitMulti = (): void => {
    const ask = getCurrentPendingAsk();
    if (!ask || ask.kind !== "question") return;
    const requestId = ask.requestId;
    if (!requestId) return;
    const qCount = ask.questionCount ?? 1;
    const qIdx = ask.questionIndex ?? 0;
    const qId = ask.questionId;
    const hadPendingAtts = Boolean(deps.hasPendingAttachments?.());
    if (hadPendingAtts) {
      captureQuestionAttachments(requestId, qId);
    }
    const existing = { ...(state.questionDrafts.get(requestId) ?? {}) };
    const curVal = qId ? existing[qId] : undefined;
    const savedAttCount = qId ? (state.questionAttachments?.get(requestId)?.[qId]?.length ?? 0) : 0;
    const hasCurrent =
      (typeof curVal === "string"
        ? curVal.trim().length > 0
        : Array.isArray(curVal)
          ? curVal.length > 0
          : false) || savedAttCount > 0;
    if (qId && !curVal && savedAttCount > 0) {
      existing[qId] = "";
      state.questionDrafts.set(requestId, existing);
    }
    if (qIdx + 1 < qCount) {
      if (!hasCurrent) return;
      questionStepIndex.set(requestId, qIdx + 1);
      deps.render();
      return;
    }
    const answers = toAnswersRecord(existing);
    if (Object.keys(answers).length === 0 && !hadPendingAtts && savedAttCount === 0) return;
    submitQuestionAnswers(requestId, answers);
  };

  const stepQuestion = (delta: -1 | 1): void => {
    const ask = getCurrentPendingAsk();
    if (!ask || ask.kind !== "question" || !ask.requestId) return;
    const qCount = ask.questionCount ?? 1;
    const cur = ask.questionIndex ?? 0;
    const next = Math.max(0, Math.min(qCount - 1, cur + delta));
    if (next !== cur) {
      questionStepIndex.set(ask.requestId, next);
      deps.render();
    }
  };

  const canAdvanceOrSubmitQuestion = (): boolean => {
    const ask = getCurrentPendingAsk();
    if (!ask || ask.kind !== "question" || !ask.requestId) return false;
    if (state.draft.text.trim().length > 0) return true;
    if (deps.hasPendingAttachments?.()) return true;
    if (ask.hasSelectedAnswer) return true;
    if (
      ask.questionId &&
      (state.questionAttachments?.get(ask.requestId)?.[ask.questionId]?.length ?? 0) > 0
    ) {
      return true;
    }
    return false;
  };

  const advanceOrSubmitQuestion = (): void => {
    const ask = getCurrentPendingAsk();
    if (!ask || ask.kind !== "question" || !ask.requestId) return;
    const trimmed = state.draft.text.trim();
    if (trimmed.length > 0) {
      if (/^[1-9]$/.test(trimmed)) {
        const option = Number(trimmed);
        if (option >= 1 && option <= ask.options.length) {
          handleAskOption(option);
          return;
        }
      }
      handleAskSubmitText(trimmed);
      return;
    }
    handleAskSubmitMulti();
  };

  const handleAskDeclineFeedback = (text: string): void => {
    const ask = getCurrentPendingAsk();
    const tid = state.activeThreadId;
    if (!ask || ask.kind !== "approval" || !tid) return;
    const reqId = (ask.requestId ?? ask.id) as RuntimeRequestId;
    clearDraft(state.draft);
    deps.render();
    void client.respondApproval(tid, reqId, "decline", text).catch((err) => {
      deps.setError(err);
      deps.render();
    });
  };

  const isActionAvailable = (id: ThreadActionId): boolean => {
    const isDraft = isDraftActive(state);
    const shell = deps.getActiveShellThread();
    const proj = state.threadState?.projection ?? null;
    if (id === "palette") return false;
    const def = THREAD_ACTIONS[id] as ThreadActionDef;
    if (def.draftOnly && !isDraft) return false;
    if (def.threadOnly && (isDraft || !state.activeThreadId)) return false;
    if (id === "stop") return deps.isCurrentThreadRunning();
    if (id === "openShell") return Boolean(deps.getCurrentCwd());
    if (id === "openParent") {
      const lin = proj?.thread.lineage ?? shell?.lineage;
      return Boolean(lin && lin.kind === "child" && lin.parentThreadId);
    }
    if (id === "loadEarlier") {
      return Boolean(
        state.threadState?.historyCursor && typeof client.getThreadHistoryPage === "function",
      );
    }
    if (id === "dismissError") return Boolean(state.lastError);
    if (id === "cancelWorktreeSetup") {
      return Boolean(
        state.worktreeSetup?.phase === "running" &&
        typeof client.cancelWorktreeSetup === "function",
      );
    }
    if (id === "undoTriage") return typeof client.undoLastTriage === "function";
    return true;
  };

  const buildStandardPaletteItems = (): PaletteItem[] => {
    const handlers = deps.actionHandlers();
    const out: PaletteItem[] = [];
    const ask = getCurrentPendingAsk();
    if (ask) {
      for (const opt of ask.options) {
        out.push({
          id: `ask:${opt.index}`,
          label: `${ask.kind === "approval" ? "Approval" : ask.kind === "plan" ? "Plan" : ask.kind === "secret" ? "Secret" : "Answer"}: ${opt.label}`,
          detail: ask.title.slice(0, 72),
          group: "Waiting on you",
          shortcut: `Ctrl+${opt.index}`,
          run: () => handleAskOption(opt.index),
        });
      }
    }
    for (const act of THREAD_ACTION_LIST) {
      if (!isActionAvailable(act.id)) continue;
      out.push({
        id: act.id,
        label: act.title,
        detail: act.detail,
        group: act.group,
        ...(act.shortcutLabel ? { shortcut: act.shortcutLabel } : {}),
        run: () => handlers[act.id](),
      });
    }
    return out;
  };

  const getPrefsRowIds = (): readonly string[] => {
    if (state.ui.prefsPage === "connection") return ["env", "mux"];
    const supportsPlanMode = resolveProviderCapabilities(
      state.liveServerConfig,
      deps.getCurrentModelSelection?.(),
    ).supportsPlanMode;
    return [
      "runtime_mode",
      ...(supportsPlanMode ? ["plan_mode"] : []),
      "model",
      "draft_editor",
      "settle",
      "pin",
      "fork",
      "unread",
      "snooze",
      "shell",
      "new_thread",
      "archive",
    ];
  };

  const activatePrefsRow = (rowId: string, dir?: -1 | 1): void => {
    const handlers = deps.actionHandlers();
    if (rowId === "runtime_mode") {
      const curMode: RuntimeMode = isDraftActive(state)
        ? state.draftRuntimeMode
        : (state.threadState?.projection?.thread.runtimeMode ??
          deps.getActiveShellThread()?.runtimeMode ??
          "auto-accept-edits");
      const supported = resolveProviderCapabilities(
        state.liveServerConfig,
        deps.getCurrentModelSelection?.(),
      ).supportedRuntimeModes;
      const filtered =
        supported.length > 0
          ? RUNTIME_MODES.filter((m) => supported.includes(m.id))
          : RUNTIME_MODES;
      const allowed = filtered.length > 0 ? filtered : RUNTIME_MODES;
      const idx = Math.max(
        0,
        allowed.findIndex((m) => m.id === curMode),
      );
      const next = allowed[(idx + (dir ?? 1) + allowed.length) % allowed.length]!;
      void actions.pickRuntimeMode(next.id);
      return;
    }
    if (rowId === "plan_mode") return void actions.togglePlanMode();
    if (rowId === "model") return handlers.model();
    if (rowId === "draft_editor") {
      const next = state.draftEditorMode === "tern" ? "external" : "tern";
      deps.setDraftEditorMode?.(next);
      return;
    }
    if (rowId === "settle") return handlers.settle();
    if (rowId === "pin") return handlers.pin();
    if (rowId === "fork") return handlers.fork();
    if (rowId === "unread") return handlers.markUnread();
    if (rowId === "snooze") return handlers.snooze();
    if (rowId === "shell") {
      const cwd = deps.getCurrentCwd();
      if (cwd) {
        deps.setModal("none");
        deps.openThreadShell(cwd);
      }
      return;
    }
    if (rowId === "new_thread") return handlers.newThread();
    if (rowId === "archive") return handlers.archive();
    if (rowId === "env" || rowId === "mux") deps.setModal("none");
  };

  const copyLastAssistantReply = (): void => {
    const items = state.threadState?.projection?.visibleTurnItems ?? [];
    for (let i = items.length - 1; i >= 0; i -= 1) {
      const it = items[i]!.item;
      if (it.type === "assistant_message" && it.text.trim().length > 0) {
        writeOsc52Copy(it.text);
        deps.notify("Copied last assistant reply");
        return;
      }
    }
    deps.notify("No assistant reply to copy");
  };

  return {
    getCurrentPendingAsk,
    syncPendingAskTracking,
    isAskGuarded: (ask?: PendingAsk | null) => {
      const cur = ask !== undefined ? ask : getCurrentPendingAsk();
      return isCardGuardActive(cur?.id ?? null, trackedAskId, trackedAskChangedAtMs, Date.now());
    },
    wasDraftEmptyWhenAskArrived: () => draftWasEmptyAtAskArrival,
    handleAskOption,
    handleAskSubmitText,
    handleAskSubmitMulti,
    handleAskDeclineFeedback,
    stepQuestion,
    advanceOrSubmitQuestion,
    canAdvanceOrSubmitQuestion,
    openSecretSheet,
    getSecretSlice: (): SecretSheetSlice => {
      const item = findSecretItem(state.ui.secretItemId);
      const fields = item ? getSecretFields(item) : [];
      return {
        itemId: state.ui.secretItemId,
        fields,
        get focusedFieldIdx() {
          return state.ui.secretFocusedFieldIdx;
        },
        set focusedFieldIdx(v: number) {
          state.ui.secretFocusedFieldIdx = v;
        },
        getFieldValue: (fieldKey) =>
          item ? (state.secretDrafts.get(item.id)?.[fieldKey] ?? "") : "",
        setFieldValue: (fieldKey, next) => {
          if (!item) return;
          const prev = state.secretDrafts.get(item.id) ?? {};
          state.secretDrafts.set(item.id, { ...prev, [fieldKey]: next });
        },
        submit: submitSecretSheet,
        decline: declineSecretSheet,
      };
    },
    getSecretSheetView: () => {
      const item = findSecretItem(state.ui.secretItemId);
      if (!item) return null;
      const fields = getSecretFields(item);
      const values = state.secretDrafts.get(item.id) ?? {};
      const canSubmit = fields.every(
        (f) => f.optional === true || (values[f.key]?.trim().length ?? 0) > 0,
      );
      return {
        label: item.label,
        reason: item.reason ?? undefined,
        fields,
        values,
        canSubmit,
        setFieldValue: (fieldKey: string, next: string) => {
          const prev = state.secretDrafts.get(item.id) ?? {};
          state.secretDrafts.set(item.id, { ...prev, [fieldKey]: next });
          deps.render();
        },
        submit: submitSecretSheet,
        decline: declineSecretSheet,
      };
    },
    openPalette: () => {
      customPaletteItems = null;
      customPaletteTitle = undefined;
      state.ui.paletteQuery = "";
      state.ui.paletteSelectedId = undefined;
      deps.setModal("palette");
    },
    openRowActions: (items, title) => {
      customPaletteItems = items;
      customPaletteTitle = title ?? "Row actions";
      state.ui.paletteQuery = "";
      state.ui.paletteSelectedId = items[0]?.id;
      deps.setModal("palette");
    },
    getPaletteTitle: () => customPaletteTitle,
    getPaletteItems: () => customPaletteItems ?? buildStandardPaletteItems(),
    getPrefsRowIds,
    activatePrefsRow,
    copyLastAssistantReply,
  };
}
