/** @jsxImportSource @stencil-hq/tern */
/**
 * Per-turn usage footer (`role="omp.turn.usage"`) matching Tern's `omp` / `tern-acpchat`
 * chat styles (Reader / Spine / Console) and signaling turn-work completion to Tern's Fold Work.
 */

import type { JSX } from "@stencil-hq/tern";
import {
  toEpochMs,
  type OrchestrationV2ProviderTurn,
  type OrchestrationV2Run,
  type OrchestrationV2RunAttempt,
} from "../../t3/contracts.ts";

export interface TurnFooterInput {
  readonly run: OrchestrationV2Run;
  readonly attempts: readonly OrchestrationV2RunAttempt[];
  readonly providerTurns: readonly OrchestrationV2ProviderTurn[];
  readonly replyText?: string;
  readonly hour12?: boolean;
  readonly onCopyReply?: (text: string) => void;
}

export function formatDurationShort(ms: number): string {
  if (ms < 1000) return `${Math.max(1, Math.round(ms))}ms`;
  const secs = ms / 1000;
  if (secs < 9.95) return `${secs.toFixed(1)}s`;
  const totalSec = Math.round(secs);
  if (totalSec < 60) return `${totalSec}s`;
  const mins = Math.floor(totalSec / 60);
  const rem = totalSec % 60;
  return rem > 0 ? `${mins}m ${rem}s` : `${mins}m`;
}

function formatCompactTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(n >= 10_000 ? 0 : 1)}k`;
  return String(Math.round(n));
}

function formatClockTime(epochMs: number, hour12?: boolean): string {
  try {
    return new Date(epochMs).toLocaleTimeString([], {
      hour: "numeric",
      minute: "2-digit",
      ...(hour12 !== undefined ? { hour12 } : {}),
    });
  } catch {
    return "";
  }
}

export interface TurnUsageFooterMetrics {
  readonly tookMs: number | null;
  readonly endMs: number | null;
  readonly totalTokens: number;
  readonly inputTokens: number;
  readonly cachedTokens: number;
  readonly outputTokens: number;
  readonly reasoningTokens: number;
  readonly hasUsage: boolean;
  readonly hasCopy: boolean;
  readonly signature: string;
}

export function computeTurnUsageFooterMetrics(
  input: TurnFooterInput,
): TurnUsageFooterMetrics | null {
  const { run, attempts, providerTurns, replyText, onCopyReply } = input;
  const startMs = toEpochMs(run.startedAt ?? run.createdAt);
  const endMs = toEpochMs(run.completedAt);
  const tookMs = startMs !== null && endMs !== null && endMs >= startMs ? endMs - startMs : null;

  const attemptIds = new Set(attempts.filter((a) => a.runId === run.id).map((a) => a.id));
  let totalTokens = 0;
  let inputTokens = 0;
  let cachedTokens = 0;
  let outputTokens = 0;
  let reasoningTokens = 0;
  let hasUsage = false;

  for (const pt of providerTurns) {
    if (!pt.runAttemptId || !attemptIds.has(pt.runAttemptId)) continue;
    const tu = pt.tokenUsage;
    if (!tu || tu.usedTokens <= 0) continue;
    hasUsage = true;
    totalTokens += tu.usedTokens;
    inputTokens += tu.inputTokens ?? 0;
    cachedTokens += tu.cachedInputTokens ?? 0;
    outputTokens += tu.outputTokens ?? 0;
    reasoningTokens += tu.reasoningOutputTokens ?? 0;
  }

  const hasCopy = Boolean(onCopyReply && replyText && replyText.trim().length > 0);
  if (tookMs === null && !hasUsage && !hasCopy) return null;

  const signature = `F:${run.id}:${tookMs ?? ""}:${endMs ?? ""}:${input.hour12 === undefined ? "" : input.hour12 ? "12" : "24"}:${totalTokens}:${inputTokens}:${cachedTokens}:${outputTokens}:${reasoningTokens}:${hasCopy ? (replyText ?? "") : ""}`;
  return {
    tookMs,
    endMs,
    totalTokens,
    inputTokens,
    cachedTokens,
    outputTokens,
    reasoningTokens,
    hasUsage,
    hasCopy,
    signature,
  };
}

export function renderTurnUsageFooter(input: TurnFooterInput): JSX.Element | null {
  const metrics = computeTurnUsageFooterMetrics(input);
  if (!metrics) return null;
  const { run, replyText, onCopyReply } = input;
  const {
    tookMs,
    endMs,
    totalTokens,
    inputTokens,
    cachedTokens,
    outputTokens,
    reasoningTokens,
    hasUsage,
    hasCopy,
  } = metrics;

  const summaryParts: string[] = [];
  if (tookMs !== null && tookMs > 0) {
    summaryParts.push(formatDurationShort(tookMs));
  }
  if (hasUsage && totalTokens > 0) {
    summaryParts.push(`${formatCompactTokens(totalTokens)} tok`);
  }
  if (endMs !== null) {
    const clock = formatClockTime(endMs, input.hour12);
    if (clock) summaryParts.push(clock);
  }

  const tooltipLines: string[] = [];
  const kvItems: { readonly k: string; readonly v: string }[] = [];
  if (hasUsage) {
    tooltipLines.push(`Total: ${totalTokens.toLocaleString()} tokens`);
    kvItems.push({ k: "Total", v: `${totalTokens.toLocaleString()} tok` });
    if (inputTokens > 0) {
      tooltipLines.push(`Input: ${inputTokens.toLocaleString()}`);
      kvItems.push({ k: "Input", v: inputTokens.toLocaleString() });
    }
    if (cachedTokens > 0) {
      tooltipLines.push(`Cached: ${cachedTokens.toLocaleString()}`);
      kvItems.push({ k: "Cached", v: cachedTokens.toLocaleString() });
    }
    if (outputTokens > 0) {
      tooltipLines.push(`Output: ${outputTokens.toLocaleString()}`);
      kvItems.push({ k: "Output", v: outputTokens.toLocaleString() });
    }
    if (reasoningTokens > 0) {
      tooltipLines.push(`Reasoning: ${reasoningTokens.toLocaleString()}`);
      kvItems.push({ k: "Reasoning", v: reasoningTokens.toLocaleString() });
    }
  }
  const tooltip = tooltipLines.length > 0 ? tooltipLines.join(" · ") : undefined;
  const usageHovercard = kvItems.length > 0 ? <kv items={kvItems} /> : undefined;

  return (
    <row
      key={`usage_${run.id}`}
      role="omp.turn.usage"
      gap="xs"
      align="center"
      title={tooltip}
      hovercard={usageHovercard as unknown as import("@stencil-hq/tern").Node}
    >
      {hasCopy ? (
        <icon
          key="copy"
          role="omp.turn.copy"
          name="copy"
          title="Copy reply"
          aria="Copy reply"
          actions={{ click: "copy-answer" }}
          onClick={() => onCopyReply?.(replyText!)}
        />
      ) : null}
      {hasCopy && summaryParts.length > 0 ? (
        <text key="dot" tone="muted">
          ·
        </text>
      ) : null}
      {summaryParts.length > 0 ? (
        <text key="meta" tone="muted">
          {summaryParts.join(" · ")}
        </text>
      ) : null}
    </row>
  );
}
