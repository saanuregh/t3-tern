/** @jsxImportSource @stencil-hq/tern */
import { View } from "@stencil-hq/tern";
import { describe, expect, test } from "bun:test";
import type { ModelChoice, T3Backend } from "../src/t3/backend.ts";
import type { OrchestrationProjectShell, ProjectId, RunId, ThreadId } from "../src/t3/contracts.ts";
import { createDraft } from "../src/ui/composer/draft.ts";
import {
  renderBranchAndPrSheet,
  renderMentionPopup,
  renderProjectPicker,
  renderSecretSheet,
  renderUnifiedModelOverlay,
} from "../src/ui/overlays/modals.tsx";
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
    hostLabel: "rk-sr-p16v",
    hostUrl: "http://127.0.0.1:3774",
    currentCwd: "/home/sr/projects/personal/t3-tern",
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
    expect(props.scopeStyle).toBe("rail");
    expect(Array.isArray(props.scopes)).toBe(true);
    expect((props.level as Record<string, unknown>)?.value).toBe("high");
    const strip = (props.strip as { items?: { id: string; on?: boolean }[] })?.items ?? [];
    expect(strip.some((s) => s.id === "plan" && s.on === true)).toBe(true);
    expect(strip.some((s) => s.id === "fast" && s.on === true)).toBe(true);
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

    // Idle empty draft with promptSuggestion emits native `ghost` suffix
    const ghostDock = renderThreadComposerDock(
      makeBaseDockProps({
        draft: createDraft(""),
        promptSuggestion: { runId: "run_1" as RunId, text: "run the tests" },
      }),
    );
    const ghostEditor = findNode(ghostDock, (n) => n.kind === "editor");
    expect((ghostEditor?.props as Record<string, unknown>)?.ghost).toBe("run the tests");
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
        reconnectingNotice: "Reconnecting to rk-sr-p16v…",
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
    const threadDock = renderThreadComposerDock(
      makeBaseDockProps({
        currentCwd: "/repo/wt",
        branchLabel: "feat/footer",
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
        (() => void) | undefined;
      expect(typeof onClick).toBe("function");
      onClick?.();
    };
    clickSeg(threadDock, "foot_env");
    clickSeg(threadDock, "foot_co");
    clickSeg(threadDock, "foot_br");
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
    clickSeg(draftDock, "foot_env");
    clickSeg(draftDock, "foot_proj");
    clickSeg(draftDock, "foot_ws");
    clickSeg(draftDock, "foot_br");
    expect(draftFired).toEqual(["prefs", "proj", "ws", "branch"]);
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
    expect(THREAD_SURFACE_CSS).toContain('[data-role="t3.composer.foot"]');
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
      ((ev: { item: string }) => void) | undefined;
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

    // Moving past the token (space) resets dismissal so a new trigger opens normally
    state.draft.text = "/com ";
    state.draft.cursor = 5;
    ctrl.refreshMentions();
    expect(ctrl.getActiveMention()).toBeNull();
    state.draft.text = "/com /m";
    state.draft.cursor = 7;
    ctrl.refreshMentions();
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
        ((ev: { from: number; to: number; text: string; cursor: number }) => void) | undefined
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
        ((ev: { from: number; to: number; text: string; cursor: number }) => void) | undefined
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
        ((ev: { from: number; to: number; text: string; cursor: number }) => void) | undefined
    )?.({ from: 3, to: 3, text: "3", cursor: 4 });
    (
      (bpPrIn?.handlers as Record<string, unknown> | undefined)?.onAction as
        Record<string, () => void> | undefined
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
        (() => void) | undefined
    )?.();
    expect(submitted).toBe(0);
    (
      (secInput1?.handlers as Record<string, unknown> | undefined)?.onEdit as
        ((ev: { from: number; to: number; text: string; cursor: number }) => void) | undefined
    )?.({ from: 2, to: 2, text: "X", cursor: 3 });
    expect(secretVal).toBe("abXcdef");
    const sec2 = renderSec(true);
    const secInput2 = findNode(sec2, (n) => n.kind === "input");
    expect((secInput2?.props as Record<string, unknown>)?.cursor).toBe(3);
    (
      (secInput2?.handlers as Record<string, unknown> | undefined)?.onSend as
        (() => void) | undefined
    )?.();
    expect(submitted).toBe(1);

    // 4. Unified model overlay includes "auto" permission chip when supported or active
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
    expect(stripItems.some((s) => s.id === "perm:auto" && s.on === true)).toBe(true);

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
      onClose: () => {},
    });
    const tapeJson = JSON.stringify(tape);
    expect(tapeJson).toContain('"follow":true');
    expect(tapeJson).toContain('"status":"running"');
    expect(tapeJson).toContain('"state":"run"');
    expect(tapeJson).toContain('"status":"stopped"');
  });
});
