import type { EditEvent, JSX, PickerGroup, PickerItem } from "@stencil-hq/tern";
import type {
  OrchestrationProjectShell,
  OrchestrationV2ThreadShell,
  ProjectEntry,
  ProjectId,
  ProviderInteractionMode,
  RuntimeMode,
} from "../../t3/contracts.ts";
export { renderBranchAndPrSheet, renderRemoteFileSheet } from "./sheets.tsx";

import { isActiveRunStatus, type ModelChoice } from "../../t3/backend.ts";
import {
  resolveProviderInstanceVisual,
  resolveProviderVisual,
  type ProviderInstanceBadgeInput,
} from "../../t3/inbox.ts";
import { applyNativeEdit, createDraft } from "../composer/draft.ts";
import type { MentionCandidate } from "../composer/mentions.ts";
import { resolveChoiceGlyphLevel } from "../composer/modelOptions.ts";
import {
  resolveEffortControl,
  resolveExtraModelOptions,
  resolveFastModeControl,
  type ResolvedEffortControl,
  type ResolvedExtraModelOption,
  type ResolvedFastModeControl,
} from "../composer/ompDock.tsx";
import {
  filterPaletteItems,
  type PaletteItem,
  type SecretFieldDescriptor,
} from "../keys/sheets.ts";
import { withTspProps } from "../tern/tspProps.ts";

export const RUNTIME_MODES: readonly {
  readonly id: RuntimeMode;
  readonly label: string;
  readonly detail: string;
}[] = [
  {
    id: "approval-required",
    label: "Supervised",
    detail: "Ask before commands and file changes",
  },
  {
    id: "auto-accept-edits",
    label: "Auto-accept edits",
    detail: "Auto-approve edits, ask before other actions",
  },
  {
    id: "auto",
    label: "Auto",
    detail: "Supported providers approve routine actions; others still ask",
  },
  {
    id: "full-access",
    label: "Full access",
    detail: "Allow commands and edits without prompts",
  },
];

export function threadStatusBadge(thread: OrchestrationV2ThreadShell): {
  readonly text: string;
  readonly tone: "warning" | "accent" | "muted" | "error";
} {
  if (thread.pendingRuntimeRequest !== null) {
    return { text: "Needs you", tone: "warning" };
  }
  if (isActiveRunStatus(thread.status)) {
    return { text: thread.status, tone: "accent" };
  }
  if (thread.lastError) {
    return { text: "Error", tone: "error" };
  }
  if (thread.settledAt) {
    return { text: "Settled", tone: "muted" };
  }
  return { text: "Idle", tone: "muted" };
}

export function sortThreadsForPicker(
  threads: ReadonlyArray<OrchestrationV2ThreadShell>,
): OrchestrationV2ThreadShell[] {
  return [...threads].sort((a, b) => {
    const aBlocked = a.pendingRuntimeRequest !== null ? 1 : 0;
    const bBlocked = b.pendingRuntimeRequest !== null ? 1 : 0;
    if (aBlocked !== bBlocked) return bBlocked - aBlocked;
    const aRunning = isActiveRunStatus(a.status) ? 1 : 0;
    const bRunning = isActiveRunStatus(b.status) ? 1 : 0;
    if (aRunning !== bRunning) return bRunning - aRunning;
    return String(b.updatedAt).localeCompare(String(a.updatedAt));
  });
}

function providerMarkForModel(m: ModelChoice): {
  readonly text: string;
  readonly seed: string;
  readonly icon?: string;
} {
  const initials =
    m.providerLabel
      .replace(/[^A-Za-z0-9]/g, "")
      .slice(0, 2)
      .toUpperCase() || "AI";
  const { icon } = resolveProviderVisual(m.driver || m.providerLabel, {
    displayName: m.providerLabel,
    model: m.model,
  });
  if (icon.startsWith("provider:")) {
    return { icon, text: initials, seed: m.providerLabel };
  }
  return { text: initials, seed: m.providerLabel };
}

function isRedundantModelSlug(name: string, slug: string): boolean {
  const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "");
  return norm(name) === norm(slug);
}

function toModelPickerItem(
  m: ModelChoice,
  allProviders: readonly ProviderInstanceBadgeInput[],
): PickerItem {
  const { mark } = resolveProviderInstanceVisual(
    {
      instanceId: m.providerInstanceId,
      driver: m.driver || m.providerLabel,
      enabled: true,
      displayName: m.providerLabel,
      badgeLabel: m.providerBadgeLabel,
      accentColor: m.providerAccentColor,
    },
    allProviders,
    { model: m.model },
  );
  return {
    id: m.id,
    label: m.name,
    detail: !isRedundantModelSlug(m.name, m.model) ? m.model : undefined,
    mark: providerMarkForModel(m),
    badges: mark ? [{ text: mark, tone: "muted", title: m.providerLabel }] : undefined,
    dot: m.ready ? undefined : "muted",
    disabled: !m.ready ? "Provider not ready" : undefined,
  } as PickerItem;
}

export interface ModelProviderGroup {
  readonly id: string;
  readonly label: string;
  readonly models: ModelChoice[];
}

export function orderModelGroups(
  models: readonly ModelChoice[],
  currentModelId: string | undefined,
): ModelProviderGroup[] {
  const groups: ModelProviderGroup[] = [];
  const providerMap = new Map<string, ModelChoice[]>();
  for (const m of models) {
    let bucket = providerMap.get(m.providerLabel);
    if (!bucket) {
      bucket = [];
      providerMap.set(m.providerLabel, bucket);
      groups.push({ id: m.providerLabel, label: m.providerLabel, models: bucket });
    }
    bucket.push(m);
  }
  if (currentModelId) {
    const activeIdx = groups.findIndex((g) => g.models.some((m) => m.id === currentModelId));
    if (activeIdx > 0) {
      const [activeGroup] = groups.splice(activeIdx, 1);
      if (activeGroup) groups.unshift(activeGroup);
    }
  }
  return groups;
}

export function filterModelsForPicker(
  models: readonly ModelChoice[],
  scope: string | undefined,
  query: string,
  currentModelId: string | undefined,
): {
  readonly groups: ModelProviderGroup[];
  readonly activeScope: string;
  readonly filtered: ModelChoice[];
} {
  const groups = orderModelGroups(models, currentModelId);
  const activeScope =
    groups.length > 1 && scope && (scope === "all" || groups.some((g) => g.id === scope))
      ? scope
      : "all";
  const q = query.trim().toLowerCase();
  const matches = (m: ModelChoice): boolean =>
    q.length === 0 ||
    `${m.providerLabel} ${m.driver} ${m.model} ${m.name}`.toLowerCase().includes(q);
  const filtered: ModelChoice[] = [];
  for (const g of groups) {
    if (activeScope !== "all" && g.id !== activeScope) continue;
    for (const m of g.models) {
      if (matches(m)) filtered.push(m);
    }
  }
  return { groups, activeScope, filtered };
}

export function renderUnifiedModelOverlay(input: {
  readonly serverConfig?: import("../../t3/contracts.ts").ServerConfig;
  readonly currentModelSelection?: import("../../t3/contracts.ts").ModelSelection;
  readonly models: readonly ModelChoice[];
  readonly currentModelId: string | undefined;
  readonly query: string;
  readonly scope?: string;
  readonly selectedModelId: string | undefined;
  readonly effortControl: ResolvedEffortControl | null;
  readonly selectedEffortId: string | undefined;
  readonly fastModeControl: ResolvedFastModeControl | null;
  readonly extraOptions?: readonly ResolvedExtraModelOption[];
  readonly supportedRuntimeModes?: readonly RuntimeMode[];
  readonly supportsPlanMode?: boolean;
  readonly supportsPickerTap?: boolean;
  readonly runtimeMode: RuntimeMode;
  readonly interactionMode: ProviderInteractionMode;
  readonly onScope?: (scope: string) => void;
  readonly onSelectModel: (id: string) => void;
  readonly onPickModel: (choice: ModelChoice) => void;
  readonly onPickEffort: (id: string, forChoice?: ModelChoice) => void;
  readonly onToggleFast: (fast: boolean, forChoice?: ModelChoice) => void;
  readonly onChangeExtraOption?: (
    optionId: string,
    value: string | boolean,
    forChoice?: ModelChoice,
  ) => void;
  readonly onPickRuntimeMode: (mode: RuntimeMode) => void;
  readonly onTogglePlan: (forChoice?: ModelChoice) => void;
  readonly onClearQuery: () => void;
  readonly onClose: () => void;
}): JSX.Element {
  const {
    groups: providerGroups,
    activeScope,
    filtered,
  } = filterModelsForPicker(input.models, input.scope, input.query, input.currentModelId);

  const tabs =
    providerGroups.length > 1
      ? [
          {
            id: "all",
            label: "All",
            count: input.models.length,
          },
          ...providerGroups.map((g) => ({
            id: g.id,
            label: g.label,
            count: g.models.length,
          })),
        ]
      : undefined;

  const providersById = new Map<string, ProviderInstanceBadgeInput>();
  for (const p of input.serverConfig?.providers ?? []) {
    providersById.set(p.instanceId, {
      instanceId: p.instanceId,
      driver: p.driver,
      enabled: p.enabled,
      displayName: p.displayName,
      badgeLabel: p.badgeLabel,
      accentColor: p.accentColor,
    });
  }
  for (const m of input.models) {
    if (!providersById.has(m.providerInstanceId)) {
      providersById.set(m.providerInstanceId, {
        instanceId: m.providerInstanceId,
        driver: m.driver,
        enabled: true,
        displayName: m.providerLabel,
        badgeLabel: m.providerBadgeLabel,
        accentColor: m.providerAccentColor,
      });
    }
  }
  const allProviderInputs = [...providersById.values()];

  const items: PickerItem[] = [];
  const order: (string | PickerGroup)[] = [];
  if (activeScope === "all" && providerGroups.length > 1) {
    for (const g of providerGroups) {
      const gModels = filtered.filter((m) => m.providerLabel === g.label);
      if (gModels.length === 0) continue;
      order.push({ group: g.label, label: g.label, count: gModels.length });
      for (const m of gModels) {
        items.push(toModelPickerItem(m, allProviderInputs));
        order.push(m.id);
      }
    }
  } else {
    for (const m of filtered) {
      items.push(toModelPickerItem(m, allProviderInputs));
      order.push(m.id);
    }
  }

  const activeModelId = filtered.some((m) => m.id === input.selectedModelId)
    ? input.selectedModelId
    : filtered[0]?.id;
  const selectedChoice = filtered.find((m) => m.id === activeModelId);

  // Resolve effort, fast, extra options, and plan capability for the currently highlighted model
  // so browsing Claude while on Antigravity (or vice versa) never displays stale controls.
  const isBrowsingOtherModel = Boolean(
    selectedChoice && input.currentModelId && selectedChoice.id !== input.currentModelId,
  );
  const forOtherChoice = isBrowsingOtherModel && selectedChoice?.ready ? selectedChoice : undefined;
  const targetSel: import("../../t3/contracts.ts").ModelSelection | undefined =
    isBrowsingOtherModel && selectedChoice
      ? { instanceId: selectedChoice.providerInstanceId, model: selectedChoice.model }
      : input.currentModelSelection;
  const effectiveEffortControl =
    input.serverConfig && targetSel
      ? resolveEffortControl(input.serverConfig, targetSel)
      : input.effortControl;
  const effectiveFastControl =
    input.serverConfig && targetSel
      ? resolveFastModeControl(input.serverConfig, targetSel)
      : input.fastModeControl;
  const effectiveExtraOptions =
    input.serverConfig && targetSel
      ? resolveExtraModelOptions(input.serverConfig, targetSel)
      : (input.extraOptions ?? []);

  const effortChoices = effectiveEffortControl?.choices ?? [];
  const activeEffortId =
    !isBrowsingOtherModel && effortChoices.some((c) => c.id === input.selectedEffortId)
      ? input.selectedEffortId
      : effectiveEffortControl?.currentId;

  const usedStepIds = new Set<string>();
  const choiceIdToStepId = new Map<string, string>();
  const stepIdToChoiceId = new Map<string, string>();
  const levelSteps = effortChoices.map((c) => {
    const glyph = resolveChoiceGlyphLevel(c.id, effortChoices);
    const canUseGlyphId =
      !usedStepIds.has(glyph) && (glyph !== "auto" || /^(auto|default)$/i.test(c.id));
    const stepId = canUseGlyphId ? glyph : c.id;
    usedStepIds.add(stepId);
    choiceIdToStepId.set(c.id, stepId);
    stepIdToChoiceId.set(stepId, c.id);
    return { id: stepId, label: c.label };
  });

  const levelProp: Record<string, import("@stencil-hq/tern").Json> | undefined =
    effectiveEffortControl && levelSteps.length > 0 && activeEffortId
      ? {
          label: effectiveEffortControl.descriptor.label || "Thinking",
          steps: levelSteps,
          value: choiceIdToStepId.get(activeEffortId) ?? activeEffortId,
          keys: ["left", "right"],
        }
      : undefined;

  const stripItems: { readonly id: string; readonly label: string; readonly on?: boolean }[] = [];
  if (effectiveFastControl) {
    stripItems.push({
      id: "fast",
      label: effectiveFastControl.label || "Fast",
      on: effectiveFastControl.active,
    });
  }
  for (const opt of effectiveExtraOptions) {
    if (opt.kind === "boolean") {
      stripItems.push({ id: `opt:${opt.id}`, label: opt.label, on: opt.value });
    }
  }

  return withTspProps(
    <picker
      key="unified_model_picker"
      size="md"
      layout="rows"
      preview="none"
      tap={input.supportsPickerTap ? "select" : undefined}
      icon="search"
      placeholder="Search models…"
      noun="models"
      focus="list"
      query={input.query}
      cursor={input.query.length}
      selected={activeModelId}
      current={input.currentModelId ? [input.currentModelId] : undefined}
      total={input.models.length}
      tabs={tabs}
      tab={tabs ? activeScope : undefined}
      strip={stripItems.length > 0 ? { label: "Options", items: stripItems } : undefined}
      items={items}
      order={order}
      actions={[
        {
          id: "use",
          label: "Use model",
          keys: ["enter"],
          primary: true,
          disabled: !selectedChoice || !selectedChoice.ready ? true : undefined,
        },
        { id: "close", label: "Close", keys: ["esc"], end: true },
      ]}
      onSelect={(ev) => input.onSelectModel(ev.item)}
      onActivate={(ev) => {
        const hit = filtered.find((m) => m.id === ev.item);
        if (hit && hit.ready) input.onPickModel(hit);
      }}
      onAction={{
        clear: () => input.onClearQuery(),
        tab: (ev) => {
          if (typeof ev.value === "string") input.onScope?.(ev.value);
        },
        scope: (ev) => {
          if (typeof ev.value === "string") input.onScope?.(ev.value);
        },
        level: (ev) => {
          if (typeof ev.value === "string" && effectiveEffortControl) {
            const choiceId = stepIdToChoiceId.get(ev.value) ?? ev.value;
            input.onPickEffort(choiceId, forOtherChoice);
          }
        },
        strip: (ev) => {
          const val = typeof ev.value === "string" ? ev.value : "";
          if (val === "plan") {
            input.onTogglePlan(forOtherChoice);
          } else if (val === "fast" && effectiveFastControl) {
            input.onToggleFast(!effectiveFastControl.active, forOtherChoice);
          } else if (val.startsWith("opt:")) {
            const optId = val.slice(4);
            const opt = effectiveExtraOptions.find((o) => o.id === optId);
            if (opt && opt.kind === "boolean") {
              input.onChangeExtraOption?.(opt.id, !opt.value, forOtherChoice);
            }
          }
        },
        use: () => {
          if (selectedChoice && selectedChoice.ready) input.onPickModel(selectedChoice);
        },
        close: () => input.onClose(),
      }}
    />,
    {
      anchor: "composer",
      density: "snug",
      ...(levelProp ? { level: levelProp } : {}),
    },
  );
}

function renderSimpleListPicker<T extends string>(spec: {
  key: string;
  size: "md" | "lg";
  title: string;
  noun: string;
  items: PickerItem[];
  order?: readonly string[];
  total?: number;
  window?: { readonly at: number; readonly size: number };
  tap?: "activate" | "select";
  selected?: T;
  current?: T[];
  query?: string;
  placeholder?: string;
  state?: "loading" | "ready";
  empty?: string;
  primary: readonly [id: string, label: string];
  cancel?: string;
  onSelect: (id: T) => void;
  onPick: (id: T) => void;
  onRange?: (from: number, to: number) => void;
  onClear?: () => void;
  onClose: () => void;
}): JSX.Element {
  const [primaryId, primaryLabel] = spec.primary;
  return (
    <picker
      key={spec.key}
      size={spec.size}
      layout="rows"
      preview="none"
      tap={spec.tap}
      title={spec.title}
      noun={spec.noun}
      placeholder={spec.placeholder}
      query={spec.query}
      cursor={spec.query?.length}
      state={spec.state}
      focus="list"
      selected={spec.selected}
      current={spec.current}
      total={spec.total}
      items={spec.items}
      order={spec.order ?? spec.items.map((item) => item.id)}
      window={spec.window}
      empty={spec.empty}
      actions={[
        { id: primaryId, label: primaryLabel, keys: ["enter"], primary: true },
        { id: "close", label: spec.cancel ?? "Close", keys: ["esc"] },
      ]}
      onSelect={(ev) => spec.onSelect(ev.item as T)}
      onActivate={(ev) => spec.onPick(ev.item as T)}
      onRange={spec.onRange ? (ev) => spec.onRange?.(ev.from, ev.to) : undefined}
      onAction={{
        [primaryId]: () => spec.selected && spec.onPick(spec.selected),
        ...(spec.onClear ? { clear: spec.onClear } : {}),
        close: spec.onClose,
      }}
    />
  );
}

export function renderRuntimeModePicker(input: {
  readonly currentMode: RuntimeMode;
  readonly selectedId: RuntimeMode;
  readonly supportedModes?: readonly RuntimeMode[];
  readonly supportsPickerTap?: boolean;
  readonly onSelect: (mode: RuntimeMode) => void;
  readonly onPick: (mode: RuntimeMode) => void;
  readonly onClose: () => void;
}): JSX.Element {
  const items: PickerItem[] = RUNTIME_MODES.map((m) => {
    const supported =
      !input.supportedModes || input.supportedModes.includes(m.id) || m.id === input.currentMode;
    return {
      id: m.id,
      label: m.label,
      detail: m.detail,
      dot: m.id === "full-access" ? "warning" : m.id === "approval-required" ? "accent" : "success",
      disabled: !supported ? "Not supported by this provider" : undefined,
    };
  });
  return withTspProps(
    <picker
      key="runtime_mode_picker"
      size="md"
      layout="cards"
      preview="none"
      tap={input.supportsPickerTap ? "select" : undefined}
      title="Runtime permission mode"
      icon="shield"
      noun="modes"
      focus="list"
      selected={input.selectedId}
      current={[input.currentMode]}
      items={items}
      order={items.map((item) => item.id)}
      actions={[
        { id: "apply", label: "Apply", keys: ["enter"], primary: true },
        { id: "close", label: "Cancel", keys: ["esc"], end: true },
      ]}
      onSelect={(ev) => input.onSelect(ev.item as RuntimeMode)}
      onActivate={(ev) => input.onPick(ev.item as RuntimeMode)}
      onAction={{
        apply: () => input.selectedId && input.onPick(input.selectedId),
        close: () => input.onClose(),
      }}
    />,
    { anchor: "composer", density: "snug" },
  );
}
export function listItemNodeId(listNodeId: string, itemKey: string): string {
  return `${listNodeId}.${itemKey}`;
}

export function extractListItemKey(listNodeId: string, rawItemId: string): string {
  const prefix = `${listNodeId}.`;
  return rawItemId.startsWith(prefix) ? rawItemId.slice(prefix.length) : rawItemId;
}

const MENTION_LIST_NODE_ID = "layer.mention_popup.mention_list";
const PROJECT_LIST_NODE_ID = "layer.proj_picker.pp_body.pp_sc.pp_list";

export function renderMentionPopup(input: {
  readonly anchorEditorId: string;
  readonly trigger?: "@" | "/" | "$" | "#";
  readonly query: string;
  readonly candidates: readonly MentionCandidate[];
  readonly selectedIndex: number;
  readonly onPick: (candidate: MentionCandidate) => void;
  readonly onClose?: () => void;
}): JSX.Element | null {
  if (input.candidates.length === 0) return null;
  const clamped = Math.max(0, Math.min(input.selectedIndex, input.candidates.length - 1));
  const selected = input.candidates[clamped];
  const prefix = input.trigger ?? "@";
  const pickByRawId = (rawItemId: string) => {
    const key = extractListItemKey(MENTION_LIST_NODE_ID, rawItemId);
    const hit = input.candidates.find((c) => c.id === key);
    if (hit) input.onPick(hit);
  };

  return (
    <overlay
      key="mention_popup"
      role="omp.autocomplete"
      anchor={{ caret: input.anchorEditorId }}
      size="md"
      head={`${prefix}${input.query || "…"}`}
      meta="Tab / Enter to insert"
      actions={input.onClose ? { outside: "close" } : undefined}
      end={
        input.onClose ? (
          <button
            key="mention_close"
            size="sm"
            variant="quiet"
            icon="x"
            title="Dismiss completion (Esc)"
            onClick={() => input.onClose?.()}
          />
        ) : undefined
      }
      onAction={input.onClose ? { close: () => input.onClose?.() } : undefined}
    >
      <list
        key="mention_list"
        selected={selected ? listItemNodeId(MENTION_LIST_NODE_ID, selected.id) : undefined}
        filter={input.query || undefined}
        max={{ lines: 6 }}
        onSelect={(ev) => pickByRawId(ev.item)}
        onActivate={(ev) => pickByRawId(ev.item)}
      >
        {input.candidates.map((candidate) => (
          <item
            key={candidate.id}
            label={candidate.label}
            detail={candidate.detail}
            icon={
              candidate.kind === "model"
                ? "sparkles"
                : candidate.kind === "command"
                  ? "terminal"
                  : candidate.kind === "skill"
                    ? "bolt"
                    : candidate.kind === "pr"
                      ? "pr"
                      : candidate.detail === "folder"
                        ? "folder"
                        : "file"
            }
          />
        ))}
      </list>
    </overlay>
  );
}

const ATTACH_WINDOW_THRESHOLD = 80;
const ATTACH_WINDOW_DEFAULT_COUNT = 60;

export function renderAttachFilePicker(input: {
  readonly cwd: string;
  readonly entries: readonly ProjectEntry[];
  readonly query: string;
  readonly selectedPath?: string;
  readonly loading: boolean;
  readonly supportsWindow?: boolean;
  readonly supportsPickerTap?: boolean;
  readonly windowRange?: { readonly at: number; readonly count: number };
  readonly onRange?: (from: number, to: number) => void;
  readonly onSelect: (relPath: string) => void;
  readonly onPick: (relPath: string) => void;
  readonly onClear: () => void;
  readonly onClose: () => void;
}): JSX.Element {
  const allFiles = input.entries.filter((e) => e.kind === "file");
  const selectedId =
    input.selectedPath && allFiles.some((entry) => entry.path === input.selectedPath)
      ? input.selectedPath
      : allFiles[0]?.path;

  const toItem = (entry: ProjectEntry): PickerItem => ({
    id: entry.path,
    label: entry.path.split("/").pop() ?? entry.path,
    detail: entry.path,
    icon: /\.(png|jpe?g|webp|gif|svg)$/i.test(entry.path) ? "file-image" : "file",
  });

  const useWindow = input.supportsWindow === true && allFiles.length > ATTACH_WINDOW_THRESHOLD;
  let items: PickerItem[];
  let order: string[] | undefined;
  let windowProp: { readonly at: number; readonly size: number } | undefined;

  if (useWindow) {
    const count = Math.max(20, input.windowRange?.count ?? ATTACH_WINDOW_DEFAULT_COUNT);
    const maxStart = Math.max(0, allFiles.length - count);
    const at = Math.max(0, Math.min(maxStart, input.windowRange?.at ?? 0));
    const slice = allFiles.slice(at, Math.min(allFiles.length, at + count));
    items = slice.map(toItem);
    order = items.map((item) => item.id);
    windowProp = { at, size: allFiles.length };
  } else {
    items = allFiles.map(toItem);
  }

  return renderSimpleListPicker({
    key: "attach_file_picker",
    size: "lg",
    title: `Attach file · ${input.cwd.split("/").pop() || input.cwd}`,
    noun: "files",
    placeholder: "Filter files… (tip: @file mentions or paste images directly in composer)",
    query: input.query,
    state: input.loading ? "loading" : "ready",
    total: allFiles.length,
    items,
    order,
    window: windowProp,
    tap: input.supportsPickerTap ? "select" : undefined,
    selected: selectedId,
    empty: input.loading
      ? "Loading workspace files…"
      : input.query.length > 0
        ? `No files match "${input.query}".`
        : "No files found in this workspace.",
    primary: ["attach", "Attach"],
    onSelect: input.onSelect,
    onPick: input.onPick,
    onRange: useWindow ? input.onRange : undefined,
    onClear: input.onClear,
    onClose: input.onClose,
  });
}

export function renderProjectPicker(input: {
  readonly projects: readonly OrchestrationProjectShell[];
  readonly currentProjectId: ProjectId | null;
  readonly query: string;
  readonly selectedId: ProjectId | undefined;
  readonly onSelect: (id: ProjectId) => void;
  readonly onPick: (id: ProjectId) => void;
  readonly onChangeQuery?: (next: string) => void;
  readonly onClear: () => void;
  readonly onClose: () => void;
}): JSX.Element {
  const q = input.query.trim().toLowerCase();
  const filtered = input.projects.filter((p) =>
    q.length === 0 ? true : `${p.title} ${p.workspaceRoot}`.toLowerCase().includes(q),
  );
  const effectiveSelected =
    filtered.find((p) => p.id === input.selectedId)?.id ??
    filtered.find((p) => p.id === input.currentProjectId)?.id ??
    filtered[0]?.id;

  return (
    <overlay
      key="proj_picker"
      modal
      size="md"
      head="Switch project"
      actions={{ outside: "close" }}
      foot={
        <row key="pp_foot" gap="sm" align="center">
          <text key="pp_h" tone="muted">
            Type to filter · ↑↓ move · Enter select · Esc close
          </text>
        </row>
      }
      onAction={{ close: () => input.onClose() }}
    >
      <col key="pp_body" gap="sm">
        <input
          key="pp_q"
          icon="search"
          clear
          placeholder="Filter projects…"
          text={input.query}
          cursor={input.query.length}
          onEdit={(ev: EditEvent) => {
            if (!input.onChangeQuery) return;
            const d = createDraft(input.query);
            applyNativeEdit(d, ev);
            input.onChangeQuery(d.text);
          }}
          onAction={{ clear: () => input.onClear() }}
        />
        <scroll key="pp_sc" grow={1}>
          {filtered.length === 0 ? (
            <empty key="pp_emp" title="No matching projects" text="Try another filter." />
          ) : (
            <list
              key="pp_list"
              selected={
                effectiveSelected
                  ? listItemNodeId(PROJECT_LIST_NODE_ID, effectiveSelected)
                  : undefined
              }
              onSelect={(ev) =>
                input.onSelect(extractListItemKey(PROJECT_LIST_NODE_ID, ev.item) as ProjectId)
              }
              onActivate={(ev) =>
                input.onPick(extractListItemKey(PROJECT_LIST_NODE_ID, ev.item) as ProjectId)
              }
            >
              {filtered.slice(0, 60).map((p) => (
                <item
                  key={p.id}
                  label={p.title}
                  detail={p.workspaceRoot}
                  value={p.id === input.currentProjectId ? "current" : undefined}
                  tone={p.id === input.currentProjectId ? "accent" : undefined}
                />
              ))}
            </list>
          )}
        </scroll>
      </col>
    </overlay>
  );
}

export function renderActionPalette(input: {
  readonly title?: string;
  readonly items: readonly PaletteItem[];
  readonly query: string;
  readonly selectedId: string | undefined;
  readonly onSelect: (id: string) => void;
  readonly onPick: (item: PaletteItem) => void;
  readonly onClear: () => void;
  readonly onClose: () => void;
}): JSX.Element {
  const filtered = filterPaletteItems(input.items, input.query);

  const selectedId = filtered.some((i) => i.id === input.selectedId)
    ? input.selectedId
    : filtered[0]?.id;

  const pickerItems: PickerItem[] = filtered.map((item) => ({
    id: item.id,
    label: item.label,
    detail: item.detail,
    ...(item.shortcut ? { badges: [{ text: item.shortcut, tone: "muted" as const }] } : {}),
  }));

  const order: (string | PickerGroup)[] = [];
  if (input.query.trim().length === 0) {
    const countsByGroup = new Map<string, number>();
    for (const item of filtered) {
      countsByGroup.set(item.group, (countsByGroup.get(item.group) ?? 0) + 1);
    }
    const showGroupHeaders = countsByGroup.size > 1;
    let lastGroup: string | undefined;
    for (const item of filtered) {
      if (showGroupHeaders && item.group !== lastGroup) {
        lastGroup = item.group;
        order.push({
          group: item.group,
          label: item.group,
          count: countsByGroup.get(item.group)!,
        });
      }
      order.push(item.id);
    }
  } else {
    for (const item of filtered) {
      order.push(item.id);
    }
  }

  return withTspProps(
    <picker
      key="action_palette"
      size="md"
      layout="rows"
      title={input.title ?? "Actions"}
      subtitle="Alt Alt for global T3 Hub"
      placeholder="Filter actions…"
      noun="actions"
      focus="list"
      query={input.query}
      cursor={input.query.length}
      selected={selectedId}
      total={input.items.length}
      state="ready"
      empty="No matching actions"
      items={pickerItems}
      order={order}
      actions={[
        {
          id: "run",
          label: "Run",
          keys: ["enter"],
          primary: true,
          disabled: !selectedId ? true : undefined,
        },
        { id: "close", label: "Close", keys: ["esc"] },
      ]}
      onSelect={(ev) => input.onSelect(ev.item)}
      onActivate={(ev) => {
        const hit = filtered.find((i) => i.id === ev.item);
        if (hit) input.onPick(hit);
      }}
      onAction={{
        clear: () => input.onClear(),
        run: () => {
          const hit = filtered.find((i) => i.id === selectedId);
          if (hit) input.onPick(hit);
        },
        close: () => input.onClose(),
      }}
    />,
    { anchor: "composer" },
  );
}

const secretFieldCursors = new Map<string, { readonly text: string; readonly cursor: number }>();

export function renderSecretSheet(input: {
  readonly label: string;
  readonly reason?: string;
  readonly fields: readonly SecretFieldDescriptor[];
  readonly focusedFieldIdx: number;
  readonly values: Readonly<Record<string, string>>;
  readonly cursors?: Readonly<Record<string, number>>;
  readonly canSubmit: boolean;
  readonly onFocusField: (idx: number) => void;
  readonly onChangeField?: (fieldKey: string, next: string) => void;
  readonly onChangeCursor?: (fieldKey: string, cursor: number) => void;
  readonly onSubmit: () => void;
  readonly onDecline: () => void;
  readonly onClose: () => void;
}): JSX.Element {
  const clearCachedCursors = () => {
    for (const field of input.fields) {
      secretFieldCursors.delete(`${input.label}\0${field.key}`);
    }
  };
  const handleSubmit = () => {
    if (!input.canSubmit) return;
    clearCachedCursors();
    input.onSubmit();
  };
  const handleDecline = () => {
    clearCachedCursors();
    input.onDecline();
  };
  const handleClose = () => {
    clearCachedCursors();
    input.onClose();
  };

  return (
    <overlay
      key="secret_sheet"
      side="bottom"
      size={0.42}
      modal
      head={`Enter secret · ${input.label}`}
      meta="Tab next field · Enter save · Esc cancel"
      actions={{ outside: "close" }}
      end={
        <button key="close_sec" size="sm" variant="quiet" keys={["esc"]} onClick={handleClose}>
          Cancel
        </button>
      }
      onAction={{ close: handleClose }}
    >
      <col key="sec_col" gap="sm">
        {input.reason ? <text key="sec_reason">{input.reason}</text> : null}
        <text key="sec_safe" tone="muted">
          Native masked input — keystrokes and paste stay inside this sheet and never touch chat
          history.
        </text>
        {input.fields.map((field, idx) => {
          const val = input.values[field.key] ?? "";
          const isFocused = idx === input.focusedFieldIdx;
          const cursorKey = `${input.label}\0${field.key}`;
          const explicitCursor = input.cursors?.[field.key];
          const cached = secretFieldCursors.get(cursorKey);
          const cursor =
            typeof explicitCursor === "number" && Number.isFinite(explicitCursor)
              ? Math.max(0, Math.min(val.length, explicitCursor))
              : cached && cached.text === val
                ? Math.max(0, Math.min(val.length, cached.cursor))
                : val.length;
          return (
            <col key={`sf_${field.key}`} gap="xs">
              <text key="lbl" tone={isFocused ? "accent" : "muted"}>
                {`${isFocused ? "▸ " : ""}${field.label}${field.optional ? " (optional)" : ""}`}
              </text>
              <input
                key="in"
                secret
                mono
                placeholder="Type or paste secret…"
                text={val}
                cursor={cursor}
                onFocus={() => input.onFocusField(idx)}
                onEdit={(ev: EditEvent) => {
                  const d = createDraft(val);
                  d.cursor = cursor;
                  applyNativeEdit(d, ev);
                  secretFieldCursors.set(cursorKey, { text: d.text, cursor: d.cursor });
                  input.onChangeCursor?.(field.key, d.cursor);
                  input.onChangeField?.(field.key, d.text);
                }}
                onSend={handleSubmit}
                onAction={{
                  submit: handleSubmit,
                }}
              />
            </col>
          );
        })}
        <buttons key="sec_btns">
          <button
            key="sec_save"
            size="sm"
            variant="primary"
            keys={["enter"]}
            disabled={!input.canSubmit ? "Enter required secret value" : undefined}
            onClick={handleSubmit}
          >
            Save secret
          </button>
          <button key="sec_decline" size="sm" variant="danger" onClick={handleDecline}>
            Decline request
          </button>
        </buttons>
      </col>
    </overlay>
  );
}
