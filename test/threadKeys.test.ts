import { describe, expect, test } from "bun:test";
import type { Key } from "@stencil-hq/tern";
import type { ModelChoice } from "../src/t3/backend.ts";
import type {
  OrchestrationProjectShell,
  ProjectId,
  RunId,
  RuntimeMode,
  ThreadId,
} from "../src/t3/contracts.ts";
import { createDiffPanelState } from "../src/ui/overlays/diffSheet.tsx";
import { createDraft } from "../src/ui/composer/draft.ts";
import {
  dispatchThreadGlobalKey,
  dispatchThreadModalKey,
  type ThreadGlobalKeyContext,
  type ThreadModalKeyContext,
  type ThreadModalKind,
} from "../src/ui/thread/keys.ts";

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
    workspaceRoot: "/home/sr/projects/personal/t3-tern",
    defaultModelSelection: null,
  } as OrchestrationProjectShell,
  {
    id: "p2" as ProjectId,
    title: "dotfiles",
    workspaceRoot: "/home/sr/projects/personal/dotfiles",
    defaultModelSelection: null,
  } as OrchestrationProjectShell,
];

function createModalCtx(modal: ThreadModalKind) {
  let activeModal = modal;
  const ui = {
    projectPickerQuery: "",
    projectPickerSelectedId: SAMPLE_PROJECTS[0]!.id as ProjectId | undefined,
    modelPickerQuery: "",
    modelPickerScope: "all",
    modelPickerSelectedId: SAMPLE_MODELS[0]!.id as string | undefined,
    effortPickerSelectedId: "medium" as string | undefined,
    runtimePickerSelected: "auto-accept-edits" as RuntimeMode,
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
    search: {
      threadPickerQuery: "",
      threadPickerTab: "active",
      threadPickerSelectedId: undefined,
      findQuery: "",
      getMergedShellThreads: () => [],
      getServerSearchThreads: () => [],
      getServerSearchMatches: () => [],
      scheduleServerThreadSearch: () => {},
      getFindResult: () => null,
      clearFindResult: () => {},
      runInThreadFind: () => {},
    },
    sheets: {
      diffState: createDiffPanelState(),
      loadDiffs: async () => {},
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
  test("models modal cycles provider scopes with Tab, steps effort with Left/Right, and picks model on Enter", () => {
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

    dispatchThreadModalKey(makeKey({ name: "escape" }), harness.ctx);
    expect(harness.getState().activeModal).toBe("none");
  });

  test("projects modal filters by typing and picks selected project on Enter", () => {
    const harness = createModalCtx("projects");
    dispatchThreadModalKey(makeKey({ name: "down" }), harness.ctx);
    expect(harness.getState().projectSelected).toBe("p2" as ProjectId);

    dispatchThreadModalKey(makeKey({ name: "enter" }), harness.ctx);
    expect(harness.getState().pickedProject).toBe("p2" as ProjectId);
  });

  test("global keys route Ctrl+Enter (steer vs send-and-next), Ctrl+Alt+Enter, Tab ghost accept, Ctrl+E, and Ctrl+W in draft mode", () => {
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
        events.push(`accept:${text}`);
      },
      isCurrentThreadRunning: () => running,
      togglePlanMode: async () => {
        events.push("plan");
      },
      openThreadPicker: () => events.push("threads"),
      openNewThreadDialog: () => events.push("new"),
      openModelPicker: () => events.push("models"),
      openRuntimePicker: () => events.push("runtime"),
      openDiffSheet: () => events.push("diffs"),
      openAgentsSheet: () => events.push("agents"),
      openFindBar: () => events.push("find"),
      stopActiveRun: async () => {
        events.push("stop");
      },
      toggleSettleThread: async () => {
        events.push("settle");
      },
      isDraftMode: () => draftMode,
      toggleDraftWorkspaceMode: () => events.push("toggle-ws"),
      openPrefs: () => events.push("prefs"),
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

    // Tab accepts ghost prompt suggestion when idle & empty
    dispatchThreadGlobalKey(makeKey({ name: "tab" }), ctx);
    expect(events).toContain("accept:run the 26.11 check too");

    // Ctrl+E opens unified model+effort picker
    dispatchThreadGlobalKey(makeKey({ name: "e", ctrl: true }), ctx);
    expect(events).toContain("models");

    // Ctrl+W toggles workspace mode only in draft mode
    dispatchThreadGlobalKey(makeKey({ name: "w", ctrl: true }), ctx);
    expect(events).toContain("toggle-ws");
    draftMode = false;
    const before = events.length;
    dispatchThreadGlobalKey(makeKey({ name: "w", ctrl: true }), ctx);
    expect(events.length).toBe(before);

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

  test("routes Ctrl+Shift+O fold-all, prompt history Up/Down, and diff sheet o/a actions", () => {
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
      togglePlanMode: async () => {},
      openThreadPicker: () => {},
      openNewThreadDialog: () => {},
      openModelPicker: () => {},
      openRuntimePicker: () => {},
      openDiffSheet: () => {},
      openAgentsSheet: () => {},
      openFindBar: () => {},
      toggleFoldAllTools: () => events.push("fold-all"),
      recallPromptHistory: (dir) => {
        events.push(`history:${dir}`);
        return true;
      },
      stopActiveRun: async () => {},
      toggleSettleThread: async () => {},
      isDraftMode: () => false,
      toggleDraftWorkspaceMode: () => {},
      openPrefs: () => {},
      submitText: async () => {},
      submitAndNextThread: async () => {},
      submitAndNewThread: async () => {},
      refreshMentions: () => {},
      render: () => {},
    };

    dispatchThreadGlobalKey(makeKey({ name: "o", ctrl: true, shift: true }), ctx);
    dispatchThreadGlobalKey(makeKey({ name: "up" }), ctx);
    dispatchThreadGlobalKey(makeKey({ name: "down" }), ctx);
    expect(events).toEqual(["fold-all", "history:-1", "history:1"]);

    const diffEvents: string[] = [];
    const diffHarness = createModalCtx("diffs");
    diffHarness.ctx.sheets.diffState.files = [
      { path: "src/cli.tsx", patch: "", additions: 2, deletions: 1 },
    ];
    diffHarness.ctx.sheets.diffState.selectedFile = "src/cli.tsx";
    const diffCtx = {
      ...diffHarness.ctx,
      openDiffFileInEditor: (p: string) => diffEvents.push(`open:${p}`),
      askAboutDiffFile: (p: string) => diffEvents.push(`ask:${p}`),
    };
    dispatchThreadModalKey(makeKey({ name: "o" }), diffCtx);
    dispatchThreadModalKey(makeKey({ name: "a" }), diffCtx);
    expect(diffEvents).toEqual(["open:src/cli.tsx", "ask:src/cli.tsx"]);
  });
});

// Keep ThreadId import referenced for typecheck cleanliness
const _unusedThreadId: ThreadId | null = null;
void _unusedThreadId;
