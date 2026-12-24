import { describe, expect, test } from "bun:test";
import type {
  ExecutionEnvironmentDescriptor,
  OrchestrationV2ShellSnapshot,
  OrchestrationV2ThreadShell,
} from "../src/t3/contracts.ts";

import {
  computeInboxSnapshot,
  computeProjectInitials,
  mergeMultiEnvInboxSnapshots,
  providerAccentForegroundColor,
  providerInstanceInitials,
  resolveProviderInstanceVisual,
  resolveProviderTone,
  resolveProviderVisual,
  SNOOZE_FOREVER_ISO,
} from "../src/t3/inbox.ts";

const DESCRIPTOR = {
  environmentId: "env-1",
  label: "dev-workstation",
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
      icon: "provider:google-antigravity",
      mark: "",
    });
    expect(
      resolveProviderVisual("cursor", {
        displayName: "Cursor",
        multipleOfDriver: false,
      }),
    ).toEqual({
      icon: "provider:cursor",
      mark: "",
    });
    expect(
      resolveProviderVisual("opencode", {
        displayName: "OpenCode",
        multipleOfDriver: false,
      }),
    ).toEqual({
      icon: "provider:opencode",
      mark: "",
    });
    expect(
      resolveProviderVisual("kiro", {
        displayName: "Kiro",
        multipleOfDriver: false,
      }),
    ).toEqual({
      icon: "provider:kiro",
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
    expect(resolveProviderTone("provider:google-antigravity")).toEqual({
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

    // Exact T3 Code 0.1.17 provider instance display rules: camelCase initials, collision disambiguation,
    // accentColor triggering + WCAG foreground contrast, and disabled peers ignored.
    expect(providerInstanceInitials("OpenCode")).toBe("OC");
    expect(providerInstanceInitials("Claude")).toBe("CL");
    expect(providerInstanceInitials("Claude Personal")).toBe("CP");
    expect(providerAccentForegroundColor("#2563eb")).toBe("#ffffff");
    expect(providerAccentForegroundColor("#fbbf24")).toBe("#000000");

    const colliding = [
      { instanceId: "cc1", driver: "claudeAgent", enabled: true, displayName: "Claude Code" },
      {
        instanceId: "cc2",
        driver: "claudeAgent",
        enabled: true,
        displayName: "Claude Code Personal",
      },
      {
        instanceId: "cc3",
        driver: "claudeAgent",
        enabled: true,
        displayName: "Claude Code Pro",
      },
    ];
    expect(resolveProviderInstanceVisual(colliding[0]!, colliding).mark).toBe("CC");
    expect(resolveProviderInstanceVisual(colliding[1]!, colliding).mark).toBe("PE");
    expect(resolveProviderInstanceVisual(colliding[2]!, colliding).mark).toBe("PR");

    // Single enabled provider with an accentColor still shows its profile badge with WCAG contrast.
    const singleWithAccent = [
      {
        instanceId: "ag1",
        driver: "antigravity",
        enabled: true,
        displayName: "Antigravity",
        accentColor: "#2563eb",
      },
      {
        instanceId: "ag_disabled",
        driver: "antigravity",
        enabled: false,
        displayName: "Antigravity Alt",
      },
    ];
    expect(resolveProviderInstanceVisual(singleWithAccent[0]!, singleWithAccent)).toEqual({
      icon: "provider:google-antigravity",
      mark: "AN",
      accentColor: "#2563eb",
      accentForeground: "#ffffff",
    });

    // Single enabled provider without accentColor ignores disabled peers of the same driver.
    const singleNoAccent = [
      { instanceId: "cl1", driver: "claudeAgent", enabled: true, displayName: "Claude" },
      {
        instanceId: "cl2",
        driver: "claudeAgent",
        enabled: false,
        displayName: "Claude Personal",
      },
    ];
    expect(resolveProviderInstanceVisual(singleNoAccent[0]!, singleNoAccent).mark).toBe("");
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

  test("does not recede approval-pending threads and counts pinned running threads in runningThreads", () => {
    const nowMs = Date.parse("2026-12-23T12:00:00.000Z");
    const shell = {
      snapshotSequence: 6,
      projects: [{ id: "proj_t3", title: "t3-tern", workspaceRoot: "/tmp/t3-tern" }],
      threads: [
        makeThread({
          id: "t_approval",
          title: "Needs shell approval",
          status: "waiting",
          lastVisitedAt: "2026-12-23T11:59:00.000Z",
          latestRunCompletedAt: "2026-12-23T11:50:00.000Z",
          pendingRuntimeRequest: {
            id: "req_1",
            kind: "approval",
            detail: "rm -rf build",
          },
        }),
        makeThread({
          id: "t_pinned_running",
          title: "Pinned active build",
          status: "running",
          pinnedAt: "2026-12-23T10:00:00.000Z",
          activityRunStartedAt: "2026-12-23T11:55:00.000Z",
        }),
        makeThread({
          id: "t_unpinned_running",
          title: "Background active build",
          status: "running",
          activityRunStartedAt: "2026-12-23T11:56:00.000Z",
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

    const approvalItem = snap.inbox.find((t) => t.id === "t_approval");
    expect(approvalItem?.statusBadge).toBe("approval");
    expect(approvalItem?.receded).toBe(false);

    // Pinned running thread stays in inbox, unpinned goes to working; both count toward runningThreads
    expect(snap.inbox.some((t) => t.id === "t_pinned_running")).toBe(true);
    expect(snap.working.map((t) => t.id)).toEqual(["t_unpinned_running"]);
    expect(snap.workingCount).toBe(1);
    expect(snap.runningThreads).toBe(2);
    expect(snap.environments?.[0]?.runningThreads).toBe(2);

    // Multi-env merge sums snap.activeThreads and snap.runningThreads (not capped array lengths)
    const bigThreads = Array.from({ length: 70 }, (_, idx) =>
      makeThread({ id: `t_big_${idx}`, title: `Thread ${idx}` }),
    );
    const bigSnap = computeInboxSnapshot({
      descriptor: { ...DESCRIPTOR, environmentId: "env-2", label: "remote" } as never,
      serverUrl: "https://remote.ts.net:3774",
      shell: {
        snapshotSequence: 7,
        projects: [{ id: "proj_t3", title: "t3-tern", workspaceRoot: "/tmp/t3-tern" }],
        threads: bigThreads,
      } as unknown as OrchestrationV2ShellSnapshot,
      workflows: null,
      nowMs,
    });
    expect(bigSnap.inbox).toHaveLength(60); // capped
    expect(bigSnap.activeThreads).toBe(70);

    const merged = mergeMultiEnvInboxSnapshots(
      [
        {
          id: "env-1",
          label: "dev-workstation",
          url: "http://127.0.0.1:3774",
          isLocal: true,
          snapshot: snap,
        },
        {
          id: "env-2",
          label: "remote",
          url: "https://remote.ts.net:3774",
          isLocal: false,
          snapshot: bigSnap,
        },
      ],
      { nowMs },
    );
    expect(merged.activeThreads).toBe(73);
    expect(merged.runningThreads).toBe(2);
  });
});
