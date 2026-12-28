import { describe, expect, test } from "bun:test";
import { Node, plain } from "@stencil-hq/tern";
import { buildConfigOptions } from "../src/acp/translate.ts";
import type { ServerConfig, ThreadId } from "../src/t3/contracts.ts";

import {
  applyEffortChoice,
  applyFastModeToggle,
  applyModelOptionValue,
  deriveContextMeterProps,
  extractLatestTodoPhases,
  extractPendingBackgroundTasks,
  extractSubagentTitle,
  formatBackgroundTasksTitle,
  mapEffortToGlyphLevel,
  renderMinimalSubagentStrip,
  renderOmpActivityRow,
  renderOmpQueuedRunsRow,
  renderOmpWorkTapeOverlay,
  renderRuntimeModeSelect,
  renderSubagentsSheet,
  resolveEffortControl,
  resolveExtraModelOptions,
  resolveFastModeControl,
  resolveModelDisplayLabel,
  resolveProviderCapabilities,
} from "../src/ui/composer/ompDock.tsx";
import { pickViaCliTool } from "../src/ui/composer/filePicker.ts";
import { renderThreadPrefs } from "../src/ui/overlays/prefsModal.tsx";

describe("Tern native omp dock and prefs components", () => {
  test("renders omp.hud.activity with starburst spinner, shimmer, and elapsed", () => {
    const el = renderOmpActivityRow({
      running: true,
      startedAtMs: Date.now() - 4000,
      projection: null,
      onStop: () => {},
    });
    expect(el).toBeInstanceOf(Node);
    const json = (el as unknown as Node).toJSON();
    expect(json.k).toBe("row");
    expect(json.p?.role).toBe("omp.hud.activity");

    const compactingEl = renderOmpActivityRow({
      running: false,
      startedAtMs: Date.now() - 2000,
      projection: {
        thread: { status: "idle" },
        runs: [],
        plans: [],
        providerThreads: [],
        turnItems: [],
        visibleTurnItems: [
          {
            sourceItemId: "comp_live",
            item: { type: "compaction", status: "running", updatedAt: "2026-12-22T03:00:00Z" },
          },
        ],
      } as never,
      onStop: () => {},
    });
    expect(compactingEl).toBeInstanceOf(Node);
    expect(JSON.stringify((compactingEl as unknown as Node).toJSON())).toContain(
      "Compacting context…",
    );

    const prepEl = renderOmpActivityRow({
      running: true,
      startedAtMs: Date.now() - 1000,
      projection: {
        thread: { status: "preparing" },
        runs: [{ id: "r1", status: "preparing", workspacePreparation: { type: "worktree" } }],
        plans: [],
        providerThreads: [],
        turnItems: [],
        visibleTurnItems: [],
      } as never,
      onStop: () => {},
    });
    expect(JSON.stringify((prepEl as unknown as Node).toJSON())).toContain("Setting up worktree…");

    const idleCompEl = renderOmpActivityRow({
      running: true,
      startedAtMs: Date.now() - 1000,
      projection: {
        thread: { status: "running" },
        runs: [{ id: "r2", status: "running" }],
        plans: [],
        providerThreads: [],
        turnItems: [],
        visibleTurnItems: [
          {
            sourceItemId: "u_comp",
            item: {
              type: "user_message",
              runId: "r2",
              text: "/compact",
              idleCompaction: "beforeCacheExpires",
              status: "completed",
            },
          },
        ],
      } as never,
      onStop: () => {},
    });
    expect(JSON.stringify((idleCompEl as unknown as Node).toJSON())).toContain(
      "Compacting before the cache expires…",
    );
  });

  test("extractLatestTodoPhases hides stale todo lists from ended runs and maps running to active", () => {
    const staleProjection = {
      runs: [
        { id: "run-42", ordinal: 42, status: "completed" },
        { id: "run-44", ordinal: 44, status: "running" },
      ],
      plans: [
        {
          id: "plan-42",
          runId: "run-42",
          reportedByRunId: "run-42",
          kind: "todo_list",
          status: "active",
          steps: [{ id: "s1", text: "Old task", status: "running" }],
        },
      ],
      visibleTurnItems: [],
    } as never;
    expect(extractLatestTodoPhases(staleProjection)).toBeNull();

    const liveProjection = {
      runs: [{ id: "run-44", ordinal: 44, status: "running" }],
      plans: [
        {
          id: "plan-44",
          runId: "run-44",
          reportedByRunId: "run-44",
          kind: "todo_list",
          status: "active",
          steps: [
            { id: "s1", text: "Done task", status: "completed" },
            { id: "s2", text: "Current task", status: "running" },
          ],
        },
      ],
      visibleTurnItems: [],
    } as never;
    const phases = extractLatestTodoPhases(liveProjection);
    expect(phases).not.toBeNull();
    expect(phases![0]!.items?.map((i) => i.status)).toEqual(["done", "active"]);

    const allDoneProjection = {
      runs: [{ id: "run-44", ordinal: 44, status: "running" }],
      plans: [
        {
          id: "plan-44",
          runId: "run-44",
          reportedByRunId: "run-44",
          kind: "todo_list",
          status: "active",
          steps: [
            { id: "s1", text: "Done 1", status: "completed" },
            { id: "s2", text: "Done 2", status: "completed" },
          ],
        },
      ],
      visibleTurnItems: [],
    } as never;
    expect(extractLatestTodoPhases(allDoneProjection)).toBeNull();
  });

  test("renders quiet runtime mode button across all permission modes", () => {
    const sel = renderRuntimeModeSelect({
      value: "auto-accept-edits",
      onOpen: () => {},
    });
    expect(sel).toBeInstanceOf(Node);
    const json = (sel as unknown as Node).toJSON();
    expect(json.k).toBe("button");
    expect(json.p?.variant).toBe("quiet");
    expect(json.p?.text).toBe("Auto");

    const disambiguated = (
      renderRuntimeModeSelect({
        value: "auto-accept-edits",
        supportedModes: ["approval-required", "auto-accept-edits", "auto", "full-access"],
        onOpen: () => {},
      }) as unknown as Node
    ).toJSON();
    expect(disambiguated.p?.text).toBe("Auto edits");

    const autoMode = (
      renderRuntimeModeSelect({
        value: "auto",
        supportedModes: ["approval-required", "auto-accept-edits", "auto", "full-access"],
        onOpen: () => {},
      }) as unknown as Node
    ).toJSON();
    expect(autoMode.p?.text).toBe("Auto");

    const fullMode = (
      renderRuntimeModeSelect({
        value: "full-access",
        onOpen: () => {},
      }) as unknown as Node
    ).toJSON();
    expect(fullMode.p?.text).toBe("Full");
    expect(fullMode.p?.tone).toBe("warning");
  });

  test("renders native Tern prefs sheet and ACP configOptions respecting provider permission capabilities", () => {
    const prefs = renderThreadPrefs({
      environmentLabel: "dev-workstation",
      serverUrl: "http://127.0.0.1:3774",
      viaMux: true,
      modelLabel: "gemini-4-neon",
      runtimeMode: "auto",
      supportedRuntimeModes: ["approval-required", "auto-accept-edits", "auto", "full-access"],
      interactionMode: "default",
      supportsPlanMode: false,
      isSettled: false,
      page: "thread",
      onPage: () => {},
      callbacks: {
        onChangeRuntimeMode: () => {},
        onTogglePlanMode: () => {},
        onOpenModelPicker: () => {},
        onToggleSettle: () => {},
        onClose: () => {},
      },
    });
    expect(prefs).toBeInstanceOf(Node);
    const json = (prefs as unknown as Node).toJSON();
    expect(json.k).toBe("prefs");
    expect(plain(prefs as unknown as Node)).toContain("T3 Code Preferences");
    const serialized = JSON.stringify(json);
    expect(serialized).toContain('"value":"auto"');
    expect(serialized).not.toContain('"id":"plan_mode"');

    const cfg: ServerConfig = {
      environment: {
        environmentId: "env1" as never,
        label: "local",
        serverVersion: "0.1.17",
        capabilities: {},
      },
      providers: [
        {
          instanceId: "agy" as never,
          driver: "antigravity",
          enabled: true,
          status: "ready",
          auth: { status: "authenticated" },
          showInteractionModeToggle: false,
          supportedRuntimeModes: ["approval-required", "auto-accept-edits", "auto", "full-access"],
          models: [{ slug: "gemini-4-neon", name: "Gemini Neon" }],
          skills: [],
          slashCommands: [],
        },
        {
          instanceId: "claude" as never,
          driver: "claudeAgent",
          enabled: true,
          status: "ready",
          auth: { status: "authenticated" },
          showInteractionModeToggle: true,
          models: [{ slug: "claude-sonnet-4-6", name: "Claude Sonnet 4.6" }],
          skills: [],
          slashCommands: [],
        },
        {
          instanceId: "kiro" as never,
          driver: "kiro",
          enabled: true,
          status: "ready",
          auth: { status: "authenticated" },
          showInteractionModeToggle: false,
          supportedRuntimeModes: ["approval-required", "full-access"],
          models: [{ slug: "kiro-default", name: "Kiro" }],
          skills: [],
          slashCommands: [],
        },
      ],
    };

    const agyOpts = buildConfigOptions({
      serverConfig: cfg,
      modelSelection: { instanceId: "agy" as never, model: "gemini-4-neon" },
      interactionMode: "default",
      runtimeMode: "auto",
      projects: [],
      projectId: null,
      workspaceMode: "root",
      isPreThread: false,
    });
    const agyRuntime = agyOpts.find((o) => o.id === "runtime");
    expect(
      agyRuntime?.type === "select"
        ? agyRuntime.options.map((o) => ("value" in o ? o.value : ""))
        : [],
    ).toEqual(["approval-required", "auto-accept-edits", "auto", "full-access"]);
    expect(agyOpts.find((o) => o.id === "mode")).toBeUndefined();

    // Omitted supportedRuntimeModes means all 4 T3 Code runtime modes are supported (including "auto")
    const claudeOpts = buildConfigOptions({
      serverConfig: cfg,
      modelSelection: { instanceId: "claude" as never, model: "claude-sonnet-4-6" },
      interactionMode: "default",
      runtimeMode: "auto-accept-edits",
      projects: [],
      projectId: null,
      workspaceMode: "root",
      isPreThread: false,
    });
    const claudeRuntime = claudeOpts.find((o) => o.id === "runtime");
    expect(
      claudeRuntime?.type === "select"
        ? claudeRuntime.options.map((o) => ("value" in o ? o.value : ""))
        : [],
    ).toEqual(["approval-required", "auto-accept-edits", "auto", "full-access"]);
    expect(claudeOpts.find((o) => o.id === "mode")).toBeDefined();

    // Explicit provider subset (e.g. Kiro) restricts to declared modes
    const kiroOpts = buildConfigOptions({
      serverConfig: cfg,
      modelSelection: { instanceId: "kiro" as never, model: "kiro-default" },
      interactionMode: "default",
      runtimeMode: "approval-required",
      projects: [],
      projectId: null,
      workspaceMode: "root",
      isPreThread: false,
    });
    const kiroRuntime = kiroOpts.find((o) => o.id === "runtime");
    expect(
      kiroRuntime?.type === "select"
        ? kiroRuntime.options.map((o) => ("value" in o ? o.value : ""))
        : [],
    ).toEqual(["approval-required", "full-access"]);
  });

  test("deriveContextMeterProps handles JSON-serialized ISO timestamps without throwing", () => {
    const fakeProjection = {
      thread: {
        id: "t1",
        activeProviderThreadId: "pt1",
        modelSelection: { instanceId: "p1", model: "m1" },
      },
      providerThreads: [
        {
          id: "pt1",
          updatedAt: "2026-12-21T13:00:00.000Z",
          contextUsage: {
            usedTokens: 170_000,
            maxTokens: 1_000_000,
          },
        },
      ],
      providerTurns: [],
      runs: [],
      attempts: [],
      contextTransfers: [],
      visibleTurnItems: [
        {
          sourceItemId: "c1",
          item: {
            type: "compaction",
            status: "completed",
            providerThreadId: "pt1",
            afterTokenCount: 150_000,
            beforeTokenCount: 600_000,
            updatedAt: "2026-12-21T13:05:00.000Z",
            completedAt: "2026-12-21T13:05:00.000Z",
          },
        },
      ],
    } as unknown as Parameters<typeof deriveContextMeterProps>[0];

    const meter = deriveContextMeterProps(fakeProjection);
    expect(meter).not.toBeNull();
    expect(meter!.label).toBe("15%");
    expect(meter!.total).toBe("1M");
  });

  test("renders interactive Work Tape overlay for subagents", () => {
    const fakeProjection = {
      subagents: [
        {
          id: "sa1",
          origin: "app_owned",
          driver: "antigravity",
          status: "running",
          prompt: "Audit authentication flow",
          childThreadId: "child-1",
          startedAt: "2026-12-21T13:00:00.000Z",
        },
        {
          id: "sa2",
          origin: "app_owned",
          driver: "codex",
          status: "completed",
          prompt: "Update the docs",
          childThreadId: "child-2",
          startedAt: "2026-12-21T13:01:00.000Z",
          completedAt: "2026-12-21T13:02:00.000Z",
        },
        {
          id: "sa3",
          origin: "app_owned",
          driver: "codex",
          status: "failed",
          prompt: "Run the build",
          childThreadId: null,
          remoteChild: { threadId: "child-3", label: "vps" },
          startedAt: "2026-12-21T13:00:30.000Z",
          completedAt: "2026-12-21T13:01:00.000Z",
        },
      ],
    } as unknown as Parameters<typeof renderOmpWorkTapeOverlay>[0]["projection"];
    const events: string[] = [];
    const childShellsById = new Map([["child-2" as ThreadId, { title: "Docs refresh" }]]);

    const tape = renderOmpWorkTapeOverlay({
      projection: fakeProjection,
      childShellsById,
      onOpenChildThread: () => {},
      onRetry: (prompt) => events.push(prompt),
      onClose: () => events.push("close"),
    }) as unknown as Node;
    const tapeJson = tape.toJSON();
    expect(tapeJson.k).toBe("overlay");
    expect(tapeJson.p?.role).toBe("omp.overlay.tape");

    const collect = (value: unknown, role: string, prop: string): unknown[] => {
      if (value === null || typeof value !== "object") return [];
      const p = (value as { p?: Record<string, unknown> }).p;
      const own = p?.role === role ? [p[prop]] : [];
      return [...own, ...Object.values(value).flatMap((v) => collect(v, role, prop))];
    };
    expect(collect(tapeJson, "omp.tape.lane", "name")).toEqual([
      "Run the build · vps",
      "Audit authentication flow",
      "Docs refresh",
    ]);
    const tray = renderMinimalSubagentStrip({
      projection: fakeProjection,
      childShellsById,
      onOpenSheet: () => {},
      onOpenChildThread: () => {},
    }) as unknown as Node;
    expect(collect(tray.toJSON(), "omp.tray.card", "ref")).toEqual(["sa3", "sa1", "sa2"]);

    const retry = (value: string) => {
      const tapeNode = tape.children?.[0] as unknown as Node;
      void tapeNode.handlers?.onAction?.["tray.retry"]?.({ value } as never);
    };
    retry("child-1");
    expect(events).toEqual([]);
    retry("child-3");
    expect(events).toEqual([
      "close",
      'The subagent "Run the build · vps" (thread child-3) failed. Please run that task again.',
    ]);
  });

  test("resolves reasoning effort control, maps glyph levels, and updates modelSelection options", () => {
    expect(mapEffortToGlyphLevel("low")).toBe("low");
    expect(mapEffortToGlyphLevel("medium")).toBe("medium");
    expect(mapEffortToGlyphLevel("high")).toBe("high");
    expect(mapEffortToGlyphLevel("xhigh")).toBe("xhigh");
    expect(mapEffortToGlyphLevel("extra_high")).toBe("xhigh");
    expect(mapEffortToGlyphLevel("max")).toBe("max");
    expect(mapEffortToGlyphLevel("off")).toBe("off");

    const fakeConfig = {
      providers: [
        {
          instanceId: "claude-1",
          driver: "claudeAgent",
          models: [
            {
              slug: "claude-opus-4-6",
              name: "Claude Opus 4.6",
              capabilities: {
                optionDescriptors: [
                  {
                    id: "effort",
                    label: "Effort",
                    type: "select",
                    role: "reasoning",
                    options: [
                      { id: "low", label: "Low" },
                      { id: "medium", label: "Medium", isDefault: true },
                      { id: "high", label: "High" },
                      { id: "max", label: "Max" },
                    ],
                  },
                ],
              },
            },
          ],
        },
      ],
    } as unknown as Parameters<typeof resolveEffortControl>[0];

    const sel = {
      instanceId: "claude-1",
      model: "claude-opus-4-6",
      options: [{ id: "effort", value: "high" }],
    } as unknown as NonNullable<Parameters<typeof resolveEffortControl>[1]>;

    const ctrl = resolveEffortControl(fakeConfig, sel);
    expect(ctrl).not.toBeNull();
    expect(ctrl!.currentId).toBe("high");
    expect(ctrl!.currentLabel).toBe("High");
    expect(ctrl!.glyphLevel).toBe("high");
    expect(ctrl!.choices.map((c) => c.id)).toEqual(["low", "medium", "high", "max"]);

    const updated = applyEffortChoice(sel, ctrl!.descriptor, "max");
    expect(updated.options).toEqual([{ id: "effort", value: "max" }]);
    expect(resolveModelDisplayLabel(fakeConfig, sel)).toBe("Opus 4.6");
  });

  test("resolves fast mode toggle when supported by model capabilities", () => {
    const fakeConfig = {
      providers: [
        {
          instanceId: "claude-1",
          driver: "claudeAgent",
          models: [
            {
              slug: "claude-opus-4-6",
              name: "Claude Opus 4.6",
              capabilities: {
                optionDescriptors: [
                  { id: "fastMode", label: "Fast Mode", type: "boolean", currentValue: false },
                ],
              },
            },
          ],
        },
      ],
    } as unknown as Parameters<typeof resolveFastModeControl>[0];
    const sel = {
      instanceId: "claude-1",
      model: "claude-opus-4-6",
      options: [],
    } as unknown as NonNullable<Parameters<typeof resolveFastModeControl>[1]>;

    const fast = resolveFastModeControl(fakeConfig, sel);
    expect(fast).not.toBeNull();
    expect(fast!.active).toBe(false);
    const next = applyFastModeToggle(sel, fast!);
    expect(next.options).toEqual([{ id: "fastMode", value: true }]);
  });

  test("resolves extra per-model options (contextWindow, ultracode, boolean thinking) and provider capabilities", () => {
    const serverConfig = {
      providers: [
        {
          instanceId: "claudeAgent",
          driver: "claudeAgent",
          showInteractionModeToggle: false,
          supportedRuntimeModes: ["auto-accept-edits", "full-access"],
          models: [
            {
              slug: "claude-opus-4-7",
              name: "Claude Opus 4.7",
              capabilities: {
                optionDescriptors: [
                  {
                    id: "effort",
                    label: "Effort",
                    type: "select",
                    role: "reasoning",
                    options: [
                      { id: "medium", label: "Medium" },
                      { id: "high", label: "High", isDefault: true },
                    ],
                  },
                  {
                    id: "fastMode",
                    label: "Fast",
                    type: "boolean",
                    defaultValue: false,
                  },
                  {
                    id: "contextWindow",
                    label: "Context window",
                    type: "select",
                    options: [
                      { id: "200k", label: "200k", isDefault: true },
                      { id: "1m", label: "1M" },
                    ],
                  },
                  {
                    id: "ultracode",
                    label: "Ultracode",
                    type: "boolean",
                    defaultValue: false,
                  },
                ],
              },
            },
          ],
        },
      ],
    } as never;

    const sel = { instanceId: "claudeAgent", model: "claude-opus-4-7" } as never;
    const extras = resolveExtraModelOptions(serverConfig, sel);
    expect(extras.map((e) => e.id)).toEqual(["contextWindow", "ultracode"]);
    expect(extras[0]).toMatchObject({ kind: "select", currentId: "200k" });
    expect(extras[1]).toMatchObject({ kind: "boolean", value: false });

    const updated = applyModelOptionValue(sel, "contextWindow", "1m");
    expect(updated.options).toEqual([{ id: "contextWindow", value: "1m" }]);
    const extrasAfter = resolveExtraModelOptions(serverConfig, updated);
    expect(extrasAfter[0]).toMatchObject({ kind: "select", currentId: "1m" });

    const caps = resolveProviderCapabilities(serverConfig, sel);
    expect(caps.supportsPlanMode).toBe(false);
    expect(caps.supportedRuntimeModes).toEqual(["auto-accept-edits", "full-access"]);
  });

  test("renders queued runs row with Steer now and Cancel buttons", () => {
    const promoted: Array<[string, string]> = [];
    const cancelled: string[] = [];
    const projection = {
      runs: [
        { id: "run-active", status: "running" },
        { id: "run-q1", status: "queued", promptText: "Also update the README" },
      ],
    } as never;

    const el = renderOmpQueuedRunsRow({
      projection,
      onPromoteToSteer: (qId, tId) => promoted.push([qId, tId]),
      onCancelQueuedRun: (qId) => cancelled.push(qId),
    });
    expect(el).toBeInstanceOf(Node);
    const node = el as unknown as Node;
    const json = JSON.stringify(node.toJSON());
    expect(json).toContain("1 queued");
    expect(json).toContain("Also update the README");
    expect(json).toContain("Steer now");
    expect(node.toJSON().p?.actions).toEqual({ swipe: { left: "cancel-queued" } });
    void node.handlers?.onAction?.["cancel-queued"]?.({} as never);
    expect(promoted).toEqual([]);
    expect(cancelled).toEqual(["run-q1"]);
  });

  test("extracts clean subagent titles and renders minimal T3-style agents strip + slide-over sheet", () => {
    expect(
      extractSubagentTitle("## Task\nFix the accepted findings of phase A", "claudeAgent"),
    ).toBe("Fix the accepted findings of phase A");
    expect(extractSubagentTitle("raw prompt", "claudeAgent", "Subagent: Audit CSS tokens")).toBe(
      "Audit CSS tokens",
    );

    const projection = {
      subagents: [
        {
          id: "sa-1",
          origin: "app_owned",
          driver: "claudeAgent",
          childThreadId: "child-1",
          prompt: "## Task\nFix the accepted findings of phase A",
          status: "running",
          startedAt: "2026-12-21T10:00:00.000Z",
          completedAt: null,
          result: null,
        },
        {
          id: "sa-2",
          origin: "app_owned",
          driver: "claudeAgent",
          childThreadId: "child-2",
          prompt: "Implement task 5 of the plan",
          status: "failed",
          startedAt: "2026-12-21T09:50:00.000Z",
          completedAt: "2026-12-21T09:55:00.000Z",
          result: null,
        },
      ],
    } as never;

    const strip = renderMinimalSubagentStrip({
      projection,
      onOpenSheet: () => {},
      onOpenChildThread: () => {},
      onStopChildThread: () => {},
    });
    expect(strip).toBeInstanceOf(Node);
    const stripJson = JSON.stringify((strip as unknown as Node).toJSON());
    expect(stripJson).toContain("Fix the accepted findings of phase A");
    expect(stripJson).toContain("2 agents");
    expect(stripJson).toContain("1 failed");
    expect(stripJson).not.toContain("claudeAgent");

    const sheet = renderSubagentsSheet({
      projection,
      filter: "all",
      onFilter: () => {},
      onToggleExpand: () => {},
      onOpenChildThread: () => {},
      onStopChildThread: () => {},
      onClose: () => {},
    });
    expect(sheet).toBeInstanceOf(Node);
    const sheetJson = JSON.stringify((sheet as unknown as Node).toJSON());
    expect(sheetJson).toContain("Subagents");
    expect(sheetJson).toContain("Fix the accepted findings of phase A");
    expect(sheetJson).toContain("Implement task 5 of the plan");
    expect(sheetJson).toContain('"outside":"close"');
    expect(sheetJson).toContain('"transition":"layout"');
    expect(sheetJson).toContain('"motionKey":"ag_sa-1"');
  });

  test("renders Waiting & Watching PR background-task strips and expandable Details", () => {
    const commandOnly = [
      {
        taskId: "ba7h0hngh",
        kind: "command" as const,
        awaited: true,
        description: "Run the full flake check on nixpkgs unstable",
        command: "nix flake check -L --keep-going",
      },
    ];
    const prWatches = [
      {
        taskId: "pull-request-watch:github.com/org/repo#4398",
        kind: "monitor" as const,
        awaited: true,
        description: "Watching pull request #4398",
      },
      {
        taskId: "pull-request-watch:github.com/org/repo#4436",
        kind: "monitor" as const,
        awaited: true,
        description: "Watching pull request #4436",
      },
    ];
    const extracted = extractPendingBackgroundTasks(null, commandOnly);
    expect(extracted.length).toBe(1);
    expect(extracted[0]!.taskId).toBe("ba7h0hngh");

    const title = formatBackgroundTasksTitle(extracted, true);
    expect(title.title).toBe("Waiting · Run the full flake check on nixpkgs unstable");
    expect(title.icon).toBe("terminal");

    // Single and multiple PR-watch tasks stay visible with natural "Watching …" copy
    const singlePr = extractPendingBackgroundTasks(null, [prWatches[0]!]);
    expect(singlePr.length).toBe(1);
    expect(formatBackgroundTasksTitle(singlePr, true)).toEqual({
      title: "Watching pull request #4398",
      icon: "pr",
    });
    const multiPr = extractPendingBackgroundTasks(null, prWatches);
    expect(multiPr.length).toBe(2);
    expect(formatBackgroundTasksTitle(multiPr, true)).toEqual({
      title: "Watching 2 pull requests",
      icon: "pr",
    });
    const mixed = extractPendingBackgroundTasks(null, [...prWatches, ...commandOnly]);
    expect(formatBackgroundTasksTitle(mixed, true).title).toBe(
      "Waiting on 1 command, 2 pull requests",
    );

    const collapsed = renderOmpActivityRow({
      running: false,
      startedAtMs: null,
      projection: null,
      pendingBackgroundTasks: commandOnly,
      waitingStartedAtMs: Date.now() - 683_000,
      bgDetailsOpen: false,
      onToggleBgDetails: () => {},
      onStop: () => {},
    });
    expect(collapsed).toBeInstanceOf(Node);
    const collapsedJson = JSON.stringify((collapsed as unknown as Node).toJSON());
    expect(collapsedJson).toContain("Waiting · Run the full flake check on nixpkgs unstable");
    expect(collapsedJson).toContain("Details");
    expect(collapsedJson).toContain("Stop");
    expect(collapsedJson).not.toContain("nix flake check -L --keep-going");

    const expanded = renderOmpActivityRow({
      running: false,
      startedAtMs: null,
      projection: null,
      pendingBackgroundTasks: commandOnly,
      waitingStartedAtMs: Date.now() - 683_000,
      bgDetailsOpen: true,
      onToggleBgDetails: () => {},
      onStop: () => {},
    });
    const expandedJson = JSON.stringify((expanded as unknown as Node).toJSON());
    expect(expandedJson).toContain("Hide details");
    expect(expandedJson).toContain("nix flake check -L --keep-going");
  });

  test("handles plain-object modelSelection.options in all readers and writers without losing sibling keys", () => {
    const serverConfig = {
      providers: [
        {
          instanceId: "claude-1",
          driver: "claudeAgent",
          models: [
            {
              slug: "claude-opus-4-7",
              name: "Claude Opus 4.7",
              capabilities: {
                optionDescriptors: [
                  {
                    id: "effort",
                    label: "Effort",
                    type: "select",
                    role: "reasoning",
                    options: [
                      { id: "low", label: "Low" },
                      { id: "medium", label: "Medium", isDefault: true },
                      { id: "high", label: "High" },
                    ],
                  },
                  {
                    id: "fastMode",
                    label: "Fast",
                    type: "boolean",
                    currentValue: false,
                  },
                  {
                    id: "contextWindow",
                    label: "Context window",
                    type: "select",
                    options: [
                      { id: "200k", label: "200k", isDefault: true },
                      { id: "1m", label: "1M" },
                    ],
                  },
                ],
              },
            },
          ],
        },
      ],
    } as never;

    // Plain object missing `effort` (forces fallback to getDescriptorStringValue) while setting sibling keys
    const plainObjSelection = {
      instanceId: "claude-1",
      model: "claude-opus-4-7",
      options: { fastMode: true, contextWindow: "1m" },
    } as never;

    const effort = resolveEffortControl(serverConfig, plainObjSelection);
    expect(effort).not.toBeNull();
    expect(effort!.currentId).toBe("medium");

    const fast = resolveFastModeControl(serverConfig, plainObjSelection);
    expect(fast).not.toBeNull();
    expect(fast!.active).toBe(true);

    const extras = resolveExtraModelOptions(serverConfig, plainObjSelection);
    expect(extras).toHaveLength(1);
    expect(extras[0]).toMatchObject({ id: "contextWindow", currentId: "1m" });

    // Writers preserve sibling keys from plain-object options
    const afterEffort = applyEffortChoice(plainObjSelection, effort!.descriptor, "high");
    expect(afterEffort.options).toEqual([
      { id: "fastMode", value: true },
      { id: "contextWindow", value: "1m" },
      { id: "effort", value: "high" },
    ]);

    const afterFast = applyFastModeToggle(plainObjSelection, fast!);
    expect(afterFast.options).toEqual([
      { id: "contextWindow", value: "1m" },
      { id: "fastMode", value: false },
    ]);

    const afterExtra = applyModelOptionValue(plainObjSelection, "contextWindow", "200k");
    expect(afterExtra.options).toEqual([
      { id: "fastMode", value: true },
      { id: "contextWindow", value: "200k" },
    ]);
  });

  test("pickViaCliTool preserves leading/trailing spaces in paths and enforces timeoutMs", async () => {
    const picked = await pickViaCliTool([
      process.execPath,
      "-e",
      "process.stdout.write('/tmp/ leading.txt\\r\\n/tmp/trailing .png\\n')",
    ]);
    expect(picked).toEqual({
      kind: "picked",
      paths: ["/tmp/ leading.txt", "/tmp/trailing .png"],
    });

    const startedAt = Date.now();
    const timedOut = await pickViaCliTool(
      [process.execPath, "-e", "setTimeout(() => {}, 5000)"],
      "\n",
      80,
    );
    expect(timedOut).toEqual({ kind: "cancelled" });
    expect(Date.now() - startedAt).toBeLessThan(2000);
  });
});
