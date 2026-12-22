import { describe, expect, test } from "bun:test";
import { Node, plain, type JSX } from "@stencil-hq/tern";
import type { OrchestrationV2ProjectedTurnItem } from "../src/t3/contracts.ts";

import {
  renderBranchAndPrSheet,
  renderRemoteFileSheet,
  renderThreadPicker,
} from "../src/ui/overlays/modals.tsx";
import {
  extractMarkdownLocalMedia,
  extractPlanDocItemId,
  extractThreadIdFromLink,
  formatPlanCommentsPrompt,
  renderProjectedTurnItem,
  type TurnItemRenderCallbacks,
} from "../src/ui/turn/renderTurnItem.tsx";
import { parseStacktrace } from "../src/ui/turn/stacktrace.ts";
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
          onApprovalDecision: (_id, decision) => decisions.push(decision),
        }),
      ),
    );
    const json = node.toJSON();
    expect(json.k).toBe("tool");
    expect(json.p?.status).toBe("ask");
    expect(json.p?.confirm).toBe("card");
    expect(node.handlers?.onAction?.allow).toBeDefined();
    node.handlers?.onAction?.allow?.({} as never);
    expect(decisions).toEqual(["accept"]);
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
    interactiveNode.handlers?.onAction?.["open-file"]?.({} as never);
    interactiveNode.handlers?.onAction?.["preview-file"]?.({} as never);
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

  test("renders user_input_request as native questions node for pending and waiting statuses", () => {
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
      expect(json.k).toBe("questions");
      expect(json.p?.variant).toBe("inline");
    }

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
    expect(multiNode.toJSON().p?.variant).toBe("steps");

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
          secretDrafts: new Map([["ti-secret-1", { __single__: "hunter2" }]]),
        }),
      ),
    );
    const sJson = secretNode.toJSON();
    expect(sJson.k).toBe("card");
    expect(sJson.p?.tone).toBe("warn");
    expect(JSON.stringify(sJson)).toContain('"secret":true');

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

    // 3. Actionable checkpoint <rule variant="pin"> with end buttons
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
    expect(cpJson).toContain('"variant":"pin"');
    expect(cpJson).toContain("Diff");
    expect(cpJson).toContain("Restore");
    expect(cpTabs).toEqual([]);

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
    msgWithMenu.handlers?.onAction?.["copy-msg"]?.({} as never);
    msgWithMenu.handlers?.onAction?.["quote-msg"]?.({} as never);
    msgWithMenu.handlers?.onAction?.["fork-here"]?.({} as never);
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

    // Thread picker surfaces server-side message matches and older-settled pagination button
    const picker = asNode(
      renderThreadPicker({
        environmentLabel: "rk-sr-p16v",
        allThreads: [],
        serverThreads: [
          {
            id: "t-old-1",
            title: "Deploy pipeline",
            projectId: "p1",
            modelSelection: { instanceId: "claude-1", model: "claude-opus-4-6" },
            runtimeMode: "auto-accept-edits",
            interactionMode: "default",
            status: "idle",
            updatedAt: "2026-12-01T00:00:00.000Z",
            settledAt: "2026-12-01T00:00:00.000Z",
            pendingRuntimeRequest: null,
          } as never,
        ],
        serverMatches: [
          {
            threadId: "t-old-1" as never,
            projectId: "p1" as never,
            source: "message" as never,
            snippet: "Configured KeepassXC D-Bus secret store",
            messageCreatedAt: null,
            score: 1,
          } as never,
        ],
        projectsById: new Map([["p1", "infra"]]),
        query: "keepass",
        tab: "all",
        selectedId: "t-old-1",
        activeThreadId: null,
        loading: false,
        hasMoreSettled: true,
        onLoadOlderSettled: () => {},
        onSelect: () => {},
        onActivate: () => {},
        onTab: () => {},
        onClear: () => {},
        onNewThread: () => {},
        onClose: () => {},
      }),
    );
    const pickerStr = JSON.stringify(picker.toJSON());
    expect(pickerStr).toContain("Configured KeepassXC D-Bus secret store");
    expect(pickerStr).toContain("Load older settled");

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
});
