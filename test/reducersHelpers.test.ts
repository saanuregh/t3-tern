import { describe, expect, test } from "bun:test";

import type {
  OrchestrationV2ShellSnapshot,
  OrchestrationV2ThreadProjection,
  OrchestrationV2ThreadShell,
  OrchestrationV2TurnItem,
  WorkflowRunsSnapshot,
} from "../src/t3/contracts.ts";
import {
  appendTerminalOutput,
  EMPTY_TERMINAL_OUTPUT,
  htmlRenderFileName,
  htmlRenderFrameHeight,
  projectMonogram,
  resolveModelShortName,
  resolveT3McpToolId,
  sameData,
} from "../src/t3/helpers.ts";
import {
  applyShellStreamEvent,
  applyThreadHistoryPage,
  applyThreadStreamItem,
  applyWorkflowRunsUpdate,
  initialThreadStreamState,
  mergeDeferredHistoryPage,
  mergeShellSnapshotProjects,
  reuseUnchangedThreadShells,
} from "../src/t3/reducers.ts";

function makeBaseProjection(): OrchestrationV2ThreadProjection {
  const thread = {
    id: "t1",
    projectId: "p1",
    providerInstanceId: "inst_claude",
    title: "Test thread",
    modelSelection: { instanceId: "inst_claude", model: "claude-sonnet-4-6" },
    runtimeMode: "auto-accept-edits",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    status: "running",
    createdAt: "2026-12-21T10:00:00.000Z",
    updatedAt: "2026-12-21T10:00:00.000Z",
    archivedAt: null,
    deletedAt: null,
    settledAt: null,
    settledOverride: null,
    snoozedUntil: null,
    pendingRuntimeRequest: null,
    lineage: {},
  } as unknown as OrchestrationV2ThreadShell;

  const msgItem: OrchestrationV2TurnItem = {
    id: "item_1",
    threadId: "t1",
    runId: "run_1",
    nodeId: "node_1",
    ordinal: 10,
    type: "assistant_message",
    messageId: "msg_1",
    text: "",
    textOmitted: true,
    streaming: true,
    status: "running",
    updatedAt: "2026-12-21T10:00:01.000Z",
  };

  return {
    thread,
    updatedAt: "2026-12-21T10:00:01.000Z",
    runs: [{ id: "run_1", ordinal: 1, status: "running" }],
    attempts: [],
    nodes: [],
    subagents: [],
    providerSessions: [],
    providerThreads: [],
    providerTurns: [],
    runtimeRequests: [],
    messages: [
      {
        id: "msg_1",
        role: "assistant",
        text: "Hello ",
        streaming: true,
        updatedAt: "2026-12-21T10:00:01.000Z",
      },
    ],
    plans: [],
    turnItems: [],
    visibleTurnItems: [
      {
        position: 0,
        visibility: "local",
        sourceThreadId: "t1",
        sourceItemId: "item_1",
        item: msgItem,
      },
    ],
    checkpointScopes: [],
    checkpoints: [],
    contextHandoffs: [],
    contextTransfers: [],
  };
}

describe("pure-TS reducers", () => {
  test("restores deduped snapshot bodies, applies streaming text deltas, and prepends history pages", () => {
    const base = makeBaseProjection();
    let state = applyThreadStreamItem(initialThreadStreamState, {
      kind: "snapshot",
      projection: base,
      snapshotSequence: 100,
      hasMoreHistory: true,
      historyCursor: "cur_1",
      latestLocalTurnOrdinal: 10,
      turnItemsOmitLocalVisible: true,
    });

    // Deduped message body restored from projection.messages + local visible items restored into turnItems
    expect(state.historyCursor).toBe("cur_1");
    expect(state.projection?.turnItems.length).toBe(1);
    const firstItem = state.projection?.visibleTurnItems[0]?.item;
    expect(firstItem?.type === "assistant_message" ? firstItem.text : "").toBe("Hello ");

    // Streaming message text delta updates both message and mirrored assistant_message turn item
    state = applyThreadStreamItem(state, {
      kind: "text-delta",
      sequence: 101,
      target: "message",
      id: "msg_1",
      offset: 6,
      chunk: "world!",
      occurredAt: "2026-12-21T10:00:02.000Z",
      mirrorItemId: "item_1",
      done: true,
    });
    const updatedItem = state.projection?.visibleTurnItems[0]?.item;
    expect(updatedItem?.type === "assistant_message" ? updatedItem.text : "").toBe("Hello world!");
    expect(updatedItem?.status).toBe("completed");
    expect(state.sequence).toBe(101);

    // Older history page prepends without duplicating existing items and advances cursor
    const olderItem: OrchestrationV2TurnItem = {
      id: "item_0",
      threadId: "t1",
      runId: "run_0",
      nodeId: "node_0",
      ordinal: 1,
      type: "user_message",
      messageId: "msg_0",
      text: "Earlier prompt",
      status: "completed",
      updatedAt: "2026-12-21T09:59:00.000Z",
    };
    state = applyThreadHistoryPage(state, "cur_1", {
      snapshotSequence: 101,
      items: [
        {
          position: 0,
          visibility: "local",
          sourceThreadId: "t1",
          sourceItemId: "item_0",
          item: olderItem,
        },
        // Duplicate of existing item should be ignored cleanly
        state.projection!.visibleTurnItems[0]!,
      ],
      hasMoreHistory: false,
      nextCursor: null,
    });

    expect(state.historyCursor).toBeNull();
    expect(state.partial).toBeNull();
    expect(state.projection?.visibleTurnItems.map((r) => r.sourceItemId)).toEqual([
      "item_0",
      "item_1",
    ]);
    expect(state.projection?.visibleTurnItems.map((r) => r.position)).toEqual([0, 1]);
  });

  test("applies shell snapshot reuse, enrichment merge, and thread patch/remove deltas", () => {
    const t1 = {
      id: "t1",
      projectId: "p1",
      providerInstanceId: "inst",
      title: "First",
      status: "idle",
      pullRequests: [{ host: "github.com", repository: "a/b", number: 1, url: "https://x" }],
    } as unknown as OrchestrationV2ThreadShell;

    const snap1: OrchestrationV2ShellSnapshot = {
      schemaVersion: 1,
      snapshotSequence: 10,
      projects: [
        { id: "p1", title: "Proj", workspaceRoot: "/repo", repositoryIdentity: { id: "r1" } },
      ],
      threads: [t1],
      archivedThreads: [],
    };

    // Unchanged thread keeps pending PR links & object identity
    const snap2: OrchestrationV2ShellSnapshot = {
      ...snap1,
      snapshotSequence: 11,
      projects: [{ id: "p1", title: "Proj", workspaceRoot: "/repo", repositoryIdentity: null }],
      threads: [{ ...t1, pullRequests: undefined }],
    };
    const merged = mergeShellSnapshotProjects(snap1, reuseUnchangedThreadShells(snap1, snap2));
    expect(merged.threads[0]).toBe(t1);
    expect(merged.projects[0]?.repositoryIdentity).toEqual({ id: "r1" });

    // Patch updates title & sequence
    const patched = applyShellStreamEvent(merged, {
      kind: "thread.patched",
      sequence: 12,
      location: "active",
      threadId: "t1",
      patch: { title: "Renamed" },
    });
    expect(patched.threads[0]?.title).toBe("Renamed");
    expect(patched.snapshotSequence).toBe(12);

    // Removal drops thread
    const removed = applyShellStreamEvent(patched, {
      kind: "thread.removed",
      sequence: 13,
      threadId: "t1",
    });
    expect(removed.threads.length).toBe(0);
  });

  test("merges workflow delta updates and sorts runs newest-first", () => {
    const initial: WorkflowRunsSnapshot = {
      workflows: [{ name: "deploy", triggers: ["manual"] }],
      runs: [
        {
          runId: "r1",
          workflow: "deploy",
          version: 1,
          title: "Older",
          status: "completed",
          startedAt: "2026-12-21T10:00:00.000Z",
        },
      ],
      questions: [],
    };

    const next = applyWorkflowRunsUpdate(initial, {
      _tag: "WorkflowRunsDelta",
      runs: [
        {
          runId: "r2",
          workflow: "deploy",
          version: 1,
          title: "Newer",
          status: "running",
          startedAt: "2026-12-21T11:00:00.000Z",
        },
      ],
      removed: [],
      questions: [
        {
          runId: "r2",
          name: "confirm",
          askedAt: "2026-12-21T11:01:00.000Z",
        },
      ],
      closed: [],
    });

    expect(next.runs.map((r) => r.runId)).toEqual(["r2", "r1"]);
    expect(next.questions.length).toBe(1);
  });

  test("mergeDeferredHistoryPage replaces deferred fold placeholder and sorts by ordinal", () => {
    let st = applyThreadStreamItem(initialThreadStreamState, {
      kind: "snapshot",
      snapshotSequence: 10,
      projection: {
        thread: { id: "th_1" } as never,
        updatedAt: "2026-12-22T04:00:00Z",
        runs: [],
        attempts: [],
        nodes: [],
        subagents: [],
        providerSessions: [],
        providerThreads: [],
        providerTurns: [],
        runtimeRequests: [],
        messages: [],
        plans: [],
        turnItems: [],
        visibleTurnItems: [
          {
            position: 0,
            visibility: "local",
            sourceThreadId: "th_1",
            sourceItemId: "u1",
            item: { id: "u1", type: "user_message", ordinal: 1, status: "completed" } as never,
          },
          {
            position: 1,
            visibility: "local",
            sourceThreadId: "th_1",
            sourceItemId: "dw1",
            item: {
              id: "dw1",
              type: "command_execution",
              ordinal: 2,
              status: "completed",
              deferredWork: { cursor: "cur_1", itemCount: 2 },
            } as never,
          },
          {
            position: 2,
            visibility: "local",
            sourceThreadId: "th_1",
            sourceItemId: "a1",
            item: { id: "a1", type: "assistant_message", ordinal: 5, status: "completed" } as never,
          },
        ],
        checkpointScopes: [],
        checkpoints: [],
        contextHandoffs: [],
        contextTransfers: [],
      },
    });
    st = mergeDeferredHistoryPage(st, "cur_1", {
      snapshotSequence: 10,
      hasMoreHistory: false,
      nextCursor: null,
      items: [
        {
          position: 0,
          visibility: "local",
          sourceThreadId: "th_1",
          sourceItemId: "dw1",
          item: { id: "dw1", type: "command_execution", ordinal: 2, status: "completed" } as never,
        },
        {
          position: 1,
          visibility: "local",
          sourceThreadId: "th_1",
          sourceItemId: "dw2",
          item: { id: "dw2", type: "file_change", ordinal: 3, status: "completed" } as never,
        },
      ],
    });
    expect(st.projection?.visibleTurnItems.map((r) => r.sourceItemId)).toEqual([
      "u1",
      "dw1",
      "dw2",
      "a1",
    ]);
    expect(st.projection?.visibleTurnItems[1]?.item.deferredWork).toBeUndefined();
  });

  test("mergeDeferredHistoryPage clears deferredWork in turnItems and keeps inherited rows before local rows", () => {
    const anchorItem = {
      id: "dw1",
      threadId: "th_1",
      runId: "r1",
      nodeId: "n1",
      type: "command_execution",
      ordinal: 2,
      status: "completed",
      deferredWork: { cursor: "cur_2", itemCount: 2 },
    } as unknown as OrchestrationV2TurnItem;

    let st = applyThreadStreamItem(initialThreadStreamState, {
      kind: "snapshot",
      snapshotSequence: 20,
      projection: {
        thread: { id: "th_1" } as never,
        updatedAt: "2026-12-23T04:00:00Z",
        runs: [],
        attempts: [],
        nodes: [],
        subagents: [],
        providerSessions: [],
        providerThreads: [],
        providerTurns: [],
        runtimeRequests: [],
        messages: [],
        plans: [],
        turnItems: [anchorItem],
        visibleTurnItems: [
          {
            position: 0,
            visibility: "inherited",
            sourceThreadId: "th_parent",
            sourceItemId: "inh_1",
            item: { id: "inh_1", type: "user_message", ordinal: 50, status: "completed" } as never,
          },
          {
            position: 1,
            visibility: "local",
            sourceThreadId: "th_1",
            sourceItemId: "dw1",
            item: anchorItem,
          },
        ],
        checkpointScopes: [],
        checkpoints: [],
        contextHandoffs: [],
        contextTransfers: [],
      },
    });

    st = mergeDeferredHistoryPage(st, "cur_2", {
      snapshotSequence: 20,
      hasMoreHistory: false,
      nextCursor: null,
      items: [
        {
          position: 0,
          visibility: "local",
          sourceThreadId: "th_1",
          sourceItemId: "dw2",
          item: {
            id: "dw2",
            threadId: "th_1",
            runId: "r1",
            nodeId: "n1",
            type: "file_change",
            ordinal: 3,
            status: "completed",
          } as never,
        },
      ],
    });

    // Inherited row stays ahead of local rows even though its ordinal (50) > local ordinals (2, 3)
    expect(st.projection?.visibleTurnItems.map((r) => r.sourceItemId)).toEqual([
      "inh_1",
      "dw1",
      "dw2",
    ]);
    // Anchor item in turnItems also had deferredWork cleared
    const anchorInTurnItems = st.projection?.turnItems.find((i) => i.id === "dw1");
    expect(anchorInTurnItems?.deferredWork).toBeUndefined();

    // Subsequent turn-item.updated does NOT resurrect stale deferredWork
    st = applyThreadStreamItem(st, {
      kind: "event",
      sequence: 21,
      event: {
        type: "turn-item.updated",
        threadId: "th_1",
        occurredAt: "2026-12-23T04:01:00Z",
        payload: {
          id: "dw1",
          threadId: "th_1",
          runId: "r1",
          nodeId: "n1",
          type: "command_execution",
          ordinal: 2,
          status: "completed",
        },
      } as never,
    });
    const refreshed = st.projection?.visibleTurnItems.find((r) => r.sourceItemId === "dw1");
    expect(refreshed?.item.deferredWork).toBeUndefined();
  });

  test("partial timeline retains turn items for compacting runs", () => {
    const base = makeBaseProjection();
    const compactingProj: OrchestrationV2ThreadProjection = {
      ...base,
      runs: [{ id: "run_compact", ordinal: 2, status: "compacting" }],
    };
    let st = applyThreadStreamItem(initialThreadStreamState, {
      kind: "snapshot",
      projection: compactingProj,
      snapshotSequence: 50,
      hasMoreHistory: true,
      historyCursor: "cur_c",
      latestLocalTurnOrdinal: 20,
      turnItemsOmitLocalVisible: true,
    });
    st = applyThreadStreamItem(st, {
      kind: "event",
      sequence: 51,
      event: {
        type: "turn-item.updated",
        threadId: "t1",
        occurredAt: "2026-12-23T05:00:00Z",
        payload: {
          id: "cmp_1",
          threadId: "t1",
          runId: "run_compact",
          nodeId: "node_c",
          ordinal: 5,
          type: "compaction",
          status: "running",
          updatedAt: "2026-12-23T05:00:00Z",
        },
      } as never,
    });
    expect(st.projection?.visibleTurnItems.some((r) => r.sourceItemId === "cmp_1")).toBe(true);
  });
});

describe("pure-TS helpers", () => {
  test("folds ANSI escapes, carriage returns, backspaces, split CRLF, and bounded tails cleanly", () => {
    let term = EMPTY_TERMINAL_OUTPUT;
    term = appendTerminalOutput(term, "\x1b[32mBuilding...\x1b[0m\rDone!  \b\b\nLine 2\r\n");
    expect(term.text).toBe("Done!\nLine 2\n");

    // CRLF split across chunks preserves the line instead of erasing it
    let split = EMPTY_TERMINAL_OUTPUT;
    split = appendTerminalOutput(split, "First line\r");
    expect(split.pendingCarriageReturn).toBe(true);
    split = appendTerminalOutput(split, "\x1b[0m"); // ANSI-only chunk preserves pending CR
    expect(split.pendingCarriageReturn).toBe(true);
    split = appendTerminalOutput(split, "\nSecond line");
    expect(split.pendingCarriageReturn).toBe(false);
    expect(split.text).toBe("First line\nSecond line");

    // Standalone CR across chunks still overwrites current line
    let progress = EMPTY_TERMINAL_OUTPUT;
    progress = appendTerminalOutput(progress, "50%\r");
    progress = appendTerminalOutput(progress, "100%");
    expect(progress.text).toBe("100%");

    const big = Array.from({ length: 750 }, (_, i) => `row-${i}`).join("\n");
    const bounded = appendTerminalOutput(EMPTY_TERMINAL_OUTPUT, big);
    expect(bounded.lines.length).toBe(600);
    expect(bounded.lines[0]).toBe("row-150");
    expect(bounded.lines.at(-1)).toBe("row-749");
  });

  test("computes monograms, model short names, MCP tool IDs, HTML filenames, and structural equality", () => {
    expect(projectMonogram("t3-tern")).toBe("T3");
    expect(projectMonogram("日本語プロジェクト")).toBe("日");
    expect(resolveModelShortName({ name: "Claude Sonnet 4.6" }, "claudeAgent")).toBe("Sonnet 4.6");
    expect(resolveModelShortName({ name: "Gemini 4 Neon" }, "antigravity")).toBe("4 Neon");
    expect(resolveT3McpToolId("mcp__t3-code__html_render")).toBe("html_render");
    expect(resolveT3McpToolId("t3-code.send_to_user")).toBe("send_to_user");
    expect(htmlRenderFileName("Q4 / Revenue: Chart?")).toBe("Q4 Revenue Chart.html");
    expect(
      htmlRenderFrameHeight(
        {
          attachmentId: "a1",
          title: "Chart",
          height: 420,
          heights: [
            [640, 480],
            [1000, 360],
          ],
        },
        728,
      ),
    ).toBe(420);
    expect(sameData({ a: 1, b: [2, { c: 3 }] }, { a: 1, b: [2, { c: 3 }] })).toBe(true);
    expect(sameData({ a: 1 }, { a: 2 })).toBe(false);
  });
});
