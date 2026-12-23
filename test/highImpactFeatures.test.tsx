import { describe, expect, test } from "bun:test";
import type { Key } from "@stencil-hq/tern";
import type {
  OrchestrationV2ProjectedTurnItem,
  OrchestrationV2ThreadProjection,
  OrchestrationV2ThreadShell,
  ServerConfig,
  ThreadId,
} from "../src/t3/contracts.ts";
import {
  formatResetCountdown,
  renderEditingQueuedBanner,
  renderPlanFollowUpBanner,
  renderProviderOrLimitBanner,
  resolveActivePlanFollowUp,
  resolveProviderAndLimitBanner,
} from "../src/ui/composer/banners.tsx";
import {
  providerSupportsManualCompaction,
  renderContextBreakdownModal,
} from "../src/ui/composer/contextSheet.tsx";
import { buildMentionCandidates, findActiveMention } from "../src/ui/composer/mentions.ts";
import { extractQueuedRunText, renderOmpQueuedRunsRow } from "../src/ui/composer/ompDock.tsx";
import { resolveThreadKey } from "../src/ui/keys/dispatch.ts";
import { createDiffPanelState, renderDiffPanelBody } from "../src/ui/overlays/diffSheet.tsx";
import { renderThreadPrefs } from "../src/ui/overlays/prefsModal.tsx";
import {
  renderArchivedThreadsModal,
  renderConfirmActionModal,
  renderRenameThreadModal,
  renderSavePlanModal,
  renderThreadSearchSheet,
} from "../src/ui/overlays/quickModals.tsx";
import { renderBranchAndPrSheet } from "../src/ui/overlays/sheets.tsx";
import { renderWorktreeSetupCard } from "../src/ui/thread/helpers.tsx";
import { renderProjectedTurnItem } from "../src/ui/turn/renderTurnItem.tsx";

interface TernNode {
  readonly kind?: string;
  readonly props?: Record<string, unknown>;
  readonly children?: readonly TernNode[];
  readonly slots?: Record<string, unknown>;
  readonly handlers?: Record<string, (ev?: unknown) => void>;
}

function findNode(root: unknown, key: string): TernNode | null {
  if (!root || typeof root !== "object") return null;
  const n = root as TernNode;
  if (n.props?.key === key) return n;
  if (Array.isArray(n.children)) {
    for (const child of n.children) {
      const hit = findNode(child, key);
      if (hit) return hit;
    }
  }
  if (n.slots) {
    for (const val of Object.values(n.slots)) {
      if (val && typeof val === "object") {
        const hit = findNode(val, key);
        if (hit) return hit;
      }
    }
  }
  if (n.props) {
    for (const val of Object.values(n.props)) {
      if (val && typeof val === "object") {
        const hit = findNode(val, key);
        if (hit) return hit;
      }
    }
  }
  return null;
}

function clickNode(node: TernNode | null): void {
  expect(node).not.toBeNull();
  const fn = node?.handlers?.onClick;
  expect(typeof fn).toBe("function");
  fn?.({});
}

function makeServerConfig(overrides?: Partial<ServerConfig["providers"][number]>): ServerConfig {
  return {
    environment: {
      environmentId: "local",
      label: "Local",
      platform: { os: "linux", arch: "x64" },
      serverVersion: "0.1.17",
      capabilities: {},
    },
    cwd: "/repo",
    keybindingsConfigPath: "/cfg/keys.json",
    keybindings: [],
    issues: [],
    providers: [
      {
        instanceId: "claude-1",
        driver: "claudeAgent",
        displayName: "Claude",
        status: "ready",
        enabled: true,
        installed: true,
        auth: { status: "authenticated" },
        checkedAt: "2026-01-01T00:00:00.000Z",
        models: [{ slug: "claude-sonnet-4-6", name: "Sonnet 4.6", isCustom: false }],
        slashCommands: [],
        skills: [],
        ...overrides,
      },
    ],
    availableEditors: [],
    settings: {},
  };
}

describe("high-impact T3 Code chat & composer features", () => {
  test("position-0 slash command gating & # PR mentions", () => {
    expect(findActiveMention("/comp", 5)).toEqual({
      trigger: "/",
      start: 0,
      end: 5,
      query: "comp",
    });
    expect(findActiveMention("  /rename", 9)).toEqual({
      trigger: "/",
      start: 2,
      end: 9,
      query: "rename",
    });
    // Mid-message paths and URLs must NOT trigger slash commands
    expect(findActiveMention("check src/ui/foo", 16)).toBeNull();
    expect(findActiveMention("look at /etc", 12)).toBeNull();

    // `#` PR mention trigger works at start or after whitespace
    expect(findActiveMention("review #142", 11)).toEqual({
      trigger: "#",
      start: 7,
      end: 11,
      query: "142",
    });
    const candidates = buildMentionCandidates({
      trigger: "#",
      query: "142",
      files: [],
      models: [],
      pullRequests: [
        {
          number: 142,
          title: "Fix route slash",
          url: "https://github.com/acme/app/pull/142",
          headBranch: "feat/slash",
        },
        {
          number: 99,
          title: "Other PR",
        },
      ],
    });
    expect(candidates).toHaveLength(1);
    expect(candidates[0]!.kind).toBe("pr");
    expect(candidates[0]!.label).toBe("#142");
    expect(candidates[0]!.insertText).toBe("https://github.com/acme/app/pull/142 ");
  });

  test("plan follow-up banner detects unimplemented proposed plan and hides when running or dismissed", () => {
    const projection = {
      thread: { id: "t1" as ThreadId },
      runs: [{ id: "r1", ordinal: 1, status: "completed" }],
      visibleTurnItems: [
        {
          sourceItemId: "plan_1",
          item: {
            id: "plan_1",
            type: "proposed_plan",
            runId: "r1",
            planId: "p1",
            markdown: "# Migration Plan\n\n1. Step one",
            status: "completed",
            createdAt: "2026-01-01T00:00:00.000Z",
            updatedAt: "2026-01-01T00:00:00.000Z",
          },
        },
      ],
    } as unknown as OrchestrationV2ThreadProjection;

    const active = resolveActivePlanFollowUp({
      projection,
      running: false,
      draftMode: false,
      hasPendingRequests: false,
      editingQueued: false,
      dismissedPlanItemIds: new Set(),
    });
    expect(active?.itemId).toBe("plan_1");
    expect(active?.title).toBe("Migration Plan");

    expect(
      resolveActivePlanFollowUp({
        projection,
        running: true,
        draftMode: false,
        hasPendingRequests: false,
        editingQueued: false,
        dismissedPlanItemIds: new Set(),
      }),
    ).toBeNull();

    expect(
      resolveActivePlanFollowUp({
        projection,
        running: false,
        draftMode: false,
        hasPendingRequests: false,
        editingQueued: false,
        dismissedPlanItemIds: new Set(["plan_1"]),
      }),
    ).toBeNull();

    let implemented = false;
    const node = renderPlanFollowUpBanner({
      plan: active!,
      draftEmpty: true,
      onImplement: () => {
        implemented = true;
      },
      onDismiss: () => {},
    });
    const btn = findNode(node, "pf_impl");
    clickNode(btn);
    expect(implemented).toBe(true);
  });

  test("provider status & usage limit recovery banner returns null when healthy and surfaces error/100% limit", () => {
    const healthy = makeServerConfig();
    expect(
      resolveProviderAndLimitBanner({
        serverConfig: healthy,
        modelSelection: { instanceId: "claude-1", model: "claude-sonnet-4-6" },
        threadShell: null,
        dismissedKeys: new Set(),
      }),
    ).toBeNull();

    const errored = makeServerConfig({ status: "error", message: "API key expired" });
    const errBanner = resolveProviderAndLimitBanner({
      serverConfig: errored,
      modelSelection: { instanceId: "claude-1", model: "claude-sonnet-4-6" },
      threadShell: null,
      dismissedKeys: new Set(),
    });
    expect(errBanner?.kind).toBe("provider");
    expect(errBanner?.detail).toContain("API key expired");

    const nowMs = Date.parse("2026-01-01T10:00:00.000Z");
    const limited = makeServerConfig({
      usageLimits: {
        windows: [
          {
            id: "5h",
            label: "5-hour",
            usedPercent: 100,
            resetsAt: "2026-01-01T11:30:00.000Z",
          },
        ],
      },
    });
    const limBanner = resolveProviderAndLimitBanner({
      serverConfig: limited,
      modelSelection: { instanceId: "claude-1", model: "claude-sonnet-4-6" },
      threadShell: null,
      dismissedKeys: new Set(),
      nowMs,
    });
    expect(limBanner?.kind).toBe("limit");
    expect(limBanner?.detail).toContain("1h 30m");
    expect(formatResetCountdown("2026-01-01T10:15:00.000Z", nowMs)).toBe("15m");

    const rendered = renderProviderOrLimitBanner({
      banner: limBanner!,
      onSwitchModel: () => {},
      onDismiss: () => {},
    });
    expect(findNode(rendered, "pl_sw")).not.toBeNull();
  });

  test("queued run edit row, editing banner, and Escape cancel intent", () => {
    const projection = {
      runs: [
        { id: "r1", ordinal: 1, status: "running" },
        { id: "r2", ordinal: 2, status: "queued", userMessageId: "m2" },
      ],
      visibleTurnItems: [
        {
          sourceItemId: "ti2",
          item: {
            id: "ti2",
            type: "user_message",
            runId: "r2",
            messageId: "m2",
            text: "Run tests after build",
            status: "pending",
            createdAt: "2026-01-01T00:00:00.000Z",
            updatedAt: "2026-01-01T00:00:00.000Z",
          },
        },
      ],
    } as unknown as OrchestrationV2ThreadProjection;

    expect(extractQueuedRunText(projection, projection.runs[1]!)).toBe("Run tests after build");

    const edited: { id: string; text: string }[] = [];
    const row = renderOmpQueuedRunsRow({
      projection,
      onEditQueuedRun: (id, text) => {
        edited.push({ id, text });
      },
    });
    const editBtn = findNode(row, "q_edit");
    clickNode(editBtn);
    expect(edited).toEqual([{ id: "r2", text: "Run tests after build" }]);

    // Escape cancels queued edit
    const esc: Key = {
      name: "escape",
      text: "",
      ctrl: false,
      alt: false,
      shift: false,
      meta: false,
    };
    const intent = resolveThreadKey(esc, {
      draftText: "edited text",
      hasActiveMention: false,
      hasPromptSuggestion: false,
      isEditingQueuedRun: true,
      isRunning: true,
      isDraftMode: false,
      pendingAsk: null,
      askGuarded: false,
      draftEmptyWhenAskArrived: false,
      canRecallHistory: false,
    });
    expect(intent).toEqual({ kind: "cancel-queued-edit" });

    const editBanner = renderEditingQueuedBanner({ onCancel: () => {} });
    expect(findNode(editBanner, "eq_cancel")).not.toBeNull();
  });

  test("context breakdown modal & manual compaction detection", () => {
    const cfg = makeServerConfig();
    expect(
      providerSupportsManualCompaction(cfg, {
        instanceId: "claude-1",
        model: "claude-sonnet-4-6",
      }),
    ).toBe(true);

    let compacted = false;
    const modal = renderContextBreakdownModal({
      modelLabel: "Sonnet 4.6",
      usage: {
        usedTokens: 92_000,
        maxTokens: 200_000,
        inputTokens: 70_000,
        cachedInputTokens: 42_000,
        outputTokens: 22_000,
        cost: 0.42,
      },
      supportsManualCompaction: true,
      running: false,
      onCompactNow: () => {
        compacted = true;
      },
      onClose: () => {},
    });
    const btn = findNode(modal, "ctx_compact");
    clickNode(btn);
    expect(compacted).toBe(true);
  });

  test("proposed plan card renders Copy, Save…, and Collapse/Expand for long plans", () => {
    const longMd = Array.from({ length: 24 }, (_, i) => `- Step ${i + 1}`).join("\n");
    const row: OrchestrationV2ProjectedTurnItem = {
      position: 0,
      visibility: "primary",
      sourceThreadId: "t1" as ThreadId,
      sourceItemId: "plan_long",
      item: {
        id: "plan_long",
        threadId: "t1" as ThreadId,
        runId: "r1",
        nodeId: "n1",
        ordinal: 1,
        type: "proposed_plan",
        planId: "pl1",
        markdown: longMd,
        status: "completed",
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
    };
    let saved = "";
    const toggled: [string, boolean][] = [];
    const node = renderProjectedTurnItem(row, {
      authorLabel: "Sonnet",
      collapsedOverrides: new Map(),
      questionDrafts: new Map(),
      onToggleCollapse: (id, col) => {
        toggled.push([id, col]);
      },
      onApprovalDecision: () => {},
      onQuestionChange: () => {},
      onQuestionSubmit: () => {},
      onOpenSubagentThread: () => {},
      onCopyText: () => {},
      onSavePlan: (md) => {
        saved = md;
      },
      onImplementPlan: () => {},
    });
    expect(findNode(node, "copy_plan")).not.toBeNull();
    clickNode(findNode(node, "save_plan"));
    expect(saved).toBe(longMd);
    clickNode(findNode(node, "fold_plan"));
    expect(toggled).toEqual([["plan_collapse:plan_long", true]]);
  });

  test("worktree setup retry, checkpoint chat-only rewind, PR watch/unlink, quick modals, and prefs tools page", () => {
    let retried = false;
    const wt = renderWorktreeSetupCard({
      snapshot: {
        threadId: "t1" as ThreadId,
        phase: "failed",
        startedAt: "2026-01-01T00:00:00.000Z",
        sequence: 1,
        stages: [{ id: "worktree", status: "failed", detail: "git error" }],
        error: "branch locked",
      },
      cancelling: false,
      onRetry: () => {
        retried = true;
      },
    });
    clickNode(findNode(wt, "wt_retry"));
    expect(retried).toBe(true);

    // Checkpoint rewind chat only vs revert files & chat
    const diffState = createDiffPanelState();
    diffState.tab = "checkpoints";
    diffState.confirmRevertId = "cp1";
    const revertCalls: boolean[] = [];
    const diffBody = renderDiffPanelBody({
      state: diffState,
      projection: {
        checkpoints: [
          {
            id: "cp1",
            scopeId: "sc1",
            ordinalWithinScope: 1,
            appRunOrdinal: 1,
            status: "ready",
            ref: "refs/t3/cp1",
            files: [{ path: "a.ts" }],
          },
        ],
      } as unknown as OrchestrationV2ThreadProjection,
      callbacks: {
        onSelectTab: () => {},
        onRefresh: () => {},
        onSelectFile: () => {},
        onRequestRevert: () => {},
        onConfirmRevert: (_s, _c, restoreFiles) => revertCalls.push(restoreFiles ?? true),
      },
    });
    clickNode(findNode(diffBody, "do_rev_chat"));
    clickNode(findNode(diffBody, "do_rev"));
    expect(revertCalls).toEqual([false, true]);

    // PR sheet watch & unlink
    let watched = false;
    const prSheet = renderBranchAndPrSheet({
      tab: "pr",
      cwd: "/repo",
      query: "",
      refs: [],
      loading: false,
      switching: false,
      prReference: "",
      prMode: "worktree",
      prPreparing: false,
      linkedPullRequests: [
        {
          host: "github.com",
          repository: "acme/app",
          number: 42,
          url: "https://github.com/acme/app/pull/42",
          snapshot: { title: "Fix bug", state: "open" },
        },
      ],
      onToggleWatchPr: (_pr, w) => {
        watched = w;
      },
      onUnlinkPr: () => {},
      error: null,
      onTab: () => {},
      onSelectRef: () => {},
      onSwitchRef: () => {},
      onClearQuery: () => {},
      onTogglePrMode: () => {},
      onPreparePr: () => {},
      onOpenDiffs: () => {},
      onClose: () => {},
    });
    clickNode(findNode(prSheet, "lpr_watch"));
    expect(watched).toBe(true);

    // Quick modals render cleanly
    expect(
      findNode(
        renderRenameThreadModal({
          currentTitle: "Old",
          draftTitle: "New",
          saving: false,
          error: null,
          onChange: () => {},
          onSubmit: () => {},
          onClose: () => {},
        }),
        "rn_save",
      ),
    ).not.toBeNull();
    expect(
      findNode(
        renderSavePlanModal({
          pathText: "docs/plan.md",
          cwd: "/repo",
          saving: false,
          error: null,
          onChange: () => {},
          onSubmit: () => {},
          onClose: () => {},
        }),
        "sp_save",
      ),
    ).not.toBeNull();
    expect(
      findNode(
        renderConfirmActionModal({
          title: "Delete thread?",
          body: "Delete “Old”? This cannot be undone.",
          confirmLabel: "Delete thread",
          danger: true,
          onConfirm: () => {},
          onCancel: () => {},
        }),
        "cf_ok",
      ),
    ).not.toBeNull();
    expect(
      findNode(
        renderThreadSearchSheet({
          query: "router",
          loading: false,
          error: null,
          result: {
            totalMatches: 2,
            activeIndex: 0,
            matches: [
              { itemId: "i1", snippet: "router slash fix" },
              { itemId: "i2", snippet: "router test" },
            ],
          },
          selectedIndex: 0,
          onChangeQuery: () => {},
          onStep: () => {},
          onSelectIndex: () => {},
          onCopySnippet: () => {},
          onClose: () => {},
        }),
        "ts_list",
      ),
    ).not.toBeNull();

    const archivedThread = {
      id: "t_arch" as ThreadId,
      projectId: "p1",
      title: "Archived cleanup",
      archivedAt: "2026-01-01T00:00:00.000Z",
    } as unknown as OrchestrationV2ThreadShell;
    expect(
      findNode(
        renderArchivedThreadsModal({
          threads: [archivedThread],
          projects: [],
          query: "",
          selectedId: "t_arch",
          loading: false,
          error: null,
          onChangeQuery: () => {},
          onSelect: () => {},
          onUnarchive: () => {},
          onRequestDelete: () => {},
          onClose: () => {},
        }),
        "ar_unarch",
      ),
    ).not.toBeNull();

    // Thread prefs Tools page
    const prefsNode = renderThreadPrefs({
      environmentLabel: "Local",
      serverUrl: "http://127.0.0.1:3773",
      viaMux: true,
      modelLabel: "Sonnet 4.6",
      runtimeMode: "auto-accept-edits",
      interactionMode: "default",
      isSettled: false,
      autoSettleEnabled: true,
      agentTools: {
        mcpServers: [
          {
            name: "github",
            summary: "GitHub MCP",
            definedBy: "settings",
            settingsEnabled: true,
            enabled: true,
          },
        ],
        skills: [
          {
            name: "sr-ui",
            description: "UI polish",
            providers: [],
            settingsEnabled: true,
            enabled: true,
          },
        ],
      },
      page: "tools",
      onPage: () => {},
      callbacks: {
        onChangeRuntimeMode: () => {},
        onTogglePlanMode: () => {},
        onOpenModelPicker: () => {},
        onToggleSettle: () => {},
        onToggleAutoSettle: () => {},
        onToggleMcpServer: () => {},
        onToggleSkill: () => {},
        onClose: () => {},
      },
    });
    expect(prefsNode).toBeTruthy();
  });
});
