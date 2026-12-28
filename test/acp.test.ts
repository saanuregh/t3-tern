import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  getTernAcpInstallStatus,
  installTernAcpConfig,
  uninstallTernAcpConfig,
} from "../src/acp/install.ts";
import { AcpJsonRpcConnection, JSONRPC_ERRORS } from "../src/acp/jsonrpc.ts";
import { T3AcpServer } from "../src/acp/server.ts";
import {
  buildAuthStatus,
  buildConfigOptions,
  buildPermissionRequestParams,
  buildQuotaStatus,
  buildSecretElicitationParams,
  buildTurnQuotaMeta,
  buildUsageUpdate,
  buildUserInputElicitationParams,
  decodeAcpEffortValue,
  encodeAcpEffortValue,
  extractPromptInput,
  parseSecretElicitationResponse,
  parseUnifiedDiffToOldNew,
  parseUserInputElicitationResponse,
  resolveForkRunId,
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
  environment: {
    environmentId: "env_local",
    label: "workstation",
    serverVersion: "0.1.17",
    capabilities: {},
  },
  providers: [
    {
      instanceId: "prov_claude",
      driver: "claudeAgent",
      displayName: "Claude",
      status: "ready",
      enabled: true,
      auth: {
        status: "authenticated",
        type: "account",
        label: "Claude Max",
        email: "dev@example.com",
      },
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
              {
                id: "fastMode",
                type: "boolean",
                label: "Fast",
                currentValue: false,
              },
              {
                id: "contextWindow",
                type: "select",
                label: "Context window",
                currentValue: "200k",
                options: [
                  { id: "200k", label: "200k" },
                  { id: "1m", label: "1M" },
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
      "opt:fastMode",
      "opt:contextWindow",
      "runtime",
      "project",
      "workspace",
    ]);
    const catOf = (id: string) => {
      const opt = opts.find((o) => o.id === id);
      return opt && opt.type === "select" ? opt.category : undefined;
    };
    expect(catOf("model")).toBe("model");
    expect(catOf("effort")).toBe("thought_level");
    expect(catOf("mode")).toBe("mode");
    expect(opts.find((o) => o.id === "opt:fastMode")).toMatchObject({
      type: "boolean",
      currentValue: false,
    });
    expect(opts.find((o) => o.id === "opt:contextWindow")).toMatchObject({
      type: "select",
      currentValue: "200k",
    });

    // Multi-account providers of the same driver append short badge marks (e.g. CL / CP)
    const multiCfg: ServerConfig = {
      ...mockServerConfig,
      providers: [
        ...mockServerConfig.providers,
        {
          ...mockServerConfig.providers[0]!,
          instanceId: "prov_claude_personal",
          displayName: "Claude Personal",
        },
      ],
    };
    const multiOpts = buildConfigOptions({
      serverConfig: multiCfg,
      projects: mockShellSnapshot.projects,
      modelSelection: { instanceId: "prov_claude_personal", model: "claude-sonnet-4-5" },
      interactionMode: "default",
      runtimeMode: "auto-accept-edits",
      projectId: "proj_a",
      workspaceMode: "root",
      isPreThread: false,
    });
    const modelOpt = multiOpts.find((o) => o.id === "model");
    expect(modelOpt && modelOpt.type === "select").toBe(true);
    expect(JSON.stringify(modelOpt)).toContain("Claude Sonnet 4.5 · CP");
    expect(JSON.stringify(modelOpt)).toContain("Claude Sonnet 4.5 · CL");

    // Antigravity models topping out at `xhigh` ("Extra") encode to ACP `max` for Tern's fireball
    // and decode back losslessly; Claude ladders with an explicit `max` keep `xhigh` distinct.
    const agyChoices = [
      { id: "low", label: "Low" },
      { id: "medium", label: "Medium" },
      { id: "high", label: "High" },
      { id: "xhigh", label: "Extra" },
    ];
    expect(encodeAcpEffortValue("xhigh", agyChoices)).toBe("max");
    expect(decodeAcpEffortValue("max", agyChoices)).toBe("xhigh");
    expect(decodeAcpEffortValue("xhigh", agyChoices)).toBe("xhigh");

    const claudeChoices = [
      ...agyChoices,
      { id: "max", label: "Max" },
      { id: "ultrathink", label: "Ultrathink" },
    ];
    expect(encodeAcpEffortValue("xhigh", claudeChoices)).toBe("xhigh");
    expect(encodeAcpEffortValue("max", claudeChoices)).toBe("max");
    expect(encodeAcpEffortValue("ultrathink", claudeChoices)).toBe("ultrathink");

    const agyCfg: ServerConfig = {
      ...mockServerConfig,
      providers: [
        {
          instanceId: "prov_agy",
          driver: "antigravity",
          displayName: "Antigravity",
          status: "ready",
          enabled: true,
          models: [
            {
              slug: "gemini-4-neon",
              name: "Gemini Neon",
              capabilities: {
                optionDescriptors: [
                  {
                    id: "thought_level",
                    type: "select",
                    role: "reasoning",
                    label: "Thinking Level",
                    currentValue: "xhigh",
                    options: agyChoices,
                  },
                ],
              },
            },
          ],
        },
      ],
    } as unknown as ServerConfig;
    const agyOpts = buildConfigOptions({
      serverConfig: agyCfg,
      projects: mockShellSnapshot.projects,
      modelSelection: {
        instanceId: "prov_agy",
        model: "gemini-4-neon",
        options: [{ id: "thought_level", value: "xhigh" }],
      },
      interactionMode: "default",
      runtimeMode: "auto-accept-edits",
      projectId: "proj_a",
      workspaceMode: "root",
      isPreThread: true,
    });
    const agyEffort = agyOpts.find((o) => o.id === "effort");
    expect(agyEffort).toMatchObject({
      type: "select",
      category: "thought_level",
      currentValue: "max",
      options: [
        { value: "low", name: "Low" },
        { value: "medium", name: "Medium" },
        { value: "high", name: "High" },
        { value: "max", name: "Extra" },
      ],
    });
  });

  test("buildQuotaStatus and buildAuthStatus map provider metadata for Tern 1.0.3", () => {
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

    const auth = buildAuthStatus(mockServerConfig, {
      instanceId: "prov_claude",
      model: "claude-sonnet-4-5",
    });
    expect(auth).toEqual({
      kind: "account",
      label: "Claude Max",
      detail: "T3 Code · workstation",
      account: { email: "dev@example.com" },
      vendor: "claudeAgent",
    });
  });

  test("parseUnifiedDiffToOldNew and file_change emit native ACP Diff content", () => {
    const parsed = parseUnifiedDiffToOldNew(
      [
        "--- a/src/a.ts",
        "+++ b/src/a.ts",
        "@@ -1,3 +1,3 @@",
        " const x = 1;",
        "-const y = 2;",
        "+const y = 3;",
        " export { x, y };",
      ].join("\n"),
    );
    expect(parsed).toEqual({
      oldText: "const x = 1;\nconst y = 2;\nexport { x, y };",
      newText: "const x = 1;\nconst y = 3;\nexport { x, y };",
    });

    const tracker = new Map<string, TurnItemTrackingState>();
    const editUpdates = translateTurnItemToAcpUpdates(
      {
        id: "fc1",
        type: "file_change",
        status: "completed",
        fileName: "src/a.ts",
        operation: "edit",
        diffStr: "@@ -1,1 +1,1 @@\n-old\n+new",
      } as never,
      tracker,
    );
    expect(editUpdates[0]?.content).toEqual([
      {
        type: "diff",
        path: "src/a.ts",
        oldText: "old",
        newText: "new",
        _meta: { kind: "edit" },
      },
    ]);

    const createUpdates = translateTurnItemToAcpUpdates(
      {
        id: "fc2",
        type: "file_change",
        status: "completed",
        fileName: "src/new.ts",
        operation: "create",
        newStr: "export const ok = true;\n",
      } as never,
      tracker,
    );
    expect(createUpdates[0]?.content).toEqual([
      {
        type: "diff",
        path: "src/new.ts",
        newText: "export const ok = true;\n",
        _meta: { kind: "add" },
      },
    ]);
  });

  test("translateTurnItemToAcpUpdates emits native shell rawOutput, plan_update, compaction, and notices", () => {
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
        description: "Run unit tests",
        output: "running...",
      } as never,
      tracker,
    );
    const t2 = translateTurnItemToAcpUpdates(
      {
        id: "cmd1",
        type: "command_execution",
        status: "completed",
        command: "bun test",
        description: "Run unit tests",
        output: "120 pass",
        exitCode: 0,
      } as never,
      tracker,
    );
    expect(t1[0]?.sessionUpdate).toBe("tool_call");
    expect(t1[0]?.kind).toBe("execute");
    expect(t1[0]?.rawInput).toEqual({ command: "bun test", description: "Run unit tests" });
    expect(t2[0]?.sessionUpdate).toBe("tool_call_update");
    expect(t2[0]?.rawOutput).toEqual({ output: "120 pass", exit_code: 0 });

    const planUpdates = translateTurnItemToAcpUpdates(
      {
        id: "pp1",
        planId: "plan_1",
        type: "proposed_plan",
        status: "completed",
        markdown: "# Plan\n- Step 1",
      } as never,
      tracker,
    );
    expect(planUpdates).toEqual([
      {
        sessionUpdate: "plan_update",
        plan: { type: "markdown", planId: "plan_1", content: "# Plan\n- Step 1" },
      },
    ]);

    const cmp1 = translateTurnItemToAcpUpdates(
      { id: "cmp1", type: "compaction", status: "running", summary: "Goal: " } as never,
      tracker,
    );
    const cmp2 = translateTurnItemToAcpUpdates(
      { id: "cmp1", type: "compaction", status: "completed", summary: "Goal: ship." } as never,
      tracker,
    );
    expect(cmp1).toEqual([
      { sessionUpdate: "compaction_update", compactionId: "cmp1", status: "in_progress" },
      {
        sessionUpdate: "compaction_summary_chunk",
        compactionId: "cmp1",
        content: { type: "text", text: "Goal: " },
      },
    ]);
    expect(cmp2).toEqual([
      { sessionUpdate: "compaction_update", compactionId: "cmp1", status: "completed" },
      {
        sessionUpdate: "compaction_summary_chunk",
        compactionId: "cmp1",
        content: { type: "text", text: "ship." },
      },
    ]);

    const errNotice = translateTurnItemToAcpUpdates(
      {
        id: "err1",
        type: "error",
        status: "failed",
        failure: { message: "Rate limit hit", detail: "Retry in 30s" },
      } as never,
      tracker,
    );
    expect(errNotice).toEqual([
      {
        sessionUpdate: "notice",
        severity: "error",
        title: "Rate limit hit",
        description: "Retry in 30s",
      },
    ]);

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

  test("user_input_request & secret_request build Tern form elicitations and parse answers", () => {
    const qItem = {
      id: "ui_1",
      type: "user_input_request",
      status: "pending",
      requestId: "req_ui_1",
      questions: [
        {
          id: "db",
          header: "Database",
          question: "Which database should we use?",
          options: [
            { label: "SQLite", value: "sqlite", description: "Embedded file" },
            { label: "Postgres", value: "pg" },
          ],
        },
        {
          id: "tags",
          header: "Features",
          question: "Select features",
          multiSelect: true,
          options: [
            { label: "Auth", value: "auth" },
            { label: "Metrics", value: "metrics" },
          ],
        },
      ],
    } as never;

    const params = buildUserInputElicitationParams("sess_1", qItem);
    expect(params.mode).toBe("form");
    const props = (params.requestedSchema as { properties: Record<string, unknown> }).properties;
    expect(props.db).toBeDefined();
    expect(props.db__other).toBeDefined();
    expect((props.tags as { type: string }).type).toBe("array");

    const parsed = parseUserInputElicitationResponse(qItem, {
      action: "accept",
      content: { db: "sqlite", db__other: "DuckDB", tags: ["auth", "metrics"] },
    });
    expect(parsed).toEqual({
      action: "accept",
      answers: { db: "DuckDB", tags: ["auth", "metrics"] },
    });

    const secItem = {
      id: "sec_1",
      type: "secret_request",
      secretStatus: "pending",
      label: "LINEAR_API_KEY",
      reason: "Needed to read issues",
    } as never;
    const secParams = buildSecretElicitationParams("sess_1", secItem);
    const secProps = (
      secParams.requestedSchema as { properties: Record<string, Record<string, unknown>> }
    ).properties;
    expect(secProps.secret?._meta).toEqual({ codex: { isSecret: true } });
    expect(
      parseSecretElicitationResponse(secItem, { action: "accept", content: { secret: "lin_123" } }),
    ).toEqual({
      type: "save",
      secret: "lin_123",
    });
    expect(parseSecretElicitationResponse(secItem, { action: "cancel" })).toEqual({
      type: "decline",
    });
  });

  test("buildUsageUpdate and buildTurnQuotaMeta extract context window and turn tokens", () => {
    const proj = {
      thread: mockShellSnapshot.threads[0]!,
      providerThreads: [
        {
          id: "pt_1",
          status: "active",
          contextUsage: {
            usedTokens: 42_000,
            maxTokens: 200_000,
            cost: 0.12,
          },
        },
      ],
      providerTurns: [
        {
          id: "turn_1",
          tokenUsage: {
            usedTokens: 9_500,
            inputTokens: 1_200,
            cachedInputTokens: 7_800,
            outputTokens: 400,
            reasoningOutputTokens: 100,
          },
        },
      ],
    } as unknown as OrchestrationV2ThreadProjection;

    expect(buildUsageUpdate(proj)).toEqual({
      sessionUpdate: "usage_update",
      used: 42_000,
      size: 200_000,
      cost: { amount: 0.12, currency: "USD" },
    });

    expect(
      buildTurnQuotaMeta(proj, { instanceId: "prov_claude", model: "claude-sonnet-4-5" }),
    ).toEqual({
      token_count: {
        totalTokens: 9_500,
        inputTokens: 1_200,
        cachedInputTokens: 7_800,
        outputTokens: 400,
        reasoningOutputTokens: 100,
      },
      model_usage: [{ model: "claude-sonnet-4-5", token_count: { totalTokens: 9_500 } }],
    });
  });
});

describe("Tern ACP settings installer", () => {
  test("install, status, and uninstall preserve unrelated settings cleanly", () => {
    const dir = mkdtempSync(join(tmpdir(), "t3-tern-acp-inst-"));
    const settingsPath = join(dir, "settings.json");
    try {
      writeFileSync(
        settingsPath,
        JSON.stringify({ theme: "System", agents: { auto_acp: false } }, null, 2),
      );
      const res = installTernAcpConfig({ settingsPath, commandPath: "/usr/local/bin/t3-tern" });
      expect(res.changed).toBe(true);
      expect(res.ownToolsAdded).toBe(true);

      const st = getTernAcpInstallStatus({ settingsPath });
      expect(st.installed).toBe(true);
      expect(st.ownTools).toBe(true);
      expect(st.command).toBe("/usr/local/bin/t3-tern");

      const raw = JSON.parse(readFileSync(settingsPath, "utf8")) as Record<string, unknown>;
      expect(raw.theme).toBe("System");
      expect((raw.agents as Record<string, unknown>).auto_acp).toBe(false);

      // Idempotent second install
      expect(
        installTernAcpConfig({ settingsPath, commandPath: "/usr/local/bin/t3-tern" }).changed,
      ).toBe(false);

      // Uninstall restores cleanly without touching auto_acp or theme
      expect(uninstallTernAcpConfig({ settingsPath }).removed).toBe(true);
      expect(getTernAcpInstallStatus({ settingsPath }).installed).toBe(false);
      const after = JSON.parse(readFileSync(settingsPath, "utf8")) as Record<string, unknown>;
      expect(after.theme).toBe("System");
      expect((after.agents as Record<string, unknown>).auto_acp).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("T3AcpServer end-to-end JSON-RPC stdio round-trips", () => {
  function createHarness(
    options: { readonly refuseDismiss?: string; readonly refuseOnce?: string } = {},
  ) {
    const refused = new Set<string>();
    const refuseFirst = (op: string) => {
      if (!options.refuseOnce || refused.has(op)) return;
      refused.add(op);
      throw new Error(options.refuseOnce);
    };
    const outbound: Record<string, unknown>[] = [];
    const threadListeners = new Map<string, (state: ThreadStreamState) => void>();
    const calls: { readonly op: string; readonly args: readonly unknown[] }[] = [];
    const itemBodies = new Map<string, Record<string, unknown> | Error>();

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
        refuseFirst("respondApproval");
        return { sequence: 4 };
      },
      respondUserInput: async (tid: ThreadId, reqId: string, answers: unknown) => {
        calls.push({ op: "respondUserInput", args: [tid, reqId, answers] });
        return { sequence: 10 };
      },
      dismissUserInput: async (tid: ThreadId, reqId: string) => {
        calls.push({ op: "dismissUserInput", args: [tid, reqId] });
        if (options.refuseDismiss) throw new Error(options.refuseDismiss);
        return { sequence: 11 };
      },
      answerSecretRequest: async (tid: ThreadId, itemId: string, payload: unknown) => {
        calls.push({ op: "answerSecretRequest", args: [tid, itemId, payload] });
        refuseFirst("answerSecretRequest");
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
      renameThread: async (tid: ThreadId, title: string) => {
        calls.push({ op: "renameThread", args: [tid, title] });
        return { sequence: 12 };
      },
      settleThread: async (tid: ThreadId) => {
        calls.push({ op: "settleThread", args: [tid] });
        return { sequence: 13 };
      },
      unsettleThread: async (tid: ThreadId) => {
        calls.push({ op: "unsettleThread", args: [tid] });
        return { sequence: 14 };
      },
      pinThread: async (tid: ThreadId) => {
        calls.push({ op: "pinThread", args: [tid] });
        return { sequence: 15 };
      },
      forkThread: async (tid: ThreadId, opts?: unknown) => {
        calls.push({ op: "forkThread", args: opts ? [tid, opts] : [tid] });
        return { threadId: "thr_forked_1" as ThreadId, sequence: 8 };
      },
      getTurnItem: async (tid: ThreadId, itemId: string) => {
        calls.push({ op: "getTurnItem", args: [tid, itemId] });
        const body = itemBodies.get(itemId);
        if (body instanceof Error) throw body;
        return body ?? null;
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

    return { server, outbound, calls, itemBodies, rpc, notify, replyClient, emitProjection };
  }

  test("handles initialize, quota, session/new, prompt, approvals, elicitations, live subagents, usage/titles, and cancel", async () => {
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

      // 3. session/new auto-matches cwd -> proj_a and emits _auth/status_update
      const created = (await h.rpc("session/new", { cwd: "/home/dev/t3-tern/src" })).result as {
        sessionId: string;
        configOptions: { id: string; currentValue: string }[];
      };
      expect(created.sessionId.startsWith("t3-new-")).toBe(true);
      expect(created.configOptions.find((o) => o.id === "project")?.currentValue).toBe("proj_a");
      expect(h.outbound.some((m) => m.method === "_auth/status_update")).toBe(true);

      // 4. _session/steering returns promptRequired when idle
      const idleSteer = (
        await h.rpc("_session/steering", {
          sessionId: created.sessionId,
          prompt: [{ type: "text", text: "steer while idle" }],
        })
      ).result as { outcome: string };
      expect(idleSteer.outcome).toBe("promptRequired");

      // 5. session/set_config_option updates mode, boolean fastMode, and extra select contextWindow
      const setMode = (
        await h.rpc("session/set_config_option", {
          sessionId: created.sessionId,
          configId: "mode",
          value: "plan",
        })
      ).result as { configOptions: { id: string; currentValue: string | boolean }[] };
      expect(setMode.configOptions.find((o) => o.id === "mode")?.currentValue).toBe("plan");

      const setFast = (
        await h.rpc("session/set_config_option", {
          sessionId: created.sessionId,
          configId: "opt:fastMode",
          type: "boolean",
          value: true,
        })
      ).result as { configOptions: { id: string; currentValue: string | boolean }[] };
      expect(setFast.configOptions.find((o) => o.id === "opt:fastMode")?.currentValue).toBe(true);

      const setCtx = (
        await h.rpc("session/set_config_option", {
          sessionId: created.sessionId,
          configId: "opt:contextWindow",
          value: "1m",
        })
      ).result as { configOptions: { id: string; currentValue: string | boolean }[] };
      expect(setCtx.configOptions.find((o) => o.id === "opt:contextWindow")?.currentValue).toBe(
        "1m",
      );

      // 6. session/prompt launches thread, streams thought + approval + question + secret + subagent
      const promptPromise = h.rpc("session/prompt", {
        sessionId: created.sessionId,
        prompt: [{ type: "text", text: "Build ACP adapter" }],
      });
      await Bun.sleep(10);
      expect(h.calls.some((c) => c.op === "launchThread")).toBe(true);

      h.emitProjection("thr_launched_1", {
        thread: { ...mockShellSnapshot.threads[0]!, title: "ACP Tight Integration" },
        providerThreads: [
          {
            id: "pt_1",
            status: "active",
            contextUsage: { usedTokens: 12_000, maxTokens: 200_000 },
          } as never,
        ],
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
          {
            position: 2,
            visibility: "local",
            sourceThreadId: "thr_launched_1",
            sourceItemId: "ui_1",
            item: {
              id: "ui_1",
              type: "user_input_request",
              status: "pending",
              requestId: "req_ui_7",
              questions: [
                {
                  id: "q1",
                  header: "Target",
                  question: "Pick target",
                  options: [{ label: "Tern", value: "tern" }],
                },
              ],
            } as never,
          },
          {
            position: 3,
            visibility: "local",
            sourceThreadId: "thr_launched_1",
            sourceItemId: "sec_1",
            item: {
              id: "sec_1",
              type: "secret_request",
              secretStatus: "pending",
              label: "API_TOKEN",
            } as never,
          },
          {
            position: 4,
            visibility: "local",
            sourceThreadId: "thr_launched_1",
            sourceItemId: "sub_1",
            item: {
              id: "sub_1",
              type: "subagent",
              subagentId: "node_sub_1",
              driver: "claudeAgent",
              title: "Codebase Researcher",
              prompt: "Find all ACP handlers",
              status: "running",
              result: null,
              childThreadId: "thr_child_1",
            } as never,
          },
        ],
      });
      await Bun.sleep(15);

      // Verify title sync & usage_update emitted
      expect(
        h.outbound.some(
          (m) =>
            m.method === "session/update" &&
            ((m.params as Record<string, unknown>).update as Record<string, unknown>)
              .sessionUpdate === "session_info_update" &&
            ((m.params as Record<string, unknown>).update as Record<string, unknown>).title ===
              "ACP Tight Integration",
        ),
      ).toBe(true);
      expect(
        h.outbound.some(
          (m) =>
            m.method === "session/update" &&
            ((m.params as Record<string, unknown>).update as Record<string, unknown>)
              .sessionUpdate === "usage_update",
        ),
      ).toBe(true);

      // Verify subagent_spawned emitted & child thread stream routes under child sessionId
      expect(
        h.outbound.some(
          (m) =>
            m.method === "session/update" &&
            ((m.params as Record<string, unknown>).update as Record<string, unknown>)
              .sessionUpdate === "subagent_spawned" &&
            ((m.params as Record<string, unknown>).update as Record<string, unknown>)
              .subagentSessionId === "thr_child_1",
        ),
      ).toBe(true);

      h.emitProjection("thr_child_1", {
        visibleTurnItems: [
          {
            position: 0,
            visibility: "local",
            sourceThreadId: "thr_child_1",
            sourceItemId: "cmsg_1",
            item: {
              id: "cmsg_1",
              type: "assistant_message",
              status: "completed",
              text: "Found 3 handlers.",
            } as never,
          },
        ],
      });
      await Bun.sleep(5);
      expect(
        h.outbound.some(
          (m) =>
            m.method === "session/update" &&
            (m.params as Record<string, unknown>).sessionId === "thr_child_1",
        ),
      ).toBe(true);

      // Cancelling subagent from `/agents` forwards stopThread(childThreadId)
      h.notify("session/cancel", { sessionId: "thr_child_1" });
      await Bun.sleep(5);
      expect(h.calls).toContainEqual({ op: "stopThread", args: ["thr_child_1"] });

      // Answer permission, user_input elicitation, and secret elicitation
      const permReq = h.outbound.find((m) => m.method === "session/request_permission");
      expect(permReq).toBeDefined();
      h.replyClient(permReq!.id as string, {
        outcome: { outcome: "selected", optionId: "accept" },
      });

      const elicitations = h.outbound.filter((m) => m.method === "elicitation/create");
      expect(elicitations).toHaveLength(2);
      h.replyClient(elicitations[0]!.id as string, {
        action: "accept",
        content: { q1: "tern" },
      });
      h.replyClient(elicitations[1]!.id as string, {
        action: "accept",
        content: { secret: "tok_abc" },
      });
      await Bun.sleep(15);

      expect(h.calls).toContainEqual({
        op: "respondApproval",
        args: ["thr_launched_1", "req_42", "accept"],
      });
      expect(h.calls).toContainEqual({
        op: "respondUserInput",
        args: ["thr_launched_1", "req_ui_7", { q1: "tern" }],
      });
      expect(h.calls).toContainEqual({
        op: "answerSecretRequest",
        args: ["thr_launched_1", "sec_1", { type: "save", secret: "tok_abc" }],
      });

      // Steer mid-turn -> injected via dispatchMode: "steer"
      const liveSteer = (
        await h.rpc("_session/steering", {
          sessionId: created.sessionId,
          prompt: [{ type: "text", text: "also add tests" }],
        })
      ).result as { outcome: string };
      expect(liveSteer.outcome).toBe("injected");

      // Complete run + subagent with turn token usage -> PromptResponse._meta.quota + subagent_state_update
      h.emitProjection("thr_launched_1", {
        providerTurns: [
          {
            id: "pturn_1",
            tokenUsage: { usedTokens: 4_200, inputTokens: 3_000, outputTokens: 1_200 },
          } as never,
        ],
        runs: [{ id: "run_1", status: "completed" } as never],
        visibleTurnItems: [
          {
            position: 4,
            visibility: "local",
            sourceThreadId: "thr_launched_1",
            sourceItemId: "sub_1",
            item: {
              id: "sub_1",
              type: "subagent",
              subagentId: "node_sub_1",
              driver: "claudeAgent",
              title: "Codebase Researcher",
              prompt: "Find all ACP handlers",
              status: "completed",
              result: "Done",
              childThreadId: "thr_child_1",
            } as never,
          },
          {
            position: 5,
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

      const promptRes = (await promptPromise).result as {
        stopReason: string;
        _meta?: { quota?: { token_count?: { totalTokens?: number } } };
      };
      expect(promptRes.stopReason).toBe("end_turn");
      expect(promptRes._meta?.quota?.token_count?.totalTokens).toBe(4_200);
      expect(
        h.outbound.some(
          (m) =>
            m.method === "session/update" &&
            ((m.params as Record<string, unknown>).update as Record<string, unknown>)
              .sessionUpdate === "subagent_state_update" &&
            ((m.params as Record<string, unknown>).update as Record<string, unknown>).state ===
              "completed",
        ),
      ).toBe(true);

      // 7. Local slash commands: /rename, /settle, /pin
      await h.rpc("session/prompt", {
        sessionId: created.sessionId,
        prompt: [{ type: "text", text: "/rename Renamed Thread" }],
      });
      expect(h.calls).toContainEqual({
        op: "renameThread",
        args: ["thr_launched_1", "Renamed Thread"],
      });

      await h.rpc("session/prompt", {
        sessionId: created.sessionId,
        prompt: [{ type: "text", text: "/settle" }],
      });
      expect(h.calls).toContainEqual({ op: "settleThread", args: ["thr_launched_1"] });

      await h.rpc("session/prompt", {
        sessionId: created.sessionId,
        prompt: [{ type: "text", text: "/pin" }],
      });
      expect(h.calls).toContainEqual({ op: "pinThread", args: ["thr_launched_1"] });

      // 8. External resolution withdraws an open permission sheet via $/cancel_request
      h.emitProjection("thr_launched_1", {
        visibleTurnItems: [
          {
            position: 6,
            visibility: "local",
            sourceThreadId: "thr_launched_1",
            sourceItemId: "ap_ext",
            item: {
              id: "ap_ext",
              type: "approval_request",
              status: "pending",
              requestId: "req_ext_1",
              command: "git status",
            } as never,
          },
        ],
      });
      await Bun.sleep(5);
      // Now resolve it externally (no longer pending in next projection)
      h.emitProjection("thr_launched_1", {
        visibleTurnItems: [
          {
            position: 5,
            visibility: "local",
            sourceThreadId: "thr_launched_1",
            sourceItemId: "msg_1",
            item: {
              id: "msg_1",
              runId: "run_1",
              type: "assistant_message",
              status: "completed",
              text: "ACP is ready.",
            } as never,
          },
          {
            position: 6,
            visibility: "local",
            sourceThreadId: "thr_launched_1",
            sourceItemId: "ap_ext",
            item: {
              id: "ap_ext",
              type: "approval_request",
              status: "completed",
              requestId: "req_ext_1",
              command: "git status",
            } as never,
          },
        ],
      });
      await Bun.sleep(5);
      expect(h.outbound.some((m) => m.method === "$/cancel_request")).toBe(true);

      // 9. session/list, message-cut session/fork (_meta.jetbrains.air.fork), session/cancel, session/delete
      const listed = (await h.rpc("session/list", { cwd: "/home/dev/t3-tern" })).result as {
        sessions: { sessionId: string }[];
      };
      expect(listed.sessions.map((s) => s.sessionId)).toEqual(["thr_existing"]);

      // Verify resolveForkRunId resolves by messageId and sha256 fingerprint
      const hasher = new Bun.CryptoHasher("sha256");
      hasher.update("ACP is ready.");
      const fp = `sha256:${hasher.digest("hex")}`;
      expect(
        resolveForkRunId(
          {
            visibleTurnItems: [
              {
                item: {
                  id: "msg_1",
                  messageId: "m_1",
                  runId: "run_1",
                  type: "assistant_message",
                  text: "ACP is ready.",
                },
              },
            ],
          } as never,
          {
            jetbrains: {
              air: {
                fork: {
                  version: 1,
                  messageId: "unknown",
                  messageFingerprint: fp,
                  messageOccurrence: 1,
                },
              },
            },
          },
        ),
      ).toBe("run_1");

      const forkPromise = h.rpc("session/fork", {
        sessionId: created.sessionId,
        _meta: { jetbrains: { air: { fork: { version: 1, messageId: "msg_1" } } } },
      });
      await Bun.sleep(5);
      h.emitProjection("thr_forked_1", { runs: [] });
      const forked = (await forkPromise).result as { sessionId: string };
      expect(forked.sessionId).toBe("thr_forked_1");
      expect(h.calls).toContainEqual({
        op: "forkThread",
        args: ["thr_launched_1", { runId: "run_1" }],
      });

      const cancelPrompt = h.rpc("session/prompt", {
        sessionId: created.sessionId,
        prompt: [{ type: "text", text: "Long task" }],
      });
      await Bun.sleep(10);
      h.notify("session/cancel", { sessionId: created.sessionId });
      await Bun.sleep(10);
      expect(h.calls).toContainEqual({ op: "stopThread", args: ["thr_launched_1"] });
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

  test("fetches the output and diffs T3 Code withholds from finished items", async () => {
    const h = createHarness();
    const threadId = mockShellSnapshot.threads[0]!.id;
    const row = (id: string, item: Record<string, unknown>, sourceThreadId: string = threadId) =>
      ({
        sourceThreadId,
        sourceItemId: id,
        item: { id, status: "completed", updatedAt: "t1", ...item },
      }) as never;
    const command = (id: string) => ({
      type: "command_execution",
      input: `run ${id}`,
      exitCode: 0,
      outputOmitted: true,
    });
    const rows = [
      row("cmd", command("cmd")),
      row("silent", command("silent")),
      row("gone", command("gone")),
      row("broken", { type: "file_change", fileName: "b.ts", operation: "edit" }),
      row("edit", { type: "file_change", fileName: "a.ts", operation: "edit" }),
      row("tool", {
        type: "dynamic_tool",
        toolName: "query",
        input: { summary: "select…" },
        outputOmitted: true,
      }),
    ];
    h.itemBodies.set("cmd", { ...command("cmd"), output: "193 pass" });
    h.itemBodies.set("silent", { ...command("silent"), output: "" });
    h.itemBodies.set("broken", new Error("socket closed"));
    h.itemBodies.set("edit", {
      type: "file_change",
      fileName: "a.ts",
      operation: "edit",
      diffStr: "@@ -1 +1 @@\n-old\n+new",
    });
    h.itemBodies.set("tool", {
      type: "dynamic_tool",
      input: { sql: "select 1" },
      output: "alpha",
    });
    const updatesFor = (id: string) =>
      h.outbound
        .map((m) => (m.params as { update?: Record<string, unknown> } | undefined)?.update)
        .filter((u) => u?.toolCallId === id);
    const fetched = () => h.calls.filter((c) => c.op === "getTurnItem").map((c) => c.args[1]);
    const text = (value: string) => [{ type: "content", content: { type: "text", text: value } }];

    try {
      const loading = h.rpc("session/load", { sessionId: threadId });
      await Bun.sleep(5);
      h.emitProjection(threadId, { visibleTurnItems: rows });
      await loading;
      await Bun.sleep(5);

      expect(fetched().sort()).toEqual(["broken", "cmd", "edit", "gone", "silent", "tool"]);
      const [announced, filled, ...extra] = updatesFor("cmd");
      expect(announced).toMatchObject({ title: "run cmd", rawInput: { command: "run cmd" } });
      expect(announced).not.toHaveProperty("rawOutput");
      expect(filled).toMatchObject({
        title: "run cmd",
        status: "completed",
        rawOutput: { output: "193 pass", exit_code: 0 },
      });
      expect(extra).toEqual([]);
      expect(updatesFor("silent").at(-1)?.rawOutput).toEqual({ output: "", exit_code: 0 });
      expect(updatesFor("gone").at(-1)?.rawOutput).toEqual({
        output: "This output is no longer available.",
        exit_code: 0,
      });
      expect(updatesFor("broken").at(-1)?.content).toEqual(
        text("Couldn't load the diff: socket closed."),
      );
      expect(updatesFor("edit").at(-1)?.content).toEqual([
        { type: "diff", path: "a.ts", oldText: "old", newText: "new", _meta: { kind: "edit" } },
      ]);
      expect(updatesFor("tool").at(-1)).toMatchObject({
        rawInput: { sql: "select 1" },
        content: text("alpha"),
      });

      // Later projections still carry the stripped items and must not blank what was sent.
      const sent = h.outbound.length;
      h.emitProjection(threadId, { visibleTurnItems: rows });
      await Bun.sleep(5);
      expect(h.outbound.length).toBe(sent);
      expect(fetched()).toHaveLength(6);

      // A resumed client already shows the old items; only what finishes afterwards is fetched.
      const resuming = h.rpc("session/resume", { sessionId: threadId });
      await Bun.sleep(5);
      h.emitProjection(threadId, { visibleTurnItems: rows });
      await resuming;
      h.itemBodies.set("late", { ...command("late"), output: "from the child" });
      h.emitProjection(threadId, {
        visibleTurnItems: [
          ...rows,
          row("agent", {
            type: "subagent",
            status: "running",
            childThreadId: "thr_child",
            title: "Child",
          }),
        ],
      });
      h.emitProjection("thr_child", {
        visibleTurnItems: [row("late", command("late"), "thr_child")],
      });
      await Bun.sleep(5);
      expect(fetched().slice(6)).toEqual(["late"]);
      expect(updatesFor("late").at(-1)?.rawOutput).toEqual({
        output: "from the child",
        exit_code: 0,
      });
      expect(h.outbound.at(-1)?.params).toMatchObject({ sessionId: "thr_child" });
    } finally {
      await h.server.close();
    }
  });

  test("brings back a question that needs an answer, and stops the turn when it is closed again", async () => {
    const h = createHarness({ refuseDismiss: "This question needs an answer." });
    const threadId = mockShellSnapshot.threads[0]!.id;
    const asked = () => h.outbound.filter((m) => m.method === "elicitation/create");
    const ops = () => h.calls.map((c) => c.op);
    try {
      const loading = h.rpc("session/load", { sessionId: threadId });
      await Bun.sleep(5);
      h.emitProjection(threadId, {
        visibleTurnItems: [
          {
            sourceThreadId: threadId,
            sourceItemId: "q",
            item: {
              id: "q",
              type: "user_input_request",
              status: "waiting",
              requestId: "req_q",
              questions: [
                {
                  id: "color",
                  question: "Which colour?",
                  allowCustomAnswer: false,
                  options: [{ label: "Green", value: "g" }],
                },
              ],
            },
          } as never,
        ],
      });
      await loading;
      expect(asked()).toHaveLength(1);
      const schema = (asked()[0]!.params as { requestedSchema: { properties: object } })
        .requestedSchema;
      expect(Object.keys(schema.properties)).toEqual(["color"]);

      h.replyClient(asked()[0]!.id as string, { action: "cancel" });
      await Bun.sleep(5);
      expect(asked()).toHaveLength(2);
      expect(ops()).toEqual(["dismissUserInput"]);
      expect(JSON.stringify(h.outbound)).toContain("Close the question again to stop the turn.");

      h.replyClient(asked()[1]!.id as string, { action: "cancel" });
      await Bun.sleep(5);
      expect(asked()).toHaveLength(2);
      expect(ops()).toEqual(["dismissUserInput", "stopThread"]);
    } finally {
      await h.server.close();
    }
  });

  test("asks again when an approval or secret reply is refused, without quoting the secret", async () => {
    const h = createHarness({ refuseOnce: 'Invalid value "hunter2".' });
    const threadId = mockShellSnapshot.threads[0]!.id;
    const asked = (method: string) => h.outbound.filter((m) => m.method === method);
    const row = (id: string, item: Record<string, unknown>) =>
      ({ sourceThreadId: threadId, sourceItemId: id, item: { id, ...item } }) as never;
    try {
      const loading = h.rpc("session/load", { sessionId: threadId });
      await Bun.sleep(5);
      h.emitProjection(threadId, {
        visibleTurnItems: [
          row("a", {
            type: "approval_request",
            status: "pending",
            requestId: "req_a",
            command: "ls",
          }),
          row("s", { type: "secret_request", secretStatus: "pending", label: "Token" }),
        ],
      });
      await loading;
      const allow = { outcome: { outcome: "selected", optionId: "accept" } };
      const save = { action: "accept", content: { secret: "hunter2" } };
      for (const attempt of [0, 1]) {
        h.replyClient(asked("session/request_permission")[attempt]!.id as string, allow);
        h.replyClient(asked("elicitation/create")[attempt]!.id as string, save);
        await Bun.sleep(5);
      }
      expect(asked("session/request_permission")).toHaveLength(2);
      expect(asked("elicitation/create")).toHaveLength(2);
      expect(h.calls.map((c) => c.op).sort()).toEqual([
        "answerSecretRequest",
        "answerSecretRequest",
        "respondApproval",
        "respondApproval",
      ]);
      const sent = JSON.stringify(h.outbound);
      expect(sent).toContain("Your decision was not accepted. Try again.");
      expect(sent).toContain("Your reply was not accepted. Try again.");
      expect(sent.match(/hunter2/g)).toHaveLength(1);
    } finally {
      await h.server.close();
    }
  });

  test("AcpJsonRpcConnection returns INVALID_REQUEST for id-only messages missing method and result/error", () => {
    const sent: Record<string, unknown>[] = [];
    const conn = new AcpJsonRpcConnection(
      {
        write(chunk) {
          for (const line of chunk.split("\n")) {
            if (line.trim()) sent.push(JSON.parse(line) as Record<string, unknown>);
          }
        },
      },
      { onRequest: async () => ({}) },
    );
    conn.feed(`${JSON.stringify({ jsonrpc: "2.0", id: 77 })}\n`);
    expect(sent).toEqual([
      {
        jsonrpc: "2.0",
        id: 77,
        error: { code: JSONRPC_ERRORS.INVALID_REQUEST, message: "Missing method" },
      },
    ]);
    conn.close();
  });

  test("buildSecretElicitationParams respects required: false and subagent handles promptOmitted", () => {
    const secParams = buildSecretElicitationParams("sess_1", {
      id: "sec_fields",
      type: "secret_request",
      secretStatus: "pending",
      label: "Creds",
      fields: [
        { name: "apiKey", label: "API Key", required: true },
        { name: "note", label: "Note", required: false, secret: false },
        { name: "optField", label: "Optional", optional: true },
      ],
    } as never);
    const schema = secParams.requestedSchema as { required?: string[] };
    expect(schema.required).toEqual(["apiKey"]);

    const tracker = new Map<string, TurnItemTrackingState>();
    const updates = translateTurnItemToAcpUpdates(
      {
        id: "sub_omitted",
        type: "subagent",
        status: "running",
        promptOmitted: true,
        prompt: undefined,
        title: undefined,
      } as never,
      tracker,
    );
    expect(updates).toHaveLength(1);
    expect(updates[0]?.title).toBe("Subagent");
  });

  test("handles initialize version sync, bare /rename, pre-thread fork/delete, idle cancel, and launch close", async () => {
    const h = createHarness();
    try {
      const init = (await h.rpc("initialize", { protocolVersion: 1 })).result as {
        agentInfo: { version: string };
      };
      expect(init.agentInfo.version).toBe("0.5.0");

      const created = (await h.rpc("session/new", { cwd: "/home/dev/t3-tern" })).result as {
        sessionId: string;
      };

      // Bare /rename emits warning notice without launching a thread
      const renameRes = (
        await h.rpc("session/prompt", {
          sessionId: created.sessionId,
          prompt: [{ type: "text", text: "/rename" }],
        })
      ).result as { stopReason: string };
      expect(renameRes.stopReason).toBe("end_turn");
      expect(h.calls.some((c) => c.op === "launchThread")).toBe(false);
      expect(
        h.outbound.some(
          (m) =>
            m.method === "session/update" &&
            ((m.params as Record<string, unknown>).update as Record<string, unknown>)
              .sessionUpdate === "notice",
        ),
      ).toBe(true);

      // Pre-thread session/fork rejects with INVALID_REQUEST without calling forkThread
      const forkErr = await h.rpc("session/fork", { sessionId: created.sessionId });
      expect((forkErr.error as { code: number }).code).toBe(JSONRPC_ERRORS.INVALID_REQUEST);
      expect(h.calls.some((c) => c.op === "forkThread")).toBe(false);

      // Pre-thread session/delete removes session locally without calling archiveThread("t3-new-...")
      await h.rpc("session/delete", { sessionId: created.sessionId });
      expect(h.calls.some((c) => c.op === "archiveThread")).toBe(false);

      // session/load seeds terminal subagents so they are not re-spawned, and child user_message doesn't suppress result fallback
      const loadPromise = h.rpc("session/load", { sessionId: "thr_existing" });
      await Bun.sleep(5);
      h.emitProjection("thr_existing", {
        runs: [{ id: "run_old", status: "completed" } as never],
        visibleTurnItems: [
          {
            position: 0,
            visibility: "local",
            sourceThreadId: "thr_existing",
            sourceItemId: "sub_old",
            item: {
              id: "sub_old",
              type: "subagent",
              status: "completed",
              prompt: "old task",
              childThreadId: "thr_child_old",
              result: "old done",
            } as never,
          },
        ],
      });
      await loadPromise;

      // Subsequent projection update must NOT re-emit subagent_spawned for thr_child_old
      const beforeSpawnCount = h.outbound.filter(
        (m) =>
          m.method === "session/update" &&
          ((m.params as Record<string, unknown>).update as Record<string, unknown>)
            .sessionUpdate === "subagent_spawned",
      ).length;
      h.emitProjection("thr_existing", {
        runs: [{ id: "run_old", status: "completed" } as never],
        visibleTurnItems: [
          {
            position: 0,
            visibility: "local",
            sourceThreadId: "thr_existing",
            sourceItemId: "sub_old",
            item: {
              id: "sub_old",
              type: "subagent",
              status: "completed",
              prompt: "old task",
              childThreadId: "thr_child_old",
              result: "old done",
            } as never,
          },
          {
            position: 1,
            visibility: "local",
            sourceThreadId: "thr_existing",
            sourceItemId: "sub_new",
            item: {
              id: "sub_new",
              type: "subagent",
              status: "running",
              prompt: undefined,
              promptOmitted: true,
              title: "Worker",
              childThreadId: "thr_child_new",
            } as never,
          },
        ],
      });
      await Bun.sleep(5);
      const spawnedIds = h.outbound
        .filter(
          (m) =>
            m.method === "session/update" &&
            ((m.params as Record<string, unknown>).update as Record<string, unknown>)
              .sessionUpdate === "subagent_spawned",
        )
        .map(
          (m) =>
            ((m.params as Record<string, unknown>).update as Record<string, unknown>)
              .subagentSessionId,
        );
      expect(spawnedIds.length).toBe(beforeSpawnCount + 1);
      expect(spawnedIds).not.toContain("thr_child_old");
      expect(spawnedIds).toContain("thr_child_new");

      // Emit only a user_message on the child thread (populates itemTracker, emits nothing), then complete with item.result
      h.emitProjection("thr_child_new", {
        visibleTurnItems: [
          {
            position: 0,
            visibility: "local",
            sourceThreadId: "thr_child_new",
            sourceItemId: "u1",
            item: { id: "u1", type: "user_message", text: "prompt" } as never,
          },
        ],
      });
      h.emitProjection("thr_existing", {
        runs: [{ id: "run_old", status: "completed" } as never],
        visibleTurnItems: [
          {
            position: 1,
            visibility: "local",
            sourceThreadId: "thr_existing",
            sourceItemId: "sub_new",
            item: {
              id: "sub_new",
              type: "subagent",
              status: "completed",
              prompt: undefined,
              promptOmitted: true,
              title: "Worker",
              childThreadId: "thr_child_new",
              result: "Fallback summary result",
            } as never,
          },
        ],
      });
      await Bun.sleep(5);
      expect(
        h.outbound.some(
          (m) =>
            m.method === "session/update" &&
            (m.params as Record<string, unknown>).sessionId === "thr_child_new" &&
            ((m.params as Record<string, unknown>).update as Record<string, unknown>)
              .sessionUpdate === "agent_message_chunk" &&
            (
              ((m.params as Record<string, unknown>).update as Record<string, unknown>)
                .content as Record<string, unknown>
            ).text === "Fallback summary result",
        ),
      ).toBe(true);

      // session/cancel resolves with cancelled even if no new run ever appears after stopThread
      const cancelNoRun = h.rpc("session/prompt", {
        sessionId: "thr_existing",
        prompt: [{ type: "text", text: "Cancel before run starts" }],
      });
      await Bun.sleep(10);
      h.notify("session/cancel", { sessionId: "thr_existing" });
      const cancelRes = (await cancelNoRun).result as { stopReason: string };
      expect(cancelRes.stopReason).toBe("cancelled");

      // session/prompt when thread already has an active run tracks that active run and resolves when it completes
      h.emitProjection("thr_existing", {
        runs: [
          { id: "run_old", status: "completed" } as never,
          { id: "run_active_existing", status: "running" } as never,
        ],
      });
      const steerPrompt = h.rpc("session/prompt", {
        sessionId: "thr_existing",
        prompt: [{ type: "text", text: "Steer existing active run" }],
      });
      await Bun.sleep(10);
      h.emitProjection("thr_existing", {
        runs: [
          { id: "run_old", status: "completed" } as never,
          { id: "run_active_existing", status: "completed" } as never,
        ],
      });
      expect(((await steerPrompt).result as { stopReason: string }).stopReason).toBe("end_turn");
    } finally {
      await h.server.close();
    }
  });

  test("closing a session while launchThread is in flight stops the created thread without leaking a subscription", async () => {
    const outbound: Record<string, unknown>[] = [];
    const stoppedIds: string[] = [];
    let subscribedCount = 0;
    let resolveLaunch!: (id: ThreadId) => void;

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
      subscribeThread: (): T3SubscriptionHandle => {
        subscribedCount += 1;
        return { close: async () => {} };
      },
      launchThread: () =>
        new Promise<ThreadId>((resolve) => {
          resolveLaunch = resolve;
        }),
      stopThread: async (tid: ThreadId) => {
        stoppedIds.push(tid);
        return { sequence: 1 };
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
              const w = waiters.get(String(parsed.id));
              if (w) {
                waiters.delete(String(parsed.id));
                w(parsed);
              }
            }
          }
        },
      },
    });

    let nextId = 1;
    const rpc = (method: string, params?: unknown) => {
      const id = nextId++;
      return new Promise<Record<string, unknown>>((resolve) => {
        waiters.set(String(id), resolve);
        server.feed(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
      });
    };

    try {
      const created = (await rpc("session/new", { cwd: "/home/dev/t3-tern" })).result as {
        sessionId: string;
      };
      const promptP = rpc("session/prompt", {
        sessionId: created.sessionId,
        prompt: [{ type: "text", text: "Start thread" }],
      });
      await Bun.sleep(10);

      // Close session while launchThread is still pending
      await rpc("session/close", { sessionId: created.sessionId });
      resolveLaunch("thr_orphaned_1" as ThreadId);
      const res = (await promptP).result as { stopReason: string };
      await Bun.sleep(10);

      expect(res.stopReason).toBe("cancelled");
      expect(stoppedIds).toEqual(["thr_orphaned_1"]);
      expect(subscribedCount).toBe(0);
    } finally {
      await server.close();
    }
  });

  test("session/set_config_option decodes ACP max effort back to Antigravity xhigh", async () => {
    const agyConfig: ServerConfig = {
      ...mockServerConfig,
      providers: [
        {
          instanceId: "prov_agy",
          driver: "antigravity",
          displayName: "Antigravity",
          status: "ready",
          enabled: true,
          models: [
            {
              slug: "gemini-4-neon",
              name: "Gemini Neon",
              capabilities: {
                optionDescriptors: [
                  {
                    id: "thought_level",
                    type: "select",
                    role: "reasoning",
                    label: "Thinking Level",
                    currentValue: "high",
                    options: [
                      { id: "low", label: "Low" },
                      { id: "medium", label: "Medium" },
                      { id: "high", label: "High" },
                      { id: "xhigh", label: "Extra" },
                    ],
                  },
                ],
              },
            },
          ],
        },
      ],
    } as unknown as ServerConfig;
    const savedSelections: ModelSelection[] = [];
    const agyShell: OrchestrationV2ShellSnapshot = {
      ...mockShellSnapshot,
      projects: [
        {
          ...mockShellSnapshot.projects[0]!,
          defaultModelSelection: { instanceId: "prov_agy", model: "gemini-4-neon" },
        },
      ],
    } as unknown as OrchestrationV2ShellSnapshot;
    const backend = {
      descriptor: {
        environmentId: "env_local",
        label: "local",
        serverVersion: "0.1.17",
        capabilities: {},
      },
      serverConfig: agyConfig,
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
        queueMicrotask(() => onSnapshot(agyShell));
        return { close: async () => {} };
      },
      waitForShellSnapshot: async () => agyShell,
      getServerConfig: async () => agyConfig,
      subscribeThread: (): T3SubscriptionHandle => ({ close: async () => {} }),
      launchThread: async (opts: { modelSelection: ModelSelection }) => {
        savedSelections.push(opts.modelSelection);
        return "thr_agy_1" as ThreadId;
      },
      setModelSelection: async (_tid: ThreadId, sel: ModelSelection) => {
        savedSelections.push(sel);
        return { sequence: 2 };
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
            if ("id" in parsed && !("method" in parsed)) {
              const w = waiters.get(String(parsed.id));
              if (w) {
                waiters.delete(String(parsed.id));
                w(parsed);
              }
            }
          }
        },
      },
    });
    let nextId = 1;
    const rpc = (method: string, params?: unknown) => {
      const id = nextId++;
      return new Promise<Record<string, unknown>>((resolve) => {
        waiters.set(String(id), resolve);
        server.feed(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
      });
    };

    try {
      const created = (await rpc("session/new", { cwd: "/home/dev/t3-tern" })).result as {
        sessionId: string;
        configOptions: Array<{ id: string; currentValue?: unknown }>;
      };
      expect(created.configOptions.find((o) => o.id === "effort")?.currentValue).toBe("high");

      const updated = (
        await rpc("session/set_config_option", {
          sessionId: created.sessionId,
          configId: "effort",
          value: "max",
        })
      ).result as { configOptions: Array<{ id: string; currentValue?: unknown }> };
      expect(updated.configOptions.find((o) => o.id === "effort")?.currentValue).toBe("max");

      // Launching a thread passes T3's real `xhigh` value (not synthetic `max`)
      void rpc("session/prompt", {
        sessionId: created.sessionId,
        prompt: [{ type: "text", text: "Think deeply" }],
      });
      await Bun.sleep(20);
      expect(savedSelections[0]).toEqual({
        instanceId: "prov_agy",
        model: "gemini-4-neon",
        options: [{ id: "thought_level", value: "xhigh" }],
      });
    } finally {
      await server.close();
    }
  });
});
