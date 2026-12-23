/**
 * Facade for Thread Tab keyboard dispatching — delegates to the single-source-of-truth
 * catalogs and pure dispatchers in `src/ui/keys/`.
 */

import type { Key } from "@stencil-hq/tern";
import type { OrchestrationV2PromptSuggestion } from "../../t3/contracts.ts";
import { applyDraftKey, type DraftState } from "../composer/draft.ts";
import type { ActiveMention, MentionCandidate } from "../composer/mentions.ts";
import type { PendingAsk } from "../keys/ask.ts";
import { resolveThreadKey } from "../keys/dispatch.ts";
import type { ThreadActionId } from "../keys/threadActions.ts";

export {
  dispatchSheetPaste,
  dispatchThreadModalKey,
  SHEET_SPECS,
  type ModalKeySheetsSlice,
  type ModalKeyUiSlice,
  type PaletteItem,
  type SecretFieldDescriptor,
  type SecretSheetSlice,
  type SheetSpec,
  type ThreadModalKeyContext,
  type ThreadModalKind,
} from "../keys/sheets.ts";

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
  readonly dismissPromptSuggestion?: () => void;
  readonly isEditingQueuedRun?: () => boolean;
  readonly cancelQueuedEdit?: () => void;
  readonly isCurrentThreadRunning: () => boolean;
  readonly isDraftMode: () => boolean;
  readonly pendingAsk?: PendingAsk | null;
  readonly isAskGuarded?: () => boolean;
  readonly wasDraftEmptyWhenAskArrived?: () => boolean;
  readonly hasPendingAttachments?: () => boolean;
  readonly handleAskOption?: (optionIndex: number) => void;
  readonly handleAskSubmitText?: (text: string) => void;
  readonly handleAskSubmitMulti?: () => void;
  readonly handleAskDeclineFeedback?: (text: string) => void;
  readonly runAction: (id: ThreadActionId) => void;
  readonly recallPromptHistory?: (direction: -1 | 1) => boolean;
  readonly resetPromptHistoryNav?: () => void;
  readonly submitText: (text: string, mode?: "auto" | "steer" | "queue") => Promise<boolean | void>;
  readonly submitAndNextThread: () => Promise<void>;
  readonly submitAndNewThread: () => Promise<void>;
  readonly refreshMentions: () => void;
  readonly render: () => void;
}

export function dispatchThreadGlobalKey(key: Key, ctx: ThreadGlobalKeyContext): void {
  const intent = resolveThreadKey(key, {
    draftText: ctx.draft.text,
    hasActiveMention: Boolean(ctx.activeMention && ctx.mentionCandidates.length > 0),
    hasPromptSuggestion: Boolean(ctx.promptSuggestion?.text),
    isEditingQueuedRun: ctx.isEditingQueuedRun?.() ?? false,
    isRunning: ctx.isCurrentThreadRunning(),
    isDraftMode: ctx.isDraftMode(),
    pendingAsk: ctx.pendingAsk ?? null,
    askGuarded: ctx.isAskGuarded?.() ?? false,
    draftEmptyWhenAskArrived: ctx.wasDraftEmptyWhenAskArrived?.() ?? false,
    hasPendingAttachments: ctx.hasPendingAttachments?.() ?? false,
    canRecallHistory: Boolean(ctx.recallPromptHistory),
  });

  switch (intent.kind) {
    case "mention": {
      const n = ctx.mentionCandidates.length;
      if (intent.move === "down" || intent.move === "up") {
        const cur = ctx.getMentionSelectedIdx();
        ctx.setMentionSelectedIdx(
          intent.move === "down" ? (cur + 1) % n : (cur <= 0 ? n : cur) - 1,
        );
        ctx.render();
      } else if (intent.move === "pick") {
        const picked =
          ctx.mentionCandidates[ctx.getMentionSelectedIdx()] ?? ctx.mentionCandidates[0];
        if (picked) ctx.pickMentionCandidate(picked);
      } else {
        ctx.clearMentions();
        ctx.render();
      }
      return;
    }

    case "ask-option":
      ctx.handleAskOption?.(intent.option);
      return;

    case "ask-submit-text":
      ctx.handleAskSubmitText?.(intent.text);
      return;

    case "ask-submit-multi":
      ctx.handleAskSubmitMulti?.();
      return;

    case "ask-decline-feedback":
      ctx.handleAskDeclineFeedback?.(intent.text);
      return;

    case "action":
      ctx.runAction(intent.id);
      return;

    case "accept-suggestion":
      if (ctx.promptSuggestion?.text) {
        ctx.acceptPromptSuggestion(ctx.promptSuggestion.text);
      }
      return;

    case "dismiss-suggestion":
      ctx.dismissPromptSuggestion?.();
      return;

    case "cancel-queued-edit":
      ctx.cancelQueuedEdit?.();
      return;

    case "submit":
      if (intent.mode === "new") void ctx.submitAndNewThread();
      else if (intent.mode === "next") void ctx.submitAndNextThread();
      else if (intent.mode === "steer") void ctx.submitText(ctx.draft.text, "steer");
      else if (intent.mode === "queue") void ctx.submitText(ctx.draft.text, "queue");
      else void ctx.submitText(ctx.draft.text);
      return;

    case "history":
      if (ctx.recallPromptHistory?.(intent.step)) {
        ctx.refreshMentions();
        ctx.render();
        return;
      }
      if (applyDraftKey(ctx.draft, key)) {
        ctx.resetPromptHistoryNav?.();
        ctx.refreshMentions();
        ctx.render();
      }
      return;

    case "edit":
      if (applyDraftKey(ctx.draft, key)) {
        ctx.resetPromptHistoryNav?.();
        ctx.refreshMentions();
        ctx.render();
      }
      return;

    case "none":
      return;
  }
}
