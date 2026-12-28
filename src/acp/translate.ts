/**
 * Pure translation helpers between T3 Code Orchestration v2 and ACP v1
 * (including Tern 1.0.3's `configOptions`, `quota/status`, `usage_update`,
 * `plan_update`, `compaction_update`, `notice`, `elicitation/create`,
 * `ToolCallContent::Diff`, `_auth/status_update`, and `_session/steering`).
 */

import { fileURLToPath } from "node:url";
import type { PendingImageAttachment, SecretRequestAnswerPayload } from "../t3/backend.ts";
import { extractAvailableModels } from "../t3/backend.ts";
import type {
  ModelSelection,
  OrchestrationProjectShell,
  OrchestrationV2ThreadProjection,
  OrchestrationV2TurnItem,
  ProviderInteractionMode,
  ProviderUserInputAnswers,
  RuntimeMode,
  ServerConfig,
  ThreadTokenUsageSnapshot,
} from "../t3/contracts.ts";
import { planUsageWindows } from "../t3/helpers.ts";
import { resolveProviderInstanceVisual } from "../t3/inbox.ts";
import {
  resolveChoiceGlyphLevel,
  resolveEffortControl,
  resolveExtraModelOptions,
  resolveFastModeControl,
  resolveProviderCapabilities,
} from "../ui/composer/modelOptions.ts";
import { isBodyWithheld } from "../ui/thread/itemDetails.ts";
import {
  describeMissingBody,
  type TurnItemDetail,
  withFetchedBody,
} from "../ui/turn/itemDetail.tsx";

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

export type AcpConfigOption =
  | {
      readonly id: string;
      readonly name: string;
      readonly description?: string;
      readonly category?: "model" | "thought_level" | "mode";
      readonly type: "select";
      readonly currentValue: string;
      readonly options: readonly AcpConfigOptionChoice[] | readonly AcpConfigOptionGroup[];
    }
  | {
      readonly id: string;
      readonly name: string;
      readonly description?: string;
      readonly type: "boolean";
      readonly currentValue: boolean;
    };

export const EXTRA_MODEL_OPT_PREFIX = "opt:";

/**
 * Maps a T3 Code effort choice ID into an ACP `thought_level` option value so Tern's
 * native ACP slider & composer pill draw the blazing `max` glyph when a model tops out
 * at `xhigh` / `Extra` with no higher `max`/`persistent` tier (e.g. Antigravity Gemini).
 * Leaves choice ladders with an explicit `max` tier (e.g. Claude) untouched.
 */
export function encodeAcpEffortValue(
  choiceId: string,
  choices: readonly { readonly id: string }[],
): string {
  const glyph = resolveChoiceGlyphLevel(choiceId, choices as never);
  if (glyph === "max" && choiceId !== "max" && !choices.some((c) => c.id === "max")) {
    return "max";
  }
  return choiceId;
}

/**
 * Reverses `encodeAcpEffortValue` for incoming ACP `session/set_config_option` calls.
 * Exact T3 choice IDs always win so direct callers sending `"xhigh"` still work.
 */
export function decodeAcpEffortValue(
  acpValue: string,
  choices: readonly { readonly id: string }[],
): string {
  if (choices.some((c) => c.id === acpValue)) return acpValue;
  const mapped = choices.find((c) => encodeAcpEffortValue(c.id, choices) === acpValue);
  return mapped ? mapped.id : acpValue;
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
 * Builds ACP v1 `configOptions` tailored to Tern 1.0.3's native composer controls:
 * - `model` (`category: "model"`) → Model switcher
 * - `effort` (`category: "thought_level"`) → Thinking effort slider
 * - `mode` (`category: "mode"`) → Mode chip (Default / Plan)
 * - `runtime`, `project`, and (pre-thread) `workspace` → Tern's composer Settings popover
 */
export function buildConfigOptions(input: BuildConfigOptionsInput): readonly AcpConfigOption[] {
  const out: AcpConfigOption[] = [];

  // 1. Model (grouped by provider; append short provider mark like CL/CP matching T3 Code 0.1.17)
  const models = extractAvailableModels(input.serverConfig);
  if (models.length > 0) {
    const allProviders = input.serverConfig.providers;
    const providerById = new Map(allProviders.map((p) => [p.instanceId, p]));
    const groupsMap = new Map<string, { name: string; options: AcpConfigOptionChoice[] }>();
    for (const m of models) {
      let grp = groupsMap.get(m.providerInstanceId);
      if (!grp) {
        grp = { name: m.providerLabel, options: [] };
        groupsMap.set(m.providerInstanceId, grp);
      }
      const prov = providerById.get(m.providerInstanceId);
      const mark = prov
        ? resolveProviderInstanceVisual(prov, allProviders, { model: m.model }).mark
        : "";
      grp.options.push({
        value: encodeModelValue({ instanceId: m.providerInstanceId, model: m.model }),
        name: mark ? `${m.name} · ${mark}` : m.name,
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
      currentValue: encodeAcpEffortValue(effortCtrl.currentId, effortCtrl.choices),
      options: effortCtrl.choices.map((c) => ({
        value: encodeAcpEffortValue(c.id, effortCtrl.choices),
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

  // 4. Per-model extra controls (Fast mode, Ultracode, Context window, etc.) → Tern's Settings popover
  const fastCtrl = resolveFastModeControl(input.serverConfig, input.modelSelection);
  if (fastCtrl) {
    out.push({
      id: `${EXTRA_MODEL_OPT_PREFIX}${fastCtrl.descriptorId}`,
      name: fastCtrl.label || "Fast",
      description: "Toggle fast inference mode",
      type: "boolean",
      currentValue: fastCtrl.active,
    });
  }
  const extraOpts = resolveExtraModelOptions(input.serverConfig, input.modelSelection);
  for (const opt of extraOpts) {
    if (opt.kind === "boolean") {
      out.push({
        id: `${EXTRA_MODEL_OPT_PREFIX}${opt.id}`,
        name: opt.label,
        ...(opt.description ? { description: opt.description } : {}),
        type: "boolean",
        currentValue: opt.value,
      });
    } else if (opt.choices.length > 1) {
      out.push({
        id: `${EXTRA_MODEL_OPT_PREFIX}${opt.id}`,
        name: opt.label,
        ...(opt.description ? { description: opt.description } : {}),
        type: "select",
        currentValue: opt.currentId,
        options: opt.choices.map((c) => ({
          value: c.id,
          name: c.label,
          ...(c.description ? { description: c.description } : {}),
        })),
      });
    }
  }

  // 5. Runtime permissions (appears under Tern's Settings button)
  const allRuntimeOpts: readonly {
    readonly value: RuntimeMode;
    readonly name: string;
    readonly description: string;
  }[] = [
    {
      value: "approval-required",
      name: "Supervised",
      description: "Ask before commands and file changes",
    },
    {
      value: "auto-accept-edits",
      name: "Auto-accept edits",
      description: "Auto-approve edits, ask before other actions",
    },
    {
      value: "auto",
      name: "Auto",
      description: "Supported providers approve routine actions; others still ask",
    },
    {
      value: "full-access",
      name: "Full access",
      description: "Allow commands and edits without prompts",
    },
  ];
  const supportedRuntimeOpts = allRuntimeOpts.filter(
    (opt) => caps.supportedRuntimeModes.includes(opt.value) || opt.value === input.runtimeMode,
  );
  out.push({
    id: "runtime",
    name: "Permissions",
    type: "select",
    currentValue: input.runtimeMode,
    options: (supportedRuntimeOpts.length > 0 ? supportedRuntimeOpts : allRuntimeOpts).map((o) => ({
      value: o.value,
      name: o.name,
      description: o.description,
    })),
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
 * Maps T3 Code's `serverConfig.providers[].usageLimits` into Tern 1.0.3's `quota/status` schema.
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

export interface AcpAuthStatus {
  readonly kind: "account" | "api_key" | "gateway" | "external" | "none" | "other";
  readonly label: string;
  readonly detail?: string;
  readonly account?: {
    readonly email?: string;
    readonly plan?: string;
  };
  readonly vendor?: string;
}

/**
 * Builds Tern 1.0.3's `_auth/status_update` payload for the active T3 provider instance.
 */
export function buildAuthStatus(
  serverConfig: ServerConfig,
  modelSelection: ModelSelection | null,
): AcpAuthStatus | null {
  const provider =
    (modelSelection
      ? serverConfig.providers.find((p) => p.instanceId === modelSelection.instanceId)
      : undefined) ?? serverConfig.providers.find((p) => p.enabled && p.status === "ready");
  if (!provider) return null;

  const authType = String(provider.auth?.type ?? "").toLowerCase();
  const authStatus = String(provider.auth?.status ?? provider.status ?? "").toLowerCase();
  let kind: AcpAuthStatus["kind"] = "account";
  if (authStatus === "unauthenticated" || authStatus === "signed_out") {
    kind = "none";
  } else if (authType.includes("api") || authType.includes("key")) {
    kind = "api_key";
  } else if (authType.includes("gateway")) {
    kind = "gateway";
  } else if (authType.includes("vertex") || authType.includes("bedrock")) {
    kind = "external";
  }

  const label =
    provider.auth?.label || provider.displayName || provider.badgeLabel || provider.driver;
  const email = typeof provider.auth?.email === "string" ? provider.auth.email : undefined;
  const detail = serverConfig.environment?.label
    ? `T3 Code · ${serverConfig.environment.label}`
    : "T3 Code";

  return {
    kind,
    label,
    detail,
    ...(email ? { account: { email } } : {}),
    vendor: provider.driver,
  };
}

/**
 * Resolves the latest non-null context usage snapshot from a T3 thread projection.
 */
export function findLatestContextUsage(
  proj: OrchestrationV2ThreadProjection,
): ThreadTokenUsageSnapshot | null {
  const activeId = proj.thread.activeProviderThreadId;
  if (activeId) {
    const active = proj.providerThreads.find((pt) => pt.id === activeId);
    if (active?.contextUsage) return active.contextUsage;
  }
  for (let i = proj.providerThreads.length - 1; i >= 0; i -= 1) {
    const usage = proj.providerThreads[i]?.contextUsage;
    if (usage) return usage;
  }
  return null;
}

/**
 * Builds Tern 1.0.3's `usage_update` session update for the composer's context-window gauge.
 */
export function buildUsageUpdate(
  proj: OrchestrationV2ThreadProjection,
): Record<string, unknown> | null {
  const ctx = findLatestContextUsage(proj);
  if (!ctx) return null;
  const used = Math.max(0, Math.round(ctx.usedTokens ?? 0));
  const size =
    typeof ctx.maxTokens === "number" && ctx.maxTokens > 0
      ? Math.round(ctx.maxTokens)
      : Math.max(used, 200_000);
  if (used <= 0 && (ctx.cost === undefined || ctx.cost === null)) return null;
  return {
    sessionUpdate: "usage_update",
    used,
    size,
    ...(typeof ctx.cost === "number" && Number.isFinite(ctx.cost) && ctx.cost > 0
      ? { cost: { amount: ctx.cost, currency: "USD" } }
      : {}),
  };
}

/**
 * Builds Tern 1.0.3's `PromptResponse._meta.quota` token breakdown so turn footers
 * and OSC 7501 `tokens=` show accurate per-turn usage.
 */
export function buildTurnQuotaMeta(
  proj: OrchestrationV2ThreadProjection,
  modelSelection: ModelSelection | null,
): Record<string, unknown> | null {
  // Prefer the latest providerTurn's tokenUsage, falling back to contextUsage.last* / totals
  for (let i = proj.providerTurns.length - 1; i >= 0; i -= 1) {
    const tu = proj.providerTurns[i]?.tokenUsage;
    if (tu && tu.usedTokens > 0) {
      const inputTokens = Math.max(0, Math.round(tu.inputTokens ?? 0));
      const cachedInputTokens = Math.max(0, Math.round(tu.cachedInputTokens ?? 0));
      const outputTokens = Math.max(0, Math.round(tu.outputTokens ?? 0));
      const reasoningOutputTokens = Math.max(0, Math.round(tu.reasoningOutputTokens ?? 0));
      const totalTokens = Math.max(
        Math.round(tu.usedTokens),
        inputTokens + cachedInputTokens + outputTokens + reasoningOutputTokens,
      );
      const model = modelSelection?.model ?? proj.thread.modelSelection?.model;
      return {
        token_count: {
          totalTokens,
          inputTokens,
          cachedInputTokens,
          outputTokens,
          reasoningOutputTokens,
        },
        ...(model ? { model_usage: [{ model, token_count: { totalTokens } }] } : {}),
      };
    }
  }

  const ctx = findLatestContextUsage(proj);
  if (!ctx) return null;
  const totalTokens = Math.max(0, Math.round(ctx.lastUsedTokens ?? ctx.usedTokens ?? 0));
  if (totalTokens <= 0) return null;
  const inputTokens = Math.max(0, Math.round(ctx.lastInputTokens ?? ctx.inputTokens ?? 0));
  const cachedInputTokens = Math.max(
    0,
    Math.round(ctx.lastCachedInputTokens ?? ctx.cachedInputTokens ?? 0),
  );
  const outputTokens = Math.max(0, Math.round(ctx.lastOutputTokens ?? ctx.outputTokens ?? 0));
  const reasoningOutputTokens = Math.max(
    0,
    Math.round(ctx.lastReasoningOutputTokens ?? ctx.reasoningOutputTokens ?? 0),
  );
  const model = modelSelection?.model ?? proj.thread.modelSelection?.model;
  return {
    token_count: {
      totalTokens,
      inputTokens,
      cachedInputTokens,
      outputTokens,
      reasoningOutputTokens,
    },
    ...(model ? { model_usage: [{ model, token_count: { totalTokens } }] } : {}),
  };
}

export type AcpToolKind =
  "read" | "edit" | "delete" | "move" | "search" | "execute" | "think" | "fetch" | "other";

export type AcpToolStatus = "pending" | "in_progress" | "completed" | "failed";

export interface TurnItemTrackingState {
  textLength: number;
  announced: boolean;
  lastStatus?: string;
  lastOutputSig?: string;
  lastTodoSig?: string;
  lastPlanContent?: string;
}

/**
 * Reconstructs `{ oldText, newText }` from a unified diff string so Tern 1.0.3's
 * `ToolCallContent::Diff` renderer draws native syntax-highlighted inline/split diffs
 * and populates the hoverable `+ / −` edited-files review drawer.
 */
export function parseUnifiedDiffToOldNew(
  diffStr: string,
): { readonly oldText?: string; readonly newText: string } | null {
  const lines = diffStr.split("\n");
  const oldLines: string[] = [];
  const newLines: string[] = [];
  let inHunk = false;
  let sawOld = false;
  let sawChange = false;

  for (const line of lines) {
    if (
      line.startsWith("diff --git ") ||
      line.startsWith("index ") ||
      line.startsWith("--- ") ||
      line.startsWith("+++ ") ||
      line.startsWith("new file mode ") ||
      line.startsWith("deleted file mode ")
    ) {
      continue;
    }
    if (line.startsWith("@@ ")) {
      inHunk = true;
      continue;
    }
    if (line.startsWith("\\ No newline at end of file")) {
      continue;
    }
    if (!inHunk) {
      // Handle headerless unified diff snippets starting directly with +, -, or space
      if (line.startsWith("+") || line.startsWith("-") || line.startsWith(" ")) {
        inHunk = true;
      } else {
        continue;
      }
    }
    if (line.startsWith("-")) {
      oldLines.push(line.slice(1));
      sawOld = true;
      sawChange = true;
    } else if (line.startsWith("+")) {
      newLines.push(line.slice(1));
      sawChange = true;
    } else if (line.startsWith(" ")) {
      const text = line.slice(1);
      oldLines.push(text);
      newLines.push(text);
      sawOld = true;
    }
  }

  if (!sawChange && oldLines.length === 0 && newLines.length === 0) {
    return null;
  }
  return {
    ...(sawOld ? { oldText: oldLines.join("\n") } : {}),
    newText: newLines.join("\n"),
  };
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

export function mapSubagentTerminalState(
  status: string | undefined,
): "completed" | "failed" | "cancelled" | null {
  switch (status) {
    case "completed":
      return "completed";
    case "failed":
      return "failed";
    case "cancelled":
    case "interrupted":
      return "cancelled";
    default:
      return null;
  }
}

function mapCompactionStatus(
  status: string | undefined,
): "in_progress" | "completed" | "failed" | "cancelled" {
  switch (status) {
    case "pending":
    case "running":
    case "waiting":
      return "in_progress";
    case "failed":
      return "failed";
    case "cancelled":
    case "interrupted":
      return "cancelled";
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
      const cmd = (item.command ?? item.input ?? item.description ?? "").trim();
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
      return (
        item.remoteChild?.title ||
        item.title ||
        (item.prompt ?? "").split("\n")[0]?.slice(0, 60) ||
        "Subagent"
      );
    default:
      return item.type;
  }
}

function toolOutputText(item: OrchestrationV2TurnItem): string {
  switch (item.type) {
    case "command_execution":
      return item.output ?? "";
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

function buildFileChangeContent(
  item: Extract<OrchestrationV2TurnItem, { readonly type: "file_change" }>,
): readonly Record<string, unknown>[] | undefined {
  const path = item.fileName;
  const opKind =
    item.operation === "create" ? "add" : item.operation === "delete" ? "delete" : "edit";

  if (item.operation === "create" && typeof item.newStr === "string") {
    return [
      {
        type: "diff",
        path,
        newText: item.newStr,
        _meta: { kind: "add" },
      },
    ];
  }

  if (typeof item.diffStr === "string" && item.diffStr.trim().length > 0) {
    const parsed = parseUnifiedDiffToOldNew(item.diffStr);
    if (parsed) {
      return [
        {
          type: "diff",
          path,
          ...(parsed.oldText !== undefined && opKind !== "add" ? { oldText: parsed.oldText } : {}),
          newText: parsed.newText,
          _meta: { kind: opKind },
        },
      ];
    }
    return [{ type: "content", content: { type: "text", text: item.diffStr } }];
  }

  if (typeof item.newStr === "string" && item.newStr.length > 0) {
    return [
      {
        type: "diff",
        path,
        newText: item.newStr,
        _meta: { kind: opKind },
      },
    ];
  }

  return undefined;
}

/**
 * Translates a T3 Code turn item snapshot/update into zero or more ACP `session/update` payloads,
 * tracking incremental cursor state per item ID so text/thought/plan/compaction deltas never duplicate.
 */
export function translateTurnItemToAcpUpdates(
  item: OrchestrationV2TurnItem,
  tracker: Map<string, TurnItemTrackingState>,
  options?: {
    readonly includeUserMessages?: boolean;
    readonly skipSubagentWithChildThread?: boolean;
    /** What fetching the item's withheld output or diff returned so far. */
    readonly detail?: TurnItemDetail;
  },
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
    const messageId = item.messageId || item.id;
    return [
      {
        sessionUpdate: "agent_message_chunk",
        ...(messageId ? { messageId } : {}),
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
    if (md.length === 0 || md === state.lastPlanContent) return [];
    state.lastPlanContent = md;
    return [
      {
        sessionUpdate: "plan_update",
        plan: {
          type: "markdown",
          planId: item.planId || item.id,
          content: md,
        },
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

  if (item.type === "compaction") {
    const status = mapCompactionStatus(item.status);
    const summary = item.summary ?? "";
    const out: Record<string, unknown>[] = [];
    if (!state.announced || state.lastStatus !== status) {
      state.announced = true;
      state.lastStatus = status;
      out.push({
        sessionUpdate: "compaction_update",
        compactionId: item.id,
        status,
      });
    }
    if (summary.length > state.textLength) {
      const delta = summary.slice(state.textLength);
      state.textLength = summary.length;
      out.push({
        sessionUpdate: "compaction_summary_chunk",
        compactionId: item.id,
        content: { type: "text", text: delta },
      });
    }
    return out;
  }

  if (item.type === "error") {
    if (state.announced) return [];
    state.announced = true;
    const title = item.failure?.message || item.message || "Error";
    const description = item.failure?.detail;
    return [
      {
        sessionUpdate: "notice",
        severity: "error",
        title,
        ...(description ? { description } : {}),
      },
    ];
  }

  if (item.type === "system_notice") {
    if (state.announced) return [];
    state.announced = true;
    const severity = item.level === "error" ? "error" : item.level === "warn" ? "warning" : "info";
    return [
      {
        sessionUpdate: "notice",
        severity,
        title: item.message,
      },
    ];
  }

  if (item.type === "handoff") {
    if (state.announced) return [];
    state.announced = true;
    const title = item.toModel ? `Switched model to ${item.toModel}` : "Thread handoff";
    return [
      {
        sessionUpdate: "notice",
        severity: "info",
        title,
        ...(item.summary ? { description: item.summary } : {}),
      },
    ];
  }

  if (item.type === "checkpoint") {
    if (state.announced) return [];
    state.announced = true;
    const fileCount = item.filesTotal?.count ?? item.files.length;
    if (fileCount <= 0) return [];
    return [
      {
        sessionUpdate: "notice",
        severity: "info",
        title: `Checkpoint saved (${fileCount} file${fileCount === 1 ? "" : "s"})`,
      },
    ];
  }

  if (item.type === "subagent" && options?.skipSubagentWithChildThread && item.childThreadId) {
    // Handled natively via `subagent_spawned` + child session stream + `subagent_state_update`
    return [];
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
    const withheld = isBodyWithheld(item);
    const detail = withheld ? options?.detail : undefined;
    const bodyPending = withheld && (!detail || detail.status === "loading");
    const body = withFetchedBody(item, detail);
    const missingBody = describeMissingBody(
      detail,
      item.type === "file_change" ? "diff" : "output",
    );
    const outText = toolOutputText(body) || (missingBody ?? "");
    const title = toolTitle(item);
    const kind = mapToolKind(item);
    const locations =
      item.type === "file_change"
        ? item.fileName
          ? [{ path: item.fileName }]
          : undefined
        : item.type === "file_read"
          ? item.fileName
            ? [{ path: item.fileName, ...(item.startLine ? { line: item.startLine } : {}) }]
            : undefined
          : undefined;

    const rawInput =
      item.type === "command_execution"
        ? {
            command: item.command ?? item.input ?? "",
            ...(item.description ? { description: item.description } : {}),
            ...(item.cwd ? { cwd: item.cwd } : {}),
          }
        : item.type === "file_change"
          ? { file_path: item.fileName }
          : item.type === "file_read"
            ? {
                path: item.fileName,
                ...(item.startLine ? { offset: item.startLine } : {}),
              }
            : body.type === "dynamic_tool"
              ? body.input
              : item.type === "web_search"
                ? { query: item.query }
                : item.type === "file_search"
                  ? { query: item.query ?? item.pattern, path: item.path }
                  : undefined;

    const settled = status === "completed" || status === "failed";
    const rawOutput =
      item.type === "command_execution" && !bodyPending && (item.exitCode !== undefined || settled)
        ? {
            output: outText,
            exit_code: item.exitCode ?? (status === "failed" ? 1 : 0),
          }
        : undefined;

    const content =
      (body.type === "file_change" ? buildFileChangeContent(body) : undefined) ??
      (outText.length > 0 && rawOutput === undefined
        ? [{ type: "content", content: { type: "text", text: outText } }]
        : undefined);

    const outputSig = `${outText.length}:${rawOutput ? rawOutput.exit_code : "none"}`;

    if (!state.announced) {
      state.announced = true;
      state.lastStatus = status;
      state.lastOutputSig = outputSig;
      return [
        {
          sessionUpdate: "tool_call",
          toolCallId: item.id,
          title,
          kind,
          status,
          ...(rawInput !== undefined ? { rawInput } : {}),
          ...(rawOutput !== undefined ? { rawOutput } : {}),
          ...(locations && locations.length > 0 ? { locations } : {}),
          ...(content ? { content } : {}),
        },
      ];
    }

    if (state.lastStatus === status && state.lastOutputSig === outputSig) {
      return [];
    }
    state.lastStatus = status;
    state.lastOutputSig = outputSig;
    return [
      {
        sessionUpdate: "tool_call_update",
        toolCallId: item.id,
        title,
        kind,
        status,
        ...(detail?.status === "ready" && rawInput !== undefined ? { rawInput } : {}),
        ...(rawOutput !== undefined ? { rawOutput } : {}),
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

/**
 * Builds a form-mode `elicitation/create` payload for a T3 Code `user_input_request`,
 * using Tern 1.0.3's `oneOf` choices, multi-select `array`/`anyOf`, and `<key>__other`
 * free-text companion fields so Tern's native Question Sheet answers cleanly with Enter.
 */
export function buildUserInputElicitationParams(
  sessionId: string,
  item: Extract<OrchestrationV2TurnItem, { readonly type: "user_input_request" }>,
): Record<string, unknown> {
  const properties: Record<string, unknown> = {};
  const required: string[] = [];

  for (const q of item.questions) {
    const title = q.header || q.question;
    const description = q.header && q.question !== q.header ? q.question : undefined;
    const opts = q.options ?? [];

    if (opts.length === 0) {
      properties[q.id] = {
        type: "string",
        title,
        ...(description ? { description } : {}),
      };
      required.push(q.id);
      continue;
    }

    if (q.multiSelect) {
      properties[q.id] = {
        type: "array",
        title,
        ...(description ? { description } : {}),
        items: {
          anyOf: opts.map((o) => ({
            const: o.value ?? o.label,
            title: o.label,
            ...(o.description ? { description: o.description } : {}),
          })),
        },
      };
      if (q.allowCustomAnswer !== false) {
        properties[`${q.id}__other`] = {
          type: "string",
          title: `${title} — Other`,
          description: "Optional custom answer",
        };
      }
      continue;
    }

    properties[q.id] = {
      type: "string",
      title,
      ...(description ? { description } : {}),
      oneOf: opts.map((o) => ({
        const: o.value ?? o.label,
        title: o.label,
        ...(o.description ? { description: o.description } : {}),
      })),
    };
    if (q.allowCustomAnswer !== false) {
      properties[`${q.id}__other`] = {
        type: "string",
        title: `${title} — Other`,
        description: "Your own answer instead",
      };
    }
  }

  const firstQuestion = item.questions[0];
  const message =
    item.questions.length === 1 && firstQuestion
      ? firstQuestion.question || firstQuestion.header || "Question"
      : `${item.questions.length} questions from T3 Code`;

  return {
    mode: "form",
    sessionId,
    message,
    requestedSchema: {
      type: "object",
      properties,
      ...(required.length > 0 ? { required } : {}),
    },
  };
}

export interface AcpElicitationResponse {
  readonly action?: "accept" | "decline" | "cancel" | string;
  readonly content?: Readonly<Record<string, unknown>>;
}

/**
 * Converts Tern's `CreateElicitationResponse` back into T3 Code `ProviderUserInputAnswers`.
 */
export function parseUserInputElicitationResponse(
  item: Extract<OrchestrationV2TurnItem, { readonly type: "user_input_request" }>,
  response: AcpElicitationResponse | undefined,
):
  | { readonly action: "accept"; readonly answers: ProviderUserInputAnswers }
  | { readonly action: "dismiss" } {
  if (!response || response.action !== "accept") {
    return { action: "dismiss" };
  }
  const content = response.content ?? {};
  const answers: Record<string, string | readonly string[]> = {};

  for (const q of item.questions) {
    const rawOther = content[`${q.id}__other`];
    const otherText = typeof rawOther === "string" ? rawOther.trim() : "";
    const rawVal = content[q.id];

    if (q.multiSelect) {
      const selected = Array.isArray(rawVal)
        ? rawVal.filter((v): v is string => typeof v === "string" && v.length > 0)
        : [];
      if (otherText.length > 0) {
        answers[q.id] = [...selected, otherText];
      } else if (selected.length > 0) {
        answers[q.id] = selected;
      }
    } else if (otherText.length > 0) {
      answers[q.id] = otherText;
    } else if (typeof rawVal === "string" && rawVal.length > 0) {
      answers[q.id] = rawVal;
    }
  }

  return { action: "accept", answers };
}

/**
 * Builds a form-mode `elicitation/create` payload for a T3 Code `secret_request`,
 * tagging secret fields with `_meta.codex.isSecret = true` so Tern masks them with bullets.
 */
export function buildSecretElicitationParams(
  sessionId: string,
  item: Extract<OrchestrationV2TurnItem, { readonly type: "secret_request" }>,
): Record<string, unknown> {
  const properties: Record<string, unknown> = {};
  const required: string[] = [];

  if (item.fields && item.fields.length > 0) {
    for (const f of item.fields) {
      const isSecret = f.secret !== false;
      properties[f.name] = {
        type: "string",
        title: f.label || f.name,
        ...(f.description ? { description: f.description } : {}),
        ...(isSecret ? { _meta: { codex: { isSecret: true } } } : {}),
      };
      if (f.required ?? !f.optional) {
        required.push(f.name);
      }
    }
  } else {
    properties.secret = {
      type: "string",
      title: item.label || "Secret",
      ...(item.reason ? { description: item.reason } : {}),
      _meta: { codex: { isSecret: true } },
    };
    required.push("secret");
  }

  return {
    mode: "form",
    sessionId,
    message: item.prompt || item.reason || `Secret requested: ${item.label}`,
    requestedSchema: {
      type: "object",
      properties,
      ...(required.length > 0 ? { required } : {}),
    },
  };
}

/**
 * Resolves `session/fork._meta.jetbrains.air.fork` (`messageId` or `sha256:<hex>`
 * `messageFingerprint` + 1-based `messageOccurrence`) against a T3 thread projection
 * so Tern's native Rewind / "Fork from here" cuts cleanly at the target T3 `runId`.
 */
export function resolveForkRunId(
  proj: OrchestrationV2ThreadProjection | null | undefined,
  meta: unknown,
): string | undefined {
  if (!proj || !meta || typeof meta !== "object") return undefined;
  const jetbrains = (meta as Record<string, unknown>).jetbrains;
  if (!jetbrains || typeof jetbrains !== "object") return undefined;
  const air = (jetbrains as Record<string, unknown>).air;
  if (!air || typeof air !== "object") return undefined;
  const fork = (air as Record<string, unknown>).fork;
  if (!fork || typeof fork !== "object") return undefined;

  const rec = fork as Record<string, unknown>;
  const messageId = typeof rec.messageId === "string" ? rec.messageId : undefined;
  const fingerprint =
    typeof rec.messageFingerprint === "string" ? rec.messageFingerprint : undefined;
  const occurrence =
    typeof rec.messageOccurrence === "number" && Number.isFinite(rec.messageOccurrence)
      ? Math.max(1, Math.floor(rec.messageOccurrence))
      : 1;

  const assistantItems = proj.visibleTurnItems
    .map((r) => r.item)
    .filter(
      (item): item is Extract<OrchestrationV2TurnItem, { readonly type: "assistant_message" }> =>
        item.type === "assistant_message",
    );

  if (messageId) {
    const direct = assistantItems.find(
      (item) => item.messageId === messageId || item.id === messageId,
    );
    if (direct?.runId) return direct.runId;
  }

  if (fingerprint) {
    let seen = 0;
    for (const item of assistantItems) {
      const hasher = new Bun.CryptoHasher("sha256");
      hasher.update(item.text ?? "");
      const digest = `sha256:${hasher.digest("hex")}`;
      if (digest === fingerprint) {
        seen += 1;
        if (seen === occurrence && item.runId) {
          return item.runId;
        }
      }
    }
  }

  return undefined;
}

/**
 * Converts Tern's `CreateElicitationResponse` back into T3 Code `SecretRequestAnswerPayload`.
 */
export function parseSecretElicitationResponse(
  item: Extract<OrchestrationV2TurnItem, { readonly type: "secret_request" }>,
  response: AcpElicitationResponse | undefined,
): SecretRequestAnswerPayload {
  if (!response || response.action !== "accept" || !response.content) {
    return { type: "decline" };
  }
  if (item.fields && item.fields.length > 0) {
    const values: Record<string, string> = {};
    for (const f of item.fields) {
      const val = response.content[f.name];
      if (typeof val === "string") {
        values[f.name] = val;
      }
    }
    return { type: "save", values };
  }
  const secret = typeof response.content.secret === "string" ? response.content.secret : "";
  if (secret.length === 0) {
    return { type: "decline" };
  }
  return { type: "save", secret };
}
