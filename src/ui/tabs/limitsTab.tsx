/** @jsxImportSource @stencil-hq/tern */
import {
  UsageDay,
  type ServerConfig,
  type ServerProviderUsageWindow,
  type UsageSummary,
} from "../../t3/contracts.ts";
import {
  paceOf,
  paceRemainingPercent,
  planUsageWindows,
  remainingPercent,
  usageLimitDisplayPercent,
} from "../../t3/helpers.ts";
import type { T3Backend } from "../../t3/backend.ts";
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

export type LimitsEnvClient = TabEnvClient;

export interface LimitsTabOptions {
  readonly client: T3Backend;
  readonly clients?: readonly LimitsEnvClient[];
}

export type UsageRangeId = "today" | "7d" | "30d";

export interface ProviderLimitWindowView {
  readonly id: string;
  readonly label: string;
  readonly usedPercent: number;
  readonly remainingPercent: number;
  readonly displayPercent: number;
  readonly paceTickAt: number | null;
  readonly pace: "ahead" | "on" | "under" | null;
  readonly resetsText: string | null;
  readonly resetsInMs: number | null;
}

export interface ProviderLimitGroupView {
  readonly id: string;
  readonly title: string;
  readonly subtitle: string;
  readonly checkedAt: string | null;
  readonly windows: readonly ProviderLimitWindowView[];
  readonly unavailableMessage: string | null;
  readonly needsUsageAccess: boolean;
  readonly resetCreditsCount: number;
}

export interface UsageModelRow {
  readonly key: string;
  readonly provider: string;
  readonly model: string;
  readonly costUsd: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cachedTokens: number;
  readonly sessions: number;
}

export interface UsageTotalsView {
  readonly totalCostUsd: number;
  readonly cacheSavingsUsd: number;
  readonly totalTokens: number;
  readonly totalSessions: number;
  readonly dailySeries: readonly {
    readonly label: string;
    readonly value: number;
    readonly title: string;
  }[];
  readonly modelRows: readonly UsageModelRow[];
}

export function formatResetCountdown(resetsAt: string | undefined, nowMs: number): string | null {
  if (!resetsAt) return null;
  const at = Date.parse(resetsAt);
  if (!Number.isFinite(at)) return null;
  const diffMs = at - nowMs;
  if (diffMs <= 0) return "resets now";
  const mins = Math.ceil(diffMs / 60_000);
  if (mins < 60) return `resets in ${mins}m`;
  const hours = Math.floor(mins / 60);
  const remMins = mins % 60;
  if (hours < 24) return remMins > 0 ? `resets in ${hours}h ${remMins}m` : `resets in ${hours}h`;
  const days = Math.floor(hours / 24);
  const remHours = hours % 24;
  return remHours > 0 ? `resets in ${days}d ${remHours}h` : `resets in ${days}d`;
}

export function formatTokensCompact(tokens: number): string {
  if (!Number.isFinite(tokens) || tokens <= 0) return "0";
  if (tokens >= 1_000_000_000) return `${(tokens / 1_000_000_000).toFixed(2)}B`;
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1)}M`;
  if (tokens >= 1_000) return `${(tokens / 1_000).toFixed(1)}K`;
  return String(Math.round(tokens));
}

export function formatUsd(amount: number): string {
  if (!Number.isFinite(amount) || amount <= 0) return "$0.00";
  if (amount < 0.01) return `$${amount.toFixed(4)}`;
  return `$${amount.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function computeResetsInMs(resetsAt: string | undefined, nowMs: number): number | null {
  if (!resetsAt) return null;
  const at = Date.parse(resetsAt);
  if (!Number.isFinite(at)) return null;
  const diffMs = at - nowMs;
  return diffMs > 0 ? diffMs : 0;
}

function buildWindowViews(
  driver: string | undefined,
  windows: readonly ServerProviderUsageWindow[],
  nowMs: number,
  showUsed: boolean,
): ProviderLimitWindowView[] {
  return planUsageWindows(driver, windows).map((w) => {
    const rem = remainingPercent(w);
    const disp = usageLimitDisplayPercent(rem, showUsed);
    const paceRem = paceRemainingPercent(w, nowMs);
    const paceTickAt = paceRem === null ? null : usageLimitDisplayPercent(paceRem, showUsed) / 100;
    return {
      id: w.id,
      label: w.label,
      usedPercent: Math.round(w.usedPercent),
      remainingPercent: rem,
      displayPercent: disp,
      paceTickAt,
      pace: paceOf(w, nowMs),
      resetsText: formatResetCountdown(w.resetsAt, nowMs),
      resetsInMs: computeResetsInMs(w.resetsAt, nowMs),
    };
  });
}

export function buildProviderLimitGroups(
  config: ServerConfig,
  nowMs: number,
  showUsed: boolean,
): ProviderLimitGroupView[] {
  const groups: ProviderLimitGroupView[] = [];

  for (const p of config.providers) {
    if (!p.enabled) continue;
    const limits = p.usageLimits;
    const windows = limits ? buildWindowViews(p.driver, limits.windows, nowMs, showUsed) : [];
    const hasSomething =
      windows.length > 0 || Boolean(limits?.unavailable) || Boolean(limits?.needsUsageAccess);
    if (!hasSomething) continue;

    const title = p.displayName ?? p.badgeLabel ?? p.driver;
    const subParts: string[] = [];
    if (p.auth.label) subParts.push(p.auth.label);
    else if (p.auth.type) subParts.push(p.auth.type);
    if (p.auth.email) subParts.push(p.auth.email);

    groups.push({
      id: `provider:${p.instanceId}`,
      title,
      subtitle: subParts.join(" · "),
      checkedAt: limits?.checkedAt ?? null,
      windows,
      unavailableMessage: limits?.unavailable
        ? (limits.unavailable.message ??
          (limits.unavailable.reason === "unsupported"
            ? "Provider does not expose usage limits"
            : "Limit check failed"))
        : null,
      needsUsageAccess: limits?.needsUsageAccess === true,
      resetCreditsCount: limits?.resetCredits?.availableCount ?? 0,
    });
  }

  for (const source of config.usageLimitSources ?? []) {
    for (const acc of source.accounts) {
      const windows = buildWindowViews(acc.driver, acc.usageLimits.windows, nowMs, showUsed);
      if (windows.length === 0 && !acc.usageLimits.unavailable) continue;
      const subParts = [source.label];
      if (acc.plan) subParts.push(acc.plan);
      if (acc.email) subParts.push(acc.email);
      groups.push({
        id: `source:${source.id}:${acc.id}`,
        title: `${acc.driver} · ${acc.email ?? acc.id}`,
        subtitle: subParts.join(" · "),
        checkedAt: acc.usageLimits.checkedAt ?? source.checkedAt,
        windows,
        unavailableMessage: acc.usageLimits.unavailable?.message ?? null,
        needsUsageAccess: acc.usageLimits.needsUsageAccess === true,
        resetCreditsCount: acc.usageLimits.resetCredits?.availableCount ?? 0,
      });
    }
    for (const qa of source.quotaAccounts ?? []) {
      const windows = qa.windows.map((w) => {
        const rem = Math.round(100 - Math.max(0, Math.min(100, w.usedPercent)));
        const disp = usageLimitDisplayPercent(rem, showUsed);
        return {
          id: w.id,
          label: w.label,
          usedPercent: Math.round(w.usedPercent),
          remainingPercent: rem,
          displayPercent: disp,
          paceTickAt: null,
          pace: null,
          resetsText: formatResetCountdown(w.resetsAt, nowMs),
          resetsInMs: computeResetsInMs(w.resetsAt, nowMs),
        };
      });
      if (windows.length === 0) continue;
      groups.push({
        id: `quota:${source.id}:${qa.id}`,
        title: qa.label,
        subtitle: source.label,
        checkedAt: source.checkedAt,
        windows,
        unavailableMessage: null,
        needsUsageAccess: false,
        resetCreditsCount: 0,
      });
    }
  }

  return groups;
}

export function summarizeUsageBuckets(summary: UsageSummary | null): UsageTotalsView {
  if (!summary) {
    return {
      totalCostUsd: 0,
      cacheSavingsUsd: 0,
      totalTokens: 0,
      totalSessions: 0,
      dailySeries: [],
      modelRows: [],
    };
  }

  let totalCostUsd = 0;
  let cacheSavingsUsd = 0;
  let totalTokens = 0;
  const byDay = new Map<string, { costUsd: number; tokens: number }>();
  const byModel = new Map<
    string,
    {
      provider: string;
      model: string;
      costUsd: number;
      inputTokens: number;
      outputTokens: number;
      cachedTokens: number;
      sessions: number;
    }
  >();

  for (const b of summary.buckets) {
    const bucketTokens =
      b.totals.uncachedInputTokens +
      b.totals.cachedInputTokens +
      b.totals.cacheCreationTokens +
      b.totals.outputTokens;
    totalCostUsd += b.costUsd;
    cacheSavingsUsd += b.cacheSavingsUsd;
    totalTokens += bucketTokens;

    const dayEntry = byDay.get(b.day) ?? { costUsd: 0, tokens: 0 };
    dayEntry.costUsd += b.costUsd;
    dayEntry.tokens += bucketTokens;
    byDay.set(b.day, dayEntry);

    const mKey = `${b.provider}::${b.model}`;
    const mEntry = byModel.get(mKey) ?? {
      provider: b.provider,
      model: b.model,
      costUsd: 0,
      inputTokens: 0,
      outputTokens: 0,
      cachedTokens: 0,
      sessions: 0,
    };
    mEntry.costUsd += b.costUsd;
    mEntry.inputTokens += b.totals.uncachedInputTokens + b.totals.cacheCreationTokens;
    mEntry.outputTokens += b.totals.outputTokens;
    mEntry.cachedTokens += b.totals.cachedInputTokens;
    mEntry.sessions += b.sessions;
    byModel.set(mKey, mEntry);
  }

  const totalSessions = summary.sources.reduce((sum, s) => sum + s.distinctSessions, 0);

  const dailySeries = [...byDay.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([day, val]) => ({
      label: day.slice(5), // MM-DD
      value: Number(val.costUsd.toFixed(2)),
      title: `${day}: ${formatUsd(val.costUsd)} · ${formatTokensCompact(val.tokens)} tokens`,
    }));

  const modelRows: UsageModelRow[] = [...byModel.entries()]
    .map(([key, v]) => ({
      key,
      provider: v.provider,
      model: v.model,
      costUsd: v.costUsd,
      inputTokens: v.inputTokens,
      outputTokens: v.outputTokens,
      cachedTokens: v.cachedTokens,
      sessions: v.sessions,
    }))
    .sort(
      (a, b) =>
        b.costUsd - a.costUsd || b.inputTokens + b.outputTokens - (a.inputTokens + a.outputTokens),
    );

  return {
    totalCostUsd,
    cacheSavingsUsd,
    totalTokens,
    totalSessions,
    dailySeries,
    modelRows,
  };
}

function localDayString(date: Date): UsageDay {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return UsageDay.make(`${y}-${m}-${d}`);
}

function rangeDays(range: UsageRangeId): {
  readonly sinceDay: UsageDay;
  readonly untilDay: UsageDay;
} {
  const now = new Date();
  const untilDay = localDayString(now);
  const start = new Date(now);
  if (range === "7d") start.setDate(start.getDate() - 6);
  else if (range === "30d") start.setDate(start.getDate() - 29);
  return { sinceDay: localDayString(start), untilDay };
}

export function mergeUsageSummaries(
  summaries: readonly (UsageSummary | null | undefined)[],
): UsageSummary | null {
  const present = summaries.filter((s): s is UsageSummary => s !== null && s !== undefined);
  if (present.length === 0) return null;
  if (present.length === 1) return present[0]!;
  return {
    ...present[0]!,
    buckets: present.flatMap((s) => s.buckets),
    sources: present.flatMap((s) => s.sources),
  };
}

export async function runLimitsTab(options: LimitsTabOptions): Promise<void> {
  const envClients = resolveTabEnvClients(options);
  const multiHost = envClients.length > 1;
  const opened = await openScreenTab({
    title: "T3 Code · Limits & Usage",
    commandName: "limits",
    features: ["send"],
  });
  if (!opened) return;
  const { session, surface } = opened;

  const configsByEnv = new Map<string, ServerConfig>(
    envClients.map((e) => [e.id, e.client.serverConfig]),
  );
  const usageByEnv = new Map<string, UsageSummary | null>();
  let selectedEnvId: string = "all";
  let range: UsageRangeId = "7d";
  let showUsed = false;
  let loadingLimits = false;
  let loadingUsage = true;
  let usageReqSeq = 0;
  let limitsError: string | null = null;
  let usageError: string | null = null;
  let sessionError: string | null = null;

  const getActiveEnvs = (): readonly LimitsEnvClient[] =>
    selectedEnvId === "all" ? envClients : envClients.filter((e) => e.id === selectedEnvId);

  const loadUsage = async (forceRefresh = false): Promise<void> => {
    const reqId = ++usageReqSeq;
    loadingUsage = true;
    render();
    try {
      const { sinceDay, untilDay } = rangeDays(range);
      const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
      const nextUsage = new Map<string, UsageSummary>();
      const results = await Promise.allSettled(
        envClients.map(async (env) => {
          const summary = await env.client.getUsageSummary({
            sinceDay,
            untilDay,
            timeZone,
            ...(forceRefresh ? { awaitRefresh: true } : { maxStaleMs: 60_000 }),
          });
          nextUsage.set(env.id, summary);
        }),
      );
      if (reqId !== usageReqSeq) return;
      for (const [envId, summary] of nextUsage) {
        usageByEnv.set(envId, summary);
      }
      const failed = results.find((r): r is PromiseRejectedResult => r.status === "rejected");
      usageError = failed
        ? failed.reason instanceof Error
          ? failed.reason.message
          : String(failed.reason)
        : null;
    } finally {
      if (reqId === usageReqSeq) {
        loadingUsage = false;
        render();
      }
    }
  };

  const refreshLimits = async (fresh = true): Promise<void> => {
    loadingLimits = true;
    render();
    try {
      const results = await Promise.allSettled(
        envClients.map(async (env) => {
          const cfg = await env.client.refreshUsageLimits(fresh);
          configsByEnv.set(env.id, cfg);
        }),
      );
      const failed = results.find((r): r is PromiseRejectedResult => r.status === "rejected");
      limitsError = failed
        ? failed.reason instanceof Error
          ? failed.reason.message
          : String(failed.reason)
        : null;
    } finally {
      loadingLimits = false;
      render();
    }
  };

  const render = (): void => {
    const now = Date.now();
    const activeEnvs = getActiveEnvs();
    const groups: ProviderLimitGroupView[] = [];
    for (const env of activeEnvs) {
      const cfg = configsByEnv.get(env.id);
      if (!cfg) continue;
      for (const g of buildProviderLimitGroups(cfg, now, showUsed)) {
        groups.push({
          ...g,
          id: multiHost ? `${env.id}:${g.id}` : g.id,
          subtitle:
            multiHost && selectedEnvId === "all"
              ? g.subtitle
                ? `${env.label} · ${g.subtitle}`
                : env.label
              : g.subtitle,
        });
      }
    }
    const mergedUsageSummary = mergeUsageSummaries(activeEnvs.map((e) => usageByEnv.get(e.id)));
    const usage = summarizeUsageBuckets(mergedUsageSummary);
    const perHostRows =
      multiHost && selectedEnvId === "all"
        ? envClients.map((env) => {
            const hostUsage = summarizeUsageBuckets(usageByEnv.get(env.id) ?? null);
            return {
              id: env.id,
              label: env.label,
              costUsd: hostUsage.totalCostUsd,
              cacheSavingsUsd: hostUsage.cacheSavingsUsd,
              totalTokens: hostUsage.totalTokens,
              sessions: hostUsage.totalSessions,
            };
          })
        : [];
    const headerEnvLabel = formatTabHostLabel(envClients, selectedEnvId);
    const errorMessages = [sessionError, limitsError, usageError].filter((msg): msg is string =>
      Boolean(msg),
    );
    const errorBannerText = errorMessages.length > 0 ? errorMessages.join(" · ") : null;

    surface.render({
      main: (
        <col key="lim_root" gap="sm">
          <row key="lim_head" gap="sm" align="center">
            <text key="lim_title" spans={[{ t: "Limits & Usage", s: "title" }]} />
            <badge key="lim_env" tone="muted">
              {headerEnvLabel}
            </badge>
            <tabs
              key="lim_range"
              variant="segmented"
              active={range}
              items={[
                { id: "today", label: "Today" },
                { id: "7d", label: "7 days" },
                { id: "30d", label: "30 days" },
              ]}
              onSelect={(ev) => {
                if (ev.item === "today" || ev.item === "7d" || ev.item === "30d") {
                  range = ev.item;
                  void loadUsage(false);
                }
              }}
            />
            {renderHostFilterTabs({
              key: "lim_hosts",
              envClients,
              selectedEnvId,
              onSelect: (id) => {
                selectedEnvId = id;
                render();
              },
            })}
            <spacer key="sp" grow={1} />
            <buttons key="lim_btns">
              <button
                key="btn_mode"
                size="sm"
                variant="quiet"
                on={showUsed}
                onClick={() => {
                  showUsed = !showUsed;
                  render();
                }}
              >
                {showUsed ? "Showing Used %" : "Showing Left %"}
              </button>
              <button
                key="btn_ref"
                size="sm"
                variant="default"
                icon="repeat"
                disabled={loadingLimits || loadingUsage}
                onClick={() => {
                  void refreshLimits(true);
                  void loadUsage(true);
                }}
              >
                Refresh
              </button>
            </buttons>
          </row>

          {errorBannerText ? (
            <card key="lim_err" head="Error" tone="error">
              <text key="em">{errorBannerText}</text>
            </card>
          ) : null}

          <scroll key="lim_scroll" grow={1} gap="md">
            <section
              key="sec_limits"
              head={loadingLimits ? "Provider rate limits (refreshing…)" : "Provider rate limits"}
            >
              {groups.length === 0 ? (
                <empty
                  key="lim_empty"
                  title="No provider rate limits reported"
                  text="Press Refresh (r) to probe enabled providers, or sign in to a provider that exposes quota windows."
                />
              ) : (
                <col key="lim_groups" gap="sm">
                  {groups.map((g) => (
                    <card key={g.id} head={g.subtitle ? `${g.title} · ${g.subtitle}` : g.title}>
                      <col key="gc" gap="sm">
                        {g.windows.map((w) => {
                          const rightParts = [`${w.displayPercent}% ${showUsed ? "used" : "left"}`];
                          if (w.pace === "ahead") rightParts.push("ahead of pace");
                          else if (w.pace === "under") rightParts.push("under pace");
                          const hasLiveCountdown = w.resetsInMs !== null && w.resetsInMs > 0;
                          if (!hasLiveCountdown && w.resetsText) {
                            rightParts.push(w.resetsText);
                          }
                          return (
                            <col key={w.id} gap="none">
                              <row key="wh" gap="xs" align="center">
                                <text key="wl">{w.label}</text>
                                <spacer key="wsp" grow={1} />
                                <text key="wp" tone="muted">
                                  {rightParts.join(" · ")}
                                </text>
                                {hasLiveCountdown ? (
                                  <>
                                    <text key="wr_lbl" tone="muted">
                                      · resets in
                                    </text>
                                    <elapsed key="wr_el" age={-w.resetsInMs!} format="short" />
                                  </>
                                ) : null}
                              </row>
                              <meter
                                key="wm"
                                size="md"
                                value={w.displayPercent / 100}
                                {...(showUsed ? { thresholds: { warn: 0.75, bad: 0.9 } } : {})}
                                {...(w.paceTickAt !== null
                                  ? {
                                      marks: [
                                        {
                                          at: Math.max(0.01, Math.min(0.99, w.paceTickAt)),
                                          tone:
                                            w.pace === "ahead"
                                              ? ("warn" as const)
                                              : ("muted" as const),
                                          title:
                                            w.pace === "ahead"
                                              ? "Ahead of pace"
                                              : w.pace === "under"
                                                ? "Under pace"
                                                : "On pace",
                                        },
                                      ],
                                    }
                                  : {})}
                              />
                            </col>
                          );
                        })}
                        {g.unavailableMessage ? (
                          <text key="unavail" tone="muted">
                            {g.unavailableMessage}
                          </text>
                        ) : null}
                        {g.needsUsageAccess ? (
                          <text key="access" tone="warning">
                            Usage access not granted yet for this provider in T3 Code settings.
                          </text>
                        ) : null}
                        {g.resetCreditsCount > 0 ? (
                          <badge key="credits" tone="accent">
                            {`${g.resetCreditsCount} reset credit${g.resetCreditsCount === 1 ? "" : "s"} available`}
                          </badge>
                        ) : null}
                      </col>
                    </card>
                  ))}
                </col>
              )}
            </section>

            <section
              key="sec_usage"
              head={
                loadingUsage ? `Spend & tokens (${range}, loading…)` : `Spend & tokens (${range})`
              }
            >
              <col key="us_col" gap="sm">
                <stats
                  key="us_stats"
                  items={[
                    {
                      label: "Total spend",
                      value: formatUsd(usage.totalCostUsd),
                      tone: "accent",
                    },
                    {
                      label: "Cache savings",
                      value: formatUsd(usage.cacheSavingsUsd),
                      tone: usage.cacheSavingsUsd > 0 ? "success" : "muted",
                    },
                    {
                      label: "Total tokens",
                      value: formatTokensCompact(usage.totalTokens),
                    },
                    {
                      label: "Sessions",
                      value: String(usage.totalSessions),
                    },
                  ]}
                />

                {usage.dailySeries.length > 1
                  ? (() => {
                      const avgDailyUsd = usage.totalCostUsd / usage.dailySeries.length;
                      return (
                        <card key="us_chart_card" head="Daily spend">
                          <chart
                            key="us_chart"
                            kind="area"
                            size="md"
                            unit="$"
                            labels={usage.dailySeries.map((d) => d.label)}
                            series={usage.dailySeries}
                            marks={
                              avgDailyUsd > 0
                                ? [
                                    {
                                      value: avgDailyUsd,
                                      tone: "muted",
                                      title: `Daily avg ${formatUsd(avgDailyUsd)}`,
                                    },
                                  ]
                                : undefined
                            }
                          />
                        </card>
                      );
                    })()
                  : null}

                {perHostRows.length > 1 ? (
                  <card key="us_host_card" head="Spend by host">
                    <table
                      key="us_host_tbl"
                      cols={[
                        { id: "host", head: "Host", grow: 1 },
                        { id: "sessions", head: "Sessions" },
                        { id: "tokens", head: "Tokens" },
                        { id: "saved", head: "Cache savings" },
                        { id: "cost", head: "Spend" },
                      ]}
                      rows={perHostRows.map((h) => ({
                        id: h.id,
                        cells: {
                          host: h.label,
                          sessions: String(h.sessions),
                          tokens: formatTokensCompact(h.totalTokens),
                          saved: formatUsd(h.cacheSavingsUsd),
                          cost: formatUsd(h.costUsd),
                        },
                      }))}
                    />
                  </card>
                ) : null}

                {loadingUsage && mergedUsageSummary === null ? (
                  <skeleton key="us_skel" shape="rows" rows={4} />
                ) : (
                  <table
                    key="us_tbl"
                    empty="No token usage recorded for this range."
                    cols={[
                      { id: "model", head: "Model", mono: true, grow: 1 },
                      { id: "provider", head: "Provider" },
                      { id: "input", head: "Input" },
                      { id: "cached", head: "Cached" },
                      { id: "output", head: "Output" },
                      { id: "cost", head: "Spend" },
                    ]}
                    rows={usage.modelRows.slice(0, 20).map((row) => ({
                      id: row.key,
                      cells: {
                        model: row.model,
                        provider: row.provider,
                        input: formatTokensCompact(row.inputTokens),
                        cached: formatTokensCompact(row.cachedTokens),
                        output: formatTokensCompact(row.outputTokens),
                        cost: formatUsd(row.costUsd),
                      },
                    }))}
                  />
                )}
              </col>
            </section>
          </scroll>
        </col>
      ),
      dock: renderTabDock({
        prefix: "lim",
        icon: "gauge",
        statusLabel: `T3 Code Limits & Usage · ${headerEnvLabel}`,
        hint: multiHost
          ? "r refresh · u left/used · h host · 1/2/3 range · q close"
          : "r refresh · u left/used · q / Ctrl+C close",
        toast: null,
      }),
    });
  };

  render();
  // Kick off live server config + usage summary fetch across all connected hosts immediately
  void Promise.allSettled(
    envClients.map(async (env) => {
      const cfg = await env.client.getServerConfig();
      configsByEnv.set(env.id, cfg);
    }),
  ).then(() => {
    render();
    return refreshLimits(false);
  });
  void loadUsage(false);

  // Keep countdown timers fresh every 30s
  const tick = setInterval(() => render(), 30_000);

  try {
    await runTabEventLoop(session, {
      onError: (msg) => {
        sessionError = msg;
        render();
      },
      onKey: (key) => {
        if (key.ctrl || key.alt || key.meta) return;
        if (key.text === "r") {
          void refreshLimits(true);
          void loadUsage(true);
        } else if (key.text === "u") {
          showUsed = !showUsed;
          render();
        } else if (multiHost && key.text === "h") {
          selectedEnvId = cycleTabHostId(envClients, selectedEnvId);
          render();
        } else if (key.text === "1" || key.text === "2" || key.text === "3") {
          range = key.text === "1" ? "today" : key.text === "2" ? "7d" : "30d";
          void loadUsage(false);
        }
      },
    });
  } finally {
    clearInterval(tick);
    await session.close();
  }
}
