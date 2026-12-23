/** @jsxImportSource @stencil-hq/tern */
import type { JSX } from "@stencil-hq/tern";
import {
  toEpochMs,
  type ModelSelection,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2ThreadShell,
  type ServerConfig,
} from "../../t3/contracts.ts";
import { actionHint } from "../keys/threadActions.ts";

export interface ActivePlanFollowUp {
  readonly itemId: string;
  readonly markdown: string;
  readonly title: string;
}

export interface ProviderOrLimitBanner {
  readonly key: string;
  readonly kind: "provider" | "limit";
  readonly icon: "warn" | "clock" | "shield-alert";
  readonly tone: "warning" | "error";
  readonly title: string;
  readonly detail: string;
}

/**
 * Returns the active unimplemented proposed plan when the thread is idle and ready for
 * follow-up (matching T3 Code's `ComposerPlanFollowUpBanner` behavior).
 */
export function resolveActivePlanFollowUp(input: {
  readonly projection: OrchestrationV2ThreadProjection | null;
  readonly running: boolean;
  readonly draftMode: boolean;
  readonly hasPendingRequests: boolean;
  readonly editingQueued: boolean;
  readonly dismissedPlanItemIds: ReadonlySet<string>;
}): ActivePlanFollowUp | null {
  if (
    !input.projection ||
    input.running ||
    input.draftMode ||
    input.hasPendingRequests ||
    input.editingQueued
  ) {
    return null;
  }

  const runs = input.projection.runs;
  let latestRunId: string | null = null;
  for (let i = runs.length - 1; i >= 0; i -= 1) {
    const run = runs[i]!;
    if (run.status === "rolled_back") continue;
    if (run.status !== "completed") return null;
    latestRunId = run.id;
    break;
  }

  const rows = input.projection.visibleTurnItems;
  for (let i = rows.length - 1; i >= 0; i -= 1) {
    const row = rows[i]!;
    const item = row.item;
    if (item.type === "user_message") {
      // Stop once we pass back into an earlier user turn
      if (latestRunId && item.runId && item.runId !== latestRunId) break;
      continue;
    }
    if (item.type === "proposed_plan") {
      if (latestRunId && item.runId && item.runId !== latestRunId) return null;
      if (item.streaming) return null;
      const md = item.markdown.trim();
      if (!md) return null;
      if (input.dismissedPlanItemIds.has(row.sourceItemId)) return null;
      const firstHeading = md
        .split("\n")
        .map((line) => line.trim())
        .find((line) => line.length > 0)
        ?.replace(/^#+\s*/, "")
        .slice(0, 64);
      return {
        itemId: row.sourceItemId,
        markdown: item.markdown,
        title: firstHeading || "Proposed plan",
      };
    }
  }
  return null;
}

export function formatResetCountdown(resetsAt: unknown, nowMs = Date.now()): string | null {
  const epoch = toEpochMs(resetsAt);
  if (epoch === null) return null;
  const diffMs = epoch - nowMs;
  if (diffMs <= 0) return "soon";
  const totalMinutes = Math.ceil(diffMs / 60_000);
  if (totalMinutes < 60) return `${totalMinutes}m`;
  const hours = Math.floor(totalMinutes / 60);
  const mins = totalMinutes % 60;
  if (hours < 24) return mins > 0 ? `${hours}h ${mins}m` : `${hours}h`;
  const days = Math.floor(hours / 24);
  const remHours = hours % 24;
  return remHours > 0 ? `${days}d ${remHours}h` : `${days}d`;
}

/**
 * Resolves an actionable banner ONLY when the active provider is degraded/unauthenticated
 * or its usage window is exhausted / in limit recovery. Returns null when healthy.
 */
export function resolveProviderAndLimitBanner(input: {
  readonly serverConfig: ServerConfig;
  readonly modelSelection: ModelSelection | undefined;
  readonly threadShell: OrchestrationV2ThreadShell | null;
  readonly dismissedKeys: ReadonlySet<string>;
  readonly nowMs?: number;
}): ProviderOrLimitBanner | null {
  const providers = input.serverConfig.providers;
  const provider = input.modelSelection
    ? providers.find((p) => p.instanceId === input.modelSelection!.instanceId)
    : undefined;
  const nowMs = input.nowMs ?? Date.now();

  if (provider) {
    const label = provider.displayName ?? provider.badgeLabel ?? provider.driver;
    const providerMsg = typeof provider.message === "string" ? provider.message.trim() : "";
    if (!provider.enabled || provider.status === "error" || provider.status === "disabled") {
      const key = `provider:${provider.instanceId}:${provider.status}:${providerMsg}`;
      if (!input.dismissedKeys.has(key)) {
        return {
          key,
          kind: "provider",
          icon: "shield-alert",
          tone: "error",
          title: `${label} unavailable`,
          detail:
            providerMsg ||
            (!provider.enabled
              ? "Provider is disabled on this server."
              : "Provider needs attention."),
        };
      }
    } else if (provider.status === "warning") {
      const key = `provider:${provider.instanceId}:warning:${providerMsg}`;
      if (!input.dismissedKeys.has(key)) {
        return {
          key,
          kind: "provider",
          icon: "warn",
          tone: "warning",
          title: `${label} notice`,
          detail: providerMsg || "Provider reported a warning.",
        };
      }
    }

    // Check exhausted usage limit windows on this provider
    const windows = provider.usageLimits?.windows ?? [];
    const exhausted = windows.find(
      (w) => typeof w.usedPercent === "number" && w.usedPercent >= 100,
    );
    if (exhausted) {
      const resetIn = formatResetCountdown(exhausted.resetsAt, nowMs);
      const key = `limit:${provider.instanceId}:${exhausted.id}:${exhausted.resetsAt ?? ""}`;
      if (!input.dismissedKeys.has(key)) {
        return {
          key,
          kind: "limit",
          icon: "clock",
          tone: "warning",
          title: `${label} limit reached`,
          detail: resetIn
            ? `${exhausted.label} window at 100% · resets in ${resetIn}`
            : `${exhausted.label} window at 100%`,
        };
      }
    }
  }

  // Thread-level limit recovery state from T3 orchestration
  const recovery = input.threadShell?.limitRecovery;
  if (recovery && typeof recovery === "object") {
    const resetIn = formatResetCountdown(recovery.resetsAt, nowMs);
    const key = `recovery:${recovery.status ?? "active"}:${recovery.resetsAt ?? ""}`;
    if (!input.dismissedKeys.has(key)) {
      return {
        key,
        kind: "limit",
        icon: "clock",
        tone: "warning",
        title: "Waiting for usage limit reset",
        detail:
          recovery.reason?.trim() ||
          (resetIn
            ? `Resets in ${resetIn} · switch model to continue now`
            : "Switch model to continue now"),
      };
    }
  }

  return null;
}

export function renderEditingQueuedBanner(input: { readonly onCancel: () => void }): JSX.Element {
  return (
    <row key="edit_queued_banner" role="t3.composer.banner" gap="xs" align="center">
      <icon key="eq_ic" name="edit" tone="accent" />
      <text key="eq_tx" tone="accent">
        Editing queued message
      </text>
      <text key="eq_hint" tone="muted" truncate="end">
        Enter saves · Esc cancels
      </text>
      <spacer key="eq_sp" grow={1} />
      <button key="eq_cancel" size="sm" variant="quiet" onClick={input.onCancel}>
        Cancel
      </button>
    </row>
  );
}

export function renderPlanFollowUpBanner(input: {
  readonly plan: ActivePlanFollowUp;
  readonly draftEmpty: boolean;
  readonly onImplement: () => void;
  readonly onDismiss: () => void;
}): JSX.Element {
  return (
    <row key="plan_followup_banner" role="t3.composer.banner" gap="xs" align="center">
      <icon key="pf_ic" name="plan" tone="accent" />
      <text key="pf_tx" truncate="end">
        {input.draftEmpty
          ? "Plan ready — press Enter to implement, or type to refine"
          : "Refining proposed plan"}
      </text>
      <spacer key="pf_sp" grow={1} />
      <button key="pf_impl" size="sm" variant="primary" icon="play" onClick={input.onImplement}>
        Implement
      </button>
      <button
        key="pf_dismiss"
        size="sm"
        variant="quiet"
        icon="x"
        title="Dismiss plan prompt"
        onClick={input.onDismiss}
      />
    </row>
  );
}

export function renderProviderOrLimitBanner(input: {
  readonly banner: ProviderOrLimitBanner;
  readonly onSwitchModel: () => void;
  readonly onDismiss: () => void;
}): JSX.Element {
  return (
    <row key="provider_limit_banner" role="t3.composer.banner" gap="xs" align="center">
      <icon key="pl_ic" name={input.banner.icon} tone={input.banner.tone} />
      <text key="pl_title" tone={input.banner.tone}>
        {input.banner.title}
      </text>
      <text key="pl_detail" tone="muted" truncate="end" grow={1}>
        {input.banner.detail}
      </text>
      <button
        key="pl_sw"
        size="sm"
        variant="quiet"
        icon="model"
        title={`Switch model (${actionHint("model")})`}
        onClick={input.onSwitchModel}
      >
        Switch model
      </button>
      <button
        key="pl_x"
        size="sm"
        variant="quiet"
        icon="x"
        title="Dismiss notice"
        onClick={input.onDismiss}
      />
    </row>
  );
}
