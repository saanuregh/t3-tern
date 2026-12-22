import { describe, expect, test } from "bun:test";
import type { ServerConfig, UsageSummary, WorkflowQuestion } from "../src/t3/contracts.ts";

import {
  buildProviderLimitGroups,
  formatResetCountdown,
  formatTokensCompact,
  formatUsd,
  summarizeUsageBuckets,
} from "../src/ui/tabs/limitsTab.tsx";
import { extractWorkflowQuestion } from "../src/ui/tabs/workflowsTab.tsx";

describe("Limits & Usage helpers", () => {
  test("formats reset countdowns, tokens, and USD cleanly", () => {
    const now = Date.parse("2026-12-21T10:00:00.000Z");
    expect(formatResetCountdown("2026-12-21T12:30:00.000Z", now)).toBe("resets in 2h 30m");
    expect(formatResetCountdown("2026-12-23T15:00:00.000Z", now)).toBe("resets in 2d 5h");
    expect(formatResetCountdown("2026-12-21T09:59:00.000Z", now)).toBe("resets now");

    expect(formatTokensCompact(1_450_000)).toBe("1.4M");
    expect(formatTokensCompact(42_500)).toBe("42.5K");
    expect(formatUsd(12.345)).toBe("$12.35");
    expect(formatUsd(1803.12)).toBe("$1,803.12");
    expect(formatUsd(0)).toBe("$0.00");
  });

  test("builds provider limit groups with pace ticks and left/used display percentages", () => {
    const now = Date.parse("2026-12-21T12:00:00.000Z");
    const fakeConfig = {
      providers: [
        {
          instanceId: "claude-1",
          driver: "claudeAgent",
          displayName: "Claude Personal",
          enabled: true,
          auth: { status: "authenticated", label: "Max 20x", email: "user@example.com" },
          usageLimits: {
            checkedAt: "2026-12-21T11:59:00.000Z",
            windows: [
              {
                id: "five_hour",
                kind: "session",
                label: "Session (5h)",
                usedPercent: 40,
                resetsAt: "2026-12-21T14:30:00.000Z",
                windowDurationMins: 300,
              },
            ],
          },
        },
      ],
      usageLimitSources: [],
    } as unknown as ServerConfig;

    const leftView = buildProviderLimitGroups(fakeConfig, now, false);
    expect(leftView).toHaveLength(1);
    expect(leftView[0]!.title).toBe("Claude Personal");
    expect(leftView[0]!.windows[0]!.displayPercent).toBe(60);
    expect(leftView[0]!.windows[0]!.resetsText).toBe("resets in 2h 30m");
    expect(leftView[0]!.windows[0]!.resetsInMs).toBe(150 * 60 * 1000);
    expect(leftView[0]!.windows[0]!.paceTickAt).not.toBeNull();

    const usedView = buildProviderLimitGroups(fakeConfig, now, true);
    expect(usedView[0]!.windows[0]!.displayPercent).toBe(40);
  });

  test("summarizes usage buckets into totals, daily spend series, and model rows", () => {
    const summary = {
      contractVersion: 6,
      readAt: "2026-12-21T12:00:00.000Z",
      timeZone: "UTC",
      sinceDay: "2026-12-20",
      untilDay: "2026-12-21",
      pricing: { status: "fresh", source: "built-in", fetchedAt: null, knownModels: 10 },
      scanDurationMs: 12,
      sources: [{ distinctSessions: 4 }, { distinctSessions: 3 }],
      buckets: [
        {
          day: "2026-12-20",
          provider: "claude",
          model: "claude-opus-4-6",
          totals: {
            uncachedInputTokens: 10_000,
            cachedInputTokens: 90_000,
            cacheCreationTokens: 5_000,
            outputTokens: 4_000,
            reasoningTokens: 0,
          },
          costUsd: 3.5,
          cacheSavingsUsd: 1.2,
          costSource: "modelPriced",
          records: 10,
          unpricedRecords: 0,
          sessions: 2,
        },
        {
          day: "2026-12-21",
          provider: "claude",
          model: "claude-opus-4-6",
          totals: {
            uncachedInputTokens: 20_000,
            cachedInputTokens: 100_000,
            cacheCreationTokens: 0,
            outputTokens: 6_000,
            reasoningTokens: 0,
          },
          costUsd: 5.25,
          cacheSavingsUsd: 2.1,
          costSource: "modelPriced",
          records: 14,
          unpricedRecords: 0,
          sessions: 3,
        },
      ],
    } as unknown as UsageSummary;

    const totals = summarizeUsageBuckets(summary);
    expect(totals.totalCostUsd).toBeCloseTo(8.75);
    expect(totals.cacheSavingsUsd).toBeCloseTo(3.3);
    expect(totals.totalSessions).toBe(7);
    expect(totals.dailySeries).toHaveLength(2);
    expect(totals.dailySeries[0]!.label).toBe("12-20");
    expect(totals.modelRows).toHaveLength(1);
    expect(totals.modelRows[0]!.model).toBe("claude-opus-4-6");
  });
});

describe("Workflows tab helpers", () => {
  test("extracts title, description, and choices from a WorkflowQuestion", () => {
    const q = {
      runId: "run_1",
      name: "deploy_gate",
      request: {
        title: "Approve production deploy?",
        description: "All checks passed.",
        choices: [
          { value: "approve", label: "Approve" },
          { value: "reject", label: "Reject" },
        ],
      },
      askedAt: "2026-12-21T12:00:00.000Z",
      thread: null,
    } as unknown as WorkflowQuestion;

    const parsed = extractWorkflowQuestion(q);
    expect(parsed.title).toBe("Approve production deploy?");
    expect(parsed.description).toBe("All checks passed.");
    expect(parsed.choices).toEqual([
      { value: "approve", label: "Approve" },
      { value: "reject", label: "Reject" },
    ]);
  });
});
