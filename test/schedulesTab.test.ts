import { describe, expect, test } from "bun:test";
import {
  formatIntervalDuration,
  formatScheduledNextRun,
  formatScheduledTaskSchedule,
  formatScheduleForInput,
  parseScheduleExpression,
  reportedScheduledRunStatus,
} from "../src/ui/tabs/schedulesTab.tsx";

describe("Scheduled Tasks tab helpers", () => {
  test("reportedScheduledRunStatus mirrors upstream T3 Code semantics", () => {
    expect(reportedScheduledRunStatus({ lastRunStatus: "never" })).toBe("never");
    expect(reportedScheduledRunStatus({ lastRunStatus: "running" })).toBe("running");
    expect(reportedScheduledRunStatus({ lastRunStatus: "failed", lastRunQueued: true })).toBe(
      "failed",
    );
    expect(reportedScheduledRunStatus({ lastRunStatus: "succeeded", lastRunQueued: true })).toBe(
      "queued",
    );
    expect(
      reportedScheduledRunStatus({ lastRunStatus: "succeeded", lastRunInProgress: true }),
    ).toBe("running");
    expect(reportedScheduledRunStatus({ lastRunStatus: "succeeded" })).toBe("succeeded");
  });

  test("parseScheduleExpression parses intervals, fixed times, weekdays, and ISO once timestamps", () => {
    expect(parseScheduleExpression("15m")).toEqual({
      ok: true,
      schedule: { type: "interval", everyMs: 15 * 60_000 },
    });
    expect(parseScheduleExpression("every 1h30m")).toEqual({
      ok: true,
      schedule: { type: "interval", everyMs: 90 * 60_000 },
    });
    expect(parseScheduleExpression("30s")).toEqual({
      ok: false,
      error: "Minimum interval is 1m (60s).",
    });
    expect(parseScheduleExpression("9:05")).toEqual({
      ok: true,
      schedule: { type: "fixed_time", timeOfDay: "09:05" },
    });
    expect(parseScheduleExpression("weekdays 09:30")).toEqual({
      ok: true,
      schedule: { type: "fixed_time", timeOfDay: "09:30", weekdays: [1, 2, 3, 4, 5] },
    });
    expect(parseScheduleExpression("fri, mon 14:00")).toEqual({
      ok: true,
      schedule: { type: "fixed_time", timeOfDay: "14:00", weekdays: [1, 5] },
    });
    expect(parseScheduleExpression("2026-12-25T09:00:00Z")).toEqual({
      ok: true,
      schedule: { type: "once", runAt: "2026-12-25T09:00:00Z" },
    });
    expect(parseScheduleExpression("bogus").ok).toBe(false);
  });

  test("formats schedules, input round-trips, and next-run countdowns cleanly", () => {
    expect(formatIntervalDuration(90 * 60_000)).toBe("1h30m");
    expect(formatScheduledTaskSchedule({ type: "interval", everyMs: 4 * 3_600_000 })).toBe(
      "Every 4h",
    );
    expect(
      formatScheduledTaskSchedule(
        { type: "fixed_time", timeOfDay: "09:00", weekdays: [1, 2, 3, 4, 5] },
        "UTC",
      ),
    ).toBe("Weekdays 09:00 (UTC)");
    expect(formatScheduledTaskSchedule({ type: "webhook" })).toBe("Webhook");
    expect(
      formatScheduleForInput({ type: "fixed_time", timeOfDay: "09:00", weekdays: [1, 2, 3, 4, 5] }),
    ).toBe("weekdays 09:00");
    expect(formatScheduleForInput({ type: "interval", everyMs: 15 * 60_000 })).toBe("15m");

    const now = Date.parse("2026-12-23T10:00:00Z");
    expect(formatScheduledNextRun("2026-12-23T09:59:00Z", now)).toBe("due now");
    expect(formatScheduledNextRun("2026-12-23T10:15:00Z", now)).toBe("in 15m");
    expect(formatScheduledNextRun("2026-12-23T12:30:00Z", now)).toBe("in 2h 30m");
    expect(formatScheduledNextRun(null, now)).toBe("—");
  });
});
