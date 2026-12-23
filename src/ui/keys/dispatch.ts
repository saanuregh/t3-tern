import type { Key } from "@stencil-hq/tern";
import type { PendingAsk } from "./ask.ts";
import { matchesChord } from "./chord.ts";
import { THREAD_ACTION_LIST, type ThreadActionId } from "./threadActions.ts";

export interface ResolveThreadKeyState {
  readonly draftText: string;
  readonly hasActiveMention: boolean;
  readonly hasPromptSuggestion: boolean;
  readonly isEditingQueuedRun?: boolean;
  readonly isRunning: boolean;
  readonly isDraftMode: boolean;
  readonly pendingAsk: PendingAsk | null;
  readonly askGuarded: boolean;
  readonly draftEmptyWhenAskArrived: boolean;
  readonly hasPendingAttachments?: boolean;
  readonly canRecallHistory: boolean;
}

export type ThreadKeyIntent =
  | { readonly kind: "mention"; readonly move: "up" | "down" | "pick" | "close" }
  | { readonly kind: "ask-option"; readonly option: number }
  | { readonly kind: "ask-submit-text"; readonly text: string }
  | { readonly kind: "ask-submit-multi" }
  | { readonly kind: "ask-decline-feedback"; readonly text: string }
  | { readonly kind: "action"; readonly id: ThreadActionId }
  | { readonly kind: "accept-suggestion" }
  | { readonly kind: "dismiss-suggestion" }
  | { readonly kind: "cancel-queued-edit" }
  | { readonly kind: "submit"; readonly mode: "auto" | "steer" | "queue" | "next" | "new" }
  | { readonly kind: "history"; readonly step: -1 | 1 }
  | { readonly kind: "edit" }
  | { readonly kind: "none" };

const CHORD_ACTIONS = THREAD_ACTION_LIST.filter((a) => Boolean(a.chord));

export function resolveThreadKey(key: Key, state: ResolveThreadKeyState): ThreadKeyIntent {
  // 1. Caret-anchored mention popup takes priority
  if (state.hasActiveMention) {
    if (key.name === "down") return { kind: "mention", move: "down" };
    if (key.name === "up") return { kind: "mention", move: "up" };
    if (key.name === "tab" || (key.name === "enter" && !key.shift && !key.ctrl && !key.alt)) {
      return { kind: "mention", move: "pick" };
    }
    if (key.name === "escape") return { kind: "mention", move: "close" };
  }

  // 2. Waiting card: Ctrl+1..9 always targets option N on the first pending card
  if (
    state.pendingAsk &&
    key.ctrl &&
    !key.alt &&
    !key.shift &&
    !key.meta &&
    /^[1-9]$/.test(key.name)
  ) {
    if (state.askGuarded) return { kind: "none" };
    const option = Number(key.name);
    if (option >= 1 && option <= state.pendingAsk.options.length) {
      return { kind: "ask-option", option };
    }
    return { kind: "none" };
  }

  // 3. Direct chords from the unified THREAD_ACTIONS catalog
  for (const act of CHORD_ACTIONS) {
    if (act.draftOnly && !state.isDraftMode) continue;
    if (act.threadOnly && state.isDraftMode) continue;
    if (act.chord && matchesChord(key, act.chord)) {
      return { kind: "action", id: act.id };
    }
  }

  // 3b. Escape cancels editing a queued message
  if (
    state.isEditingQueuedRun &&
    key.name === "escape" &&
    !key.shift &&
    !key.ctrl &&
    !key.alt &&
    !key.meta
  ) {
    return { kind: "cancel-queued-edit" };
  }

  // 4. Ghost prompt suggestion: Tab or Right Arrow accepts; Escape dismisses (matching T3 Code)
  if (
    !key.shift &&
    !key.ctrl &&
    !key.alt &&
    !key.meta &&
    state.draftText.length === 0 &&
    !state.isRunning &&
    !state.pendingAsk &&
    !state.hasPendingAttachments &&
    state.hasPromptSuggestion
  ) {
    if (key.name === "tab" || key.name === "right") {
      return { kind: "accept-suggestion" };
    }
    if (key.name === "escape") {
      return { kind: "dismiss-suggestion" };
    }
  }

  // 5. Enter submission family (Shift+Enter falls through to `edit` for newline)
  if (key.name === "enter" && !key.shift && !key.meta) {
    if (key.ctrl && key.alt) return { kind: "submit", mode: "new" };
    if (key.ctrl) {
      return { kind: "submit", mode: state.isRunning ? "steer" : "next" };
    }
    if (key.alt) return { kind: "submit", mode: "queue" };

    // Bare Enter with a pending question:
    // - Digit-only text ("1".."9") picks that option (fallback for AZERTY / macOS Spaces; NEVER approvals!)
    // - Empty Enter on multi-select question submits selected ticks
    // - Free text answers the question ONLY if the draft was empty when the question arrived
    if (state.pendingAsk?.kind === "question") {
      const trimmed = state.draftText.trim();
      if (/^[1-9]$/.test(trimmed)) {
        const option = Number(trimmed);
        if (option >= 1 && option <= state.pendingAsk.options.length) {
          return { kind: "ask-option", option };
        }
      }
      if (
        trimmed.length === 0 &&
        (state.pendingAsk.multiSelect ||
          state.pendingAsk.hasSelectedAnswer ||
          state.hasPendingAttachments)
      ) {
        return { kind: "ask-submit-multi" };
      }
      if (trimmed.length > 0 && state.draftEmptyWhenAskArrived) {
        return { kind: "ask-submit-text", text: trimmed };
      }
    }

    // Bare Enter with a pending approval:
    // Non-digit text typed after the approval arrived declines it with feedback (matching T3 Code).
    // Digit-only text ("1".."9") NEVER approves or declines silently — falls through safely.
    if (state.pendingAsk?.kind === "approval") {
      const trimmed = state.draftText.trim();
      if (trimmed.length > 0 && !/^[1-9]$/.test(trimmed) && state.draftEmptyWhenAskArrived) {
        return { kind: "ask-decline-feedback", text: trimmed };
      }
    }

    return { kind: "submit", mode: "auto" };
  }

  // 6. Prompt history recall on Up/Down
  if (
    (key.name === "up" || key.name === "down") &&
    !key.ctrl &&
    !key.alt &&
    !key.meta &&
    !key.shift &&
    state.canRecallHistory
  ) {
    return { kind: "history", step: key.name === "up" ? -1 : 1 };
  }

  // 7. Everything else goes to draft editing (`applyDraftKey`)
  return { kind: "edit" };
}
