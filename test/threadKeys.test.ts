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
import { createDraft } from "../src/ui/composer/draft.ts";
import { createDiffPanelState } from "../src/ui/overlays/diffSheet.tsx";
import {
  dispatchSheetPaste,
  dispatchThreadGlobalKey,
  dispatchThreadModalKey,
  type ModalKeyUiSlice,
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

    // Tab accepts ghost prompt suggestion when idle & empty
    dispatchThreadGlobalKey(makeKey({ name: "tab" }), ctx);
    expect(events).toContain("accept:run the 26.11 check too");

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
});

// Keep ThreadId import referenced for typecheck cleanliness
const _unusedThreadId: ThreadId | null = null;
void _unusedThreadId;
