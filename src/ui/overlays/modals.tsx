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
import { applyNativeEdit, createDraft } from "../composer/draft.ts";
import type { MentionCandidate } from "../composer/mentions.ts";
import type {
  ResolvedEffortControl,
  ResolvedExtraModelOption,
  ResolvedFastModeControl,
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
    label: "Approval required",
    detail: "Prompt before edits and commands",
  },
  {
    id: "auto-accept-edits",
    label: "Auto-accept edits",
    detail: "Approve file edits automatically; prompt on risky commands",
  },
  {
    id: "auto",
    label: "Auto",
    detail: "Let the provider run autonomously within workspace rules",
  },
  {
    id: "full-access",
    label: "Full access",
    detail: "Unrestricted command and file execution",
  },
];

export function threadStatusBadge(thread: OrchestrationV2ThreadShell): {
  readonly text: string;
  readonly tone: "warn" | "accent" | "muted" | "error";
} {
  if (thread.pendingRuntimeRequest !== null) {
    return { text: "Needs you", tone: "warn" };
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
  const drv = `${m.driver} ${m.providerLabel} ${m.model}`.toLowerCase();
  const initials =
    m.providerLabel
      .replace(/[^A-Za-z0-9]/g, "")
      .slice(0, 2)
      .toUpperCase() || "AI";
  if (drv.includes("antigravity")) {
    return { icon: "provider:google-antigravity", text: initials, seed: m.providerLabel };
  }
  if (drv.includes("copilot")) {
    return { icon: "provider:github-copilot", text: initials, seed: m.providerLabel };
  }
  if (drv.includes("claude") || drv.includes("anthropic")) {
    return { icon: "provider:anthropic", text: initials, seed: m.providerLabel };
  }
  if (drv.includes("codex") || drv.includes("openai") || drv.includes("gpt-")) {
    return { icon: "provider:openai", text: initials, seed: m.providerLabel };
  }
  if (drv.includes("gemini") || drv.includes("google")) {
    return { icon: "provider:google", text: initials, seed: m.providerLabel };
  }
  if (drv.includes("cursor")) {
    return { icon: "provider:cursor", text: initials, seed: m.providerLabel };
  }
  if (drv.includes("opencode")) {
    return { icon: "provider:opencode", text: initials, seed: m.providerLabel };
  }
  if (drv.includes("kiro")) {
    return { icon: "provider:kiro", text: initials, seed: m.providerLabel };
  }
  return { text: initials, seed: m.providerLabel };
}

function toModelPickerItem(m: ModelChoice): PickerItem {
  return {
    id: m.id,
    label: m.name,
    detail: m.model !== m.name ? m.model : undefined,
    mark: providerMarkForModel(m),
    dot: m.ready ? "ok" : "muted",
    disabled: !m.ready ? "Provider not ready" : undefined,
  } as PickerItem;
}

export function renderUnifiedModelOverlay(input: {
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
  readonly runtimeMode: RuntimeMode;
  readonly interactionMode: ProviderInteractionMode;
  readonly onScope?: (scope: string) => void;
  readonly onSelectModel: (id: string) => void;
  readonly onPickModel: (choice: ModelChoice) => void;
  readonly onPickEffort: (id: string) => void;
  readonly onToggleFast: (fast: boolean) => void;
  readonly onChangeExtraOption?: (optionId: string, value: string | boolean) => void;
  readonly onPickRuntimeMode: (mode: RuntimeMode) => void;
  readonly onTogglePlan: () => void;
  readonly onClearQuery: () => void;
  readonly onClose: () => void;
}): JSX.Element {
  const providerGroups: {
    readonly id: string;
    readonly label: string;
    readonly models: ModelChoice[];
  }[] = [];
  const providerMap = new Map<string, ModelChoice[]>();
  for (const m of input.models) {
    let bucket = providerMap.get(m.providerLabel);
    if (!bucket) {
      bucket = [];
      providerMap.set(m.providerLabel, bucket);
      providerGroups.push({ id: m.providerLabel, label: m.providerLabel, models: bucket });
    }
    bucket.push(m);
  }
  if (input.currentModelId) {
    const activeIdx = providerGroups.findIndex((g) =>
      g.models.some((m) => m.id === input.currentModelId),
    );
    if (activeIdx > 0) {
      const [activeGroup] = providerGroups.splice(activeIdx, 1);
      if (activeGroup) providerGroups.unshift(activeGroup);
    }
  }

  const scopes =
    providerGroups.length > 1
      ? [
          {
            id: "all",
            label: "All providers",
            icon: "sparkles",
            count: input.models.length,
          },
          ...providerGroups.map((g) => ({
            id: g.id,
            label: g.label,
            mark: providerMarkForModel(g.models[0]!),
            dot: g.models.some((m) => m.ready) ? ("success" as const) : ("muted" as const),
            count: g.models.length,
          })),
        ]
      : undefined;

  const activeScope =
    scopes && input.scope && scopes.some((s) => s.id === input.scope) ? input.scope : "all";

  const q = input.query.trim().toLowerCase();
  const filtered = input.models.filter((m) => {
    if (activeScope !== "all" && m.providerLabel !== activeScope) return false;
    if (q.length === 0) return true;
    return `${m.providerLabel} ${m.driver} ${m.model} ${m.name}`.toLowerCase().includes(q);
  });

  const items: PickerItem[] = [];
  const order: (string | PickerGroup)[] = [];
  if (activeScope === "all" && providerGroups.length > 1) {
    for (const g of providerGroups) {
      const gModels = filtered.filter((m) => m.providerLabel === g.label);
      if (gModels.length === 0) continue;
      order.push({ group: g.label, label: g.label, count: gModels.length });
      for (const m of gModels) {
        items.push(toModelPickerItem(m));
        order.push(m.id);
      }
    }
  } else {
    for (const m of filtered) {
      items.push(toModelPickerItem(m));
      order.push(m.id);
    }
  }

  const activeModelId = filtered.some((m) => m.id === input.selectedModelId)
    ? input.selectedModelId
    : filtered[0]?.id;
  const selectedChoice = filtered.find((m) => m.id === activeModelId);

  const effortChoices = input.effortControl?.choices ?? [];
  const activeEffortId = effortChoices.some((c) => c.id === input.selectedEffortId)
    ? input.selectedEffortId
    : input.effortControl?.currentId;

  const levelProp: Record<string, import("@stencil-hq/tern").Json> =
    input.effortControl && effortChoices.length > 0 && activeEffortId
      ? {
          label: input.effortControl.descriptor.label || "Thinking",
          ...(selectedChoice?.model ? { detail: selectedChoice.model } : {}),
          steps: effortChoices.map((c) => ({ id: c.id, label: c.label })),
          value: activeEffortId,
          keys: ["left", "right"],
        }
      : {
          label: "Thinking",
          steps: [
            { id: "off", label: "Off" },
            { id: "low", label: "Low" },
            { id: "medium", label: "Medium" },
            { id: "high", label: "High" },
          ],
          value: "off",
          disabled: "Current model has no configurable effort",
        };

  const showAutoMode =
    input.supportedRuntimeModes?.includes("auto") === true || input.runtimeMode === "auto";
  const permChoices: { readonly id: RuntimeMode; readonly label: string }[] = (
    [
      { id: "approval-required", label: "Ask" },
      { id: "auto-accept-edits", label: showAutoMode ? "Auto edits" : "Auto" },
      ...(showAutoMode ? ([{ id: "auto", label: "Auto" }] as const) : []),
      { id: "full-access", label: "Full" },
    ] as const
  ).filter(
    (item) =>
      !input.supportedRuntimeModes ||
      input.supportedRuntimeModes.includes(item.id) ||
      item.id === input.runtimeMode,
  );

  const stripItems: { readonly id: string; readonly label: string; readonly on?: boolean }[] = [];
  if (input.supportsPlanMode !== false) {
    stripItems.push({ id: "plan", label: "Plan", on: input.interactionMode === "plan" });
  }
  if (input.fastModeControl) {
    stripItems.push({
      id: "fast",
      label: input.fastModeControl.label || "Fast",
      on: input.fastModeControl.active,
    });
  }
  for (const opt of input.extraOptions ?? []) {
    if (opt.kind === "boolean") {
      stripItems.push({ id: `opt:${opt.id}`, label: opt.label, on: opt.value });
    }
  }
  for (const pm of permChoices) {
    stripItems.push({
      id: `perm:${pm.id}`,
      label: pm.label,
      on: input.runtimeMode === pm.id,
    });
  }

  return withTspProps(
    <picker
      key="unified_model_picker"
      size="md"
      layout="rows"
      preview="none"
      title="Model & Effort"
      placeholder="Filter models…"
      noun="models"
      focus="list"
      query={input.query}
      cursor={input.query.length}
      selected={activeModelId}
      current={input.currentModelId ? [input.currentModelId] : undefined}
      total={input.models.length}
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
        scope: (ev) => {
          if (typeof ev.value === "string") input.onScope?.(ev.value);
        },
        level: (ev) => {
          if (typeof ev.value === "string" && input.effortControl) {
            input.onPickEffort(ev.value);
          }
        },
        strip: (ev) => {
          const val = typeof ev.value === "string" ? ev.value : "";
          if (val === "plan") {
            input.onTogglePlan();
          } else if (val === "fast" && input.fastModeControl) {
            input.onToggleFast(!input.fastModeControl.active);
          } else if (val.startsWith("perm:")) {
            const nextMode = val.slice(5) as RuntimeMode;
            input.onPickRuntimeMode(nextMode);
          } else if (val.startsWith("opt:")) {
            const optId = val.slice(4);
            const opt = (input.extraOptions ?? []).find((o) => o.id === optId);
            if (opt && opt.kind === "boolean") {
              input.onChangeExtraOption?.(opt.id, !opt.value);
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
      ...(scopes ? { scopes, scope: activeScope, scopeStyle: "rail" } : {}),
      level: levelProp,
      ...(stripItems.length > 0 ? { strip: { items: stripItems } } : {}),
    },
  );
}

function renderSimpleListPicker<T extends string>(spec: {
  key: string;
  size: "md" | "lg";
  title: string;
  noun: string;
  items: PickerItem[];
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
      title={spec.title}
      noun={spec.noun}
      placeholder={spec.placeholder}
      query={spec.query}
      cursor={spec.query?.length}
      state={spec.state}
      focus="list"
      selected={spec.selected}
      current={spec.current}
      items={spec.items}
      order={spec.items.map((item) => item.id)}
      empty={spec.empty}
      actions={[
        { id: primaryId, label: primaryLabel, keys: ["enter"], primary: true },
        { id: "close", label: spec.cancel ?? "Close", keys: ["esc"] },
      ]}
      onSelect={(ev) => spec.onSelect(ev.item as T)}
      onActivate={(ev) => spec.onPick(ev.item as T)}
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
      dot: m.id === "full-access" ? "warn" : m.id === "approval-required" ? "accent" : "ok",
      disabled: !supported ? "Not supported by this provider" : undefined,
    };
  });
  return renderSimpleListPicker({
    key: "runtime_mode_picker",
    size: "md",
    title: "Runtime permission mode",
    noun: "modes",
    items,
    selected: input.selectedId,
    current: [input.currentMode],
    primary: ["apply", "Apply"],
    cancel: "Cancel",
    onSelect: input.onSelect,
    onPick: input.onPick,
    onClose: input.onClose,
  });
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
  readonly trigger?: "@" | "/" | "$";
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

  return withTspProps(
    <overlay
      key="mention_popup"
      role="omp.autocomplete"
      anchor={{ caret: input.anchorEditorId }}
      size="md"
      head={`${prefix}${input.query || "…"}`}
      meta="Tab / Enter to insert"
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
                    : candidate.detail === "folder"
                      ? "folder"
                      : "file"
            }
          />
        ))}
      </list>
    </overlay>,
    { lightDismiss: true },
  );
}

export function renderAttachFilePicker(input: {
  readonly cwd: string;
  readonly entries: readonly ProjectEntry[];
  readonly query: string;
  readonly selectedPath?: string;
  readonly loading: boolean;
  readonly onSelect: (relPath: string) => void;
  readonly onPick: (relPath: string) => void;
  readonly onClear: () => void;
  readonly onClose: () => void;
}): JSX.Element {
  const items: PickerItem[] = input.entries
    .filter((e) => e.kind === "file")
    .map((entry) => ({
      id: entry.path,
      label: entry.path.split("/").pop() ?? entry.path,
      detail: entry.path,
      icon: /\.(png|jpe?g|webp|gif|svg)$/i.test(entry.path) ? "file-image" : "file",
    }));
  const selectedId =
    input.selectedPath && items.some((item) => item.id === input.selectedPath)
      ? input.selectedPath
      : items[0]?.id;

  return renderSimpleListPicker({
    key: "attach_file_picker",
    size: "lg",
    title: `Attach file · ${input.cwd.split("/").pop() || input.cwd}`,
    noun: "files",
    placeholder: "Filter files… (tip: @file mentions or paste images directly in composer)",
    query: input.query,
    state: input.loading ? "loading" : "ready",
    items,
    selected: selectedId,
    empty: input.loading
      ? "Loading workspace files…"
      : input.query.length > 0
        ? `No files match "${input.query}".`
        : "No files found in this workspace.",
    primary: ["attach", "Attach"],
    onSelect: input.onSelect,
    onPick: input.onPick,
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

  return withTspProps(
    <overlay
      key="proj_picker"
      modal
      size="md"
      head="Switch project"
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
    </overlay>,
    { lightDismiss: true },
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

  const groupOrder: string[] = [];
  const seenGroups = new Set<string>();
  for (const item of filtered) {
    if (!seenGroups.has(item.group)) {
      seenGroups.add(item.group);
      groupOrder.push(item.group);
    }
  }
  const groups: PickerGroup[] = groupOrder.map((g) => ({ group: g, label: g }));

  const pickerItems: PickerItem[] = filtered.map((item) => ({
    id: item.id,
    label: item.label,
    detail: item.detail,
    group: item.group,
    ...(item.shortcut ? { badges: [{ text: item.shortcut, tone: "muted" as const }] } : {}),
  }));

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
      order={pickerItems.map((i) => i.id)}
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
    { anchor: "composer", groups: groups as unknown as import("@stencil-hq/tern").Json },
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

  return withTspProps(
    <overlay
      key="secret_sheet"
      side="bottom"
      size={0.42}
      modal
      head={`Enter secret · ${input.label}`}
      meta="Tab next field · Enter save · Esc cancel"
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
    </overlay>,
    { lightDismiss: true },
  );
}
