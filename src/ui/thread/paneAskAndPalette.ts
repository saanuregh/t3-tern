import type { T3Backend } from "../../t3/backend.ts";
import type {
  OrchestrationV2ThreadShell,
  ProviderApprovalDecision,
  ProviderUserInputAnswers,
  RuntimeMode,
  RuntimeRequestId,
  TurnItemId,
} from "../../t3/contracts.ts";
import { clearDraft } from "../composer/draft.ts";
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
import { formatPlanCommentsPrompt } from "../turn/renderTurnItem.tsx";
import type { ThreadActions } from "./actions.ts";
import { writeOsc52Copy } from "./assets.ts";
import { isDraftActive, type ThreadPaneState } from "./state.ts";

export interface PaneAskAndPaletteDeps {
  readonly client: T3Backend;
  readonly state: ThreadPaneState;
  readonly actions: ThreadActions;
  readonly getActiveShellThread: () => OrchestrationV2ThreadShell | undefined;
  readonly isCurrentThreadRunning: () => boolean;
  readonly getCurrentCwd: () => string | null;
  readonly openThreadShell: (cwd: string) => void;
  readonly setModal: (next: ThreadModalKind) => void;
  readonly render: () => void;
  readonly notify: (message: string) => void;
  readonly setError: (err: unknown) => void;
  readonly actionHandlers: () => ThreadActionHandlers;
}

export interface PaneAskAndPaletteController {
  readonly getCurrentPendingAsk: () => PendingAsk | null;
  readonly syncPendingAskTracking: () => void;
  readonly isAskGuarded: (ask?: PendingAsk | null) => boolean;
  readonly wasDraftEmptyWhenAskArrived: () => boolean;
  readonly handleAskOption: (optionIndex: number) => void;
  readonly handleAskSubmitText: (text: string) => void;
  readonly handleAskSubmitMulti: () => void;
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
  const questionStepIndex = new Map<RuntimeRequestId, number>();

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
        deps.notify("Secret saved");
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
        deps.notify("Secret request declined");
      })
      .catch((err) => {
        deps.setError(err);
        deps.render();
      });
  };

  const submitQuestionAnswers = (
    requestId: RuntimeRequestId,
    answers: ProviderUserInputAnswers,
  ): void => {
    const tid = state.activeThreadId;
    if (!tid) return;
    void client
      .respondUserInput(tid, requestId, answers)
      .then(() => {
        state.questionDrafts.delete(requestId);
        questionStepIndex.delete(requestId);
        deps.notify("Submitted answer");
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
    const existing = { ...(state.questionDrafts.get(requestId) ?? {}), [qId]: value };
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
      void client
        .respondApproval(tid, ask.id as RuntimeRequestId, decision)
        .then(() => deps.notify(`Approval: ${opt.label}`))
        .catch((err) => {
          deps.setError(err);
          deps.render();
        });
      return;
    }

    if (ask.kind === "secret") {
      if (opt.value === "open" && ask.secretItem) {
        openSecretSheet(ask.secretItem.id);
      } else if (opt.value === "decline" && ask.secretItem) {
        void client
          .answerSecretRequest(tid, ask.secretItem.id, { type: "decline" })
          .then(() => deps.notify("Secret request declined"))
          .catch((err) => {
            deps.setError(err);
            deps.render();
          });
      }
      return;
    }

    if (ask.kind === "plan") {
      const sourceItemId = ask.sourceItemId;
      if (opt.value === "send-comments" && sourceItemId) {
        const comments = state.planComments.get(sourceItemId) ?? [];
        if (comments.length > 0) {
          const prompt = formatPlanCommentsPrompt(comments);
          state.planComments.delete(sourceItemId);
          deps.render();
          void client
            .sendMessage(tid, prompt, {
              dispatchMode: deps.isCurrentThreadRunning() ? "steer" : "auto",
            })
            .then(() => deps.notify(`Sent ${comments.length} plan review comment(s)`))
            .catch((err) => {
              deps.setError(err);
              deps.render();
            });
        }
      } else {
        void (async () => {
          try {
            const curMode =
              state.threadState?.projection?.thread.interactionMode ??
              deps.getActiveShellThread()?.interactionMode ??
              "default";
            if (curMode === "plan") {
              await client.setInteractionMode(tid, "default");
            }
            await client.sendMessage(tid, "Implement the plan.", { dispatchMode: "auto" });
            deps.notify("Started implementing plan");
          } catch (err) {
            deps.setError(err);
            deps.render();
          }
        })();
      }
      return;
    }

    if (ask.kind === "question") {
      const [rawReqId] = ask.id.split(":");
      const requestId = rawReqId as RuntimeRequestId;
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
    const [rawReqId] = ask.id.split(":");
    const requestId = rawReqId as RuntimeRequestId;
    const qId = ask.questionId;
    if (!requestId || !qId) return;
    clearDraft(state.draft);
    recordQuestionAnswer(ask, requestId, qId, text);
  };

  const handleAskSubmitMulti = (): void => {
    const ask = getCurrentPendingAsk();
    if (!ask || ask.kind !== "question") return;
    const [rawReqId] = ask.id.split(":");
    const requestId = rawReqId as RuntimeRequestId;
    const answers = toAnswersRecord(state.questionDrafts.get(requestId) ?? {});
    if (Object.keys(answers).length === 0) return;
    submitQuestionAnswers(requestId, answers);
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
      return Boolean(state.threadState?.historyCursor && client.getThreadHistoryPage);
    }
    if (id === "dismissError") return Boolean(state.lastError);
    if (id === "cancelWorktreeSetup") {
      return Boolean(state.worktreeSetup?.phase === "running" && client.cancelWorktreeSetup);
    }
    if (id === "undoTriage") return Boolean(client.undoLastTriage);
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
    return [
      "runtime_mode",
      "plan_mode",
      "model",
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
      const idx = Math.max(
        0,
        RUNTIME_MODES.findIndex((m) => m.id === curMode),
      );
      const next = RUNTIME_MODES[(idx + (dir ?? 1) + RUNTIME_MODES.length) % RUNTIME_MODES.length]!;
      void actions.pickRuntimeMode(next.id);
      return;
    }
    if (rowId === "plan_mode") return void actions.togglePlanMode();
    if (rowId === "model") return handlers.model();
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
