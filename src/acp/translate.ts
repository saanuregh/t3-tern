/**
 * Pure translation helpers between T3 Code Orchestration v2 and ACP v1
 * (including Tern 1.0.1's `configOptions`, `quota/status`, and `_session/steering` extensions).
 */

import { fileURLToPath } from "node:url";
import type { PendingImageAttachment } from "../t3/backend.ts";
import { extractAvailableModels } from "../t3/backend.ts";
import type {
  ModelSelection,
  OrchestrationProjectShell,
  OrchestrationV2TurnItem,
  ProviderInteractionMode,
  RuntimeMode,
  ServerConfig,
} from "../t3/contracts.ts";
import { planUsageWindows } from "../t3/helpers.ts";
import { resolveEffortControl, resolveProviderCapabilities } from "../ui/composer/modelOptions.ts";

export interface AcpContentBlock {
  readonly type: string;
  readonly text?: string;
  readonly data?: string;
  readonly mimeType?: string;
  readonly uri?: string;
  readonly name?: string;
  readonly resource?: {
    readonly uri?: string;
    readonly text?: string;
    readonly mimeType?: string;
  };
}

export interface ExtractedPromptInput {
  readonly text: string;
  readonly attachments: readonly PendingImageAttachment[];
}

function uriToDisplayPath(uri: string): string {
  if (uri.startsWith("file://")) {
    try {
      return fileURLToPath(uri);
    } catch {
      return uri.slice("file://".length);
    }
  }
  return uri;
}

/**
 * Converts ACP `prompt: ContentBlock[]` into T3 Code text + image attachments.
 */
export function extractPromptInput(blocks: unknown): ExtractedPromptInput {
  if (!Array.isArray(blocks)) return { text: "", attachments: [] };
  const parts: string[] = [];
  const attachments: PendingImageAttachment[] = [];
  let imgIdx = 0;

  for (const raw of blocks) {
    if (!raw || typeof raw !== "object") continue;
    const block = raw as AcpContentBlock;
    if (block.type === "text" && typeof block.text === "string") {
      parts.push(block.text);
    } else if (block.type === "resource_link" && typeof block.uri === "string") {
      const display = uriToDisplayPath(block.uri);
      parts.push(`@${display}`);
    } else if (block.type === "resource" && block.resource && typeof block.resource === "object") {
      const uri = block.resource.uri ? uriToDisplayPath(block.resource.uri) : "";
      const body = typeof block.resource.text === "string" ? block.resource.text : "";
      if (uri && body) {
        parts.push(`File: ${uri}\n\`\`\`\n${body}\n\`\`\``);
      } else if (body) {
        parts.push(body);
      } else if (uri) {
        parts.push(`@${uri}`);
      }
    } else if (block.type === "image" && typeof block.data === "string" && block.data.length > 0) {
      imgIdx += 1;
      const mimeType =
        typeof block.mimeType === "string" && block.mimeType.length > 0
          ? block.mimeType
          : "image/png";
      const ext = mimeType.split("/")[1]?.replace(/[^a-z0-9]/gi, "") || "png";
      const dataUrl = block.data.startsWith("data:")
        ? block.data
        : `data:${mimeType};base64,${block.data}`;
      const approxBytes = Math.floor((block.data.length * 3) / 4);
      attachments.push({
        type: "image",
        name: `acp-image-${imgIdx}.${ext}`,
        mimeType,
        sizeBytes: approxBytes,
        dataUrl,
      });
    }
  }

  return { text: parts.join("\n").trim(), attachments };
}

export function encodeModelValue(sel: ModelSelection): string {
  return `${sel.instanceId}::${sel.model}`;
}

export function decodeModelValue(raw: string): ModelSelection | null {
  const sep = raw.indexOf("::");
  if (sep <= 0 || sep >= raw.length - 2) return null;
  return { instanceId: raw.slice(0, sep), model: raw.slice(sep + 2) };
}

export interface AcpConfigOptionChoice {
  readonly value: string;
  readonly name: string;
  readonly description?: string;
}

export interface AcpConfigOptionGroup {
  readonly group: string;
  readonly name: string;
  readonly options: readonly AcpConfigOptionChoice[];
}

export interface AcpConfigOption {
  readonly id: string;
  readonly name: string;
  readonly description?: string;
  readonly category?: "model" | "thought_level" | "mode";
  readonly type: "select";
  readonly currentValue: string;
  readonly options: readonly AcpConfigOptionChoice[] | readonly AcpConfigOptionGroup[];
}

export interface BuildConfigOptionsInput {
  readonly serverConfig: ServerConfig;
  readonly projects: readonly OrchestrationProjectShell[];
  readonly modelSelection: ModelSelection | null;
  readonly interactionMode: ProviderInteractionMode;
  readonly runtimeMode: RuntimeMode;
  readonly projectId: string | null;
  readonly workspaceMode: "root" | "worktree";
  readonly isPreThread: boolean;
}

/**
 * Builds ACP v1 `configOptions` tailored to Tern 1.0.1's native composer controls:
 * - `model` (`category: "model"`) → Model switcher
 * - `effort` (`category: "thought_level"`) → Thinking effort slider
 * - `mode` (`category: "mode"`) → Mode chip (Default / Plan)
 * - `runtime`, `project`, and (pre-thread) `workspace` → Tern's composer Settings popover
 */
export function buildConfigOptions(input: BuildConfigOptionsInput): readonly AcpConfigOption[] {
  const out: AcpConfigOption[] = [];

  // 1. Model (grouped by provider)
  const models = extractAvailableModels(input.serverConfig);
  if (models.length > 0) {
    const groupsMap = new Map<string, { name: string; options: AcpConfigOptionChoice[] }>();
    for (const m of models) {
      let grp = groupsMap.get(m.providerInstanceId);
      if (!grp) {
        grp = { name: m.providerLabel, options: [] };
        groupsMap.set(m.providerInstanceId, grp);
      }
      grp.options.push({
        value: encodeModelValue({ instanceId: m.providerInstanceId, model: m.model }),
        name: m.name,
        ...(m.ready ? {} : { description: "Not ready" }),
      });
    }
    const groups: AcpConfigOptionGroup[] = [...groupsMap.entries()].map(([group, data]) => ({
      group,
      name: data.name,
      options: data.options,
    }));
    const currentVal = input.modelSelection
      ? encodeModelValue(input.modelSelection)
      : models[0]
        ? encodeModelValue({ instanceId: models[0].providerInstanceId, model: models[0].model })
        : "";
    out.push({
      id: "model",
      name: "Model",
      category: "model",
      type: "select",
      currentValue: currentVal,
      options: groups.length === 1 ? groups[0]!.options : groups,
    });
  }

  // 2. Thought level / reasoning effort (when supported by selected model)
  const effortCtrl = resolveEffortControl(input.serverConfig, input.modelSelection);
  if (effortCtrl && effortCtrl.choices.length > 0) {
    out.push({
      id: "effort",
      name: effortCtrl.descriptor.label || "Effort",
      category: "thought_level",
      type: "select",
      currentValue: effortCtrl.currentId,
      options: effortCtrl.choices.map((c) => ({
        value: c.id,
        name: c.label,
      })),
    });
  }

  // 3. Interaction mode (Plan vs Default)
  const caps = resolveProviderCapabilities(input.serverConfig, input.modelSelection);
  if (caps.supportsPlanMode) {
    out.push({
      id: "mode",
      name: "Mode",
      category: "mode",
      type: "select",
      currentValue: input.interactionMode,
      options: [
        { value: "default", name: "Default", description: "Normal editing & execution" },
        { value: "plan", name: "Plan", description: "Propose a plan before editing" },
      ],
    });
  }

  // 4. Runtime permissions (appears under Tern's Settings button)
  out.push({
    id: "runtime",
    name: "Permissions",
    type: "select",
    currentValue: input.runtimeMode,
    options: [
      { value: "approval-required", name: "Ask", description: "Confirm commands and edits" },
      { value: "auto-accept-edits", name: "Auto edits", description: "Auto-approve file edits" },
      { value: "full-access", name: "Full access", description: "Auto-approve edits and commands" },
    ],
  });

  // 5. Project selector (always keep full option list so Tern never hides the control)
  if (input.projects.length > 0) {
    const currentProject =
      input.projectId && input.projects.some((p) => p.id === input.projectId)
        ? input.projectId
        : input.projects[0]!.id;
    out.push({
      id: "project",
      name: "Project",
      type: "select",
      currentValue: currentProject,
      options: input.projects.map((p) => ({
        value: p.id,
        name: p.title,
        description: p.workspaceRoot,
      })),
    });
  }

  // 6. Workspace strategy (meaningful before the first prompt creates the thread)
  if (input.isPreThread) {
    out.push({
      id: "workspace",
      name: "Workspace",
      type: "select",
      currentValue: input.workspaceMode,
      options: [
        { value: "root", name: "Local checkout", description: "Run directly in project root" },
        { value: "worktree", name: "New worktree", description: "Isolate work in a git worktree" },
      ],
    });
  }

  return out;
}

export interface AcpQuotaMeter {
  readonly label: string;
  readonly usedPercent: number;
  readonly window?: string;
  readonly resetsAt?: string;
  readonly status?: "ok" | "warning" | "exceeded";
}

export interface AcpQuotaPool {
  readonly poolId: string;
  readonly label: string;
  readonly meters: readonly AcpQuotaMeter[];
}

export interface AcpQuotaStatus {
  readonly pools: readonly AcpQuotaPool[];
}

function durationWindowToIso(durationMinutes?: number | null): string | undefined {
  if (
    typeof durationMinutes !== "number" ||
    !Number.isFinite(durationMinutes) ||
    durationMinutes <= 0
  ) {
    return undefined;
  }
  const mins = Math.round(durationMinutes);
  if (mins % 1440 === 0) return `P${mins / 1440}D`;
  if (mins % 60 === 0) return `PT${mins / 60}H`;
  return `PT${mins}M`;
}

/**
 * Maps T3 Code's `serverConfig.providers[].usageLimits` into Tern 1.0.1's `quota/status` schema.
 */
export function buildQuotaStatus(serverConfig: ServerConfig): AcpQuotaStatus {
  const pools: AcpQuotaPool[] = [];
  for (const p of serverConfig.providers) {
    if (!p.enabled || !p.usageLimits) continue;
    const wins = planUsageWindows(p.driver, p.usageLimits.windows);
    const meters: AcpQuotaMeter[] = [];
    for (const w of wins) {
      const usedPercent = Math.max(0, Math.round(w.usedPercent * 10) / 10);
      const status: AcpQuotaMeter["status"] =
        usedPercent >= 100 ? "exceeded" : usedPercent >= 85 ? "warning" : "ok";
      const isoWin = durationWindowToIso(
        typeof w.durationMinutes === "number" ? w.durationMinutes : undefined,
      );
      meters.push({
        label: w.label,
        usedPercent,
        ...(isoWin ? { window: isoWin } : {}),
        ...(w.resetsAt ? { resetsAt: w.resetsAt } : {}),
        status,
      });
    }
    if (meters.length > 0) {
      pools.push({
        poolId: p.instanceId,
        label: p.displayName ?? p.badgeLabel ?? p.driver,
        meters,
      });
    }
  }
  return { pools };
}

export type AcpToolKind =
  "read" | "edit" | "delete" | "move" | "search" | "execute" | "think" | "fetch" | "other";

export type AcpToolStatus = "pending" | "in_progress" | "completed" | "failed";

export interface TurnItemTrackingState {
  textLength: number;
  announced: boolean;
  lastStatus?: string;
  lastOutputLen?: number;
  lastTodoSig?: string;
}

function mapToolStatus(status: string | undefined): AcpToolStatus {
  switch (status) {
    case "pending":
      return "pending";
    case "running":
    case "waiting":
      return "in_progress";
    case "failed":
    case "declined":
    case "cancelled":
    case "interrupted":
      return "failed";
    default:
      return "completed";
  }
}

function mapToolKind(item: OrchestrationV2TurnItem): AcpToolKind {
  switch (item.type) {
    case "command_execution":
      return "execute";
    case "file_change":
      return item.operation === "delete" ? "delete" : item.operation === "move" ? "move" : "edit";
    case "file_read":
      return "read";
    case "file_search":
    case "web_search":
      return "search";
    case "dynamic_tool": {
      const name = String(item.toolName ?? "").toLowerCase();
      if (name.includes("read") || name.includes("view") || name.includes("cat")) return "read";
      if (name.includes("edit") || name.includes("write") || name.includes("patch")) return "edit";
      if (name.includes("search") || name.includes("grep") || name.includes("find"))
        return "search";
      if (name.includes("fetch") || name.includes("http") || name.includes("web")) return "fetch";
      if (name.includes("bash") || name.includes("shell") || name.includes("exec"))
        return "execute";
      return "other";
    }
    case "subagent":
      return "think";
    default:
      return "other";
  }
}

function toolTitle(item: OrchestrationV2TurnItem): string {
  switch (item.type) {
    case "command_execution": {
      const cmd = (item.command ?? item.description ?? "").trim();
      return cmd.split("\n")[0]?.slice(0, 80) || "Run command";
    }
    case "file_change":
      return item.fileName ? `Edit ${item.fileName}` : "Edit file";
    case "file_read":
      return item.fileName ? `Read ${item.fileName}` : "Read file";
    case "file_search":
      return item.query || item.pattern ? `Search: ${item.query ?? item.pattern}` : "Search files";
    case "dynamic_tool":
      return item.toolName || "Tool call";
    case "web_search":
      return item.query ? `Web search: ${item.query}` : "Web search";
    case "subagent":
      return item.remoteChild?.title || item.prompt.split("\n")[0]?.slice(0, 60) || "Subagent";
    default:
      return item.type;
  }
}

function toolOutputText(item: OrchestrationV2TurnItem): string {
  switch (item.type) {
    case "command_execution": {
      const out = item.output ?? "";
      if (item.exitCode !== undefined && item.exitCode !== null && item.exitCode !== 0) {
        return out ? `${out}\n[exit ${item.exitCode}]` : `[exit ${item.exitCode}]`;
      }
      return out;
    }
    case "file_change":
      return item.diffStr ?? item.newStr ?? "";
    case "file_read":
      return item.content ?? "";
    case "file_search":
      return (item.results ?? [])
        .slice(0, 30)
        .map((r) => `${r.fileName}${r.line ? `:${r.line}` : ""}${r.preview ? ` ${r.preview}` : ""}`)
        .join("\n");
    case "dynamic_tool": {
      if (typeof item.output === "string") return item.output;
      if (item.output !== undefined && item.output !== null) {
        try {
          return JSON.stringify(item.output, null, 2);
        } catch {
          return String(item.output);
        }
      }
      return item.error ?? "";
    }
    case "web_search":
      return (item.results ?? [])
        .map((r) => [r.title, r.url, r.snippet].filter(Boolean).join(" — "))
        .join("\n");
    case "subagent":
      return item.result ?? "";
    default:
      return "";
  }
}

/**
 * Translates a T3 Code turn item snapshot/update into zero or more ACP `session/update` payloads,
 * tracking incremental cursor state per item ID so text/thought deltas never duplicate.
 */
export function translateTurnItemToAcpUpdates(
  item: OrchestrationV2TurnItem,
  tracker: Map<string, TurnItemTrackingState>,
  options?: { readonly includeUserMessages?: boolean },
): readonly Record<string, unknown>[] {
  let state = tracker.get(item.id);
  if (!state) {
    state = { textLength: 0, announced: false };
    tracker.set(item.id, state);
  }

  if (item.type === "user_message") {
    if (!options?.includeUserMessages || state.announced) return [];
    state.announced = true;
    if (!item.text) return [];
    return [
      {
        sessionUpdate: "user_message_chunk",
        content: { type: "text", text: item.text },
      },
    ];
  }

  if (item.type === "assistant_message") {
    const text = item.text ?? "";
    if (text.length <= state.textLength) return [];
    const delta = text.slice(state.textLength);
    state.textLength = text.length;
    return [
      {
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: delta },
      },
    ];
  }

  if (item.type === "reasoning") {
    const text = item.text ?? "";
    if (text.length <= state.textLength) return [];
    const delta = text.slice(state.textLength);
    state.textLength = text.length;
    return [
      {
        sessionUpdate: "agent_thought_chunk",
        content: { type: "text", text: delta },
      },
    ];
  }

  if (item.type === "proposed_plan") {
    const md = item.markdown ?? "";
    if (md.length <= state.textLength) return [];
    const delta = md.slice(state.textLength);
    state.textLength = md.length;
    return [
      {
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: delta },
      },
    ];
  }

  if (item.type === "todo_list") {
    const entries = (item.steps ?? []).map((t) => ({
      content: t.text,
      priority: "medium",
      status:
        t.status === "completed"
          ? "completed"
          : t.status === "in_progress"
            ? "in_progress"
            : "pending",
    }));
    const sig = JSON.stringify(entries);
    if (sig === state.lastTodoSig) return [];
    state.lastTodoSig = sig;
    return [{ sessionUpdate: "plan", entries }];
  }

  if (item.type === "error") {
    if (state.announced) return [];
    state.announced = true;
    const msg = item.message || "Error";
    return [
      {
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: `\n\n**Error:** ${msg}\n` },
      },
    ];
  }

  if (
    item.type === "command_execution" ||
    item.type === "file_change" ||
    item.type === "file_read" ||
    item.type === "file_search" ||
    item.type === "dynamic_tool" ||
    item.type === "web_search" ||
    item.type === "subagent"
  ) {
    const status = mapToolStatus(item.status);
    const outText = toolOutputText(item);
    const title = toolTitle(item);
    const kind = mapToolKind(item);
    const locations =
      item.type === "file_change" || item.type === "file_read"
        ? item.fileName
          ? [{ path: item.fileName }]
          : undefined
        : undefined;
    const rawInput =
      item.type === "command_execution"
        ? { command: item.command ?? "" }
        : item.type === "dynamic_tool"
          ? item.input
          : item.type === "web_search"
            ? { query: item.query }
            : item.type === "file_search"
              ? { query: item.query ?? item.pattern, path: item.path }
              : undefined;
    const content =
      outText.length > 0
        ? [{ type: "content", content: { type: "text", text: outText } }]
        : undefined;

    if (!state.announced) {
      state.announced = true;
      state.lastStatus = status;
      state.lastOutputLen = outText.length;
      return [
        {
          sessionUpdate: "tool_call",
          toolCallId: item.id,
          title,
          kind,
          status,
          ...(rawInput !== undefined ? { rawInput } : {}),
          ...(locations && locations.length > 0 ? { locations } : {}),
          ...(content ? { content } : {}),
        },
      ];
    }

    if (state.lastStatus === status && state.lastOutputLen === outText.length) {
      return [];
    }
    state.lastStatus = status;
    state.lastOutputLen = outText.length;
    return [
      {
        sessionUpdate: "tool_call_update",
        toolCallId: item.id,
        title,
        kind,
        status,
        ...(locations && locations.length > 0 ? { locations } : {}),
        ...(content ? { content } : {}),
      },
    ];
  }

  return [];
}

/**
 * Builds an ACP `session/request_permission` payload for a pending T3 Code `approval_request`.
 */
export function buildPermissionRequestParams(
  sessionId: string,
  item: Extract<OrchestrationV2TurnItem, { readonly type: "approval_request" }>,
): Record<string, unknown> {
  const title = item.command
    ? `Run: ${item.command.split("\n")[0]?.slice(0, 80) ?? item.command}`
    : item.summary || item.detail || "Approve action";
  const kind: AcpToolKind = item.command
    ? "execute"
    : item.requestKind === "file-change"
      ? "edit"
      : "other";
  return {
    sessionId,
    toolCall: {
      toolCallId: item.id,
      title,
      kind,
      status: "pending",
      ...(item.command ? { rawInput: { command: item.command } } : {}),
    },
    options: [
      { optionId: "accept", name: "Allow once", kind: "allow_once" },
      { optionId: "acceptForSession", name: "Allow for session", kind: "allow_always" },
      { optionId: "decline", name: "Deny", kind: "reject_once" },
    ],
  };
}
