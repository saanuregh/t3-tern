/** @jsxImportSource @stencil-hq/tern */
import { describe, expect, test } from "bun:test";
import type { ModelChoice } from "../src/t3/backend.ts";
import type { OrchestrationProjectShell, ProjectId, RunId, ThreadId } from "../src/t3/contracts.ts";
import { createDraft } from "../src/ui/composer/draft.ts";
import { renderProjectPicker, renderUnifiedModelOverlay } from "../src/ui/overlays/modals.tsx";
import {
  renderThreadComposerDock,
  type ThreadComposerDockProps,
} from "../src/ui/thread/composer.tsx";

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
    visibleItems: [],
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
    findOpen: false,
    findQuery: "",
    findLoading: false,
    findResult: null,
    onClearFind: () => {},
    onStepFind: () => {},
    onCloseFind: () => {},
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
    onOpenUrl: () => {},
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
});
