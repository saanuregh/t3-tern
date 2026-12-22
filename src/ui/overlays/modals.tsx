import type { JSX, PickerGroup, PickerItem } from "@stencil-hq/tern";
import type {
  OrchestrationProjectShell,
  OrchestrationThreadSearchMatch,
  OrchestrationV2ThreadShell,
  ProjectEntry,
  ProjectId,
  ProviderInteractionMode,
  RuntimeMode,
  ThreadId,
} from "../../t3/contracts.ts";
export { renderBranchAndPrSheet, renderRemoteFileSheet } from "./sheets.tsx";

import { isActiveRunStatus, type ModelChoice } from "../../t3/backend.ts";
import type { MentionCandidate } from "../composer/mentions.ts";
import type {
  ResolvedEffortControl,
  ResolvedExtraModelOption,
  ResolvedFastModeControl,
} from "../composer/ompDock.tsx";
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

export function filterThreadsForPicker(
  threads: ReadonlyArray<OrchestrationV2ThreadShell>,
  projectsById: ReadonlyMap<string, string>,
  query: string,
  tab: "active" | "needs-you" | "all",
): OrchestrationV2ThreadShell[] {
  const q = query.trim().toLowerCase();
  return sortThreadsForPicker(
    threads.filter((thread) => {
      if (tab === "needs-you" && thread.pendingRuntimeRequest === null) return false;
      if (tab === "active" && thread.settledAt && q.length === 0) return false;
      if (q.length === 0) return true;
      const project = projectsById.get(thread.projectId)?.toLowerCase() ?? "";
      return (
        thread.title.toLowerCase().includes(q) ||
        project.includes(q) ||
        (thread.branch?.toLowerCase().includes(q) ?? false) ||
        thread.id.toLowerCase().includes(q)
      );
    }),
  );
}

export function renderThreadPicker(input: {
  readonly environmentLabel: string;
  readonly allThreads: readonly OrchestrationV2ThreadShell[];
  readonly projectsById: ReadonlyMap<string, string>;
  readonly query: string;
  readonly tab: "active" | "needs-you" | "all";
  readonly selectedId: string | undefined;
  readonly activeThreadId: ThreadId | null;
  readonly loading: boolean;
  readonly serverMatches?: readonly OrchestrationThreadSearchMatch[];
  readonly serverThreads?: readonly OrchestrationV2ThreadShell[];
  readonly searchingServer?: boolean;
  readonly hasMoreSettled?: boolean;
  readonly loadingMoreSettled?: boolean;
  readonly onLoadOlderSettled?: () => void;
  readonly onSelect: (id: string) => void;
  readonly onActivate: (id: ThreadId) => void;
  readonly onTab: (tab: "active" | "needs-you" | "all") => void;
  readonly onClear: () => void;
  readonly onNewThread: () => void;
  readonly onClose: () => void;
}): JSX.Element {
  const threadsById = new Map<string, OrchestrationV2ThreadShell>();
  for (const t of input.allThreads) threadsById.set(t.id, t);
  for (const t of input.serverThreads ?? []) {
    if (!threadsById.has(t.id)) threadsById.set(t.id, t);
  }
  const mergedThreads = [...threadsById.values()];

  const matchByThreadId = new Map<string, OrchestrationThreadSearchMatch>();
  for (const m of input.serverMatches ?? []) {
    if (!matchByThreadId.has(m.threadId)) {
      matchByThreadId.set(m.threadId, m);
    }
  }

  const localFiltered = filterThreadsForPicker(
    mergedThreads,
    input.projectsById,
    input.query,
    input.tab,
  );
  const seenFiltered = new Set<string>(localFiltered.map((t) => t.id));
  const combined: OrchestrationV2ThreadShell[] = [...localFiltered];
  if (input.query.trim().length >= 2) {
    for (const m of input.serverMatches ?? []) {
      if (seenFiltered.has(m.threadId)) continue;
      const t = threadsById.get(m.threadId);
      if (!t) continue;
      if (input.tab === "needs-you" && t.pendingRuntimeRequest === null) continue;
      seenFiltered.add(t.id);
      combined.push(t);
    }
  }

  const filtered = combined.slice(0, 80);

  const selectedId = filtered.some((t) => t.id === input.selectedId)
    ? input.selectedId
    : filtered[0]?.id;
  const selectedThread = filtered.find((t) => t.id === selectedId);
  const selectedMatch = selectedId ? matchByThreadId.get(selectedId) : undefined;

  const items: PickerItem[] = filtered.map((t) => {
    const badge = threadStatusBadge(t);
    const proj = input.projectsById.get(t.projectId) ?? "No project";
    const match = matchByThreadId.get(t.id);
    return {
      id: t.id,
      label: t.title,
      detail: match?.snippet
        ? `${proj} · “${match.snippet.replace(/\s+/g, " ").trim().slice(0, 80)}”`
        : t.branch
          ? `${proj} · ${t.branch}`
          : proj,
      dot: badge.tone,
      badges: [
        ...(match ? [{ text: "match", tone: "accent" as const }] : []),
        { text: badge.text, tone: badge.tone },
      ],
    };
  });

  const activeCount = input.allThreads.filter((t) => !t.settledAt).length;
  const needsCount = input.allThreads.filter((t) => t.pendingRuntimeRequest !== null).length;

  return (
    <picker
      key="thread_picker"
      size="lg"
      layout="rows"
      preview="side"
      title="T3 Code threads"
      subtitle={
        input.searchingServer
          ? `${input.environmentLabel} · searching message history…`
          : input.environmentLabel
      }
      placeholder="Search titles, projects, branches, or message content…"
      noun="threads"
      focus="list"
      query={input.query}
      cursor={input.query.length}
      selected={selectedId}
      current={input.activeThreadId ? [input.activeThreadId] : undefined}
      total={mergedThreads.length}
      state={input.loading || input.searchingServer ? "loading" : "ready"}
      empty="No matching threads"
      items={items}
      order={items.map((item) => item.id)}
      tabs={[
        { id: "active", label: "Active", count: activeCount },
        { id: "needs-you", label: "Needs you", count: needsCount },
        { id: "all", label: "All", count: mergedThreads.length },
      ]}
      tab={input.tab}
      actions={[
        { id: "new", label: "New thread", keys: ["ctrl", "n"] },
        ...(input.tab === "all" && input.hasMoreSettled && input.onLoadOlderSettled
          ? [
              {
                id: "more",
                label: input.loadingMoreSettled ? "Loading older…" : "Load older settled",
                ...(input.loadingMoreSettled ? { disabled: true as const } : {}),
              },
            ]
          : []),
        {
          id: "open",
          label: "Open",
          keys: ["enter"],
          primary: true,
          disabled: !selectedId ? true : undefined,
        },
        { id: "close", label: "Close", keys: ["esc"] },
      ]}
      onSelect={(ev) => input.onSelect(ev.item)}
      onActivate={(ev) => input.onActivate(ev.item as ThreadId)}
      onAction={{
        tab: (ev) => {
          if (ev.value === "active" || ev.value === "needs-you" || ev.value === "all") {
            input.onTab(ev.value);
          }
        },
        clear: () => input.onClear(),
        new: () => input.onNewThread(),
        more: () => input.onLoadOlderSettled?.(),
        open: () => {
          if (selectedId) input.onActivate(selectedId as ThreadId);
        },
        close: () => input.onClose(),
      }}
    >
      {selectedThread ? (
        <col key="pv" gap="sm">
          <text key="pvt" tone="accent">
            {selectedThread.title}
          </text>
          <kv
            key="pvkv"
            items={[
              {
                k: "Project",
                v: input.projectsById.get(selectedThread.projectId) ?? "No project",
              },
              { k: "Status", v: threadStatusBadge(selectedThread).text },
              { k: "Model", v: selectedThread.modelSelection.model },
              ...(selectedThread.branch ? [{ k: "Branch", v: selectedThread.branch }] : []),
              {
                k: "Mode",
                v: `${selectedThread.runtimeMode} · ${selectedThread.interactionMode}`,
              },
            ]}
          />
          {selectedMatch?.snippet ? (
            <card key="pvmatch" head="Message match" tone="accent">
              <md key="pvmatch_md">{selectedMatch.snippet}</md>
            </card>
          ) : null}
          {selectedThread.latestVisibleMessage?.text ? (
            <card key="pvmsg" head="Latest message" tone="neutral">
              <md key="pvmd">{selectedThread.latestVisibleMessage.text.slice(0, 600)}</md>
            </card>
          ) : null}
          <text key="pvtriage" tone="muted">
            Ctrl+E settle · Alt+P pin · Alt+S snooze 1h · Ctrl+N new thread
          </text>
        </col>
      ) : undefined}
    </picker>
  );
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
  if (drv.includes("copilot")) {
    return { icon: "provider:github-copilot", text: initials, seed: m.providerLabel };
  }
  if (drv.includes("claude") || drv.includes("anthropic")) {
    return { icon: "provider:anthropic", text: initials, seed: m.providerLabel };
  }
  if (drv.includes("codex") || drv.includes("openai") || drv.includes("gpt-")) {
    return { icon: "provider:openai", text: initials, seed: m.providerLabel };
  }
  if (drv.includes("antigravity") || drv.includes("gemini") || drv.includes("google")) {
    return { icon: "provider:google", text: initials, seed: m.providerLabel };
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

  const permChoices: { readonly id: RuntimeMode; readonly label: string }[] = (
    [
      { id: "approval-required", label: "Ask" },
      { id: "auto-accept-edits", label: "Auto" },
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
export function renderMentionPopup(input: {
  readonly anchorEditorId: string;
  readonly trigger?: "@" | "/" | "$";
  readonly query: string;
  readonly candidates: readonly MentionCandidate[];
  readonly selectedIndex: number;
  readonly onPick: (candidate: MentionCandidate) => void;
}): JSX.Element | null {
  if (input.candidates.length === 0) return null;
  const clamped = Math.max(0, Math.min(input.selectedIndex, input.candidates.length - 1));
  const selected = input.candidates[clamped];
  const prefix = input.trigger ?? "@";

  return (
    <overlay
      key="mention_popup"
      anchor={{ caret: input.anchorEditorId }}
      size="md"
      head={`${prefix}${input.query || "…"}`}
      meta="Tab / Enter to insert"
    >
      <list
        key="mention_list"
        selected={selected?.id}
        filter={input.query || undefined}
        onSelect={(ev) => {
          const hit = input.candidates.find((c) => c.id === ev.item);
          if (hit) input.onPick(hit);
        }}
        onActivate={(ev) => {
          const hit = input.candidates.find((c) => c.id === ev.item);
          if (hit) input.onPick(hit);
        }}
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
                    : "file"
            }
          />
        ))}
      </list>
    </overlay>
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
    placeholder: "Filter files to attach…",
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
          onAction={{ clear: () => input.onClear() }}
        />
        <scroll key="pp_sc" grow={1}>
          {filtered.length === 0 ? (
            <empty key="pp_emp" title="No matching projects" text="Try another filter." />
          ) : (
            <list
              key="pp_list"
              selected={effectiveSelected}
              onSelect={(ev) => input.onSelect(ev.item as ProjectId)}
              onActivate={(ev) => input.onPick(ev.item as ProjectId)}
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
