import type {
  AgentToolsListResult,
  AssetCreateUrlResult,
  AssetResource,
  CheckpointId,
  CheckpointScopeId,
  CommandId,
  EnvironmentId,
  ExecutionEnvironmentDescriptor,
  GitPreparePullRequestThreadResult,
  ModelSelection,
  OrchestrationGetFullThreadDiffResult,
  OrchestrationGetTurnDiffResult,
  OrchestrationV2CommandOutputFrame,
  OrchestrationV2ForceStopThreadResult,
  OrchestrationV2OlderSettledThreadsPage,
  OrchestrationV2PromptSuggestion,
  OrchestrationV2SearchThreadResult,
  OrchestrationV2SearchThreadsResult,
  OrchestrationV2ShellSnapshot,
  OrchestrationV2ThreadHistoryPage,
  PeerLinkClientPairingResult,
  PeerLinkSummary,
  ProjectEntry,
  ProjectId,
  ProjectReadFileResult,
  ProviderApprovalDecision,
  ProviderInteractionMode,
  ProviderUserInputAnswers,
  PullRequestListResult,
  ReviewDiffPreviewSource,
  RunId,
  RuntimeMode,
  RuntimeRequestId,
  ScheduledTask,
  ScheduledTaskId,
  ScheduledTaskListResult,
  ScheduledTaskUpsertInput,
  ServerConfig,
  ThreadId,
  ThreadToolOverrides,
  OrchestrationV2TurnItem,
  TurnItemId,
  UsageSummary,
  UsageSummaryInput,
  VcsListRefsResult,
  VcsSwitchRefResult,
  WorkflowRunsSnapshot,
  WorktreeSetupSnapshot,
} from "./contracts.ts";
import type { ThreadStreamState } from "./reducers.ts";

import type { T3ServerEndpoint } from "./discover.ts";

export type SecretRequestAnswerPayload =
  | { readonly type: "save"; readonly secret: string }
  | { readonly type: "save"; readonly values: Readonly<Record<string, string>> }
  | { readonly type: "decline" };

export interface T3SubscriptionHandle {
  readonly close: () => Promise<void>;
}

export interface PendingImageAttachment {
  readonly type: "image";
  readonly name: string;
  readonly mimeType: string;
  readonly sizeBytes: number;
  readonly dataUrl?: string;
  readonly localPath?: string;
}

export interface PendingFileAttachment {
  readonly type: "file";
  readonly name: string;
  readonly mimeType: string;
  readonly sizeBytes: number;
  readonly localPath: string;
}

export type PendingChatAttachment = PendingImageAttachment | PendingFileAttachment;

export interface SendMessageOptions {
  readonly dispatchMode?: "auto" | "steer" | "queue";
  readonly modelSelection?: ModelSelection;
  readonly attachments?: readonly PendingChatAttachment[];
}

export interface LaunchThreadOptions {
  readonly projectId: ProjectId;
  readonly title: string;
  readonly modelSelection: ModelSelection;
  readonly runtimeMode?: RuntimeMode;
  readonly interactionMode?: ProviderInteractionMode;
  readonly workspaceMode?: "root" | "worktree";
  /** The branch to work on; in a new worktree, the name of the branch to create. */
  readonly branch?: string;
  /** Reuses this worktree instead of creating one. */
  readonly worktreePath?: string | null;
  readonly initialPrompt?: string;
  readonly attachments?: readonly PendingChatAttachment[];
}

export interface ModelChoice {
  readonly id: string;
  readonly providerInstanceId: ModelSelection["instanceId"];
  readonly providerLabel: string;
  readonly providerBadgeLabel?: string;
  readonly providerAccentColor?: string;
  readonly driver: string;
  readonly model: string;
  readonly name: string;
  readonly ready: boolean;
}

export interface StatusSummaryThread {
  readonly id: string;
  readonly title: string;
  readonly project: string;
  readonly environmentId?: string;
  readonly environment?: string;
  readonly branch?: string;
  readonly worktreePath?: string;
  readonly status: string;
  readonly needsYou: boolean;
  readonly running: boolean;
}

export interface StatusSummary {
  readonly connected: boolean;
  readonly environment: string;
  readonly serverUrl: string;
  readonly serverVersion: string;
  readonly activeThreads: number;
  readonly runningThreads: number;
  readonly needsYouThreads: number;
  readonly workflowNeedsYou: number;
  readonly threads: readonly StatusSummaryThread[];
  readonly updatedAt: number;
}

export interface TriageUndoResult {
  readonly undone: boolean;
  readonly label?: string;
  readonly threadId?: string;
  readonly threadTitle?: string;
}

export interface TriageUndoPreview {
  readonly available: boolean;
  readonly label?: string;
  readonly threadId?: string;
  readonly threadTitle?: string;
}

export interface NavSelectionEvent {
  readonly threadId: ThreadId;
  readonly source?: string;
  readonly ts: number;
}

export interface T3Backend {
  readonly descriptor: ExecutionEnvironmentDescriptor;
  readonly serverConfig: ServerConfig;
  readonly endpoint: T3ServerEndpoint;
  readonly viaMux: boolean;

  subscribeShell(handlers: {
    readonly onSnapshot: (snapshot: OrchestrationV2ShellSnapshot) => void;
    readonly onError?: (error: unknown) => void;
  }): T3SubscriptionHandle;

  subscribeThread(
    threadId: ThreadId,
    handlers: {
      readonly onState: (state: ThreadStreamState) => void;
      readonly onError?: (error: unknown) => void;
    },
  ): T3SubscriptionHandle;

  subscribeWorkflows(handlers: {
    readonly onSnapshot: (snapshot: WorkflowRunsSnapshot) => void;
    readonly onError?: (error: unknown) => void;
  }): T3SubscriptionHandle;

  subscribeScheduledTasks?(handlers: {
    readonly onSnapshot: (snapshot: ScheduledTaskListResult) => void;
    readonly onError?: (error: unknown) => void;
  }): T3SubscriptionHandle;

  subscribeNav?(handlers: {
    readonly onSelect: (event: NavSelectionEvent) => void;
    readonly onError?: (error: unknown) => void;
  }): T3SubscriptionHandle;

  subscribeCommandOutput?(
    threadId: ThreadId,
    itemId: TurnItemId,
    handlers: {
      readonly onFrame: (frame: OrchestrationV2CommandOutputFrame) => void;
      readonly onError?: (error: unknown) => void;
    },
  ): T3SubscriptionHandle;

  subscribePromptSuggestion?(
    threadId: ThreadId,
    handlers: {
      readonly onSuggestion: (suggestion: OrchestrationV2PromptSuggestion) => void;
      readonly onError?: (error: unknown) => void;
    },
  ): T3SubscriptionHandle;

  subscribeWorktreeSetup?(
    threadId: ThreadId,
    handlers: {
      readonly onSnapshot: (snapshot: WorktreeSetupSnapshot | null) => void;
      readonly onError?: (error: unknown) => void;
    },
  ): T3SubscriptionHandle;

  cancelWorktreeSetup?(threadId: ThreadId): Promise<{ readonly cancelled: boolean }>;

  notifyActiveThread?(threadId: ThreadId, source?: string): Promise<void>;

  waitForShellSnapshot(timeoutMs?: number): Promise<OrchestrationV2ShellSnapshot>;

  sendMessage(
    threadId: ThreadId,
    text: string,
    options?: SendMessageOptions,
  ): Promise<{ readonly sequence: number }>;

  launchThread(options: LaunchThreadOptions): Promise<ThreadId>;

  stopThread(threadId: ThreadId): Promise<{ readonly sequence: number }>;

  respondApproval(
    threadId: ThreadId,
    requestId: RuntimeRequestId,
    decision: ProviderApprovalDecision,
    feedback?: string,
  ): Promise<{ readonly sequence: number }>;

  respondUserInput(
    threadId: ThreadId,
    requestId: RuntimeRequestId,
    answers: ProviderUserInputAnswers,
    attachmentsByQuestionId?: Readonly<Record<string, readonly PendingChatAttachment[]>>,
  ): Promise<{ readonly sequence: number }>;

  dismissUserInput?(
    threadId: ThreadId,
    requestId: RuntimeRequestId,
  ): Promise<{ readonly sequence: number }>;

  answerSecretRequest(
    threadId: ThreadId,
    turnItemId: TurnItemId,
    answer: SecretRequestAnswerPayload,
  ): Promise<void>;

  answerFeedbackRequest?(
    threadId: ThreadId,
    turnItemId: TurnItemId,
    answer: "send" | "decline",
  ): Promise<void>;

  startThreadHandoff?(
    threadId: ThreadId,
    environmentId: string,
    projectId?: string,
    turnItemId?: TurnItemId,
  ): Promise<unknown>;

  cancelThreadHandoff?(threadId: ThreadId, turnItemId?: TurnItemId): Promise<void>;

  answerLinkRequest?(
    threadId: ThreadId,
    turnItemId: TurnItemId,
    answer:
      | { readonly type: "decline" }
      | { readonly type: "use-existing"; readonly environmentId: string },
  ): Promise<void>;

  setModelSelection(
    threadId: ThreadId,
    modelSelection: ModelSelection,
  ): Promise<{ readonly sequence: number }>;

  setRuntimeMode(
    threadId: ThreadId,
    runtimeMode: RuntimeMode,
  ): Promise<{ readonly sequence: number }>;

  setInteractionMode(
    threadId: ThreadId,
    interactionMode: ProviderInteractionMode,
  ): Promise<{ readonly sequence: number }>;

  settleThread(threadId: ThreadId): Promise<{ readonly sequence: number }>;
  unsettleThread(threadId: ThreadId): Promise<{ readonly sequence: number }>;
  archiveThread(threadId: ThreadId): Promise<{ readonly sequence: number }>;
  unarchiveThread?(threadId: ThreadId): Promise<{ readonly sequence: number }>;
  deleteThread?(threadId: ThreadId): Promise<{ readonly sequence: number }>;
  setThreadAutoSettle?(
    threadId: ThreadId,
    enabled: boolean,
  ): Promise<{ readonly sequence: number }>;
  setThreadToolOverrides?(
    threadId: ThreadId,
    toolOverrides: ThreadToolOverrides,
  ): Promise<{ readonly sequence: number }>;
  snoozeThread(threadId: ThreadId, snoozedUntilIso: string): Promise<{ readonly sequence: number }>;
  unsnoozeThread(threadId: ThreadId): Promise<{ readonly sequence: number }>;
  visitThread(
    threadId: ThreadId,
    options?: { readonly opened?: boolean; readonly visitedAt?: string },
  ): Promise<{ readonly sequence: number }>;
  markThreadUnread(threadId: ThreadId): Promise<{ readonly sequence: number }>;
  pinThread(threadId: ThreadId): Promise<{ readonly sequence: number }>;
  unpinThread(threadId: ThreadId): Promise<{ readonly sequence: number }>;
  undoLastTriage?(): Promise<TriageUndoResult>;
  getLastTriageUndo?(): Promise<TriageUndoPreview>;
  renameThread(threadId: ThreadId, title: string): Promise<{ readonly sequence: number }>;
  forkThread(
    sourceThreadId: ThreadId,
    options?: { readonly runId?: RunId; readonly title?: string },
  ): Promise<{ readonly threadId: ThreadId; readonly sequence: number }>;
  promoteQueuedToSteer(
    threadId: ThreadId,
    queuedRunId: RunId,
    targetRunId: RunId,
  ): Promise<{ readonly sequence: number }>;
  cancelQueuedRun(threadId: ThreadId, runId: RunId): Promise<{ readonly sequence: number }>;
  editQueuedRun?(
    threadId: ThreadId,
    runId: RunId,
    text: string,
    options?: { readonly modelSelection?: ModelSelection },
  ): Promise<{ readonly sequence: number }>;
  retryWorkspacePreparation?(
    threadId: ThreadId,
    runId: RunId,
  ): Promise<{ readonly sequence: number }>;
  watchPullRequest?(
    threadId: ThreadId,
    pr: { readonly host: string; readonly repository: string; readonly number: number },
    watching: boolean,
  ): Promise<{ readonly sequence: number }>;
  unlinkPullRequest?(
    threadId: ThreadId,
    pr: { readonly host: string; readonly repository: string; readonly number: number },
  ): Promise<{ readonly sequence: number }>;
  unlinkIssue?(
    threadId: ThreadId,
    issue: {
      readonly tracker: string;
      readonly host: string;
      readonly scope: string;
      readonly key: string;
    },
  ): Promise<{ readonly sequence: number }>;

  getTurnDiff(
    threadId: ThreadId,
    fromTurnCount: number,
    toTurnCount: number,
  ): Promise<OrchestrationGetTurnDiffResult>;

  getFullThreadDiff(
    threadId: ThreadId,
    toTurnCount: number,
  ): Promise<OrchestrationGetFullThreadDiffResult>;

  getReviewDiffPreview(
    cwd: string,
    sourceKind: "working-tree" | "branch-range",
  ): Promise<readonly ReviewDiffPreviewSource[]>;

  revertCheckpoint(
    threadId: ThreadId,
    scopeId: CheckpointScopeId,
    checkpointId: CheckpointId,
    restoreFiles?: boolean,
    commandId?: CommandId,
  ): Promise<{ readonly sequence: number }>;

  searchWorkspaceEntries(
    cwd: string,
    query: string,
    limit?: number,
  ): Promise<readonly ProjectEntry[]>;

  createAssetUrl(resource: AssetResource): Promise<AssetCreateUrlResult>;

  answerWorkflow(runId: string, name: string, choice: string, reason?: string): Promise<void>;

  resumeWorkflow(runId: string): Promise<void>;
  cancelWorkflow(runId: string, reason?: string): Promise<void>;

  upsertScheduledTask?(input: ScheduledTaskUpsertInput): Promise<ScheduledTask>;
  setScheduledTaskEnabled?(id: ScheduledTaskId, enabled: boolean): Promise<ScheduledTask>;
  deleteScheduledTask?(id: ScheduledTaskId): Promise<{ readonly id: ScheduledTaskId }>;
  runScheduledTaskNow?(id: ScheduledTaskId): Promise<ScheduledTask>;

  getServerConfig(): Promise<ServerConfig>;
  refreshUsageLimits(fresh?: boolean): Promise<ServerConfig>;
  getUsageSummary(input: UsageSummaryInput): Promise<UsageSummary>;
  listPeerLinks?(): Promise<readonly PeerLinkSummary[]>;
  pairClientWithPeer?(environmentId: EnvironmentId): Promise<PeerLinkClientPairingResult>;

  forceStopThread?(
    threadId: ThreadId,
    runId?: RunId,
  ): Promise<OrchestrationV2ForceStopThreadResult>;

  searchThreads?(
    query: string,
    options?: { readonly limit?: number; readonly titlesOnly?: boolean },
  ): Promise<OrchestrationV2SearchThreadsResult>;

  searchThread?(
    threadId: ThreadId,
    query: string,
    options?: { readonly index?: number; readonly offset?: number },
  ): Promise<OrchestrationV2SearchThreadResult>;

  /** The full item behind a row, or `null` when its body no longer exists. */
  getTurnItem?(threadId: ThreadId, itemId: TurnItemId): Promise<OrchestrationV2TurnItem | null>;

  getOlderSettledThreads?(
    before: { readonly settledAt: string; readonly threadId?: ThreadId },
    limit?: number,
  ): Promise<OrchestrationV2OlderSettledThreadsPage>;

  getArchivedShellSnapshot?(): Promise<OrchestrationV2ShellSnapshot>;

  listPullRequests?(input?: {
    readonly state?: "open" | "closed" | "merged" | "all";
    readonly projectId?: ProjectId;
    readonly query?: string;
    readonly limit?: number;
  }): Promise<PullRequestListResult>;

  listAgentTools?(input?: {
    readonly threadId?: ThreadId;
    readonly projectId?: ProjectId;
  }): Promise<AgentToolsListResult>;

  getThreadHistoryPage?(
    threadId: ThreadId,
    cursor: string,
    limit?: number,
  ): Promise<OrchestrationV2ThreadHistoryPage>;

  readProjectFile?(cwd: string, relativePath: string): Promise<ProjectReadFileResult>;

  listVcsRefs?(cwd: string, query?: string, limit?: number): Promise<VcsListRefsResult>;

  switchVcsRef?(cwd: string, refName: string): Promise<VcsSwitchRefResult>;

  preparePullRequestThread?(
    cwd: string,
    reference: string,
    mode?: "local" | "worktree",
    threadId?: ThreadId,
  ): Promise<GitPreparePullRequestThreadResult>;

  close(): Promise<void>;
}

const ACTIVE_RUN_STATUSES = new Set([
  "preparing",
  "queued",
  "starting",
  "running",
  "waiting",
  "compacting",
]);

export function isActiveRunStatus(status: string | undefined): boolean {
  return status !== undefined && ACTIVE_RUN_STATUSES.has(status);
}

export function extractAvailableModels(serverConfig: ServerConfig): ModelChoice[] {
  const choices: ModelChoice[] = [];
  for (const provider of serverConfig.providers) {
    if (!provider.enabled) continue;
    const ready = provider.status === "ready";
    const providerLabel = provider.displayName ?? provider.badgeLabel ?? provider.driver;
    for (const model of provider.models) {
      choices.push({
        id: `${provider.instanceId}::${model.slug}`,
        providerInstanceId: provider.instanceId,
        providerLabel,
        ...(provider.badgeLabel ? { providerBadgeLabel: provider.badgeLabel } : {}),
        ...(provider.accentColor ? { providerAccentColor: provider.accentColor } : {}),
        driver: provider.driver,
        model: model.slug,
        name: model.name || model.slug,
        ready,
      });
    }
  }
  return choices;
}

export function resolveDefaultModelSelection(
  models: readonly ModelChoice[],
  preferred?: ModelSelection | null,
): ModelSelection | null {
  if (preferred) return preferred;
  const fallback = models.find((m) => m.ready) ?? models[0];
  return fallback ? { instanceId: fallback.providerInstanceId, model: fallback.model } : null;
}
