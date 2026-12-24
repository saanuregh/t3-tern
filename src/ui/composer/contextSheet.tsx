/** @jsxImportSource @stencil-hq/tern */
import type { JSX } from "@stencil-hq/tern";
import type { ModelSelection, ServerConfig, ThreadTokenUsageSnapshot } from "../../t3/contracts.ts";

const MANUAL_COMPACT_DRIVERS = new Set(["claudeAgent", "codex", "opencode", "pi"]);

export function providerSupportsManualCompaction(
  serverConfig: ServerConfig,
  modelSelection: ModelSelection | undefined,
): boolean {
  const provider = modelSelection
    ? serverConfig.providers.find((p) => p.instanceId === modelSelection.instanceId)
    : undefined;
  if (!provider) return false;
  if (MANUAL_COMPACT_DRIVERS.has(provider.driver)) return true;
  return provider.slashCommands.some(
    (cmd) => cmd.name.replace(/^\//, "").toLowerCase() === "compact",
  );
}

function formatTokenCount(n: number | null | undefined): string {
  if (typeof n !== "number" || !Number.isFinite(n)) return "—";
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 10_000) return `${Math.round(n / 1_000)}k`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(Math.round(n));
}

function formatUsd(cost: number | null | undefined): string | null {
  if (typeof cost !== "number" || !Number.isFinite(cost) || cost <= 0) return null;
  if (cost < 0.01) return `$${cost.toFixed(4)}`;
  return `$${cost.toFixed(2)}`;
}

export function buildContextUsageKvItems(
  u: ThreadTokenUsageSnapshot,
): { readonly k: string; readonly v: string }[] {
  const max = u.maxTokens && u.maxTokens > 0 ? u.maxTokens : null;
  const pct = max !== null ? Math.min(100, Math.round((u.usedTokens / max) * 100)) : null;

  const kvItems: { readonly k: string; readonly v: string }[] = [
    {
      k: "Context used",
      v:
        max !== null
          ? `${formatTokenCount(u.usedTokens)} / ${formatTokenCount(max)} (${pct}%)`
          : formatTokenCount(u.usedTokens),
    },
  ];
  if (typeof u.inputTokens === "number") {
    kvItems.push({ k: "Input tokens", v: formatTokenCount(u.inputTokens) });
  }
  if (typeof u.cachedInputTokens === "number" && u.cachedInputTokens > 0) {
    kvItems.push({ k: "Cached input", v: formatTokenCount(u.cachedInputTokens) });
  }
  if (typeof u.outputTokens === "number") {
    kvItems.push({ k: "Output tokens", v: formatTokenCount(u.outputTokens) });
  }
  if (typeof u.reasoningOutputTokens === "number" && u.reasoningOutputTokens > 0) {
    kvItems.push({ k: "Reasoning tokens", v: formatTokenCount(u.reasoningOutputTokens) });
  }
  if (typeof u.totalProcessedTokens === "number" && u.totalProcessedTokens > u.usedTokens) {
    kvItems.push({ k: "Total processed", v: formatTokenCount(u.totalProcessedTokens) });
  }
  if (typeof u.autoCompactThreshold === "number" && u.autoCompactThreshold > 0) {
    kvItems.push({
      k: "Auto-compact at",
      v: formatTokenCount(u.autoCompactThreshold),
    });
  }
  if (typeof u.toolUses === "number" && u.toolUses > 0) {
    kvItems.push({ k: "Tool calls", v: String(u.toolUses) });
  }
  const costLabel = formatUsd(u.cost);
  if (costLabel) {
    kvItems.push({ k: "Estimated cost", v: costLabel });
  }
  return kvItems;
}

export function renderContextUsageHovercard(
  usage: ThreadTokenUsageSnapshot | null | undefined,
  modelLabel?: string,
): JSX.Element | undefined {
  if (!usage) return undefined;
  const kvItems = buildContextUsageKvItems(usage);
  if (kvItems.length === 0) return undefined;
  return (
    <col gap="xs">
      <text
        spans={[
          { t: "Context window", s: "strong" },
          ...(modelLabel ? [{ t: ` · ${modelLabel}`, s: "muted" }] : []),
        ]}
      />
      <kv items={kvItems} />
      <text spans={[{ t: "Click for breakdown & /compact", s: "muted" }]} />
    </col>
  );
}

export function renderContextBreakdownModal(input: {
  readonly modelLabel: string;
  readonly usage: ThreadTokenUsageSnapshot | null;
  readonly supportsManualCompaction: boolean;
  readonly running: boolean;
  readonly onCompactNow: () => void;
  readonly onClose: () => void;
}): JSX.Element {
  const u = input.usage;
  const max = u?.maxTokens && u.maxTokens > 0 ? u.maxTokens : null;
  const used = u ? u.usedTokens : null;
  const pct = used !== null && max !== null ? Math.min(100, Math.round((used / max) * 100)) : null;

  const kvItems = u ? buildContextUsageKvItems(u) : [];

  return (
    <overlay
      key="context_modal"
      anchor="center"
      size="md"
      modal
      head="Context window"
      meta={input.modelLabel}
      actions={{ outside: "close" }}
      end={
        <button
          key="ctx_close"
          size="sm"
          variant="quiet"
          keys={["esc"]}
          onClick={() => input.onClose()}
        >
          Close
        </button>
      }
      onAction={{ close: () => input.onClose() }}
    >
      <col key="ctx_root" gap="sm">
        {u && kvItems.length > 0 ? (
          <>
            {pct !== null ? (
              <progress
                key="ctx_prog"
                value={pct / 100}
                label={`${pct}% of ${formatTokenCount(max)}`}
                tone={pct >= 85 ? "error" : pct >= 70 ? "warning" : "accent"}
              />
            ) : null}
            <kv key="ctx_kv" items={kvItems} />
          </>
        ) : (
          <empty
            key="ctx_empty"
            title="No token usage recorded yet"
            text="Send a turn to inspect context window usage and token breakdown."
          />
        )}

        <row key="ctx_foot" gap="xs" align="center">
          <text key="ctx_hint" role="t3.kbd.hint" tone="muted">
            {input.supportsManualCompaction
              ? "Tip: type /compact anytime to summarize older context"
              : "Compaction is managed automatically by this provider"}
          </text>
          <spacer key="ctx_sp" grow={1} />
          {input.supportsManualCompaction ? (
            <button
              key="ctx_compact"
              size="sm"
              variant="primary"
              icon="compaction"
              disabled={input.running ? "Wait for the active turn to finish" : undefined}
              onClick={() => input.onCompactNow()}
            >
              Compact now
            </button>
          ) : null}
        </row>
      </col>
    </overlay>
  );
}
