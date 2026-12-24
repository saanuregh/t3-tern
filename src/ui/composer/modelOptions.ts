import {
  formatIsoTimestamp,
  type ModelSelection,
  type OrchestrationV2PromptSuggestion,
  type OrchestrationV2Run,
  type OrchestrationV2ThreadProjection,
  type ProviderOptionChoice,
  type ProviderOptionDescriptor,
  type ProviderOptionSelection,
  type RunId,
  type RuntimeMode,
  type SelectProviderOptionDescriptor,
  type ServerConfig,
  type ThreadTokenUsageSnapshot,
} from "../../t3/contracts.ts";
import {
  deriveLatestContextWindowSnapshot,
  getDescriptorStringValue,
  isReasoningSelect,
  keptProviderTurns,
  latestProviderTurnTokenUsage,
  resolveModelShortName,
  selectableProviderOptionChoices,
} from "../../t3/helpers.ts";

function formatCompactTokens(tokens: number): string {
  if (tokens >= 1_000_000) {
    return `${(tokens / 1_000_000).toFixed(tokens % 1_000_000 === 0 ? 0 : 1)}M`;
  }
  if (tokens >= 1_000) return `${Math.round(tokens / 1_000)}k`;
  return String(tokens);
}

export function deriveContextMeterAndUsage(projection: OrchestrationV2ThreadProjection | null): {
  readonly meter: {
    readonly value: number;
    readonly label: string;
    readonly total?: string;
  } | null;
  readonly usage: ThreadTokenUsageSnapshot | null;
} {
  if (!projection) return { meter: null, usage: null };
  try {
    const rawProviderThread =
      projection.providerThreads.find((pt) => pt.id === projection.thread.activeProviderThreadId) ??
      projection.providerThreads.at(-1) ??
      null;

    const activeProviderThread = rawProviderThread
      ? {
          ...rawProviderThread,
          updatedAt: formatIsoTimestamp(rawProviderThread.updatedAt),
        }
      : null;

    const turns = keptProviderTurns(projection);
    const liveUsage = latestProviderTurnTokenUsage(turns, projection, activeProviderThread);
    const usage: ThreadTokenUsageSnapshot | null =
      liveUsage && typeof liveUsage.usedTokens === "number"
        ? liveUsage
        : activeProviderThread?.contextUsage &&
            typeof activeProviderThread.contextUsage.usedTokens === "number"
          ? activeProviderThread.contextUsage
          : null;

    const normalizedItems = projection.visibleTurnItems.map((entry) => {
      if (entry.item.type !== "compaction") return entry;
      const updatedAt = formatIsoTimestamp(entry.item.updatedAt);
      const completedAt =
        entry.item.completedAt != null ? formatIsoTimestamp(entry.item.completedAt) : undefined;
      return {
        ...entry,
        item: {
          ...entry.item,
          updatedAt,
          ...(completedAt !== undefined ? { completedAt } : {}),
        },
      };
    });

    const snapshot = deriveLatestContextWindowSnapshot(
      normalizedItems,
      liveUsage,
      activeProviderThread,
    );
    if (!snapshot || snapshot.usedPercentage === null) return { meter: null, usage };

    const ratio = Math.max(0, Math.min(1, snapshot.usedPercentage / 100));
    const pct = Math.round(snapshot.usedPercentage);
    return {
      meter: {
        value: ratio,
        label: `${pct}%`,
        ...(snapshot.maxTokens ? { total: formatCompactTokens(snapshot.maxTokens) } : {}),
      },
      usage,
    };
  } catch {
    return { meter: null, usage: null };
  }
}

export function deriveContextUsageSnapshot(
  projection: OrchestrationV2ThreadProjection | null,
): ThreadTokenUsageSnapshot | null {
  return deriveContextMeterAndUsage(projection).usage;
}

export function deriveContextMeterProps(projection: OrchestrationV2ThreadProjection | null): {
  readonly value: number;
  readonly label: string;
  readonly total?: string;
} | null {
  return deriveContextMeterAndUsage(projection).meter;
}

export type EffortGlyphLevel =
  "auto" | "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max" | "persistent";

export interface ResolvedEffortControl {
  readonly descriptor: SelectProviderOptionDescriptor;
  readonly choices: readonly ProviderOptionChoice[];
  readonly currentId: string;
  readonly currentLabel: string;
  readonly glyphLevel: EffortGlyphLevel;
  /** Distinct Tern effort glyph levels selectable for this model (used by phone composer chip). */
  readonly glyphLevels: readonly EffortGlyphLevel[];
}

export function mapEffortToGlyphLevel(raw: string | null | undefined): EffortGlyphLevel {
  if (!raw) return "auto";
  const v = raw
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/g, "");
  if (v === "off" || v === "none" || v === "disabled" || v === "0") return "off";
  if (v === "minimal" || v === "min") return "minimal";
  if (v === "low" || v === "light" || v === "fast") return "low";
  if (v === "medium" || v === "med" || v === "moderate" || v === "normal" || v === "balanced") {
    return "medium";
  }
  if (v === "high" || v === "deep") return "high";
  if (v === "xhigh" || v === "extrahigh" || v === "veryhigh" || v === "extra") return "xhigh";
  if (v === "max" || v === "maximum" || v === "full" || v === "ultrathink") return "max";
  if (v === "persistent" || v === "unlimited" || v === "infinite") return "persistent";
  return "auto";
}

/**
 * Maps a model's effort choice ID to a Tern `<effort>` glyph level while accounting for
 * the model's full choice ladder: when a model tops out at `xhigh` / `Extra` with no
 * separate `max` or `persistent` tier above it (e.g. Antigravity Gemini Neon/Helium/Hydrogen),
 * that top step renders as Tern's blazing `max` glyph instead of a 5/6 `xhigh` ring.
 */
export function resolveChoiceGlyphLevel(
  choiceId: string | null | undefined,
  choices: readonly ProviderOptionChoice[],
): EffortGlyphLevel {
  const base = mapEffortToGlyphLevel(choiceId);
  if (base !== "xhigh") return base;
  const hasHigherTier = choices.some((c) => {
    const lvl = mapEffortToGlyphLevel(c.id);
    return lvl === "max" || lvl === "persistent";
  });
  return hasHigherTier ? "xhigh" : "max";
}

function normalizeModelOptions(options: unknown): ProviderOptionSelection[] {
  if (Array.isArray(options)) {
    return options.filter(
      (entry): entry is ProviderOptionSelection =>
        entry !== null &&
        typeof entry === "object" &&
        typeof (entry as { id?: unknown }).id === "string" &&
        (typeof (entry as { value?: unknown }).value === "string" ||
          typeof (entry as { value?: unknown }).value === "boolean"),
    );
  }
  if (options && typeof options === "object") {
    const out: ProviderOptionSelection[] = [];
    for (const [id, value] of Object.entries(options as Record<string, unknown>)) {
      if (typeof value === "string" || typeof value === "boolean") {
        out.push({ id, value });
      }
    }
    return out;
  }
  return [];
}

function normalizeModelSelection(modelSelection: ModelSelection): ModelSelection {
  if (modelSelection.options === undefined) return modelSelection;
  return {
    ...modelSelection,
    options: normalizeModelOptions(modelSelection.options),
  };
}

export function resolveEffortControl(
  serverConfig: ServerConfig,
  modelSelection: ModelSelection | null | undefined,
): ResolvedEffortControl | null {
  if (!modelSelection) return null;
  const normalizedSelection = normalizeModelSelection(modelSelection);
  const provider = serverConfig.providers.find(
    (p) => p.instanceId === normalizedSelection.instanceId,
  );
  if (!provider) return null;

  const model =
    provider.models.find((m) => m.slug === normalizedSelection.model) ??
    provider.models.find((m) => m.aliases?.includes(normalizedSelection.model));
  const caps = model?.capabilities;
  const profiles = (
    serverConfig as unknown as {
      readonly modelCapabilityProfiles?: Record<string, readonly ProviderOptionDescriptor[]>;
    }
  ).modelCapabilityProfiles;
  const descriptors =
    caps?.optionDescriptors ??
    (caps?.optionProfileId && profiles ? profiles[caps.optionProfileId] : undefined) ??
    [];

  const descriptor = descriptors.find((d): d is SelectProviderOptionDescriptor =>
    isReasoningSelect(d),
  );
  if (!descriptor) return null;

  const choices = selectableProviderOptionChoices(descriptor);
  if (choices.length === 0) return null;

  const hit = normalizedSelection.options?.find((o) => o.id === descriptor.id);
  const explicitOptionValue = typeof hit?.value === "string" ? hit.value : null;
  const rawCurrent =
    explicitOptionValue ?? getDescriptorStringValue(descriptor, normalizedSelection);
  const matched =
    choices.find((c) => c.id === rawCurrent) ?? choices.find((c) => c.isDefault) ?? choices[0]!;

  const glyphLevels: EffortGlyphLevel[] = [];
  for (const choice of choices) {
    const lvl = resolveChoiceGlyphLevel(choice.id, choices);
    if (!glyphLevels.includes(lvl)) glyphLevels.push(lvl);
  }

  return {
    descriptor,
    choices,
    currentId: matched.id,
    currentLabel: matched.label,
    glyphLevel: resolveChoiceGlyphLevel(matched.id, choices),
    glyphLevels,
  };
}

export function applyEffortChoice(
  modelSelection: ModelSelection,
  descriptor: SelectProviderOptionDescriptor,
  choiceId: string,
): ModelSelection {
  const existing = normalizeModelOptions(modelSelection.options);
  const nextOptions: ProviderOptionSelection[] = [
    ...existing.filter((entry) => entry.id !== descriptor.id),
    { id: descriptor.id, value: choiceId },
  ];
  return {
    instanceId: modelSelection.instanceId,
    model: modelSelection.model,
    options: nextOptions,
  };
}

export interface ResolvedFastModeControl {
  readonly descriptorId: string;
  readonly kind: "boolean" | "select";
  readonly active: boolean;
  readonly activeValue: string | boolean;
  readonly inactiveValue: string | boolean;
  readonly label: string;
}

export function resolveModelDisplayLabel(
  serverConfig: ServerConfig,
  modelSelection: ModelSelection | null | undefined,
): string {
  if (!modelSelection) return "—";
  const provider = serverConfig.providers.find((p) => p.instanceId === modelSelection.instanceId);
  const model =
    provider?.models.find((m) => m.slug === modelSelection.model) ??
    provider?.models.find((m) => m.aliases?.includes(modelSelection.model));
  if (!model) return modelSelection.model;
  const shortName = resolveModelShortName(model, provider?.driver);
  const raw = shortName ?? model.shortName ?? model.name ?? modelSelection.model;
  const sub = model.subProvider?.trim();
  if (sub) {
    const escaped = sub.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const stripped = raw.replace(new RegExp(`^${escaped}(?:\\s*[.:/-]\\s*|\\s+)`, "iu"), "").trim();
    if (stripped.length > 0) return stripped;
  }
  return raw;
}

export function resolveFastModeControl(
  serverConfig: ServerConfig,
  modelSelection: ModelSelection | null | undefined,
): ResolvedFastModeControl | null {
  if (!modelSelection) return null;
  const normalizedSelection = normalizeModelSelection(modelSelection);
  const provider = serverConfig.providers.find(
    (p) => p.instanceId === normalizedSelection.instanceId,
  );
  const model =
    provider?.models.find((m) => m.slug === normalizedSelection.model) ??
    provider?.models.find((m) => m.aliases?.includes(normalizedSelection.model));
  const caps = model?.capabilities;
  const profiles = (
    serverConfig as unknown as {
      readonly modelCapabilityProfiles?: Record<string, readonly ProviderOptionDescriptor[]>;
    }
  ).modelCapabilityProfiles;
  const descriptors =
    caps?.optionDescriptors ??
    (caps?.optionProfileId && profiles ? profiles[caps.optionProfileId] : undefined) ??
    [];

  const readExplicit = (id: string): string | boolean | undefined =>
    normalizedSelection.options?.find((o) => o.id === id)?.value;

  const fastBool = descriptors.find((d) => d.type === "boolean" && d.id === "fastMode");
  if (fastBool && fastBool.type === "boolean") {
    const explicit = readExplicit("fastMode");
    const active = typeof explicit === "boolean" ? explicit : fastBool.currentValue === true;
    return {
      descriptorId: "fastMode",
      kind: "boolean",
      active,
      activeValue: true,
      inactiveValue: false,
      label: "Fast",
    };
  }

  const tierSelect = descriptors.find((d) => d.type === "select" && d.id === "serviceTier");
  if (tierSelect && tierSelect.type === "select") {
    const fastChoice = tierSelect.options.find(
      (o) => o.id === "fast" || o.id === "priority" || o.id === "ultrafast",
    );
    const defaultChoice =
      tierSelect.options.find((o) => o.id === "default" || o.isDefault) ?? tierSelect.options[0];
    if (fastChoice && defaultChoice && fastChoice.id !== defaultChoice.id) {
      const explicit = readExplicit("serviceTier");
      const current =
        typeof explicit === "string" ? explicit : (tierSelect.currentValue ?? defaultChoice.id);
      return {
        descriptorId: "serviceTier",
        kind: "select",
        active: current === fastChoice.id,
        activeValue: fastChoice.id,
        inactiveValue: defaultChoice.id,
        label: fastChoice.label || "Fast",
      };
    }
  }

  return null;
}

export function applyFastModeToggle(
  modelSelection: ModelSelection,
  control: ResolvedFastModeControl,
): ModelSelection {
  const existing = normalizeModelOptions(modelSelection.options);
  const nextValue = control.active ? control.inactiveValue : control.activeValue;
  const nextOptions: ProviderOptionSelection[] = [
    ...existing.filter((entry) => entry.id !== control.descriptorId),
    { id: control.descriptorId, value: nextValue },
  ];
  return {
    instanceId: modelSelection.instanceId,
    model: modelSelection.model,
    options: nextOptions,
  };
}

export type ResolvedExtraModelOption =
  | {
      readonly kind: "boolean";
      readonly id: string;
      readonly label: string;
      readonly description?: string;
      readonly value: boolean;
    }
  | {
      readonly kind: "select";
      readonly id: string;
      readonly label: string;
      readonly description?: string;
      readonly choices: readonly ProviderOptionChoice[];
      readonly currentId: string;
      readonly currentLabel: string;
    };

export function resolveExtraModelOptions(
  serverConfig: ServerConfig,
  modelSelection: ModelSelection | null | undefined,
): ResolvedExtraModelOption[] {
  if (!modelSelection) return [];
  const normalizedSelection = normalizeModelSelection(modelSelection);
  const provider = serverConfig.providers.find(
    (p) => p.instanceId === normalizedSelection.instanceId,
  );
  const model =
    provider?.models.find((m) => m.slug === normalizedSelection.model) ??
    provider?.models.find((m) => m.aliases?.includes(normalizedSelection.model));
  const caps = model?.capabilities;
  const profiles = (
    serverConfig as unknown as {
      readonly modelCapabilityProfiles?: Record<string, readonly ProviderOptionDescriptor[]>;
    }
  ).modelCapabilityProfiles;
  const descriptors =
    caps?.optionDescriptors ??
    (caps?.optionProfileId && profiles ? profiles[caps.optionProfileId] : undefined) ??
    [];
  if (descriptors.length === 0) return [];

  const effortId = resolveEffortControl(serverConfig, normalizedSelection)?.descriptor.id;
  const fastId = resolveFastModeControl(serverConfig, normalizedSelection)?.descriptorId;

  const readExplicit = (id: string): string | boolean | undefined =>
    normalizedSelection.options?.find((e) => e.id === id)?.value;

  const results: ResolvedExtraModelOption[] = [];
  for (const desc of descriptors) {
    if (desc.id === effortId || desc.id === fastId) continue;
    if (desc.type === "boolean") {
      const explicit = readExplicit(desc.id);
      const value = typeof explicit === "boolean" ? explicit : desc.currentValue === true;
      results.push({
        kind: "boolean",
        id: desc.id,
        label: desc.label || desc.id,
        description: desc.description,
        value,
      });
    } else if (desc.type === "select") {
      const choices = selectableProviderOptionChoices(desc);
      if (choices.length <= 1) continue;
      const explicit = readExplicit(desc.id);
      const rawCurrent =
        typeof explicit === "string"
          ? explicit
          : getDescriptorStringValue(desc, normalizedSelection);
      const matched =
        choices.find((c) => c.id === rawCurrent) ?? choices.find((c) => c.isDefault) ?? choices[0]!;
      results.push({
        kind: "select",
        id: desc.id,
        label: desc.label || desc.id,
        description: desc.description,
        choices,
        currentId: matched.id,
        currentLabel: matched.label,
      });
    }
  }
  return results;
}

export function applyModelOptionValue(
  modelSelection: ModelSelection,
  optionId: string,
  value: string | boolean,
): ModelSelection {
  const existing = normalizeModelOptions(modelSelection.options);
  const nextOptions: ProviderOptionSelection[] = [
    ...existing.filter((entry) => entry.id !== optionId),
    { id: optionId, value },
  ];
  return {
    instanceId: modelSelection.instanceId,
    model: modelSelection.model,
    options: nextOptions,
  };
}

export interface ResolvedProviderCapabilities {
  readonly supportedRuntimeModes: readonly RuntimeMode[];
  readonly supportsPlanMode: boolean;
}

const ALL_RUNTIME_MODES: readonly RuntimeMode[] = [
  "approval-required",
  "auto-accept-edits",
  "auto",
  "full-access",
];

export interface ResolveVisiblePromptSuggestionInput {
  readonly suggestion: OrchestrationV2PromptSuggestion;
  readonly enabled?: boolean;
  readonly dismissedRunIds?: ReadonlySet<string>;
  readonly runs?: readonly OrchestrationV2Run[];
  readonly latestRunId?: string | null;
  readonly latestRunStatus?: string | null;
  readonly isRunning: boolean;
  readonly isDraftMode: boolean;
  readonly draftLaunching?: boolean;
  readonly draftText: string;
  readonly hasPendingAttachments?: boolean;
  readonly hasPendingAsk?: boolean;
}

/**
 * Mirrors T3 Code's `visiblePromptSuggestion` rules:
 * - Requires `promptSuggestionsEnabled !== false`, non-empty text, empty idle composer, no pending
 *   attachments or interactive approval/question card, and not dismissed for this `runId`.
 * - When thread runs are loaded, the suggestion must belong to the latest non-rolled-back run and
 *   that run must have status `"completed"` (never show stale suggestions from earlier/failed runs).
 */
export function resolveVisiblePromptSuggestion(
  input: ResolveVisiblePromptSuggestionInput,
): { readonly runId: RunId; readonly text: string } | null {
  if (input.enabled === false) return null;
  const suggestion = input.suggestion;
  if (!suggestion || suggestion.text.trim().length === 0) return null;
  if (
    input.isRunning ||
    input.isDraftMode ||
    input.draftLaunching ||
    input.draftText.length > 0 ||
    input.hasPendingAttachments ||
    input.hasPendingAsk
  ) {
    return null;
  }
  if (input.dismissedRunIds?.has(suggestion.runId)) return null;

  if (input.runs && input.runs.length > 0) {
    let latest: OrchestrationV2Run | null = null;
    for (let i = input.runs.length - 1; i >= 0; i -= 1) {
      const r = input.runs[i]!;
      if (r.status !== "rolled_back") {
        latest = r;
        break;
      }
    }
    if (!latest || latest.id !== suggestion.runId || latest.status !== "completed") {
      return null;
    }
  } else if (input.latestRunId) {
    if (input.latestRunId !== suggestion.runId) return null;
    if (input.latestRunStatus && input.latestRunStatus !== "completed") return null;
  }

  return { runId: suggestion.runId, text: suggestion.text };
}

export function resolveProviderCapabilities(
  serverConfig: ServerConfig,
  modelSelection: ModelSelection | null | undefined,
): ResolvedProviderCapabilities {
  const provider = modelSelection
    ? serverConfig.providers.find((p) => p.instanceId === modelSelection.instanceId)
    : undefined;
  const supportedRuntimeModes =
    provider?.supportedRuntimeModes && provider.supportedRuntimeModes.length > 0
      ? provider.supportedRuntimeModes
      : ALL_RUNTIME_MODES;
  const supportsPlanMode = provider?.showInteractionModeToggle !== false;
  return { supportedRuntimeModes, supportsPlanMode };
}

export function shortRuntimeModeLabel(
  mode: RuntimeMode,
  supportedModes?: readonly RuntimeMode[],
): string {
  switch (mode) {
    case "approval-required":
      return "Ask";
    case "auto-accept-edits":
      return supportedModes?.includes("auto") ? "Auto edits" : "Auto";
    case "auto":
      return "Auto";
    case "full-access":
      return "Full";
    default:
      return mode;
  }
}

const CANONICAL_DRIVER_NAMES: readonly (readonly [RegExp, string])[] = [
  [/claude|anthropic/i, "Claude"],
  [/antigravity/i, "Antigravity"],
  [/codex/i, "Codex"],
  [/openai/i, "OpenAI"],
  [/copilot/i, "Copilot"],
  [/cursor/i, "Cursor"],
  [/gemini/i, "Gemini"],
  [/opencode/i, "OpenCode"],
  [/kiro/i, "Kiro"],
];

/**
 * Returns a concise account discriminator for the composer model pill (e.g. "Personal" for
 * "Claude Personal" when multiple Claude accounts exist), or undefined for the default/unambiguous
 * provider so the pill stays uncluttered without redundant uppercase abbreviations like "CLA".
 */
export function resolveComposerProviderQualifier(
  provider:
    | {
        readonly driver: string;
        readonly displayName?: string;
        readonly badgeLabel?: string;
      }
    | undefined,
  sameDriverCount: number,
): string | undefined {
  if (!provider) return undefined;
  const display = (provider.displayName ?? "").trim();
  const badge = (provider.badgeLabel ?? "").trim();
  const canonical =
    CANONICAL_DRIVER_NAMES.find(([re]) => re.test(provider.driver) || re.test(display))?.[1] ?? "";

  if (sameDriverCount <= 1) {
    if (
      badge &&
      badge.toLowerCase() !== display.toLowerCase() &&
      badge.toLowerCase() !== canonical.toLowerCase()
    ) {
      return badge.slice(0, 12);
    }
    return undefined;
  }

  const candidate = display || badge;
  if (!candidate) return undefined;
  if (canonical) {
    if (candidate.toLowerCase() === canonical.toLowerCase()) return undefined;
    const stripped = candidate.replace(new RegExp(`^${canonical}[\\s·:/-]+`, "i"), "").trim();
    if (stripped.length > 0) return stripped.slice(0, 12);
  }
  return candidate.slice(0, 12);
}

/**
 * Maps a non-default account qualifier (e.g. "Personal", "Work", "API") to a compact Tern icon
 * name so the composer model pill stays narrow instead of printing full words.
 */
export function resolveComposerProviderQualifierIcon(
  qualifier: string | undefined,
): string | undefined {
  const q = qualifier?.trim().toLowerCase();
  if (!q) return undefined;
  if (/\b(work|team|org|corp|company|enterprise|office|business)\b/.test(q)) return "users";
  if (/\b(api|key|token)\b/.test(q)) return "key";
  if (/\b(local|dev|laptop)\b/.test(q)) return "laptop";
  if (/\b(cloud|remote|server|prod)\b/.test(q)) return "server";
  if (/\b(pro|max|plus|fast|turbo)\b/.test(q)) return "bolt";
  return "user";
}
