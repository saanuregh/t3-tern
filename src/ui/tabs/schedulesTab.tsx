/** @jsxImportSource @stencil-hq/tern */
import type {
  ModelSelection,
  OrchestrationProjectShell,
  OrchestrationV2ShellSnapshot,
  ProjectId,
  ScheduledTask,
  ScheduledTaskListResult,
  ScheduledTaskRunStatus,
  ScheduledTaskSchedule,
  ScheduledTaskUpsertInput,
  ThreadId,
} from "../../t3/contracts.ts";
import { MIN_SCHEDULED_TASK_INTERVAL_MS } from "../../t3/contracts.ts";
import {
  extractAvailableModels,
  resolveDefaultModelSelection,
  type ModelChoice,
  type T3Backend,
} from "../../t3/backend.ts";
import { applyDraftKey, applyNativeEdit, createDraft, type DraftState } from "../composer/draft.ts";
import { openThreadInTern } from "../tern/ternBlocks.ts";
import {
  cycleTabHostId,
  formatTabHostLabel,
  openScreenTab,
  renderHostFilterTabs,
  renderTabDock,
  resolveTabEnvClients,
  runTabEventLoop,
  type TabEnvClient,
} from "./tabHarness.tsx";

export type ScheduleEnvClient = TabEnvClient;

export interface SchedulesTabOptions {
  readonly client: T3Backend;
  readonly clients?: readonly ScheduleEnvClient[];
}

export type ScheduleFilterTab = "all" | "enabled" | "attention";

export type ReportedScheduledRunStatus = ScheduledTaskRunStatus | "queued";

/** Matches upstream T3 Code's `reportedScheduledRunStatus` helper. */
export function reportedScheduledRunStatus(
  task: Pick<ScheduledTask, "lastRunStatus" | "lastRunQueued" | "lastRunInProgress">,
): ReportedScheduledRunStatus {
  if (task.lastRunStatus !== "succeeded") return task.lastRunStatus;
  if (task.lastRunQueued === true) return "queued";
  if (task.lastRunInProgress === true) return "running";
  return "succeeded";
}

const WEEKDAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;
const WEEKDAY_ALIASES: Readonly<Record<string, number>> = {
  sun: 0,
  sunday: 0,
  mon: 1,
  monday: 1,
  tue: 2,
  tues: 2,
  tuesday: 2,
  wed: 3,
  wednesday: 3,
  thu: 4,
  thur: 4,
  thurs: 4,
  thursday: 4,
  fri: 5,
  friday: 5,
  sat: 6,
  saturday: 6,
};

export function formatIntervalDuration(everyMs: number): string {
  const secs = Math.max(1, Math.round(everyMs / 1000));
  if (secs % 86_400 === 0) return `${secs / 86_400}d`;
  if (secs % 3600 === 0) return `${secs / 3600}h`;
  if (secs % 60 === 0) {
    const mins = secs / 60;
    if (mins >= 60) {
      const h = Math.floor(mins / 60);
      const m = mins % 60;
      return m === 0 ? `${h}h` : `${h}h${m}m`;
    }
    return `${mins}m`;
  }
  return `${secs}s`;
}

export function formatScheduledTaskSchedule(
  schedule: ScheduledTaskSchedule,
  timeZone?: string,
): string {
  switch (schedule.type) {
    case "interval":
      return `Every ${formatIntervalDuration(schedule.everyMs)}`;
    case "fixed_time": {
      const days = schedule.weekdays;
      let dayLabel = "Daily";
      if (days && days.length > 0 && days.length < 7) {
        const sorted = [...new Set(days)].sort((a, b) => a - b);
        const key = sorted.join(",");
        if (key === "1,2,3,4,5") dayLabel = "Weekdays";
        else if (key === "0,6") dayLabel = "Weekends";
        else dayLabel = sorted.map((d) => WEEKDAY_NAMES[d] ?? String(d)).join(",");
      }
      return `${dayLabel} ${schedule.timeOfDay}${timeZone ? ` (${timeZone})` : ""}`;
    }
    case "once": {
      const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})(?::\d{2}(?:\.\d+)?)?(Z|[+-]\d{2}:\d{2})?$/.exec(
        schedule.runAt.trim(),
      );
      if (m) {
        return `Once ${m[1]} ${m[2]}${m[3] ?? ""}`;
      }
      return `Once ${schedule.runAt.replace("T", " ")}`;
    }
    case "webhook":
      return "Webhook";
  }
}

export function formatScheduleForInput(schedule: ScheduledTaskSchedule): string {
  switch (schedule.type) {
    case "interval":
      return formatIntervalDuration(schedule.everyMs);
    case "fixed_time": {
      const days = schedule.weekdays;
      if (!days || days.length === 0 || days.length === 7) return schedule.timeOfDay;
      const sorted = [...new Set(days)].sort((a, b) => a - b);
      if (sorted.join(",") === "1,2,3,4,5") return `weekdays ${schedule.timeOfDay}`;
      if (sorted.join(",") === "0,6") return `weekends ${schedule.timeOfDay}`;
      const prefix = sorted.map((d) => (WEEKDAY_NAMES[d] ?? "").toLowerCase()).join(",");
      return `${prefix} ${schedule.timeOfDay}`;
    }
    case "once":
      return schedule.runAt;
    case "webhook":
      return "webhook";
  }
}

export type ParsedScheduleResult =
  | { readonly ok: true; readonly schedule: ScheduledTaskSchedule }
  | { readonly ok: false; readonly error: string };

/**
 * Parses compact human schedule expressions for create/edit:
 * - Intervals: `15m`, `4h`, `1h30m`, `1d`, `120s` (minimum 1 minute)
 * - Fixed time: `09:00`, `weekdays 09:30`, `weekends 10:00`, `mon,wed,fri 14:00`
 * - Once: ISO-8601 timestamp with timezone offset (`2026-12-25T09:00:00Z`)
 */
export function parseScheduleExpression(raw: string): ParsedScheduleResult {
  const input = raw.trim();
  if (!input) {
    return { ok: false, error: "Enter e.g. 15m, 4h, 09:00, weekdays 09:00, or an ISO timestamp." };
  }

  // 1. ISO timestamp with explicit offset -> once
  const isoMatch =
    /^(\d{4})-(\d{2})-(\d{2})T([01]\d|2[0-3]):[0-5]\d(:[0-5]\d(\.\d+)?)?(Z|[+-]([01]\d|2[0-3]):[0-5]\d)$/.exec(
      input,
    );
  if (isoMatch) {
    const year = Number(isoMatch[1]);
    const month = Number(isoMatch[2]);
    const day = Number(isoMatch[3]);
    const check = new Date(Date.UTC(year, month - 1, day));
    if (
      check.getUTCFullYear() !== year ||
      check.getUTCMonth() !== month - 1 ||
      check.getUTCDate() !== day
    ) {
      return { ok: false, error: "Invalid calendar date in ISO timestamp." };
    }
    const ms = Date.parse(input);
    if (!Number.isFinite(ms)) {
      return { ok: false, error: "Invalid ISO timestamp." };
    }
    return { ok: true, schedule: { type: "once", runAt: input } };
  }

  // 2. Fixed time: `[days ]HH:MM`
  const fixedMatch = /^(?:([a-zA-Z,\s]+?)\s+)?([01]?\d|2[0-3]):([0-5]\d)$/.exec(input);
  if (fixedMatch) {
    const rawDays = fixedMatch[1]?.trim().toLowerCase();
    const hh = fixedMatch[2]!.padStart(2, "0");
    const mm = fixedMatch[3]!;
    const timeOfDay = `${hh}:${mm}`;
    if (!rawDays || rawDays === "daily" || rawDays === "everyday" || rawDays === "every day") {
      return { ok: true, schedule: { type: "fixed_time", timeOfDay } };
    }
    if (rawDays === "weekdays" || rawDays === "weekday") {
      return { ok: true, schedule: { type: "fixed_time", timeOfDay, weekdays: [1, 2, 3, 4, 5] } };
    }
    if (rawDays === "weekends" || rawDays === "weekend") {
      return { ok: true, schedule: { type: "fixed_time", timeOfDay, weekdays: [0, 6] } };
    }
    const tokens = rawDays
      .split(/[,\s]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    const days: number[] = [];
    for (const tok of tokens) {
      const idx = WEEKDAY_ALIASES[tok];
      if (idx === undefined) {
        return { ok: false, error: `Unknown weekday "${tok}". Use mon..sun, weekdays, or daily.` };
      }
      if (!days.includes(idx)) days.push(idx);
    }
    if (days.length === 0) {
      return { ok: false, error: "Specify at least one weekday (mon..sun, weekdays, or daily)." };
    }
    days.sort((a, b) => a - b);
    return { ok: true, schedule: { type: "fixed_time", timeOfDay, weekdays: days } };
  }

  // 3. Interval: `[every ]<n>d<n>h<n>m<n>s`
  const cleaned = input.replace(/^every\s+/i, "").replace(/\s+/g, "");
  const partRe = /(\d+)([dhms])/gi;
  let totalMs = 0;
  let matchedLen = 0;
  for (const m of cleaned.matchAll(partRe)) {
    matchedLen += m[0].length;
    const val = Number(m[1]);
    const unit = m[2]!.toLowerCase();
    if (unit === "d") totalMs += val * 86_400_000;
    else if (unit === "h") totalMs += val * 3_600_000;
    else if (unit === "m") totalMs += val * 60_000;
    else if (unit === "s") totalMs += val * 1000;
  }
  if (matchedLen === cleaned.length && Number.isFinite(totalMs) && totalMs > 0) {
    if (!Number.isSafeInteger(totalMs)) {
      return { ok: false, error: "Interval is too large." };
    }
    if (totalMs < MIN_SCHEDULED_TASK_INTERVAL_MS) {
      return { ok: false, error: "Minimum interval is 1m (60s)." };
    }
    return { ok: true, schedule: { type: "interval", everyMs: totalMs } };
  }

  return {
    ok: false,
    error: "Invalid schedule. Try 15m, 4h, 09:00, weekdays 09:30, or 2026-12-25T09:00:00Z.",
  };
}

export function formatScheduledNextRun(iso: string | null | undefined, nowMs: number): string {
  if (!iso) return "—";
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return iso;
  const diffSec = Math.round((ms - nowMs) / 1000);
  if (diffSec <= 0) return "due now";
  if (diffSec < 60) return `in ${diffSec}s`;
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `in ${mins}m`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) {
    const remM = mins % 60;
    return remM > 0 ? `in ${hours}h ${remM}m` : `in ${hours}h`;
  }
  return `in ${Math.floor(hours / 24)}d`;
}

function formatRelPast(iso: string | null | undefined, nowMs: number): string {
  if (!iso) return "never";
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return iso;
  const diff = Math.max(0, Math.floor((nowMs - ms) / 1000));
  if (diff < 60) return `${diff}s ago`;
  const mins = Math.floor(diff / 60);
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

interface TaggedSchedule {
  readonly key: string;
  readonly env: ScheduleEnvClient;
  readonly task: ScheduledTask;
  readonly timeZone?: string;
}

type EditorField = "title" | "schedule" | "prompt";

const EDITOR_FIELD_NODE_IDS: Readonly<Record<EditorField, string>> = {
  title: "main.sc_split.sc_right.sc_editor.ed_col.ed_title",
  schedule: "main.sc_split.sc_right.sc_editor.ed_col.ed_schedule",
  prompt: "main.sc_split.sc_right.sc_editor.ed_col.ed_prompt",
};

export function buildScheduledTaskUpsertPayload(input: {
  readonly existing?: ScheduledTask;
  readonly title: string;
  readonly prompt: string;
  readonly enabled: boolean;
  readonly schedule: ScheduledTaskSchedule;
  readonly projectId: ProjectId;
  readonly workspaceMode: "root" | "worktree";
  readonly modelSelection: ModelSelection;
}): ScheduledTaskUpsertInput {
  const { existing } = input;
  const workspaceStrategy =
    existing && existing.workspaceStrategy.type === input.workspaceMode
      ? existing.workspaceStrategy
      : ({ type: input.workspaceMode } as const);
  return {
    ...(existing ? { id: existing.id, requireExisting: true } : {}),
    title: input.title,
    prompt: input.prompt,
    enabled: input.enabled,
    schedule: input.schedule,
    projectId: input.projectId,
    workspaceStrategy,
    modelSelection: input.modelSelection,
    runtimeMode: existing?.runtimeMode ?? "auto-accept-edits",
    interactionMode: existing?.interactionMode ?? "default",
    ...(existing?.gateScript !== undefined ? { gateScript: existing.gateScript } : {}),
    ...(existing?.threadMode !== undefined ? { threadMode: existing.threadMode } : {}),
    ...(existing?.sendMode !== undefined ? { sendMode: existing.sendMode } : {}),
    createdBy: "user",
    creationSource: "cli",
  };
}

interface TaskEditorState {
  readonly env: ScheduleEnvClient;
  readonly editingId?: string;
  readonly existingTask?: ScheduledTask;
  readonly preservedSchedule?: ScheduledTaskSchedule;
  readonly title: DraftState;
  readonly schedule: DraftState;
  readonly prompt: DraftState;
  projectId: ProjectId;
  workspaceMode: "root" | "worktree";
  modelSelection: ModelSelection;
  enabled: boolean;
  focusedField: EditorField;
  saving: boolean;
  validationError: string | null;
}

export async function runSchedulesTab(options: SchedulesTabOptions): Promise<void> {
  const envClients = resolveTabEnvClients(options);
  const multiHost = envClients.length > 1;
  const opened = await openScreenTab({
    title: "T3 Code · Scheduled Tasks",
    commandName: "schedules",
    features: ["edit", "send"],
  });
  if (!opened) return;
  const { session, surface } = opened;

  const snapshotsByEnv = new Map<string, ScheduledTaskListResult>();
  const shellsByEnv = new Map<string, OrchestrationV2ShellSnapshot>();
  let selectedEnvId = "all";
  let filterTab: ScheduleFilterTab = "all";
  let selectedKey: string | undefined;
  let confirmDeleteKey: string | null = null;
  let editor: TaskEditorState | null = null;
  let lastError: string | null = null;
  let lastToast: { readonly id: number; readonly text: string } | null = null;
  let toastSeq = 0;

  const notify = (text: string): void => {
    lastToast = { id: ++toastSeq, text };
    render();
  };

  const getFilteredEnvs = (): readonly ScheduleEnvClient[] =>
    selectedEnvId === "all" ? envClients : envClients.filter((e) => e.id === selectedEnvId);

  const collectAllTasks = (): readonly TaggedSchedule[] => {
    const out: TaggedSchedule[] = [];
    for (const env of getFilteredEnvs()) {
      const snap = snapshotsByEnv.get(env.id);
      if (!snap) continue;
      for (const task of snap.tasks) {
        out.push({ key: `${env.id}:${task.id}`, env, task, timeZone: snap.timeZone });
      }
    }
    out.sort((a, b) => {
      if (a.task.enabled !== b.task.enabled) return a.task.enabled ? -1 : 1;
      const aNext = a.task.nextRunAt ?? "9999";
      const bNext = b.task.nextRunAt ?? "9999";
      return aNext.localeCompare(bNext) || a.task.title.localeCompare(b.task.title);
    });
    return out;
  };

  const getVisibleTasks = (): readonly TaggedSchedule[] => {
    const all = collectAllTasks();
    if (filterTab === "enabled")
      return all.filter((e) => e.task.enabled && !e.task.blockedByPolicy);
    if (filterTab === "attention") {
      return all.filter(
        (e) => Boolean(e.task.blockedByPolicy) || reportedScheduledRunStatus(e.task) === "failed",
      );
    }
    return all;
  };

  const projectTitleFor = (envId: string, projectId: string): string => {
    const proj = shellsByEnv.get(envId)?.projects.find((p) => p.id === projectId);
    return proj?.title ?? projectId;
  };

  const projectsForEnv = (envId: string): readonly OrchestrationProjectShell[] =>
    shellsByEnv.get(envId)?.projects ?? [];

  const modelsForEnv = (env: ScheduleEnvClient): readonly ModelChoice[] =>
    extractAvailableModels(env.client.serverConfig);

  const focusEditorField = (field: EditorField): void => {
    if (!editor) return;
    editor.focusedField = field;
    render();
    surface.focus(EDITOR_FIELD_NODE_IDS[field]);
  };

  const openEditor = (targetEnv: ScheduleEnvClient, existing?: ScheduledTask): void => {
    const projects = projectsForEnv(targetEnv.id);
    const models = modelsForEnv(targetEnv);
    const defaultProjectId = existing?.projectId ?? projects[0]?.id ?? "";
    const defaultModel = existing?.modelSelection ??
      resolveDefaultModelSelection(models) ?? {
        instanceId: "",
        model: "",
      };

    if (!defaultProjectId) {
      lastError = `No projects loaded on ${targetEnv.label} yet — wait a moment and try again.`;
      render();
      return;
    }

    editor = {
      env: targetEnv,
      editingId: existing?.id,
      existingTask: existing,
      preservedSchedule: existing?.schedule.type === "webhook" ? existing.schedule : undefined,
      title: createDraft(existing?.title ?? ""),
      schedule: createDraft(existing ? formatScheduleForInput(existing.schedule) : "1h"),
      prompt: createDraft(existing?.prompt ?? ""),
      projectId: defaultProjectId,
      workspaceMode: existing?.workspaceStrategy.type === "worktree" ? "worktree" : "root",
      modelSelection: defaultModel,
      enabled: existing?.enabled ?? true,
      focusedField: "title",
      saving: false,
      validationError: null,
    };
    confirmDeleteKey = null;
    lastError = null;
    render();
    surface.focus(EDITOR_FIELD_NODE_IDS.title);
  };

  const saveEditor = (): void => {
    if (!editor || editor.saving) return;
    const cur = editor;
    const title = cur.title.text.trim();
    const prompt = cur.prompt.text.trim();
    if (!title) {
      cur.validationError = "Title is required.";
      focusEditorField("title");
      return;
    }
    if (!prompt) {
      cur.validationError = "Prompt is required.";
      focusEditorField("prompt");
      return;
    }

    let schedule: ScheduledTaskSchedule;
    if (cur.preservedSchedule && cur.schedule.text.trim().toLowerCase() === "webhook") {
      schedule = cur.preservedSchedule;
    } else {
      const parsed = parseScheduleExpression(cur.schedule.text);
      if (!parsed.ok) {
        cur.validationError = parsed.error;
        focusEditorField("schedule");
        return;
      }
      schedule = parsed.schedule;
    }

    if (typeof cur.env.client.upsertScheduledTask !== "function") {
      cur.validationError = "This backend does not support scheduledTasks.upsert.";
      render();
      return;
    }

    cur.saving = true;
    cur.validationError = null;
    render();

    const payload = buildScheduledTaskUpsertPayload({
      existing: cur.existingTask,
      title,
      prompt,
      enabled: cur.enabled,
      schedule,
      projectId: cur.projectId,
      workspaceMode: cur.workspaceMode,
      modelSelection: cur.modelSelection,
    });

    void cur.env.client
      .upsertScheduledTask(payload)
      .then((saved) => {
        editor = null;
        selectedKey = `${cur.env.id}:${saved.id}`;
        surface.focus(null);
        render();
      })
      .catch((err) => {
        if (editor === cur) {
          cur.saving = false;
          cur.validationError = err instanceof Error ? err.message : String(err);
          render();
        }
      });
  };

  const toggleEnabled = (entry: TaggedSchedule): void => {
    if (typeof entry.env.client.setScheduledTaskEnabled !== "function") {
      lastError = "Backend does not support setScheduledTaskEnabled.";
      render();
      return;
    }
    const next = !entry.task.enabled;
    void entry.env.client.setScheduledTaskEnabled(entry.task.id, next).catch((err) => {
      lastError = err instanceof Error ? err.message : String(err);
      render();
    });
  };

  const triggerRunNow = (entry: TaggedSchedule): void => {
    if (typeof entry.env.client.runScheduledTaskNow !== "function") {
      lastError = "Backend does not support runScheduledTaskNow.";
      render();
      return;
    }
    void entry.env.client.runScheduledTaskNow(entry.task.id).catch((err) => {
      lastError = err instanceof Error ? err.message : String(err);
      render();
    });
  };

  const deleteEntry = (entry: TaggedSchedule): void => {
    if (typeof entry.env.client.deleteScheduledTask !== "function") {
      lastError = "Backend does not support deleteScheduledTask.";
      render();
      return;
    }
    confirmDeleteKey = null;
    void entry.env.client.deleteScheduledTask(entry.task.id).catch((err) => {
      lastError = err instanceof Error ? err.message : String(err);
      render();
    });
  };

  const openBoundThread = (entry: TaggedSchedule): void => {
    const tid = entry.task.threadId;
    if (!tid) return;
    if (entry.env.client.viaMux && entry.env.client.notifyActiveThread && !multiHost) {
      void entry.env.client.notifyActiveThread(tid as ThreadId, "triage:open").catch(() => {
        openThreadInTern(tid, {
          placement: "tab",
          environmentId: multiHost ? entry.env.id : undefined,
        });
      });
    } else {
      openThreadInTern(tid, {
        placement: "tab",
        environmentId: multiHost ? entry.env.id : undefined,
      });
    }
  };

  const render = (): void => {
    const now = Date.now();
    const all = collectAllTasks();
    const visible = getVisibleTasks();
    const keys = visible.map((e) => e.key);
    const activeKey = selectedKey && keys.includes(selectedKey) ? selectedKey : keys[0];
    selectedKey = activeKey;
    const active = visible.find((e) => e.key === activeKey);

    const activeCount = all.filter((e) => e.task.enabled && !e.task.blockedByPolicy).length;
    const pausedCount = all.filter((e) => !e.task.enabled).length;
    const attentionCount = all.filter(
      (e) => Boolean(e.task.blockedByPolicy) || reportedScheduledRunStatus(e.task) === "failed",
    ).length;
    const totalRuns = all.reduce((acc, e) => acc + (e.task.runCount || 0), 0);

    const statusBadgeCell = (task: ScheduledTask) => {
      if (task.blockedByPolicy) {
        return { text: "blocked", dot: "error" as const, tone: "error" as const };
      }
      if (!task.enabled) {
        return { text: "paused", dot: "muted" as const, tone: "muted" as const };
      }
      const st = reportedScheduledRunStatus(task);
      switch (st) {
        case "running":
          return { text: "running", dot: "accent" as const, tone: "accent" as const };
        case "queued":
          return { text: "queued", dot: "warning" as const, tone: "warning" as const };
        case "failed":
          return { text: "failed", dot: "error" as const, tone: "error" as const };
        case "succeeded":
          return { text: "active", dot: "success" as const, tone: "success" as const };
        default:
          return { text: "scheduled", dot: "accent" as const, tone: "muted" as const };
      }
    };

    const headerEnvLabel = formatTabHostLabel(envClients, selectedEnvId);

    surface.render({
      main: (
        <col key="sc_root" gap="sm">
          <row key="sc_head" gap="sm" align="center">
            <text key="sc_title" spans={[{ t: "Scheduled Tasks", s: "title" }]} />
            <badge key="sc_env" tone="muted">
              {headerEnvLabel}
            </badge>
            <tabs
              key="sc_tabs"
              variant="segmented"
              active={filterTab}
              items={[
                { id: "all", label: `All (${all.length})` },
                { id: "enabled", label: `Enabled (${activeCount})` },
                {
                  id: "attention",
                  label: attentionCount > 0 ? `Attention (${attentionCount})` : "Attention",
                },
              ]}
              onSelect={(ev) => {
                if (ev.item === "all" || ev.item === "enabled" || ev.item === "attention") {
                  filterTab = ev.item;
                  selectedKey = undefined;
                  confirmDeleteKey = null;
                  render();
                }
              }}
            />
            {renderHostFilterTabs({
              key: "sc_hosts",
              envClients,
              selectedEnvId,
              onSelect: (id) => {
                selectedEnvId = id;
                selectedKey = undefined;
                confirmDeleteKey = null;
                render();
              },
            })}
            <spacer key="sp" grow={1} />
            <button
              key="sc_new_btn"
              size="sm"
              variant="primary"
              icon="plus"
              onClick={() => {
                const targetEnv = getFilteredEnvs()[0] ?? envClients[0]!;
                openEditor(targetEnv);
              }}
            >
              New task
            </button>
          </row>

          {lastError ? (
            <card key="sc_err" head="Error" tone="error">
              <text key="em">{lastError}</text>
            </card>
          ) : null}

          <stats
            key="sc_stats"
            items={[
              {
                label: "Active",
                value: String(activeCount),
                tone: activeCount > 0 ? "success" : "muted",
              },
              { label: "Paused", value: String(pausedCount), tone: "muted" },
              {
                label: "Attention",
                value: String(attentionCount),
                tone: attentionCount > 0 ? "error" : "muted",
              },
              { label: "Total runs", value: String(totalRuns) },
            ]}
          />

          {snapshotsByEnv.size === 0 ? (
            <skeleton key="sc_skel" shape="rows" rows={6} />
          ) : (
            <split key="sc_split" dir="row" sizes={[0.54, 0.46]} variant="hairline">
              <scroll key="sc_left" grow={1}>
                <table
                  key="sc_tbl"
                  selectable
                  selected={activeKey}
                  empty={
                    filterTab === "attention"
                      ? "No failed or policy-blocked scheduled tasks."
                      : "No scheduled tasks yet. Press n or click New task to create one."
                  }
                  cols={[
                    { id: "status", head: "Status" },
                    ...(multiHost ? [{ id: "host", head: "Host" }] : []),
                    { id: "title", head: "Task", grow: 1 },
                    { id: "schedule", head: "Schedule" },
                    { id: "next", head: "Next run" },
                  ]}
                  rows={visible.map((entry) => ({
                    id: entry.key,
                    cells: {
                      status: statusBadgeCell(entry.task),
                      ...(multiHost ? { host: entry.env.label } : {}),
                      title: entry.task.title,
                      schedule: formatScheduledTaskSchedule(entry.task.schedule),
                      next: entry.task.blockedByPolicy
                        ? "blocked"
                        : entry.task.enabled
                          ? formatScheduledNextRun(entry.task.nextRunAt, now)
                          : "paused",
                    },
                  }))}
                  onSelect={(ev) => {
                    selectedKey = ev.item;
                    confirmDeleteKey = null;
                    render();
                  }}
                />
              </scroll>

              <scroll key="sc_right" grow={1}>
                {editor ? (
                  (() => {
                    const ed = editor;
                    const projects = projectsForEnv(ed.env.id);
                    const models = modelsForEnv(ed.env);
                    const schedPreview =
                      ed.preservedSchedule && ed.schedule.text.trim().toLowerCase() === "webhook"
                        ? { ok: true as const, label: "Webhook (preserved)" }
                        : (() => {
                            const p = parseScheduleExpression(ed.schedule.text);
                            return p.ok
                              ? {
                                  ok: true as const,
                                  label: formatScheduledTaskSchedule(p.schedule),
                                }
                              : { ok: false as const, label: p.error };
                          })();
                    return (
                      <card
                        key="sc_editor"
                        head={ed.editingId ? "Edit Scheduled Task" : "New Scheduled Task"}
                      >
                        <col key="ed_col" gap="sm">
                          {ed.validationError ? (
                            <text key="ed_err" tone="error">
                              {ed.validationError}
                            </text>
                          ) : null}

                          <text key="ed_t_lbl" tone="muted">
                            Title {ed.focusedField === "title" ? "(editing)" : ""}
                          </text>
                          <input
                            key="ed_title"
                            placeholder="Daily dependency audit"
                            text={ed.title.text}
                            cursor={ed.title.cursor}
                            onEdit={(ev) => {
                              ed.focusedField = "title";
                              applyNativeEdit(ed.title, ev);
                              ed.validationError = null;
                              render();
                            }}
                            onSend={() => focusEditorField("schedule")}
                          />

                          <row key="ed_s_row" gap="sm" align="center">
                            <text key="ed_s_lbl" tone="muted">
                              Schedule {ed.focusedField === "schedule" ? "(editing)" : ""}
                            </text>
                            <badge key="ed_s_prev" tone={schedPreview.ok ? "info" : "warning"}>
                              {schedPreview.label}
                            </badge>
                          </row>
                          <input
                            key="ed_schedule"
                            placeholder="15m | 4h | 09:00 | weekdays 09:30 | ISO timestamp"
                            text={ed.schedule.text}
                            cursor={ed.schedule.cursor}
                            onEdit={(ev) => {
                              ed.focusedField = "schedule";
                              applyNativeEdit(ed.schedule, ev);
                              ed.validationError = null;
                              render();
                            }}
                            onSend={() => focusEditorField("prompt")}
                          />

                          <text key="ed_p_lbl" tone="muted">
                            Prompt {ed.focusedField === "prompt" ? "(editing)" : ""}
                          </text>
                          <input
                            key="ed_prompt"
                            placeholder="What should T3 Code run on this schedule?"
                            text={ed.prompt.text}
                            cursor={ed.prompt.cursor}
                            onEdit={(ev) => {
                              ed.focusedField = "prompt";
                              applyNativeEdit(ed.prompt, ev);
                              ed.validationError = null;
                              render();
                            }}
                            onSend={() => saveEditor()}
                          />

                          <kv
                            key="ed_meta"
                            items={[
                              ...(multiHost ? [{ k: "Host", v: ed.env.label }] : []),
                              { k: "Project", v: projectTitleFor(ed.env.id, ed.projectId) },
                              { k: "Workspace", v: ed.workspaceMode },
                              { k: "Model", v: ed.modelSelection.model || "default" },
                              { k: "Enabled", v: ed.enabled ? "Yes" : "Paused" },
                            ]}
                          />

                          <buttons key="ed_toggles">
                            {projects.length > 1 ? (
                              <button
                                key="ed_proj"
                                size="sm"
                                variant="quiet"
                                onClick={() => {
                                  const idx = projects.findIndex((p) => p.id === ed.projectId);
                                  const next = projects[(idx + 1) % projects.length];
                                  if (next) ed.projectId = next.id;
                                  render();
                                }}
                              >
                                Next project
                              </button>
                            ) : null}
                            <button
                              key="ed_ws"
                              size="sm"
                              variant="quiet"
                              onClick={() => {
                                ed.workspaceMode =
                                  ed.workspaceMode === "root" ? "worktree" : "root";
                                render();
                              }}
                            >
                              {`Workspace: ${ed.workspaceMode}`}
                            </button>
                            {models.length > 1 ? (
                              <button
                                key="ed_mod"
                                size="sm"
                                variant="quiet"
                                onClick={() => {
                                  const idx = models.findIndex(
                                    (m) =>
                                      m.providerInstanceId === ed.modelSelection.instanceId &&
                                      m.model === ed.modelSelection.model,
                                  );
                                  const next = models[(idx + 1) % models.length];
                                  if (next) {
                                    ed.modelSelection = {
                                      instanceId: next.providerInstanceId,
                                      model: next.model,
                                    };
                                  }
                                  render();
                                }}
                              >
                                Next model
                              </button>
                            ) : null}
                            <button
                              key="ed_en"
                              size="sm"
                              variant="quiet"
                              onClick={() => {
                                ed.enabled = !ed.enabled;
                                render();
                              }}
                            >
                              {ed.enabled ? "Enabled" : "Paused"}
                            </button>
                          </buttons>

                          <buttons key="ed_actions">
                            <button
                              key="ed_save"
                              size="sm"
                              variant="primary"
                              disabled={ed.saving ? "Saving…" : undefined}
                              onClick={() => saveEditor()}
                            >
                              {ed.saving ? "Saving…" : "Save task"}
                            </button>
                            <button
                              key="ed_cancel"
                              size="sm"
                              variant="quiet"
                              onClick={() => {
                                editor = null;
                                surface.focus(null);
                                render();
                              }}
                            >
                              Cancel
                            </button>
                          </buttons>
                        </col>
                      </card>
                    );
                  })()
                ) : active ? (
                  (() => {
                    const t = active.task;
                    const repStatus = reportedScheduledRunStatus(t);
                    return (
                      <card key="sc_detail" head={t.title}>
                        <col key="dc" gap="sm">
                          {t.blockedByPolicy ? (
                            <card key="pol_warn" head="Blocked by policy" tone="error">
                              <text key="pw_txt">{t.blockedByPolicy}</text>
                            </card>
                          ) : null}

                          <kv
                            key="dkv"
                            items={[
                              ...(multiHost ? [{ k: "Host", v: active.env.label }] : []),
                              { k: "Project", v: projectTitleFor(active.env.id, t.projectId) },
                              {
                                k: "Schedule",
                                v: formatScheduledTaskSchedule(t.schedule, active.timeZone),
                              },
                              {
                                k: "State",
                                v: t.blockedByPolicy
                                  ? "Blocked by policy"
                                  : t.enabled
                                    ? "Enabled"
                                    : "Paused",
                              },
                              {
                                k: "Next run",
                                v: t.enabled ? formatScheduledNextRun(t.nextRunAt, now) : "—",
                              },
                              {
                                k: "Last run",
                                v: `${repStatus} · ${formatRelPast(t.lastRunAt, now)} (${t.runCount} total)`,
                              },
                              {
                                k: "Model",
                                v: `${t.modelSelection.model} · ${t.runtimeMode}`,
                              },
                              {
                                k: "Workspace",
                                v:
                                  t.workspaceStrategy.type === "worktree"
                                    ? `worktree${t.workspaceStrategy.branch ? ` (${t.workspaceStrategy.branch})` : ""}`
                                    : "project root",
                              },
                              ...(t.gateScript ? [{ k: "Gate script", v: t.gateScript }] : []),
                              ...(t.webhook
                                ? [{ k: "Webhook", v: t.webhook.url ?? t.webhook.path }]
                                : []),
                            ]}
                          />

                          {t.lastRunError ? (
                            <card key="run_err" head="Last run error" tone="error">
                              <text key="ret">{t.lastRunError}</text>
                            </card>
                          ) : null}

                          <card key="prompt_box" head="Prompt">
                            <text key="ptxt">{t.prompt}</text>
                          </card>

                          {confirmDeleteKey === active.key ? (
                            <card key="del_confirm" head="Delete this scheduled task?" tone="error">
                              <col key="dlc" gap="xs">
                                <text key="dlt" tone="muted">
                                  This permanently removes the schedule (existing threads remain).
                                </text>
                                <buttons key="dlb">
                                  <button
                                    key="dl_yes"
                                    size="sm"
                                    variant="danger"
                                    onClick={() => deleteEntry(active)}
                                  >
                                    Delete task
                                  </button>
                                  <button
                                    key="dl_no"
                                    size="sm"
                                    variant="quiet"
                                    onClick={() => {
                                      confirmDeleteKey = null;
                                      render();
                                    }}
                                  >
                                    Keep
                                  </button>
                                </buttons>
                              </col>
                            </card>
                          ) : (
                            <buttons key="dacts">
                              <button
                                key="act_run"
                                size="sm"
                                variant="primary"
                                icon="play"
                                disabled={t.blockedByPolicy ? "Blocked by policy" : undefined}
                                onClick={() => triggerRunNow(active)}
                              >
                                Run now
                              </button>
                              <button
                                key="act_tog"
                                size="sm"
                                variant="quiet"
                                onClick={() => toggleEnabled(active)}
                              >
                                {t.enabled ? "Pause" : "Enable"}
                              </button>
                              <button
                                key="act_edit"
                                size="sm"
                                variant="quiet"
                                icon="pen"
                                onClick={() => openEditor(active.env, t)}
                              >
                                Edit
                              </button>
                              {t.threadId ? (
                                <button
                                  key="act_thr"
                                  size="sm"
                                  variant="quiet"
                                  icon="message"
                                  onClick={() => openBoundThread(active)}
                                >
                                  Open thread
                                </button>
                              ) : null}
                              <button
                                key="act_del"
                                size="sm"
                                variant="danger"
                                onClick={() => {
                                  confirmDeleteKey = active.key;
                                  notify(`Press x again to delete “${t.title}” (Esc aborts)`);
                                }}
                              >
                                Delete
                              </button>
                            </buttons>
                          )}
                        </col>
                      </card>
                    );
                  })()
                ) : (
                  <card key="sc_empty" head="No task selected">
                    <text key="et" tone="muted">
                      Select a scheduled task on the left, or press n to create a new one.
                    </text>
                  </card>
                )}
              </scroll>
            </split>
          )}
        </col>
      ),
      dock: renderTabDock({
        prefix: "sc",
        icon: "timer",
        statusLabel: `T3 Code Scheduled Tasks · ${headerEnvLabel}`,
        hint: editor
          ? "Tab next field · Ctrl+S save · Esc cancel"
          : multiHost
            ? "↑↓/jk select · Space enable · r run now · n new · E edit · Enter thread · x delete · h host · q close"
            : "↑↓/jk select · Space enable · r run now · n new · E edit · Enter thread · x delete · q close",
        toast: lastToast,
      }),
    });
  };

  const subs = envClients.flatMap((env) => {
    const out = [
      env.client.subscribeShell({
        onSnapshot: (snap) => {
          shellsByEnv.set(env.id, snap);
          render();
        },
      }),
    ];
    if (env.client.subscribeScheduledTasks) {
      out.push(
        env.client.subscribeScheduledTasks({
          onSnapshot: (snap) => {
            snapshotsByEnv.set(env.id, snap);
            render();
          },
          onError: (err) => {
            lastError = `${env.label}: ${err instanceof Error ? err.message : String(err)}`;
            render();
          },
        }),
      );
    } else {
      snapshotsByEnv.set(env.id, { tasks: [] });
    }
    return out;
  });

  render();

  try {
    await runTabEventLoop(session, {
      isTextInputFocused: () => editor !== null,
      onFocus: (id) => {
        if (!editor) return;
        if (id.includes("ed_title")) editor.focusedField = "title";
        else if (id.includes("ed_schedule")) editor.focusedField = "schedule";
        else if (id.includes("ed_prompt")) editor.focusedField = "prompt";
        render();
      },
      onError: (msg) => {
        lastError = msg;
        render();
      },
      onKey: (key) => {
        if (editor) {
          const ed = editor;
          if (key.name === "escape") {
            editor = null;
            surface.focus(null);
            render();
            return;
          }
          if (key.ctrl && (key.name === "s" || key.text === "s")) {
            saveEditor();
            return;
          }
          if (key.name === "tab") {
            const fields: readonly EditorField[] = ["title", "schedule", "prompt"];
            const idx = fields.indexOf(ed.focusedField);
            focusEditorField(fields[(idx + (key.shift ? fields.length - 1 : 1)) % fields.length]!);
            return;
          }
          if (key.name === "enter" && !key.shift && !key.ctrl && !key.alt) {
            if (ed.focusedField === "title") {
              focusEditorField("schedule");
            } else if (ed.focusedField === "schedule") {
              focusEditorField("prompt");
            } else {
              saveEditor();
            }
            return;
          }
          const draft =
            ed.focusedField === "title"
              ? ed.title
              : ed.focusedField === "schedule"
                ? ed.schedule
                : ed.prompt;
          if (applyDraftKey(draft, key)) {
            ed.validationError = null;
            render();
          }
          return;
        }

        const visible = getVisibleTasks();
        const keys = visible.map((e) => e.key);
        const active = visible.find((e) => e.key === selectedKey);

        if (key.name === "escape" && confirmDeleteKey) {
          confirmDeleteKey = null;
          render();
          return;
        }
        if (key.name === "tab") {
          const order: readonly ScheduleFilterTab[] = ["all", "enabled", "attention"];
          const curIdx = order.indexOf(filterTab);
          filterTab = order[(curIdx + (key.shift ? order.length - 1 : 1)) % order.length]!;
          selectedKey = undefined;
          confirmDeleteKey = null;
          render();
          return;
        }
        if (multiHost && key.text === "h" && !key.ctrl && !key.alt && !key.meta) {
          selectedEnvId = cycleTabHostId(envClients, selectedEnvId);
          selectedKey = undefined;
          confirmDeleteKey = null;
          render();
          return;
        }
        if (key.text === "n" && !key.ctrl && !key.alt && !key.meta) {
          const targetEnv = getFilteredEnvs()[0] ?? envClients[0]!;
          openEditor(targetEnv);
          return;
        }
        if (
          (key.text === "E" || (key.shift && key.name === "e")) &&
          !key.ctrl &&
          !key.alt &&
          active
        ) {
          openEditor(active.env, active.task);
          return;
        }
        if (
          (key.name === "space" || key.text === " " || key.text === "e") &&
          !key.ctrl &&
          !key.alt &&
          !key.meta &&
          active
        ) {
          toggleEnabled(active);
          return;
        }
        if (key.text === "r" && !key.ctrl && !key.alt && !key.meta && active) {
          if (!active.task.blockedByPolicy) triggerRunNow(active);
          return;
        }
        if (key.text === "x" && !key.ctrl && !key.alt && !key.meta && active) {
          if (confirmDeleteKey === active.key) {
            deleteEntry(active);
          } else {
            confirmDeleteKey = active.key;
            notify(`Press x again to delete “${active.task.title}” (Esc aborts)`);
          }
          return;
        }
        if (key.name === "enter" && !key.ctrl && !key.alt && !key.meta && active?.task.threadId) {
          openBoundThread(active);
          return;
        }

        const isDown =
          key.name === "down" || (key.text === "j" && !key.ctrl && !key.alt && !key.meta);
        const isUp = key.name === "up" || (key.text === "k" && !key.ctrl && !key.alt && !key.meta);
        if ((isDown || isUp) && keys.length > 0) {
          const idx = keys.indexOf(selectedKey ?? "");
          selectedKey = keys[isDown ? (idx + 1) % keys.length : (idx <= 0 ? keys.length : idx) - 1];
          confirmDeleteKey = null;
          render();
        }
      },
    });
  } finally {
    await Promise.all(subs.map((s) => s.close().catch(() => {})));
    await session.close();
  }
}
