/** @jsxImportSource @stencil-hq/tern */
import { View } from "@stencil-hq/tern";
import { describe, expect, test } from "bun:test";
import type { ModelChoice, T3Backend } from "../src/t3/backend.ts";
import type { OrchestrationProjectShell, ProjectId, RunId, ThreadId } from "../src/t3/contracts.ts";
import { createDraft } from "../src/ui/composer/draft.ts";
import { mapEffortToGlyphLevel, resolveEffortControl } from "../src/ui/composer/modelOptions.ts";
import {
  filterModelsForPicker,
  renderActionPalette,
  renderAttachFilePicker,
  renderBranchAndPrSheet,
  renderMentionPopup,
  renderProjectPicker,
  renderRuntimeModePicker,
  renderSecretSheet,
  renderUnifiedModelOverlay,
} from "../src/ui/overlays/modals.tsx";
import { renderThreadSearchSheet } from "../src/ui/overlays/quickModals.tsx";
import {
  renderOmpWorkTapeOverlay,
  renderQuietSubagentsPill,
} from "../src/ui/overlays/subagentViews.tsx";
import { createThreadSearchController } from "../src/ui/thread/search.ts";
import type { ThreadPaneState } from "../src/ui/thread/state.ts";
import { formatOsc7501 } from "../src/ui/tern/ternBlocks.ts";
import {
  buildTernBrowserOpenPayload,
  buildTernRemoteFileArgs,
  buildTernRemoteShellArgs,
  buildTernSplitShellArgs,
} from "../src/ui/tern/ternBlocks.ts";
import {
  buildComposerOptionsMenuItems,
  renderThreadComposerDock,
  THREAD_SURFACE_CSS,
  type ThreadComposerDockProps,
} from "../src/ui/thread/composer.tsx";
import { renderWorktreeSetupCard } from "../src/ui/thread/helpers.tsx";

function findNode(
  root: unknown,
  pred: (n: Record<string, unknown>) => boolean,
): Record<string, unknown> | null {
  if (!root || typeof root !== "object") return null;
  const rec = root as Record<string, unknown>;
  if (pred(rec)) return rec;
  const children = rec.children;
  if (Array.isArray(children)) {
    for (const c of children) {
      const hit = findNode(c, pred);
      if (hit) return hit;
    }
  }
  const props = rec.props;
  if (props && typeof props === "object") {
    for (const v of Object.values(props as Record<string, unknown>)) {
      if (Array.isArray(v)) {
        for (const item of v) {
          const hit = findNode(item, pred);
          if (hit) return hit;
        }
      } else if (v && typeof v === "object") {
        const hit = findNode(v, pred);
        if (hit) return hit;
      }
    }
  }
  return null;
}

function makeBaseDockProps(overrides?: Partial<ThreadComposerDockProps>): ThreadComposerDockProps {
  return {
    activeThreadId: "th_1" as ThreadId,
    threadTitle: "Test thread",
    running: false,
    forceStopArmed: false,
    activeRunStartedAt: null,
    projection: null,
    childShellsById: new Map(),
    pendingRequestNodes: [],
    parentThreadId: null,
    parentThreadTitle: "Parent",
    pendingAttachments: [],
    draft: createDraft(""),
    hasDraftContent: false,
    promptSuggestion: null,
    interactionMode: "default",
    runtimeMode: "auto-accept-edits",
    modelLabel: "Neon",
    effortControl: null,
    fastModeControl: null,
    isRemoteEnv: false,
    hostLabel: "dev-workstation",
    hostUrl: "http://127.0.0.1:3774",
    currentCwd: "/work/t3-tern",
    checkoutKindLabel: "Local checkout",
    ctxMeter: null,
    lastToast: null,
    onStopRun: () => {},
    onPromoteQueuedToSteer: () => {},
    onCancelQueuedRun: () => {},
    onOpenAgentsSheet: () => {},
    onOpenChildThread: () => {},
    onStopChildThread: () => {},
    onSelectParentThread: () => {},
    onRemovePendingAttachment: () => {},
    onFocusEditor: () => {},
    onEditDraft: () => {},
    onUndoDraft: () => {},
    onSendDraft: () => {},
    onAttachFiles: () => {},
    onTogglePlanMode: () => {},
    onOpenRuntimePicker: () => {},
    onToggleFastMode: () => {},
    onOpenModelPicker: () => {},
    onOpenThreadPicker: () => {},
    onOpenPrefs: () => {},
    onOpenShell: () => {},
    onOpenBranchSheet: () => {},
    ...overrides,
  };
}

describe("native model picker, project picker, and composer dock", () => {
  test("renderUnifiedModelOverlay emits composer-anchored native picker with provider rail, level slider, and strip chips", () => {
    const models: ModelChoice[] = [
      {
        id: "claude::opus",
        providerInstanceId: "claude" as ModelChoice["providerInstanceId"],
        providerLabel: "Claude",
        driver: "claudeAgent",
        model: "claude-opus-4",
        name: "Opus 4",
        ready: true,
      },
      {
        id: "ag::neon",
        providerInstanceId: "ag" as ModelChoice["providerInstanceId"],
        providerLabel: "Antigravity",
        driver: "antigravity",
        model: "gemini-neon",
        name: "Neon",
        ready: true,
      },
    ];

    const el = renderUnifiedModelOverlay({
      models,
      currentModelId: "ag::neon",
      query: "",
      scope: "all",
      selectedModelId: "ag::neon",
      effortControl: {
        descriptor: {
          id: "reasoningEffort",
          label: "Thinking",
          type: "select",
          options: [],
        } as never,
        choices: [
          { id: "low", label: "Low" },
          { id: "high", label: "High" },
        ],
        currentId: "high",
        currentLabel: "High",
        glyphLevel: "high",
        glyphLevels: ["low", "high"],
      },
      selectedEffortId: "high",
      fastModeControl: {
        descriptorId: "fastMode",
        kind: "boolean",
        active: true,
        activeValue: true,
        inactiveValue: false,
        label: "Fast",
      },
      runtimeMode: "auto-accept-edits",
      interactionMode: "plan",
      onSelectModel: () => {},
      onPickModel: () => {},
      onPickEffort: () => {},
      onToggleFast: () => {},
      onPickRuntimeMode: () => {},
      onTogglePlan: () => {},
      onClearQuery: () => {},
      onClose: () => {},
    }) as unknown as Record<string, unknown>;

    const props = (el.props ?? {}) as Record<string, unknown>;
    expect(el.kind).toBe("picker");
    expect(props.anchor).toBe("composer");
    expect(Array.isArray(props.tabs)).toBe(true);
    expect(props.tab).toBe("all");
    expect((props.level as Record<string, unknown>)?.value).toBe("high");
    expect((props.level as Record<string, unknown>)?.detail).toBeUndefined();
    const strip =
      (props.strip as { label?: string; items?: { id: string; on?: boolean }[] })?.items ?? [];
    expect(strip.some((s) => s.id === "fast" && s.on === true)).toBe(true);
    expect(strip.some((s) => s.id === "plan")).toBe(false);
    expect(strip.some((s) => s.id.startsWith("perm:"))).toBe(false);
    expect(props.icon).toBe("search");

    // Redundant kebab-case slugs (e.g. "Claude Opus 5.5" vs "claude-opus-5-5") are omitted from item.detail
    const items = (props.items ?? []) as Array<{ id: string; detail?: string }>;
    const opusItem = items.find((i) => i.id === "claude::opus");
    const neonItem = items.find((i) => i.id === "ag::neon");
    expect(opusItem?.detail).toBe("claude-opus-4");
    expect(neonItem?.detail).toBe("gemini-neon");

    // Multi-account Claude + Antigravity: distinct labeled tabs & highlighted-model capability resolution
    const multiModels: ModelChoice[] = [
      {
        id: "ag::neon",
        providerInstanceId: "ag" as ModelChoice["providerInstanceId"],
        providerLabel: "Antigravity",
        driver: "antigravity",
        model: "gemini-4-neon",
        name: "Gemini Neon",
        ready: true,
      },
      {
        id: "cl1::claude-opus-5-5",
        providerInstanceId: "cl1" as ModelChoice["providerInstanceId"],
        providerLabel: "Claude",
        driver: "claudeAgent",
        model: "claude-opus-5-5",
        name: "Claude Opus 5.5",
        ready: true,
      },
      {
        id: "cl2::claude-opus-5-5",
        providerInstanceId: "cl2" as ModelChoice["providerInstanceId"],
        providerLabel: "Claude Personal",
        driver: "claudeAgent",
        model: "claude-opus-5-5",
        name: "Claude Opus 5.5",
        ready: true,
      },
    ];
    const multiCfg = {
      environment: {
        environmentId: "e1",
        label: "local",
        serverVersion: "0.1.17",
        capabilities: {},
      },
      providers: [
        {
          instanceId: "ag",
          driver: "antigravity",
          displayName: "Antigravity",
          enabled: true,
          status: "ready",
          auth: { status: "authenticated" },
          showInteractionModeToggle: false,
          supportedRuntimeModes: ["approval-required", "auto-accept-edits", "auto", "full-access"],
          models: [
            {
              slug: "gemini-4-neon",
              name: "Gemini Neon",
              capabilities: {
                optionDescriptors: [
                  {
                    id: "reasoningEffort",
                    label: "Thinking",
                    type: "select",
                    options: [
                      { id: "low", label: "Low" },
                      { id: "high", label: "High", isDefault: true },
                    ],
                  },
                ],
              },
            },
          ],
          skills: [],
          slashCommands: [],
        },
        {
          instanceId: "cl1",
          driver: "claudeAgent",
          displayName: "Claude",
          enabled: true,
          status: "ready",
          auth: { status: "authenticated" },
          showInteractionModeToggle: true,
          models: [
            {
              slug: "claude-opus-5-5",
              name: "Claude Opus 5.5",
              capabilities: {
                optionDescriptors: [
                  {
                    id: "effort",
                    label: "Effort",
                    type: "select",
                    options: [
                      { id: "medium", label: "Medium", isDefault: true },
                      { id: "max", label: "Max" },
                    ],
                  },
                  { id: "fastMode", label: "Fast", type: "boolean", currentValue: false },
                ],
              },
            },
          ],
          skills: [],
          slashCommands: [],
        },
        {
          instanceId: "cl2",
          driver: "claudeAgent",
          displayName: "Claude Personal",
          enabled: true,
          status: "ready",
          auth: { status: "authenticated" },
          showInteractionModeToggle: true,
          models: [{ slug: "claude-opus-5-5", name: "Claude Opus 5.5" }],
          skills: [],
          slashCommands: [],
        },
      ],
    } as unknown as import("../src/t3/contracts.ts").ServerConfig;

    const browsingClaude = renderUnifiedModelOverlay({
      serverConfig: multiCfg,
      currentModelSelection: { instanceId: "ag" as never, model: "gemini-4-neon" },
      models: multiModels,
      currentModelId: "ag::neon",
      query: "",
      scope: "Claude",
      selectedModelId: "cl1::claude-opus-5-5",
      effortControl: null,
      selectedEffortId: "high",
      fastModeControl: null,
      runtimeMode: "auto",
      interactionMode: "default",
      onSelectModel: () => {},
      onPickModel: () => {},
      onPickEffort: () => {},
      onToggleFast: () => {},
      onPickRuntimeMode: () => {},
      onTogglePlan: () => {},
      onClearQuery: () => {},
      onClose: () => {},
    }) as unknown as Record<string, unknown>;
    const bProps = (browsingClaude.props ?? {}) as Record<string, unknown>;
    expect(
      ((bProps.tabs ?? []) as Array<{ id: string; label: string }>).map((t) => t.label),
    ).toEqual(["All", "Antigravity", "Claude", "Claude Personal"]);
    const bItems = (bProps.items ?? []) as Array<{
      id: string;
      detail?: string;
      badges?: Array<{ text: string; tone?: string }>;
    }>;
    expect(bItems[0]?.detail).toBeUndefined();
    expect(bItems[0]?.badges?.[0]?.text).toBe("CL");
    expect((bProps.level as Record<string, unknown>)?.label).toBe("Effort");
    expect((bProps.level as Record<string, unknown>)?.value).toBe("medium");
    const bStrip = (bProps.strip as { items?: { id: string }[] })?.items ?? [];
    expect(bStrip.map((s) => s.id)).toEqual(["fast"]);

    // Model picker attaches CL/CP disambiguation badges for multi-instance providers and omits them for single-instance ones
    const allView = renderUnifiedModelOverlay({
      serverConfig: multiCfg,
      currentModelSelection: { instanceId: "ag" as never, model: "gemini-4-neon" },
      models: multiModels,
      currentModelId: "ag::neon",
      query: "",
      scope: "all",
      selectedModelId: "ag::neon",
      effortControl: null,
      selectedEffortId: "high",
      fastModeControl: null,
      runtimeMode: "auto",
      interactionMode: "default",
      onSelectModel: () => {},
      onPickModel: () => {},
      onPickEffort: () => {},
      onToggleFast: () => {},
      onPickRuntimeMode: () => {},
      onTogglePlan: () => {},
      onClearQuery: () => {},
      onClose: () => {},
    }) as unknown as Record<string, unknown>;
    const allItems = ((allView.props as Record<string, unknown>)?.items ?? []) as Array<{
      id: string;
      badges?: Array<{ text: string }>;
    }>;
    expect(allItems.find((i) => i.id === "ag::neon")?.badges).toBeUndefined();
    expect(allItems.find((i) => i.id === "cl1::claude-opus-5-5")?.badges?.[0]?.text).toBe("CL");
    expect(allItems.find((i) => i.id === "cl2::claude-opus-5-5")?.badges?.[0]?.text).toBe("CP");

    // Shared group/filter ordering puts active provider first for both render and keyboard Tab/Up/Down
    const ordered = filterModelsForPicker(multiModels, "all", "", "cl2::claude-opus-5-5");
    expect(ordered.groups.map((g) => g.label)).toEqual([
      "Claude Personal",
      "Antigravity",
      "Claude",
    ]);
    expect(ordered.filtered[0]?.id).toBe("cl2::claude-opus-5-5");

    // Composer pill renders the T3 Code composite provider logo + inline overlapping CP/CL pill
    const cpDock = renderThreadComposerDock(
      makeBaseDockProps({
        modelIcon: "provider:anthropic",
        modelLabel: "claude-opus-5-6",
        providerMark: "CP",
        providerLabel: "Claude Personal",
      }),
    );
    const cpProv = findNode(
      cpDock,
      (n) => (n.props as Record<string, unknown>)?.role === "t3.composer.prov",
    );
    expect(cpProv?.kind).toBe("row");
    const cpBadge = findNode(
      cpProv!,
      (n) => (n.props as Record<string, unknown>)?.role === "t3.composer.pmark",
    );
    expect(cpBadge?.kind).toBe("text");
    expect((cpBadge?.props as Record<string, unknown>)?.text).toBe("CP");
    expect(
      findNode(
        cpDock,
        (n) => (n.props as Record<string, unknown>)?.role === "t3.composer.pmark_ic",
      ),
    ).toBeNull();

    const singleDock = renderThreadComposerDock(
      makeBaseDockProps({
        modelIcon: "provider:google-antigravity",
        modelLabel: "Neon",
        providerMark: undefined,
      }),
    );
    expect(
      findNode(
        singleDock,
        (n) => (n.props as Record<string, unknown>)?.role === "t3.composer.pmark",
      ),
    ).toBeNull();
  });

  test("renderProjectPicker filters by query and marks current project", () => {
    const projects: OrchestrationProjectShell[] = [
      {
        id: "p1" as ProjectId,
        title: "t3-tern",
        workspaceRoot: "/work/t3-tern",
        defaultModelSelection: null,
      } as OrchestrationProjectShell,
      {
        id: "p2" as ProjectId,
        title: "dotfiles",
        workspaceRoot: "/work/dotfiles",
        defaultModelSelection: null,
      } as OrchestrationProjectShell,
    ];
    const el = renderProjectPicker({
      projects,
      currentProjectId: "p1" as ProjectId,
      query: "tern",
      selectedId: "p1" as ProjectId,
      onSelect: () => {},
      onPick: () => {},
      onClear: () => {},
      onClose: () => {},
    }) as unknown as Record<string, unknown>;

    expect(el.kind).toBe("overlay");
    const list = findNode(el, (n) => n.kind === "list");
    expect(list).not.toBeNull();
    const listChildren = (list?.children ?? []) as Record<string, unknown>[];
    expect(listChildren.map((i) => (i.props as Record<string, unknown>)?.key)).toEqual(["p1"]);
  });

  test("renderThreadComposerDock sets native editor.ghost, atomic decorations, and interactive Undo toast", () => {
    const draft = createDraft("Inspect @src/cli.tsx with $sr-simplify");
    const dock = renderThreadComposerDock(
      makeBaseDockProps({
        draft,
        hasDraftContent: true,
        lastToast: {
          id: 7,
          text: "Thread settled",
          tone: "info",
          action: "undo",
          label: "Undo",
          onAction: () => {},
        },
      }),
    );

    const editor = findNode(dock, (n) => n.kind === "editor");
    expect(editor).not.toBeNull();
    const editorProps = (editor?.props ?? {}) as Record<string, unknown>;
    expect(Array.isArray(editorProps.decor)).toBe(true);
    expect((editorProps.decor as unknown[]).length).toBe(2);

    const toast = findNode(dock, (n) => n.kind === "toast");
    expect(toast).not.toBeNull();
    expect((toast?.props as Record<string, unknown>)?.action).toBe("undo");

    // Idle empty draft uses calm "Ask anything…" placeholder (never repeats threadTitle)
    const idleDock = renderThreadComposerDock(
      makeBaseDockProps({
        draft: createDraft(""),
        threadTitle: "Long thread title that should not clutter composer",
        promptSuggestion: null,
      }),
    );
    const idleEditor = findNode(idleDock, (n) => n.kind === "editor");
    expect((idleEditor?.props as Record<string, unknown>)?.placeholder).toBe("Ask anything…");
    expect((idleEditor?.props as Record<string, unknown>)?.ghost).toBe("");

    // Idle empty draft with promptSuggestion emits native `ghost` suffix and clears placeholder
    const ghostDock = renderThreadComposerDock(
      makeBaseDockProps({
        draft: createDraft(""),
        promptSuggestion: { runId: "run_1" as RunId, text: "run the tests" },
      }),
    );
    const ghostEditor = findNode(ghostDock, (n) => n.kind === "editor");
    expect((ghostEditor?.props as Record<string, unknown>)?.ghost).toBe("run the tests");
    expect((ghostEditor?.props as Record<string, unknown>)?.placeholder).toBe("");

    // Dismissed, disabled, stale-run, or attachment-bearing drafts suppress ghost prediction
    const dismissedDock = renderThreadComposerDock(
      makeBaseDockProps({
        draft: createDraft(""),
        promptSuggestion: { runId: "run_1" as RunId, text: "run the tests" },
        dismissedPromptSuggestionRunIds: new Set(["run_1"]),
      }),
    );
    expect(
      (findNode(dismissedDock, (n) => n.kind === "editor")?.props as Record<string, unknown>)
        ?.ghost,
    ).toBe("");

    const disabledDock = renderThreadComposerDock(
      makeBaseDockProps({
        draft: createDraft(""),
        promptSuggestion: { runId: "run_1" as RunId, text: "run the tests" },
        promptSuggestionsEnabled: false,
      }),
    );
    expect(
      (findNode(disabledDock, (n) => n.kind === "editor")?.props as Record<string, unknown>)?.ghost,
    ).toBe("");

    const staleDock = renderThreadComposerDock(
      makeBaseDockProps({
        draft: createDraft(""),
        promptSuggestion: { runId: "run_1" as RunId, text: "run the tests" },
        projection: {
          thread: { id: "th_1", title: "Demo" } as never,
          providerThreads: [],
          subagents: [],
          runs: [
            { id: "run_1" as RunId, status: "completed" } as never,
            { id: "run_2" as RunId, status: "completed" } as never,
          ],
          visibleTurnItems: [],
        } as never,
      }),
    );
    expect(
      (findNode(staleDock, (n) => n.kind === "editor")?.props as Record<string, unknown>)?.ghost,
    ).toBe("");

    const rolledBackTailDock = renderThreadComposerDock(
      makeBaseDockProps({
        draft: createDraft(""),
        promptSuggestion: { runId: "run_1" as RunId, text: "run the tests" },
        projection: {
          thread: { id: "th_1", title: "Demo" } as never,
          providerThreads: [],
          subagents: [],
          runs: [
            { id: "run_1" as RunId, status: "completed" } as never,
            { id: "run_2" as RunId, status: "rolled_back" } as never,
          ],
          visibleTurnItems: [],
        } as never,
      }),
    );
    expect(
      (findNode(rolledBackTailDock, (n) => n.kind === "editor")?.props as Record<string, unknown>)
        ?.ghost,
    ).toBe("run the tests");
  });

  test("renderThreadComposerDock renders Draft Thread project & workspace selectors in draftMode", () => {
    const dock = renderThreadComposerDock(
      makeBaseDockProps({
        activeThreadId: null,
        draftMode: true,
        draftProjectTitle: "t3-tern",
        draftWorkspaceMode: "worktree",
      }),
    );
    const status = findNode(dock, (n) => n.kind === "status");
    expect(status).not.toBeNull();
    const projSeg = findNode(
      status,
      (n) => n.kind === "seg" && (n.props as Record<string, unknown>)?.key === "foot_proj",
    );
    const wsSeg = findNode(
      status,
      (n) => n.kind === "seg" && (n.props as Record<string, unknown>)?.key === "foot_ws",
    );
    expect(projSeg).not.toBeNull();
    expect(wsSeg).not.toBeNull();
    expect((projSeg?.props as Record<string, unknown>)?.text ?? projSeg?.children).toBeDefined();
    expect((wsSeg?.props as Record<string, unknown>)?.text ?? wsSeg?.children).toBeDefined();
  });

  test("renderThreadComposerDock pins reconnecting and dismissible error cards above composer", () => {
    let dismissed = false;
    const dock = renderThreadComposerDock(
      makeBaseDockProps({
        reconnectingNotice: "Reconnecting to dev-workstation…",
        lastError: "RPC timed out after 30000ms",
        onDismissError: () => {
          dismissed = true;
        },
      }),
    );
    const reconn = findNode(
      dock,
      (n) => n.kind === "card" && (n.props as Record<string, unknown>)?.key === "reconn",
    );
    const errCard = findNode(
      dock,
      (n) => n.kind === "card" && (n.props as Record<string, unknown>)?.key === "err",
    );
    expect(reconn).not.toBeNull();
    expect(errCard).not.toBeNull();
    const dismissBtn = findNode(
      errCard,
      (n) => n.kind === "button" && (n.props as Record<string, unknown>)?.key === "edism",
    );
    expect(dismissBtn).not.toBeNull();
    ((dismissBtn?.handlers as Record<string, unknown>)?.onClick as (() => void) | undefined)?.();
    expect(dismissed).toBe(true);
  });

  test("renderThreadComposerDock shows PR CI/watch status alongside clickable linked issues", () => {
    const dock = renderThreadComposerDock(
      makeBaseDockProps({
        primaryPr: {
          number: 42,
          url: "https://github.com/org/repo/pull/42",
          snapshot: { state: "open", title: "Add feature", checksState: "failure" },
          watch: { failedChecks: ["test", "lint"], passed: false },
        },
        linkedIssues: [
          { displayKey: "ENG-12", title: "Fix bug", url: "https://linear.app/x/issue/ENG-12" },
          { displayKey: "#99", title: "Track item", url: "https://github.com/org/repo/issues/99" },
        ],
      }),
    );
    const prSeg = findNode(
      dock,
      (n) => n.kind === "seg" && (n.props as Record<string, unknown>)?.key === "foot_pr",
    );
    const iss0 = findNode(
      dock,
      (n) => n.kind === "seg" && (n.props as Record<string, unknown>)?.key === "foot_iss_0",
    );
    const iss1 = findNode(
      dock,
      (n) => n.kind === "seg" && (n.props as Record<string, unknown>)?.key === "foot_iss_1",
    );
    expect(prSeg).not.toBeNull();
    expect((prSeg?.props as Record<string, unknown>)?.tone).toBe("error");
    expect((prSeg?.props as Record<string, unknown>)?.href).toBe(
      "https://github.com/org/repo/pull/42",
    );
    expect((prSeg?.props as Record<string, unknown>)?.actions).toEqual({
      click: "open",
      menu: ["open", "copy"],
    });
    expect(JSON.stringify(prSeg)).toContain("✗ 2 failed");
    expect(iss0).not.toBeNull();
    expect((iss0?.props as Record<string, unknown>)?.href).toBe(
      "https://linear.app/x/issue/ENG-12",
    );
    expect((iss0?.props as Record<string, unknown>)?.actions).toEqual({
      click: "open",
      menu: ["open", "copy"],
    });
    expect(iss1).not.toBeNull();

    expect(buildTernBrowserOpenPayload("https://example.com", "beside", "1189705941044")).toEqual({
      op: "open",
      owner: 1189705941044,
      url: "https://example.com",
      how: "beside",
    });
    expect(buildTernBrowserOpenPayload("https://example.com", "pip", "not-a-number")).toEqual({
      op: "open",
      url: "https://example.com",
    });
    expect(buildTernSplitShellArgs("/repo/wt", "down", "1189705941044")).toEqual([
      "tern",
      "split",
      "1189705941044",
      "down",
      "--cwd",
      "/repo/wt",
    ]);
    expect(buildTernSplitShellArgs("/repo/wt", "right", "")).toEqual([
      "tern",
      "split",
      "@focused",
      "right",
      "--cwd",
      "/repo/wt",
    ]);
    expect(buildTernRemoteShellArgs("dev.ts.net", "/srv/app", "down", undefined)).toEqual([
      "tern",
      "split",
      "@focused",
      "down",
      "--",
      "ssh",
      "-t",
      "dev.ts.net",
      "cd -- '/srv/app' && exec $SHELL -l",
    ]);
    expect(
      buildTernRemoteFileArgs(
        "dev.ts.net",
        "src/app.ts",
        { cwd: "/srv/app", line: 42, placement: "tab" },
        "123",
      ),
    ).toEqual([
      "tern",
      "new",
      "tab",
      "--",
      "ssh",
      "-t",
      "dev.ts.net",
      "\"${EDITOR:-vi}\" +42 -- '/srv/app/src/app.ts'",
    ]);
  });

  test("all clickable composer footer segments fire their expected handlers", () => {
    const fired: string[] = [];
    const remoteThreadDock = renderThreadComposerDock(
      makeBaseDockProps({
        isRemoteEnv: true,
        currentCwd: "/repo/wt",
        branchLabel: undefined,
        onOpenPrefs: () => fired.push("prefs"),
        onOpenShell: (cwd) => fired.push(`shell:${cwd}`),
        onOpenBranchSheet: () => fired.push("branch"),
      }),
    );
    const clickSeg = (root: unknown, key: string) => {
      const seg = findNode(
        root,
        (n) => n.kind === "seg" && (n.props as Record<string, unknown>)?.key === key,
      );
      expect(seg).not.toBeNull();
      const onClick = (seg?.handlers as Record<string, unknown> | undefined)?.onClick as
        | (() => void)
        | undefined;
      expect(typeof onClick).toBe("function");
      onClick?.();
    };
    clickSeg(remoteThreadDock, "foot_env");
    clickSeg(remoteThreadDock, "foot_co");

    const localBranchDock = renderThreadComposerDock(
      makeBaseDockProps({
        isRemoteEnv: false,
        currentCwd: "/tmp/t3-c8ff9bcb-117e97d2347a51eb",
        branchLabel: "feat/footer",
        onOpenPrefs: () => fired.push("prefs"),
        onOpenShell: (cwd) => fired.push(`shell:${cwd}`),
        onOpenBranchSheet: () => fired.push("branch"),
      }),
    );
    // Healthy local host & generated worktree hashes stay out of the composer bar
    expect(
      findNode(
        localBranchDock,
        (n) => n.kind === "seg" && (n.props as Record<string, unknown>)?.key === "foot_env",
      ),
    ).toBeNull();
    expect(
      findNode(
        localBranchDock,
        (n) => n.kind === "seg" && (n.props as Record<string, unknown>)?.key === "foot_co",
      ),
    ).toBeNull();
    clickSeg(localBranchDock, "foot_br");
    expect(fired).toEqual(["prefs", "shell:/repo/wt", "branch"]);

    const draftFired: string[] = [];
    const draftDock = renderThreadComposerDock(
      makeBaseDockProps({
        activeThreadId: null,
        draftMode: true,
        draftProjectTitle: "t3-tern",
        draftWorkspaceMode: "root",
        branchLabel: "main",
        onOpenPrefs: () => draftFired.push("prefs"),
        onOpenProjectPicker: () => draftFired.push("proj"),
        onToggleDraftWorkspaceMode: () => draftFired.push("ws"),
        onOpenBranchSheet: () => draftFired.push("branch"),
      }),
    );
    clickSeg(draftDock, "foot_proj");
    clickSeg(draftDock, "foot_ws");
    clickSeg(draftDock, "foot_br");
    expect(draftFired).toEqual(["proj", "ws", "branch"]);
  });

  test("renderWorktreeSetupCard emits valid Tern tree", () => {
    const wt = renderWorktreeSetupCard({
      snapshot: {
        threadId: "th_1" as ThreadId,
        phase: "running",
        startedAt: "2026-12-22T04:00:00Z",
        branch: "feat/demo",
        baseRef: "origin/main",
        stages: [{ id: "worktree", status: "running", percent: 50, tail: ["Checking out files…"] }],
        sequence: 1,
      },
      cancelling: false,
      onCancel: () => {},
    });
    expect(JSON.stringify(wt)).toContain("Setting up worktree…");
    expect(JSON.stringify(wt)).toContain("Cancel setup");
    expect(JSON.stringify(wt)).toContain("Checking out files…");
  });

  test("renderSecretSheet uses native masked input and formatOsc7501 encodes Tern status fields", () => {
    const sheet = renderSecretSheet({
      label: "OPENAI_API_KEY",
      reason: "Needed for eval script",
      fields: [{ key: "apiKey", label: "API Key" }],
      focusedFieldIdx: 0,
      values: { apiKey: "sk-123" },
      canSubmit: true,
      onFocusField: () => {},
      onChangeField: () => {},
      onSubmit: () => {},
      onDecline: () => {},
      onClose: () => {},
    });
    const sheetJson = JSON.stringify(sheet);
    expect(sheetJson).toContain('"secret":true');
    expect(sheetJson).toContain("OPENAI_API_KEY");

    const osc = formatOsc7501("blocked", {
      id: "th_1",
      kind: "permission",
      title: "Fix build",
      msg: "Run bun test",
      progress: 40,
    });
    expect(osc).toContain("\x1b]7501;state=blocked:app=t3-tern:id=th_1:kind=permission:");
    expect(osc).toContain(":progress=40\x1b\\");
    expect(osc).toContain(`title=${Buffer.from("Fix build", "utf8").toString("base64")}`);
    expect(osc).toContain(`msg=${Buffer.from("Run bun test", "utf8").toString("base64")}`);
  });

  test("phone-responsive composer wraps direct bar children in omp.composer.mode and includes mobile CSS rules", () => {
    const dock = renderThreadComposerDock(
      makeBaseDockProps({
        interactionMode: "plan",
        runtimeMode: "auto-accept-edits",
        providerMark: "CP",
      }),
    );
    const bar = findNode(
      dock,
      (n) => (n.props as Record<string, unknown>)?.role === "omp.composer.bar",
    );
    expect(bar).not.toBeNull();
    const children = ((bar?.children ?? []) as Array<Record<string, unknown>>).filter(
      (c) => c && typeof c === "object",
    );
    // Every non-spacer direct child of omp.composer.bar must use a canonical omp.composer.* role
    // so Tern's native .sf-folded hides it beneath .sf-caption on phone viewports.
    for (const child of children) {
      if (child.kind === "spacer") continue;
      const role = (child.props as Record<string, unknown>)?.role;
      expect(typeof role).toBe("string");
      expect(String(role).startsWith("omp.composer.")).toBe(true);
    }

    // Verify phone stylesheet hooks (scoped inside .sf-region, so must use @media max-width, not html.tn-phone)
    expect(THREAD_SURFACE_CSS).toContain("@media (max-width: 520px)");
    expect(THREAD_SURFACE_CSS).not.toContain("html.tn-phone");
    expect(THREAD_SURFACE_CSS).toContain(':has(> .sf-attach) [data-role="t3.composer.attach"]');
    expect(THREAD_SURFACE_CSS).toContain('[data-role="omp.composer.status"]');
    expect(THREAD_SURFACE_CSS).toContain("min-height: 44px;");
  });

  test("list components emit and match full reconciled Tern item node IDs (mention, project, branch)", () => {
    // 1. Mention popup
    const pickedMentions: string[] = [];
    let closedMention = false;
    const mentionNode = renderMentionPopup({
      anchorEditorId: "dock.composer.line.ed",
      trigger: "/",
      query: "c",
      candidates: [
        {
          id: "cmd:compact",
          kind: "command",
          label: "/compact",
          detail: "Compact context",
          insertText: "/compact ",
        },
        {
          id: "builtin:branch",
          kind: "command",
          label: "/branch",
          detail: "Switch branch",
          insertText: "/branch ",
          builtInAction: "branch",
        },
      ],
      selectedIndex: 0,
      onPick: (c) => pickedMentions.push(c.id),
      onClose: () => {
        closedMention = true;
      },
    });
    const mentionView = View.from({ layer: <col key="layer_root">{mentionNode}</col> });
    const mentionList = mentionView.find("layer.mention_popup.mention_list");
    const compactItem = mentionView.find("layer.mention_popup.mention_list.cmd:compact");
    expect(mentionList).toBeDefined();
    expect(compactItem).toBeDefined();
    expect(mentionList?.props.selected).toBe(compactItem?.id);
    const onMentionActivate = mentionList?.node.handlers?.onActivate as
      | ((ev: { item: string }) => void)
      | undefined;
    onMentionActivate?.({ item: compactItem!.id });
    expect(pickedMentions).toEqual(["cmd:compact"]);
    const mentionOverlay = mentionView.find("layer.mention_popup");
    const onMentionClose = (
      mentionOverlay?.node.handlers?.onAction as Record<string, () => void> | undefined
    )?.close;
    onMentionClose?.();
    expect(closedMention).toBe(true);

    // 2. Project picker list
    const pickedProjects: ProjectId[] = [];
    const projNode = renderProjectPicker({
      projects: [
        {
          id: "proj_1" as ProjectId,
          title: "demo",
          workspaceRoot: "/work/demo",
          repositoryIdentity: null,
          defaultModelSelection: null,
          scripts: [],
          createdAt: "2026-12-23T00:00:00Z",
          updatedAt: "2026-12-23T00:00:00Z",
        },
      ],
      currentProjectId: "proj_1" as ProjectId,
      query: "",
      selectedId: "proj_1" as ProjectId,
      onSelect: () => {},
      onPick: (id) => pickedProjects.push(id),
      onClear: () => {},
      onClose: () => {},
    });
    const projView = View.from({ layer: <col key="layer_root">{projNode}</col> });
    const projList = projView.find("layer.proj_picker.pp_body.pp_sc.pp_list");
    const projItem = projView.find("layer.proj_picker.pp_body.pp_sc.pp_list.proj_1");
    expect(projList).toBeDefined();
    expect(projItem).toBeDefined();
    expect(projList?.props.selected).toBe(projItem?.id);
    (projList?.node.handlers?.onActivate as ((ev: { item: string }) => void) | undefined)?.({
      item: projItem!.id,
    });
    expect(pickedProjects).toEqual(["proj_1" as ProjectId]);

    // 3. Branch sheet list
    const pickedBranches: string[] = [];
    const branchNode = renderBranchAndPrSheet({
      tab: "branches",
      currentBranch: "main",
      cwd: "/work/demo",
      query: "",
      refs: [{ name: "feat/mobile", current: false, isDefault: false, isRemote: false }],
      selectedRef: "feat/mobile",
      loading: false,
      switching: false,
      prReference: "",
      prMode: "worktree",
      prPreparing: false,
      error: null,
      onTab: () => {},
      onSelectRef: () => {},
      onSwitchRef: (name) => pickedBranches.push(name),
      onClearQuery: () => {},
      onTogglePrMode: () => {},
      onPreparePr: () => {},
      onOpenDiffs: () => {},
      onClose: () => {},
    });
    const branchView = View.from({ layer: <col key="layer_root">{branchNode}</col> });
    const branchList = branchView.find("layer.branch_pr_sheet.bp_root.bp_br.bp_scroll.bp_list");
    const branchItem = branchView.find(
      "layer.branch_pr_sheet.bp_root.bp_br.bp_scroll.bp_list.feat/mobile",
    );
    expect(branchList?.props.selected).toBe(branchItem?.id);
    (branchList?.node.handlers?.onActivate as ((ev: { item: string }) => void) | undefined)?.({
      item: branchItem!.id,
    });
    expect(pickedBranches).toEqual(["feat/mobile"]);
  });

  test("createThreadSearchController keeps dismissed mention closed until leaving token", () => {
    const state = {
      draft: createDraft("/co"),
      liveServerConfig: null,
      availableModels: [],
    } as unknown as ThreadPaneState;
    const ctrl = createThreadSearchController({
      client: {
        searchWorkspaceEntries: async () => [],
      } as unknown as T3Backend,
      state,
      getCurrentCwd: () => "/work/demo",
      getCurrentModelSelection: () => undefined,
      focusEditor: () => {},
      render: () => {},
      onBuiltInAction: () => {},
    });

    ctrl.refreshMentions();
    expect(ctrl.getActiveMention()?.trigger).toBe("/");

    // Dismissing keeps the popup closed on subsequent edits inside the same `/...` token
    ctrl.dismissMention();
    expect(ctrl.getActiveMention()).toBeNull();
    state.draft.text = "/com";
    state.draft.cursor = 4;
    ctrl.refreshMentions();
    expect(ctrl.getActiveMention()).toBeNull();

    // Moving past the token (space) resets dismissal; `/` is gated to prompt position 0 while `@` opens mid-message
    state.draft.text = "/com ";
    state.draft.cursor = 5;
    ctrl.refreshMentions();
    expect(ctrl.getActiveMention()).toBeNull();
    state.draft.text = "/com /m";
    state.draft.cursor = 7;
    ctrl.refreshMentions();
    expect(ctrl.getActiveMention()).toBeNull();
    state.draft.text = "/com @m";
    state.draft.cursor = 7;
    ctrl.refreshMentions();
    expect(ctrl.getActiveMention()?.trigger).toBe("@");
    expect(ctrl.getActiveMention()?.query).toBe("m");
  });

  test("modal inputs wire onEdit/onSend/cursor preservation, auto runtime mode chip, and subagent waiting/interrupted states", () => {
    // 1. Project picker onEdit -> onChangeQuery
    const projectQueries: string[] = [];
    const projNode = renderProjectPicker({
      projects: [],
      currentProjectId: null,
      query: "ab",
      selectedId: undefined,
      onSelect: () => {},
      onPick: () => {},
      onChangeQuery: (next) => projectQueries.push(next),
      onClear: () => {},
      onClose: () => {},
    });
    const projInput = findNode(
      projNode,
      (n) => n.kind === "input" && (n.props as Record<string, unknown>)?.key === "pp_q",
    );
    expect(projInput).not.toBeNull();
    (
      (projInput?.handlers as Record<string, unknown> | undefined)?.onEdit as
        | ((ev: { from: number; to: number; text: string; cursor: number }) => void)
        | undefined
    )?.({ from: 2, to: 2, text: "c", cursor: 3 });
    expect(projectQueries).toEqual(["abc"]);

    // 2. Branch/PR sheet onEdit and PR clear action
    const branchQueries: string[] = [];
    const prRefs: string[] = [];
    const brNode = renderBranchAndPrSheet({
      tab: "branches",
      cwd: "/repo",
      query: "ma",
      refs: [],
      loading: false,
      switching: false,
      prReference: "",
      prMode: "worktree",
      prPreparing: false,
      error: null,
      onTab: () => {},
      onSelectRef: () => {},
      onSwitchRef: () => {},
      onChangeQuery: (next) => branchQueries.push(next),
      onClearQuery: () => {},
      onTogglePrMode: () => {},
      onPreparePr: () => {},
      onOpenDiffs: () => {},
      onClose: () => {},
    });
    const bpQ = findNode(
      brNode,
      (n) => n.kind === "input" && (n.props as Record<string, unknown>)?.key === "bp_q",
    );
    (
      (bpQ?.handlers as Record<string, unknown> | undefined)?.onEdit as
        | ((ev: { from: number; to: number; text: string; cursor: number }) => void)
        | undefined
    )?.({ from: 2, to: 2, text: "in", cursor: 4 });
    expect(branchQueries).toEqual(["main"]);

    const prNode = renderBranchAndPrSheet({
      tab: "pr",
      cwd: "/repo",
      query: "",
      refs: [],
      loading: false,
      switching: false,
      prReference: "#12",
      prMode: "worktree",
      prPreparing: false,
      error: null,
      onTab: () => {},
      onSelectRef: () => {},
      onSwitchRef: () => {},
      onClearQuery: () => {},
      onChangePrReference: (next) => prRefs.push(next),
      onTogglePrMode: () => {},
      onPreparePr: () => {},
      onOpenDiffs: () => {},
      onClose: () => {},
    });
    const bpPrIn = findNode(
      prNode,
      (n) => n.kind === "input" && (n.props as Record<string, unknown>)?.key === "bp_pr_in",
    );
    (
      (bpPrIn?.handlers as Record<string, unknown> | undefined)?.onEdit as
        | ((ev: { from: number; to: number; text: string; cursor: number }) => void)
        | undefined
    )?.({ from: 3, to: 3, text: "3", cursor: 4 });
    (
      (bpPrIn?.handlers as Record<string, unknown> | undefined)?.onAction as
        | Record<string, () => void>
        | undefined
    )?.clear?.();
    expect(prRefs).toEqual(["#123", ""]);

    // 3. Secret sheet preserves mid-string cursor across edits and guards onSend by canSubmit
    let secretVal = "abcdef";
    let submitted = 0;
    const renderSec = (canSubmit: boolean) =>
      renderSecretSheet({
        label: "API_TOKEN",
        fields: [{ key: "tok", label: "Token" }],
        focusedFieldIdx: 0,
        values: { tok: secretVal },
        canSubmit,
        onFocusField: () => {},
        onChangeField: (_k, next) => {
          secretVal = next;
        },
        onSubmit: () => {
          submitted += 1;
        },
        onDecline: () => {},
        onClose: () => {},
      });
    const sec1 = renderSec(false);
    const secInput1 = findNode(sec1, (n) => n.kind === "input");
    (
      (secInput1?.handlers as Record<string, unknown> | undefined)?.onSend as
        | (() => void)
        | undefined
    )?.();
    expect(submitted).toBe(0);
    (
      (secInput1?.handlers as Record<string, unknown> | undefined)?.onEdit as
        | ((ev: { from: number; to: number; text: string; cursor: number }) => void)
        | undefined
    )?.({ from: 2, to: 2, text: "X", cursor: 3 });
    expect(secretVal).toBe("abXcdef");
    const sec2 = renderSec(true);
    const secInput2 = findNode(sec2, (n) => n.kind === "input");
    expect((secInput2?.props as Record<string, unknown>)?.cursor).toBe(3);
    (
      (secInput2?.handlers as Record<string, unknown> | undefined)?.onSend as
        | (() => void)
        | undefined
    )?.();
    expect(submitted).toBe(1);

    // 4. Model picker keeps permission radios out of strip, while runtime mode picker supports "auto"
    const modelOverlay = renderUnifiedModelOverlay({
      models: [],
      currentModelId: undefined,
      query: "",
      selectedModelId: undefined,
      effortControl: null,
      selectedEffortId: undefined,
      fastModeControl: null,
      supportedRuntimeModes: ["approval-required", "auto", "full-access"],
      runtimeMode: "auto",
      interactionMode: "default",
      onSelectModel: () => {},
      onPickModel: () => {},
      onPickEffort: () => {},
      onToggleFast: () => {},
      onPickRuntimeMode: () => {},
      onTogglePlan: () => {},
      onClearQuery: () => {},
      onClose: () => {},
    }) as unknown as Record<string, unknown>;
    const stripItems =
      (
        (modelOverlay.props as Record<string, unknown>)?.strip as {
          items?: { id: string; on?: boolean }[];
        }
      )?.items ?? [];
    expect(stripItems.some((s) => s.id.startsWith("perm:"))).toBe(false);
    const rtPicker = renderRuntimeModePicker({
      currentMode: "auto",
      selectedId: "auto",
      supportedModes: ["approval-required", "auto", "full-access"],
      onSelect: () => {},
      onPick: () => {},
      onClose: () => {},
    }) as unknown as Record<string, unknown>;
    const rtItems = ((rtPicker.props as Record<string, unknown>)?.items ?? []) as {
      id: string;
      dot?: string;
      disabled?: string;
    }[];
    expect((rtPicker.props as Record<string, unknown>)?.anchor).toBe("composer");
    expect(rtItems.map((i) => i.dot)).toEqual(["accent", "success", "success", "warning"]);
    expect(rtItems.find((i) => i.id === "auto")?.disabled).toBeUndefined();
    expect(rtItems.find((i) => i.id === "auto-accept-edits")?.disabled).toBeTruthy();

    // 5. Subagent views handle waiting & interrupted statuses properly
    const waitingProj = {
      subagents: [
        {
          id: "sub_wait",
          driver: "claudeAgent",
          origin: "app_owned",
          prompt: "Wait on approval",
          status: "waiting",
          childThreadId: null,
          startedAt: "2026-12-23T10:00:00.000Z",
        },
        {
          id: "sub_int",
          driver: "claudeAgent",
          origin: "app_owned",
          prompt: "Stopped early",
          status: "interrupted",
          childThreadId: null,
          startedAt: "2026-12-23T09:59:00.000Z",
          completedAt: "2026-12-23T09:59:30.000Z",
        },
      ],
    } as never;
    expect(renderQuietSubagentsPill({ projection: waitingProj, onOpenSheet: () => {} })).toBeNull();
    const tape = renderOmpWorkTapeOverlay({
      projection: waitingProj,
      onOpenChildThread: () => {},
      onRetry: () => {},
      onClose: () => {},
    });
    const tapeJson = JSON.stringify(tape);
    expect(tapeJson).toContain('"follow":true');
    expect(tapeJson).toContain('"status":"running"');
    expect(tapeJson).toContain('"state":"run"');
    expect(tapeJson).toContain('"status":"stopped"');
  });

  test("composer ⚙ menu consolidates permissions & thread options and hides standalone permission button unless full-access", () => {
    const events: string[] = [];
    const dock = renderThreadComposerDock(
      makeBaseDockProps({
        runtimeMode: "auto-accept-edits",
        supportedRuntimeModes: ["approval-required", "auto-accept-edits", "auto", "full-access"],
        supportsPlanMode: true,
        interactionMode: "default",
        draftEditorMode: "tern",
        isSettled: false,
        isPinned: false,
        onPickRuntimeMode: (m) => events.push(`perm:${m}`),
        onTogglePlanMode: () => events.push("plan"),
        onChangeDraftEditorMode: (m) => events.push(`editor:${m}`),
        onAttachFiles: () => events.push("attach"),
        onToggleSettle: () => events.push("settle"),
        onTogglePin: () => events.push("pin"),
        onForkThread: () => events.push("fork"),
        onArchive: () => events.push("archive"),
        onOpenConnectionPrefs: () => events.push("connection"),
      }),
    );

    // Non-full-access runtime modes stay off the composer bar
    expect(
      findNode(
        dock,
        (n) => n.kind === "button" && (n.props as Record<string, unknown>)?.key === "rt_btn",
      ),
    ).toBeNull();

    // Direct + attach button sits on the composer bar beside the ⚙ menu (matching native ACP)
    const attachBtn = findNode(
      dock,
      (n) => n.kind === "button" && (n.props as Record<string, unknown>)?.key === "att_btn",
    );
    expect(attachBtn).not.toBeNull();
    expect((attachBtn?.props as Record<string, unknown>)?.icon).toBe("plus");
    expect((attachBtn?.props as Record<string, unknown>)?.role).toBe("t3.composer.attach");
    (attachBtn?.handlers as { onClick?: () => void } | undefined)?.onClick?.();

    const menuNode = findNode(
      dock,
      (n) => n.kind === "menu" && (n.props as Record<string, unknown>)?.key === "prefs_menu",
    );
    expect(menuNode).not.toBeNull();
    const menuItems = ((menuNode?.props as Record<string, unknown>)?.items ?? []) as Array<
      Record<string, unknown>
    >;
    expect(
      menuItems.some(
        (i) => i.id === "perm:auto-accept-edits" && i.radio === "perm" && i.checked === true,
      ),
    ).toBe(true);
    expect(menuItems.some((i) => i.id === "perm:auto" && i.radio === "perm")).toBe(true);
    expect(menuItems.some((i) => i.id === "attach")).toBe(false);
    expect(menuItems.some((i) => i.id === "plan" && i.checked === false)).toBe(true);
    expect(menuItems.some((i) => i.id === "settle")).toBe(true);
    expect(menuItems.some((i) => i.id === "archive" && i.danger === true)).toBe(true);

    const onAction = (menuNode?.handlers as Record<string, unknown> | undefined)?.onAction as
      | Record<string, () => void>
      | undefined;
    onAction?.["perm:auto"]?.();
    onAction?.plan?.();
    onAction?.["editor:external"]?.();
    onAction?.settle?.();
    onAction?.connection?.();
    expect(events).toEqual([
      "attach",
      "perm:auto",
      "plan",
      "editor:external",
      "settle",
      "connection",
    ]);

    // Even full-access stays inside the unified ⚙ menu — no duplicate permission button on the bar
    const fullDock = renderThreadComposerDock(
      makeBaseDockProps({
        runtimeMode: "full-access",
        supportedRuntimeModes: ["approval-required", "auto-accept-edits", "full-access"],
      }),
    );
    expect(
      findNode(
        fullDock,
        (n) => n.kind === "button" && (n.props as Record<string, unknown>)?.key === "rt_btn",
      ),
    ).toBeNull();
    const fullMenu = findNode(
      fullDock,
      (n) => n.kind === "menu" && (n.props as Record<string, unknown>)?.key === "prefs_menu",
    );
    const fullItems = ((fullMenu?.props as Record<string, unknown>)?.items ?? []) as Array<
      Record<string, unknown>
    >;
    expect(fullItems.some((i) => i.id === "perm:full-access" && i.checked === true)).toBe(true);

    // Provider without plan support omits Plan mode from the ⚙ menu
    const noPlanItems = buildComposerOptionsMenuItems({
      runtimeMode: "auto",
      supportedRuntimeModes: ["approval-required", "auto"],
      interactionMode: "default",
      supportsPlanMode: false,
      hasActiveThread: false,
      hasCwd: true,
    }) as Array<Record<string, unknown>>;
    expect(noPlanItems.some((i) => i.id === "plan")).toBe(false);
    expect(noPlanItems.some((i) => i.id === "perm:auto-accept-edits")).toBe(false);
    expect(noPlanItems.some((i) => i.id === "perm:auto" && i.checked === true)).toBe(true);
  });

  test("Tern 1.0.3 effort levels, tray capability fallback, grouped action palette, and outside-close overlays", () => {
    // 1. mapEffortToGlyphLevel handles "persistent" and resolveEffortControl deduplicates glyphLevels
    expect(mapEffortToGlyphLevel("persistent")).toBe("persistent");
    const ctrl = resolveEffortControl(
      {
        providers: [
          {
            instanceId: "prov_1",
            models: [
              {
                slug: "model_1",
                capabilities: {
                  optionDescriptors: [
                    {
                      id: "effort",
                      label: "Effort",
                      type: "select",
                      options: [
                        { id: "low", label: "Low" },
                        { id: "medium", label: "Medium", isDefault: true },
                        { id: "high", label: "High" },
                        { id: "persistent", label: "Persistent" },
                      ],
                    },
                  ],
                },
              },
            ],
          },
        ],
      } as never,
      { instanceId: "prov_1" as never, model: "model_1" },
    );
    expect(ctrl?.glyphLevels).toEqual(["low", "medium", "high", "persistent"]);

    // 2. Composer passes levels onto <effort> and falls back to t3.agents.pill when supportsTray is false
    const activeProj = {
      thread: { activeProviderThreadId: null },
      providerThreads: [],
      runs: [],
      turnItems: [],
      subagents: [
        {
          id: "sub_live",
          driver: "claudeAgent",
          origin: "app_owned",
          prompt: "Audit build",
          status: "running",
          childThreadId: null,
          startedAt: "2026-12-23T10:00:00.000Z",
        },
      ],
    } as never;

    const dockWithTray = renderThreadComposerDock(
      makeBaseDockProps({
        effortControl: ctrl,
        supportsTray: true,
        projection: activeProj,
      }),
    );
    const effortNode = findNode(dockWithTray, (n) => n.kind === "effort");
    expect((effortNode?.props as Record<string, unknown> | undefined)?.levels).toEqual([
      "low",
      "medium",
      "high",
      "persistent",
    ]);
    expect(
      findNode(dockWithTray, (n) => (n.props as Record<string, unknown>)?.role === "omp.tray"),
    ).not.toBeNull();

    const dockNoTray = renderThreadComposerDock(
      makeBaseDockProps({
        effortControl: ctrl,
        supportsTray: false,
        projection: activeProj,
      }),
    );
    expect(
      findNode(dockNoTray, (n) => (n.props as Record<string, unknown>)?.role === "omp.tray"),
    ).toBeNull();
    expect(
      findNode(dockNoTray, (n) => (n.props as Record<string, unknown>)?.role === "t3.agents.pill"),
    ).not.toBeNull();

    // 3. Action palette emits PickerGroup headers in order when unfiltered, and keeps flat relevance order when filtered
    const paletteItems = [
      { id: "a1", label: "Model", detail: "Pick model", group: "Thread", run: () => {} },
      { id: "a2", label: "Diffs", detail: "Open diffs", group: "Inspect", run: () => {} },
      { id: "a3", label: "Diff model", detail: "Compare", group: "Thread", run: () => {} },
    ];
    const palette = renderActionPalette({
      items: paletteItems,
      query: "",
      selectedId: "a1",
      onSelect: () => {},
      onPick: () => {},
      onClear: () => {},
      onClose: () => {},
    }) as unknown as Record<string, unknown>;
    const pProps = (palette.props ?? {}) as Record<string, unknown>;
    expect(pProps.groups).toBeUndefined();
    expect(pProps.order).toEqual([
      { group: "Thread", label: "Thread", count: 2 },
      "a1",
      "a3",
      { group: "Inspect", label: "Inspect", count: 1 },
      "a2",
    ]);
    const pItems = (pProps.items ?? []) as Record<string, unknown>[];
    expect(pItems.every((i) => !("group" in i))).toBe(true);

    const filteredPalette = renderActionPalette({
      items: paletteItems,
      query: "diff",
      selectedId: undefined,
      onSelect: () => {},
      onPick: () => {},
      onClear: () => {},
      onClose: () => {},
    }) as unknown as Record<string, unknown>;
    const fpOrder = ((filteredPalette.props ?? {}) as Record<string, unknown>).order as unknown[];
    expect(fpOrder.every((entry) => typeof entry === "string")).toBe(true);
    expect(fpOrder).toEqual(["a2", "a3"]);

    // 4. Overlays use typed actions.outside="close" instead of legacy lightDismiss
    const projectOverlay = renderProjectPicker({
      projects: [],
      currentProjectId: null,
      query: "",
      selectedId: undefined,
      onSelect: () => {},
      onPick: () => {},
      onClear: () => {},
      onClose: () => {},
    }) as unknown as Record<string, unknown>;
    const poProps = (projectOverlay.props ?? {}) as Record<string, unknown>;
    expect((poProps.actions as { outside?: string } | undefined)?.outside).toBe("close");
    expect(poProps.lightDismiss).toBeUndefined();

    // 5. Model picker keeps snug preview="none" and sets tap="select" when supportsPickerTap is enabled
    const modelTap = renderUnifiedModelOverlay({
      models: [
        {
          id: "claude::opus",
          providerInstanceId: "claude" as ModelChoice["providerInstanceId"],
          providerLabel: "Claude",
          driver: "claudeAgent",
          model: "claude-opus-4-6",
          name: "Claude Opus 4.6",
          ready: true,
        },
      ],
      currentModelId: "claude::opus",
      query: "",
      selectedModelId: "claude::opus",
      effortControl: ctrl,
      selectedEffortId: "medium",
      fastModeControl: null,
      supportsPickerTap: true,
      runtimeMode: "auto",
      interactionMode: "default",
      onSelectModel: () => {},
      onPickModel: () => {},
      onPickEffort: () => {},
      onToggleFast: () => {},
      onPickRuntimeMode: () => {},
      onTogglePlan: () => {},
      onClearQuery: () => {},
      onClose: () => {},
    }) as unknown as Record<string, unknown>;
    const mtProps = (modelTap.props ?? {}) as Record<string, unknown>;
    expect(mtProps.preview).toBe("none");
    expect(mtProps.tap).toBe("select");

    // 5b. Antigravity top-step `xhigh` ("Extra") maps to blazing `max` glyph in composer & picker slider,
    //     while translating slider picks back to the real `"xhigh"` option ID; Claude keeps `xhigh` distinct from `max`
    const agConfig = {
      providers: [
        {
          instanceId: "antigravity",
          driver: "antigravity",
          displayName: "Antigravity",
          enabled: true,
          status: "ready",
          models: [
            {
              slug: "gemini-4-neon",
              name: "Gemini Neon",
              capabilities: {
                optionDescriptors: [
                  {
                    id: "thought_level",
                    label: "Thinking Level",
                    type: "select",
                    currentValue: "xhigh",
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
        {
          instanceId: "claudeAgent",
          driver: "claudeAgent",
          displayName: "Claude",
          enabled: true,
          status: "ready",
          models: [
            {
              slug: "claude-opus-5-5",
              name: "Claude Opus 5.5",
              capabilities: {
                optionDescriptors: [
                  {
                    id: "effort",
                    label: "Reasoning",
                    type: "select",
                    currentValue: "xhigh",
                    options: [
                      { id: "low", label: "Low" },
                      { id: "medium", label: "Medium" },
                      { id: "high", label: "High" },
                      { id: "xhigh", label: "Extra High" },
                      { id: "max", label: "Max" },
                      { id: "ultrathink", label: "Ultrathink" },
                    ],
                  },
                ],
              },
            },
          ],
        },
      ],
    } as never;

    const agEffort = resolveEffortControl(agConfig, {
      instanceId: "antigravity" as never,
      model: "gemini-4-neon",
      options: [{ id: "thought_level", value: "xhigh" }],
    });
    expect(agEffort?.glyphLevel).toBe("max");
    expect(agEffort?.glyphLevels).toEqual(["low", "medium", "high", "max"]);

    const claudeXhigh = resolveEffortControl(agConfig, {
      instanceId: "claudeAgent" as never,
      model: "claude-opus-5-5",
      options: [{ id: "effort", value: "xhigh" }],
    });
    expect(claudeXhigh?.glyphLevel).toBe("xhigh");
    const claudeUltra = resolveEffortControl(agConfig, {
      instanceId: "claudeAgent" as never,
      model: "claude-opus-5-5",
      options: [{ id: "effort", value: "ultrathink" }],
    });
    expect(claudeUltra?.glyphLevel).toBe("max");

    const pickedEfforts: string[] = [];
    const agPicker = renderUnifiedModelOverlay({
      serverConfig: agConfig,
      currentModelSelection: {
        instanceId: "antigravity" as never,
        model: "gemini-4-neon",
        options: [{ id: "thought_level", value: "xhigh" }],
      },
      models: [
        {
          id: "antigravity::gemini-4-neon",
          providerInstanceId: "antigravity" as ModelChoice["providerInstanceId"],
          providerLabel: "Antigravity",
          driver: "antigravity",
          model: "gemini-4-neon",
          name: "Gemini Neon",
          ready: true,
        },
      ],
      currentModelId: "antigravity::gemini-4-neon",
      query: "",
      selectedModelId: "antigravity::gemini-4-neon",
      effortControl: agEffort,
      selectedEffortId: "xhigh",
      fastModeControl: null,
      runtimeMode: "auto",
      interactionMode: "default",
      onSelectModel: () => {},
      onPickModel: () => {},
      onPickEffort: (id) => pickedEfforts.push(id),
      onToggleFast: () => {},
      onPickRuntimeMode: () => {},
      onTogglePlan: () => {},
      onClearQuery: () => {},
      onClose: () => {},
    }) as unknown as Record<string, unknown>;
    const agLevel = ((agPicker.props ?? {}) as Record<string, unknown>).level as {
      value: string;
      steps: Array<{ id: string; label: string }>;
    };
    expect(agLevel.value).toBe("max");
    expect(agLevel.steps).toEqual([
      { id: "low", label: "Low" },
      { id: "medium", label: "Medium" },
      { id: "high", label: "High" },
      { id: "max", label: "Extra" },
    ]);
    (
      (agPicker.handlers as Record<string, unknown>)?.onAction as Record<
        string,
        (ev: { value: string }) => void
      >
    )?.level?.({ value: "max" });
    expect(pickedEfforts).toEqual(["xhigh"]);

    // 6. Attach file picker virtualizes large file lists via window + onRange + tap="select"
    const manyEntries = Array.from({ length: 120 }, (_, i) => ({
      path: `src/file-${String(i).padStart(3, "0")}.ts`,
      kind: "file" as const,
      score: 1,
    }));
    const requestedRanges: Array<[number, number]> = [];
    const attachWindowed = renderAttachFilePicker({
      cwd: "/work/app",
      entries: manyEntries,
      query: "",
      selectedPath: "src/file-025.ts",
      loading: false,
      supportsWindow: true,
      supportsPickerTap: true,
      windowRange: { at: 20, count: 30 },
      onRange: (from, to) => requestedRanges.push([from, to]),
      onSelect: () => {},
      onPick: () => {},
      onClear: () => {},
      onClose: () => {},
    }) as unknown as Record<string, unknown>;
    const awProps = (attachWindowed.props ?? {}) as Record<string, unknown>;
    expect(awProps.window).toEqual({ at: 20, size: 120 });
    expect(awProps.total).toBe(120);
    expect(awProps.tap).toBe("select");
    expect((awProps.items as unknown[]).length).toBe(30);
    (
      attachWindowed.handlers as { onRange?: (ev: { from: number; to: number }) => void }
    )?.onRange?.({ from: 40, to: 80 });
    expect(requestedRanges).toEqual([[40, 80]]);

    // 7. Composer status segs attach structured hovercards (context window, PR, issue)
    const dockHover = renderThreadComposerDock(
      makeBaseDockProps({
        ctxMeter: { value: 0.42, label: "42%", total: "200k" },
        ctxUsage: {
          usedTokens: 84_000,
          maxTokens: 200_000,
          inputTokens: 70_000,
          outputTokens: 14_000,
        },
        primaryPr: {
          number: 99,
          url: "https://github.com/org/repo/pull/99",
          snapshot: { title: "Upgrade Tern SDK", state: "OPEN", checksState: "SUCCESS" } as never,
        },
        linkedIssues: [
          {
            displayKey: "ENG-42",
            title: "Adopt Tern 1.0.3",
            url: "https://linear.app/issue/ENG-42",
          },
        ],
      }),
    );
    const ctxSeg = findNode(
      dockHover,
      (n) => (n.props as Record<string, unknown>)?.key === "foot_ctx",
    );
    const prSeg = findNode(
      dockHover,
      (n) => (n.props as Record<string, unknown>)?.key === "foot_pr",
    );
    const issSeg = findNode(
      dockHover,
      (n) => (n.props as Record<string, unknown>)?.key === "foot_iss_0",
    );
    expect(JSON.stringify((ctxSeg?.props as Record<string, unknown>)?.hovercard)).toContain(
      "Context window",
    );
    expect(JSON.stringify((prSeg?.props as Record<string, unknown>)?.hovercard)).toContain(
      "Upgrade Tern SDK",
    );
    expect(JSON.stringify((issSeg?.props as Record<string, unknown>)?.hovercard)).toContain(
      "Adopt Tern 1.0.3",
    );

    // 8. Find-in-thread embeds Prev/Next match buttons natively inside <input buttons>
    const stepped: number[] = [];
    const searchSheet = renderThreadSearchSheet({
      query: "foo",
      loading: false,
      error: null,
      result: {
        totalMatches: 3,
        activeIndex: 0,
        matches: [
          { itemId: "i1", snippet: "foo 1" },
          { itemId: "i2", snippet: "foo 2" },
        ],
      } as never,
      selectedIndex: 0,
      onChangeQuery: () => {},
      onSelectIndex: () => {},
      onStep: (d) => stepped.push(d),
      onCopySnippet: () => {},
      onClose: () => {},
    }) as unknown as Record<string, unknown>;
    const searchInput = findNode(searchSheet, (n) => n.kind === "input");
    const inputButtons = ((searchInput?.props as Record<string, unknown>)?.buttons ?? []) as Array<{
      act: string;
    }>;
    expect(inputButtons.map((b) => b.act)).toEqual(["prev", "next"]);
    const inputOnAction = (searchInput?.handlers as Record<string, unknown>)?.onAction as Record<
      string,
      () => void
    >;
    inputOnAction.prev?.();
    inputOnAction.next?.();
    expect(stepped).toEqual([-1, 1]);

    // 9. Pending composer attachments strip scopes transition="layout" with stable motionKeys
    const attDock = renderThreadComposerDock(
      makeBaseDockProps({
        pendingAttachments: [
          {
            id: "att-1",
            type: "image",
            name: "diagram.png",
            mimeType: "image/png",
            sizeBytes: 1200,
          },
          {
            id: "att-2",
            type: "file",
            name: "notes.md",
            mimeType: "text/markdown",
            sizeBytes: 340,
          },
        ],
      }),
    );
    const attRow = findNode(
      attDock,
      (n) => (n.props as Record<string, unknown>)?.key === "pending_imgs",
    );
    expect((attRow?.props as Record<string, unknown>)?.transition).toBe("layout");
    const attChildren = (attRow?.children ?? []) as Array<{ props?: Record<string, unknown> }>;
    expect(attChildren.map((c) => c.props?.motionKey)).toEqual(["att_att-1", "att_att-2"]);
  });
});
