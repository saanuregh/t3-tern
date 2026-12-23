import { describe, expect, test } from "bun:test";
import { Node } from "@stencil-hq/tern";
import type {
  OrchestrationV2ProjectedTurnItem,
  OrchestrationV2ProviderTurn,
  OrchestrationV2Run,
  OrchestrationV2RunAttempt,
  OrchestrationV2TurnItem,
  RunId,
} from "../src/t3/contracts.ts";
import { TurnItemRenderCache } from "../src/ui/turn/cache.ts";
import { summarizeReadFileNames } from "../src/ui/turn/readGroup.tsx";
import {
  renderProjectedTurnItem,
  type TurnItemRenderCallbacks,
} from "../src/ui/turn/renderTurnItem.tsx";
import { renderTurnUsageFooter } from "../src/ui/turn/turnFooter.tsx";

function asNode(el: unknown): Node {
  expect(el).toBeInstanceOf(Node);
  return el as Node;
}

function makeCallbacks(overrides: Partial<TurnItemRenderCallbacks> = {}): TurnItemRenderCallbacks {
  return {
    authorLabel: "Claude",
    cwd: "/work/repo",
    isRemote: false,
    collapsedOverrides: new Map(),
    questionDrafts: new Map(),
    onToggleCollapse: () => {},
    onApprovalDecision: () => {},
    onQuestionChange: () => {},
    onQuestionSubmit: () => {},
    onOpenSubagentThread: () => {},
    onCopyText: () => {},
    onEditUserPrompt: () => {},
    onOpenFile: () => {},
    ...overrides,
  };
}

function makeRow(
  item: Partial<OrchestrationV2TurnItem> & { readonly type: OrchestrationV2TurnItem["type"] },
  id = "item_1",
  position = 0,
): OrchestrationV2ProjectedTurnItem {
  return {
    position,
    visibility: "local",
    sourceThreadId: "thr_1" as never,
    sourceItemId: id as never,
    item: {
      id: id as never,
      threadId: "thr_1" as never,
      runId: "run_1" as never,
      nodeId: null,
      ordinal: position,
      status: "completed",
      updatedAt: "2026-12-23T12:00:00.000Z",
      ...item,
    } as OrchestrationV2TurnItem,
  };
}

describe("Tern omp / tern-acpchat native UI patterns", () => {
  test("canonical omp.tool.* roles, unified +N −M diff stat, omp.run bash box, and grouped grep", () => {
    const editNode = asNode(
      renderProjectedTurnItem(
        makeRow({
          type: "file_change",
          fileName: "src/app.ts",
          operation: "edit",
          additions: 12,
          deletions: 4,
          diffStr: "@@ -1,1 +1,1 @@\n-a\n+b",
        }),
        makeCallbacks(),
      ),
    );
    expect(editNode.toJSON().p?.role).toBe("omp.tool.edit");
    expect(editNode.toJSON().p?.meta).toEqual(["+12 −4"]);

    const writeNode = asNode(
      renderProjectedTurnItem(
        makeRow({
          type: "file_change",
          fileName: "src/new.ts",
          operation: "create",
          newStr: "export const x = 1;",
        }),
        makeCallbacks(),
      ),
    );
    expect(writeNode.toJSON().p?.role).toBe("omp.tool.write");

    const bashNode = asNode(
      renderProjectedTurnItem(
        makeRow({
          type: "command_execution",
          command: "bun test",
          output: "129 pass",
          exitCode: 0,
          status: "completed",
        }),
        makeCallbacks(),
      ),
    );
    const bashJson = JSON.stringify(bashNode.toJSON());
    expect(bashNode.toJSON().p?.role).toBe("omp.tool.bash");
    expect(bashJson).toContain("omp.run");
    expect(bashJson).toContain("omp.tool.bash.output");
    expect(bashJson).toContain("omp.run.foot");

    const grepNode = asNode(
      renderProjectedTurnItem(
        makeRow({
          type: "file_search",
          pattern: "omp.tray",
          results: [
            { fileName: "src/a.ts", line: 10, preview: 'role="omp.tray"' },
            { fileName: "src/a.ts", line: 22, preview: 'role="omp.tray.head"' },
            { fileName: "src/b.ts", line: 5, preview: "omp.tray" },
          ],
        }),
        makeCallbacks(),
      ),
    );
    const grepJson = JSON.stringify(grepNode.toJSON());
    expect(grepNode.toJSON().p?.role).toBe("omp.tool.grep");
    expect(grepNode.toJSON().p?.meta).toEqual(["3 matches · 2 files"]);
    expect(grepJson).toContain("omp.tool.files");
    expect(grepJson).toContain("omp.tool.search.file");
  });

  test("user card renders omp.user.tools hover footer with Copy and Edit actions", () => {
    const userNode = asNode(
      renderProjectedTurnItem(
        makeRow({
          type: "user_message",
          messageId: "m1" as never,
          text: "Refactor the parser",
        }),
        makeCallbacks(),
      ),
    );
    const json = JSON.stringify(userNode.toJSON());
    expect(userNode.toJSON().p?.role).toBe("omp.user");
    expect(userNode.toJSON().p?.tone).toBe("user");
    expect(json).toContain("omp.user.tools");
    expect(json).toContain("omp.user.tool");
    expect(json).toContain("edit-message");
  });

  test("summarizeReadFileNames disambiguates duplicate basenames and groups consecutive file_reads in cache", () => {
    expect(
      summarizeReadFileNames([
        "src/acp/server.ts",
        "src/t3/server.ts",
        "src/cli.tsx",
        "README.md",
        "package.json",
      ]),
    ).toBe("acp/server.ts, t3/server.ts, cli.tsx, 2 more files");

    const cache = new TurnItemRenderCache();
    const rows: OrchestrationV2ProjectedTurnItem[] = [
      makeRow({ type: "file_read", fileName: "src/a.ts", startLine: 1 }, "r1", 0),
      makeRow({ type: "file_read", fileName: "src/b.ts", startLine: 10 }, "r2", 1),
      makeRow({ type: "file_read", fileName: "src/c.ts" }, "r3", 2),
      makeRow(
        { type: "assistant_message", messageId: "m1" as never, text: "Done reading." },
        "a1",
        3,
      ),
    ];

    const runs: OrchestrationV2Run[] = [
      {
        id: "run_1" as RunId,
        ordinal: 1,
        status: "completed",
        startedAt: "2026-12-23T12:00:00.000Z",
        completedAt: "2026-12-23T12:00:04.500Z",
      },
    ];
    const attempts: OrchestrationV2RunAttempt[] = [
      {
        id: "att_1" as never,
        runId: "run_1" as RunId,
        rootNodeId: "n1" as never,
        status: "completed",
      },
    ];
    const providerTurns: OrchestrationV2ProviderTurn[] = [
      {
        id: "pt_1" as never,
        providerThreadId: "pth_1" as never,
        runAttemptId: "att_1" as never,
        completedAt: "2026-12-23T12:00:04.500Z",
        tokenUsage: {
          usedTokens: 5_400,
          inputTokens: 4_000,
          outputTokens: 1_400,
          updatedAt: "2026-12-23T12:00:04.500Z",
        },
      },
    ];

    const rendered = cache.renderList(rows, makeCallbacks(), 1, {
      runs,
      attempts,
      providerTurns,
    });
    // 3 consecutive reads collapsed into 1 read group + 1 assistant reply (with embedded omp.turn.usage footer) = 2
    expect(rendered).toHaveLength(2);
    const groupJson = JSON.stringify(asNode(rendered[0]).toJSON());
    expect(groupJson).toContain("omp.tool.read");
    expect(groupJson).toContain("3 files");
    expect(groupJson).toContain("a.ts, b.ts, c.ts");

    const replyJson = JSON.stringify(asNode(rendered[1]).toJSON());
    expect(replyJson).toContain("omp.assistant");
    expect(replyJson).toContain("omp.turn.usage");
    expect(replyJson).toContain("omp.turn.copy");
    expect(replyJson).toContain("4.5s");
    expect(replyJson).toContain("5.4k tok");
  });

  test("renderTurnUsageFooter returns null when no timing, tokens, or reply text exist", () => {
    const empty = renderTurnUsageFooter({
      run: { id: "run_x" as RunId, ordinal: 1, status: "completed" },
      attempts: [],
      providerTurns: [],
    });
    expect(empty).toBeNull();
  });
});
