import { describe, expect, test } from "bun:test";
import { T3AcpServer } from "../src/acp/server.ts";
import {
  buildConfigOptions,
  buildPermissionRequestParams,
  buildQuotaStatus,
  extractPromptInput,
  translateTurnItemToAcpUpdates,
  type TurnItemTrackingState,
} from "../src/acp/translate.ts";
import type { T3Backend, T3SubscriptionHandle } from "../src/t3/backend.ts";
import type {
  ModelSelection,
  OrchestrationV2ShellSnapshot,
  OrchestrationV2ThreadProjection,
  ProviderApprovalDecision,
  ServerConfig,
  ThreadId,
} from "../src/t3/contracts.ts";
import type { ThreadStreamState } from "../src/t3/reducers.ts";

const mockServerConfig: ServerConfig = {
  providers: [
    {
      instanceId: "prov_claude",
      driver: "claudeAgent",
      displayName: "Claude",
      status: "ready",
      enabled: true,
      models: [
        {
          slug: "claude-sonnet-4-5",
          name: "Claude Sonnet 4.5",
          capabilities: {
            optionDescriptors: [
              {
                id: "reasoningEffort",
                type: "select",
                role: "reasoning",
                label: "Effort",
                currentValue: "medium",
                options: [
                  { id: "low", label: "Low" },
                  { id: "medium", label: "Medium" },
                  { id: "high", label: "High" },
                ],
              },
            ],
          },
        },
        { slug: "claude-opus-4-6", name: "Claude Opus 4.6" },
      ],
      usageLimits: {
        windows: [
          {
            id: "5h",
            label: "5-hour limit",
            usedPercent: 42.4,
            durationMinutes: 300,
            resetsAt: "2026-12-23T20:00:00.000Z",
          },
          {
            id: "7d",
            label: "Weekly limit",
            usedPercent: 88,
            durationMinutes: 10080,
          },
        ],
      },
    },
  ],
  keybindings: [],
  issues: [],
  availableEditors: [],
  settings: {},
} as unknown as ServerConfig;

const mockShellSnapshot: OrchestrationV2ShellSnapshot = {
  snapshotSequence: 1,
  projects: [
    {
      id: "proj_a",
      title: "t3-tern",
      workspaceRoot: "/home/dev/t3-tern",
      repositoryIdentity: null,
      defaultModelSelection: { instanceId: "prov_claude", model: "claude-sonnet-4-5" },
      scripts: [],
      createdAt: "2026-12-23T10:00:00.000Z",
      updatedAt: "2026-12-23T10:00:00.000Z",
    },
    {
      id: "proj_b",
      title: "other-app",
      workspaceRoot: "/home/dev/other-app",
      repositoryIdentity: null,
      defaultModelSelection: { instanceId: "prov_claude", model: "claude-sonnet-4-5" },
      scripts: [],
      createdAt: "2026-12-23T10:00:00.000Z",
      updatedAt: "2026-12-23T10:00:00.000Z",
    },
  ],
  threads: [
    {
      id: "thr_existing",
      projectId: "proj_a",
      title: "Existing thread",
      modelSelection: { instanceId: "prov_claude", model: "claude-sonnet-4-5" },
      runtimeMode: "auto-accept-edits",
      interactionMode: "default",
      branch: "main",
      worktreePath: "/home/dev/t3-tern",
      createdAt: "2026-12-23T10:00:00.000Z",
      updatedAt: "2026-12-23T11:00:00.000Z",
      settledAt: null,
      settledOverride: null,
      snoozedUntil: null,
      pinnedAt: null,
      archivedAt: null,
      deletedAt: null,
      lastVisitedAt: null,
      status: "idle",
      pendingRuntimeRequest: null,
    },
  ],
} as unknown as OrchestrationV2ShellSnapshot;

describe("ACP v1 translation helpers", () => {
  test("extractPromptInput converts text, resource_link, embedded resource, and image blocks", () => {
    const out = extractPromptInput([
      { type: "text", text: "Explain this file" },
      { type: "resource_link", uri: "file:///home/dev/t3-tern/src/cli.tsx" },
      {
        type: "resource",
        resource: { uri: "file:///home/dev/a.ts", text: "export const x = 1;" },
      },
      { type: "image", mimeType: "image/png", data: "iVBORw0KGgo=" },
    ]);
    expect(out.text).toContain("Explain this file");
    expect(out.text).toContain("@/home/dev/t3-tern/src/cli.tsx");
    expect(out.text).toContain("File: /home/dev/a.ts");
    expect(out.text).toContain("export const x = 1;");
    expect(out.attachments).toHaveLength(1);
    expect(out.attachments[0]?.dataUrl).toBe("data:image/png;base64,iVBORw0KGgo=");
  });

  test("buildConfigOptions emits model, thought_level, mode, runtime, project, and workspace", () => {
    const opts = buildConfigOptions({
      serverConfig: mockServerConfig,
      projects: mockShellSnapshot.projects,
      modelSelection: { instanceId: "prov_claude", model: "claude-sonnet-4-5" },
      interactionMode: "default",
      runtimeMode: "auto-accept-edits",
      projectId: "proj_a",
      workspaceMode: "root",
      isPreThread: true,
    });
    expect(opts.map((o) => o.id)).toEqual([
      "model",
      "effort",
      "mode",
      "runtime",
      "project",
      "workspace",
    ]);
    expect(opts.find((o) => o.id === "model")?.category).toBe("model");
    expect(opts.find((o) => o.id === "effort")?.category).toBe("thought_level");
    expect(opts.find((o) => o.id === "mode")?.category).toBe("mode");
  });

  test("buildQuotaStatus converts T3 usageLimits into Tern 1.0.1 quota/status pools", () => {
    const quota = buildQuotaStatus(mockServerConfig);
    expect(quota.pools).toHaveLength(1);
    expect(quota.pools[0]?.label).toBe("Claude");
    expect(quota.pools[0]?.meters[0]).toEqual({
      label: "5-hour limit",
      usedPercent: 42.4,
      window: "PT5H",
      resetsAt: "2026-12-23T20:00:00.000Z",
      status: "ok",
    });
    expect(quota.pools[0]?.meters[1]?.status).toBe("warning");
    expect(quota.pools[0]?.meters[1]?.window).toBe("P7D");
  });

  test("translateTurnItemToAcpUpdates streams incremental deltas, tool calls, and plans without duplicates", () => {
    const tracker = new Map<string, TurnItemTrackingState>();

    const r1 = translateTurnItemToAcpUpdates(
      { id: "r1", type: "reasoning", status: "running", text: "Think" } as never,
      tracker,
    );
    const r2 = translateTurnItemToAcpUpdates(
      { id: "r1", type: "reasoning", status: "completed", text: "Thinking..." } as never,
      tracker,
    );
    expect(r1).toEqual([
      { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "Think" } },
    ]);
    expect(r2).toEqual([
      { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "ing..." } },
    ]);

    const t1 = translateTurnItemToAcpUpdates(
      {
        id: "cmd1",
        type: "command_execution",
        status: "running",
        command: "bun test",
        output: "",
      } as never,
      tracker,
    );
    const t2 = translateTurnItemToAcpUpdates(
      {
        id: "cmd1",
        type: "command_execution",
        status: "completed",
        command: "bun test",
        output: "120 pass",
        exitCode: 0,
      } as never,
      tracker,
    );
    expect(t1[0]?.sessionUpdate).toBe("tool_call");
    expect(t1[0]?.kind).toBe("execute");
    expect(t1[0]?.status).toBe("in_progress");
    expect(t2[0]?.sessionUpdate).toBe("tool_call_update");
    expect(t2[0]?.status).toBe("completed");

    const p1 = translateTurnItemToAcpUpdates(
      {
        id: "todo1",
        type: "todo_list",
        status: "running",
        steps: [{ text: "Write tests", status: "in_progress" }],
      } as never,
      tracker,
    );
    expect(p1).toEqual([
      {
        sessionUpdate: "plan",
        entries: [{ content: "Write tests", priority: "medium", status: "in_progress" }],
      },
    ]);
    // Identical todo_list does not re-emit
    expect(
      translateTurnItemToAcpUpdates(
        {
          id: "todo1",
          type: "todo_list",
          status: "running",
          steps: [{ text: "Write tests", status: "in_progress" }],
        } as never,
        tracker,
      ),
    ).toEqual([]);

    const perm = buildPermissionRequestParams("sess_1", {
      id: "apr_1",
      type: "approval_request",
      status: "pending",
      requestId: "req_1",
      command: "rm -rf build",
    } as never);
    expect(perm.sessionId).toBe("sess_1");
    expect((perm.options as readonly { optionId: string }[]).map((o) => o.optionId)).toEqual([
      "accept",
      "acceptForSession",
      "decline",
    ]);
  });
});

describe("T3AcpServer end-to-end JSON-RPC stdio round-trips", () => {
  function createHarness() {
    const outbound: Record<string, unknown>[] = [];
    const threadListeners = new Map<string, (state: ThreadStreamState) => void>();
    const calls: { readonly op: string; readonly args: readonly unknown[] }[] = [];

    const backend = {
      descriptor: {
        environmentId: "env_local",
        label: "local",
        serverVersion: "0.1.17",
        capabilities: {},
      },
      serverConfig: mockServerConfig,
      endpoint: {
        httpBaseUrl: "http://127.0.0.1:3774",
        wsBaseUrl: "ws://127.0.0.1:3774",
        bearerToken: "tok",
        source: "flags",
      },
      viaMux: true,
      subscribeShell: ({
        onSnapshot,
      }: {
        onSnapshot: (s: OrchestrationV2ShellSnapshot) => void;
      }): T3SubscriptionHandle => {
        queueMicrotask(() => onSnapshot(mockShellSnapshot));
        return { close: async () => {} };
      },
      waitForShellSnapshot: async () => mockShellSnapshot,
      getServerConfig: async () => mockServerConfig,
      subscribeThread: (
        tid: ThreadId,
        { onState }: { onState: (s: ThreadStreamState) => void },
      ): T3SubscriptionHandle => {
        threadListeners.set(tid, onState);
        return {
          close: async () => {
            threadListeners.delete(tid);
          },
        };
      },
      launchThread: async (opts: unknown) => {
        calls.push({ op: "launchThread", args: [opts] });
        return "thr_launched_1" as ThreadId;
      },
      sendMessage: async (tid: ThreadId, text: string, opts?: unknown) => {
        calls.push({ op: "sendMessage", args: [tid, text, opts] });
        return { sequence: 2 };
      },
      stopThread: async (tid: ThreadId) => {
        calls.push({ op: "stopThread", args: [tid] });
        return { sequence: 3 };
      },
      respondApproval: async (tid: ThreadId, reqId: string, decision: ProviderApprovalDecision) => {
        calls.push({ op: "respondApproval", args: [tid, reqId, decision] });
        return { sequence: 4 };
      },
      setModelSelection: async (tid: ThreadId, sel: ModelSelection) => {
        calls.push({ op: "setModelSelection", args: [tid, sel] });
        return { sequence: 5 };
      },
      setInteractionMode: async (tid: ThreadId, mode: string) => {
        calls.push({ op: "setInteractionMode", args: [tid, mode] });
        return { sequence: 6 };
      },
      setRuntimeMode: async (tid: ThreadId, mode: string) => {
        calls.push({ op: "setRuntimeMode", args: [tid, mode] });
        return { sequence: 7 };
      },
      forkThread: async (tid: ThreadId) => {
        calls.push({ op: "forkThread", args: [tid] });
        return { threadId: "thr_forked_1" as ThreadId, sequence: 8 };
      },
      archiveThread: async (tid: ThreadId) => {
        calls.push({ op: "archiveThread", args: [tid] });
        return { sequence: 9 };
      },
      close: async () => {},
    } as unknown as T3Backend;

    const waiters = new Map<string, (msg: Record<string, unknown>) => void>();
    const server = new T3AcpServer({
      backend,
      writer: {
        write(chunk: string) {
          for (const line of chunk.split("\n")) {
            if (!line.trim()) continue;
            const parsed = JSON.parse(line) as Record<string, unknown>;
            outbound.push(parsed);
            if ("id" in parsed && !("method" in parsed)) {
              const key = String(parsed.id);
              const w = waiters.get(key);
              if (w) {
                waiters.delete(key);
                w(parsed);
              }
            }
          }
        },
      },
    });

    let nextId = 1;
    const rpc = (method: string, params?: unknown): Promise<Record<string, unknown>> => {
      const id = nextId++;
      return new Promise((resolve) => {
        waiters.set(String(id), resolve);
        server.feed(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
      });
    };

    const notify = (method: string, params?: unknown) => {
      server.feed(`${JSON.stringify({ jsonrpc: "2.0", method, params })}\n`);
    };

    const replyClient = (id: string | number, result: unknown) => {
      server.feed(`${JSON.stringify({ jsonrpc: "2.0", id, result })}\n`);
    };

    const emitProjection = (tid: string, proj: Partial<OrchestrationV2ThreadProjection>) => {
      const listener = threadListeners.get(tid);
      if (!listener) throw new Error(`No thread listener for ${tid}`);
      listener({
        sequence: 1,
        partial: null,
        historyCursor: null,
        projection: {
          updatedAt: "2026-12-23T12:00:00.000Z",
          thread: mockShellSnapshot.threads[0]!,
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
          visibleTurnItems: [],
          checkpointScopes: [],
          checkpoints: [],
          contextHandoffs: [],
          contextTransfers: [],
          ...proj,
        } as OrchestrationV2ThreadProjection,
      });
    };

    return { server, outbound, calls, rpc, notify, replyClient, emitProjection };
  }

  test("handles initialize, quota/status, session/new, config options, streaming prompt, permission, steering, and cancel", async () => {
    const h = createHarness();
    try {
      // 1. initialize advertises ACP v1 + quota + steering
      const init = await h.rpc("initialize", { protocolVersion: 1 });
      const initRes = init.result as Record<string, unknown>;
      expect(initRes.protocolVersion).toBe(1);
      expect((initRes.agentCapabilities as Record<string, unknown>).quota).toEqual({});
      expect(
        ((initRes._meta as Record<string, unknown>).steering as Record<string, unknown>).supported,
      ).toBe(true);

      // 2. quota/status
      const quotaRes = (await h.rpc("quota/status")).result as { pools: unknown[] };
      expect(quotaRes.pools).toHaveLength(1);

      // 3. session/new auto-matches cwd -> proj_a
      const created = (await h.rpc("session/new", { cwd: "/home/dev/t3-tern/src" })).result as {
        sessionId: string;
        configOptions: { id: string; currentValue: string }[];
      };
      expect(created.sessionId.startsWith("t3-new-")).toBe(true);
      expect(created.configOptions.find((o) => o.id === "project")?.currentValue).toBe("proj_a");

      // 4. _session/steering returns promptRequired when idle
      const idleSteer = (
        await h.rpc("_session/steering", {
          sessionId: created.sessionId,
          prompt: [{ type: "text", text: "steer while idle" }],
        })
      ).result as { outcome: string };
      expect(idleSteer.outcome).toBe("promptRequired");

      // 5. session/set_config_option updates mode & effort before launch
      const setMode = (
        await h.rpc("session/set_config_option", {
          sessionId: created.sessionId,
          configId: "mode",
          value: "plan",
        })
      ).result as { configOptions: { id: string; currentValue: string }[] };
      expect(setMode.configOptions.find((o) => o.id === "mode")?.currentValue).toBe("plan");

      // 6. session/prompt launches thread, streams thought + approval + text, supports steering, and ends turn
      const promptPromise = h.rpc("session/prompt", {
        sessionId: created.sessionId,
        prompt: [{ type: "text", text: "Build ACP adapter" }],
      });
      await Bun.sleep(10);
      expect(h.calls.some((c) => c.op === "launchThread")).toBe(true);

      // Emit running turn with reasoning + pending approval
      h.emitProjection("thr_launched_1", {
        runs: [{ id: "run_1", status: "running" } as never],
        visibleTurnItems: [
          {
            position: 0,
            visibility: "local",
            sourceThreadId: "thr_launched_1",
            sourceItemId: "th_1",
            item: {
              id: "th_1",
              type: "reasoning",
              status: "running",
              text: "Checking...",
            } as never,
          },
          {
            position: 1,
            visibility: "local",
            sourceThreadId: "thr_launched_1",
            sourceItemId: "ap_1",
            item: {
              id: "ap_1",
              type: "approval_request",
              status: "pending",
              requestId: "req_42",
              command: "bun test",
            } as never,
          },
        ],
      });
      await Bun.sleep(10);

      // Verify server sent session/request_permission to client and answer it
      const permReq = h.outbound.find((m) => m.method === "session/request_permission");
      expect(permReq).toBeDefined();
      h.replyClient(permReq!.id as string, {
        outcome: { outcome: "selected", optionId: "accept" },
      });
      await Bun.sleep(10);
      expect(h.calls).toContainEqual({
        op: "respondApproval",
        args: ["thr_launched_1", "req_42", "accept"],
      });

      // Steer mid-turn -> injected via dispatchMode: "steer"
      const liveSteer = (
        await h.rpc("_session/steering", {
          sessionId: created.sessionId,
          prompt: [{ type: "text", text: "also add tests" }],
        })
      ).result as { outcome: string };
      expect(liveSteer.outcome).toBe("injected");
      expect(
        h.calls.some(
          (c) =>
            c.op === "sendMessage" &&
            c.args[1] === "also add tests" &&
            (c.args[2] as { dispatchMode?: string })?.dispatchMode === "steer",
        ),
      ).toBe(true);

      // Trying to change project AFTER thread launch snaps back via config_option_update
      await h.rpc("session/set_config_option", {
        sessionId: created.sessionId,
        configId: "project",
        value: "proj_b",
      });
      const snapBack = h.outbound.find(
        (m) =>
          m.method === "session/update" &&
          ((m.params as Record<string, unknown>).update as Record<string, unknown>)
            .sessionUpdate === "config_option_update",
      );
      expect(snapBack).toBeDefined();

      // Complete run with assistant message
      h.emitProjection("thr_launched_1", {
        runs: [{ id: "run_1", status: "completed" } as never],
        visibleTurnItems: [
          {
            position: 0,
            visibility: "local",
            sourceThreadId: "thr_launched_1",
            sourceItemId: "th_1",
            item: {
              id: "th_1",
              type: "reasoning",
              status: "completed",
              text: "Checking... done",
            } as never,
          },
          {
            position: 2,
            visibility: "local",
            sourceThreadId: "thr_launched_1",
            sourceItemId: "msg_1",
            item: {
              id: "msg_1",
              type: "assistant_message",
              status: "completed",
              text: "ACP is ready.",
            } as never,
          },
        ],
      });

      const promptRes = (await promptPromise).result as { stopReason: string };
      expect(promptRes.stopReason).toBe("end_turn");

      const agentChunks = h.outbound
        .filter(
          (m) =>
            m.method === "session/update" &&
            ((m.params as Record<string, unknown>).update as Record<string, unknown>)
              .sessionUpdate === "agent_message_chunk",
        )
        .map(
          (m) =>
            (
              ((m.params as Record<string, unknown>).update as Record<string, unknown>).content as {
                text: string;
              }
            ).text,
        );
      expect(agentChunks.join("")).toBe("ACP is ready.");

      // 7. session/list, session/fork, session/delete
      const listed = (await h.rpc("session/list", { cwd: "/home/dev/t3-tern" })).result as {
        sessions: { sessionId: string }[];
      };
      expect(listed.sessions.map((s) => s.sessionId)).toEqual(["thr_existing"]);

      const forkPromise = h.rpc("session/fork", { sessionId: created.sessionId });
      await Bun.sleep(5);
      h.emitProjection("thr_forked_1", { runs: [] });
      const forked = (await forkPromise).result as { sessionId: string };
      expect(forked.sessionId).toBe("thr_forked_1");

      // 8. session/cancel stops active run and resolves stopReason: "cancelled"
      const cancelPrompt = h.rpc("session/prompt", {
        sessionId: created.sessionId,
        prompt: [{ type: "text", text: "Long task" }],
      });
      await Bun.sleep(10);
      h.notify("session/cancel", { sessionId: created.sessionId });
      await Bun.sleep(10);
      expect(h.calls.some((c) => c.op === "stopThread")).toBe(true);
      h.emitProjection("thr_launched_1", {
        runs: [
          { id: "run_1", status: "completed" } as never,
          { id: "run_2", status: "interrupted" } as never,
        ],
      });
      expect(((await cancelPrompt).result as { stopReason: string }).stopReason).toBe("cancelled");

      await h.rpc("session/delete", { sessionId: "thr_forked_1" });
      expect(h.calls).toContainEqual({ op: "archiveThread", args: ["thr_forked_1"] });
    } finally {
      await h.server.close();
    }
  });
});
