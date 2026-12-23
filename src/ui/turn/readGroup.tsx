/** @jsxImportSource @stencil-hq/tern */
/**
 * Collapses consecutive `file_read` turn items into a single compact `omp.tool.read`
 * group card (matching Tern `tern-acpchat` / `omp` `read_run` behavior).
 */

import type { JSX, Status } from "@stencil-hq/tern";
import {
  toEpochMs,
  type OrchestrationV2ProjectedTurnItem,
  type OrchestrationV2TurnItem,
} from "../../t3/contracts.ts";
import { toFileHref } from "../tern/ternBlocks.ts";
import { withTspProps } from "../tern/tspProps.ts";
import { compactSingleLineTarget, isMediaFilePath } from "./media.tsx";
import type { TurnItemRenderCallbacks } from "./renderTurnItem.tsx";

export type ProjectedFileReadRow = OrchestrationV2ProjectedTurnItem & {
  readonly item: Extract<OrchestrationV2TurnItem, { readonly type: "file_read" }>;
};

export function isFileReadRow(row: OrchestrationV2ProjectedTurnItem): row is ProjectedFileReadRow {
  return row.item.type === "file_read";
}

/**
 * Formats a concise disambiguated list of file basenames (e.g. `foo.ts, bar.ts, 3 more files`),
 * adding parent directory segments when two distinct paths share the same basename.
 */
export function summarizeReadFileNames(paths: readonly string[]): string {
  const unique: string[] = [];
  const seen = new Set<string>();
  for (const p of paths) {
    if (!p || seen.has(p)) continue;
    seen.add(p);
    unique.push(p);
  }
  if (unique.length === 0) return "";

  const baseCounts = new Map<string, number>();
  for (const p of unique) {
    const base = p.split("/").pop() ?? p;
    baseCounts.set(base, (baseCounts.get(base) ?? 0) + 1);
  }

  const labels = unique.map((p) => {
    const parts = p.split("/").filter(Boolean);
    const base = parts[parts.length - 1] ?? p;
    if ((baseCounts.get(base) ?? 0) > 1 && parts.length >= 2) {
      return `${parts[parts.length - 2]}/${base}`;
    }
    return base;
  });

  const raw =
    labels.length <= 4
      ? labels.join(", ")
      : `${labels.slice(0, 3).join(", ")}, ${labels.length - 3} more files`;
  return compactSingleLineTarget(raw, 72) ?? "";
}

function mapGroupStatus(rows: readonly ProjectedFileReadRow[]): Status {
  let hasError = false;
  let hasRunning = false;
  let hasPending = false;
  for (const row of rows) {
    const st = row.item.status;
    if (st === "failed") hasError = true;
    else if (st === "running" || st === "waiting") hasRunning = true;
    else if (st === "pending") hasPending = true;
  }
  if (hasRunning) return "running";
  if (hasPending) return "pending";
  if (hasError) return "error";
  return "done";
}

function formatLineRange(startLine?: number, endLine?: number): string | undefined {
  if (startLine === undefined) return undefined;
  return endLine !== undefined && endLine > startLine
    ? `:${startLine}-${endLine}`
    : `:${startLine}`;
}

export function renderReadGroup(
  rows: readonly ProjectedFileReadRow[],
  cb: TurnItemRenderCallbacks,
): JSX.Element {
  const first = rows[0]!;
  const key = `ti_${first.sourceItemId}`;
  const status = mapGroupStatus(rows);
  const collapsed = cb.collapsedOverrides.get(key) ?? true;
  const target = summarizeReadFileNames(rows.map((r) => r.item.fileName));

  let earliestStart: number | null = null;
  let latestEnd: number | null = null;
  for (const r of rows) {
    const s = toEpochMs(r.item.startedAt ?? r.item.createdAt);
    const e = toEpochMs(r.item.completedAt ?? r.item.updatedAt);
    if (s !== null && (earliestStart === null || s < earliestStart)) earliestStart = s;
    if (e !== null && (latestEnd === null || e > latestEnd)) latestEnd = e;
  }
  const isActive = status === "running" || status === "pending";
  const timing =
    earliestStart !== null
      ? isActive
        ? { age: Math.max(0, Date.now() - earliestStart), at: earliestStart }
        : latestEnd !== null && latestEnd >= earliestStart
          ? { took: latestEnd - earliestStart, at: earliestStart }
          : { at: earliestStart }
      : {};

  return withTspProps(
    <tool
      key={key}
      role="omp.tool.read"
      name="read"
      title="Read"
      target={target}
      targetKind="path"
      meta={[`${rows.length} files`]}
      status={status}
      age={timing.age}
      took={timing.took}
      frame="card"
      collapsible
      collapsed={collapsed}
      onToggle={(ev) => cb.onToggleCollapse(key, ev.collapsed ?? !collapsed)}
    >
      <col key="files" role="omp.tool.files" gap="none">
        {rows.map((row) => {
          const item = row.item;
          const range = formatLineRange(item.startLine, item.endLine);
          const href = !cb.isRemote ? toFileHref(item.fileName, cb.cwd, item.startLine) : undefined;
          const isImage = !cb.isRemote && isMediaFilePath(item.fileName);
          const rowTone =
            item.status === "failed"
              ? "error"
              : item.status === "running" || item.status === "pending"
                ? "pending"
                : undefined;
          return (
            <col key={row.sourceItemId} gap="xs">
              <row
                key="r"
                role="omp.tool.file"
                gap="xs"
                align="center"
                tone={rowTone}
                href={href}
                onClick={
                  cb.onOpenFile
                    ? () =>
                        cb.onOpenFile?.(item.fileName, {
                          line: item.startLine,
                          placement: "default",
                        })
                    : undefined
                }
              >
                <icon
                  key="ic"
                  name={item.status === "failed" ? "x-circle" : isImage ? "file-image" : "file"}
                  tone={rowTone ?? "muted"}
                />
                <text key="path" truncate="middle" grow={1}>
                  {range ? `${item.fileName}${range}` : item.fileName}
                </text>
              </row>
              {isImage ? <media key="img" role="omp.reads.image" path={item.fileName} /> : null}
            </col>
          );
        })}
      </col>
    </tool>,
    timing.at !== undefined ? { at: timing.at } : {},
  );
}
