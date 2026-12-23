/**
 * Pure TypeScript state reducers for T3 Code shell, thread, workflow, and server-config streams.
 * Zero Effect / external dependencies.
 */

import type {
  CheckpointId,
  IsoDateTime,
  MessageId,
  NodeId,
  OrchestrationProjectShell,
  OrchestrationV2Checkpoint,
  OrchestrationV2DomainEvent,
  OrchestrationV2ProjectedTurnItem,
  OrchestrationV2ProviderThread,
  OrchestrationV2ProviderTurn,
  OrchestrationV2Run,
  OrchestrationV2RunAttempt,
  OrchestrationV2ShellSnapshot,
  OrchestrationV2ShellStreamItem,
  OrchestrationV2Subagent,
  OrchestrationV2ThreadProjection,
  OrchestrationV2ThreadHistoryPage,
  OrchestrationV2ThreadShell,
  OrchestrationV2ThreadShellPatch,
  OrchestrationV2ThreadStreamItem,
  OrchestrationV2ThreadTextDelta,
  OrchestrationV2TurnItem,
  PlanId,
  ServerConfig,
  ServerConfigStreamEvent,
  TurnItemId,
  WorkflowRunsSnapshot,
  WorkflowRunsUpdate,
} from "./contracts.ts";
import { sameData } from "./helpers.ts";

// ---------------------------------------------------------------------------
// Shell stream reducer
// ---------------------------------------------------------------------------

function findIndexById<T extends { readonly id: unknown }>(
  items: ReadonlyArray<T>,
  id: unknown,
): number {
  return items.findIndex((x) => x.id === id);
}

function replaceAt<T>(items: ReadonlyArray<T>, index: number, item: T): ReadonlyArray<T> {
  const next = items.slice();
  next[index] = item;
  return next;
}

function removeById<T extends { readonly id: unknown }>(
  items: ReadonlyArray<T>,
  id: unknown,
): ReadonlyArray<T> {
  const index = findIndexById(items, id);
  if (index === -1) return items;
  if (items.length === 1) return [];
  const next = items.slice();
  next.splice(index, 1);
  return next;
}

function prependUnique<T extends { readonly id: unknown }>(
  existing: ReadonlyArray<T>,
  incoming?: ReadonlyArray<T>,
): ReadonlyArray<T> {
  if (!incoming || incoming.length === 0) return existing;
  const seen = new Set(existing.map((x) => x.id));
  const added = incoming.filter((x) => !seen.has(x.id));
  return added.length > 0 ? [...added, ...existing] : existing;
}

function retainRepositoryIdentity(
  previous: OrchestrationProjectShell | undefined,
  next: OrchestrationProjectShell,
): OrchestrationProjectShell {
  if (
    next.repositoryIdentity == null &&
    previous?.repositoryIdentity != null &&
    previous.workspaceRoot === next.workspaceRoot
  ) {
    return { ...next, repositoryIdentity: previous.repositoryIdentity };
  }
  return next;
}

export function reuseUnchangedThreadShells(
  previous: OrchestrationV2ShellSnapshot | null,
  next: OrchestrationV2ShellSnapshot,
  options: { readonly keepPendingLinks: boolean } = { keepPendingLinks: true },
): OrchestrationV2ShellSnapshot {
  if (previous === null || previous.threads.length === 0) return next;
  const previousById = new Map(previous.threads.map((t) => [t.id, t] as const));
  let changed = false;
  const threads = next.threads.map((thread) => {
    const prior = previousById.get(thread.id);
    if (prior === undefined) return thread;
    const candidate =
      options.keepPendingLinks &&
      thread.pullRequests === undefined &&
      prior.pullRequests !== undefined
        ? { ...thread, pullRequests: prior.pullRequests }
        : thread;
    const retained = sameData(prior, candidate) ? prior : candidate;
    if (retained !== thread) changed = true;
    return retained;
  });
  if (!changed) return next;
  const sameRows =
    threads.length === previous.threads.length &&
    threads.every((thread, idx) => thread === previous.threads[idx]);
  return { ...next, threads: sameRows ? previous.threads : threads };
}

export function mergeShellSnapshotProjects(
  previous: OrchestrationV2ShellSnapshot | null | undefined,
  next: OrchestrationV2ShellSnapshot,
  options?: { readonly resolvedRepositoryIdentityRoots: ReadonlyArray<string> },
): OrchestrationV2ShellSnapshot {
  if (previous === null || previous === undefined) return next;

  if (options !== undefined) {
    const resolvedRootSet = new Set(options.resolvedRepositoryIdentityRoots);
    const nextById = new Map(next.projects.map((p) => [p.id, p] as const));
    const projects = previous.projects.map((project) => {
      const candidate = nextById.get(project.id);
      if (candidate === undefined || candidate.workspaceRoot !== project.workspaceRoot) {
        return project;
      }
      if (resolvedRootSet.has(project.workspaceRoot)) {
        return sameData(project.repositoryIdentity, candidate.repositoryIdentity)
          ? project
          : { ...project, repositoryIdentity: candidate.repositoryIdentity };
      }
      if (project.repositoryIdentity == null && candidate.repositoryIdentity != null) {
        return { ...project, repositoryIdentity: candidate.repositoryIdentity };
      }
      return project;
    });
    return projects.every((p, i) => p === previous.projects[i])
      ? previous
      : { ...previous, projects };
  }

  const previousById = new Map(previous.projects.map((p) => [p.id, p] as const));
  const projects = next.projects.map((project) => {
    const prior = previousById.get(project.id);
    const merged = retainRepositoryIdentity(prior, project);
    return prior !== undefined && sameData(prior, merged) ? prior : merged;
  });
  const unchanged =
    projects.length === previous.projects.length &&
    projects.every((p, i) => p === previous.projects[i]);
  return { ...next, projects: unchanged ? previous.projects : projects };
}

export function applyShellStreamThreadPatch(
  existing: OrchestrationV2ThreadShell,
  patch: OrchestrationV2ThreadShellPatch,
): OrchestrationV2ThreadShell {
  const existingRec = existing as Record<string, unknown>;
  const patchRec = patch as Record<string, unknown>;
  let next: Record<string, unknown> | undefined;
  for (const key in patchRec) {
    if (!Object.hasOwn(patchRec, key)) continue;
    const value = patchRec[key];
    if (value === undefined) continue;
    if (sameData(existingRec[key], value)) continue;
    next ??= { ...existing };
    next[key] = value;
  }
  return next === undefined ? existing : (next as OrchestrationV2ThreadShell);
}

export type ShellStreamEvent = Extract<
  OrchestrationV2ShellStreamItem,
  { readonly sequence: number }
>;

export function applyShellStreamEvent(
  snapshot: OrchestrationV2ShellSnapshot,
  event: ShellStreamEvent,
): OrchestrationV2ShellSnapshot {
  if (event.sequence <= snapshot.snapshotSequence) return snapshot;

  switch (event.kind) {
    case "cursor":
      return { ...snapshot, snapshotSequence: event.sequence };
    case "project.updated": {
      const previousIndex = findIndexById(snapshot.projects, event.project.id);
      const previous = previousIndex === -1 ? undefined : snapshot.projects[previousIndex];
      const project = retainRepositoryIdentity(previous, event.project);
      if (previous !== undefined && sameData(previous, project)) {
        return { ...snapshot, snapshotSequence: event.sequence };
      }
      return {
        ...snapshot,
        projects:
          previousIndex === -1
            ? [...snapshot.projects, project]
            : replaceAt(snapshot.projects, previousIndex, project),
        snapshotSequence: event.sequence,
      };
    }
    case "project.removed":
      return {
        ...snapshot,
        projects: removeById(snapshot.projects, event.projectId),
        snapshotSequence: event.sequence,
      };
    case "thread.updated": {
      const existingIndex =
        event.location === "active" ? findIndexById(snapshot.threads, event.thread.id) : -1;
      const existing = existingIndex === -1 ? undefined : snapshot.threads[existingIndex];
      if (existing !== undefined && sameData(existing, event.thread)) {
        return { ...snapshot, snapshotSequence: event.sequence };
      }
      return {
        ...snapshot,
        threads:
          event.location === "active"
            ? existingIndex === -1
              ? [...snapshot.threads, event.thread]
              : replaceAt(snapshot.threads, existingIndex, event.thread)
            : removeById(snapshot.threads, event.thread.id),
        archivedThreads: removeById(snapshot.archivedThreads, event.thread.id),
        snapshotSequence: event.sequence,
      };
    }
    case "thread.patched": {
      if (event.location !== "active") {
        return {
          ...snapshot,
          threads: removeById(snapshot.threads, event.threadId),
          archivedThreads: removeById(snapshot.archivedThreads, event.threadId),
          snapshotSequence: event.sequence,
        };
      }
      const existingIndex = findIndexById(snapshot.threads, event.threadId);
      if (existingIndex === -1) return snapshot;
      const existing = snapshot.threads[existingIndex]!;
      const patched = applyShellStreamThreadPatch(existing, event.patch);
      if (patched === existing) {
        return { ...snapshot, snapshotSequence: event.sequence };
      }
      return {
        ...snapshot,
        threads: replaceAt(snapshot.threads, existingIndex, patched),
        archivedThreads: removeById(snapshot.archivedThreads, event.threadId),
        snapshotSequence: event.sequence,
      };
    }
    case "thread.removed":
      return {
        ...snapshot,
        threads: removeById(snapshot.threads, event.threadId),
        archivedThreads: removeById(snapshot.archivedThreads, event.threadId),
        snapshotSequence: event.sequence,
      };
    default:
      return snapshot;
  }
}

// ---------------------------------------------------------------------------
// Thread projection & stream reducer
// ---------------------------------------------------------------------------

export interface ThreadStreamState {
  readonly projection: OrchestrationV2ThreadProjection | null;
  readonly sequence: number;
  readonly partial: { readonly latestLocalTurnOrdinal: number | null } | null;
  readonly historyCursor: string | null;
}

export const initialThreadStreamState: ThreadStreamState = {
  projection: null,
  sequence: 0,
  partial: null,
  historyCursor: null,
};

interface DedupedBodySource {
  readonly messageText: (id: MessageId) => string | undefined;
  readonly checkpointFiles: (id: CheckpointId) => OrchestrationV2Checkpoint["files"] | undefined;
  readonly subagent: (id: NodeId) =>
    | {
        readonly prompt: string;
        readonly result: string | null;
        readonly promptOmitted?: true;
        readonly resultOmitted?: true;
      }
    | undefined;
}

function restoreSubagentBodies<
  T extends {
    readonly prompt: string;
    readonly result: string | null;
    readonly promptOmitted?: true;
    readonly resultOmitted?: true;
  },
>(value: T, previous: T | undefined): T {
  if (previous === undefined) return value;
  const restorePrompt =
    value.promptOmitted === true && value.prompt === "" && previous.prompt !== "";
  const restoreResult =
    value.resultOmitted === true && value.result === null && previous.result !== null;
  if (!restorePrompt && !restoreResult) return value;
  const keepPromptOmitted = restorePrompt
    ? previous.promptOmitted === true
    : value.promptOmitted === true;
  const keepResultOmitted = restoreResult
    ? previous.resultOmitted === true
    : value.resultOmitted === true;
  const { promptOmitted: _p, resultOmitted: _r, ...rest } = value;
  return {
    ...rest,
    ...(restorePrompt ? { prompt: previous.prompt } : {}),
    ...(keepPromptOmitted ? { promptOmitted: true as const } : {}),
    ...(restoreResult ? { result: previous.result } : {}),
    ...(keepResultOmitted ? { resultOmitted: true as const } : {}),
  } as T;
}

function restoreTurnItemBodies(
  item: OrchestrationV2TurnItem,
  source: DedupedBodySource,
): OrchestrationV2TurnItem {
  switch (item.type) {
    case "user_message":
    case "assistant_message": {
      const text = item.textOmitted === true ? source.messageText(item.messageId) : undefined;
      if (text === undefined) return item;
      const { textOmitted: _omitted, ...rest } = item;
      return { ...rest, text };
    }
    case "checkpoint": {
      const files =
        item.filesOmitted === true ? source.checkpointFiles(item.checkpointId) : undefined;
      if (files === undefined) return item;
      if (files.length === 0 && (item.filesTotal?.count ?? 0) > 0) return item;
      if (item.filesTotal !== undefined && files.length < item.filesTotal.count) {
        return { ...item, files };
      }
      const { filesOmitted: _omitted, filesTotal: _total, ...rest } = item;
      return { ...rest, files };
    }
    case "subagent":
      return item.promptOmitted === true || item.resultOmitted === true
        ? restoreSubagentBodies(item, source.subagent(item.subagentId) as typeof item | undefined)
        : item;
    default:
      return item;
  }
}

function snapshotBodySource(projection: OrchestrationV2ThreadProjection): DedupedBodySource {
  let messages: Map<MessageId, string> | undefined;
  let checkpoints: Map<CheckpointId, OrchestrationV2Checkpoint["files"]> | undefined;
  let subagents: Map<NodeId, OrchestrationV2Subagent> | undefined;
  return {
    messageText: (id) =>
      (messages ??= new Map(projection.messages.map((m) => [m.id, m.text]))).get(id),
    checkpointFiles: (id) =>
      (checkpoints ??= new Map(projection.checkpoints.map((c) => [c.id, c.files]))).get(id),
    subagent: (id) => (subagents ??= new Map(projection.subagents.map((s) => [s.id, s]))).get(id),
  };
}

function isLocalTimelineRow(
  projection: Pick<OrchestrationV2ThreadProjection, "thread">,
  row: OrchestrationV2ProjectedTurnItem,
): boolean {
  return row.visibility === "local" || row.sourceThreadId === projection.thread.id;
}

export function boundedSnapshotProjection(snapshot: {
  readonly projection: OrchestrationV2ThreadProjection;
  readonly turnItemsOmitLocalVisible?: true | undefined;
}): OrchestrationV2ThreadProjection {
  let proj = snapshot.projection;
  if (snapshot.turnItemsOmitLocalVisible === true) {
    const local = proj.visibleTurnItems
      .filter((row) => isLocalTimelineRow(proj, row))
      .map((row) => row.item);
    if (local.length > 0) {
      proj = { ...proj, turnItems: [...local, ...proj.turnItems] };
    }
  }
  const source = snapshotBodySource(proj);
  const mapped = new Map<OrchestrationV2TurnItem, OrchestrationV2TurnItem>();
  let changed = false;
  const once = (item: OrchestrationV2TurnItem) => {
    let next = mapped.get(item);
    if (next === undefined) {
      next = restoreTurnItemBodies(item, source);
      mapped.set(item, next);
      changed ||= next !== item;
    }
    return next;
  };
  const visibleTurnItems = proj.visibleTurnItems.map((row) => {
    if (!isLocalTimelineRow(proj, row)) return row;
    const item = once(row.item);
    return item === row.item ? row : { ...row, item };
  });
  const turnItems = proj.turnItems.map(once);
  return changed ? { ...proj, visibleTurnItems, turnItems } : proj;
}

function upsertEntity<T extends { readonly id: unknown }>(
  items: ReadonlyArray<T>,
  item: T,
): ReadonlyArray<T> {
  const index = items.findIndex((c) => c.id === item.id);
  if (index === -1) return [...items, item];
  return replaceAt(items, index, item);
}

function reasoningPreviewMatches(preview: string, text: string): boolean {
  const collapse = (v: string) => v.replace(/\s+/gu, " ").trim();
  return collapse(text).startsWith(
    collapse(preview.endsWith("…") ? preview.slice(0, -1) : preview),
  );
}

function latestBodies(projection: OrchestrationV2ThreadProjection): DedupedBodySource {
  return {
    messageText: (id) => projection.messages.findLast((m) => m.id === id)?.text,
    checkpointFiles: (id) => projection.checkpoints.findLast((c) => c.id === id)?.files,
    subagent: (id) => projection.subagents.findLast((s) => s.id === id),
  };
}

function isHeldRun(run: Pick<OrchestrationV2Run, "status" | "startedAt">): boolean {
  return run.status === "queued" || (run.status === "cancelled" && run.startedAt == null);
}

function createTurnItemVisibility(input: {
  readonly runs: ReadonlyArray<OrchestrationV2Run>;
  readonly attempts: ReadonlyArray<OrchestrationV2RunAttempt>;
  readonly items: ReadonlyArray<OrchestrationV2TurnItem>;
}): (item: OrchestrationV2TurnItem) => boolean {
  const statuses = new Map<string, OrchestrationV2Run["status"]>();
  for (const run of input.runs) {
    if (run.status === "rolled_back" || isHeldRun(run)) statuses.set(run.id, run.status);
    else statuses.delete(run.id);
  }
  const supersededRoots = new Map<string, Set<string>>();
  for (const attempt of input.attempts) {
    if (attempt.status !== "superseded") continue;
    let roots = supersededRoots.get(attempt.runId);
    if (!roots) supersededRoots.set(attempt.runId, (roots = new Set()));
    roots.add(attempt.rootNodeId);
  }
  if (statuses.size === 0 && supersededRoots.size === 0) return () => true;
  const interruptRuns = new Set<string | null>();
  if (supersededRoots.size > 0) {
    for (const item of input.items) {
      if (item.type === "run_interrupt_request" && item.status !== "cancelled") {
        interruptRuns.add(item.runId);
      }
    }
  }
  return (item) => {
    const status = item.runId === null ? undefined : statuses.get(item.runId);
    if (status === "rolled_back") return false;
    if (
      (status === "queued" || status === "cancelled") &&
      item.type === "user_message" &&
      item.inputIntent === "queued_turn"
    ) {
      return false;
    }
    return !(
      item.type === "run_interrupt_result" &&
      item.runId !== null &&
      item.nodeId !== null &&
      supersededRoots.get(item.runId)?.has(item.nodeId) === true &&
      !interruptRuns.has(item.runId)
    );
  };
}

function renumberVisibleItems(
  rows: ReadonlyArray<OrchestrationV2ProjectedTurnItem>,
): ReadonlyArray<OrchestrationV2ProjectedTurnItem> {
  return rows.map((row, position) => (row.position === position ? row : { ...row, position }));
}

function activeVisibleTurnItems(
  projection: OrchestrationV2ThreadProjection,
): ReadonlyArray<OrchestrationV2ProjectedTurnItem> {
  const rows = projection.visibleTurnItems;
  const isVisible = createTurnItemVisibility({
    runs: projection.runs,
    attempts: projection.attempts,
    items: projection.turnItems,
  });
  let next: OrchestrationV2ProjectedTurnItem[] | null = null;
  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i]!;
    if (row.visibility === "local" && !isVisible(row.item)) {
      next ??= rows.slice(0, i);
      continue;
    }
    next?.push(row);
  }
  return next === null ? rows : renumberVisibleItems(next);
}

function removeVisibleItem(
  rows: ReadonlyArray<OrchestrationV2ProjectedTurnItem>,
  sourceItemId: TurnItemId,
): ReadonlyArray<OrchestrationV2ProjectedTurnItem> {
  const index = rows.findIndex((r) => r.sourceItemId === sourceItemId);
  if (index === -1) return rows;
  return renumberVisibleItems([...rows.slice(0, index), ...rows.slice(index + 1)]);
}

const UNFINISHED_RUN_STATUSES = new Set([
  "preparing",
  "queued",
  "starting",
  "running",
  "waiting",
  "compacting",
]);

function oldestLocalTurnOrdinal(
  rows: ReadonlyArray<OrchestrationV2ProjectedTurnItem>,
): number | null {
  let oldest: number | null = null;
  for (const row of rows) {
    if (row.visibility !== "local") continue;
    if (oldest === null || row.item.ordinal < oldest) oldest = row.item.ordinal;
  }
  return oldest;
}

function shouldDropMissingPartialTurnItem(
  projection: OrchestrationV2ThreadProjection,
  item: OrchestrationV2TurnItem,
  latestLocalTurnOrdinal: number | null | undefined,
): boolean {
  if (projection.visibleTurnItems.some((r) => r.sourceItemId === item.id)) return false;
  const belowWindow = () => {
    if (latestLocalTurnOrdinal != null && item.ordinal <= latestLocalTurnOrdinal) return true;
    const oldest = oldestLocalTurnOrdinal(projection.visibleTurnItems);
    return oldest !== null && item.ordinal < oldest;
  };
  if (item.runId === null) return belowWindow();
  if (projection.runs.some((r) => r.id === item.runId && UNFINISHED_RUN_STATUSES.has(r.status))) {
    return false;
  }
  if (
    projection.visibleTurnItems.some(
      (r) =>
        r.visibility === "local" && r.item.runId === item.runId && r.item.ordinal <= item.ordinal,
    )
  ) {
    return false;
  }
  return belowWindow();
}

function upsertVisibleTurnItem(
  projection: OrchestrationV2ThreadProjection,
  item: OrchestrationV2TurnItem,
  partialTimeline: boolean,
  latestLocalTurnOrdinal: number | null | undefined,
): ReadonlyArray<OrchestrationV2ProjectedTurnItem> {
  const rows = projection.visibleTurnItems;
  let index = rows.length - 1;
  let canAppend = true;
  while (index >= 0) {
    const row = rows[index]!;
    if (row.sourceItemId === item.id) break;
    if (
      row.position !== index ||
      (row.visibility === "local" && row.item.ordinal >= item.ordinal)
    ) {
      canAppend = false;
    }
    index -= 1;
  }
  const next: OrchestrationV2ProjectedTurnItem = {
    position: 0,
    visibility: "local",
    sourceThreadId: item.threadId,
    sourceItemId: item.id,
    item,
  };
  const previous = index === -1 ? undefined : rows[index]!;
  if (
    previous !== undefined &&
    previous.visibility === next.visibility &&
    previous.sourceThreadId === next.sourceThreadId
  ) {
    if (previous.item === item) return rows;
    if (previous.item.ordinal === item.ordinal) {
      return replaceAt(rows, index, { ...next, position: previous.position });
    }
  }
  if (
    index === -1 &&
    partialTimeline &&
    shouldDropMissingPartialTurnItem(projection, item, latestLocalTurnOrdinal)
  ) {
    return rows;
  }
  if (index === -1 && canAppend) return [...rows, { ...next, position: rows.length }];
  let insertion = rows.length;
  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i]!;
    if (
      i !== index &&
      row.visibility === "local" &&
      (row.item.ordinal > item.ordinal ||
        (row.item.ordinal === item.ordinal &&
          String(row.item.id).localeCompare(String(item.id)) > 0))
    ) {
      insertion = i;
      break;
    }
  }
  const updated: OrchestrationV2ProjectedTurnItem[] = [];
  for (let s = 0; s < rows.length; s += 1) {
    if (s === insertion) updated.push(next);
    if (s !== index) updated.push(rows[s]!);
  }
  if (insertion === rows.length) updated.push(next);
  return renumberVisibleItems(updated);
}

function restoreQueuedUserItems(
  projection: OrchestrationV2ThreadProjection,
  runId?: string,
): ReadonlyArray<OrchestrationV2ProjectedTurnItem> {
  const isVisible = createTurnItemVisibility({
    runs: projection.runs,
    attempts: projection.attempts,
    items: projection.turnItems,
  });
  let visibleTurnItems = projection.visibleTurnItems;
  for (const item of projection.turnItems) {
    if (
      (runId !== undefined && item.runId !== runId) ||
      item.type !== "user_message" ||
      item.inputIntent !== "queued_turn"
    ) {
      continue;
    }
    if (!isVisible(item)) continue;
    visibleTurnItems = upsertVisibleTurnItem(
      { ...projection, visibleTurnItems },
      item,
      false,
      null,
    );
  }
  return visibleTurnItems;
}

function withPreviousProviderTurnUsage(
  turns: ReadonlyArray<OrchestrationV2ProviderTurn>,
  next: OrchestrationV2ProviderTurn,
): OrchestrationV2ProviderTurn {
  if (next.tokenUsage !== undefined) return next;
  if (
    next.nativeTurnRef?.driver === "opencode" &&
    next.completedAt !== null &&
    next.turnTokenUsage !== undefined
  ) {
    return next;
  }
  const tokenUsage = turns.find((t) => t.id === next.id)?.tokenUsage;
  return tokenUsage === undefined ? next : { ...next, tokenUsage };
}

function isQueuedProviderThreadPlaceholder(pt: OrchestrationV2ProviderThread): boolean {
  return (
    pt.status === "not_loaded" &&
    pt.firstRunOrdinal === null &&
    pt.nativeThreadRef === null &&
    pt.providerSessionId === null
  );
}

const THREAD_REPLACE_EVENTS = new Set([
  "thread.created",
  "thread.archived",
  "thread.unarchived",
  "thread.deleted",
  "thread.settled",
  "thread.unsettled",
  "thread.snoozed",
  "thread.unsnoozed",
  "thread.auto-settle-set",
  "thread.pinned",
  "thread.unpinned",
  "thread.pin-reordered",
  "thread.metadata-updated",
  "thread.runtime-mode-updated",
  "thread.interaction-mode-updated",
  "thread.model-selection-updated",
  "thread.provider-switched",
  "thread.guest-share-updated",
]);

const THREAD_SILENT_EVENTS = new Set([
  "thread.visited",
  "thread.tags-updated",
  "thread.tool-overrides-updated",
  "thread.marked-unread",
]);

const SIMPLE_UPSERT_FIELD: Readonly<Record<string, keyof OrchestrationV2ThreadProjection>> = {
  "node.updated": "nodes",
  "runtime-request.updated": "runtimeRequests",
  "message.updated": "messages",
  "plan.updated": "plans",
  "checkpoint-scope.created": "checkpointScopes",
  "checkpoint.captured": "checkpoints",
  "context-handoff.updated": "contextHandoffs",
  "context-transfer.created": "contextTransfers",
  "context-transfer.updated": "contextTransfers",
};

export function applyOrchestrationV2ProjectionEvent(
  projection: OrchestrationV2ThreadProjection | null,
  event: OrchestrationV2DomainEvent,
  options?: { readonly partialTimeline?: boolean; readonly latestLocalTurnOrdinal?: number | null },
): OrchestrationV2ThreadProjection | null {
  if (projection === null || event.threadId !== projection.thread.id) return projection;

  const partialTimeline = options?.partialTimeline === true;
  const latestLocalTurnOrdinal = options?.latestLocalTurnOrdinal;
  const base = event.cleanup === true ? projection : { ...projection, updatedAt: event.occurredAt };

  if (THREAD_REPLACE_EVENTS.has(event.type)) {
    return {
      ...base,
      thread: (event as { readonly payload: OrchestrationV2ThreadProjection["thread"] }).payload,
    };
  }
  if (THREAD_SILENT_EVENTS.has(event.type)) {
    return {
      ...projection,
      thread: (event as { readonly payload: OrchestrationV2ThreadProjection["thread"] }).payload,
    };
  }
  const simpleField = SIMPLE_UPSERT_FIELD[event.type];
  if (simpleField) {
    const cur = base[simpleField] as ReadonlyArray<{ readonly id: unknown }>;
    const payload = (event as { readonly payload: { readonly id: unknown } }).payload;
    return { ...base, [simpleField]: upsertEntity(cur, payload) };
  }

  switch (event.type) {
    case "thread.active-reordered":
    case "thread.pull-request-synced":
    case "thread.issue-synced":
      return { ...base, thread: event.payload, updatedAt: event.payload.updatedAt };
    case "thread.visit-recorded":
      return {
        ...projection,
        thread: {
          ...projection.thread,
          lastVisitedAt: event.payload.lastVisitedAt,
          ...(event.payload.opens === undefined ? {} : { opens: event.payload.opens }),
        },
      };
    case "run.created":
    case "run.updated": {
      const known = base.runs.find((r) => r.id === event.payload.id);
      const run =
        event.payload.output === undefined && known?.output !== undefined
          ? { ...event.payload, output: known.output }
          : event.payload;
      const next = { ...base, runs: upsertEntity(base.runs, run) };
      const visible = { ...next, visibleTurnItems: activeVisibleTurnItems(next) };
      return known?.status === "queued" && event.payload.status !== "queued"
        ? { ...visible, visibleTurnItems: restoreQueuedUserItems(visible, event.payload.id) }
        : visible;
    }
    case "run.background-work-cancelled":
      return {
        ...base,
        runs: base.runs.map((r) =>
          r.id === event.payload.runId
            ? { ...r, restartCancelledBackgroundWork: event.payload.restartCancelledBackgroundWork }
            : r,
        ),
      };
    case "run.output-submitted":
      return {
        ...base,
        runs: base.runs.map((r) =>
          r.id === event.payload.runId ? { ...r, output: event.payload.output } : r,
        ),
      };
    case "run-attempt.created":
    case "run-attempt.updated": {
      const next = { ...base, attempts: upsertEntity(base.attempts, event.payload) };
      return { ...next, visibleTurnItems: activeVisibleTurnItems(next) };
    }
    case "subagent.updated":
      return {
        ...base,
        subagents: upsertEntity(
          base.subagents,
          restoreSubagentBodies(
            event.payload,
            base.subagents.find((s) => s.id === event.payload.id),
          ),
        ),
      };
    case "provider-session.attached":
    case "provider-session.updated":
      return {
        ...projection,
        providerSessions: upsertEntity(projection.providerSessions, event.payload),
      };
    case "provider-session.detached":
      return {
        ...projection,
        providerSessions: projection.providerSessions.filter(
          (s) => s.id !== event.payload.providerSessionId,
        ),
      };
    case "provider-thread.updated":
      return {
        ...base,
        thread:
          event.payload.appThreadId === base.thread.id &&
          !isQueuedProviderThreadPlaceholder(event.payload)
            ? { ...base.thread, activeProviderThreadId: event.payload.id }
            : base.thread,
        providerThreads: upsertEntity(base.providerThreads, event.payload),
      };
    case "provider-turn.updated":
      return {
        ...base,
        providerTurns: upsertEntity(
          base.providerTurns,
          withPreviousProviderTurnUsage(base.providerTurns, event.payload),
        ),
      };
    case "turn-item.updated": {
      let payload: OrchestrationV2TurnItem = restoreTurnItemBodies(
        event.payload,
        latestBodies(projection),
      );
      let itemIndex = projection.turnItems.length - 1;
      while (itemIndex >= 0 && projection.turnItems[itemIndex]!.id !== payload.id) {
        itemIndex -= 1;
      }
      const previous = itemIndex === -1 ? undefined : projection.turnItems[itemIndex];
      if (previous?.deferredWork !== undefined)
        payload = { ...payload, deferredWork: previous.deferredWork };
      if (
        payload.type === "reasoning" &&
        payload.textOmitted === true &&
        previous?.type === "reasoning" &&
        previous.textOmitted !== true &&
        previous.text.length > payload.text.length &&
        reasoningPreviewMatches(payload.text, previous.text)
      ) {
        payload = { ...payload, text: previous.text };
      }
      if (
        partialTimeline &&
        itemIndex === -1 &&
        shouldDropMissingPartialTurnItem(projection, payload, latestLocalTurnOrdinal)
      ) {
        return projection;
      }
      const turnItems =
        itemIndex === -1
          ? [...projection.turnItems, payload]
          : replaceAt(projection.turnItems, itemIndex, payload);
      const next = { ...base, turnItems };
      const visible =
        payload.type === "run_interrupt_request" || previous?.type === "run_interrupt_request"
          ? { ...next, visibleTurnItems: activeVisibleTurnItems(next) }
          : next;
      const isVisible = createTurnItemVisibility({
        runs: next.runs,
        attempts: next.attempts,
        items: next.turnItems,
      });
      return {
        ...next,
        visibleTurnItems: isVisible(payload)
          ? upsertVisibleTurnItem(visible, payload, partialTimeline, latestLocalTurnOrdinal)
          : removeVisibleItem(visible.visibleTurnItems, payload.id),
      };
    }
    default:
      return base;
  }
}

function applyTurnItemTextDelta(
  projection: OrchestrationV2ThreadProjection,
  input: {
    readonly id: TurnItemId;
    readonly expectedType: "any" | "assistant_message" | "proposed_plan";
    readonly expectedRecordId?: MessageId | PlanId;
    readonly offset: number;
    readonly chunk: string;
    readonly occurredAt: IsoDateTime;
    readonly updatedAt: IsoDateTime;
    readonly done?: true;
  },
  options?: { readonly partialTimeline?: boolean; readonly latestLocalTurnOrdinal?: number | null },
): OrchestrationV2ThreadProjection | null {
  let itemIndex = projection.turnItems.length - 1;
  while (itemIndex >= 0 && projection.turnItems[itemIndex]!.id !== input.id) {
    itemIndex -= 1;
  }
  if (itemIndex === -1) return null;
  const existing = projection.turnItems[itemIndex]!;
  if (
    existing.type !== "assistant_message" &&
    existing.type !== "reasoning" &&
    existing.type !== "proposed_plan"
  ) {
    return null;
  }
  if (input.expectedType !== "any" && existing.type !== input.expectedType) return null;
  if (
    input.expectedType === "assistant_message" &&
    existing.type === "assistant_message" &&
    existing.messageId !== input.expectedRecordId
  ) {
    return null;
  }
  if (
    input.expectedType === "proposed_plan" &&
    existing.type === "proposed_plan" &&
    existing.planId !== input.expectedRecordId
  ) {
    return null;
  }
  if (!existing.streaming || existing.status !== "running") return null;

  const previousText = existing.type === "proposed_plan" ? existing.markdown : existing.text;
  if (previousText.length !== input.offset) return null;

  const nextText = `${previousText}${input.chunk}`;
  const nextStatus = input.done === true ? ("completed" as const) : existing.status;
  const nextStreaming = input.done === true ? false : existing.streaming;
  const nextCompletedAt = input.done === true ? input.updatedAt : existing.completedAt;
  const nextItem: OrchestrationV2TurnItem =
    existing.type === "proposed_plan"
      ? {
          ...existing,
          status: nextStatus,
          streaming: nextStreaming,
          completedAt: nextCompletedAt,
          markdown: nextText,
          updatedAt: input.updatedAt,
        }
      : {
          ...existing,
          status: nextStatus,
          streaming: nextStreaming,
          completedAt: nextCompletedAt,
          text: nextText,
          updatedAt: input.updatedAt,
        };

  const turnItems = replaceAt(projection.turnItems, itemIndex, nextItem);
  const next = { ...projection, updatedAt: input.occurredAt, turnItems };
  const rows = projection.visibleTurnItems;
  for (let i = rows.length - 1; i >= 0; i -= 1) {
    const row = rows[i]!;
    if (row.sourceItemId === nextItem.id) {
      if (
        row.visibility === "local" &&
        row.sourceThreadId === nextItem.threadId &&
        row.item.ordinal === nextItem.ordinal
      ) {
        return { ...next, visibleTurnItems: replaceAt(rows, i, { ...row, item: nextItem }) };
      }
      break;
    }
  }
  const isVisible = createTurnItemVisibility({
    runs: next.runs,
    attempts: next.attempts,
    items: next.turnItems,
  });
  return {
    ...next,
    visibleTurnItems: isVisible(nextItem)
      ? upsertVisibleTurnItem(
          next,
          nextItem,
          options?.partialTimeline === true,
          options?.latestLocalTurnOrdinal,
        )
      : removeVisibleItem(next.visibleTurnItems, nextItem.id),
  };
}

export function applyOrchestrationV2ThreadTextDelta(
  projection: OrchestrationV2ThreadProjection | null,
  delta: OrchestrationV2ThreadTextDelta,
  options?: { readonly partialTimeline?: boolean; readonly latestLocalTurnOrdinal?: number | null },
): OrchestrationV2ThreadProjection | null {
  if (projection === null) return null;
  switch (delta.target) {
    case "message": {
      let idx = projection.messages.length - 1;
      while (idx >= 0 && projection.messages[idx]!.id !== delta.id) idx -= 1;
      if (idx === -1) return null;
      const existing = projection.messages[idx]!;
      if (!existing.streaming || existing.text.length !== delta.offset) return null;
      const updatedAt = delta.updatedAt ?? delta.occurredAt;
      const nextMsg = {
        ...existing,
        text: `${existing.text}${delta.chunk}`,
        updatedAt,
        streaming: delta.done === true ? false : existing.streaming,
      };
      const nextProj: OrchestrationV2ThreadProjection = {
        ...projection,
        updatedAt: delta.occurredAt,
        messages: replaceAt(projection.messages, idx, nextMsg),
      };
      if (delta.mirrorItemId === undefined) return nextProj;
      return applyTurnItemTextDelta(
        nextProj,
        {
          id: delta.mirrorItemId,
          expectedType: "assistant_message",
          expectedRecordId: delta.id,
          offset: delta.offset,
          chunk: delta.chunk,
          occurredAt: delta.occurredAt,
          updatedAt: delta.mirrorUpdatedAt ?? updatedAt,
          ...(delta.done === true ? { done: true as const } : {}),
        },
        options,
      );
    }
    case "turn-item":
      return applyTurnItemTextDelta(
        projection,
        {
          id: delta.id,
          expectedType: "any",
          offset: delta.offset,
          chunk: delta.chunk,
          occurredAt: delta.occurredAt,
          updatedAt: delta.updatedAt ?? delta.occurredAt,
          ...(delta.done === true ? { done: true as const } : {}),
        },
        options,
      );
    case "plan": {
      let idx = projection.plans.length - 1;
      while (idx >= 0 && projection.plans[idx]!.id !== delta.id) idx -= 1;
      if (idx === -1) return null;
      const existing = projection.plans[idx]!;
      if (
        existing.kind !== "proposed_plan" ||
        (existing.status !== "draft" && existing.status !== "active") ||
        existing.markdown.length !== delta.offset
      ) {
        return null;
      }
      const nextPlan = { ...existing, markdown: `${existing.markdown}${delta.chunk}` };
      const nextProj: OrchestrationV2ThreadProjection = {
        ...projection,
        updatedAt: delta.occurredAt,
        plans: replaceAt(projection.plans, idx, nextPlan),
      };
      if (delta.mirrorItemId === undefined) return nextProj;
      return applyTurnItemTextDelta(
        nextProj,
        {
          id: delta.mirrorItemId,
          expectedType: "proposed_plan",
          expectedRecordId: delta.id,
          offset: delta.offset,
          chunk: delta.chunk,
          occurredAt: delta.occurredAt,
          updatedAt: delta.mirrorUpdatedAt ?? delta.occurredAt,
        },
        options,
      );
    }
  }
}

export function applyThreadStreamItem(
  state: ThreadStreamState,
  item: OrchestrationV2ThreadStreamItem,
): ThreadStreamState {
  if (item.kind === "snapshot") {
    return {
      projection: boundedSnapshotProjection(item),
      sequence: item.snapshotSequence,
      partial:
        item.hasMoreHistory === true || (item.historyCursor ?? null) !== null
          ? { latestLocalTurnOrdinal: item.latestLocalTurnOrdinal ?? null }
          : null,
      historyCursor: item.hasMoreHistory === true ? (item.historyCursor ?? null) : null,
    };
  }
  if (item.kind === "synchronized" || item.sequence <= state.sequence) return state;
  if (item.kind === "unknown-event") return { ...state, sequence: item.sequence };
  if (item.kind === "text-delta") {
    const projection = applyOrchestrationV2ThreadTextDelta(
      state.projection,
      item,
      state.partial === null ? undefined : { partialTimeline: true, ...state.partial },
    );
    if (projection === null) return state;
    return { ...state, projection, sequence: item.sequence };
  }
  const projection =
    applyOrchestrationV2ProjectionEvent(
      state.projection,
      item.event,
      state.partial === null ? undefined : { partialTimeline: true, ...state.partial },
    ) ?? state.projection;
  const turnItem = item.event.type === "turn-item.updated" ? item.event.payload : null;
  const watermark = state.partial?.latestLocalTurnOrdinal ?? null;
  return {
    ...state,
    projection,
    sequence: item.sequence,
    partial:
      state.partial !== null &&
      turnItem !== null &&
      (watermark === null || turnItem.ordinal > watermark)
        ? { latestLocalTurnOrdinal: turnItem.ordinal }
        : state.partial,
  };
}

export function prependThreadHistory(
  state: ThreadStreamState,
  history: Pick<OrchestrationV2ThreadHistoryPage, "items" | "subagents" | "messages">,
  nextCursor: string | null,
): ThreadStreamState {
  if (state.projection === null) return state;
  const proj = state.projection;
  const existingVisibleIds = new Set(proj.visibleTurnItems.map((r) => r.sourceItemId));
  const newRows = history.items.filter((r) => !existingVisibleIds.has(r.sourceItemId));
  return {
    ...state,
    projection: {
      ...proj,
      visibleTurnItems: renumberVisibleItems([...newRows, ...proj.visibleTurnItems]),
      turnItems: prependUnique(
        proj.turnItems,
        newRows.map((r) => r.item),
      ),
      subagents: prependUnique(proj.subagents, history.subagents),
      messages: prependUnique(proj.messages, history.messages),
    },
    historyCursor: nextCursor,
    partial: nextCursor === null ? null : state.partial,
  };
}

export function applyThreadHistoryPage(
  state: ThreadStreamState,
  cursor: string,
  page: OrchestrationV2ThreadHistoryPage,
): ThreadStreamState {
  if (state.historyCursor !== cursor) return state;
  return prependThreadHistory(state, page, page.hasMoreHistory ? page.nextCursor : null);
}

/**
 * Expands a single deferred-work fold (`item.deferredWork.cursor === cursor`) by splicing the
 * fetched items into `visibleTurnItems` in ordinal order and dropping/clearing the fold marker.
 */
export function mergeDeferredHistoryPage(
  state: ThreadStreamState,
  cursor: string,
  page: OrchestrationV2ThreadHistoryPage,
): ThreadStreamState {
  if (state.projection === null) return state;
  const proj = state.projection;
  const incomingById = new Map(page.items.map((r) => [r.sourceItemId, r]));
  const kept: OrchestrationV2ProjectedTurnItem[] = [];
  const seenIds = new Set<string>();
  const updatedTurnItemsById = new Map<TurnItemId, OrchestrationV2TurnItem>();

  for (const row of proj.visibleTurnItems) {
    if (row.item.deferredWork?.cursor === cursor) {
      const replacement = incomingById.get(row.sourceItemId);
      if (replacement) {
        kept.push(replacement);
        seenIds.add(replacement.sourceItemId);
        updatedTurnItemsById.set(replacement.item.id, replacement.item);
        incomingById.delete(row.sourceItemId);
      } else {
        // Clear deferredWork marker on the anchor row if the server returned sibling items instead
        const { deferredWork: _dw, ...restItem } = row.item;
        const cleared = restItem as OrchestrationV2TurnItem;
        kept.push({ ...row, item: cleared });
        seenIds.add(row.sourceItemId);
        updatedTurnItemsById.set(cleared.id, cleared);
      }
      continue;
    }
    kept.push(row);
    seenIds.add(row.sourceItemId);
  }

  for (const row of incomingById.values()) {
    if (!seenIds.has(row.sourceItemId)) {
      kept.push(row);
      seenIds.add(row.sourceItemId);
    }
  }

  kept.sort((a, b) => {
    const aInherited = a.visibility === "inherited" ? 0 : 1;
    const bInherited = b.visibility === "inherited" ? 0 : 1;
    if (aInherited !== bInherited) return aInherited - bInherited;
    return a.item.ordinal - b.item.ordinal || a.position - b.position;
  });

  const incomingItemsById = new Map(page.items.map((r) => [r.item.id, r.item]));
  const existingTurnItems = proj.turnItems.map((item) => {
    const replaced = updatedTurnItemsById.get(item.id) ?? incomingItemsById.get(item.id);
    if (replaced) return replaced;
    if (item.deferredWork?.cursor === cursor) {
      const { deferredWork: _dw, ...restItem } = item;
      return restItem as OrchestrationV2TurnItem;
    }
    return item;
  });
  const newItems = page.items.map((r) => r.item);
  return {
    ...state,
    projection: {
      ...proj,
      visibleTurnItems: renumberVisibleItems(kept),
      turnItems: prependUnique(existingTurnItems, newItems),
      subagents: prependUnique(proj.subagents, page.subagents),
      messages: prependUnique(proj.messages, page.messages),
    },
  };
}

// ---------------------------------------------------------------------------
// Workflow runs reducer
// ---------------------------------------------------------------------------

const byText = (left: string, right: string) => (left === right ? 0 : left < right ? -1 : 1);

const workflowQuestionKey = (q: { readonly runId: string; readonly name: string }) =>
  JSON.stringify([q.runId, q.name]);

function mergedByKey<A>(
  held: ReadonlyArray<A>,
  changed: ReadonlyArray<A>,
  gone: ReadonlyArray<string>,
  key: (entry: A) => string,
): Array<A> {
  const fresh = new Map(changed.map((entry) => [key(entry), entry]));
  const left = new Set(gone);
  const kept = held.flatMap((entry) => {
    const id = key(entry);
    if (left.has(id)) return [];
    const next = fresh.get(id);
    fresh.delete(id);
    return [next ?? entry];
  });
  return [...fresh.values(), ...kept];
}

export function applyWorkflowRunsUpdate(
  snapshot: WorkflowRunsSnapshot | undefined,
  update: WorkflowRunsUpdate,
): WorkflowRunsSnapshot {
  if (!("_tag" in update)) return update;
  const { unlisted: _, ...base } = snapshot ?? { workflows: [], runs: [], questions: [] };
  const runs = mergedByKey(base.runs, update.runs, update.removed, (r) => r.runId).sort((a, b) =>
    a.startedAt === b.startedAt ? 0 : a.startedAt < b.startedAt ? 1 : -1,
  );
  const questions = mergedByKey(
    base.questions,
    update.questions,
    update.closed.map(workflowQuestionKey),
    workflowQuestionKey,
  ).sort(
    (a, b) => byText(a.askedAt, b.askedAt) || byText(a.runId, b.runId) || byText(a.name, b.name),
  );
  return {
    ...base,
    runs,
    questions,
    ...(update.unlisted === undefined ? {} : { unlisted: update.unlisted }),
  };
}

// ---------------------------------------------------------------------------
// Server config stream reducer
// ---------------------------------------------------------------------------

export function applyServerConfigEvent(
  current: ServerConfig | null,
  event: ServerConfigStreamEvent,
): ServerConfig | null {
  switch (event.type) {
    case "snapshot": {
      const next = (event as { readonly config: ServerConfig }).config;
      return {
        ...next,
        ...(next.usageLimitSources === undefined && current?.usageLimitSources !== undefined
          ? { usageLimitSources: current.usageLimitSources }
          : {}),
      };
    }
    case "providerStatuses":
      if (!current) return null;
      return {
        ...current,
        providers: (
          event as { readonly payload: { readonly providers: ServerConfig["providers"] } }
        ).payload.providers,
      };
    case "settingsUpdated":
      if (!current) return null;
      return {
        ...current,
        settings: (event as { readonly payload: { readonly settings: Record<string, unknown> } })
          .payload.settings,
      };
    case "usageLimitSourcesUpdated":
      if (!current) return null;
      return {
        ...current,
        usageLimitSources: (
          event as { readonly payload: { readonly sources: ServerConfig["usageLimitSources"] } }
        ).payload.sources,
      };
    default:
      return current;
  }
}
