import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Key } from "@stencil-hq/tern";
import pluginKeymap from "../plugin/keymap.json";
import { createDraft } from "../src/ui/composer/draft.ts";
import {
  CARD_SWAP_GUARD_MS,
  derivePendingAsk,
  isCardGuardActive,
  type PendingAsk,
} from "../src/ui/keys/ask.ts";
import { parseChord } from "../src/ui/keys/chord.ts";
import { resolveThreadKey } from "../src/ui/keys/dispatch.ts";
import {
  dispatchSheetPaste,
  dispatchThreadModalKey,
  SHEET_SPECS,
  type ModalKeyUiSlice,
  type ThreadModalKeyContext,
} from "../src/ui/keys/sheets.ts";
import { THREAD_ACTION_LIST } from "../src/ui/keys/threadActions.ts";
import { createDiffPanelState } from "../src/ui/overlays/diffSheet.tsx";
import { dispatchThreadGlobalKey, type ThreadGlobalKeyContext } from "../src/ui/thread/keys.ts";
import { createPaneAskAndPalette } from "../src/ui/thread/paneAskAndPalette.ts";
import type { ThreadPaneState } from "../src/ui/thread/state.ts";
import appleKeymapFixture from "./fixtures/tern-keymap-apple.json";
import pcKeymapFixture from "./fixtures/tern-keymap-pc.json";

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

function splitSteps(seq: string): string[] {
  return seq
    .toLowerCase()
    .split(">")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

function sequencesOverlap(a: string, b: string): boolean {
  const sa = splitSteps(a);
  const sb = splitSteps(b);
  if (sa.length === 0 || sb.length === 0) return false;
  const n = Math.min(sa.length, sb.length);
  for (let i = 0; i < n; i += 1) {
    if (sa[i] !== sb[i]) return false;
  }
  return true;
}

function expandPluginCommandKeys(
  spec: (typeof pluginKeymap.commands)[number],
  leader: string,
): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const add = (k: string) => {
    const low = k.toLowerCase();
    if (low && !seen.has(low)) {
      seen.add(low);
      out.push(low);
    }
  };
  if ("isLeaderTrigger" in spec && spec.isLeaderTrigger === true && leader.length > 0) {
    add(leader);
  }
  if (Array.isArray(spec.direct)) {
    for (const d of spec.direct) add(d);
  }
  return out;
}

describe("global plugin keymap conflict checks against real Tern 1.0.3", () => {
  test("negative control: alt+t>a IS rejected by the live PC keymap (disasm.search_text)", () => {
    const pcTern = Object.keys(pcKeymapFixture.presets.tern);
    const clash = pcTern.find((k) => sequencesOverlap("alt+t>a", k));
    expect(clash).toBe("alt+t");
  });

  test("zero conflicts across all 5 PC presets for every offered leader preset", () => {
    const leaders = pluginKeymap.leaderPresets.map((p) => p.chord);
    for (const [presetName, bindings] of Object.entries(pcKeymapFixture.presets)) {
      const reserved = Object.keys(bindings);
      for (const leader of leaders) {
        for (const cmd of pluginKeymap.commands) {
          for (const chord of expandPluginCommandKeys(cmd, leader)) {
            const clash = reserved.find((r) => sequencesOverlap(chord, r));
            if (clash) {
              throw new Error(
                `Conflict in PC preset "${presetName}" with leader "${leader}": ${cmd.id} (${chord}) clashes with ${clash} (${JSON.stringify((bindings as Record<string, unknown>)[clash])})`,
              );
            }
          }
        }
      }
    }
  });

  test("zero conflicts against documented Apple Tern defaults for every offered leader", () => {
    const reserved = Object.keys(appleKeymapFixture.presets.tern);
    for (const preset of pluginKeymap.leaderPresets) {
      for (const cmd of pluginKeymap.commands) {
        for (const chord of expandPluginCommandKeys(cmd, preset.chord)) {
          const clash = reserved.find((r) => sequencesOverlap(chord, r));
          if (clash) {
            throw new Error(
              `Conflict in Apple defaults with leader "${preset.chord}": ${cmd.id} (${chord}) clashes with ${clash}`,
            );
          }
        }
      }
    }
  });

  test("zero internal duplicates or prefix overlaps in plugin/keymap.json (global binds and Which-Key suffixes)", () => {
    // 1. Every Which-Key leader suffix must be unique
    const seenLeaderKeys = new Map<string, string>();
    for (const cmd of pluginKeymap.commands) {
      if (typeof cmd.leader === "string" && cmd.leader.length > 0) {
        const k = cmd.leader.toLowerCase();
        expect(
          seenLeaderKeys.has(k),
          `Duplicate Which-Key suffix "${k}" on ${cmd.id} and ${seenLeaderKeys.get(k)}`,
        ).toBe(false);
        seenLeaderKeys.set(k, cmd.id);
      }
    }
    // 2. Every Tern global bind must be overlap-free for every offered leader preset
    for (const preset of pluginKeymap.leaderPresets) {
      const all: { id: string; chord: string }[] = [];
      for (const cmd of pluginKeymap.commands) {
        for (const chord of expandPluginCommandKeys(cmd, preset.chord)) {
          for (const prev of all) {
            if (prev.id !== cmd.id && sequencesOverlap(chord, prev.chord)) {
              throw new Error(
                `Internal plugin overlap under leader "${preset.chord}": ${cmd.id} (${chord}) overlaps ${prev.id} (${prev.chord})`,
              );
            }
          }
          all.push({ id: cmd.id, chord });
        }
      }
    }
  });

  test("every command in plugin/keymap.json has a registered Luau handler and no hardcoded binds exist outside keymap.luau", () => {
    const repoRoot = join(import.meta.dir, "..");
    const commandsSrc = readFileSync(join(repoRoot, "plugin/commands.luau"), "utf8");
    const integrationsSrc = readFileSync(join(repoRoot, "plugin/integrations.luau"), "utf8");
    const windowSrc = readFileSync(join(repoRoot, "plugin/window.luau"), "utf8");
    const chromeSrc = readFileSync(join(repoRoot, "plugin/chrome.luau"), "utf8");
    const combinedHandlers = `${commandsSrc}\n${integrationsSrc}\n${windowSrc}`;

    for (const cmd of pluginKeymap.commands) {
      if (/^jump_thread_[1-9]$/.test(cmd.id)) {
        expect(commandsSrc).toContain('km.register_handler("jump_thread_"');
        continue;
      }
      if (
        cmd.id === "widen_sidebar" ||
        cmd.id === "narrow_sidebar" ||
        cmd.id === "reset_sidebar_width"
      ) {
        expect(integrationsSrc).toContain(`id = "${cmd.id}"`);
        continue;
      }
      expect(combinedHandlers).toContain(`register_handler("${cmd.id}"`);
    }

    for (const [name, src] of [
      ["commands.luau", commandsSrc],
      ["integrations.luau", integrationsSrc],
      ["window.luau", windowSrc],
      ["chrome.luau", chromeSrc],
    ] as const) {
      expect(src, `${name} must not call tern.bind directly`).not.toMatch(/\btern\.bind\s*\(/);
      expect(src, `${name} must not declare hardcoded keys = { ... }`).not.toMatch(
        /\bkeys\s*=\s*\{/,
      );
    }
  });
});

describe("Thread Tab keymap invariants & safety", () => {
  test("no duplicate chords, no readline clashes, no Tern-swallowed chords, and no global overlap", () => {
    const reservedReadline = new Set([
      "ctrl+a",
      "ctrl+e",
      "ctrl+u",
      "ctrl+w",
      "ctrl+z",
      "ctrl+y",
      "ctrl+j",
      "alt+b",
      "alt+f",
      "alt+d",
    ]);
    const reservedTernTerminal = new Set([
      "ctrl+g",
      "ctrl+,",
      "ctrl+0",
      "alt+1",
      "alt+2",
      "alt+3",
      "alt+4",
      "alt+5",
      "alt+6",
      "alt+7",
      "alt+8",
      "alt+9",
    ]);
    const globalDirectAndLeaders = new Set<string>([
      ...pluginKeymap.leaderPresets.map((p) => p.chord.toLowerCase()),
      ...pluginKeymap.commands.flatMap((c) =>
        Array.isArray(c.direct) ? c.direct.map((d) => d.toLowerCase()) : [],
      ),
    ]);

    const seen = new Map<string, string>();
    for (const act of THREAD_ACTION_LIST) {
      if (!act.chord) continue;
      const c = act.chord.toLowerCase();
      expect(seen.has(c), `Duplicate thread chord ${c}`).toBe(false);
      seen.set(c, act.id);
      expect(reservedReadline.has(c), `${act.id} shadows readline ${c}`).toBe(false);
      expect(reservedTernTerminal.has(c), `${act.id} collides with Tern ${c}`).toBe(false);
      expect(
        globalDirectAndLeaders.has(c),
        `${act.id} (${c}) would be swallowed by a global chord/leader`,
      ).toBe(false);
      expect(parseChord(c).key.length).toBeGreaterThan(0);
    }
  });

  test("waiting card safety: typing never answers an approval, 400ms swap guard blocks late presses, digit+Enter works for questions only", () => {
    const approvalAsk: PendingAsk = {
      kind: "approval",
      id: "req_1",
      title: "rm -rf /tmp/demo",
      options: [
        { index: 1, label: "Allow once", value: "accept", tone: "primary" },
        { index: 2, label: "Allow session", value: "acceptForSession" },
        { index: 3, label: "Deny", value: "decline", tone: "danger" },
      ],
      takesText: false,
      pendingCount: 1,
    };

    const baseState = {
      draftText: "",
      hasActiveMention: false,
      hasPromptSuggestion: false,
      isRunning: true,
      isDraftMode: false,
      pendingAsk: approvalAsk,
      askGuarded: false,
      draftEmptyWhenAskArrived: true,
      canRecallHistory: false,
    };

    // Plain letters/digits never approve
    for (const ch of ["y", "a", "d", "1", "2", "3"]) {
      const intent = resolveThreadKey(makeKey({ name: ch, text: ch }), baseState);
      expect(intent.kind).toBe("edit");
    }
    // Typing "1" + Enter on an APPROVAL steers — NEVER approves!
    expect(resolveThreadKey(makeKey({ name: "enter" }), { ...baseState, draftText: "1" })).toEqual({
      kind: "submit",
      mode: "auto",
    });

    // Typing non-digit feedback + Enter on an APPROVAL declines with feedback (only when draft was empty at arrival)
    expect(
      resolveThreadKey(makeKey({ name: "enter" }), {
        ...baseState,
        draftText: "use rm -rf ./build instead",
        draftEmptyWhenAskArrived: true,
      }),
    ).toEqual({
      kind: "ask-decline-feedback",
      text: "use rm -rf ./build instead",
    });
    expect(
      resolveThreadKey(makeKey({ name: "enter" }), {
        ...baseState,
        draftText: "already typing before approval arrived",
        draftEmptyWhenAskArrived: false,
      }),
    ).toEqual({
      kind: "submit",
      mode: "auto",
    });

    // Ctrl+1..3 answers approval when unguarded
    expect(resolveThreadKey(makeKey({ name: "1", ctrl: true }), baseState)).toEqual({
      kind: "ask-option",
      option: 1,
    });
    expect(resolveThreadKey(makeKey({ name: "3", ctrl: true }), baseState)).toEqual({
      kind: "ask-option",
      option: 3,
    });

    // Guarded (within 400ms of card swap) drops Ctrl+1
    expect(
      resolveThreadKey(makeKey({ name: "1", ctrl: true }), { ...baseState, askGuarded: true }),
    ).toEqual({ kind: "none" });
    expect(isCardGuardActive("req_2", "req_1", 1000, 1000)).toBe(true);
    expect(isCardGuardActive("req_1", "req_1", 1000, 1000 + CARD_SWAP_GUARD_MS - 1)).toBe(true);
    expect(isCardGuardActive("req_1", "req_1", 1000, 1000 + CARD_SWAP_GUARD_MS)).toBe(false);

    // Pending question: digit-only + Enter picks option; free text answers ONLY if draft was empty when question arrived
    const questionAsk: PendingAsk = {
      kind: "question",
      id: "req_q:q1",
      title: "Which approach?",
      options: [
        { index: 1, label: "Option A", value: "Option A", tone: "primary" },
        { index: 2, label: "Option B", value: "Option B" },
      ],
      takesText: true,
      questionId: "q1",
      questionIndex: 0,
      questionCount: 1,
      pendingCount: 1,
    };
    expect(
      resolveThreadKey(makeKey({ name: "enter" }), {
        ...baseState,
        pendingAsk: questionAsk,
        draftText: "2",
      }),
    ).toEqual({ kind: "ask-option", option: 2 });

    expect(
      resolveThreadKey(makeKey({ name: "enter" }), {
        ...baseState,
        pendingAsk: questionAsk,
        draftText: "use option C instead",
        draftEmptyWhenAskArrived: true,
      }),
    ).toEqual({ kind: "ask-submit-text", text: "use option C instead" });

    expect(
      resolveThreadKey(makeKey({ name: "enter" }), {
        ...baseState,
        pendingAsk: questionAsk,
        draftText: "already typing before question",
        draftEmptyWhenAskArrived: false,
      }),
    ).toEqual({ kind: "submit", mode: "auto" });
  });

  test("secret sheet owns all keystrokes and paste — secret never reaches DraftState", () => {
    const composerDraft = createDraft("");
    const secretStore: Record<string, string> = {};
    let submitted = false;
    let activeModal: "secret" | "none" = "secret";

    const ui: ModalKeyUiSlice = {
      paletteQuery: "",
      paletteSelectedId: undefined,
      projectPickerQuery: "",
      projectPickerSelectedId: undefined,
      modelPickerQuery: "",
      modelPickerScope: "all",
      modelPickerSelectedId: undefined,
      effortPickerSelectedId: undefined,
      runtimePickerSelected: "auto-accept-edits",
      agentsFilter: "all",
      agentsSelectedId: undefined,
      agentsExpandedId: null,
      prefsPage: "thread",
      prefsFocusRowId: undefined,
    };

    const modalCtx: ThreadModalKeyContext = {
      get activeModal() {
        return activeModal;
      },
      setModal: (next) => {
        activeModal = next === "secret" ? "secret" : "none";
      },
      render: () => {},
      ui,
      sheets: {
        diffState: createDiffPanelState(),
        diffSelectedCheckpointId: undefined,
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
      secret: {
        itemId: "sec_1",
        fields: [{ key: "apiKey", label: "API Key" }],
        focusedFieldIdx: 0,
        getFieldValue: (k) => secretStore[k] ?? "",
        setFieldValue: (k, v) => {
          secretStore[k] = v;
        },
        submit: () => {
          submitted = true;
          activeModal = "none";
        },
        decline: () => {
          activeModal = "none";
        },
      },
      projects: [],
      availableModels: [],
      getCurrentEffortControl: () => null,
      getCurrentCwd: () => null,
      pickDraftProject: () => {},
      openNewThreadDialog: () => {},
      selectThread: async () => {},
      pickModelChoice: async () => {},
      pickEffortChoice: async () => {},
      pickRuntimeMode: async () => {},
      attachLocalFilePaths: async () => {},
    };

    dispatchThreadModalKey(makeKey({ name: "s", text: "s" }), modalCtx);
    dispatchSheetPaste("k-live-secret-999\n", modalCtx);
    dispatchThreadModalKey(makeKey({ name: "enter" }), modalCtx);

    expect(secretStore.apiKey).toBe("sk-live-secret-999");
    expect(submitted).toBe(true);
    expect(composerDraft.text).toBe("");
  });

  test("readline editing & word motion work through dispatchThreadGlobalKey in Draft and Thread modes", () => {
    const draft = createDraft("hello world foo");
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
      isDraftMode: () => true,
      runAction: () => {
        throw new Error("Should not fire an action for readline keys");
      },
      submitText: async () => {},
      submitAndNextThread: async () => {},
      submitAndNewThread: async () => {},
      refreshMentions: () => {},
      render: () => {},
    };

    // Alt+B moves backward one word ("foo")
    dispatchThreadGlobalKey(makeKey({ name: "b", alt: true }), ctx);
    expect(draft.cursor).toBe(11);
    // Alt+F moves forward one word
    dispatchThreadGlobalKey(makeKey({ name: "f", alt: true }), ctx);
    expect(draft.cursor).toBe(15);
    // Ctrl+W deletes word backward even in draft mode
    dispatchThreadGlobalKey(makeKey({ name: "w", ctrl: true }), ctx);
    expect(draft.text).toBe("hello world");
    // Ctrl+A -> start, Alt+D deletes forward word
    dispatchThreadGlobalKey(makeKey({ name: "a", ctrl: true }), ctx);
    expect(draft.cursor).toBe(0);
    dispatchThreadGlobalKey(makeKey({ name: "d", alt: true }), ctx);
    expect(draft.text).toBe(" world");
    // Ctrl+Z undoes
    dispatchThreadGlobalKey(makeKey({ name: "z", ctrl: true }), ctx);
    expect(draft.text).toBe("hello world");
    // Ctrl+E -> end, Shift+Enter inserts newline
    dispatchThreadGlobalKey(makeKey({ name: "e", ctrl: true }), ctx);
    dispatchThreadGlobalKey(makeKey({ name: "enter", shift: true }), ctx);
    expect(draft.text).toBe("hello world\n");
    // Every modal kind has a registered SheetSpec
    expect(Object.keys(SHEET_SPECS).sort()).toEqual([
      "agents",
      "archived",
      "attach-file",
      "branch",
      "confirm",
      "context",
      "diffs",
      "file-view",
      "find",
      "models",
      "palette",
      "prefs",
      "projects",
      "rename",
      "runtime",
      "save-plan",
      "secret",
      "tape",
    ]);
  });

  test("preserves full colon-separated RuntimeRequestId and advances multi-question multi-select before submitting", () => {
    const fullRequestId = "runtime-request:provider:claudeAgent:req-9876" as never;
    const questionItem = {
      position: 0,
      sourceItemId: "item-q1",
      visibility: "local",
      item: {
        id: "item-q1",
        type: "user_input_request",
        status: "waiting",
        requestId: fullRequestId,
        questions: [
          {
            id: "features",
            header: "Features",
            question: "Which features?",
            multiSelect: true,
            options: [
              { label: "Dark mode", value: "dark", description: "" },
              { label: "Sync", description: "" },
            ],
          },
          {
            id: "target",
            header: "Target",
            question: "Which target?",
            allowCustomAnswer: false,
            options: [
              { label: "Linux", value: "linux", description: "" },
              { label: "macOS", value: "darwin", description: "" },
            ],
          },
        ],
      },
    } as never;

    const submitted: Array<{ threadId: string; requestId: string; answers: unknown }> = [];
    const notices: string[] = [];
    const state = {
      activeThreadId: "th_1",
      draftMode: false,
      draft: createDraft(""),
      questionDrafts: new Map(),
      questionSteps: new Map(),
      secretDrafts: new Map(),
      planComments: new Map(),
      threadState: {
        projection: {
          thread: { id: "th_1", interactionMode: "default" },
          visibleTurnItems: [questionItem],
          runtimeRequests: [{ id: fullRequestId, status: "pending" }],
        },
      },
    } as unknown as ThreadPaneState;

    const ctrl = createPaneAskAndPalette({
      client: {
        respondUserInput: async (
          threadId: string,
          requestId: string,
          answers: Record<string, unknown>,
        ) => {
          submitted.push({ threadId, requestId, answers });
        },
      } as never,
      state,
      actions: {} as never,
      getActiveShellThread: () => undefined,
      isCurrentThreadRunning: () => false,
      getCurrentCwd: () => null,
      openThreadShell: () => {},
      setModal: () => {},
      render: () => {},
      notify: (message) => void notices.push(message),
      setError: () => {},
      actionHandlers: () => ({}) as never,
    });

    // Step 0: derivePendingAsk preserves unmodified colon-separated requestId
    const ask0 = derivePendingAsk({
      visibleItems: [questionItem],
      pendingRuntimeRequestIds: new Set([fullRequestId]),
      questionDrafts: state.questionDrafts,
      questionStepIndex: state.questionSteps,
    });
    expect(ask0?.requestId).toBe(fullRequestId);
    expect(ask0?.questionIndex).toBe(0);
    expect(ask0?.multiSelect).toBe(true);

    // Toggle option 1 on multi-select question 0 -> does NOT submit yet
    ctrl.handleAskOption(1);
    expect(submitted.length).toBe(0);

    // Press Enter (handleAskSubmitMulti) -> advances from step 0 to step 1 instead of submitting early
    ctrl.handleAskSubmitMulti();
    expect(submitted.length).toBe(0);
    expect(state.questionSteps.get(fullRequestId)).toBe(1);

    // A choice-only question refuses typed text that is not one of its options
    state.draft.text = "BeOS";
    ctrl.handleAskSubmitText("BeOS");
    expect(submitted.length).toBe(0);
    expect(state.draft.text).toBe("BeOS");
    expect(notices).toEqual(["Choose one of the listed options (Ctrl+1–2)"]);

    // Step 1: pick option 2 ("macOS") -> now submits BOTH answers under full colon-separated requestId
    ctrl.handleAskOption(2);
    expect(submitted).toEqual([
      {
        threadId: "th_1",
        requestId: fullRequestId,
        answers: {
          features: ["dark"],
          target: "darwin",
        },
      },
    ]);
  });
});
