import type {
  OrchestrationV2ProjectedTurnItem,
  RuntimeRequestId,
  TurnItemId,
} from "../../t3/contracts.ts";
import { isRuntimeRequestTurnItemPending } from "../turn/renderTurnItem.tsx";

export const CARD_SWAP_GUARD_MS = 400;

export type PendingAskKind = "approval" | "question" | "plan" | "secret";

export interface PendingAskOption {
  readonly index: number; // 1-based (Ctrl+1..9)
  readonly label: string;
  readonly value?: string;
  readonly tone?: "primary" | "danger";
}

export interface PendingAsk {
  readonly kind: PendingAskKind;
  readonly id: string;
  /** Unmodified T3 runtime request ID (may contain colons like `runtime-request:provider:...`). */
  readonly requestId?: RuntimeRequestId;
  readonly title: string;
  readonly options: readonly PendingAskOption[];
  readonly takesText: boolean;
  readonly multiSelect?: boolean;
  readonly hasSelectedAnswer?: boolean;
  readonly questionId?: string;
  readonly questionIndex?: number;
  readonly questionCount?: number;
  readonly pendingCount: number;
  readonly sourceItemId?: TurnItemId;
  readonly planMarkdown?: string;
  readonly secretItem?: Extract<
    OrchestrationV2ProjectedTurnItem["item"],
    { type: "secret_request" }
  >;
}

export function isCardGuardActive(
  activeCardId: string | null,
  lastCardId: string | null,
  lastChangedAtMs: number,
  nowMs: number,
): boolean {
  if (!activeCardId) return false;
  if (activeCardId !== lastCardId) return true;
  return nowMs - lastChangedAtMs < CARD_SWAP_GUARD_MS;
}

export function derivePendingAsk(input: {
  readonly visibleItems: readonly OrchestrationV2ProjectedTurnItem[];
  readonly pendingRuntimeRequestIds: ReadonlySet<RuntimeRequestId>;
  readonly hasActionableProposedPlan?: boolean;
  readonly questionDrafts?: ReadonlyMap<string, Record<string, string | readonly string[]>>;
  readonly questionStepIndex?: ReadonlyMap<RuntimeRequestId, number>;
  readonly planComments?: ReadonlyMap<TurnItemId, readonly unknown[]>;
  readonly planCommentCount?: number;
  readonly isRunning?: boolean;
}): PendingAsk | null {
  const { visibleItems, pendingRuntimeRequestIds } = input;

  const pendingCards: PendingAsk[] = [];

  for (const row of visibleItems) {
    const { item } = row;
    if (
      item.type === "approval_request" &&
      isRuntimeRequestTurnItemPending(item, pendingRuntimeRequestIds)
    ) {
      pendingCards.push({
        kind: "approval",
        id: item.requestId,
        requestId: item.requestId,
        title: item.summary ?? item.prompt ?? item.command ?? "Approval required",
        options: [
          { index: 1, label: "Allow once", value: "accept", tone: "primary" },
          { index: 2, label: "Allow session", value: "acceptForSession" },
          { index: 3, label: "Deny", value: "decline", tone: "danger" },
        ],
        takesText: false,
        pendingCount: 1,
        sourceItemId: row.sourceItemId,
      });
    } else if (
      item.type === "user_input_request" &&
      isRuntimeRequestTurnItemPending(item, pendingRuntimeRequestIds)
    ) {
      const qs = item.questions;
      const step = Math.max(
        0,
        Math.min(qs.length - 1, input.questionStepIndex?.get(item.requestId) ?? 0),
      );
      const activeQ = qs[step];
      if (activeQ) {
        const opts: PendingAskOption[] = activeQ.options.slice(0, 9).map((opt, idx) => ({
          index: idx + 1,
          label: opt.label,
          value: opt.value ?? opt.label,
          ...(idx === 0 ? { tone: "primary" as const } : {}),
        }));
        const existingVal = input.questionDrafts?.get(item.requestId)?.[activeQ.id];
        const hasSelectedAnswer =
          typeof existingVal === "string"
            ? existingVal.trim().length > 0
            : Array.isArray(existingVal)
              ? existingVal.length > 0
              : false;
        pendingCards.push({
          kind: "question",
          id: `${item.requestId}:${activeQ.id}`,
          requestId: item.requestId,
          title: activeQ.question,
          options: opts,
          takesText: activeQ.allowCustomAnswer !== false || opts.length === 0,
          multiSelect: activeQ.multiSelect === true,
          hasSelectedAnswer,
          questionId: activeQ.id,
          questionIndex: step,
          questionCount: qs.length,
          pendingCount: 1,
          sourceItemId: row.sourceItemId,
        });
      }
    } else if (item.type === "secret_request" && item.secretStatus === "pending") {
      pendingCards.push({
        kind: "secret",
        id: item.id,
        title: item.label,
        options: [
          { index: 1, label: "Enter secret…", value: "open", tone: "primary" },
          { index: 2, label: "Decline", value: "decline", tone: "danger" },
        ],
        takesText: false,
        pendingCount: 1,
        sourceItemId: row.sourceItemId,
        secretItem: item,
      });
    }
  }

  if (pendingCards.length > 0) {
    const first = pendingCards[0]!;
    return { ...first, pendingCount: pendingCards.length };
  }

  // Actionable proposed plan (only when idle & latest plan is actionable)
  if (!input.isRunning && input.hasActionableProposedPlan) {
    for (let i = visibleItems.length - 1; i >= 0; i -= 1) {
      const row = visibleItems[i]!;
      if (row.item.type === "proposed_plan") {
        const commentCount =
          input.planCommentCount ?? input.planComments?.get(row.sourceItemId)?.length ?? 0;
        const options: PendingAskOption[] =
          commentCount > 0
            ? [
                {
                  index: 1,
                  label: `Send ${commentCount} comment${commentCount === 1 ? "" : "s"}`,
                  value: "send-comments",
                  tone: "primary",
                },
                { index: 2, label: "Implement plan", value: "implement" },
              ]
            : [{ index: 1, label: "Implement plan", value: "implement", tone: "primary" }];
        return {
          kind: "plan",
          id: `plan:${row.sourceItemId}`,
          title: "Proposed plan",
          options,
          takesText: false,
          pendingCount: 1,
          sourceItemId: row.sourceItemId,
          planMarkdown: row.item.markdown,
        };
      }
    }
  }

  return null;
}
