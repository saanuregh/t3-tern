/** @jsxImportSource @stencil-hq/tern */
import { node, type ActionEvent, type JSX } from "@stencil-hq/tern";
import {
  toEpochMs,
  type OrchestrationV2RemoteTaskChild,
  type OrchestrationV2Subagent,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2ThreadShell,
  type ThreadId,
} from "../../t3/contracts.ts";
import { formatSubagentDisplayTitle } from "../../t3/helpers.ts";
import { withTspProps } from "../tern/tspProps.ts";

function mapSubagentTrayStatus(status: OrchestrationV2Subagent["status"]): string {
  switch (status) {
    case "pending":
      return "queued";
    case "running":
    case "waiting":
      return "running";
    case "failed":
      return "failed";
    case "cancelled":
    case "interrupted":
      return "stopped";
    default:
      return "done";
  }
}

export type SubagentFilterTab = "all" | "active" | "failed";

export interface FormattedSubagentRow {
  readonly id: string;
  readonly subagent: OrchestrationV2Subagent;
  readonly title: string;
  readonly preview: string | null;
  readonly status: OrchestrationV2Subagent["status"];
  readonly isActive: boolean;
  readonly isFailed: boolean;
  readonly childThreadId: ThreadId | null;
  readonly remoteChild: OrchestrationV2RemoteTaskChild | null;
  readonly startedMs: number | null;
  readonly elapsedMs: number | null;
}

function cleanSubagentMarkdownLine(raw: string): string {
  return raw
    .replace(/^#+\s*/, "")
    .replace(/\[([^\]]+)\]\([^)\s]*(?:\)|$)/g, "$1")
    .replace(/[`*_~]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function extractSubagentTitle(
  prompt: string,
  fallbackLabel: string,
  childTitle?: string | null,
): string {
  const explicit = childTitle?.trim();
  if (explicit && explicit.length > 0 && explicit.toLowerCase() !== "new thread") {
    return formatSubagentDisplayTitle(explicit);
  }
  const lines = prompt
    .split(/\r?\n/)
    .map((l) => cleanSubagentMarkdownLine(l))
    .filter((l) => l.length > 0);
  const meaningful =
    lines.find((l) => !/^(?:task|goal|context|instructions|prompt|overview):?$/i.test(l)) ??
    lines[0];
  if (!meaningful) return fallbackLabel;
  const formatted = formatSubagentDisplayTitle(meaningful);
  return formatted.length > 72 ? `${formatted.slice(0, 71)}…` : formatted;
}

const ACTIVE_STATUSES: ReadonlySet<string> = new Set(["pending", "running", "waiting"]);

function sortSubagents(subagents: readonly OrchestrationV2Subagent[]): OrchestrationV2Subagent[] {
  const rank = (status: OrchestrationV2Subagent["status"]): number => {
    if (ACTIVE_STATUSES.has(status)) return 0;
    if (status === "failed") return 1;
    if (status === "completed") return 2;
    return 3;
  };
  return [...subagents].sort(
    (a, b) =>
      rank(a.status) - rank(b.status) ||
      (toEpochMs(b.startedAt) ?? 0) - (toEpochMs(a.startedAt) ?? 0),
  );
}

/** The subagents sheet's rows, in the order it draws them; its keys must walk the same list. */
export function listSheetSubagents(
  subagents: readonly OrchestrationV2Subagent[],
  filter: SubagentFilterTab,
): OrchestrationV2Subagent[] {
  return sortSubagents(subagents).filter(
    ({ status }) =>
      filter === "all" || (filter === "active" ? ACTIVE_STATUSES.has(status) : status === "failed"),
  );
}

/** Node path of a row in the sheet, for scrolling to it. */
export function subagentRowNodeId(id: string): string {
  return `layer.subagents_sheet.ag_body.ag_scroll.ag_list.ag_${id}`;
}

export function formatSubagentRows(
  subagents: readonly OrchestrationV2Subagent[],
  childShellsById?: ReadonlyMap<ThreadId, Pick<OrchestrationV2ThreadShell, "title">>,
  nowMs = Date.now(),
): FormattedSubagentRow[] {
  return sortSubagents(subagents).map((sub) => {
    const childShell = sub.childThreadId ? childShellsById?.get(sub.childThreadId) : undefined;
    const remoteChild = sub.remoteChild ?? null;
    const title = extractSubagentTitle(
      sub.prompt,
      sub.origin === "app_owned" ? "Subagent" : sub.driver,
      childShell?.title ?? remoteChild?.title ?? sub.title,
    );
    const rawPreview = sub.result?.trim() || sub.prompt.trim();
    const previewLine = rawPreview
      .split(/\r?\n/)
      .map((l) => cleanSubagentMarkdownLine(l))
      .find((l) => l.length > 0 && l !== title);
    const preview = previewLine
      ? previewLine.length > 96
        ? `${previewLine.slice(0, 95)}…`
        : previewLine
      : null;
    const startedMs = toEpochMs(sub.startedAt);
    const completedMs = toEpochMs(sub.completedAt);
    const isActive = ACTIVE_STATUSES.has(sub.status);
    const isFailed = sub.status === "failed";
    const elapsedMs = startedMs !== null ? Math.max(0, (completedMs ?? nowMs) - startedMs) : null;
    return {
      id: sub.id,
      subagent: sub,
      title,
      preview,
      status: sub.status,
      isActive,
      isFailed,
      childThreadId: sub.childThreadId,
      remoteChild,
      startedMs,
      elapsedMs,
    };
  });
}

/** Rows in the order Tern's tray shows them; the timeline must list its lanes in the same order. */
function formatTrayRows(
  subagents: readonly OrchestrationV2Subagent[],
  childShellsById?: ReadonlyMap<ThreadId, Pick<OrchestrationV2ThreadShell, "title">>,
): FormattedSubagentRow[] {
  // Sort Error -> Active -> Done -> Cancelled (matches Tern `view/tray.rs`)
  const rank = (r: FormattedSubagentRow) =>
    r.isFailed ? 0 : r.isActive ? 1 : r.status === "completed" ? 2 : 3;
  return formatSubagentRows(subagents, childShellsById).sort((a, b) => rank(a) - rank(b));
}

function trayRowName(row: FormattedSubagentRow): string {
  return row.remoteChild ? `${row.title} · ${row.remoteChild.label}` : row.title;
}

export function renderMinimalSubagentStrip(input: {
  readonly projection: OrchestrationV2ThreadProjection | null;
  readonly childShellsById?: ReadonlyMap<ThreadId, Pick<OrchestrationV2ThreadShell, "title">>;
  readonly forceQuiet?: boolean;
  readonly onOpenSheet: () => void;
  readonly onOpenChildThread: (childThreadId: ThreadId) => void;
  readonly onOpenRemoteChild?: (remote: OrchestrationV2RemoteTaskChild) => void;
  readonly onStopChildThread?: (childThreadId: ThreadId) => void;
}): JSX.Element | null {
  const subagents = input.projection?.subagents ?? [];
  if (subagents.length === 0) return null;

  const sorted = formatTrayRows(subagents, input.childShellsById);
  const activeRows = sorted.filter((r) => r.isActive);
  const failedCount = sorted.filter((r) => r.isFailed).length;
  const total = sorted.length;
  const quiet = input.forceQuiet === true || (activeRows.length === 0 && failedCount === 0);
  const rowById = new Map(sorted.map((r) => [r.id, r]));
  const rowByName = new Map(sorted.map((r) => [r.title, r]));

  const openRow = (row: FormattedSubagentRow) => {
    if (row.childThreadId) {
      input.onOpenChildThread(row.childThreadId);
    } else if (row.remoteChild && input.onOpenRemoteChild) {
      input.onOpenRemoteChild(row.remoteChild);
    } else {
      input.onOpenSheet();
    }
  };

  const summaryLabel =
    total === 1
      ? "1 agent"
      : activeRows.length > 1
        ? `${activeRows.length} working · ${total} agents`
        : `${total} agents`;

  return withTspProps(
    <col
      key="tray"
      role="omp.tray"
      onAction={{
        "agents.open": () => input.onOpenSheet(),
        "tray.open": (ev) => {
          const val = typeof ev.value === "string" ? ev.value : "";
          const picked = rowById.get(val) ?? rowByName.get(val);
          if (picked) openRow(picked);
          else input.onOpenSheet();
        },
      }}
    >
      {sorted.slice(0, 6).map((row) => {
        const trayStatus = row.isActive
          ? "running"
          : row.isFailed
            ? "failed"
            : row.status === "completed"
              ? "done"
              : "stopped";
        const trayTone = row.isActive
          ? "accent"
          : row.isFailed
            ? "error"
            : row.status === "completed"
              ? "success"
              : "warning";
        const displayName = trayRowName(row);
        const doingLine =
          row.preview ?? (row.isActive ? "Working…" : row.isFailed ? "Failed" : "Completed");
        const modelLabel = row.subagent.model?.trim() || null;
        return withTspProps(
          <col
            key={`tc_${row.id}`}
            role="omp.tray.card"
            tone={trayTone}
            aria={`${displayName} (${trayStatus}, ${summaryLabel}${failedCount > 0 ? `, ${failedCount} failed` : ""})`}
            title={
              row.childThreadId
                ? `Open agent: ${row.title}`
                : row.remoteChild
                  ? `Open remote agent on ${row.remoteChild.label}: ${row.title}`
                  : `Inspect agents (${total})`
            }
            onClick={() => openRow(row)}
          >
            <row key="head" role="omp.tray.head" gap="xs" align="center">
              <text key="name" role="omp.tray.name" grow={1} wrap="none" truncate="end">
                {displayName}
              </text>
              {row.elapsedMs !== null ? (
                <elapsed
                  key="time"
                  role="omp.tray.time"
                  format="short"
                  age={row.isActive ? row.elapsedMs : undefined}
                  stopped={!row.isActive ? row.elapsedMs : undefined}
                />
              ) : null}
            </row>
            {doingLine ? (
              <text key="doing" role="omp.tray.doing" tone="muted" wrap="none" truncate="end">
                {doingLine}
              </text>
            ) : null}
            {modelLabel ? (
              <row key="meta" role="omp.tray.meta" gap="xs" align="center">
                <text key="model" role="omp.tray.model" tone="muted" wrap="none" truncate="end">
                  {modelLabel}
                </text>
              </row>
            ) : null}
          </col>,
          { item: "agent", ref: row.id, status: trayStatus, look: false },
        );
      })}
    </col>,
    { quiet, hub: true, readonly: true },
  );
}

export function renderQuietSubagentsPill(input: {
  readonly projection: OrchestrationV2ThreadProjection | null;
  /** When true (e.g. Tern's `tray` feature is off), show the pill even while subagents are active. */
  readonly includeActive?: boolean;
  readonly onOpenSheet: () => void;
}): JSX.Element | null {
  const subs = input.projection?.subagents ?? [];
  if (subs.length === 0) return null;
  const activeCount = subs.filter(
    (s) => s.status === "running" || s.status === "pending" || s.status === "waiting",
  ).length;
  if (!input.includeActive && activeCount > 0) {
    return null;
  }
  const total = subs.length;
  const failedCount = subs.filter((s) => s.status === "failed").length;
  return (
    <row
      key="ag_open"
      role="t3.agents.pill"
      gap="xs"
      align="center"
      title="View subagents (Alt+G)"
      onClick={() => input.onOpenSheet()}
    >
      <icon key="ico" name="agents" />
      <text key="cnt">
        {activeCount > 0
          ? `${activeCount}/${total} agent${total === 1 ? "" : "s"}`
          : `${total} agent${total === 1 ? "" : "s"}`}
      </text>
      {failedCount > 0 ? (
        <text key="fail" tone="error">
          {`· ${failedCount} failed`}
        </text>
      ) : null}
    </row>
  );
}

export function renderSubagentsSheet(input: {
  readonly projection: OrchestrationV2ThreadProjection | null;
  readonly childShellsById?: ReadonlyMap<ThreadId, Pick<OrchestrationV2ThreadShell, "title">>;
  readonly filter: SubagentFilterTab;
  readonly selectedId?: string;
  readonly expandedId?: string | null;
  readonly onFilter: (tab: SubagentFilterTab) => void;
  readonly onToggleExpand: (id: string) => void;
  readonly onOpenChildThread: (childThreadId: ThreadId) => void;
  readonly onOpenRemoteChild?: (remote: OrchestrationV2RemoteTaskChild) => void;
  readonly onStopChildThread?: (childThreadId: ThreadId) => void;
  readonly onOpenTimeline?: () => void;
  readonly onClose: () => void;
}): JSX.Element {
  const subagents = input.projection?.subagents ?? [];
  const allRows = formatSubagentRows(subagents, input.childShellsById);
  const activeCount = allRows.filter((r) => r.isActive).length;
  const failedCount = allRows.filter((r) => r.isFailed).length;
  const filteredRows = formatSubagentRows(
    listSheetSubagents(subagents, input.filter),
    input.childShellsById,
  );
  const selectedId = filteredRows.find((r) => r.id === input.selectedId)?.id ?? filteredRows[0]?.id;

  const doneCount = allRows.filter((r) => r.status === "completed").length;
  const stoppedCount = allRows.length - activeCount - failedCount - doneCount;
  const summaryParts: string[] = [];
  if (activeCount > 0) summaryParts.push(`${activeCount} working`);
  if (failedCount > 0) summaryParts.push(`${failedCount} failed`);
  if (doneCount > 0) summaryParts.push(`${doneCount} done`);
  if (stoppedCount > 0) summaryParts.push(`${stoppedCount} stopped`);
  const summary = summaryParts.length > 0 ? summaryParts.join(" · ") : "No subagents";

  const showFilters = allRows.length > 3 && (activeCount > 0 || failedCount > 0);

  return (
    <overlay
      key="subagents_sheet"
      role="t3.agents.sheet"
      side="right"
      variant="edge"
      size={0.36}
      modal
      head="Subagents"
      meta={`${allRows.length} total`}
      actions={{ outside: "close" }}
      end={
        <row key="ag_end" gap="xs" align="center">
          {input.onOpenTimeline && allRows.length > 0 ? (
            <button
              key="ag_tl"
              size="sm"
              variant="quiet"
              icon="history"
              title="Open timeline view"
              onClick={() => input.onOpenTimeline?.()}
            >
              Timeline
            </button>
          ) : null}
          <button
            key="ag_close"
            size="sm"
            variant="quiet"
            keys={["esc"]}
            onClick={() => input.onClose()}
          >
            Close
          </button>
        </row>
      }
      foot={
        <row key="ag_foot" gap="xs" align="center">
          <text key="ag_sum" tone="muted">
            {`${summary} · ${allRows.length} subagent${allRows.length === 1 ? "" : "s"}`}
          </text>
        </row>
      }
      onAction={{
        close: () => input.onClose(),
      }}
    >
      <col key="ag_body" gap="sm">
        {showFilters ? (
          <tabs
            key="ag_tabs"
            variant="segmented"
            active={input.filter}
            items={[
              { id: "all", label: `All (${allRows.length})` },
              ...(activeCount > 0 ? [{ id: "active", label: `Working (${activeCount})` }] : []),
              ...(failedCount > 0 ? [{ id: "failed", label: `Failed (${failedCount})` }] : []),
            ]}
            onSelect={(ev) => {
              if (ev.item === "all" || ev.item === "active" || ev.item === "failed") {
                input.onFilter(ev.item);
              }
            }}
          />
        ) : null}

        {filteredRows.length === 0 ? (
          <empty
            key="ag_empty"
            icon="agents"
            title={allRows.length === 0 ? "No subagents yet" : "No matching subagents"}
            text={
              allRows.length === 0
                ? "Delegated subagents spawned in this thread appear here."
                : "Switch filter to see all subagents."
            }
          />
        ) : (
          <scroll key="ag_scroll" grow={1}>
            <col
              key="ag_list"
              role="t3.agents.list"
              gap="none"
              transition="layout"
              transitionMs={180}
            >
              {filteredRows.map((row) => {
                const isExpanded = input.expandedId === row.id;
                const statusLabel = row.isActive
                  ? "Working"
                  : row.isFailed
                    ? "Failed"
                    : row.status === "cancelled" || row.status === "interrupted"
                      ? "Stopped"
                      : null;
                return (
                  <col
                    key={`ag_${row.id}`}
                    motionKey={`ag_${row.id}`}
                    role={`t3.agents.row${isExpanded ? "-open" : ""}${row.id === selectedId ? "-sel" : ""}`}
                    gap="xs"
                  >
                    <row
                      key="top"
                      role="t3.agents.rtop"
                      gap="xs"
                      align="center"
                      onClick={() => {
                        if (row.childThreadId) {
                          input.onOpenChildThread(row.childThreadId);
                        } else if (row.remoteChild && input.onOpenRemoteChild) {
                          input.onOpenRemoteChild(row.remoteChild);
                        } else {
                          input.onToggleExpand(row.id);
                        }
                      }}
                    >
                      {row.isActive ? (
                        <spinner key="st_ic" style="dots" />
                      ) : row.isFailed ? (
                        <icon key="st_ic" name="x-circle" tone="error" />
                      ) : (
                        <icon key="st_ic" name="check" tone="muted" />
                      )}
                      <text key="ttl" role="t3.agents.rtitle" grow={1} truncate="end">
                        {row.title}
                      </text>
                      <row key="tr" role="t3.agents.rtrailing" gap="xs" align="center">
                        {statusLabel ? (
                          <text
                            key="sl"
                            tone={row.isActive ? "accent" : row.isFailed ? "error" : "muted"}
                          >
                            {statusLabel}
                          </text>
                        ) : null}
                        {row.elapsedMs !== null ? (
                          <elapsed
                            key="el"
                            age={row.isActive ? row.elapsedMs : undefined}
                            stopped={!row.isActive ? row.elapsedMs : undefined}
                            format="short"
                          />
                        ) : null}
                      </row>
                    </row>
                    <row key="meta" role="t3.agents.rmeta" gap="xs" align="center">
                      <text key="pv" role="t3.agents.rprev" grow={1} tone="muted" truncate="end">
                        {row.remoteChild
                          ? `${row.remoteChild.label} · ${row.preview ?? row.subagent.driver}`
                          : (row.preview ?? row.subagent.driver)}
                      </text>
                      {row.isActive && row.childThreadId && input.onStopChildThread ? (
                        <button
                          key="stop"
                          size="sm"
                          variant="quiet"
                          icon="stop"
                          title="Stop subagent"
                          onClick={() => input.onStopChildThread?.(row.childThreadId!)}
                        />
                      ) : null}
                      {row.childThreadId ? (
                        <button
                          key="open"
                          size="sm"
                          variant="quiet"
                          icon="arrow-right"
                          title="Open subagent thread"
                          onClick={() => input.onOpenChildThread(row.childThreadId!)}
                        />
                      ) : row.remoteChild && input.onOpenRemoteChild ? (
                        <button
                          key="open"
                          size="sm"
                          variant="quiet"
                          icon="server"
                          title={`Open remote subagent on ${row.remoteChild.label}`}
                          onClick={() => input.onOpenRemoteChild?.(row.remoteChild!)}
                        />
                      ) : null}
                    </row>
                    {isExpanded ? (
                      <col key="exp" role="t3.agents.exp" gap="xs">
                        <text key="pr" tone="muted">
                          {row.subagent.prompt.slice(0, 600)}
                        </text>
                        {row.subagent.result ? (
                          <md key="res">{row.subagent.result.slice(0, 1200)}</md>
                        ) : null}
                      </col>
                    ) : null}
                  </col>
                );
              })}
            </col>
          </scroll>
        )}
      </col>
    </overlay>
  );
}

/** T3 Code has no retry command, and a rerun in the subagent's own thread never reaches its parent. */
function retrySubagentPrompt(row: FormattedSubagentRow): string {
  const threadId = row.childThreadId ?? row.remoteChild?.threadId;
  return `The subagent "${trayRowName(row)}"${threadId ? ` (thread ${threadId})` : ""} failed. Please run that task again.`;
}

export function renderOmpWorkTapeOverlay(input: {
  readonly projection: OrchestrationV2ThreadProjection | null;
  readonly childShellsById?: ReadonlyMap<ThreadId, Pick<OrchestrationV2ThreadShell, "title">>;
  readonly onOpenChildThread: (childThreadId: ThreadId) => void;
  readonly onOpenRemoteChild?: (remote: OrchestrationV2RemoteTaskChild) => void;
  /** Sends `prompt` to the thread that started the subagent. */
  readonly onRetry: (prompt: string, title: string) => void;
  readonly onClose: () => void;
}): JSX.Element | null {
  const subagents = input.projection?.subagents ?? [];
  if (subagents.length === 0) return null;

  const rows = formatTrayRows(subagents, input.childShellsById);
  const laneRef = (sub: OrchestrationV2Subagent): string =>
    sub.childThreadId ?? sub.remoteChild?.threadId ?? sub.id;

  const now = Date.now();
  let earliest = now;
  const lanes = rows.map((row) => {
    const sub = row.subagent;
    const t0 = toEpochMs(sub.startedAt) ?? now - 5_000;
    const t1 = toEpochMs(sub.completedAt) ?? undefined;
    if (t0 < earliest) earliest = t0;
    const ref = laneRef(sub);
    const status = mapSubagentTrayStatus(sub.status);
    const spanState =
      sub.status === "failed"
        ? "err"
        : sub.status === "running" || sub.status === "pending" || sub.status === "waiting"
          ? "run"
          : "ok";
    const spanNode = node("row", {
      key: `sp_${sub.id}`,
      role: "omp.tape.span",
      t0,
      ...(t1 !== undefined ? { t1 } : {}),
      state: spanState,
      label: sub.prompt.slice(0, 100),
      ...(sub.childThreadId || sub.remoteChild
        ? { target: { kind: "agent", value: sub.childThreadId ?? sub.remoteChild!.threadId } }
        : {}),
    });
    return node(
      "col",
      {
        key: `lane_${sub.id}`,
        role: "omp.tape.lane",
        ref,
        name: trayRowName(row),
        kind: "agent",
        status,
      },
      [spanNode],
    );
  });

  const anyRunning = subagents.some(
    (s) => s.status === "running" || s.status === "pending" || s.status === "waiting",
  );

  const tapeNode = node(
    "col",
    {
      key: "work_tape",
      role: "omp.tape",
      start: Math.min(earliest, now - 1_000),
      now,
      follow: anyRunning,
      onAction: {
        "tray.thread": (ev: ActionEvent) => {
          const ref = typeof ev.value === "string" ? ev.value : "";
          const hit = subagents.find(
            (s) => s.childThreadId === ref || s.remoteChild?.threadId === ref || s.id === ref,
          );
          if (hit?.childThreadId) {
            input.onClose();
            input.onOpenChildThread(hit.childThreadId);
          } else if (hit?.remoteChild && input.onOpenRemoteChild) {
            input.onClose();
            input.onOpenRemoteChild(hit.remoteChild);
          }
        },
        "tray.retry": (ev: ActionEvent) => {
          const row = rows.find((r) => r.isFailed && laneRef(r.subagent) === ev.value);
          if (!row) return;
          input.onClose();
          input.onRetry(retrySubagentPrompt(row), row.title);
        },
        "fleet.tape": (ev: ActionEvent) => {
          if (ev.value === "off") input.onClose();
        },
      },
    },
    lanes,
  );

  return (
    <overlay
      key="tape_overlay"
      role="omp.overlay.tape"
      modal
      size="full"
      actions={{ outside: "close" }}
      onAction={{ close: () => input.onClose() }}
    >
      {tapeNode as unknown as JSX.Element}
    </overlay>
  );
}
