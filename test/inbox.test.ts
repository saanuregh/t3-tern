import { describe, expect, test } from "bun:test";
import type {
  ExecutionEnvironmentDescriptor,
  OrchestrationV2ShellSnapshot,
  OrchestrationV2ThreadShell,
} from "../src/t3/contracts.ts";

import {
  computeInboxSnapshot,
  computeProjectInitials,
  resolveProviderTone,
  resolveProviderVisual,
  SNOOZE_FOREVER_ISO,
} from "../src/t3/inbox.ts";

const DESCRIPTOR = {
  environmentId: "env-1",
  label: "rk-sr-p16v",
  platform: { os: "linux", arch: "x64" },
  serverVersion: "0.1.17",
  capabilities: { terminalPanel: true },
} as unknown as ExecutionEnvironmentDescriptor;

function makeThread(overrides: Record<string, unknown> & { id: string; title: string }) {
  const base = {
    projectId: "proj_t3",
    providerInstanceId: "inst_claude",
    modelSelection: {
      instanceId: "inst_claude",
      model: "claude-sonnet-4-6",
    },
    runtimeMode: "auto-accept-edits",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    status: "idle",
    pendingRuntimeRequest: null,
    latestVisibleMessage: null,
    latestUserMessageAt: null,
    hasActionableProposedPlan: false,
    itemCount: 4,
    visibleItemCount: 4,
    createdAt: "2026-12-21T10:00:00.000Z",
    updatedAt: "2026-12-21T14:55:00.000Z",
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    snoozedUntil: null,
    deletedAt: null,
    ...overrides,
  };
  return base as unknown as OrchestrationV2ThreadShell;
}

describe("inbox snapshot categorization", () => {
  test("computes compact 2-char project initials matching T3 Code", () => {
    expect(computeProjectInitials("t3-tern")).toBe("T3");
    expect(computeProjectInitials("agent-cli-connector")).toBe("AC");
    expect(computeProjectInitials("platform")).toBe("PM");
    expect(computeProjectInitials("dotfiles")).toBe("DS");
    expect(computeProjectInitials("t1-extension")).toBe("T1");
  });

  test("maps providers to native Tern icons and disambiguates multi-instance drivers", () => {
    expect(
      resolveProviderVisual("antigravity", {
        displayName: "Antigravity",
        model: "gemini-4-neon",
        multipleOfDriver: false,
      }),
    ).toEqual({
      icon: "provider:google",
      mark: "",
    });
    expect(
      resolveProviderVisual("claudeAgent", {
        displayName: "Claude",
        model: "claude-opus-4-6",
        multipleOfDriver: true,
      }),
    ).toEqual({
      icon: "provider:anthropic",
      mark: "CL",
    });
    expect(
      resolveProviderVisual("claudeAgent", {
        displayName: "Claude Personal",
        model: "claude-opus-4-6",
        multipleOfDriver: true,
      }),
    ).toEqual({
      icon: "provider:anthropic",
      mark: "CP",
    });
    expect(resolveProviderTone("provider:anthropic")).toEqual({
      tone: "claude",
      glyph: "sparkle",
    });
    expect(resolveProviderTone("provider:google")).toEqual({
      tone: "google",
      glyph: "sparkle",
    });
    expect(resolveProviderTone("provider:openai")).toEqual({
      tone: "openai",
      glyph: "cpu",
    });
    expect(resolveProviderTone("sparkle")).toEqual({
      tone: "default",
      glyph: "sparkle",
    });
  });

  test("splits threads into inbox, working, snoozed, and settled buckets", () => {
    const nowMs = Date.parse("2026-12-21T15:00:00.000Z");
    const shell = {
      snapshotSequence: 1,
      projects: [
        { id: "proj_t3", title: "t3-tern", workspaceRoot: "/tmp/t3-tern" },
        { id: "proj_dot", title: "dotfiles", workspaceRoot: "/tmp/dotfiles" },
      ],
      threads: [
        makeThread({
          id: "t_inbox",
          title: "Tern UI for t3code server",
          updatedAt: "2026-12-21T14:56:00.000Z",
          pullRequests: [
            {
              host: "github.com",
              repository: "sr/t3-tern",
              number: 1,
              url: "https://github.com/sr/t3-tern/pull/1",
            } as never,
            {
              host: "github.com",
              repository: "sr/t3-tern",
              number: 2,
              url: "https://github.com/sr/t3-tern/pull/2",
            } as never,
          ],
        }),
        makeThread({
          id: "t_working",
          title: "ACP host tools via stdio relay",
          status: "running",
          activityRunStartedAt: "2026-12-21T14:49:00.000Z",
        }),
        makeThread({
          id: "t_waiting",
          projectId: "proj_dot",
          title: "New deploy flow issues",
          status: "waiting",
          runningSubagentCount: 1,
          activityRunStartedAt: "2026-12-21T14:49:00.000Z",
        }),
        makeThread({
          id: "t_snooze_timed",
          title: "Chrome and Firefox extension",
          snoozedUntil: "2026-12-22T04:00:00.000Z",
        }),
        makeThread({
          id: "t_snooze_forever",
          title: "IP KVM",
          snoozedUntil: SNOOZE_FOREVER_ISO,
        }),
        makeThread({
          id: "t_settled",
          title: "Old finished thread",
          settledAt: "2026-12-20T12:00:00.000Z",
        }),
        makeThread({
          id: "t_archived",
          title: "Archived hidden thread",
          archivedAt: "2026-12-20T12:00:00.000Z",
        }),
        makeThread({
          id: "t_sidechat",
          title: "Side chat",
          lineage: {
            parentThreadId: "t_inbox",
            relationshipToParent: "fork",
            rootThreadId: "t_inbox",
            sideChat: true,
          },
        }),
      ],
    } as unknown as OrchestrationV2ShellSnapshot;

    const snap = computeInboxSnapshot({
      descriptor: DESCRIPTOR,
      serverUrl: "http://127.0.0.1:3774",
      shell,
      workflows: null,
      activeThreadId: "t_inbox",
      nowMs,
    });

    expect(snap.activeThreadId).toBe("t_inbox");
    expect(snap.inbox.map((t) => t.id)).toEqual(["t_inbox"]);
    expect(snap.inbox[0]?.prCount).toBe(2);
    expect(
      snap.working.map((t) => ({ id: t.id, label: t.workingLabel, sub: t.runningSubagentCount })),
    ).toEqual([
      { id: "t_working", label: "Working", sub: 0 },
      { id: "t_waiting", label: "Waiting", sub: 1 },
    ]);
    expect(snap.snoozed.map((t) => ({ id: t.id, forever: t.snoozeForever }))).toEqual([
      { id: "t_snooze_timed", forever: false },
      { id: "t_snooze_forever", forever: true },
    ]);
    expect(snap.settled.map((t) => t.id)).toEqual(["t_settled"]);
    expect(snap.settledCount).toBe(1);
    expect(snap.workingCount).toBe(2);
    expect(snap.snoozedCount).toBe(2);
  });

  test("marks unseen completed threads as Done and recedes read threads", () => {
    const nowMs = Date.parse("2026-12-21T15:00:00.000Z");
    const shell = {
      snapshotSequence: 2,
      projects: [{ id: "proj_p", title: "platform", workspaceRoot: "/tmp/platform" }],
      threads: [
        makeThread({
          id: "t_unread_done",
          projectId: "proj_p",
          title: "ACP host tools via stdio relay",
          status: "completed",
          lastVisitedAt: "2026-12-21T14:40:00.000Z",
          latestRunCompletedAt: "2026-12-21T14:55:00.000Z",
          updatedAt: "2026-12-21T14:55:00.000Z",
        }),
        makeThread({
          id: "t_read",
          projectId: "proj_p",
          title: "downbeat replaces MRQ: continue",
          status: "completed",
          lastVisitedAt: "2026-12-21T12:20:00.000Z",
          latestRunCompletedAt: "2026-12-21T12:19:00.000Z",
          updatedAt: "2026-12-21T12:19:00.000Z",
        }),
      ],
    } as unknown as OrchestrationV2ShellSnapshot;

    const snap = computeInboxSnapshot({
      descriptor: DESCRIPTOR,
      serverUrl: "http://127.0.0.1:3774",
      shell,
      workflows: null,
      nowMs,
    });

    expect(snap.inbox[0]?.statusBadge).toBe("done");
    expect(snap.inbox[0]?.unread).toBe(true);
    expect(snap.inbox[0]?.receded).toBe(false);
    expect(snap.inbox[1]?.statusBadge).toBeNull();
    expect(snap.inbox[1]?.unread).toBe(false);
    expect(snap.inbox[1]?.receded).toBe(true);
  });

  test("marks threads with pending background tasks as Waiting in the Working shelf", () => {
    const nowMs = Date.parse("2026-12-21T15:10:00.000Z");
    const shell = {
      snapshotSequence: 3,
      projects: [{ id: "proj_dot", title: "dotfiles", workspaceRoot: "/tmp/dotfiles" }],
      threads: [
        makeThread({
          id: "t_bg_wait",
          projectId: "proj_dot",
          title: "New deploy flow issues",
          status: "completed",
          latestRunCompletedAt: "2026-12-21T15:02:00.000Z",
          lastVisitedAt: "2026-12-21T15:00:00.000Z",
          updatedAt: "2026-12-21T15:02:00.000Z",
          pendingBackgroundTasks: [
            {
              taskId: "bg_1",
              kind: "command",
              awaited: true,
              description: "Run full belay flake check on final tree",
            },
          ],
        }),
      ],
    } as unknown as OrchestrationV2ShellSnapshot;

    const snap = computeInboxSnapshot({
      descriptor: DESCRIPTOR,
      serverUrl: "http://127.0.0.1:3774",
      shell,
      workflows: null,
      nowMs,
    });

    expect(snap.inbox).toHaveLength(0);
    expect(snap.working).toHaveLength(1);
    expect(snap.working[0]?.workingLabel).toBe("Waiting");
    expect(snap.working[0]?.needsYou).toBe(false);

    // Background task requesting user action sets needsYou=true
    const actionSnap = computeInboxSnapshot({
      descriptor: DESCRIPTOR,
      serverUrl: "http://127.0.0.1:3774",
      shell: {
        snapshotSequence: 4,
        projects: [{ id: "proj_dot", title: "dotfiles", workspaceRoot: "/tmp/dotfiles" }],
        threads: [
          makeThread({
            id: "t_bg_action",
            projectId: "proj_dot",
            title: "Blocked subagent",
            status: "completed",
            pendingBackgroundTasks: [
              {
                taskId: "bg_2",
                kind: "subagent",
                awaited: true,
                needsUserAction: true,
              },
            ],
          }),
        ],
      } as unknown as OrchestrationV2ShellSnapshot,
      workflows: null,
      nowMs,
    });
    // Background task requesting user action sets needsYou=true and moves thread out of Working into Inbox
    expect(actionSnap.working).toHaveLength(0);
    expect(actionSnap.inbox).toHaveLength(1);
    expect(actionSnap.inbox[0]?.needsYou).toBe(true);
    expect(actionSnap.inbox[0]?.statusBadge).toBe("action");
    expect(actionSnap.needsYouThreads).toBe(1);
  });

  test("extracts deduplicated PR and issue URLs for Tern native GitHub block linking", () => {
    const shell = {
      snapshotSequence: 5,
      projects: [{ id: "proj_1", title: "t3-tern", workspaceRoot: "/tmp/t3-tern" }],
      threads: [
        makeThread({
          id: "t_gh",
          projectId: "proj_1",
          title: "Fix PR review",
          pullRequests: [
            {
              host: "github.com",
              repository: "saanuregh/t3-tern",
              number: 42,
              url: "https://github.com/saanuregh/t3-tern/pull/42/",
            },
          ],
          linkedPullRequest: {
            host: "github.com",
            repository: "saanuregh/t3-tern",
            number: 42,
            url: "https://github.com/saanuregh/t3-tern/pull/42",
          },
          issues: [
            {
              host: "github.com",
              displayKey: "#17",
              title: "Link PRs",
              url: "https://github.com/saanuregh/t3-tern/issues/17/",
            },
          ],
        }),
      ],
    } as unknown as OrchestrationV2ShellSnapshot;

    const snap = computeInboxSnapshot({
      descriptor: DESCRIPTOR,
      serverUrl: "http://127.0.0.1:3774",
      shell,
      workflows: null,
    });

    expect(snap.inbox[0]?.prCount).toBe(1);
    expect(snap.inbox[0]?.prUrls).toEqual(["https://github.com/saanuregh/t3-tern/pull/42"]);
    expect(snap.inbox[0]?.issueUrls).toEqual(["https://github.com/saanuregh/t3-tern/issues/17"]);
  });
});
