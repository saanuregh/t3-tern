import { describe, expect, test } from "bun:test";
import { Node, plain, type JSX } from "@stencil-hq/tern";
import type { OrchestrationV2ProjectedTurnItem } from "../src/t3/contracts.ts";

import { renderBranchAndPrSheet, renderRemoteFileSheet } from "../src/ui/overlays/modals.tsx";
import {
  extractMarkdownLocalMedia,
  extractPlanDocItemId,
  extractThreadIdFromLink,
  formatPlanCommentsPrompt,
  renderProjectedTurnItem,
  type TurnItemRenderCallbacks,
} from "../src/ui/turn/renderTurnItem.tsx";
import { summarizeReadFileNames } from "../src/ui/turn/readGroup.tsx";
import { parseStacktrace } from "../src/ui/turn/stacktrace.ts";
import { formatDurationShort } from "../src/ui/turn/turnFooter.tsx";
import { resolvePathAgainstCwd, toFileHref } from "../src/ui/tern/ternBlocks.ts";

function asNode(el: JSX.Element | null): Node {
  expect(el).toBeInstanceOf(Node);
  return el as unknown as Node;
}

function makeCallbacks(overrides: Partial<TurnItemRenderCallbacks> = {}): TurnItemRenderCallbacks {
  return {
    authorLabel: "claude-opus-4-6",
    collapsedOverrides: new Map(),
    questionDrafts: new Map(),
    onToggleCollapse: () => {},
    onApprovalDecision: () => {},
    onQuestionChange: () => {},
    onQuestionSubmit: () => {},
    onOpenSubagentThread: () => {},
    ...overrides,
  };
}

function makeRow(item: Record<string, unknown>): OrchestrationV2ProjectedTurnItem {
  return {
    position: 0,
    sourceItemId: "item-1",
    visibility: "local",
    item: {
      id: "item-1",
      threadId: "thread-1",
      runId: "run-1",
      attemptId: null,
      ordinal: 1,
      status: "completed",
      startedAt: new Date("2026-12-21T12:00:00Z"),
      completedAt: new Date("2026-12-21T12:00:02Z"),
      updatedAt: new Date("2026-12-21T12:00:02Z"),
      ...item,
    },
  } as unknown as OrchestrationV2ProjectedTurnItem;
}

describe("renderProjectedTurnItem", () => {
  test("renders user and assistant messages using Tern's built-in omp chat roles by default", () => {
    const userNode = asNode(
      renderProjectedTurnItem(
        makeRow({
          type: "user_message",
          messageId: "m1",
          createdBy: "user",
          creationSource: "web",
          inputIntent: "message",
          text: "Build a Tern UI",
          attachments: [],
        }),
        makeCallbacks(),
      ),
    );
    const userJson = userNode.toJSON();
    expect(userJson.k).toBe("card");
    expect(userJson.p?.role).toBe("omp.user");
    expect(userJson.p?.chatPart).toBe("prompt");
    expect(plain(userNode)).toContain("Build a Tern UI");

    const assistantNode = asNode(
      renderProjectedTurnItem(
        makeRow({
          type: "assistant_message",
          messageId: "m2",
          text: "Ready to ship.",
          streaming: true,
        }),
        makeCallbacks(),
      ),
    );
    const assistantJson = assistantNode.toJSON();
    expect(assistantJson.k).toBe("col");
    expect(assistantJson.p?.role).toBe("omp.assistant");
    expect(assistantJson.p?.chatPart).toBe("reply");

    const msgNode = asNode(
      renderProjectedTurnItem(
        makeRow({
          type: "assistant_message",
          messageId: "m3",
          text: "Compact message skin.",
          streaming: false,
        }),
        makeCallbacks({ skin: "message" }),
      ),
    );
    expect(msgNode.toJSON().k).toBe("message");
  });

  test("renders approval_request as interactive ask tool node", () => {
    const decisions: string[] = [];
    const node = asNode(
      renderProjectedTurnItem(
        makeRow({
          type: "approval_request",
          status: "pending",
          requestId: "req-1",
          requestKind: "command",
          prompt: "rm -rf dist",
          reason: "Clean build output",
        }),
        makeCallbacks({
          primaryPendingAskId: "req-1",
          onApprovalDecision: (_id, decision) => decisions.push(decision),
        }),
      ),
    );
    const json = node.toJSON();
    expect(json.k).toBe("tool");
    expect(json.p?.status).toBe("ask");
    expect(json.p?.confirm).toBe("card");
    const serialized = JSON.stringify(json);
    expect(serialized).toContain("Allow once");
    expect(serialized).toContain("Allow session");
    expect(serialized).toContain("Deny");
    void node.handlers?.onAction?.allow?.({} as never);
    void node.handlers?.onAction?.always?.({} as never);
    void node.handlers?.onAction?.deny?.({} as never);
    expect(decisions).toEqual(["accept", "acceptForSession", "decline"]);

    const resolvedNode = asNode(
      renderProjectedTurnItem(
        makeRow({
          type: "approval_request",
          status: "completed",
          requestId: "req-1",
          requestKind: "command",
          command: "bun run check",
          decision: "accept",
        }),
        makeCallbacks(),
      ),
    );
    expect(resolvedNode.toJSON().p?.approved).toBe("once");
  });

  test("renders file_change with native diff body", () => {
    const node = asNode(
      renderProjectedTurnItem(
        makeRow({
          type: "file_change",
          fileName: "src/app.ts",
          operation: "edit",
          additions: 3,
          deletions: 1,
          diffStr: "@@ -1 +1 @@\n-old\n+new\n",
        }),
        makeCallbacks(),
      ),
    );
    const json = node.toJSON();
    expect(json.k).toBe("tool");
    expect(json.p?.target).toBe("src/app.ts");
    expect(json.c?.[0]?.k).toBe("diff");

    const opened: Array<{ path: string; placement?: string }> = [];
    const interactiveNode = asNode(
      renderProjectedTurnItem(
        makeRow({
          type: "file_change",
          fileName: "src/app.ts",
          operation: "edit",
        }),
        makeCallbacks({
          cwd: "/repo",
          onOpenFile: (path, opts) => opened.push({ path, placement: opts?.placement }),
        }),
      ),
    );
    const iJson = interactiveNode.toJSON();
    expect(iJson.p?.href).toBe("file:///repo/src/app.ts");
    expect(Array.isArray(iJson.p?.tools)).toBe(true);
    void interactiveNode.handlers?.onAction?.["open-file"]?.({} as never);
    void interactiveNode.handlers?.onAction?.["preview-file"]?.({} as never);
    expect(opened).toEqual([
      { path: "src/app.ts", placement: "default" },
      { path: "src/app.ts", placement: "preview" },
    ]);

    expect(resolvePathAgainstCwd("src/a.ts", "/repo")).toBe("/repo/src/a.ts");
    expect(toFileHref("src/a.ts", "/repo", 42)).toBe("file:///repo/src/a.ts#L42");

    const mediaNode = asNode(
      renderProjectedTurnItem(
        makeRow({
          type: "file_change",
          fileName: "assets/preview.png",
          operation: "create",
        }),
        makeCallbacks(),
      ),
    );
    expect(mediaNode.toJSON().c?.[0]?.k).toBe("media");

    const imgUserNode = asNode(
      renderProjectedTurnItem(
        makeRow({
          type: "user_message",
          messageId: "m-img",
          text: "See screenshot",
          attachments: [
            {
              type: "image",
              id: "att-1",
              name: "shot.png",
              mimeType: "image/png",
              sizeBytes: 1234,
            },
          ],
        }),
        makeCallbacks({ attachmentBlobs: new Map([["att-1", "blob_sha256"]]) }),
      ),
    );
    expect(JSON.stringify(imgUserNode.toJSON())).toContain('"k":"image"');
    expect(JSON.stringify(imgUserNode.toJSON())).toContain('"blob":"blob_sha256"');
  });

  test("renders user_input_request as T3-style vertical option panel for pending and waiting statuses", () => {
    for (const status of ["pending", "waiting"] as const) {
      const node = asNode(
        renderProjectedTurnItem(
          makeRow({
            type: "user_input_request",
            status,
            requestId: "req-q1",
            questions: [
              {
                id: "runtime",
                header: "Runtime",
                question: "Pick a runtime",
                options: [
                  { label: "Bun", description: "Fast TS runtime" },
                  { label: "Node", description: "Standard runtime" },
                ],
              },
            ],
          }),
          makeCallbacks(),
        ),
      );
      const json = node.toJSON();
      const serialized = JSON.stringify(json);
      expect(json.k).toBe("col");
      expect(json.p?.role).toBe("t3.q.panel");
      expect(serialized).toContain("Pick a runtime");
      expect(serialized).toContain("Fast TS runtime");
      expect(serialized).toContain("t3.q.radio");
      expect(serialized).toContain('"k":"kbd"');
      expect(serialized).not.toContain('"k":"input"');
    }

    const resolvedNode = asNode(
      renderProjectedTurnItem(
        makeRow({
          type: "user_input_request",
          status: "completed",
          requestId: "runtime-request:provider:claudeAgent:resolved",
          questions: [
            {
              id: "runtime",
              header: "Runtime",
              question: "Pick a runtime",
              options: [{ label: "Bun", description: "Fast TS runtime" }],
            },
          ],
          answers: { runtime: "Bun" },
        }),
        makeCallbacks(),
      ),
    );
    const resolvedJson = resolvedNode.toJSON();
    expect(resolvedJson.k).toBe("tool");
    expect(JSON.stringify(resolvedJson)).toContain('"k":"kv"');
    expect(JSON.stringify(resolvedJson)).toContain("Bun");

    const multiNode = asNode(
      renderProjectedTurnItem(
        makeRow({
          type: "user_input_request",
          status: "waiting",
          requestId: "req-q2",
          questions: [
            {
              id: "q1",
              header: "First",
              question: "Pick one",
              multiSelect: true,
              options: [{ label: "A", description: "" }],
            },
            {
              id: "q2",
              header: "Second",
              question: "Pick two",
              options: [{ label: "B", description: "" }],
            },
          ],
        }),
        makeCallbacks(),
      ),
    );
    const multiSerialized = JSON.stringify(multiNode.toJSON());
    expect(multiNode.toJSON().p?.role).toBe("t3.q.panel");
    expect(multiSerialized).toContain("1/2");
    expect(multiSerialized).toContain("t3.q.check");

    // When deferred to composer dock, transcript omits the pending request
    const deferred = renderProjectedTurnItem(
      makeRow({
        type: "user_input_request",
        status: "waiting",
        requestId: "req-q1",
        questions: [
          {
            id: "runtime",
            header: "Runtime",
            question: "Pick a runtime",
            options: [{ label: "Bun", description: "Fast TS runtime" }],
          },
        ],
      }),
      makeCallbacks({ deferPendingRequestsToDock: true }),
    );
    expect(deferred).toBeNull();
  });

  test("renders approval_request with waiting status as interactive ask card", () => {
    const node = asNode(
      renderProjectedTurnItem(
        makeRow({
          type: "approval_request",
          status: "waiting",
          requestId: "req-a2",
          requestKind: "command",
          prompt: "git push",
        }),
        makeCallbacks(),
      ),
    );
    expect(node.toJSON().k).toBe("tool");
    expect(node.toJSON().p?.status).toBe("ask");
    expect(node.toJSON().p?.confirm).toBe("card");
  });

  test("extracts conversation:// and t3:// thread links and attaches tool duration", () => {
    expect(String(extractThreadIdFromLink("conversation://abc-123"))).toBe("abc-123");
    expect(String(extractThreadIdFromLink("t3://thread/xyz-999"))).toBe("xyz-999");

    const timedNode = asNode(
      renderProjectedTurnItem(
        makeRow({
          type: "command_execution",
          status: "completed",
          input: "echo hi",
          startedAt: "2026-12-21T10:00:00.000Z",
          completedAt: "2026-12-21T10:00:02.500Z",
        }),
        makeCallbacks(),
      ),
    );
    expect(timedNode.toJSON().p?.took).toBe(2500);
  });

  test("renders secret_request (pending masked card + resolved inline), handoff, fork, and notification", () => {
    const secretNode = asNode(
      renderProjectedTurnItem(
        makeRow({
          id: "ti-secret-1",
          type: "secret_request",
          label: "Sudo password",
          reason: "Install system package",
          secretStatus: "pending",
        }),
        makeCallbacks({
          primaryPendingAskId: "ti-secret-1",
          secretDrafts: new Map([["ti-secret-1", { __single__: "hunter2" }]]),
        }),
      ),
    );
    const sJson = secretNode.toJSON();
    expect(sJson.k).toBe("tool");
    expect(sJson.p?.status).toBe("ask");
    expect(sJson.p?.confirm).toBe("card");
    // Secret ask tool must NEVER embed an inline <input> (typing would leak into composer draft)
    expect(JSON.stringify(sJson)).not.toContain('"k":"input"');
    expect(JSON.stringify(sJson)).toContain("Enter secret");

    // Handoff, link, and feedback pending requests render as native confirm="strip" ask tools
    const handoffReq = asNode(
      renderProjectedTurnItem(
        makeRow({
          id: "ti-ho-1",
          type: "handoff_request",
          handoffStatus: "pending",
          environmentId: "env_mac",
          label: "laptop-dev",
        }),
        makeCallbacks({ onHandoffDecision: () => {} }),
      ),
    );
    expect(handoffReq.toJSON().p?.status).toBe("ask");
    expect(handoffReq.toJSON().p?.confirm).toBe("strip");

    const linkReq = asNode(
      renderProjectedTurnItem(
        makeRow({
          id: "ti-lk-1",
          type: "link_request",
          linkStatus: "pending",
          environmentId: "env_mac",
          label: "laptop-dev",
        }),
        makeCallbacks({ onLinkDecision: () => {} }),
      ),
    );
    expect(linkReq.toJSON().p?.status).toBe("ask");
    expect(linkReq.toJSON().p?.confirm).toBe("strip");

    const fbReq = asNode(
      renderProjectedTurnItem(
        makeRow({
          id: "ti-fb-1",
          type: "feedback_request",
          feedbackStatus: "pending",
          preview: { subject: "Mux reconnect trace" },
        }),
        makeCallbacks({ onAnswerFeedbackRequest: () => {} }),
      ),
    );
    expect(fbReq.toJSON().p?.status).toBe("ask");
    expect(fbReq.toJSON().p?.confirm).toBe("strip");

    const resolvedSecret = asNode(
      renderProjectedTurnItem(
        makeRow({
          id: "ti-secret-2",
          type: "secret_request",
          label: "API token",
          reason: "Call API",
          secretStatus: "saved",
        }),
        makeCallbacks(),
      ),
    );
    expect(resolvedSecret.toJSON().k).toBe("tool");
    expect(resolvedSecret.toJSON().p?.status).toBe("done");

    const handoffNode = asNode(
      renderProjectedTurnItem(
        makeRow({
          type: "handoff",
          contextHandoffId: "h1",
          fromProviderThreadIds: [],
          toProviderThreadId: "pt2",
          fromProviderInstanceIds: [],
          toProviderInstanceId: "claudeAgent",
          toModel: "claude-opus-4-7",
          strategy: "full_thread_summary",
          summary: "Continued work",
        }),
        makeCallbacks(),
      ),
    );
    expect(handoffNode.toJSON().k).toBe("rule");

    const notifNode = asNode(
      renderProjectedTurnItem(
        makeRow({
          type: "notification",
          source: { kind: "subagent", childThreadId: "child-9" },
          outcome: "completed",
          summary: "Reviewer finished",
        }),
        makeCallbacks(),
      ),
    );
    expect(notifNode.toJSON().k).toBe("tool");
    expect(notifNode.toJSON().p?.title).toBe("Subagent update");
  });

  test("renders html_render and mcpApp as live Tern web nodes, send_to_user as prose, and tool output images inline", () => {
    const htmlNode = asNode(
      renderProjectedTurnItem(
        makeRow({
          type: "dynamic_tool",
          toolName: "mcp__t3-code__html_render",
          output: {
            htmlRender: {
              attachmentId: "att-chart-1",
              title: "Latency Trend",
              height: 420,
            },
          },
        }),
        makeCallbacks({
          supportsWebNode: true,
          assetUrls: new Map([
            ["html:att-chart-1", "http://127.0.0.1:3774/api/assets/tok/chart.html"],
          ]),
        }),
      ),
    );
    expect(JSON.stringify(htmlNode.toJSON())).toContain('"k":"web"');
    expect(JSON.stringify(htmlNode.toJSON())).toContain("Latency Trend");
    expect(JSON.stringify(htmlNode.toJSON())).toContain('"h":420');

    const tallHtmlNode = asNode(
      renderProjectedTurnItem(
        makeRow({
          type: "dynamic_tool",
          toolName: "mcp__t3-code__html_render",
          output: {
            htmlRender: {
              attachmentId: "att-tall-1",
              title: "Composer Mocks",
              height: 1820,
            },
          },
        }),
        makeCallbacks({
          supportsWebNode: true,
          assetUrls: new Map([
            ["html:att-tall-1", "http://127.0.0.1:3774/api/assets/tok/mocks.html"],
          ]),
        }),
      ),
    );
    expect(JSON.stringify(tallHtmlNode.toJSON())).toContain('"k":"web"');
    expect(JSON.stringify(tallHtmlNode.toJSON())).toContain('"h":"55vh"');

    const mcpAppNode = asNode(
      renderProjectedTurnItem(
        makeRow({
          type: "dynamic_tool",
          toolName: "weather.get_weather",
          output: {
            t3McpApp: {
              attachmentId: "att-app-1",
              server: "weather",
              tool: "get_weather",
              resourceUri: "ui://weather/card",
              height: 360,
            },
          },
        }),
        makeCallbacks({
          supportsWebNode: true,
          assetUrls: new Map([["mcp:att-app-1", "http://127.0.0.1:3774/api/assets/tok/app.html"]]),
        }),
      ),
    );
    expect(JSON.stringify(mcpAppNode.toJSON())).toContain('"k":"web"');
    expect(JSON.stringify(mcpAppNode.toJSON())).toContain("weather · get_weather");

    const sentNode = asNode(
      renderProjectedTurnItem(
        makeRow({
          type: "dynamic_tool",
          toolName: "mcp__t3-code__send_to_user",
          output: { sentMessage: "Deploying step 2 now." },
        }),
        makeCallbacks(),
      ),
    );
    expect(sentNode.toJSON().p?.role).toBe("omp.assistant");
    expect(plain(sentNode)).toContain("Deploying step 2 now.");

    const imgToolNode = asNode(
      renderProjectedTurnItem(
        makeRow({
          id: "tool-shot-1",
          type: "dynamic_tool",
          toolName: "mcp__t3-code__preview_screenshot",
          output: { content: [{ type: "image", mimeType: "image/png" }] },
        }),
        makeCallbacks({
          attachmentBlobs: new Map([["toolimg:tool-shot-1:0", "blob_shot_123"]]),
        }),
      ),
    );
    expect(imgToolNode.toJSON().p?.title).toBe("Preview screenshot");
    expect(JSON.stringify(imgToolNode.toJSON())).toContain('"blob":"blob_shot_123"');

    const embeds = extractMarkdownLocalMedia(
      "Here is the shot:\n![Preview](/tmp/out.png)\n```md\n![Ignore](/tmp/ignored.png)\n```\n![Remote](https://example.com/a.png)\n![Clip](/tmp/demo.mp4)",
      "/repo",
    );
    expect(embeds.map((e) => [e.kind, e.resolvedPath])).toEqual([
      ["image", "/tmp/out.png"],
      ["media", "/tmp/demo.mp4"],
    ]);

    let implemented = false;
    const planNode = asNode(
      renderProjectedTurnItem(
        makeRow({
          type: "proposed_plan",
          markdown: "## Plan\n1. Ship it",
        }),
        makeCallbacks({
          onImplementPlan: () => {
            implemented = true;
          },
        }),
      ),
    );
    expect(JSON.stringify(planNode.toJSON())).toContain("Implement plan");
    expect(implemented).toBe(false);

    const failedCmd = asNode(
      renderProjectedTurnItem(
        makeRow({
          type: "command_execution",
          status: "completed",
          input: "npm test",
          exitCode: 1,
          output: "FAIL",
        }),
        makeCallbacks(),
      ),
    );
    expect(failedCmd.toJSON().p?.status).toBe("error");
  });

  test("renders proposed_plan with native doc node, interactive json tools, checkpoint actions, and parsed stacktraces", () => {
    // 1. Proposed plan with doc margin comments
    const comments = [{ id: "pc_1", quote: "1. Ship it", at: 8, note: "Add rollback step first" }];
    let sentCount = 0;
    const docPlan = asNode(
      renderProjectedTurnItem(
        makeRow({
          type: "proposed_plan",
          markdown: "## Plan\n1. Ship it",
        }),
        makeCallbacks({
          supportsDocNode: true,
          planComments: new Map([["item-1", comments]]),
          onImplementPlan: () => {},
          onSendPlanComments: (_id, _md, list) => {
            sentCount = list.length;
          },
        }),
      ),
    );
    const planJson = JSON.stringify(docPlan.toJSON());
    expect(planJson).toContain('"k":"doc"');
    expect(planJson).toContain("Add rollback step first");
    expect(planJson).toContain("Send 1 comment");
    expect(extractPlanDocItemId("root.ti_abc123.pc.plan_doc")).toBe("abc123");
    expect(formatPlanCommentsPrompt(comments)).toContain('On "1. Ship it"');
    expect(sentCount).toBe(0);

    // 2. Dynamic tool object payloads render as interactive <json open={1}>
    const jsonTool = asNode(
      renderProjectedTurnItem(
        makeRow({
          type: "dynamic_tool",
          toolName: "custom_query",
          input: { table: "users", limit: 10 },
          output: { rows: [{ id: 1 }] },
        }),
        makeCallbacks({ supportsJsonNode: true }),
      ),
    );
    expect(JSON.stringify(jsonTool.toJSON())).toContain('"k":"json"');

    // 3. Actionable checkpoint <rule variant="line"> (omits "0 files" & Diff when empty)
    const cpTabs: string[] = [];
    const cpNode = asNode(
      renderProjectedTurnItem(
        makeRow({
          type: "checkpoint",
          files: [{ path: "src/app.ts" }],
        }),
        makeCallbacks({
          onOpenCheckpointDiffs: (tab) => cpTabs.push(tab),
        }),
      ),
    );
    const cpJson = JSON.stringify(cpNode.toJSON());
    expect(cpJson).toContain('"variant":"line"');
    expect(cpJson).toContain("1 file");
    expect(cpJson).toContain("Diff");
    expect(cpJson).toContain("Restore");
    expect(cpTabs).toEqual([]);

    const emptyCpNode = asNode(
      renderProjectedTurnItem(
        makeRow({
          type: "checkpoint",
          files: [],
        }),
        makeCallbacks({
          onOpenCheckpointDiffs: (tab) => cpTabs.push(tab),
        }),
      ),
    );
    const emptyCpJson = JSON.stringify(emptyCpNode.toJSON());
    expect(emptyCpJson).not.toContain("0 files");
    expect(emptyCpJson).not.toContain("Diff");
    expect(emptyCpJson).toContain("Restore");

    // 3b. Compaction item: native `omp.compaction` section (live spinner vs completed token delta)
    const liveComp = asNode(
      renderProjectedTurnItem(
        makeRow({
          type: "compaction",
          status: "running",
        }),
        makeCallbacks(),
      ),
    );
    expect(liveComp.toJSON().k).toBe("section");
    expect(liveComp.toJSON().p?.role).toBe("omp.compaction");
    expect(JSON.stringify(liveComp.toJSON())).toContain("Compacting context…");

    const doneComp = asNode(
      renderProjectedTurnItem(
        makeRow({
          type: "compaction",
          status: "completed",
          beforeTokenCount: 148_000,
          afterTokenCount: 34_000,
          summary: "Kept API compatibility.",
        }),
        makeCallbacks(),
      ),
    );
    const doneCompJson = JSON.stringify(doneComp.toJSON());
    expect(doneComp.toJSON().k).toBe("section");
    expect(doneComp.toJSON().p?.role).toBe("omp.compaction");
    expect(doneCompJson).toContain("Context compacted");
    expect(doneCompJson).toContain("148k → 34k");
    expect(doneCompJson).toContain("Kept API compatibility.");

    // 3c. /compact & idleCompaction user_message renders as compaction marker & suppresses duplicates
    const autoComp = asNode(
      renderProjectedTurnItem(
        makeRow({
          type: "user_message",
          messageId: "m_comp",
          runId: "run_c",
          text: "/compact",
          idleCompaction: "beforeCacheExpires",
        }),
        makeCallbacks(),
      ),
    );
    expect(autoComp.toJSON().k).toBe("rule");
    expect(JSON.stringify(autoComp.toJSON())).toContain("Auto-compacted before cache expiry");
    expect(
      renderProjectedTurnItem(
        makeRow({
          type: "user_message",
          messageId: "m_comp2",
          runId: "run_c",
          text: "/compact",
        }),
        makeCallbacks({ compactionRunIds: new Set(["run_c" as never]) }),
      ),
    ).toBeNull();

    // 3d. handoff (live + completed), system_notice, interrupt dedupe, and file_read
    const liveHandoff = asNode(
      renderProjectedTurnItem(
        makeRow({
          type: "handoff",
          status: "running",
          title: "Recovered context",
          toModel: "claude-opus-5-5",
          toProviderInstanceId: "claude_main",
        }),
        makeCallbacks(),
      ),
    );
    expect(liveHandoff.toJSON().k).toBe("tool");
    expect(liveHandoff.toJSON().p?.title).toBe("Recovering context…");

    const noticeNode = asNode(
      renderProjectedTurnItem(
        makeRow({
          type: "system_notice",
          level: "warn",
          message: "Claude usage limit reached.",
        }),
        makeCallbacks(),
      ),
    );
    expect(noticeNode.toJSON().k).toBe("rule");
    expect(noticeNode.toJSON().p?.icon).toBe("warn");
    expect(noticeNode.toJSON().p?.variant).toBe("line");

    expect(
      renderProjectedTurnItem(
        makeRow({
          type: "run_interrupt_request",
          runId: "run_stop",
          status: "completed",
          message: "Stopped by user",
        }),
        makeCallbacks({ interruptResultRunIds: new Set(["run_stop" as never]) }),
      ),
    ).toBeNull();

    const readNode = asNode(
      renderProjectedTurnItem(
        makeRow({
          type: "file_read",
          fileName: "src/cli.tsx",
          startLine: 1,
          endLine: 40,
        }),
        makeCallbacks(),
      ),
    );
    expect(readNode.toJSON().k).toBe("tool");
    expect(readNode.toJSON().p?.target).toBe("src/cli.tsx");

    // 3e. Long command with description keeps header single-line and moves script to bash code block
    const longCmd =
      "f=/tmp/out.log; for i in $(seq 1 19); do grep -q exit= $f && break; sleep 30; done; cat $f; tail -2 /tmp/ci.log";
    const longCmdNode = asNode(
      renderProjectedTurnItem(
        makeRow({
          type: "command_execution",
          status: "running",
          description: "Wait for the 26.11 local run to finish",
          input: longCmd,
        }),
        makeCallbacks(),
      ),
    );
    const longCmdJson = longCmdNode.toJSON();
    expect(longCmdJson.p?.title).toBe("Wait for the 26.11 local run to finish");
    expect(longCmdJson.p?.target).toBeUndefined();
    expect(longCmdJson.p?.collapsed).toBe(true);
    expect(JSON.stringify(longCmdJson)).toContain('"lang":"bash"');
    expect(JSON.stringify(longCmdJson)).toContain("for i in $(seq 1 19)");

    // 3f. Dynamic bash tool + multiline web_search + approval_request + notification keep headers single-line
    const dynBash = asNode(
      renderProjectedTurnItem(
        makeRow({
          type: "dynamic_tool",
          toolName: "run_command",
          input: {
            toolSummary: "Verify flake checks",
            CommandLine: longCmd,
          },
        }),
        makeCallbacks(),
      ),
    );
    expect(dynBash.toJSON().p?.title).toBe("Verify flake checks");
    expect(dynBash.toJSON().p?.target).toBeUndefined();
    expect(JSON.stringify(dynBash.toJSON())).toContain('"lang":"bash"');

    const webNode = asNode(
      renderProjectedTurnItem(
        makeRow({
          type: "web_search",
          query: "first line\nsecond line very long query ".repeat(4),
          results: [{ title: "Tern docs", url: "https://docs.stencil.so" }],
        }),
        makeCallbacks(),
      ),
    );
    expect(String(webNode.toJSON().p?.target ?? "")).not.toContain("\n");
    expect(String(webNode.toJSON().p?.target ?? "").length).toBeLessThanOrEqual(76);
    expect(JSON.stringify(webNode.toJSON())).toContain("Tern docs");

    // 3g. Deferred work fold, home-widget, and scheduled/cross-thread user_message attribution
    let expandedCursor = "";
    const foldNode = asNode(
      renderProjectedTurnItem(
        makeRow({
          type: "command_execution",
          deferredWork: { cursor: "cur_9", itemCount: 6, deferredTurn: false },
        }),
        makeCallbacks({
          onExpandDeferredWork: (c) => {
            expandedCursor = c;
          },
        }),
      ),
    );
    expect(foldNode.toJSON().k).toBe("rule");
    expect(JSON.stringify(foldNode.toJSON())).toContain("6 folded steps");
    expect(JSON.stringify(foldNode.toJSON())).toContain("Expand");
    expect(expandedCursor).toBe("");

    const hwNode = asNode(
      renderProjectedTurnItem(
        makeRow({
          type: "dynamic_tool",
          toolName: "mcp__t3-code__t3_widget_set",
          input: { title: "Deploy status", summary: "v2.4 live on prod" },
          output: { structuredContent: { homeWidgetId: "deploy-status" } },
        }),
        makeCallbacks(),
      ),
    );
    expect(hwNode.toJSON().k).toBe("card");
    expect(JSON.stringify(hwNode.toJSON())).toContain("Deploy status");
    expect(JSON.stringify(hwNode.toJSON())).toContain("deploy-status");

    const schedNode = asNode(
      renderProjectedTurnItem(
        makeRow({
          type: "user_message",
          messageId: "m_sched",
          scheduledTaskId: "task_1",
          text: "[Triggered by schedule task: Nightly audit]\n\nRun checks now.",
        }),
        makeCallbacks(),
      ),
    );
    const schedJson = JSON.stringify(schedNode.toJSON());
    expect(schedJson).toContain("Scheduled task");
    expect(schedJson).toContain("Nightly audit");
    expect(schedJson).not.toContain("[Triggered by schedule task:");

    const senderNode = asNode(
      renderProjectedTurnItem(
        makeRow({
          type: "user_message",
          messageId: "m_sender",
          senderThreadId: "th_parent",
          text: "Follow up on PR",
        }),
        makeCallbacks({ onOpenThreadLink: () => {} }),
      ),
    );
    expect(JSON.stringify(senderNode.toJSON())).toContain("Open sender");

    // 4. Stacktrace parsing for JS/TS, Python, and Rust + error/command rendering
    const jsTrace = parseStacktrace(
      "TypeError: boom\n    at run (/repo/src/app.ts:42:10)\n    at node_modules/pkg/index.js:9:1",
    );
    expect(jsTrace?.type).toBe("TypeError");
    expect(jsTrace?.frames).toHaveLength(2);
    expect(jsTrace?.frames[0]?.app).toBe(true);
    expect(jsTrace?.frames[1]?.app).toBe(false);

    const pyTrace = parseStacktrace(
      'Traceback (most recent call last):\n  File "/repo/main.py", line 18, in main\n  File "/usr/lib/python3/site-packages/lib.py", line 5, in run\nValueError: bad input',
    );
    expect(pyTrace?.type).toBe("ValueError");
    expect(pyTrace?.frames[0]?.file).toBe("/usr/lib/python3/site-packages/lib.py");
    expect(pyTrace?.frames[0]?.app).toBe(false);
    expect(pyTrace?.frames[1]?.app).toBe(true);

    const errNode = asNode(
      renderProjectedTurnItem(
        makeRow({
          type: "error",
          failure: {
            code: "RuntimeError",
            message: "TypeError: boom\n    at run (/repo/src/app.ts:42:10)",
          },
        }),
        makeCallbacks(),
      ),
    );
    expect(JSON.stringify(errNode.toJSON())).toContain('"k":"stacktrace"');

    // 5. Subagent row includes stats timing
    const subNode = asNode(
      renderProjectedTurnItem(
        makeRow({
          type: "subagent",
          origin: "app_owned",
          driver: "claudeAgent",
          prompt: "Audit CSS tokens",
          status: "completed",
          startedAt: "2026-12-21T10:00:00.000Z",
          completedAt: "2026-12-21T10:00:04.000Z",
        }),
        makeCallbacks(),
      ),
    );
    expect((subNode.toJSON().p?.stats as { took?: number })?.took).toBe(4000);

    // 6. Turn-level Copy / Quote / Fork context menu actions on user and assistant turns
    const actionsLog: string[] = [];
    const msgWithMenu = asNode(
      renderProjectedTurnItem(
        makeRow({
          type: "assistant_message",
          messageId: "m-act",
          runId: "run-99",
          text: "Here is the summary.",
          streaming: false,
        }),
        makeCallbacks({
          onCopyText: (t) => actionsLog.push(`copy:${t}`),
          onQuoteText: (t) => actionsLog.push(`quote:${t}`),
          onForkFromRun: (r) => actionsLog.push(`fork:${r}`),
        }),
      ),
    );
    void msgWithMenu.handlers?.onAction?.["copy-msg"]?.({} as never);
    void msgWithMenu.handlers?.onAction?.["quote-msg"]?.({} as never);
    void msgWithMenu.handlers?.onAction?.["fork-here"]?.({} as never);
    expect(actionsLog).toEqual([
      "copy:Here is the summary.",
      "quote:Here is the summary.",
      "fork:run-99",
    ]);
  });

  test("renders live streaming command output, remote file/branch sheets, and server-side search matches", () => {
    const cmdNode = asNode(
      renderProjectedTurnItem(
        makeRow({
          id: "ti-cmd-live",
          type: "command_execution",
          input: "bun test",
          status: "running",
          output: "",
        }),
        makeCallbacks({
          liveCommandOutputs: new Map([["item-1", "running 42 tests...\n✓ all green"]]),
        }),
      ),
    );
    expect(JSON.stringify(cmdNode.toJSON())).toContain("running 42 tests...");

    // Remote file_change suppresses local file:// href so clicks route through onOpenFile
    const remoteEdit = asNode(
      renderProjectedTurnItem(
        makeRow({
          id: "ti-rem-edit",
          type: "file_change",
          fileName: "src/app.ts",
          operation: "edit",
          status: "completed",
        }),
        makeCallbacks({ cwd: "/srv/app", isRemote: true }),
      ),
    );
    expect(remoteEdit.toJSON().p?.href).toBeUndefined();

    // Zero-SSH remote file viewer sheet & Git branch/PR sheet render valid TSP trees
    const fileSheet = asNode(
      renderRemoteFileSheet({
        filePath: "src/index.ts",
        line: 42,
        hostLabel: "prod-vps",
        isRemote: true,
        sshHost: "vps.ts.net",
        loading: false,
        error: null,
        file: {
          relativePath: "src/index.ts",
          contents: "export const ok = true;\n",
          byteLength: 24,
          truncated: false,
        },
        onOpenExternal: () => {},
        onCopyPath: () => {},
        onCopyContents: () => {},
        onClose: () => {},
      }),
    );
    expect(JSON.stringify(fileSheet.toJSON())).toContain("export const ok = true;");
    expect(JSON.stringify(fileSheet.toJSON())).toContain("Open via SSH");

    const branchSheet = asNode(
      renderBranchAndPrSheet({
        tab: "branches",
        currentBranch: "main",
        cwd: "/srv/app",
        query: "",
        refs: [
          { name: "main", current: true, isDefault: true, isRemote: false } as never,
          { name: "feat/secret-store", current: false, isDefault: false, isRemote: false } as never,
        ],
        selectedRef: "main",
        loading: false,
        switching: false,
        prReference: "",
        prMode: "worktree",
        prPreparing: false,
        error: null,
        onTab: () => {},
        onSelectRef: () => {},
        onSwitchRef: () => {},
        onClearQuery: () => {},
        onTogglePrMode: () => {},
        onPreparePr: () => {},
        onOpenDiffs: () => {},
        onClose: () => {},
      }),
    );
    expect(JSON.stringify(branchSheet.toJSON())).toContain("feat/secret-store");
  });

  test("hardens web_search hrefs, single-line targets, remote/delete media guards, agent statuses, media links, python frames, and duration rounding", () => {
    // 1. web_search validates http(s) href and uses native href routing without redundant onClick
    const webNode = asNode(
      renderProjectedTurnItem(
        makeRow({
          type: "web_search",
          query: "a".repeat(90),
          results: [
            { title: "Good", url: "https://docs.stencil.so/tern" },
            { title: "Bad", url: "javascript:alert(1)" },
          ],
        }),
        makeCallbacks({ onOpenUrl: () => {} }),
      ),
    );
    const webJson = webNode.toJSON();
    expect(String(webJson.p?.target ?? "").length).toBeLessThanOrEqual(72);
    const sourcesCol = webNode.children?.[0] as Node;
    const goodRow = sourcesCol.children?.[0] as Node;
    const badRow = sourcesCol.children?.[1] as Node;
    expect(goodRow.toJSON().p?.href).toBe("https://docs.stencil.so/tern");
    expect(goodRow.toJSON().p?.actions).toEqual({ click: "open", menu: ["open", "copy"] });
    expect(goodRow.handlers?.onClick).toBeUndefined();
    expect(badRow.toJSON().p?.href).toBeUndefined();
    expect(badRow.toJSON().p?.actions).toBeUndefined();

    // 2. command_execution without description uses compactSingleLineTarget (no newline, <=72 chars)
    const longCmdNoDesc = asNode(
      renderProjectedTurnItem(
        makeRow({
          type: "command_execution",
          input: `echo ${"x".repeat(120)}\nnext line`,
        }),
        makeCallbacks(),
      ),
    );
    const cmdTarget = String(longCmdNoDesc.toJSON().p?.target ?? "");
    expect(cmdTarget).not.toContain("\n");
    expect(cmdTarget.length).toBeLessThanOrEqual(72);

    // 3. interactiveItems and summarizeReadFileNames clamp targets to <= 72 chars single-line
    const longLabel = `Line 1\n${"z".repeat(95)}`;
    const secNode = asNode(
      renderProjectedTurnItem(
        makeRow({
          type: "secret_request",
          label: longLabel,
          secretStatus: "pending",
        }),
        makeCallbacks(),
      ),
    );
    expect(String(secNode.toJSON().p?.target ?? "")).not.toContain("\n");
    expect(String(secNode.toJSON().p?.target ?? "").length).toBeLessThanOrEqual(72);

    const notifNode = asNode(
      renderProjectedTurnItem(
        makeRow({
          type: "notification",
          source: { kind: "monitor" },
          outcome: "completed",
          summary: longLabel,
        }),
        makeCallbacks(),
      ),
    );
    expect(String(notifNode.toJSON().p?.target ?? "")).not.toContain("\n");
    expect(String(notifNode.toJSON().p?.target ?? "").length).toBeLessThanOrEqual(72);

    const readSummary = summarizeReadFileNames([
      "src/very-long-directory-name/extremely-long-component-filename-one.tsx",
      "src/very-long-directory-name/extremely-long-component-filename-two.tsx",
    ]);
    expect(readSummary).not.toContain("\n");
    expect(readSummary.length).toBeLessThanOrEqual(72);

    // 4. Remote and deleted media guards suppress local <media> nodes
    const deletedMedia = asNode(
      renderProjectedTurnItem(
        makeRow({
          type: "file_change",
          fileName: "assets/old.png",
          operation: "delete",
        }),
        makeCallbacks({ isRemote: false }),
      ),
    );
    expect(JSON.stringify(deletedMedia.toJSON())).not.toContain('"k":"media"');

    const remoteMediaChange = asNode(
      renderProjectedTurnItem(
        makeRow({
          type: "file_change",
          fileName: "assets/new.png",
          operation: "create",
        }),
        makeCallbacks({ isRemote: true }),
      ),
    );
    expect(JSON.stringify(remoteMediaChange.toJSON())).not.toContain('"k":"media"');

    const remoteDynMedia = asNode(
      renderProjectedTurnItem(
        makeRow({
          type: "dynamic_tool",
          toolName: "read_file",
          input: { path: "assets/pic.png" },
        }),
        makeCallbacks({ isRemote: true }),
      ),
    );
    expect(JSON.stringify(remoteDynMedia.toJSON())).not.toContain('"k":"media"');

    const remoteMdMedia = asNode(
      renderProjectedTurnItem(
        makeRow({
          type: "assistant_message",
          messageId: "m-rem-md",
          text: "Look:\n![Shot](/srv/app/shot.png)",
          streaming: false,
        }),
        makeCallbacks({ isRemote: true }),
      ),
    );
    expect(JSON.stringify(remoteMdMedia.toJSON())).not.toContain('"k":"media"');

    // 5. Subagent maps AgentStatus values to valid Tern enum members
    for (const [rawStatus, expected] of [
      ["pending", "pending"],
      ["failed", "failed"],
      ["cancelled", "aborted"],
      ["interrupted", "aborted"],
    ] as const) {
      const ag = asNode(
        renderProjectedTurnItem(
          makeRow({
            type: "subagent",
            origin: "app_owned",
            driver: "claudeAgent",
            prompt: "Check status",
            status: rawStatus,
          }),
          makeCallbacks(),
        ),
      );
      expect(ag.toJSON().p?.status).toBe(expected);
    }

    // 6. Media link parsing handles malformed escapes, FILE://localhost/, and query/hash stripping
    expect(String(extractThreadIdFromLink("conversation://%E0%A4%A"))).toBe("%E0%A4%A");
    const localMedia = extractMarkdownLocalMedia(
      "![One](FILE://localhost/tmp/a%20b.png?v=1#top)\n![Two](img/c.webp?w=200#center)",
      "/repo",
    );
    expect(localMedia.map((m) => m.resolvedPath)).toEqual(["/tmp/a b.png", "/repo/img/c.webp"]);

    // 7. Python stacktraces with <string> / <frozen ...> frames are reversed innermost-first
    const pyFrozen = parseStacktrace(
      'Traceback (most recent call last):\n  File "<frozen runpy>", line 198, in _run_module_as_main\n  File "<string>", line 1, in <module>\nRuntimeError: nope',
    );
    expect(pyFrozen?.frames[0]?.file).toBe("<string>");
    expect(pyFrozen?.frames[1]?.file).toBe("<frozen runpy>");

    // 8. formatDurationShort avoids "60s" and "1m 60s"
    expect(formatDurationShort(59_600)).toBe("1m");
    expect(formatDurationShort(119_600)).toBe("2m");
    expect(formatDurationShort(125_400)).toBe("2m 5s");
    expect(formatDurationShort(4_500)).toBe("4.5s");
  });

  test("assistant_message strips rendered local markdown images from <md> so pictures never render twice", () => {
    const blobs = new Map<string, string>([["mdimg:/tmp/shot.png", "blob_shot_1"]]);
    const msg = asNode(
      renderProjectedTurnItem(
        makeRow({
          id: "ti-img-dedup",
          type: "assistant_message",
          text: "Here is the preview:\n\n![Shot](/tmp/shot.png)\n\n```md\n![CodeExample](/tmp/shot.png)\n```",
          streaming: false,
        }),
        makeCallbacks({ attachmentBlobs: blobs }),
      ),
    );
    const json = msg.toJSON();
    const mdNode = (json.c ?? []).find((c) => typeof c === "object" && c && c.k === "md") as
      { p?: { text?: string } } | undefined;
    expect(mdNode?.p?.text).toContain("Here is the preview:");
    expect(mdNode?.p?.text).not.toContain("![Shot](/tmp/shot.png)");
    // Fenced code block examples must stay intact
    expect(mdNode?.p?.text).toContain("![CodeExample](/tmp/shot.png)");

    const mediaCol =
      (json.c ?? []).find(
        (c) =>
          typeof c === "object" &&
          c &&
          c.k === "col" &&
          (c.p as Record<string, unknown>)?.key === "md_media",
      ) ?? (json.c ?? []).find((c) => typeof c === "object" && c && c.k === "col");
    expect(JSON.stringify(mediaCol)).toContain("blob_shot_1");

    // Image-only assistant message omits empty <md> completely
    const onlyImg = asNode(
      renderProjectedTurnItem(
        makeRow({
          id: "ti-img-only",
          type: "assistant_message",
          text: "![Only](/tmp/shot.png)",
          streaming: false,
        }),
        makeCallbacks({ attachmentBlobs: blobs }),
      ),
    ).toJSON();
    expect((onlyImg.c ?? []).some((c) => typeof c === "object" && c && c.k === "md")).toBe(false);
    expect(JSON.stringify(onlyImg)).toContain("blob_shot_1");
  });
});
