import { type ChecklistPhase, type ChecklistStatus, type JSX } from "@stencil-hq/tern";
import {
  type OrchestrationV2PendingBackgroundTask,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2TurnItem,
  type RunId,
  type RuntimeMode,
} from "../../t3/contracts.ts";
import { isActiveRunStatus } from "../../t3/backend.ts";
import { RUNTIME_MODES } from "../overlays/modals.tsx";
import { detectCompactionTriggerUserMessage } from "../turn/renderTurnItem.tsx";
import { shortRuntimeModeLabel } from "./modelOptions.ts";

export {
  applyEffortChoice,
  applyFastModeToggle,
  applyModelOptionValue,
  deriveContextMeterProps,
  mapEffortToGlyphLevel,
  resolveComposerProviderQualifier,
  resolveComposerProviderQualifierIcon,
  resolveEffortControl,
  resolveExtraModelOptions,
  resolveFastModeControl,
  resolveModelDisplayLabel,
  resolveProviderCapabilities,
  resolveVisiblePromptSuggestion,
  shortRuntimeModeLabel,
  type EffortGlyphLevel,
  type ResolvedEffortControl,
  type ResolvedExtraModelOption,
  type ResolvedFastModeControl,
  type ResolvedProviderCapabilities,
  type ResolveVisiblePromptSuggestionInput,
} from "./modelOptions.ts";
export {
  extractSubagentTitle,
  formatSubagentRows,
  renderMinimalSubagentStrip,
  renderOmpWorkTapeOverlay,
  renderQuietSubagentsPill,
  renderSubagentsSheet,
  type FormattedSubagentRow,
  type SubagentFilterTab,
} from "../overlays/subagentViews.tsx";

export function mapChecklistStatus(status: string): ChecklistStatus {
  switch (status) {
    case "inProgress":
    case "in_progress":
    case "running":
    case "active":
      return "active";
    case "completed":
    case "done":
      return "done";
    case "cancelled":
    case "dropped":
      return "dropped";
    default:
      return "pending";
  }
}

const LIVE_TODO_RUN_STATUSES = new Set([
  "preparing",
  "queued",
  "starting",
  "running",
  "waiting",
  "compacting",
]);

export function resolveActivityPhaseLabel(
  projection: OrchestrationV2ThreadProjection | null,
): string | null {
  if (!projection) return null;
  const activeRuns = projection.runs.filter((r) => isActiveRunStatus(r.status));
  const latestActiveRun = activeRuns[activeRuns.length - 1];
  const activeRunIds = new Set(activeRuns.map((r) => r.id));

  // Check active compaction first (explicit status, live compaction item, or active /compact trigger)
  if (
    projection.thread.status === "compacting" ||
    projection.thread.activityRunStatus === "compacting" ||
    activeRuns.some((r) => r.status === "compacting")
  ) {
    return "Compacting context…";
  }

  const rows = projection.visibleTurnItems ?? [];
  const checkItems = (items: readonly OrchestrationV2TurnItem[]): string | null => {
    for (let i = items.length - 1; i >= 0; i -= 1) {
      const it = items[i]!;
      const liveItem = it.status === "running" || it.status === "pending";
      if (it.type === "compaction" && liveItem) {
        return "Compacting context…";
      }
      if (it.type === "run_interrupt_request" && liveItem) {
        return "Stopping…";
      }
      if ((it.type === "handoff" || it.type === "handoff_request") && liveItem) {
        return it.type === "handoff" && it.title === "Recovered context"
          ? "Recovering context…"
          : "Handing off context…";
      }
      if (it.type === "user_message" && it.runId && activeRunIds.has(it.runId)) {
        const trigger = detectCompactionTriggerUserMessage(it);
        if (trigger === "beforeCacheExpires") return "Compacting before the cache expires…";
        if (trigger !== null) return "Compacting context…";
      }
    }
    return null;
  };

  const itemPhase = checkItems(rows.map((r) => r.item)) ?? checkItems(projection.turnItems ?? []);
  if (itemPhase) return itemPhase;

  if (latestActiveRun?.status === "preparing") {
    return latestActiveRun.workspacePreparation?.type === "worktree"
      ? "Setting up worktree…"
      : "Preparing workspace…";
  }
  if (latestActiveRun?.status === "starting" || latestActiveRun?.status === "queued") {
    return "Starting…";
  }
  return null;
}

export function isThreadCompacting(projection: OrchestrationV2ThreadProjection | null): boolean {
  const phase = resolveActivityPhaseLabel(projection);
  return phase !== null && phase.startsWith("Compacting");
}

export function extractLatestTodoPhases(
  projection: OrchestrationV2ThreadProjection | null,
): ChecklistPhase[] | null {
  if (!projection) return null;
  const runs = projection.runs ?? [];
  const isRunLive = (status: string): boolean => LIVE_TODO_RUN_STATUSES.has(status);
  const anyLiveRun = runs.some((r) => isRunLive(r.status));
  if (runs.length > 0 && !anyLiveRun) {
    return null;
  }

  const runOrdinals = new Map<string, number>(runs.map((run) => [String(run.id), run.ordinal]));

  // Prefer live projection.plans (matches T3 Code's findLatestTaskList), ignoring superseded plans
  const plans = projection.plans ?? [];
  type TodoPlan = Extract<(typeof plans)[number], { readonly kind: "todo_list" }>;
  let latestPlan: TodoPlan | null = null;
  for (const plan of plans) {
    if (plan.kind !== "todo_list" || plan.status === "superseded" || plan.steps.length === 0) {
      continue;
    }
    const ord = plan.runId ? (runOrdinals.get(String(plan.runId)) ?? -1) : -1;
    const prevOrd = latestPlan?.runId ? (runOrdinals.get(String(latestPlan.runId)) ?? -1) : -1;
    if (latestPlan === null || ord >= prevOrd) {
      latestPlan = plan;
    }
  }

  const toLivePhases = (
    id: string,
    steps: readonly {
      readonly id?: string | null;
      readonly text: string;
      readonly status: string;
    }[],
  ): ChecklistPhase[] | null => {
    const items = steps.map((step, idx) => ({
      id: step.id ?? `s${idx}`,
      text: step.text,
      status: mapChecklistStatus(step.status),
    }));
    const hasRemaining = items.some((item) => item.status !== "done" && item.status !== "dropped");
    if (!hasRemaining) return null;
    return [{ id, title: "Tasks", items }];
  };

  if (latestPlan) {
    const reporterId = latestPlan.reportedByRunId ?? latestPlan.runId;
    if (reporterId) {
      const reporter = runs.find((r) => r.id === reporterId);
      // Do not keep pinning a stale todo list from an already-ended run above the composer
      if (reporter && !isRunLive(reporter.status)) {
        return null;
      }
    }
    return toLivePhases(latestPlan.id, latestPlan.steps);
  }

  // Fallback for projections that only carry todo_list in visibleTurnItems
  const rows = projection.visibleTurnItems ?? [];
  for (let i = rows.length - 1; i >= 0; i -= 1) {
    const item = rows[i]!.item as OrchestrationV2TurnItem;
    if (item.type === "todo_list" && item.steps.length > 0) {
      if (item.runId) {
        const run = runs.find((r) => r.id === item.runId);
        if (run && !isRunLive(run.status)) {
          return null;
        }
      }
      return toLivePhases(item.planId, item.steps);
    }
  }
  return null;
}

const PR_WATCH_TASK_PREFIX = "pull-request-watch:";

function isPrWatchTask(task: OrchestrationV2PendingBackgroundTask): boolean {
  return task.taskId.startsWith(PR_WATCH_TASK_PREFIX);
}

const BG_TASK_KIND_ORDER: Record<OrchestrationV2PendingBackgroundTask["kind"], number> = {
  subagent: 0,
  command: 1,
  monitor: 2,
  background_task: 3,
};

function bgTaskKindSingular(kind: OrchestrationV2PendingBackgroundTask["kind"]): string {
  switch (kind) {
    case "subagent":
      return "subagent";
    case "command":
      return "command";
    case "monitor":
      return "monitor";
    default:
      return "background task";
  }
}

function bgTaskDisplayBucket(task: OrchestrationV2PendingBackgroundTask): string {
  return isPrWatchTask(task) ? "pr_watch" : task.kind;
}

function bgTaskBucketCount(bucket: string, count: number): string {
  if (bucket === "pr_watch") {
    return count === 1 ? "1 pull request" : `${count} pull requests`;
  }
  const base = bgTaskKindSingular(bucket as OrchestrationV2PendingBackgroundTask["kind"]);
  return count === 1 ? `1 ${base}` : `${count} ${base}s`;
}

function bgTaskIcon(
  kind: OrchestrationV2PendingBackgroundTask["kind"],
  task?: OrchestrationV2PendingBackgroundTask,
): string {
  if (task && isPrWatchTask(task)) return "pr";
  switch (kind) {
    case "command":
      return "terminal";
    case "subagent":
      return "cpu";
    case "monitor":
      return "activity";
    default:
      return "clock";
  }
}

export function extractPendingBackgroundTasks(
  projection: OrchestrationV2ThreadProjection | null,
  shellTasks?: readonly OrchestrationV2PendingBackgroundTask[],
): OrchestrationV2PendingBackgroundTask[] {
  const byId = new Map<string, OrchestrationV2PendingBackgroundTask>();
  const add = (list?: readonly OrchestrationV2PendingBackgroundTask[]) => {
    if (!list) return;
    for (const task of list) {
      if (!task || typeof task.taskId !== "string" || task.taskId.length === 0) continue;
      if (!byId.has(task.taskId)) {
        byId.set(task.taskId, task);
      }
    }
  };
  if (projection) {
    const activeId = projection.thread.activeProviderThreadId;
    const pts = activeId
      ? projection.providerThreads.filter((pt) => pt.id === activeId)
      : projection.providerThreads;
    for (const pt of pts.length > 0 ? pts : projection.providerThreads) {
      const ptTasks = (
        pt as { readonly pendingBackgroundTasks?: readonly OrchestrationV2PendingBackgroundTask[] }
      ).pendingBackgroundTasks;
      add(ptTasks);
    }
  }
  add(shellTasks);
  return [...byId.values()].sort(
    (a, b) =>
      Number(b.needsUserAction === true) - Number(a.needsUserAction === true) ||
      (BG_TASK_KIND_ORDER[a.kind] ?? 3) - (BG_TASK_KIND_ORDER[b.kind] ?? 3),
  );
}

export function formatBackgroundTasksTitle(
  tasks: readonly OrchestrationV2PendingBackgroundTask[],
  waiting: boolean,
): { readonly title: string; readonly icon: string } {
  if (tasks.length === 1) {
    const task = tasks[0]!;
    const rawLabel =
      (typeof task.description === "string" && task.description.trim()) ||
      (typeof task.label === "string" && task.label.trim()) ||
      (typeof task.command === "string" && task.command.trim().slice(0, 72)) ||
      "";
    const singular = isPrWatchTask(task) ? "pull request" : bgTaskKindSingular(task.kind);
    const alreadyPrefixed = /^(?:waiting|watching|running)\b/i.test(rawLabel);
    const title =
      rawLabel.length === 0 || rawLabel.toLowerCase() === singular
        ? isPrWatchTask(task)
          ? "Watching pull request"
          : waiting
            ? `Waiting on a ${singular}`
            : `Running a ${singular}`
        : alreadyPrefixed
          ? rawLabel
          : waiting
            ? `Waiting · ${rawLabel}`
            : `Running · ${rawLabel}`;
    return { title, icon: bgTaskIcon(task.kind, task) };
  }
  if (tasks.length > 1 && tasks.every((t) => isPrWatchTask(t))) {
    return {
      title: `Watching ${tasks.length} pull requests`,
      icon: "pr",
    };
  }
  const counts = new Map<string, number>();
  for (const t of tasks) {
    const bucket = bgTaskDisplayBucket(t);
    counts.set(bucket, (counts.get(bucket) ?? 0) + 1);
  }
  const summary = [...counts.entries()].map(([b, n]) => bgTaskBucketCount(b, n)).join(", ");
  return {
    title: waiting ? `Waiting on ${summary}` : `Running ${summary}`,
    icon: bgTaskIcon(tasks[0]?.kind ?? "command", tasks[0]),
  };
}

export function renderOmpActivityRow(input: {
  readonly running: boolean;
  readonly startedAtMs: number | null;
  readonly projection: OrchestrationV2ThreadProjection | null;
  readonly pendingBackgroundTasks?: readonly OrchestrationV2PendingBackgroundTask[];
  readonly waitingStartedAtMs?: number | null;
  readonly bgDetailsOpen?: boolean;
  readonly onToggleBgDetails?: () => void;
  readonly onStop?: () => void;
  readonly trailingNode?: JSX.Element | null;
}): JSX.Element | null {
  const todoPhases = extractLatestTodoPhases(input.projection);
  const bgTasks = extractPendingBackgroundTasks(input.projection, input.pendingBackgroundTasks);
  const phaseLabel = resolveActivityPhaseLabel(input.projection);
  const showActive = input.running || phaseLabel !== null;
  const showWaiting = !showActive && bgTasks.length > 0;
  if (!showActive && !showWaiting && !todoPhases) return null;

  const elapsedMs = input.startedAtMs !== null ? Math.max(0, Date.now() - input.startedAtMs) : 0;
  const waitingElapsedMs =
    input.waitingStartedAtMs != null
      ? Math.max(0, Date.now() - input.waitingStartedAtMs)
      : elapsedMs;
  const waitingMeta = showWaiting ? formatBackgroundTasksTitle(bgTasks, true) : null;

  const showDetails = showWaiting && Boolean(input.bgDetailsOpen);
  const topRow = (
    <row
      key="hud_activity"
      role={showDetails ? undefined : "omp.hud.activity"}
      gap="sm"
      align="center"
    >
      {showActive ? (
        <row key="working" role="omp.working" gap="xs" align="center">
          <spinner key="sp" style="starburst" />
          <shimmer key="sh" text={phaseLabel ?? "Working…"} />
          <elapsed key="el" age={elapsedMs} format="short" />
        </row>
      ) : showWaiting && waitingMeta ? (
        <row key="waiting" role="t3.waiting" gap="xs" align="center">
          <icon key="w_ic" name={waitingMeta.icon} tone="muted" />
          <text key="w_tx" tone="muted" truncate="end">
            {waitingMeta.title}
          </text>
          {input.waitingStartedAtMs != null ? (
            <elapsed key="w_el" age={waitingElapsedMs} format="short" />
          ) : null}
          {input.onToggleBgDetails ? (
            <button key="w_det" size="sm" variant="quiet" onClick={input.onToggleBgDetails}>
              {input.bgDetailsOpen ? "Hide details" : "Details"}
            </button>
          ) : null}
          {input.onStop ? (
            <button key="w_stop" size="sm" variant="quiet" onClick={input.onStop}>
              Stop
            </button>
          ) : null}
        </row>
      ) : null}
      <spacer key="hud_sp" grow={1} />
      {input.trailingNode ?? null}
      {todoPhases ? (
        <checklist key="hud_todo" role="omp.hud.todo" mode="hud" phases={todoPhases} />
      ) : null}
    </row>
  );

  if (!showDetails) {
    return topRow;
  }

  return (
    <col key="hud_activity_wrap" role="omp.hud.activity" gap="xs">
      {topRow}
      <col key="w_details" role="t3.waiting.details" gap="xs">
        {bgTasks.map((task) => {
          const label =
            (typeof task.description === "string" && task.description.trim()) ||
            (typeof task.label === "string" && task.label.trim()) ||
            bgTaskKindSingular(task.kind);
          const cmd = typeof task.command === "string" ? task.command.trim() : "";
          return (
            <col key={`bgt_${task.taskId}`} gap="xs">
              <row key="hd" gap="xs" align="center">
                <icon key="ic" name={bgTaskIcon(task.kind, task)} tone="muted" />
                <text key="lb">{label}</text>
                <spacer key="sp" grow={1} />
                <badge key="kd" tone="muted">
                  {isPrWatchTask(task) ? "pr watch" : task.kind}
                </badge>
              </row>
              {cmd ? (
                <code key="cmd" lang="bash">
                  {cmd}
                </code>
              ) : null}
            </col>
          );
        })}
      </col>
    </col>
  );
}

export function extractQueuedRunText(
  projection: OrchestrationV2ThreadProjection,
  run: OrchestrationV2ThreadProjection["runs"][number],
): string {
  const previewRaw = run as {
    readonly promptText?: unknown;
    readonly summary?: unknown;
    readonly userMessageId?: unknown;
  };
  if (typeof previewRaw.promptText === "string" && previewRaw.promptText.trim().length > 0) {
    return previewRaw.promptText.trim();
  }
  for (let i = projection.visibleTurnItems.length - 1; i >= 0; i -= 1) {
    const it = projection.visibleTurnItems[i]!.item;
    if (
      it.type === "user_message" &&
      (it.runId === run.id ||
        (typeof previewRaw.userMessageId === "string" && it.messageId === previewRaw.userMessageId))
    ) {
      if (it.text.trim().length > 0) return it.text.trim();
    }
  }
  if (typeof previewRaw.summary === "string" && previewRaw.summary.trim().length > 0) {
    return previewRaw.summary.trim();
  }
  return "";
}

export function renderOmpQueuedRunsRow(
  input:
    | OrchestrationV2ThreadProjection
    | null
    | {
        readonly projection: OrchestrationV2ThreadProjection | null;
        readonly editingQueuedRunId?: RunId | null;
        readonly onPromoteToSteer?: (queuedRunId: RunId, targetRunId: RunId) => void;
        readonly onEditQueuedRun?: (queuedRunId: RunId, text: string) => void;
        readonly onCancelQueuedRun?: (queuedRunId: RunId) => void;
      },
): JSX.Element | null {
  const isWrapper = input !== null && "projection" in input && !("runs" in input);
  const projection: OrchestrationV2ThreadProjection | null = isWrapper
    ? input.projection
    : (input as OrchestrationV2ThreadProjection | null);
  const editingQueuedRunId = isWrapper ? (input.editingQueuedRunId ?? null) : null;
  const onPromoteToSteer = isWrapper ? input.onPromoteToSteer : undefined;
  const onEditQueuedRun = isWrapper ? input.onEditQueuedRun : undefined;
  const onCancelQueuedRun = isWrapper ? input.onCancelQueuedRun : undefined;
  if (!projection) return null;
  const queued = projection.runs.filter((run) => run.status === "queued");
  if (queued.length === 0) return null;

  const activeRun = projection.runs.findLast(
    (run) =>
      run.status === "running" ||
      run.status === "starting" ||
      run.status === "preparing" ||
      run.status === "waiting",
  );
  const first = queued[0]!;
  const fullText = extractQueuedRunText(projection, first);
  const preview = fullText.length > 0 ? fullText.slice(0, 72) : "Waiting for active turn to finish";
  const isEditingThis = editingQueuedRunId === first.id;

  return (
    <row
      key="queue_row"
      role="omp.queue"
      gap="xs"
      align="center"
      actions={onCancelQueuedRun ? { swipe: { left: "cancel-queued" } } : undefined}
      onAction={
        onCancelQueuedRun ? { "cancel-queued": () => onCancelQueuedRun(first.id) } : undefined
      }
    >
      <badge key="q_cnt" tone="accent">
        {`${queued.length} queued`}
      </badge>
      <text key="q_hint" tone="muted" truncate="end">
        {preview}
      </text>
      <spacer key="q_sp" grow={1} />
      {onEditQueuedRun && !isEditingThis ? (
        <button
          key="q_edit"
          size="sm"
          variant="quiet"
          icon="edit"
          title="Edit queued message in composer"
          onClick={() => onEditQueuedRun(first.id, fullText)}
        >
          Edit
        </button>
      ) : null}
      {activeRun && onPromoteToSteer ? (
        <button
          key="q_steer"
          size="sm"
          variant="quiet"
          icon="bolt"
          title="Promote queued message to steer the running turn now"
          onClick={() => onPromoteToSteer(first.id, activeRun.id)}
        >
          Steer now
        </button>
      ) : null}
      {onCancelQueuedRun ? (
        <button
          key="q_cancel"
          size="sm"
          variant="quiet"
          icon="x"
          title="Cancel queued message"
          onClick={() => onCancelQueuedRun(first.id)}
        />
      ) : null}
    </row>
  );
}

export function renderRuntimeModeSelect(input: {
  readonly value: RuntimeMode;
  readonly supportedModes?: readonly RuntimeMode[];
  readonly onOpen: () => void;
}): JSX.Element {
  const current = RUNTIME_MODES.find((m) => m.id === input.value);
  const isFull = input.value === "full-access";
  return (
    <button
      key="rt_btn"
      role={isFull ? "t3.composer.full_warn" : undefined}
      size="sm"
      variant="quiet"
      icon={isFull ? "shield" : undefined}
      tone={isFull ? "warning" : undefined}
      title={`Permissions: ${current?.label ?? input.value} (Ctrl+R)`}
      onClick={() => input.onOpen()}
    >
      {shortRuntimeModeLabel(input.value, input.supportedModes)}
    </button>
  );
}
