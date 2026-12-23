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
  readonly onCopyReply?: (text: string) => void;
}

function formatDurationShort(ms: number): string {
  if (ms < 1000) return `${Math.max(1, Math.round(ms))}ms`;
  const secs = ms / 1000;
  if (secs < 60) return `${secs.toFixed(secs < 10 ? 1 : 0)}s`;
  const mins = Math.floor(secs / 60);
  const rem = Math.round(secs % 60);
  return rem > 0 ? `${mins}m ${rem}s` : `${mins}m`;
}

function formatCompactTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(n >= 10_000 ? 0 : 1)}k`;
  return String(Math.round(n));
}

function formatClockTime(epochMs: number): string {
  try {
    return new Date(epochMs).toLocaleTimeString([], {
      hour: "numeric",
      minute: "2-digit",
    });
  } catch {
    return "";
  }
}

export function renderTurnUsageFooter(input: TurnFooterInput): JSX.Element | null {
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

  const summaryParts: string[] = [];
  if (tookMs !== null && tookMs > 0) {
    summaryParts.push(formatDurationShort(tookMs));
  }
  if (hasUsage && totalTokens > 0) {
    summaryParts.push(`${formatCompactTokens(totalTokens)} tok`);
  }
  if (endMs !== null) {
    const clock = formatClockTime(endMs);
    if (clock) summaryParts.push(clock);
  }

  const tooltipLines: string[] = [];
  if (hasUsage) {
    tooltipLines.push(`Total: ${totalTokens.toLocaleString()} tokens`);
    if (inputTokens > 0) tooltipLines.push(`Input: ${inputTokens.toLocaleString()}`);
    if (cachedTokens > 0) tooltipLines.push(`Cached: ${cachedTokens.toLocaleString()}`);
    if (outputTokens > 0) tooltipLines.push(`Output: ${outputTokens.toLocaleString()}`);
    if (reasoningTokens > 0) tooltipLines.push(`Reasoning: ${reasoningTokens.toLocaleString()}`);
  }
  const tooltip = tooltipLines.length > 0 ? tooltipLines.join(" · ") : undefined;

  return (
    <row key={`usage_${run.id}`} role="omp.turn.usage" gap="xs" align="center" title={tooltip}>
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
