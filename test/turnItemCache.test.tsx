import { describe, expect, test } from "bun:test";
import type { Node } from "@stencil-hq/tern";

import type {
  OrchestrationV2ProjectedTurnItem,
  OrchestrationV2ProviderTurn,
  OrchestrationV2Run,
  OrchestrationV2RunAttempt,
  RunId,
  RuntimeRequestId,
} from "../src/t3/contracts.ts";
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

  test("invalidates cached footer on token/timing updates, proposed_plan/question state, command sourceItemId output, and separates file_read groups by runId", () => {
    const cache = new TurnItemRenderCache();
    const row = makeRow("i1", "Final answer", 0);
    const run: OrchestrationV2Run = {
      id: "r1" as RunId,
      ordinal: 1,
      status: "completed",
      startedAt: "2026-12-21T10:00:00.000Z",
      completedAt: "2026-12-21T10:00:02.000Z",
    };
    const attempts: OrchestrationV2RunAttempt[] = [
      { id: "att1" as never, runId: "r1" as RunId, rootNodeId: "n1" as never, status: "completed" },
    ];
    const cb = makeCallbacks({ onCopyText: () => {} });

    const pass1 = cache.renderList([row], cb, 0, { runs: [run], attempts, providerTurns: [] });
    const ptWithUsage: OrchestrationV2ProviderTurn = {
      id: "pt1" as never,
      providerThreadId: "pth1" as never,
      runAttemptId: "att1" as never,
      completedAt: "2026-12-21T10:00:02.000Z",
      tokenUsage: { usedTokens: 4200, updatedAt: "2026-12-21T10:00:02.000Z" },
    };
    const pass2 = cache.renderList([row], cb, 0, {
      runs: [run],
      attempts,
      providerTurns: [ptWithUsage],
    });
    expect(pass2[0]).not.toBe(pass1[0]);
    expect(JSON.stringify((pass2[0] as unknown as Node).toJSON())).toContain("4.2k tok");

    // proposed_plan invalidates when primaryPendingAskId / interactionMode / running changes
    const planRow = {
      position: 0,
      visibility: "local",
      sourceThreadId: "t1",
      sourceItemId: "plan-1",
      item: {
        id: "plan-1",
        threadId: "t1",
        runId: "r1",
        nodeId: "n1",
        ordinal: 1,
        type: "proposed_plan",
        markdown: "1. Do thing",
        status: "completed",
        updatedAt: "2026-12-21T10:00:00.000Z",
      },
    } as unknown as OrchestrationV2ProjectedTurnItem;
    const planPass1 = cache.renderList(
      [planRow],
      makeCallbacks({
        primaryPendingAskId: "plan:plan-1",
        interactionMode: "plan",
        running: false,
        onImplementPlan: () => {},
      }),
      0,
    );
    const planPass2 = cache.renderList(
      [planRow],
      makeCallbacks({
        primaryPendingAskId: null,
        interactionMode: "default",
        running: true,
        onImplementPlan: () => {},
      }),
      0,
    );
    expect(planPass2[0]).not.toBe(planPass1[0]);

    // user_input_request invalidates on questionSteps, q_panel collapse, and composerDraftText
    const reqId = "req-q1" as RuntimeRequestId;
    const qRow = {
      position: 0,
      visibility: "local",
      sourceThreadId: "t1",
      sourceItemId: "q-1",
      item: {
        id: "q-1",
        threadId: "t1",
        runId: "r1",
        nodeId: "n1",
        ordinal: 1,
        type: "user_input_request",
        requestId: reqId,
        status: "waiting",
        questions: [
          {
            id: "a",
            header: "First",
            question: "Q1?",
            options: [{ label: "Yes", description: "" }],
          },
          {
            id: "b",
            header: "Second",
            question: "Q2?",
            options: [{ label: "No", description: "" }],
          },
        ],
        updatedAt: "2026-12-21T10:00:00.000Z",
      },
    } as unknown as OrchestrationV2ProjectedTurnItem;
    const qCollapsed = new Map<string, boolean>();
    const qSteps = new Map<RuntimeRequestId, number>([[reqId, 0]]);
    const qPass1 = cache.renderList(
      [qRow],
      makeCallbacks({
        primaryPendingAskId: `${reqId}:a`,
        pendingRuntimeRequestIds: new Set([reqId]),
        questionSteps: qSteps,
        collapsedOverrides: qCollapsed,
        composerDraftText: "",
      }),
      0,
    );
    qCollapsed.set(`q_panel:${reqId}:a`, true);
    const qPass2 = cache.renderList(
      [qRow],
      makeCallbacks({
        primaryPendingAskId: `${reqId}:a`,
        pendingRuntimeRequestIds: new Set([reqId]),
        questionSteps: qSteps,
        collapsedOverrides: qCollapsed,
        composerDraftText: "",
      }),
      0,
    );
    expect(qPass2[0]).not.toBe(qPass1[0]);

    qSteps.set(reqId, 1);
    const qPass3 = cache.renderList(
      [qRow],
      makeCallbacks({
        primaryPendingAskId: `${reqId}:b`,
        pendingRuntimeRequestIds: new Set([reqId]),
        questionSteps: qSteps,
        collapsedOverrides: qCollapsed,
        composerDraftText: "custom answer",
      }),
      0,
    );
    expect(qPass3[0]).not.toBe(qPass2[0]);
    expect(JSON.stringify((qPass3[0] as unknown as Node).toJSON())).toContain("Q2?");

    // command_execution liveCommandOutputs keyed by row.sourceItemId (distinct from item.id)
    const cmdRow = {
      position: 0,
      visibility: "local",
      sourceThreadId: "t1",
      sourceItemId: "src-cmd-1",
      item: {
        id: "inner-cmd-1",
        threadId: "t1",
        runId: "r1",
        nodeId: "n1",
        ordinal: 1,
        type: "command_execution",
        command: "bun test",
        output: "",
        status: "running",
        updatedAt: "2026-12-21T10:00:00.000Z",
      },
    } as unknown as OrchestrationV2ProjectedTurnItem;
    const cmdOut = new Map<string, string>([["src-cmd-1", "line 1"]]);
    const cmdPass1 = cache.renderList([cmdRow], makeCallbacks({ liveCommandOutputs: cmdOut }), 0);
    cmdOut.set("src-cmd-1", "line 1\nline 2");
    const cmdPass2 = cache.renderList([cmdRow], makeCallbacks({ liveCommandOutputs: cmdOut }), 0);
    expect(cmdPass2[0]).not.toBe(cmdPass1[0]);
    expect(JSON.stringify((cmdPass2[0] as unknown as Node).toJSON())).toContain("line 2");

    // file_read rows across different runIds are not merged, keeping both run footers
    const readRow1 = {
      position: 0,
      visibility: "local",
      sourceThreadId: "t1",
      sourceItemId: "fr-1",
      item: {
        id: "fr-1",
        threadId: "t1",
        runId: "r1",
        nodeId: "n1",
        ordinal: 1,
        type: "file_read",
        fileName: "a.ts",
        status: "completed",
        updatedAt: "2026-12-21T10:00:00.000Z",
      },
    } as unknown as OrchestrationV2ProjectedTurnItem;
    const readRow2 = {
      position: 1,
      visibility: "local",
      sourceThreadId: "t1",
      sourceItemId: "fr-2",
      item: {
        id: "fr-2",
        threadId: "t1",
        runId: "r2",
        nodeId: "n2",
        ordinal: 2,
        type: "file_read",
        fileName: "b.ts",
        status: "completed",
        updatedAt: "2026-12-21T10:01:00.000Z",
      },
    } as unknown as OrchestrationV2ProjectedTurnItem;
    const run2: OrchestrationV2Run = {
      id: "r2" as RunId,
      ordinal: 2,
      status: "completed",
      startedAt: "2026-12-21T10:01:00.000Z",
      completedAt: "2026-12-21T10:01:03.000Z",
    };
    const crossRun = cache.renderList([readRow1, readRow2], makeCallbacks(), 0, {
      runs: [run, run2],
      attempts: [],
      providerTurns: [],
    });
    // read1 + footer1 + read2 + footer2 = 4 nodes
    expect(crossRun).toHaveLength(4);
    expect(JSON.stringify((crossRun[1] as unknown as Node).toJSON())).toContain("omp.turn.usage");
    expect(JSON.stringify((crossRun[3] as unknown as Node).toJSON())).toContain("omp.turn.usage");
  });
});
