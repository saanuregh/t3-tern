import { describe, expect, test } from "bun:test";
import type { Key, Session } from "@stencil-hq/tern";
import type { ModelChoice, T3Backend } from "../src/t3/backend.ts";
import type {
  OrchestrationProjectShell,
  ProjectId,
  RunId,
  RuntimeMode,
  ServerConfig,
  ThreadId,
  TurnItemId,
} from "../src/t3/contracts.ts";
import { createDraft } from "../src/ui/composer/draft.ts";
import { createThreadDraftStore } from "../src/ui/composer/draftStore.ts";
import { createDiffPanelState } from "../src/ui/overlays/diffSheet.tsx";
import { createThreadActions } from "../src/ui/thread/actions.ts";
import { createThreadAssetManager } from "../src/ui/thread/assets.ts";
import {
  dispatchSheetPaste,
  dispatchThreadGlobalKey,
  dispatchThreadModalKey,
  type ModalKeyUiSlice,
  type ThreadGlobalKeyContext,
  type ThreadModalKeyContext,
  type ThreadModalKind,
} from "../src/ui/thread/keys.ts";
import { createPaneAskAndPalette } from "../src/ui/thread/paneAskAndPalette.ts";
import type { ThreadPaneState } from "../src/ui/thread/state.ts";
import { createWorkspaceSheetsController } from "../src/ui/thread/workspaceSheets.ts";
import { TurnItemRenderCache } from "../src/ui/turn/cache.ts";

function makeKey(overrides: Partial<Key>): Key {
  return {
    name: "",
    text: "",
    ctrl: false,
    alt: false,
    shift: false,
    meta: false,
    ...overrides,
  } as Key;
}

const SAMPLE_MODELS: ModelChoice[] = [
  {
    id: "claude::sonnet",
    providerInstanceId: "claude" as ModelChoice["providerInstanceId"],
    providerLabel: "Claude",
    driver: "claudeAgent",
    model: "claude-sonnet-4",
    name: "Sonnet 4",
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

const SAMPLE_PROJECTS: OrchestrationProjectShell[] = [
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

function createModalCtx(modal: ThreadModalKind) {
  let activeModal = modal;
  const ui: ModalKeyUiSlice = {
    paletteQuery: "",
    paletteSelectedId: undefined,
    projectPickerQuery: "",
    projectPickerSelectedId: SAMPLE_PROJECTS[0]!.id as ProjectId | undefined,
    modelPickerQuery: "",
    modelPickerScope: "all",
    modelPickerSelectedId: SAMPLE_MODELS[0]!.id as string | undefined,
    effortPickerSelectedId: "medium" as string | undefined,
    runtimePickerSelected: "auto-accept-edits" as RuntimeMode,
    agentsFilter: "all",
    agentsSelectedId: undefined,
    agentsExpandedId: null,
    prefsPage: "thread",
    prefsFocusRowId: undefined,
  };
  let pickedModel: ModelChoice | null = null;
  let pickedEffort: string | null = null;
  let pickedProject: ProjectId | null = null;
  let pickedRuntime: RuntimeMode | null = null;

  const ctx: ThreadModalKeyContext = {
    get activeModal() {
      return activeModal;
    },
    setModal: (next) => {
      activeModal = next;
    },
    render: () => {},
    ui,
    sheets: {
      diffState: createDiffPanelState(),
      diffSelectedCheckpointId: undefined,
      loadDiffs: async (tab) => {
        if (tab) ctx.sheets.diffState.tab = tab;
      },
      attachPickerQuery: "",
      attachPickerSelectedPath: undefined,
      getAttachPickerEntries: () => [],
      refreshAttachFilePicker: () => {},
      branchSheetTab: "branches",
      branchQuery: "",
      branchSelectedRef: undefined,
      prReference: "",
      clearBranchError: () => {},
      getBranchRefs: () => [],
      refreshBranchRefs: () => {},
      switchToBranch: async () => {},
      launchPrThread: async () => {},
    },
    projects: SAMPLE_PROJECTS,
    availableModels: SAMPLE_MODELS,
    getCurrentEffortControl: () => ({
      descriptor: {
        id: "reasoningEffort",
        label: "Thinking",
        type: "select",
        options: [],
      } as unknown as NonNullable<
        ReturnType<ThreadModalKeyContext["getCurrentEffortControl"]>
      >["descriptor"],
      choices: [
        { id: "low", label: "Low" },
        { id: "medium", label: "Medium" },
        { id: "high", label: "High" },
      ],
      currentId: "medium",
      currentLabel: "Medium",
      glyphLevel: "medium",
      glyphLevels: ["low", "medium", "high"],
    }),
    getCurrentCwd: () => null,
    pickDraftProject: (id) => {
      pickedProject = id;
    },
    openNewThreadDialog: () => {},
    selectThread: async () => {},
    pickModelChoice: async (choice) => {
      pickedModel = choice;
    },
    pickEffortChoice: async (id) => {
      pickedEffort = id;
    },
    pickRuntimeMode: async (mode) => {
      pickedRuntime = mode;
    },
    attachLocalFilePaths: async () => {},
  };

  return {
    ctx,
    getState: () => ({
      activeModal,
      modelScope: ui.modelPickerScope,
      modelSelected: ui.modelPickerSelectedId,
      effortSelected: ui.effortPickerSelectedId,
      pickedModel,
      pickedEffort,
      pickedProject,
      pickedRuntime,
      projectQuery: ui.projectPickerQuery,
      projectSelected: ui.projectPickerSelectedId,
    }),
  };
}

describe("threadKeys modal and global key dispatcher", () => {
  test("models modal cycles provider scopes with Tab, steps effort with Left/Right, picks model on Enter, and toggles closed on Ctrl+M", () => {
    const harness = createModalCtx("models");

    dispatchThreadModalKey(makeKey({ name: "tab" }), harness.ctx);
    expect(harness.getState().modelScope).toBe("Claude");

    dispatchThreadModalKey(makeKey({ name: "right" }), harness.ctx);
    expect(harness.getState().effortSelected).toBe("high");
    expect(harness.getState().pickedEffort).toBe("high");

    dispatchThreadModalKey(makeKey({ name: "left" }), harness.ctx);
    expect(harness.getState().effortSelected).toBe("medium");

    dispatchThreadModalKey(makeKey({ name: "enter" }), harness.ctx);
    expect(harness.getState().pickedModel?.id).toBe("claude::sonnet");

    dispatchThreadModalKey(makeKey({ name: "m", ctrl: true }), harness.ctx);
    expect(harness.getState().activeModal).toBe("none");
  });

  test("projects modal filters by typing and picks selected project on Enter", () => {
    const harness = createModalCtx("projects");
    dispatchThreadModalKey(makeKey({ name: "down" }), harness.ctx);
    expect(harness.getState().projectSelected).toBe("p2" as ProjectId);

    dispatchThreadModalKey(makeKey({ name: "enter" }), harness.ctx);
    expect(harness.getState().pickedProject).toBe("p2" as ProjectId);
  });

  test("global keys route Ctrl+Enter (steer vs send-and-next), Ctrl+Alt+Enter, Tab ghost accept, Ctrl+P palette, Alt+W in draft mode, and preserve Ctrl+E / Ctrl+W readline editing", () => {
    const events: string[] = [];
    let running = false;
    let draftMode = true;
    const draft = createDraft("");

    const ctx: ThreadGlobalKeyContext = {
      draft,
      activeMention: null,
      mentionCandidates: [],
      getMentionSelectedIdx: () => 0,
      setMentionSelectedIdx: () => {},
      clearMentions: () => {},
      pickMentionCandidate: () => {},
      promptSuggestion: { runId: "run_1" as RunId, text: "run the 26.11 check too" },
      acceptPromptSuggestion: (text) => {
        draft.text = text;
        draft.cursor = text.length;
        events.push(`accept:${text}`);
      },
      dismissPromptSuggestion: () => {
        events.push("dismiss-suggestion");
      },
      isCurrentThreadRunning: () => running,
      isDraftMode: () => draftMode,
      runAction: (id) => events.push(`action:${id}`),
      submitText: async (text, mode) => {
        events.push(`submit:${mode ?? "auto"}:${text}`);
      },
      submitAndNextThread: async () => {
        events.push("submit-and-next");
      },
      submitAndNewThread: async () => {
        events.push("submit-and-new");
      },
      refreshMentions: () => {},
      render: () => {},
    };

    // Escape dismisses ghost prompt suggestion when idle & empty
    dispatchThreadGlobalKey(makeKey({ name: "escape" }), ctx);
    expect(events).toContain("dismiss-suggestion");

    // Right Arrow also accepts ghost prompt suggestion when idle & empty (matching T3 Code)
    dispatchThreadGlobalKey(makeKey({ name: "right" }), ctx);
    expect(events).toContain("accept:run the 26.11 check too");
    draft.text = "";
    draft.cursor = 0;

    // Tab accepts ghost prompt suggestion when idle & empty
    dispatchThreadGlobalKey(makeKey({ name: "tab" }), ctx);
    expect(events.filter((e) => e === "accept:run the 26.11 check too").length).toBe(2);

    // Ctrl+A moves to line start, Ctrl+E moves back to line end (NOT hijacked by model picker!)
    dispatchThreadGlobalKey(makeKey({ name: "a", ctrl: true }), ctx);
    expect(draft.cursor).toBe(0);
    dispatchThreadGlobalKey(makeKey({ name: "e", ctrl: true }), ctx);
    expect(draft.cursor).toBe(draft.text.length);

    // Ctrl+W deletes word backward even in draft mode (NOT hijacked by worktree toggle!)
    dispatchThreadGlobalKey(makeKey({ name: "w", ctrl: true }), ctx);
    expect(draft.text).toBe("run the 26.11 check");

    // Alt+W toggles workspace mode in draft mode only
    dispatchThreadGlobalKey(makeKey({ name: "w", alt: true }), ctx);
    expect(events.at(-1)).toBe("action:toggleWorktree");
    draftMode = false;
    const before = events.length;
    dispatchThreadGlobalKey(makeKey({ name: "w", alt: true }), ctx);
    expect(events.length).toBe(before);

    // Ctrl+P opens Action Palette, Shift+Tab toggles plan mode, Ctrl+B opens branch sheet
    dispatchThreadGlobalKey(makeKey({ name: "p", ctrl: true }), ctx);
    dispatchThreadGlobalKey(makeKey({ name: "tab", shift: true }), ctx);
    dispatchThreadGlobalKey(makeKey({ name: "b", ctrl: true }), ctx);
    expect(events.slice(-3)).toEqual(["action:palette", "action:plan", "action:branch"]);

    // Ctrl+Enter when idle -> submitAndNextThread; when running -> steer
    dispatchThreadGlobalKey(makeKey({ name: "enter", ctrl: true }), ctx);
    expect(events.at(-1)).toBe("submit-and-next");

    running = true;
    dispatchThreadGlobalKey(makeKey({ name: "enter", ctrl: true }), ctx);
    expect(events.at(-1)).toBe(`submit:steer:${draft.text}`);

    // Ctrl+Alt+Enter -> submitAndNewThread
    dispatchThreadGlobalKey(makeKey({ name: "enter", ctrl: true, alt: true }), ctx);
    expect(events.at(-1)).toBe("submit-and-new");

    // Alt+Enter -> queue
    dispatchThreadGlobalKey(makeKey({ name: "enter", alt: true }), ctx);
    expect(events.at(-1)).toBe(`submit:queue:${draft.text}`);
  });

  test("routes Ctrl+O fold-all, Alt+G subagents, Alt+, prefs, Alt+A attach, prompt history, diff sheet o/a, and PR sheet paste", () => {
    const events: string[] = [];
    const draft = createDraft("");
    const ctx: ThreadGlobalKeyContext = {
      draft,
      activeMention: null,
      mentionCandidates: [],
      getMentionSelectedIdx: () => 0,
      setMentionSelectedIdx: () => {},
      clearMentions: () => {},
      pickMentionCandidate: () => {},
      promptSuggestion: null,
      acceptPromptSuggestion: () => {},
      isCurrentThreadRunning: () => false,
      isDraftMode: () => false,
      runAction: (id) => events.push(id),
      recallPromptHistory: (dir) => {
        events.push(`history:${dir}`);
        return true;
      },
      submitText: async () => {},
      submitAndNextThread: async () => {},
      submitAndNewThread: async () => {},
      refreshMentions: () => {},
      render: () => {},
    };

    dispatchThreadGlobalKey(makeKey({ name: "o", ctrl: true }), ctx);
    dispatchThreadGlobalKey(makeKey({ name: "g", alt: true }), ctx);
    dispatchThreadGlobalKey(makeKey({ name: ",", text: ",", alt: true }), ctx);
    dispatchThreadGlobalKey(makeKey({ name: "a", alt: true }), ctx);
    dispatchThreadGlobalKey(makeKey({ name: "up" }), ctx);
    dispatchThreadGlobalKey(makeKey({ name: "down" }), ctx);
    expect(events).toEqual(["foldAll", "agents", "prefs", "attachFile", "history:-1", "history:1"]);

    const diffEvents: string[] = [];
    const diffHarness = createModalCtx("diffs");
    const checkpointCtx: ThreadModalKeyContext = {
      ...diffHarness.ctx,
      getCheckpoints: () =>
        ["cp1", "cp2", "cp3"].map((id) => ({ id, scopeId: "s", status: "ready" }) as never),
    };
    diffHarness.ctx.sheets.diffState.tab = "checkpoints";
    dispatchThreadModalKey(makeKey({ name: "down" }), checkpointCtx);
    dispatchThreadModalKey(makeKey({ name: "enter" }), checkpointCtx);
    expect(diffHarness.ctx.sheets.diffState.confirmRevertId).toBe("cp2");
    diffHarness.ctx.sheets.diffState.confirmRevertId = null;

    diffHarness.ctx.sheets.diffState.tab = "thread";
    diffHarness.ctx.sheets.diffState.files = [
      { path: "src/cli.tsx", patch: "", additions: 2, deletions: 1 },
    ];
    diffHarness.ctx.sheets.diffState.selectedFile = "src/cli.tsx";
    const diffCtx: ThreadModalKeyContext = {
      ...diffHarness.ctx,
      openDiffFileInEditor: (p) => diffEvents.push(`open:${p}`),
      askAboutDiffFile: (p) => diffEvents.push(`ask:${p}`),
    };
    dispatchThreadModalKey(makeKey({ name: "o" }), diffCtx);
    dispatchThreadModalKey(makeKey({ name: "a" }), diffCtx);
    expect(diffEvents).toEqual(["open:src/cli.tsx", "ask:src/cli.tsx"]);

    // Diffs Tab cycles only between checkpoints and thread
    dispatchThreadModalKey(makeKey({ name: "tab" }), diffCtx);
    expect(diffCtx.sheets.diffState.tab).toBe("checkpoints");
    dispatchThreadModalKey(makeKey({ name: "tab" }), diffCtx);
    expect(diffCtx.sheets.diffState.tab).toBe("thread");

    // Branch/PR sheet accepts pasted PR URLs
    const branchHarness = createModalCtx("branch");
    branchHarness.ctx.sheets.branchSheetTab = "pr";
    const pasted = dispatchSheetPaste("https://github.com/org/repo/pull/42\n", branchHarness.ctx);
    expect(pasted).toBe(true);
    expect(branchHarness.ctx.sheets.prReference).toBe("https://github.com/org/repo/pull/42");
  });

  test("single-line query fields and secret sheet ignore Shift+Enter and strip CR/LF on paste", () => {
    const paletteHarness = createModalCtx("palette");
    dispatchThreadModalKey(makeKey({ name: "char", text: "abc" }), paletteHarness.ctx);
    dispatchThreadModalKey(makeKey({ name: "enter", shift: true }), paletteHarness.ctx);
    dispatchThreadModalKey(makeKey({ name: "paste", text: "def\r\nghi\n" }), paletteHarness.ctx);
    expect(paletteHarness.ctx.ui.paletteQuery).toBe("abcdef ghi");
    expect(paletteHarness.ctx.ui.paletteQuery).not.toMatch(/[\r\n]/);

    let secretVal = "tok_";
    let submitted = false;
    const secretHarness = createModalCtx("secret");
    const secretCtx: ThreadModalKeyContext = {
      ...secretHarness.ctx,
      secret: {
        itemId: "sec_1",
        fields: [{ key: "__single__", label: "API Key" }],
        focusedFieldIdx: 0,
        getFieldValue: () => secretVal,
        setFieldValue: (_k, next) => {
          secretVal = next;
        },
        submit: () => {
          submitted = true;
        },
        decline: () => {},
      },
    };
    dispatchThreadModalKey(makeKey({ name: "enter", shift: true }), secretCtx);
    expect(submitted).toBe(false);
    expect(secretVal).toBe("tok_");

    dispatchThreadModalKey(makeKey({ name: "paste", text: "123\r\n456\n" }), secretCtx);
    expect(secretVal).toBe("tok_123456");
    expect(secretVal).not.toMatch(/[\r\n]/);
  });

  test("runtime modal constrains navigation and Enter selection to supportedRuntimeModes", () => {
    const runtimeHarness = createModalCtx("runtime");
    runtimeHarness.ctx.ui.runtimePickerSelected = "approval-required";
    const restrictedCtx: ThreadModalKeyContext = {
      ...runtimeHarness.ctx,
      getSupportedRuntimeModes: () => ["auto-accept-edits", "full-access"],
    };

    dispatchThreadModalKey(makeKey({ name: "down" }), restrictedCtx);
    expect(restrictedCtx.ui.runtimePickerSelected).toBe("full-access");
    dispatchThreadModalKey(makeKey({ name: "down" }), restrictedCtx);
    expect(restrictedCtx.ui.runtimePickerSelected).toBe("auto-accept-edits");

    // Even if runtimePickerSelected holds an unsupported mode, Enter clamps to supported modes
    restrictedCtx.ui.runtimePickerSelected = "approval-required";
    dispatchThreadModalKey(makeKey({ name: "enter" }), restrictedCtx);
    expect(runtimeHarness.getState().pickedRuntime).toBe("auto-accept-edits");
  });

  test("paneAskAndPalette cycles supported runtime modes, clears secretDrafts on decline, and keeps planComments on RPC failure", async () => {
    const serverConfig = {
      providers: [
        {
          instanceId: "claude",
          driver: "claudeAgent",
          supportedRuntimeModes: ["auto-accept-edits", "full-access"],
          models: [],
        },
      ],
    } as unknown as ServerConfig;

    const pickedRuntimeModes: RuntimeMode[] = [];
    let failSendMessage = true;
    const state: ThreadPaneState = {
      liveServerConfig: serverConfig,
      availableModels: [],
      shellSnapshot: null,
      activeThreadId: "th_1" as ThreadId,
      threadState: {
        projection: {
          thread: {
            id: "th_1",
            runtimeMode: "auto-accept-edits",
            interactionMode: "default",
            modelSelection: { instanceId: "claude", model: "claude-sonnet-4" },
          },
          runs: [],
          runtimeRequests: [],
          visibleTurnItems: [
            {
              sourceItemId: "sec_1",
              item: {
                type: "secret_request",
                id: "sec_1" as TurnItemId,
                label: "API Token",
                secretStatus: "pending",
              },
            },
          ],
        },
      } as unknown as ThreadPaneState["threadState"],
      loadedHistoryPages: [],
      loadingEarlierHistory: false,
      loadedDeferredPages: [],
      expandingDeferredCursors: new Set(),
      worktreeSetup: null,
      cancellingWorktreeSetup: false,
      reconnectingNotice: null,
      lastError: null,
      lastToast: null,
      activeModal: "none",
      resolvedGitBranch: null,
      resolvedGitBranchCwd: null,
      promptSuggestion: null,
      dismissedPromptSuggestionRunIds: new Set(),
      dismissedPlanFollowUpIds: new Set(),
      dismissedBannerKeys: new Set(),
      editingQueuedRun: null,
      manuallyMarkedUnread: false,
      assetsVersion: 0,
      draftMode: false,
      draftProjectId: null,
      draftWorkspaceMode: "root",
      draftBranch: null,
      draftModelSelection: null,
      draftRuntimeMode: "auto-accept-edits",
      draftInteractionMode: "default",
      draftEditorMode: "tern",
      draftLaunching: false,
      ui: createModalCtx("none").ctx.ui as ThreadPaneState["ui"],
      draft: createDraft(""),
      savedDrafts: createThreadDraftStore({ filePath: `/tmp/t3-test-ask-${process.pid}.json` }),
      collapsedOverrides: new Map(),
      questionDrafts: new Map(),
      questionSteps: new Map(),
      questionAttachments: new Map(),
      secretDrafts: new Map([["sec_1", { __single__: "secret-value" }]]),
      planComments: new Map(),
      planEdits: new Map(),
      editingPlanDocItemId: null,
      turnItemCache: new TurnItemRenderCache(),
    };

    const client = {
      answerSecretRequest: async () => {},
      sendMessage: async () => {
        if (failSendMessage) throw new Error("network down");
      },
    } as unknown as T3Backend;

    const askCtrl = createPaneAskAndPalette({
      client,
      state,
      actions: {
        pickRuntimeMode: async (mode: RuntimeMode) => {
          pickedRuntimeModes.push(mode);
        },
      } as never,
      getActiveShellThread: () => undefined,
      getCurrentModelSelection: () => ({
        instanceId: "claude" as never,
        model: "claude-sonnet-4",
      }),
      isCurrentThreadRunning: () => false,
      getCurrentCwd: () => null,
      openThreadShell: () => {},
      setModal: () => {},
      render: () => {},
      notify: () => {},
      setError: () => {},
      actionHandlers: () => ({}) as never,
    });

    // 1. activatePrefsRow("runtime_mode") cycles only over supportedRuntimeModes
    askCtrl.activatePrefsRow("runtime_mode", 1);
    expect(pickedRuntimeModes).toEqual(["full-access"]);

    // 2. Declining a secret request via handleAskOption(2) clears secretDrafts
    askCtrl.handleAskOption(2);
    await new Promise((r) => setTimeout(r, 10));
    expect(state.secretDrafts.has("sec_1")).toBe(false);

    // 3. Plan comments stay intact if sendMessage rejects, and clear once it succeeds
    state.threadState = {
      projection: {
        thread: { id: "th_1", runtimeMode: "auto-accept-edits", interactionMode: "plan" },
        runs: [],
        runtimeRequests: [],
        visibleTurnItems: [
          {
            sourceItemId: "plan_1",
            item: { type: "proposed_plan", id: "plan_1", markdown: "# Plan" },
          },
        ],
      },
    } as unknown as ThreadPaneState["threadState"];
    state.planComments.set("plan_1", [{ id: "c1", quote: "Step 1", note: "Clarify" }]);
    const askWithComments = createPaneAskAndPalette({
      client,
      state,
      actions: {} as never,
      getActiveShellThread: () =>
        ({ hasActionableProposedPlan: true }) as unknown as ReturnType<
          Parameters<typeof createPaneAskAndPalette>[0]["getActiveShellThread"]
        >,
      isCurrentThreadRunning: () => false,
      getCurrentCwd: () => null,
      openThreadShell: () => {},
      setModal: () => {},
      render: () => {},
      notify: () => {},
      setError: () => {},
      actionHandlers: () => ({}) as never,
    });

    // Failure keeps planComments
    askWithComments.handleAskOption(1);
    await new Promise((r) => setTimeout(r, 10));
    expect(state.planComments.has("plan_1")).toBe(true);

    // Success clears planComments
    failSendMessage = false;
    askWithComments.handleAskOption(1);
    await new Promise((r) => setTimeout(r, 10));
    expect(state.planComments.has("plan_1")).toBe(false);
  });

  test("workspaceSheets guards stale async responses across thread switches and blocks remote local-fs attach", async () => {
    let resolveBranch!: (v: { readonly refName: string }) => void;
    let resolveRefs!: (v: {
      readonly refs: readonly { readonly name: string; readonly current?: boolean }[];
    }) => void;
    const notices: string[] = [];
    const attachedLocal: string[][] = [];

    const state = {
      activeThreadId: "th_1" as ThreadId | null,
      activeModal: "branch" as ThreadModalKind,
      draftMode: false,
      resolvedGitBranch: null as string | null,
      resolvedGitBranchCwd: null as string | null,
    } as unknown as ThreadPaneState;

    const sheets = createWorkspaceSheetsController({
      client: {
        listVcsRefs: () =>
          new Promise((res) => {
            resolveRefs = res;
          }),
        switchVcsRef: () =>
          new Promise((res) => {
            resolveBranch = res;
          }),
      } as unknown as T3Backend,
      state,
      isRemoteEnv: true,
      getCurrentCwd: () => (state.activeThreadId === "th_1" ? "/repo/a" : "/repo/b"),
      getCurrentModelSelection: () => undefined,
      attachLocalFilePaths: async (paths) => {
        attachedLocal.push([...paths]);
      },
      selectThread: async () => {},
      setModal: (next) => {
        state.activeModal = next;
      },
      focusEditor: () => {},
      render: () => {},
      notify: (msg) => notices.push(msg),
    });

    sheets.refreshBranchRefs("");
    const switchPromise = sheets.switchToBranch("feat/x");

    // User switches thread before RPCs finish and opens a different modal
    state.activeThreadId = "th_2" as ThreadId;
    state.activeModal = "prefs";

    resolveRefs({ refs: [{ name: "feat/x", current: true }] });
    resolveBranch({ refName: "feat/x" });
    await switchPromise;
    await new Promise((r) => setTimeout(r, 10));

    expect(sheets.getBranchRefs()).toEqual([]);
    expect(state.resolvedGitBranch).toBeNull();
    expect(state.activeModal).toBe("prefs");

    // Remote env fallback picker notifies cleanly instead of reading local filesystem
    await sheets.attachPickedPath("src/index.ts");
    expect(attachedLocal).toEqual([]);
    expect(notices.some((m) => m.includes("@mention"))).toBe(true);
  });

  test("assets validates image paste size, catches stageTernBlob errors, and ignores cache hits in preload budget", async () => {
    const errors: string[] = [];
    let mintedUrls = 0;
    const assets = createThreadAssetManager({
      client: {
        endpoint: { httpBaseUrl: "http://127.0.0.1:3774" },
        createAssetUrl: async (res: { readonly attachmentId?: string }) => {
          mintedUrls += 1;
          return { relativeUrl: `/assets/${res.attachmentId ?? "x"}` };
        },
      } as unknown as T3Backend,
      session: {
        blob: () => {
          throw new RangeError("blob too large");
        },
        blobs: async () => [],
      } as unknown as Session,
      isRemoteEnv: true,
      onUpdate: () => {},
      onNotify: () => {},
      onError: (msg) => errors.push(msg),
    });

    // 1. Oversized image (> 16 MB) is rejected cleanly
    assets.queuePendingImage({
      mimeType: "image/png",
      bytes: new Uint8Array(16 * 1024 * 1024 + 1),
      name: "huge.png",
    });
    expect(assets.pendingAttachments).toHaveLength(0);
    expect(errors.at(-1)).toContain("16 MB");

    // 2. stageTernBlob throwing RangeError is caught instead of crashing stdin handler
    const prevBlobDir = process.env.TERN_BLOB_DIR;
    delete process.env.TERN_BLOB_DIR;
    try {
      assets.queuePendingImage({
        mimeType: "image/png",
        bytes: new Uint8Array([1, 2, 3]),
        name: "small.png",
      });
    } finally {
      if (prevBlobDir !== undefined) process.env.TERN_BLOB_DIR = prevBlobDir;
    }
    expect(assets.pendingAttachments).toHaveLength(0);
    expect(errors.at(-1)).toContain("Could not stage pasted image");

    // 3. Cached html_render items do not burn the 32-item preload budget
    for (let i = 0; i < 40; i += 1) {
      assets.assetUrls.set(`html:cached_${i}`, `http://127.0.0.1:3774/assets/cached_${i}`);
    }
    const rows = [
      {
        sourceItemId: "new_html",
        item: {
          type: "dynamic_tool",
          toolName: "execute",
          output: { htmlRender: { attachmentId: "fresh_1", title: "Fresh", height: 240 } },
        },
      },
      ...Array.from({ length: 40 }, (_, i) => ({
        sourceItemId: `cached_${i}`,
        item: {
          type: "dynamic_tool",
          toolName: "execute",
          output: {
            htmlRender: { attachmentId: `cached_${i}`, title: `Cached ${i}`, height: 240 },
          },
        },
      })),
    ] as unknown as Parameters<typeof assets.preloadTurnMedia>[0];

    assets.preloadTurnMedia(rows, "th_1" as ThreadId, null);
    await new Promise((r) => setTimeout(r, 10));
    expect(mintedUrls).toBe(1);
    expect(assets.assetUrls.has("html:fresh_1")).toBe(true);
  });

  test("submitText does not restore draft or error into a different thread after thread switch", async () => {
    let rejectSend!: (err: Error) => void;
    const state = {
      activeThreadId: "th_1" as ThreadId | null,
      draftMode: false,
      draftLaunching: false,
      draft: createDraft("send this to th_1"),
      savedDrafts: createThreadDraftStore({ filePath: `/tmp/t3-test-act-${process.pid}.json` }),
      promptSuggestion: null,
      lastError: null as string | null,
      availableModels: [],
      shellSnapshot: null,
      threadState: null,
    } as unknown as ThreadPaneState;
    const pendingAttachments = [
      {
        id: "att_1",
        type: "image" as const,
        name: "shot.png",
        mimeType: "image/png",
        sizeBytes: 4,
        dataUrl: "data:image/png;base64,AAAA",
      },
    ];

    const actions = createThreadActions({
      client: {
        sendMessage: () =>
          new Promise<void>((_res, rej) => {
            rejectSend = rej;
          }),
      } as unknown as T3Backend,
      state,
      pendingAttachments,
      ensureDraftDefaults: () => {},
      getDraftProject: () => undefined,
      getCurrentModelSelection: () => undefined,
      clearMentions: () => {},
      isCurrentThreadRunning: () => false,
      selectThread: async () => {},
      enterDraftMode: async () => {},
      setModal: () => {},
      focusEditor: () => {},
      render: () => {},
      notify: () => {},
    });

    const submitPromise = actions.submitText(state.draft.text);
    // Switch to th_2 while sendMessage is in flight
    state.activeThreadId = "th_2" as ThreadId;
    state.draft.text = "typing in th_2";
    state.draft.cursor = state.draft.text.length;

    rejectSend(new Error("RPC timeout"));
    const ok = await submitPromise;
    expect(ok).toBe(false);
    expect(state.draft.text).toBe("typing in th_2");
    expect(pendingAttachments).toHaveLength(0);
    expect(state.lastError).toBeNull();
  });
});

// Keep ThreadId import referenced for typecheck cleanliness
const _unusedThreadId: ThreadId | null = null;
void _unusedThreadId;
