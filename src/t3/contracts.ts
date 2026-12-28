/**
 * Lightweight, zero-dependency TypeScript contracts for the T3 Code server wire protocol.
 * Replaces `@t3tools/contracts` and `effect/DateTime` with plain JSON-native types.
 */

export type IsoDateTime = string;

export type EnvironmentId = string;
export type ProjectId = string;
export type ThreadId = string;
export type RunId = string;
export type RunAttemptId = string;
export type NodeId = string;
export type MessageId = string;
export type PlanId = string;
export type TurnItemId = string;
export type CommandId = string;
export type RuntimeRequestId = string;
export type CheckpointId = string;
export type CheckpointScopeId = string;
export type ProviderSessionId = string;
export type ProviderThreadId = string;
export type ProviderTurnId = string;
export type ProviderInstanceId = string;
export type ScheduledTaskId = string;
export type UsageDay = string;

export const UsageDay = {
  make(value: string): UsageDay {
    return value;
  },
};

export const ThreadId = {
  make(value: string): ThreadId {
    return value;
  },
};

export const CommandId = {
  make(value: string): CommandId {
    return value;
  },
};

export const MessageId = {
  make(value: string): MessageId {
    return value;
  },
};

export const ORCHESTRATION_PROTOCOL_VERSION = 2 as const;
export const ORCHESTRATION_PROTOCOL_QUERY_PARAM = "orchestrationProtocol" as const;
export const CLIENT_CAPABILITIES_QUERY_PARAM = "clientCapabilities" as const;
export const SETTINGS_SECRET_REFERENCES_CAPABILITY = "settingsSecretReferences" as const;
export const HTTP_USAGE_LIMIT_SOURCES_CAPABILITY = "httpUsageLimitSources" as const;

export const SOCKET_FRAME_PARTS_QUERY_PARAM = "frameParts" as const;
export const SOCKET_ACK_WINDOW_QUERY_PARAM = "ackWindow" as const;
export const DEFAULT_SOCKET_ACK_WINDOW = 4 as const;

export const AuthTokenExchangeGrantType =
  "urn:ietf:params:oauth:grant-type:token-exchange" as const;
export const AuthAccessTokenType = "urn:ietf:params:oauth:token-type:access_token" as const;
export const AuthEnvironmentBootstrapTokenType =
  "urn:t3:params:oauth:token-type:environment-bootstrap" as const;

export const WS_METHODS = {
  projectsReadFile: "projects.readFile",
  projectsSearchEntries: "projects.searchEntries",
  assetsCreateUrl: "assets.createUrl",
  assetsPersistChatAttachments: "assets.persistChatAttachments",
  attachmentsCreateUploadUrl: "attachments.createUploadUrl",
  vcsListRefs: "vcs.listRefs",
  vcsSwitchRef: "vcs.switchRef",
  gitPreparePullRequestThread: "git.preparePullRequestThread",
  pullRequestsList: "pullRequests.list",
  toolsList: "tools.list",
  reviewGetDiffPreview: "review.getDiffPreview",
  subscribeServerConfig: "subscribeServerConfig",
  serverRefreshProviders: "server.refreshProviders",
  serverGetUsageSummary: "server.getUsageSummary",
  peerLinksList: "peerLinks.list",
  peerLinksPairClient: "peerLinks.pairClient",
  peerLinksAnswerRequest: "peerLinks.answerRequest",
  threadHandoffStart: "threadHandoff.start",
  threadHandoffCancel: "threadHandoff.cancel",
  workflowsSubscribe: "workflows.subscribe",
  workflowsAnswer: "workflows.answer",
  workflowsResume: "workflows.resume",
  workflowsCancel: "workflows.cancel",
  scheduledTasksSubscribe: "scheduledTasks.subscribe",
  scheduledTasksUpsert: "scheduledTasks.upsert",
  scheduledTasksSetEnabled: "scheduledTasks.setEnabled",
  scheduledTasksDelete: "scheduledTasks.delete",
  scheduledTasksRunNow: "scheduledTasks.runNow",
  secretsAnswerRequest: "secrets.answerRequest",
  agentFeedbackAnswerRequest: "agentFeedback.answerRequest",
  terminalAttach: "terminal.attach",
  terminalObserve: "terminal.observe",
  subscribeWorktreeSetup: "subscribeWorktreeSetup",
  worktreeSetupCancel: "worktreeSetup.cancel",
} as const;

export const ORCHESTRATION_V2_WS_METHODS = {
  dispatchCommand: "orchestration.dispatchCommand",
  getTurnDiff: "orchestration.getTurnDiff",
  getFullThreadDiff: "orchestration.getFullThreadDiff",
  searchThreads: "orchestration.searchThreads",
  searchThread: "orchestration.searchThread",
  getTurnItem: "orchestration.getTurnItem",
  getArchivedShellSnapshot: "orchestration.getArchivedShellSnapshot",
  getOlderSettledThreads: "orchestration.getOlderSettledThreads",
  forceStopThread: "orchestration.forceStopThread",
  launchThread: "orchestration.launchThread",
  subscribeShell: "orchestration.subscribeShell",
  subscribeThread: "orchestration.subscribeThread",
  subscribeCommandOutput: "orchestration.subscribeCommandOutput",
  subscribePromptSuggestion: "orchestration.subscribePromptSuggestion",
} as const;

export function toEpochMs(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string") {
    const ms = Date.parse(value);
    return Number.isFinite(ms) ? ms : null;
  }
  if (value instanceof Date) {
    const ms = value.getTime();
    return Number.isFinite(ms) ? ms : null;
  }
  if (typeof value === "object") {
    const rec = value as Record<string, unknown>;
    if (typeof rec.epochMilliseconds === "number" && Number.isFinite(rec.epochMilliseconds)) {
      return rec.epochMilliseconds;
    }
    if (typeof rec.epochMillis === "number" && Number.isFinite(rec.epochMillis)) {
      return rec.epochMillis;
    }
    if (typeof rec.__t3_dt === "number" && Number.isFinite(rec.__t3_dt)) {
      return rec.__t3_dt;
    }
  }
  return null;
}

export function formatIsoTimestamp(value: unknown): IsoDateTime {
  if (typeof value === "string") return value;
  const ms = toEpochMs(value);
  return ms !== null ? new Date(ms).toISOString() : new Date(0).toISOString();
}

export interface AuthClientPresentationMetadata {
  readonly surface?: "web" | "desktop" | "mobile" | "cli";
  readonly label?: string;
  readonly deviceType?: "desktop" | "tablet" | "mobile" | "phone" | "unknown";
  readonly os?: "macos" | "linux" | "windows" | "ios" | "android" | "other" | "unknown";
  readonly appVersion?: string;
}

export interface ExecutionEnvironmentCapabilities {
  readonly repositoryIdentity?: boolean;
  readonly shellThreadFamilies?: boolean;
  readonly wsAckWindow?: number;
  readonly [key: string]: unknown;
}

export interface ExecutionEnvironmentDescriptor {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly platform?: { readonly os?: string; readonly arch?: string };
  readonly serverVersion: string;
  readonly orchestrationProtocolVersion?: number;
  readonly capabilities: ExecutionEnvironmentCapabilities;
  readonly [key: string]: unknown;
}

export type RuntimeMode = "approval-required" | "auto-accept-edits" | "auto" | "full-access";

export type ProviderInteractionMode = "default" | "plan";

export type ProviderApprovalDecision = "accept" | "acceptForSession" | "decline" | "cancel";

export type ProviderUserInputAnswers = Readonly<Record<string, string | readonly string[]>>;

export interface ProviderOptionChoice {
  readonly id: string;
  readonly label: string;
  readonly isDefault?: boolean;
  readonly description?: string;
}

export type ProviderOptionDescriptor =
  | {
      readonly id: string;
      readonly type: "select";
      readonly label: string;
      readonly description?: string;
      readonly role?: string;
      readonly options: readonly ProviderOptionChoice[];
      readonly currentValue?: string;
      readonly promptInjectedValues?: readonly string[];
    }
  | {
      readonly id: string;
      readonly type: "boolean";
      readonly label: string;
      readonly description?: string;
      readonly role?: string;
      readonly currentValue?: boolean;
    };

export type SelectProviderOptionDescriptor = Extract<
  ProviderOptionDescriptor,
  { readonly type: "select" }
>;

export interface ProviderOptionSelection {
  readonly id: string;
  readonly value: string | boolean;
}

export interface ModelSelection {
  readonly instanceId: ProviderInstanceId;
  readonly model: string;
  readonly options?: readonly ProviderOptionSelection[];
}

export interface ServerProviderUsageWindow {
  readonly id: string;
  readonly label: string;
  readonly usedPercent: number;
  readonly resetsAt?: string;
  readonly windowDurationMins?: number;
  readonly [key: string]: unknown;
}

export interface ServerProviderUsageLimits {
  readonly status?: string;
  readonly checkedAt?: string | null;
  readonly windows: readonly ServerProviderUsageWindow[];
  readonly unavailable?: {
    readonly reason?: string;
    readonly message?: string;
  } | null;
  readonly needsUsageAccess?: boolean;
  readonly resetCredits?: {
    readonly availableCount?: number;
  } | null;
  readonly fetchedAt?: string;
  readonly error?: string;
  readonly [key: string]: unknown;
}

export interface UsageLimitSourceAccount {
  readonly id: string;
  readonly driver: string;
  readonly email?: string | null;
  readonly plan?: string | null;
  readonly usageLimits: ServerProviderUsageLimits;
}

export interface UsageLimitSourceQuotaAccount {
  readonly id: string;
  readonly label: string;
  readonly windows: readonly ServerProviderUsageWindow[];
}

export interface UsageLimitSourceSnapshot {
  readonly id: string;
  readonly label: string;
  readonly checkedAt: string | null;
  readonly accounts: readonly UsageLimitSourceAccount[];
  readonly quotaAccounts?: readonly UsageLimitSourceQuotaAccount[];
  readonly [key: string]: unknown;
}

export interface ServerProviderModel {
  readonly slug: string;
  readonly name: string;
  readonly shortName?: string;
  readonly subProvider?: string;
  readonly aliases?: readonly string[];
  readonly capabilities?: {
    readonly optionDescriptors?: readonly ProviderOptionDescriptor[];
    readonly optionProfileId?: string;
    readonly [key: string]: unknown;
  };
  readonly [key: string]: unknown;
}

export interface ServerProviderSkill {
  readonly name: string;
  readonly displayName?: string;
  readonly description?: string;
  readonly shortDescription?: string;
  readonly scope?: string;
  readonly enabled?: boolean;
  readonly path?: string;
  readonly [key: string]: unknown;
}

export interface ServerProviderSlashCommand {
  readonly name: string;
  readonly description?: string;
  readonly input?: { readonly hint?: string } | null;
  readonly [key: string]: unknown;
}

export interface ServerProviderAuth {
  readonly status?: string;
  readonly type?: string;
  readonly label?: string;
  readonly email?: string;
  readonly [key: string]: unknown;
}

export interface ServerProviderWorkspaceSnapshot {
  readonly cwd: string;
  readonly skills: readonly ServerProviderSkill[];
  readonly slashCommands: readonly ServerProviderSlashCommand[];
  readonly [key: string]: unknown;
}

export interface ServerProvider {
  readonly instanceId: ProviderInstanceId;
  readonly driver: string;
  readonly enabled: boolean;
  readonly status: string;
  readonly auth: ServerProviderAuth;
  readonly displayName?: string;
  readonly badgeLabel?: string;
  readonly accentColor?: string;
  readonly supportedRuntimeModes?: readonly RuntimeMode[];
  readonly showInteractionModeToggle?: boolean;
  readonly models: readonly ServerProviderModel[];
  readonly skills: readonly ServerProviderSkill[];
  readonly slashCommands: readonly ServerProviderSlashCommand[];
  readonly workspaceSnapshots?: readonly ServerProviderWorkspaceSnapshot[];
  readonly usageLimits?: ServerProviderUsageLimits;
  readonly [key: string]: unknown;
}

export interface ServerConfig {
  readonly environment: ExecutionEnvironmentDescriptor;
  readonly providers: readonly ServerProvider[];
  readonly settings?: Record<string, unknown>;
  readonly usageLimitSources?: readonly UsageLimitSourceSnapshot[];
  readonly modelCapabilityProfiles?: Readonly<Record<string, readonly ProviderOptionDescriptor[]>>;
  readonly [key: string]: unknown;
}

export type ServerConfigStreamEvent =
  | { readonly type: "snapshot"; readonly config: ServerConfig }
  | {
      readonly type: "providerStatuses";
      readonly payload: { readonly providers: readonly ServerProvider[] };
    }
  | {
      readonly type: "settingsUpdated";
      readonly payload: { readonly settings: Record<string, unknown> };
    }
  | {
      readonly type: "usageLimitSourcesUpdated";
      readonly payload: { readonly sources: readonly UsageLimitSourceSnapshot[] };
    }
  | { readonly type: string; readonly [key: string]: unknown };

export interface OrchestrationProjectShell {
  readonly id: ProjectId;
  readonly title: string;
  readonly workspaceRoot: string;
  readonly defaultModelSelection?: ModelSelection | null;
  readonly repositoryIdentity?: unknown;
  readonly [key: string]: unknown;
}

export interface OrchestrationV2AppThreadLineage {
  readonly parentThreadId?: ThreadId | null;
  readonly relationshipToParent?: string | null;
  readonly sideChat?: boolean;
  readonly workflowStep?: boolean;
  readonly [key: string]: unknown;
}

export interface ThreadPullRequestWatch {
  readonly startedAt?: IsoDateTime;
  readonly failedChecks?: readonly string[];
  readonly passed?: boolean;
  readonly passedChecks?: readonly string[];
  readonly checksPending?: boolean;
  readonly conflicting?: boolean;
  readonly rebaseRequired?: boolean;
  readonly awaitingApproval?: readonly string[];
  readonly until?: "merged" | string;
  readonly stoppedAt?: IsoDateTime | null;
  readonly [key: string]: unknown;
}

export interface ThreadPullRequestLink {
  readonly host: string;
  readonly repository: string;
  readonly number: number;
  readonly url: string;
  readonly source?: string;
  readonly watch?: ThreadPullRequestWatch | null;
  readonly snapshot?: {
    readonly title?: string;
    readonly state?: string;
    readonly isDraft?: boolean;
    readonly checksState?: string | null;
    readonly reviewDecision?: string | null;
    readonly mergeability?: string | null;
    readonly rebaseRequired?: boolean;
    readonly [key: string]: unknown;
  } | null;
}

export interface WorktreeSetupStage {
  readonly id: string;
  readonly status: "pending" | "running" | "done" | "skipped" | "warning" | "failed" | string;
  readonly startedAt?: IsoDateTime | null;
  readonly endedAt?: IsoDateTime | null;
  readonly percent?: number | null;
  readonly detail?: string | null;
  readonly tail?: readonly string[];
}

export interface WorktreeSetupSnapshot {
  readonly threadId: ThreadId;
  readonly phase: "running" | "done" | "failed" | "cancelled" | string;
  readonly startedAt: IsoDateTime;
  readonly endedAt?: IsoDateTime | null;
  readonly branch?: string | null;
  readonly baseRef?: string | null;
  readonly worktreePath?: string | null;
  readonly setupScript?: {
    readonly name: string;
    readonly command: string;
    readonly terminalId: string;
  } | null;
  readonly stages: readonly WorktreeSetupStage[];
  readonly error?: string | null;
  readonly sequence: number;
  readonly attemptId?: string;
}

export interface ThreadIssueLink {
  readonly tracker?: string;
  readonly host: string;
  readonly scope?: string;
  readonly key?: string;
  readonly displayKey: string;
  readonly title: string;
  readonly url: string;
  readonly [key: string]: unknown;
}

export interface ThreadToolOverrides {
  readonly mcpServers?: Readonly<Record<string, boolean>>;
  readonly skills?: Readonly<Record<string, boolean>>;
}

export interface AgentMcpServerEntry {
  readonly name: string;
  readonly summary: string;
  readonly definedBy: "settings" | "project" | string;
  readonly settingsEnabled: boolean;
  readonly enabled: boolean;
}

export interface AgentSkillToolEntry {
  readonly name: string;
  readonly description?: string;
  readonly providers: readonly ProviderInstanceId[];
  readonly settingsEnabled: boolean;
  readonly enabled: boolean;
}

export interface AgentToolsListResult {
  readonly mcpServers: readonly AgentMcpServerEntry[];
  readonly skills: readonly AgentSkillToolEntry[];
}

export interface PullRequestListEntry {
  readonly host: string;
  readonly projectId: ProjectId;
  readonly projectTitle?: string;
  readonly repository: string;
  readonly number: number;
  readonly title: string;
  readonly url: string;
  readonly headBranch?: string;
  readonly baseBranch?: string;
  readonly state?: string;
  readonly isDraft?: boolean;
  readonly checksState?: string;
  readonly reviewDecision?: string;
  readonly [key: string]: unknown;
}

export interface PullRequestListResult {
  readonly entries: readonly PullRequestListEntry[];
  readonly truncated?: boolean;
  readonly [key: string]: unknown;
}

export interface ThreadLimitRecoveryState {
  readonly status?: string;
  readonly reason?: string;
  readonly resetsAt?: IsoDateTime | null;
  readonly [key: string]: unknown;
}

export interface OrchestrationV2PendingBackgroundTask {
  readonly taskId: string;
  readonly kind: "command" | "monitor" | "subagent" | "background_task";
  readonly awaited?: boolean;
  readonly needsUserAction?: boolean;
  readonly providerInstanceId?: ProviderInstanceId;
  readonly label?: string;
  readonly description?: string;
  readonly command?: string;
  readonly startedAt?: IsoDateTime | null;
  readonly childThreadId?: ThreadId | null;
  readonly [key: string]: unknown;
}

export interface OrchestrationV2RuntimeRequest {
  readonly id: RuntimeRequestId;
  readonly nodeId: NodeId;
  readonly kind: string;
  readonly status: "pending" | "resolved" | "expired" | "cancelled";
  readonly detail?: string;
  readonly input?: unknown;
  readonly questions?: readonly {
    readonly id: string;
    readonly header?: string;
    readonly question: string;
    readonly multiSelect?: boolean;
    readonly options?: readonly {
      readonly label: string;
      readonly description?: string;
    }[];
  }[];
  readonly [key: string]: unknown;
}

export interface OrchestrationV2ThreadShell {
  readonly id: ThreadId;
  readonly projectId: ProjectId;
  readonly providerInstanceId: ProviderInstanceId;
  readonly title: string;
  readonly modelSelection: ModelSelection;
  readonly runtimeMode: RuntimeMode;
  readonly interactionMode: ProviderInteractionMode;
  readonly branch: string | null;
  readonly worktreePath: string | null;
  readonly status: string;
  readonly createdAt: IsoDateTime;
  readonly updatedAt: IsoDateTime;
  readonly archivedAt: IsoDateTime | null;
  readonly deletedAt: IsoDateTime | null;
  readonly settledAt: IsoDateTime | null;
  readonly settledOverride: string | null;
  readonly snoozedUntil: IsoDateTime | null;
  readonly pinnedAt?: IsoDateTime | null;
  readonly autoSettleDisabledAt?: IsoDateTime | null;
  readonly limitRecovery?: ThreadLimitRecoveryState | null;
  readonly toolOverrides?: ThreadToolOverrides | null;
  readonly lastVisitedAt?: IsoDateTime | null;
  readonly hasActionableProposedPlan?: boolean;
  readonly latestVisibleMessage?: {
    readonly text?: string;
    readonly [key: string]: unknown;
  } | null;
  readonly latestRunStartedAt?: IsoDateTime | null;
  readonly latestRunCompletedAt?: IsoDateTime | null;
  readonly activityRunStatus?: string | null;
  readonly activityRunStartedAt?: IsoDateTime | null;
  readonly blockedOnThreadWait?: boolean;
  readonly handoff?: {
    readonly role?: string;
    readonly peerThreadId?: string;
    readonly [key: string]: unknown;
  } | null;
  /** Why the checkpoint restore sent as command `requestId` failed after it was accepted. */
  readonly rollbackFailure?: { readonly requestId: CommandId; readonly message: string } | null;
  /** Repositories a finished restore left alone, because they had no snapshot. */
  readonly rollbackUnrestored?: {
    readonly requestId: CommandId;
    readonly repositories: readonly string[];
  } | null;
  readonly pendingRuntimeRequest: OrchestrationV2RuntimeRequest | null;
  readonly pendingBackgroundTasks?: readonly OrchestrationV2PendingBackgroundTask[];
  readonly runningSubagentCount?: number;
  readonly pullRequests?: readonly ThreadPullRequestLink[];
  readonly linkedPullRequest?: ThreadPullRequestLink | null;
  readonly issues?: readonly ThreadIssueLink[];
  readonly lineage: OrchestrationV2AppThreadLineage;
  readonly creationSource?: string;
  readonly activeProviderThreadId?: ProviderThreadId | null;
  readonly forkedFrom?: {
    readonly type: string;
    readonly threadId: ThreadId;
    readonly runId?: RunId;
  } | null;
  readonly [key: string]: unknown;
}

export interface OrchestrationV2ShellSnapshot {
  readonly schemaVersion: number;
  readonly snapshotSequence: number;
  readonly projects: readonly OrchestrationProjectShell[];
  readonly threads: readonly OrchestrationV2ThreadShell[];
  readonly archivedThreads: readonly OrchestrationV2ThreadShell[];
  readonly [key: string]: unknown;
}

export type OrchestrationV2ThreadShellPatch = Partial<OrchestrationV2ThreadShell>;

export type OrchestrationV2ShellStreamItem =
  | {
      readonly kind: "snapshot";
      readonly snapshot: OrchestrationV2ShellSnapshot;
      readonly resolvedRepositoryIdentityRoots?: readonly string[];
    }
  | { readonly kind: "synchronized" }
  | { readonly kind: "snapshot-required" }
  | { readonly kind: "cursor"; readonly sequence: number }
  | {
      readonly kind: "project.updated";
      readonly sequence: number;
      readonly project: OrchestrationProjectShell;
    }
  | { readonly kind: "project.removed"; readonly sequence: number; readonly projectId: ProjectId }
  | {
      readonly kind: "thread.updated";
      readonly sequence: number;
      readonly location: string;
      readonly thread: OrchestrationV2ThreadShell;
    }
  | {
      readonly kind: "thread.patched";
      readonly sequence: number;
      readonly location: string;
      readonly threadId: ThreadId;
      readonly patch: OrchestrationV2ThreadShellPatch;
    }
  | { readonly kind: "thread.removed"; readonly sequence: number; readonly threadId: ThreadId };

export type OrchestrationV2TurnItemStatus =
  "pending" | "running" | "waiting" | "completed" | "failed" | "cancelled" | "interrupted" | "idle";

export interface ChatAttachment {
  readonly type: "image" | "file";
  readonly id: string;
  readonly name: string;
  readonly mimeType: string;
  readonly sizeBytes: number;
  readonly [key: string]: unknown;
}

export interface OrchestrationV2CheckpointFileSummary {
  readonly path: string;
  readonly kind?: string;
  readonly additions?: number;
  readonly deletions?: number;
}

export interface OrchestrationV2Checkpoint {
  readonly id: CheckpointId;
  readonly scopeId: CheckpointScopeId;
  readonly ordinalWithinScope: number;
  readonly appRunOrdinal?: number | null;
  readonly status: string;
  readonly ref: string;
  readonly createdAt?: IsoDateTime;
  readonly files: readonly OrchestrationV2CheckpointFileSummary[];
  readonly [key: string]: unknown;
}

export interface RestartCancelledBackgroundWorkItem {
  readonly kind: "subagent" | "shell" | "monitor" | "task" | string;
  readonly label: string;
  readonly id?: string;
  readonly awaited?: boolean;
}

export interface OrchestrationV2Run {
  readonly id: RunId;
  readonly ordinal: number;
  readonly status:
    | "preparing"
    | "queued"
    | "starting"
    | "running"
    | "waiting"
    | "compacting"
    | "completed"
    | "failed"
    | "cancelled"
    | "interrupted"
    | "rolled_back";
  readonly startedAt?: IsoDateTime | null;
  readonly completedAt?: IsoDateTime | null;
  readonly createdAt?: IsoDateTime;
  readonly output?: unknown;
  readonly restartCancelledBackgroundWork?: readonly RestartCancelledBackgroundWorkItem[];
  readonly workspacePreparation?: { readonly type?: string };
  readonly [key: string]: unknown;
}

export interface OrchestrationV2RunAttempt {
  readonly id: RunAttemptId;
  readonly runId: RunId;
  readonly rootNodeId: NodeId;
  readonly status: string;
  readonly [key: string]: unknown;
}

export interface OrchestrationV2RemoteTaskChild {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly label: string;
  readonly title?: string;
  readonly runId?: RunId;
  readonly stoppedThere?: boolean;
}

export interface OrchestrationV2Subagent {
  readonly id: NodeId;
  readonly origin?: "app_owned" | "provider_native" | string;
  readonly driver: string;
  readonly prompt: string;
  readonly promptOmitted?: true;
  readonly result: string | null;
  readonly resultOmitted?: true;
  readonly status: OrchestrationV2TurnItemStatus;
  readonly title?: string | null;
  readonly model?: string | null;
  readonly childThreadId: ThreadId | null;
  readonly remoteChild?: OrchestrationV2RemoteTaskChild | null;
  readonly startedAt?: IsoDateTime | null;
  readonly completedAt?: IsoDateTime | null;
  readonly updatedAt?: IsoDateTime;
  readonly [key: string]: unknown;
}

export interface OrchestrationV2ProviderTurnTokenUsage {
  readonly usedTokens: number;
  readonly maxTokens?: number | null;
  readonly inputTokens?: number | null;
  readonly cachedInputTokens?: number | null;
  readonly outputTokens?: number | null;
  readonly reasoningOutputTokens?: number | null;
  readonly autoCompactThreshold?: number | null;
  readonly updatedAt: IsoDateTime;
}

export interface OrchestrationV2ProviderTurn {
  readonly id: ProviderTurnId;
  readonly providerThreadId: ProviderThreadId;
  readonly runAttemptId: RunAttemptId | null;
  readonly completedAt: IsoDateTime | null;
  readonly nativeTurnRef?: { readonly driver?: string } | null;
  readonly tokenUsage?: OrchestrationV2ProviderTurnTokenUsage;
  readonly turnTokenUsage?: unknown;
  readonly [key: string]: unknown;
}

export interface ThreadTokenUsageSnapshot {
  readonly usedTokens: number;
  readonly totalProcessedTokens?: number | null;
  readonly maxTokens?: number | null;
  readonly inputTokens?: number | null;
  readonly cachedInputTokens?: number | null;
  readonly outputTokens?: number | null;
  readonly reasoningOutputTokens?: number | null;
  readonly lastUsedTokens?: number | null;
  readonly lastInputTokens?: number | null;
  readonly lastCachedInputTokens?: number | null;
  readonly lastOutputTokens?: number | null;
  readonly lastReasoningOutputTokens?: number | null;
  readonly toolUses?: number | null;
  readonly durationMs?: number | null;
  readonly compactsAutomatically?: boolean | null;
  readonly autoCompactThreshold?: number | null;
  readonly cost?: number | null;
}

export interface OrchestrationV2ProviderThread {
  readonly id: ProviderThreadId;
  readonly appThreadId?: ThreadId;
  readonly providerInstanceId?: ProviderInstanceId;
  readonly status: string;
  readonly firstRunOrdinal: number | null;
  readonly nativeThreadRef: unknown;
  readonly providerSessionId: ProviderSessionId | null;
  readonly contextUsage?: ThreadTokenUsageSnapshot | null;
  readonly updatedAt: IsoDateTime;
  readonly [key: string]: unknown;
}

export interface OrchestrationV2Message {
  readonly id: MessageId;
  readonly role: string;
  readonly text: string;
  readonly streaming?: boolean;
  readonly updatedAt: IsoDateTime;
  readonly [key: string]: unknown;
}

export type OrchestrationV2Plan =
  | {
      readonly id: PlanId;
      readonly kind: "todo_list";
      readonly status: string;
      readonly runId?: RunId | null;
      readonly reportedByRunId?: RunId | null;
      readonly steps: readonly {
        readonly id?: string | null;
        readonly text: string;
        readonly status: string;
      }[];
    }
  | {
      readonly id: PlanId;
      readonly kind: "proposed_plan";
      readonly status: string;
      readonly runId?: RunId | null;
      readonly markdown: string;
    };

export interface DeferredWorkMarker {
  readonly cursor: string;
  readonly itemCount: number;
  readonly lastOrdinal?: number;
  readonly deferredTurn?: boolean;
}

export interface OrchestrationV2TurnItemBase {
  readonly id: TurnItemId;
  readonly threadId: ThreadId;
  readonly runId: RunId | null;
  readonly nodeId: NodeId | null;
  readonly ordinal: number;
  readonly status: OrchestrationV2TurnItemStatus;
  readonly title?: string | null;
  readonly createdAt?: IsoDateTime;
  readonly startedAt?: IsoDateTime | null;
  readonly completedAt?: IsoDateTime | null;
  readonly updatedAt: IsoDateTime;
  readonly providerThreadId?: ProviderThreadId | null;
  readonly deferredWork?: DeferredWorkMarker;
}

export interface LinkedSenderRef {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly title: string;
}

export type OrchestrationV2TurnItem =
  | (OrchestrationV2TurnItemBase & {
      readonly type: "user_message";
      readonly messageId: MessageId;
      readonly text: string;
      readonly textOmitted?: true;
      readonly attachments?: readonly ChatAttachment[];
      readonly inputIntent?: string;
      readonly idleCompaction?: "beforeCacheExpires" | "onReturn" | string;
      readonly freshContext?: boolean;
      readonly scheduledTaskId?: string;
      readonly senderThreadId?: ThreadId;
      readonly linkedSender?: LinkedSenderRef;
      readonly workflowScript?: boolean;
      readonly modelSwitch?: {
        readonly from?: ModelSelection | null;
        readonly to?: ModelSelection | null;
      } | null;
    })
  | (OrchestrationV2TurnItemBase & {
      readonly type: "assistant_message";
      readonly messageId: MessageId;
      readonly text: string;
      readonly textOmitted?: true;
      readonly streaming?: boolean;
      readonly attachments?: readonly ChatAttachment[];
    })
  | (OrchestrationV2TurnItemBase & {
      readonly type: "reasoning";
      readonly text: string;
      readonly textOmitted?: true;
      readonly streaming?: boolean;
    })
  | (OrchestrationV2TurnItemBase & {
      readonly type: "command_execution";
      readonly command?: string;
      readonly input?: string;
      readonly description?: string;
      readonly cwd?: string;
      readonly output?: string;
      readonly exitCode?: number;
      /** Output was withheld; fetch it with `getTurnItem`. */
      readonly outputOmitted?: boolean;
      readonly outputIndicatesFailure?: boolean;
      readonly background?: boolean;
      readonly monitor?: boolean;
    })
  | (OrchestrationV2TurnItemBase & {
      readonly type: "file_change";
      readonly fileName: string;
      readonly operation?: "create" | "edit" | "delete" | "move" | string;
      readonly diffStr?: string;
      readonly newStr?: string;
      readonly additions?: number;
      readonly deletions?: number;
    })
  | (OrchestrationV2TurnItemBase & {
      readonly type: "file_read";
      readonly fileName: string;
      readonly startLine?: number;
      readonly endLine?: number;
      readonly content?: string;
    })
  | (OrchestrationV2TurnItemBase & {
      readonly type: "file_search";
      readonly query?: string;
      readonly pattern?: string;
      readonly path?: string;
      readonly results?: readonly {
        readonly fileName: string;
        readonly line?: number;
        readonly preview?: string;
      }[];
    })
  | (OrchestrationV2TurnItemBase & {
      readonly type: "web_search";
      readonly query?: string;
      readonly queries?: readonly string[];
      readonly patterns?: readonly string[];
      readonly results?: readonly {
        readonly title?: string;
        readonly url?: string;
        readonly snippet?: string;
      }[];
    })
  | (OrchestrationV2TurnItemBase & {
      readonly type: "dynamic_tool";
      readonly toolName: string;
      readonly input?: unknown;
      readonly output?: unknown;
      /** Output was withheld or compacted; fetch it with `getTurnItem`. */
      readonly outputOmitted?: boolean;
      readonly error?: string | null;
    })
  | (OrchestrationV2TurnItemBase & {
      readonly type: "proposed_plan";
      readonly planId: PlanId;
      readonly markdown: string;
      readonly streaming?: boolean;
    })
  | (OrchestrationV2TurnItemBase & {
      readonly type: "todo_list";
      readonly planId: PlanId;
      readonly explanation?: string;
      readonly steps: readonly {
        readonly id?: string | null;
        readonly text: string;
        readonly status: string;
      }[];
    })
  | (OrchestrationV2TurnItemBase & {
      readonly type: "subagent";
      readonly subagentId: NodeId;
      readonly origin?: string;
      readonly driver: string;
      readonly prompt: string;
      readonly promptOmitted?: true;
      readonly result: string | null;
      readonly resultOmitted?: true;
      readonly childThreadId?: ThreadId | null;
      readonly remoteChild?: OrchestrationV2RemoteTaskChild | null;
      readonly model?: string | null;
    })
  | (OrchestrationV2TurnItemBase & {
      readonly type: "approval_request";
      readonly requestId: RuntimeRequestId;
      readonly kind?: string;
      readonly command?: string;
      readonly prompt?: string;
      readonly reason?: string;
      readonly detail?: string;
      readonly decision?: ProviderApprovalDecision | null;
      readonly requestKind?: string;
      readonly summary?: string;
    })
  | (OrchestrationV2TurnItemBase & {
      readonly type: "user_input_request";
      readonly requestId: RuntimeRequestId;
      readonly dismissible?: boolean;
      readonly questions: readonly {
        readonly id: string;
        readonly header?: string;
        readonly question: string;
        readonly multiSelect?: boolean;
        /** `false`: only the listed options are valid; the server cancels on any other answer. */
        readonly allowCustomAnswer?: boolean;
        readonly options: readonly {
          readonly label: string;
          readonly value?: string;
          readonly description?: string;
          readonly preview?: string;
        }[];
      }[];
      readonly answers?: ProviderUserInputAnswers | null;
    })
  | (OrchestrationV2TurnItemBase & {
      readonly type: "secret_request";
      readonly secretStatus: "pending" | "saved" | "declined" | string;
      readonly prompt?: string;
      readonly label: string;
      readonly reason?: string | null;
      readonly placeholder?: string | null;
      readonly url?: string | null;
      readonly summary?: string;
      readonly fields?: readonly {
        readonly name: string;
        readonly label?: string;
        readonly description?: string;
        readonly placeholder?: string | null;
        readonly optional?: boolean;
        readonly required?: boolean;
        readonly secret?: boolean;
      }[];
      readonly answered?: boolean;
      readonly declined?: boolean;
    })
  | (OrchestrationV2TurnItemBase & {
      readonly type: "checkpoint";
      readonly checkpointId: CheckpointId;
      readonly scopeId?: CheckpointScopeId;
      readonly files: readonly OrchestrationV2CheckpointFileSummary[];
      readonly filesOmitted?: true;
      readonly filesTotal?: { readonly count: number };
    })
  | (OrchestrationV2TurnItemBase & {
      readonly type: "compaction";
      readonly beforeTokenCount?: number | null;
      readonly afterTokenCount?: number | null;
      readonly summary?: string | null;
    })
  | (OrchestrationV2TurnItemBase & {
      readonly type: "error";
      readonly message?: string;
      readonly failure: {
        readonly code?: string;
        readonly message: string;
        readonly detail?: string;
      };
    })
  | (OrchestrationV2TurnItemBase & {
      readonly type: "system_notice";
      readonly level?: "info" | "warn" | "error" | string;
      readonly message: string;
    })
  | (OrchestrationV2TurnItemBase & {
      readonly type: "run_interrupt_request" | "run_interrupt_result";
      readonly reason?: string;
      readonly message: string;
    })
  | (OrchestrationV2TurnItemBase & {
      readonly type: "handoff";
      readonly toModel?: string | null;
      readonly toProviderInstanceId: string;
      readonly summary?: string | null;
      readonly strategy?: string | null;
      readonly fromModelSelections?: readonly ModelSelection[];
    })
  | (OrchestrationV2TurnItemBase & {
      readonly type: "handoff_request";
      readonly handoffStatus: string;
      readonly acceptedLabel?: string | null;
      readonly label?: string | null;
      readonly environmentId?: string | null;
      readonly projectId?: string | null;
      readonly continuationPrompt?: string | null;
      readonly failure?: string | null;
    })
  | (OrchestrationV2TurnItemBase & {
      readonly type: "fork";
      readonly source: { readonly type: string; readonly threadId?: ThreadId };
    })
  | (OrchestrationV2TurnItemBase & {
      readonly type: "thread_created";
      readonly targetThreadId: ThreadId;
      readonly targetModel?: string;
    })
  | (OrchestrationV2TurnItemBase & {
      readonly type: "link_request";
      readonly linkStatus: string;
      readonly linkedLabel?: string | null;
      readonly label?: string | null;
      readonly hint?: string | null;
      readonly url?: string | null;
      readonly reason?: string | null;
      readonly environmentId?: string | null;
    })
  | (OrchestrationV2TurnItemBase & {
      readonly type: "feedback_request";
      readonly feedbackStatus: string;
      readonly preview?: {
        readonly kind?: string;
        readonly subject?: string;
        readonly expected?: string;
        readonly actual?: string;
        readonly workaround?: string;
      } | null;
    })
  | (OrchestrationV2TurnItemBase & {
      readonly type: "notification";
      readonly source: { readonly kind: string; readonly childThreadId?: ThreadId | null };
      readonly summary: string;
      readonly outcome?: string;
      readonly detail?: string | null;
    })
  | (OrchestrationV2TurnItemBase & {
      readonly type: "context_handoff" | "status_notice" | "note";
      readonly reason?: string;
      readonly message?: string;
      readonly text?: string;
      readonly summary?: string;
    });

export interface OrchestrationV2ProjectedTurnItem {
  readonly position: number;
  readonly visibility: "local" | "inherited" | string;
  readonly sourceThreadId: ThreadId;
  readonly sourceItemId: TurnItemId;
  readonly item: OrchestrationV2TurnItem;
}

export interface OrchestrationV2ThreadProjection {
  readonly thread: OrchestrationV2ThreadShell;
  readonly updatedAt: IsoDateTime;
  readonly runs: readonly OrchestrationV2Run[];
  readonly attempts: readonly OrchestrationV2RunAttempt[];
  readonly nodes: readonly { readonly id: NodeId; readonly [key: string]: unknown }[];
  readonly subagents: readonly OrchestrationV2Subagent[];
  readonly providerSessions: readonly {
    readonly id: ProviderSessionId;
    readonly [key: string]: unknown;
  }[];
  readonly providerThreads: readonly OrchestrationV2ProviderThread[];
  readonly providerTurns: readonly OrchestrationV2ProviderTurn[];
  readonly runtimeRequests: readonly OrchestrationV2RuntimeRequest[];
  readonly messages: readonly OrchestrationV2Message[];
  readonly plans: readonly OrchestrationV2Plan[];
  readonly turnItems: readonly OrchestrationV2TurnItem[];
  readonly visibleTurnItems: readonly OrchestrationV2ProjectedTurnItem[];
  readonly checkpointScopes: readonly {
    readonly id: CheckpointScopeId;
    readonly [key: string]: unknown;
  }[];
  readonly checkpoints: readonly OrchestrationV2Checkpoint[];
  readonly contextHandoffs: readonly { readonly id: string; readonly [key: string]: unknown }[];
  readonly contextTransfers: readonly {
    readonly id: string;
    readonly type?: string;
    readonly targetThreadId?: ThreadId;
    readonly sourceThreadId?: ThreadId;
    readonly sourcePoint?: { readonly runId?: RunId };
    readonly sourceProviderInstanceId?: ProviderInstanceId;
    readonly status?: string;
    readonly resolution?: { readonly strategy?: string };
    readonly sourceTokenUsage?: OrchestrationV2ProviderTurnTokenUsage;
    readonly [key: string]: unknown;
  }[];
  readonly [key: string]: unknown;
}

export interface OrchestrationV2DomainEvent {
  readonly type: string;
  readonly threadId: ThreadId;
  readonly occurredAt: IsoDateTime;
  readonly cleanup?: boolean;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  readonly payload: any;
}

export type OrchestrationV2ThreadTextDelta =
  | {
      readonly kind: "text-delta";
      readonly sequence: number;
      readonly target: "message";
      readonly id: MessageId;
      readonly offset: number;
      readonly chunk: string;
      readonly occurredAt: IsoDateTime;
      readonly updatedAt?: IsoDateTime;
      readonly done?: true;
      readonly mirrorItemId?: TurnItemId;
      readonly mirrorUpdatedAt?: IsoDateTime;
    }
  | {
      readonly kind: "text-delta";
      readonly sequence: number;
      readonly target: "turn-item";
      readonly id: TurnItemId;
      readonly offset: number;
      readonly chunk: string;
      readonly occurredAt: IsoDateTime;
      readonly updatedAt?: IsoDateTime;
      readonly done?: true;
    }
  | {
      readonly kind: "text-delta";
      readonly sequence: number;
      readonly target: "plan";
      readonly id: PlanId;
      readonly offset: number;
      readonly chunk: string;
      readonly occurredAt: IsoDateTime;
      readonly mirrorItemId?: TurnItemId;
      readonly mirrorUpdatedAt?: IsoDateTime;
    };

export type OrchestrationV2ThreadStreamItem =
  | {
      readonly kind: "snapshot";
      readonly projection: OrchestrationV2ThreadProjection;
      readonly snapshotSequence: number;
      readonly hasMoreHistory?: boolean;
      readonly historyCursor?: string | null;
      readonly latestLocalTurnOrdinal?: number | null;
      readonly turnItemsOmitLocalVisible?: true;
    }
  | { readonly kind: "synchronized" }
  | { readonly kind: "unknown-event"; readonly sequence: number }
  | OrchestrationV2ThreadTextDelta
  | {
      readonly kind: "event";
      readonly sequence: number;
      readonly event: OrchestrationV2DomainEvent;
    };

export type OrchestrationV2Command = {
  readonly type: string;
  readonly commandId: CommandId;
  readonly [key: string]: unknown;
};

export interface OrchestrationV2CommandOutputFrame {
  readonly kind: "replace" | "append";
  readonly text: string;
  readonly truncated: boolean;
  readonly running: boolean;
}

export type OrchestrationV2PromptSuggestion = {
  readonly runId: RunId;
  readonly text: string;
} | null;

export interface OrchestrationV2ForceStopThreadResult {
  readonly outcome: string;
  readonly [key: string]: unknown;
}

export interface OrchestrationV2SearchThreadMatch {
  readonly threadId: ThreadId;
  readonly title?: string;
  readonly snippet?: string;
  readonly itemId?: TurnItemId;
  readonly [key: string]: unknown;
}

export type OrchestrationThreadSearchMatch = OrchestrationV2SearchThreadMatch;

export interface OrchestrationV2SearchThreadsResult {
  readonly matches?: readonly OrchestrationV2SearchThreadMatch[];
  readonly threads?: readonly OrchestrationV2ThreadShell[];
  readonly results?: readonly OrchestrationV2SearchThreadMatch[];
  readonly [key: string]: unknown;
}

export interface OrchestrationV2SearchThreadResult {
  readonly totalMatches: number;
  readonly activeIndex: number;
  readonly total?: number;
  readonly index?: number;
  readonly match?: {
    readonly itemId: TurnItemId;
    readonly snippet?: string;
    readonly [key: string]: unknown;
  } | null;
  readonly matches?: readonly {
    readonly itemId: TurnItemId;
    readonly snippet?: string;
    readonly [key: string]: unknown;
  }[];
  readonly [key: string]: unknown;
}

export interface OrchestrationV2ThreadHistoryPage {
  readonly snapshotSequence: number;
  readonly items: readonly OrchestrationV2ProjectedTurnItem[];
  readonly subagents?: readonly OrchestrationV2Subagent[];
  readonly messages?: readonly OrchestrationV2Message[];
  readonly nextCursor: string | null;
  readonly hasMoreHistory: boolean;
}

export interface OrchestrationV2OlderSettledThreadsPage {
  readonly threads: readonly OrchestrationV2ThreadShell[];
  readonly [key: string]: unknown;
}

export interface OrchestrationGetTurnDiffResult {
  readonly threadId: ThreadId;
  readonly fromTurnCount: number;
  readonly toTurnCount: number;
  readonly diff: string;
}

export interface OrchestrationGetFullThreadDiffResult {
  readonly threadId: ThreadId;
  readonly toTurnCount: number;
  readonly diff: string;
}

export interface ReviewDiffPreviewSource {
  readonly kind: string;
  readonly diff?: string;
  readonly patch?: string;
  readonly files?: readonly { readonly path: string; readonly diff?: string }[];
  readonly [key: string]: unknown;
}

export interface ProjectEntry {
  readonly path: string;
  readonly kind: "file" | "directory";
}

export interface ProjectReadFileResult {
  readonly relativePath: string;
  readonly contents: string;
  readonly byteLength: number;
  readonly truncated?: boolean;
  readonly [key: string]: unknown;
}

export interface VcsRef {
  readonly name: string;
  readonly kind?: string;
  readonly current?: boolean;
  readonly isDefault?: boolean;
  readonly worktreePath?: string | null;
  readonly remote?: string | null;
  readonly [key: string]: unknown;
}

export interface VcsListRefsResult {
  readonly refs: readonly VcsRef[];
  readonly [key: string]: unknown;
}

export interface VcsSwitchRefResult {
  readonly refName?: string;
  readonly branch?: string;
  readonly [key: string]: unknown;
}

export interface GitPreparePullRequestThreadResult {
  readonly pullRequest: {
    readonly number: number;
    readonly title: string;
    readonly url: string;
    readonly [key: string]: unknown;
  };
  readonly branch: string;
  readonly worktreePath?: string | null;
  readonly [key: string]: unknown;
}

export type AssetResource =
  | {
      readonly _tag: "attachment";
      readonly attachmentId: string;
      readonly fileName?: string;
      readonly mimeType?: string;
      readonly disposition?: string;
      readonly renderIntent?: string;
    }
  | { readonly _tag: "media-file"; readonly threadId: ThreadId; readonly path: string }
  | {
      readonly _tag: "tool-output-image";
      readonly threadId: ThreadId;
      readonly itemId: TurnItemId;
      readonly index: number;
    }
  | {
      readonly _tag: "preview-recording";
      readonly threadId: ThreadId;
      readonly recordingId: string;
    }
  | { readonly _tag: string; readonly [key: string]: unknown };

export interface AssetCreateUrlResult {
  readonly relativeUrl: string;
  readonly [key: string]: unknown;
}

export interface WorkflowRun {
  readonly runId: string;
  readonly workflow: string;
  readonly version: string | number;
  readonly title: string;
  readonly status: string;
  readonly startedAt: IsoDateTime;
  readonly updatedAt?: IsoDateTime | null;
  readonly detail?: string;
  readonly progress?: {
    readonly step?: { readonly name: string } | null;
    readonly done: number;
    readonly failed: number;
  } | null;
  readonly subject?: {
    readonly kind: string;
    readonly key: string;
    readonly title?: string | null;
    readonly url?: string | null;
  } | null;
  readonly [key: string]: unknown;
}

export interface WorkflowQuestion {
  readonly runId: string;
  readonly name: string;
  readonly askedAt: IsoDateTime;
  readonly request?: unknown;
  readonly thread?: { readonly threadId: ThreadId; readonly environmentId?: string | null } | null;
  readonly [key: string]: unknown;
}

export interface WorkflowSummary {
  readonly name: string;
  readonly description?: string;
  readonly version?: string | number;
  readonly triggers: readonly string[];
  readonly asks?: readonly { readonly kind: string; readonly label: string }[];
  readonly [key: string]: unknown;
}

export interface WorkflowRunsSnapshot {
  readonly workflows: readonly WorkflowSummary[];
  readonly runs: readonly WorkflowRun[];
  readonly questions: readonly WorkflowQuestion[];
  readonly unlisted?: number;
}

export type WorkflowRunsUpdate =
  | WorkflowRunsSnapshot
  | {
      readonly _tag: "WorkflowRunsDelta";
      readonly runs: readonly WorkflowRun[];
      readonly removed: readonly string[];
      readonly questions: readonly WorkflowQuestion[];
      readonly closed: readonly { readonly runId: string; readonly name: string }[];
      readonly unlisted?: number;
    };

export interface UsageSummaryInput {
  readonly sinceDay: UsageDay;
  readonly untilDay: UsageDay;
  readonly timeZone: string;
  readonly awaitRefresh?: boolean;
  readonly maxStaleMs?: number;
}

export interface UsageSummaryBucket {
  readonly day: string;
  readonly provider: string;
  readonly model: string;
  readonly costUsd: number;
  readonly cacheSavingsUsd: number;
  readonly sessions: number;
  readonly totals: {
    readonly uncachedInputTokens: number;
    readonly cachedInputTokens: number;
    readonly cacheCreationTokens: number;
    readonly outputTokens: number;
    readonly reasoningOutputTokens?: number;
  };
  readonly [key: string]: unknown;
}

export interface UsageSummarySource {
  readonly id?: string;
  readonly provider?: string;
  readonly distinctSessions: number;
  readonly [key: string]: unknown;
}

export interface UsageSummary {
  readonly buckets: readonly UsageSummaryBucket[];
  readonly sources: readonly UsageSummarySource[];
  readonly updatedAt?: IsoDateTime;
  readonly [key: string]: unknown;
}

export interface PeerLinkSummary {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly status: string;
  readonly urls: readonly string[];
  readonly [key: string]: unknown;
}

export type PeerLinkClientPairingResult =
  | {
      readonly type: "credential";
      readonly credential: string;
      readonly label?: string;
      readonly urls: readonly string[];
    }
  | {
      readonly type: "unsupported";
      readonly reason: string;
    };

export const MIN_SCHEDULED_TASK_INTERVAL_MS = 60_000 as const;

export type ScheduledTaskSchedule =
  | { readonly type: "interval"; readonly everyMs: number }
  | {
      readonly type: "fixed_time";
      readonly timeOfDay: string;
      readonly weekdays?: readonly number[];
    }
  | { readonly type: "once"; readonly runAt: IsoDateTime }
  | {
      readonly type: "webhook";
      readonly signature?: {
        readonly header: string;
        readonly encoding: "hex" | "base64";
        readonly prefix: string;
      };
      readonly maxDeliveryAgeMinutes?: number;
      readonly [key: string]: unknown;
    };

export type ScheduledTaskRunStatus = "never" | "running" | "succeeded" | "failed";
export type ScheduledTaskSendMode = "queue" | "auto";
export type ScheduledTaskThreadMode = "new_thread" | "continue" | "fresh_session";

export type ScheduledTaskWorkspaceStrategy =
  | { readonly type: "root"; readonly branch?: string }
  | { readonly type: "worktree"; readonly branch?: string; readonly startFromOrigin?: boolean };

export interface ScheduledTaskWebhookEndpoint {
  readonly path: string;
  readonly url: string | null;
  readonly hasSecret: boolean;
}

export interface ScheduledTask {
  readonly id: ScheduledTaskId;
  readonly title: string;
  readonly prompt: string;
  readonly enabled: boolean;
  readonly schedule: ScheduledTaskSchedule;
  readonly projectId: ProjectId;
  readonly threadId: ThreadId | null;
  readonly threadMode?: ScheduledTaskThreadMode;
  readonly sendMode: ScheduledTaskSendMode;
  readonly workspaceStrategy: ScheduledTaskWorkspaceStrategy;
  readonly modelSelection: ModelSelection;
  readonly runtimeMode: RuntimeMode;
  readonly interactionMode: ProviderInteractionMode;
  readonly createdAt: IsoDateTime;
  readonly updatedAt: IsoDateTime;
  readonly nextRunAt: IsoDateTime | null;
  readonly lastRunAt: IsoDateTime | null;
  readonly lastRunStatus: ScheduledTaskRunStatus;
  readonly lastRunError: string | null;
  readonly lastRunQueued?: boolean;
  readonly lastRunInProgress?: boolean;
  readonly runCount: number;
  readonly gateScript?: string;
  readonly webhook?: ScheduledTaskWebhookEndpoint;
  readonly blockedByPolicy?: string;
  readonly [key: string]: unknown;
}

export interface ScheduledTaskListResult {
  readonly tasks: readonly ScheduledTask[];
  readonly timeZone?: string;
}

export interface ScheduledTaskUpsertInput {
  readonly id?: ScheduledTaskId;
  readonly requireExisting?: boolean;
  readonly commandId?: CommandId;
  readonly title: string;
  readonly prompt: string;
  readonly enabled: boolean;
  readonly schedule: ScheduledTaskSchedule;
  readonly projectId: ProjectId;
  readonly threadId?: ThreadId | null;
  readonly unbindThread?: boolean;
  readonly threadMode?: ScheduledTaskThreadMode;
  readonly sendMode?: ScheduledTaskSendMode;
  readonly workspaceStrategy: ScheduledTaskWorkspaceStrategy;
  readonly modelSelection: ModelSelection;
  readonly runtimeMode: RuntimeMode;
  readonly interactionMode: ProviderInteractionMode;
  readonly gateScript?: string | null;
  readonly createdBy?: "user" | "agent" | "system";
  readonly creationSource?: string;
}
