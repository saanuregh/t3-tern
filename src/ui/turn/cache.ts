/**
 * Memoized turn-item renderer and 60fps frame-coalescing render scheduler.
 * Prevents full-transcript re-renders during fast token streaming and typing on long threads,
 * groups consecutive `file_read` runs into compact `omp.tool.read` cards, and emits native
 * `omp.turn.usage` footers at the end of completed runs.
 */

import type { JSX } from "@stencil-hq/tern";
import { isActiveRunStatus } from "../../t3/backend.ts";
import type {
  OrchestrationV2ProjectedTurnItem,
  OrchestrationV2ProviderTurn,
  OrchestrationV2Run,
  OrchestrationV2RunAttempt,
  OrchestrationV2TurnItem,
  RunId,
} from "../../t3/contracts.ts";

import type { TurnItemDetail } from "./itemDetail.tsx";
import { isFileReadRow, renderReadGroup, type ProjectedFileReadRow } from "./readGroup.tsx";
import {
  isRuntimeRequestTurnItemPending,
  renderProjectedTurnItem,
  type PlanDocComment,
  type TurnItemRenderCallbacks,
} from "./renderTurnItem.tsx";
import { computeTurnUsageFooterMetrics, renderTurnUsageFooter } from "./turnFooter.tsx";

export interface TurnFooterContext {
  readonly runs: readonly OrchestrationV2Run[];
  readonly attempts: readonly OrchestrationV2RunAttempt[];
  readonly providerTurns: readonly OrchestrationV2ProviderTurn[];
}

interface CacheEntry {
  readonly item: OrchestrationV2TurnItem;
  readonly position: number;
  readonly visibility: string;
  readonly collapsed: boolean | undefined;
  readonly liveOutput: string | undefined;
  readonly detail: TurnItemDetail | undefined;
  readonly isPendingReq: boolean;
  readonly qDraft: Readonly<Record<string, string | readonly string[]>> | undefined;
  readonly sDraft: Readonly<Record<string, string>> | undefined;
  readonly planCommentsRef: readonly PlanDocComment[] | undefined;
  readonly rowContextSig: string;
  readonly assetsVersion: number;
  readonly envSig: string;
  readonly node: JSX.Element | null;
}

export interface RenderCacheStats {
  hits: number;
  misses: number;
}

export class TurnItemRenderCache {
  readonly #entries = new Map<string, CacheEntry>();
  readonly stats: RenderCacheStats = { hits: 0, misses: 0 };

  clear(): void {
    this.#entries.clear();
  }

  renderList(
    rows: readonly OrchestrationV2ProjectedTurnItem[],
    callbacks: TurnItemRenderCallbacks,
    assetsVersion: number,
    turnFooterContext?: TurnFooterContext,
  ): JSX.Element[] {
    const compactionRunIds = new Set<RunId>();
    const interruptResultRunIds = new Set<RunId>();
    const lastIndexByRun = new Map<RunId, number>();
    const lastAssistantTextByRun = new Map<RunId, string>();
    const previousRunIdByRun = new Map<RunId, RunId>();
    let lastSeenRunId: RunId | undefined;
    let lastLiveItemId: string | null = null;

    for (let i = 0; i < rows.length; i += 1) {
      const r = rows[i]!;
      const item = r.item;
      if (item.runId) {
        if (lastSeenRunId && lastSeenRunId !== item.runId && !previousRunIdByRun.has(item.runId)) {
          previousRunIdByRun.set(item.runId, lastSeenRunId);
        }
        lastSeenRunId = item.runId;
        lastIndexByRun.set(item.runId, i);
        if (item.type === "compaction") compactionRunIds.add(item.runId);
        else if (item.type === "run_interrupt_result") interruptResultRunIds.add(item.runId);
        else if (item.type === "assistant_message" && item.text.trim().length > 0) {
          lastAssistantTextByRun.set(item.runId, item.text);
        }
      }
      if (
        (item.type === "assistant_message" || item.type === "reasoning") &&
        item.streaming === true
      ) {
        lastLiveItemId = r.sourceItemId;
      }
    }

    const runsById = new Map<RunId, OrchestrationV2Run>();
    if (turnFooterContext) {
      for (const run of turnFooterContext.runs) {
        runsById.set(run.id, run);
      }
    }

    const enrichedCallbacks: TurnItemRenderCallbacks = {
      ...callbacks,
      compactionRunIds,
      interruptResultRunIds,
      lastLiveItemId,
      previousRunIdByRun,
    };
    const envSig = `${callbacks.authorLabel}\0${callbacks.cwd ?? ""}\0${callbacks.isRemote ? "1" : "0"}\0${callbacks.hour12 === undefined ? "" : callbacks.hour12 ? "12" : "24"}\0${callbacks.deferPendingRequestsToDock ? "1" : "0"}\0${callbacks.skin ?? "omp"}\0${callbacks.supportsWebNode === false ? "0" : "1"}\0${callbacks.supportsDocNode ? "1" : "0"}\0${callbacks.supportsJsonNode === false ? "0" : "1"}`;
    const isRunning = callbacks.running ?? (callbacks.activeRunIds?.size ?? 0) > 0;
    const seenIds = new Set<string>();
    const out: JSX.Element[] = [];

    const buildTurnFooterWithSig = (
      rowIndex: number,
      runId: RunId | null | undefined,
    ): { readonly node: JSX.Element; readonly sig: string } | null => {
      if (!turnFooterContext || !runId) return null;
      if (lastIndexByRun.get(runId) !== rowIndex) return null;
      const run = runsById.get(runId);
      if (!run || isActiveRunStatus(run.status)) return null;
      const footerInput = {
        run,
        attempts: turnFooterContext.attempts,
        providerTurns: turnFooterContext.providerTurns,
        replyText: lastAssistantTextByRun.get(runId),
        hour12: callbacks.hour12,
        onCopyReply: callbacks.onCopyText,
      };
      const metrics = computeTurnUsageFooterMetrics(footerInput);
      if (!metrics) return null;
      const node = renderTurnUsageFooter(footerInput);
      if (node === null) return null;
      return { node, sig: metrics.signature };
    };

    const maybePushTurnFooter = (rowIndex: number, runId: RunId | null | undefined) => {
      const footer = buildTurnFooterWithSig(rowIndex, runId);
      if (footer !== null) out.push(footer.node);
    };

    for (let i = 0; i < rows.length;) {
      const row = rows[i]!;

      // Collapse runs of 2+ consecutive file_read items within the same run into one `omp.tool.read` group card
      if (isFileReadRow(row)) {
        const groupRunId = row.item.runId;
        let end = i + 1;
        while (
          end < rows.length &&
          isFileReadRow(rows[end]!) &&
          rows[end]!.item.runId === groupRunId
        ) {
          end += 1;
        }
        if (end - i >= 2) {
          const groupRows = rows.slice(i, end) as ProjectedFileReadRow[];
          const lastIdx = end - 1;
          out.push(renderReadGroup(groupRows, enrichedCallbacks));
          maybePushTurnFooter(lastIdx, rows[lastIdx]!.item.runId);
          i = end;
          continue;
        }
      }

      const id = row.sourceItemId;
      seenIds.add(id);

      const item = row.item;
      const collapsedKey = `ti_${id}`;
      const collapsed = callbacks.collapsedOverrides.get(collapsedKey);
      const liveOutput =
        item.type === "command_execution" ? callbacks.liveCommandOutputs?.get(id) : undefined;
      const detail = callbacks.itemDetails?.get(id);
      const isPendingReq =
        (item.type === "approval_request" || item.type === "user_input_request") &&
        Boolean(callbacks.pendingRuntimeRequestIds?.has(item.requestId));
      const qDraft =
        item.type === "user_input_request"
          ? callbacks.questionDrafts.get(item.requestId)
          : undefined;
      const sDraft =
        item.type === "secret_request" ? callbacks.secretDrafts?.get(item.id) : undefined;
      const planCommentsRef =
        item.type === "proposed_plan" ? callbacks.planComments?.get(id) : undefined;
      const deferredExpanding =
        item.deferredWork?.cursor &&
        callbacks.expandingDeferredCursors?.has(item.deferredWork.cursor)
          ? "e"
          : "";
      const isLastLive = id === lastLiveItemId ? "L" : "";
      const inlineFooterEntry =
        item.type === "assistant_message" ? buildTurnFooterWithSig(i, item.runId) : null;
      const inlineFooter = inlineFooterEntry?.node ?? null;
      const footerSig = inlineFooterEntry?.sig ?? "";
      const prevRunSig =
        item.type === "user_message" && item.runId
          ? (previousRunIdByRun.get(item.runId) ?? "")
          : "";
      let rowContextSig: string;
      if (item.type === "user_message") {
        rowContextSig = `${item.runId && compactionRunIds.has(item.runId) ? "c" : ""}${item.runId && callbacks.activeRunIds?.has(item.runId) ? "a" : ""}${prevRunSig}${deferredExpanding}`;
      } else if (item.type === "run_interrupt_request") {
        rowContextSig = `${item.runId && interruptResultRunIds.has(item.runId) ? "r" : ""}${deferredExpanding}`;
      } else if (item.type === "proposed_plan") {
        const isPrimaryPlan = callbacks.primaryPendingAskId === `plan:${id}` ? "P" : "";
        const planCollapsed = callbacks.collapsedOverrides.get(`plan_collapse:${id}`) ? "1" : "0";
        const planEditText = callbacks.planEdits?.get(id) ?? "";
        rowContextSig = `${isPrimaryPlan}|c:${planCollapsed}|e:${planEditText}|m:${callbacks.interactionMode ?? ""}|r:${isRunning ? "1" : "0"}|${deferredExpanding}`;
      } else if (item.type === "user_input_request") {
        const currentStep =
          item.questions.length > 0
            ? Math.max(
                0,
                Math.min(
                  item.questions.length - 1,
                  callbacks.questionSteps?.get(item.requestId) ?? 0,
                ),
              )
            : 0;
        const activeQuestionId = item.questions[currentStep]?.id;
        const qPanelCollapsed =
          activeQuestionId !== undefined
            ? callbacks.collapsedOverrides.get(`q_panel:${item.requestId}:${activeQuestionId}`)
            : undefined;
        const isPrimaryQ =
          typeof callbacks.primaryPendingAskId === "string" &&
          callbacks.primaryPendingAskId.startsWith(`${item.requestId}:`);
        const isPendingQ = isRuntimeRequestTurnItemPending(
          item,
          callbacks.pendingRuntimeRequestIds,
        );
        const qComposerDraft =
          isPrimaryQ && isPendingQ && !callbacks.deferPendingRequestsToDock
            ? (callbacks.composerDraftText ?? "")
            : "";
        rowContextSig = `s:${currentStep}|c:${qPanelCollapsed === undefined ? "" : qPanelCollapsed ? "1" : "0"}|p:${isPrimaryQ ? "1" : "0"}|d:${qComposerDraft}|${deferredExpanding}`;
      } else if (item.type === "approval_request") {
        const isPrimaryApproval = callbacks.primaryPendingAskId === item.requestId ? "P" : "";
        rowContextSig = `${isPrimaryApproval}|${deferredExpanding}`;
      } else if (item.type === "secret_request") {
        const isPrimarySecret = callbacks.primaryPendingAskId === item.id ? "P" : "";
        rowContextSig = `${isPrimarySecret}|${deferredExpanding}`;
      } else {
        rowContextSig = `${isLastLive}${footerSig}${deferredExpanding}`;
      }

      const prev = this.#entries.get(id);
      if (
        prev !== undefined &&
        prev.item === item &&
        prev.position === row.position &&
        prev.visibility === row.visibility &&
        prev.collapsed === collapsed &&
        prev.liveOutput === liveOutput &&
        prev.detail === detail &&
        prev.isPendingReq === isPendingReq &&
        prev.qDraft === qDraft &&
        prev.sDraft === sDraft &&
        prev.planCommentsRef === planCommentsRef &&
        prev.rowContextSig === rowContextSig &&
        prev.assetsVersion === assetsVersion &&
        prev.envSig === envSig
      ) {
        this.stats.hits += 1;
        if (prev.node !== null) out.push(prev.node);
        if (!inlineFooter) maybePushTurnFooter(i, item.runId);
        i += 1;
        continue;
      }

      this.stats.misses += 1;
      const rendered = renderProjectedTurnItem(
        row,
        inlineFooter ? { ...enrichedCallbacks, turnFooterNode: inlineFooter } : enrichedCallbacks,
      );
      this.#entries.set(id, {
        item,
        position: row.position,
        visibility: row.visibility,
        collapsed,
        liveOutput,
        detail,
        isPendingReq,
        qDraft,
        sDraft,
        planCommentsRef,
        rowContextSig,
        assetsVersion,
        envSig,
        node: rendered,
      });
      if (rendered !== null) out.push(rendered);
      if (!inlineFooter) maybePushTurnFooter(i, item.runId);
      i += 1;
    }

    // Prune entries no longer present in the visible transcript
    if (this.#entries.size > seenIds.size) {
      for (const key of this.#entries.keys()) {
        if (!seenIds.has(key)) this.#entries.delete(key);
      }
    }

    return out;
  }
}

export interface RenderScheduler {
  /** Render immediately and cancel any pending coalesced frame (for user input/clicks). */
  readonly immediate: () => void;
  /** Coalesce bursty stream updates into at most one render per `frameMs` (default 16ms). */
  readonly coalesced: () => void;
  /** Cancel any pending frame timer on shutdown. */
  readonly dispose: () => void;
}

export function createRenderScheduler(renderNow: () => void, frameMs = 16): RenderScheduler {
  let lastRenderAt = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let disposed = false;

  const flush = (): void => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    if (disposed) return;
    lastRenderAt = Date.now();
    renderNow();
  };

  return {
    immediate() {
      flush();
    },
    coalesced() {
      if (disposed) return;
      const elapsed = Date.now() - lastRenderAt;
      if (elapsed >= frameMs) {
        flush();
        return;
      }
      if (timer !== null) return;
      timer = setTimeout(flush, Math.max(1, frameMs - elapsed));
    },
    dispose() {
      disposed = true;
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
    },
  };
}
