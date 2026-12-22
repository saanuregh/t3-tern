import { describe, expect, test } from "bun:test";

import type { OrchestrationV2ProjectedTurnItem } from "../src/t3/contracts.ts";
import type { TurnItemRenderCallbacks } from "../src/ui/turn/renderTurnItem.tsx";
import { createRenderScheduler, TurnItemRenderCache } from "../src/ui/turn/cache.ts";

function makeRow(id: string, text: string, position: number): OrchestrationV2ProjectedTurnItem {
  return {
    position,
    visibility: "local",
    sourceThreadId: "t1",
    sourceItemId: id,
    item: {
      id,
      threadId: "t1",
      runId: "r1",
      nodeId: "n1",
      ordinal: position + 1,
      type: "assistant_message",
      messageId: `m_${id}`,
      text,
      status: "completed",
      updatedAt: "2026-12-21T10:00:00.000Z",
    },
  };
}

function makeCallbacks(overrides: Partial<TurnItemRenderCallbacks> = {}): TurnItemRenderCallbacks {
  return {
    authorLabel: "Sonnet",
    cwd: "/repo",
    isRemote: false,
    collapsedOverrides: new Map(),
    questionDrafts: new Map(),
    liveCommandOutputs: new Map(),
    pendingRuntimeRequestIds: new Set(),
    onToggleCollapse: () => {},
    onApprovalDecision: () => {},
    onQuestionChange: () => {},
    onQuestionSubmit: () => {},
    onOpenSubagentThread: () => {},
    ...overrides,
  };
}

describe("TurnItemRenderCache and createRenderScheduler", () => {
  test("reuses unchanged turn-item JSX subtrees and invalidates only changed items", () => {
    const cache = new TurnItemRenderCache();
    const row1 = makeRow("i1", "First message", 0);
    const row2 = makeRow("i2", "Streaming ", 1);
    const cb = makeCallbacks();

    const pass1 = cache.renderList([row1, row2], cb, 0);
    expect(pass1.length).toBe(2);
    expect(cache.stats).toEqual({ hits: 0, misses: 2 });

    // Streaming updates only row2; row1 must be an exact reference hit!
    const row2Next = makeRow("i2", "Streaming more tokens", 1);
    const pass2 = cache.renderList([row1, row2Next], cb, 0);
    expect(pass2[0]).toBe(pass1[0]);
    expect(pass2[1]).not.toBe(pass1[1]);
    expect(cache.stats).toEqual({ hits: 1, misses: 3 });

    // Changing assetsVersion invalidates cached nodes cleanly
    const pass3 = cache.renderList([row1, row2Next], cb, 1);
    expect(pass3[0]).not.toBe(pass2[0]);
    expect(cache.stats.misses).toBe(5);
  });

  test("coalesces bursty stream renders to one trailing frame while keeping immediate renders synchronous", async () => {
    let renders = 0;
    const sched = createRenderScheduler(() => {
      renders += 1;
    }, 20);

    // First coalesced call fires immediately (leading edge)
    sched.coalesced();
    expect(renders).toBe(1);

    // Rapid burst within frame window collapses into 1 trailing render
    for (let i = 0; i < 15; i += 1) {
      sched.coalesced();
    }
    expect(renders).toBe(1);

    await new Promise((r) => setTimeout(r, 35));
    expect(renders).toBe(2);

    // Immediate render runs synchronously and cancels any pending coalesced timer
    sched.coalesced();
    sched.immediate();
    expect(renders).toBe(3);

    await new Promise((r) => setTimeout(r, 30));
    expect(renders).toBe(3);
    sched.dispose();
  });
});
