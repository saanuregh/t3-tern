/**
 * Memoized turn-item renderer and 60fps frame-coalescing render scheduler.
 * Prevents full-transcript re-renders during fast token streaming and typing on long threads.
 */

import type { JSX } from "@stencil-hq/tern";
import type {
  OrchestrationV2ProjectedTurnItem,
  OrchestrationV2TurnItem,
  RunId,
} from "../../t3/contracts.ts";

import {
  renderProjectedTurnItem,
  type PlanDocComment,
  type TurnItemRenderCallbacks,
} from "./renderTurnItem.tsx";

interface CacheEntry {
  readonly item: OrchestrationV2TurnItem;
  readonly position: number;
  readonly visibility: string;
  readonly collapsed: boolean | undefined;
  readonly liveOutput: string | undefined;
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
  ): JSX.Element[] {
    const compactionRunIds = new Set<RunId>();
    const interruptResultRunIds = new Set<RunId>();
    for (const r of rows) {
      if (r.item.runId) {
        if (r.item.type === "compaction") compactionRunIds.add(r.item.runId);
        else if (r.item.type === "run_interrupt_result") interruptResultRunIds.add(r.item.runId);
      }
    }
    const enrichedCallbacks: TurnItemRenderCallbacks = {
      ...callbacks,
      compactionRunIds,
      interruptResultRunIds,
    };
    const envSig = `${callbacks.authorLabel}\0${callbacks.cwd ?? ""}\0${callbacks.isRemote ? "1" : "0"}\0${callbacks.deferPendingRequestsToDock ? "1" : "0"}`;
    const seenIds = new Set<string>();
    const out: JSX.Element[] = [];

    for (const row of rows) {
      const id = row.sourceItemId;
      seenIds.add(id);

      const item = row.item;
      const collapsedKey = `ti_${id}`;
      const collapsed = callbacks.collapsedOverrides.get(collapsedKey);
      const liveOutput =
        item.type === "command_execution" ? callbacks.liveCommandOutputs?.get(item.id) : undefined;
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
      const rowContextSig =
        item.type === "user_message"
          ? `${item.runId && compactionRunIds.has(item.runId) ? "c" : ""}${item.runId && callbacks.activeRunIds?.has(item.runId) ? "a" : ""}${deferredExpanding}`
          : item.type === "run_interrupt_request"
            ? `${item.runId && interruptResultRunIds.has(item.runId) ? "r" : ""}${deferredExpanding}`
            : deferredExpanding;

      const prev = this.#entries.get(id);
      if (
        prev !== undefined &&
        prev.item === item &&
        prev.position === row.position &&
        prev.visibility === row.visibility &&
        prev.collapsed === collapsed &&
        prev.liveOutput === liveOutput &&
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
        continue;
      }

      this.stats.misses += 1;
      const rendered = renderProjectedTurnItem(row, enrichedCallbacks);
      this.#entries.set(id, {
        item,
        position: row.position,
        visibility: row.visibility,
        collapsed,
        liveOutput,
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
