/**
 * Pure TypeScript T3 Code client over native Bun WebSocket & fetch.
 * Zero Effect / `@t3tools/*` runtime dependencies.
 */

import type {
  LaunchThreadOptions,
  PendingChatAttachment,
  PendingImageAttachment,
  SecretRequestAnswerPayload,
  SendMessageOptions,
  T3Backend,
  T3SubscriptionHandle,
} from "./backend.ts";
import {
  CommandId,
  MessageId,
  ORCHESTRATION_PROTOCOL_VERSION,
  ORCHESTRATION_V2_WS_METHODS,
  ThreadId,
  WS_METHODS,
  type AgentToolsListResult,
  type AssetCreateUrlResult,
  type AssetResource,
  type AuthClientPresentationMetadata,
  type ChatAttachment,
  type CheckpointId,
  type CheckpointScopeId,
  type EnvironmentId,
  type ExecutionEnvironmentDescriptor,
  type GitPreparePullRequestThreadResult,
  type ModelSelection,
  type OrchestrationGetFullThreadDiffResult,
  type OrchestrationGetTurnDiffResult,
  type OrchestrationV2Command,
  type OrchestrationV2CommandOutputFrame,
  type OrchestrationV2ForceStopThreadResult,
  type OrchestrationV2OlderSettledThreadsPage,
  type OrchestrationV2PromptSuggestion,
  type OrchestrationV2SearchThreadResult,
  type OrchestrationV2SearchThreadsResult,
  type OrchestrationV2ShellSnapshot,
  type OrchestrationV2ShellStreamItem,
  type OrchestrationV2ThreadHistoryPage,
  type OrchestrationV2ThreadStreamItem,
  type PeerLinkClientPairingResult,
  type PeerLinkSummary,
  type ProjectEntry,
  type ProjectId,
  type ProjectReadFileResult,
  type ProviderApprovalDecision,
  type ProviderInteractionMode,
  type ProviderUserInputAnswers,
  type PullRequestListResult,
  type ReviewDiffPreviewSource,
  type RunId,
  type RuntimeMode,
  type RuntimeRequestId,
  type ScheduledTask,
  type ScheduledTaskId,
  type ScheduledTaskListResult,
  type ScheduledTaskUpsertInput,
  type ServerConfig,
  type ServerConfigStreamEvent,
  type ThreadToolOverrides,
  type OrchestrationV2TurnItem,
  type TurnItemId,
  type UsageSummary,
  type UsageSummaryInput,
  type VcsListRefsResult,
  type VcsSwitchRefResult,
  type WorkflowRunsSnapshot,
  type WorkflowRunsUpdate,
  type WorktreeSetupSnapshot,
} from "./contracts.ts";
import {
  discoverT3Server,
  invalidateCachedLocalToken,
  isLoopbackUrl,
  type T3ServerEndpoint,
} from "./discover.ts";
import {
  applyServerConfigEvent,
  applyShellStreamEvent,
  applyThreadStreamItem,
  applyWorkflowRunsUpdate,
  initialThreadStreamState,
  mergeShellSnapshotProjects,
  reuseUnchangedThreadShells,
  type ThreadStreamState,
} from "./reducers.ts";
import {
  buildRpcSocketUrl,
  fetchAuthSessionState,
  fetchEnvironmentDescriptor,
  issueWebSocketTicket,
  T3RpcSocket,
  type RpcStreamHandle,
} from "./rpcClient.ts";

export type { LaunchThreadOptions, SendMessageOptions, T3Backend, T3SubscriptionHandle };

const CLIENT_METADATA: AuthClientPresentationMetadata = {
  surface: "web",
  label: "t3-tern",
  deviceType: "desktop",
  os:
    process.platform === "darwin"
      ? "macos"
      : process.platform === "win32"
        ? "windows"
        : process.platform === "linux"
          ? "linux"
          : "other",
};

export function makeCommandId(): CommandId {
  return CommandId.make(`cmd_${crypto.randomUUID()}`);
}

function makeMessageId(): MessageId {
  return MessageId.make(`msg_${crypto.randomUUID()}`);
}

function makeThreadId(): ThreadId {
  return ThreadId.make(`thread_${crypto.randomUUID()}`);
}

export interface T3ClientConnectOptions {
  readonly autoReconnect?: boolean;
}

interface TrackedStream {
  readonly attach: (socket: T3RpcSocket) => RpcStreamHandle;
  readonly onReconnectNotice?: (msg: string) => void;
  handle: RpcStreamHandle;
}

export class T3Client implements T3Backend {
  readonly descriptor: ExecutionEnvironmentDescriptor;
  serverConfig: ServerConfig;
  endpoint: T3ServerEndpoint;
  readonly viaMux = false;
  #socket: T3RpcSocket;
  #configSub: RpcStreamHandle | null = null;
  readonly #autoReconnect: boolean;
  readonly #trackedStreams = new Set<TrackedStream>();
  readonly #disconnectCallbacks = new Set<(error: Error) => void>();
  #socketDisconnectUnsub: () => void = () => {};
  #closed = false;
  #reconnecting = false;
  #reconnectAttempt = 0;
  #reconnectTimer: ReturnType<typeof setTimeout> | null = null;

  private constructor(input: {
    readonly descriptor: ExecutionEnvironmentDescriptor;
    readonly serverConfig: ServerConfig;
    readonly endpoint: T3ServerEndpoint;
    readonly socket: T3RpcSocket;
    readonly configSub: RpcStreamHandle;
    readonly autoReconnect: boolean;
  }) {
    this.descriptor = input.descriptor;
    this.serverConfig = input.serverConfig;
    this.endpoint = input.endpoint;
    this.#socket = input.socket;
    this.#configSub = input.configSub;
    this.#autoReconnect = input.autoReconnect;
    this.#bindSocketDisconnect();
  }

  #bindSocketDisconnect(): void {
    this.#socketDisconnectUnsub();
    this.#socketDisconnectUnsub = this.#socket.onDisconnect((error) => {
      if (this.#closed) return;
      for (const cb of this.#disconnectCallbacks) {
        try {
          cb(error);
        } catch {
          // ignore
        }
      }
      if (this.#autoReconnect) {
        this.#scheduleDirectReconnect();
      }
    });
  }

  #scheduleDirectReconnect(): void {
    if (this.#closed || this.#reconnecting) return;
    this.#reconnecting = true;
    const notice = `Reconnecting to ${this.descriptor.label}…`;
    for (const s of this.#trackedStreams) {
      s.onReconnectNotice?.(notice);
    }

    const attempt = (): void => {
      if (this.#closed) {
        this.#reconnecting = false;
        return;
      }
      const delayMs = Math.min(30_000, 1_000 * 2 ** Math.min(this.#reconnectAttempt, 5));
      this.#reconnectAttempt += 1;
      this.#reconnectTimer = setTimeout(() => {
        this.#reconnectTimer = null;
        void (async () => {
          if (this.#closed) {
            this.#reconnecting = false;
            return;
          }
          try {
            let nextEndpoint = this.endpoint;
            let ticket: string;
            try {
              const issued = await issueWebSocketTicket({
                httpBaseUrl: nextEndpoint.httpBaseUrl,
                bearerToken: nextEndpoint.bearerToken,
                use: "rpc",
              });
              ticket = issued.ticket;
            } catch (err) {
              const status = (err as { status?: number })?.status;
              if (isLoopbackUrl(nextEndpoint.httpBaseUrl) && (status === 401 || status === 403)) {
                invalidateCachedLocalToken(nextEndpoint.httpBaseUrl);
                nextEndpoint = await discoverT3Server({
                  url: nextEndpoint.httpBaseUrl,
                  label: "t3-tern",
                  forceRefreshToken: true,
                });
                const issued = await issueWebSocketTicket({
                  httpBaseUrl: nextEndpoint.httpBaseUrl,
                  bearerToken: nextEndpoint.bearerToken,
                  use: "rpc",
                });
                ticket = issued.ticket;
              } else {
                throw err;
              }
            }

            const socketUrl = buildRpcSocketUrl({
              wsBaseUrl: nextEndpoint.wsBaseUrl,
              wsTicket: ticket,
              clientMetadata: CLIENT_METADATA,
            });
            const ackWindow =
              typeof this.descriptor.capabilities.wsAckWindow === "number"
                ? this.descriptor.capabilities.wsAckWindow
                : undefined;
            const nextSocket = await T3RpcSocket.connect(socketUrl, { ackWindow });
            if (this.#closed) {
              await nextSocket.close().catch(() => {});
              this.#reconnecting = false;
              return;
            }

            this.endpoint = nextEndpoint;
            this.#socket = nextSocket;
            this.#reconnecting = false;
            this.#reconnectAttempt = 0;
            this.#bindSocketDisconnect();
            this.#configSub = nextSocket.stream<ServerConfigStreamEvent>(
              WS_METHODS.subscribeServerConfig,
              { omitKeybindings: true, sparseSettings: false, usageLimitSources: true },
              {
                onChunk: (ev) => {
                  const nextCfg = applyServerConfigEvent(this.serverConfig, ev);
                  if (nextCfg) this.serverConfig = nextCfg;
                },
              },
            );
            for (const tracked of this.#trackedStreams) {
              tracked.handle = tracked.attach(nextSocket);
            }
          } catch {
            attempt();
          }
        })();
      }, delayMs);
    };

    attempt();
  }

  #openTrackedStream(
    attach: (
      socket: T3RpcSocket,
      resubscribe: () => void,
      resetBackoff: () => void,
    ) => RpcStreamHandle,
    onReconnectNotice?: (msg: string) => void,
  ): T3SubscriptionHandle {
    let closed = false;
    let resubTimer: ReturnType<typeof setTimeout> | null = null;
    let resubAttempt = 0;
    const resetBackoff = (): void => {
      resubAttempt = 0;
    };
    const entry: TrackedStream = {
      attach: (socket) => attach(socket, scheduleResubscribe, resetBackoff),
      onReconnectNotice,
      handle: { close: async () => {} },
    };
    const scheduleResubscribe = (): void => {
      if (closed || this.#closed || this.#reconnecting || !this.#trackedStreams.has(entry)) return;
      if (resubTimer !== null) return;
      const delayMs = Math.min(10_000, 400 * 2 ** Math.min(resubAttempt, 5));
      resubAttempt += 1;
      resubTimer = setTimeout(() => {
        resubTimer = null;
        if (closed || this.#closed || this.#reconnecting || !this.#trackedStreams.has(entry))
          return;
        const prev = entry.handle;
        void prev.close().catch(() => {});
        entry.handle = attach(this.#socket, scheduleResubscribe, resetBackoff);
      }, delayMs);
      if (typeof (resubTimer as { unref?: () => void }).unref === "function") {
        (resubTimer as { unref: () => void }).unref();
      }
    };
    entry.handle = attach(this.#socket, scheduleResubscribe, resetBackoff);
    this.#trackedStreams.add(entry);
    return {
      close: async () => {
        closed = true;
        if (resubTimer !== null) {
          clearTimeout(resubTimer);
          resubTimer = null;
        }
        this.#trackedStreams.delete(entry);
        await entry.handle.close().catch(() => {});
      },
    };
  }

  static async connect(
    endpoint: T3ServerEndpoint,
    options: T3ClientConnectOptions = {},
  ): Promise<T3Client> {
    const [descriptor, authState] = await Promise.all([
      fetchEnvironmentDescriptor({ httpBaseUrl: endpoint.httpBaseUrl }),
      fetchAuthSessionState({
        httpBaseUrl: endpoint.httpBaseUrl,
        bearerToken: endpoint.bearerToken,
      }),
    ]);

    if (!authState.authenticated) {
      throw new Error(`Bearer token was rejected by ${endpoint.httpBaseUrl}.`);
    }

    const { ticket } = await issueWebSocketTicket({
      httpBaseUrl: endpoint.httpBaseUrl,
      bearerToken: endpoint.bearerToken,
      use: "rpc",
    });

    const socketUrl = buildRpcSocketUrl({
      wsBaseUrl: endpoint.wsBaseUrl,
      wsTicket: ticket,
      clientMetadata: CLIENT_METADATA,
    });

    const ackWindow =
      typeof descriptor.capabilities.wsAckWindow === "number"
        ? descriptor.capabilities.wsAckWindow
        : undefined;
    const socket = await T3RpcSocket.connect(socketUrl, { ackWindow });

    try {
      // Subscribe to server config without compact/delta flags so we receive full JSON snapshots
      // and live provider/usage-limit updates directly.
      let clientRef: T3Client | null = null;
      let latestConfig: ServerConfig | null = null;
      let configSub!: RpcStreamHandle;

      const initialConfig = await new Promise<ServerConfig>((resolve, reject) => {
        let settled = false;
        const timer = setTimeout(() => {
          if (settled) return;
          settled = true;
          reject(
            new Error(`Timed out waiting for initial server config from ${endpoint.httpBaseUrl}.`),
          );
        }, 10_000);

        configSub = socket.stream<ServerConfigStreamEvent>(
          WS_METHODS.subscribeServerConfig,
          {
            omitKeybindings: true,
            sparseSettings: false,
            usageLimitSources: true,
          },
          {
            onChunk: (ev) => {
              const next = applyServerConfigEvent(latestConfig, ev);
              if (next) {
                latestConfig = next;
                if (clientRef) {
                  clientRef.serverConfig = next;
                }
                if (!settled) {
                  settled = true;
                  clearTimeout(timer);
                  resolve(next);
                }
              }
            },
            onError: (err) => {
              if (!settled) {
                settled = true;
                clearTimeout(timer);
                reject(err);
              }
            },
            onEnd: () => {
              if (!settled) {
                settled = true;
                clearTimeout(timer);
                reject(new Error("Server config subscription ended before initial snapshot."));
              }
            },
          },
        );
      });

      const client = new T3Client({
        descriptor,
        serverConfig: latestConfig ?? initialConfig,
        endpoint,
        socket,
        configSub,
        autoReconnect: options.autoReconnect === true,
      });
      clientRef = client;
      return client;
    } catch (error) {
      await socket.close().catch(() => {});
      throw error;
    }
  }

  subscribeShell(handlers: {
    readonly onSnapshot: (snapshot: OrchestrationV2ShellSnapshot) => void;
    readonly onError?: (error: unknown) => void;
  }): T3SubscriptionHandle {
    let snapshot: OrchestrationV2ShellSnapshot | null = null;
    const caps = this.descriptor.capabilities;

    return this.#openTrackedStream(
      (socket, resubscribe, resetBackoff) =>
        socket.stream<OrchestrationV2ShellStreamItem>(
          ORCHESTRATION_V2_WS_METHODS.subscribeShell,
          {
            requestCompletionMarker: true,
            acceptShellDeltas: true,
            ...(caps.shellThreadFamilies ? { omitIdleSubagents: true } : {}),
          },
          {
            onChunk: (item) => {
              resetBackoff();
              if (item.kind === "snapshot") {
                const authoritative = item.resolvedRepositoryIdentityRoots === undefined;
                if (!authoritative && snapshot === null) return;
                const nextSnapshot = mergeShellSnapshotProjects(
                  snapshot,
                  authoritative
                    ? reuseUnchangedThreadShells(snapshot, item.snapshot)
                    : item.snapshot,
                  authoritative
                    ? undefined
                    : { resolvedRepositoryIdentityRoots: item.resolvedRepositoryIdentityRoots },
                );
                snapshot = nextSnapshot;
                handlers.onSnapshot(nextSnapshot);
                return;
              }
              if (item.kind === "snapshot-required") {
                resubscribe();
                return;
              }
              if (item.kind === "synchronized") return;
              if (snapshot !== null) {
                const nextSnapshot = applyShellStreamEvent(snapshot, item);
                snapshot = nextSnapshot;
                handlers.onSnapshot(nextSnapshot);
              }
            },
            onError: (err) => {
              if (!this.#autoReconnect) {
                handlers.onError?.(err);
              } else if (!this.#reconnecting) {
                resubscribe();
              }
            },
            onEnd: () => {
              resubscribe();
            },
          },
        ),
      (notice) => handlers.onError?.(new Error(notice)),
    );
  }

  subscribeThread(
    threadId: ThreadId,
    handlers: {
      readonly onState: (state: ThreadStreamState) => void;
      readonly onError?: (error: unknown) => void;
    },
  ): T3SubscriptionHandle {
    let state: ThreadStreamState = initialThreadStreamState;

    return this.#openTrackedStream(
      (socket, resubscribe, resetBackoff) =>
        socket.stream<OrchestrationV2ThreadStreamItem>(
          ORCHESTRATION_V2_WS_METHODS.subscribeThread,
          {
            threadId,
            requestCompletionMarker: true,
            acceptBoundedSnapshot: true,
            acceptTextDeltas: true,
            acceptDedupedBodies: true,
          },
          {
            onChunk: (item) => {
              resetBackoff();
              const next = applyThreadStreamItem(state, item);
              if (next !== state) {
                state = next;
                handlers.onState(state);
              }
            },
            onError: (err) => {
              if (!this.#autoReconnect) {
                handlers.onError?.(err);
              } else if (!this.#reconnecting) {
                handlers.onError?.(new Error(`Reconnecting to ${this.descriptor.label}…`));
                resubscribe();
              }
            },
            onEnd: () => {
              handlers.onError?.(new Error(`Reconnecting to ${this.descriptor.label}…`));
              resubscribe();
            },
          },
        ),
      (notice) => handlers.onError?.(new Error(notice)),
    );
  }

  subscribeWorkflows(handlers: {
    readonly onSnapshot: (snapshot: WorkflowRunsSnapshot) => void;
    readonly onError?: (error: unknown) => void;
  }): T3SubscriptionHandle {
    let snapshot: WorkflowRunsSnapshot | undefined;
    return this.#openTrackedStream(
      (socket, resubscribe, resetBackoff) =>
        socket.stream<WorkflowRunsUpdate>(
          WS_METHODS.workflowsSubscribe,
          { changes: true },
          {
            onChunk: (update) => {
              resetBackoff();
              snapshot = applyWorkflowRunsUpdate(snapshot, update);
              handlers.onSnapshot(snapshot);
            },
            onError: (err) => {
              if (!this.#autoReconnect) {
                handlers.onError?.(err);
              } else if (!this.#reconnecting) {
                resubscribe();
              }
            },
            onEnd: () => {
              resubscribe();
            },
          },
        ),
      (notice) => handlers.onError?.(new Error(notice)),
    );
  }

  subscribeScheduledTasks(handlers: {
    readonly onSnapshot: (snapshot: ScheduledTaskListResult) => void;
    readonly onError?: (error: unknown) => void;
  }): T3SubscriptionHandle {
    return this.#openTrackedStream(
      (socket, resubscribe, resetBackoff) =>
        socket.stream<ScheduledTaskListResult>(
          WS_METHODS.scheduledTasksSubscribe,
          {},
          {
            onChunk: (snapshot) => {
              resetBackoff();
              handlers.onSnapshot(snapshot);
            },
            onError: (err) => {
              if (!this.#autoReconnect) {
                handlers.onError?.(err);
              } else if (!this.#reconnecting) {
                resubscribe();
              }
            },
            onEnd: () => {
              resubscribe();
            },
          },
        ),
      (notice) => handlers.onError?.(new Error(notice)),
    );
  }

  async waitForShellSnapshot(timeoutMs = 10_000): Promise<OrchestrationV2ShellSnapshot> {
    return await new Promise<OrchestrationV2ShellSnapshot>((resolve, reject) => {
      let settled = false;
      let sub: T3SubscriptionHandle | null = null;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        void sub?.close();
        reject(new Error(`Timed out after ${timeoutMs}ms waiting for T3 shell snapshot.`));
      }, timeoutMs);

      sub = this.subscribeShell({
        onSnapshot: (snap) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          void sub?.close();
          resolve(snap);
        },
        onError: (err) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          void sub?.close();
          reject(err instanceof Error ? err : new Error(String(err)));
        },
      });
      if (settled) {
        void sub.close();
      }
    });
  }

  async dispatch(command: OrchestrationV2Command): Promise<{ readonly sequence: number }> {
    return await this.#socket.call<{ readonly sequence: number }>(
      ORCHESTRATION_V2_WS_METHODS.dispatchCommand,
      command,
    );
  }

  #cmd(type: string, fields: Record<string, unknown>): Promise<{ readonly sequence: number }> {
    return this.dispatch({ type, commandId: makeCommandId(), ...fields } as OrchestrationV2Command);
  }

  async #prepareChatAttachments(
    threadId: ThreadId,
    messageId: ReturnType<typeof makeMessageId>,
    attachments?: readonly PendingChatAttachment[],
  ): Promise<ChatAttachment[]> {
    const persistedAttachments: ChatAttachment[] = [];
    if (!attachments || attachments.length === 0) return persistedAttachments;

    const dataUrlImages = attachments.filter(
      (att): att is PendingImageAttachment & { readonly dataUrl: string } =>
        att.type === "image" &&
        typeof att.dataUrl === "string" &&
        att.dataUrl.length > 0 &&
        !att.localPath,
    );
    if (dataUrlImages.length > 0) {
      const persisted = await this.#socket.call<{
        readonly attachments: readonly ChatAttachment[];
      }>(WS_METHODS.assetsPersistChatAttachments, {
        threadId,
        messageId,
        attachments: dataUrlImages.map((att) => ({
          type: "image" as const,
          name: att.name,
          mimeType: att.mimeType,
          sizeBytes: att.sizeBytes,
          dataUrl: att.dataUrl,
        })),
      });
      persistedAttachments.push(...persisted.attachments);
    }

    const localFiles = attachments.filter(
      (att): att is PendingChatAttachment & { readonly localPath: string } =>
        typeof att.localPath === "string" && att.localPath.length > 0,
    );
    for (const att of localFiles) {
      const bytes = new Uint8Array(await Bun.file(att.localPath).arrayBuffer());
      const upload = await this.#socket.call<{
        readonly attachmentId: string;
        readonly relativeUrl: string;
      }>(WS_METHODS.attachmentsCreateUploadUrl, {
        type: att.type === "file" ? "file" : "image",
        name: att.name,
        mimeType: att.mimeType,
        sizeBytes: bytes.byteLength,
      });
      const resolvedUrl = new URL(upload.relativeUrl, this.endpoint.httpBaseUrl);
      const expectedOrigin = new URL(this.endpoint.httpBaseUrl).origin;
      if (resolvedUrl.origin !== expectedOrigin) {
        throw new Error(
          `Refusing to upload attachment ${att.name} to cross-origin URL ${resolvedUrl.origin} (expected ${expectedOrigin})`,
        );
      }
      const headers: Record<string, string> = {
        "Content-Type": att.mimeType,
        "Content-Length": String(bytes.byteLength),
      };
      if (this.endpoint.bearerToken) {
        headers.Authorization = `Bearer ${this.endpoint.bearerToken}`;
      }
      const uploadRes = await fetch(resolvedUrl.toString(), {
        method: "POST",
        headers,
        body: bytes,
        redirect: "manual",
        signal: AbortSignal.timeout(30_000),
      });
      if (!uploadRes.ok) {
        const detail = await uploadRes.text().catch(() => uploadRes.statusText);
        throw new Error(`Failed to upload ${att.name}: ${detail || uploadRes.status}`);
      }
      persistedAttachments.push({
        type: att.type,
        id: upload.attachmentId,
        name: att.name,
        mimeType: att.mimeType,
        sizeBytes: bytes.byteLength,
      });
    }
    return persistedAttachments;
  }

  async sendMessage(
    threadId: ThreadId,
    text: string,
    options: SendMessageOptions = {},
  ): Promise<{ readonly sequence: number }> {
    const mode = options.dispatchMode ?? "auto";
    const messageId = makeMessageId();
    const persistedAttachments = await this.#prepareChatAttachments(
      threadId,
      messageId,
      options.attachments,
    );

    return await this.dispatch({
      type: "message.dispatch",
      commandId: makeCommandId(),
      createdBy: "user",
      creationSource: "web",
      threadId,
      messageId,
      text,
      attachments: persistedAttachments,
      ...(options.modelSelection ? { modelSelection: options.modelSelection } : {}),
      ...(mode !== "queue" ? { deliveryIntent: mode } : {}),
      dispatchMode:
        mode === "queue" ? { type: "queue_after_active" } : { type: "start_immediately" },
    });
  }

  async #resolveWorkspaceStrategy(options: LaunchThreadOptions) {
    const branch = options.branch?.trim() ? { branch: options.branch.trim() } : {};
    const worktreePath = options.worktreePath?.trim();
    if (worktreePath) return { type: "existing_worktree" as const, worktreePath, ...branch };
    if (options.workspaceMode !== "worktree") return { type: "root" as const, ...branch };
    const { projects } = await this.waitForShellSnapshot();
    const project = projects.find((p) => p.id === options.projectId);
    const refs = project ? (await this.listVcsRefs(project.workspaceRoot)).refs : [];
    // A detached checkout has no current branch, but `HEAD` still names its commit.
    const baseRef = refs.find((ref) => ref.current)?.name ?? "HEAD";
    return { type: "worktree" as const, baseRef, ...branch };
  }

  async launchThread(options: LaunchThreadOptions): Promise<ThreadId> {
    const threadId = makeThreadId();
    const trimmedPrompt = options.initialPrompt?.trim() ?? "";
    const hasAttachments = (options.attachments?.length ?? 0) > 0;
    if (trimmedPrompt.length > 0 || hasAttachments) {
      const workspaceStrategy = await this.#resolveWorkspaceStrategy(options);
      const messageId = makeMessageId();
      const persistedAttachments = await this.#prepareChatAttachments(
        threadId,
        messageId,
        options.attachments,
      );
      await this.#socket.call(ORCHESTRATION_V2_WS_METHODS.launchThread, {
        commandId: makeCommandId(),
        creationSource: "web",
        threadId,
        projectId: options.projectId,
        title: options.title.trim() || trimmedPrompt.slice(0, 60) || "New thread",
        generateTitle: options.title.trim().length === 0,
        modelSelection: options.modelSelection,
        runtimeMode: options.runtimeMode ?? "auto-accept-edits",
        interactionMode: options.interactionMode ?? "default",
        workspaceStrategy,
        initialMessage: {
          messageId,
          text: trimmedPrompt,
          attachments: persistedAttachments,
        },
      });
      return threadId;
    }

    await this.dispatch({
      type: "thread.create",
      commandId: makeCommandId(),
      createdBy: "user",
      creationSource: "web",
      threadId,
      projectId: options.projectId,
      title: options.title.trim() || "New thread",
      modelSelection: options.modelSelection,
      runtimeMode: options.runtimeMode ?? "auto-accept-edits",
      interactionMode: options.interactionMode ?? "default",
      branch: options.branch?.trim() || null,
      worktreePath: options.worktreePath?.trim() || null,
    });
    return threadId;
  }

  stopThread(threadId: ThreadId) {
    return this.#cmd("thread.stop", { threadId });
  }

  respondApproval(
    threadId: ThreadId,
    requestId: RuntimeRequestId,
    decision: ProviderApprovalDecision,
    feedback?: string,
  ) {
    return this.#cmd("runtime-request.respond", {
      threadId,
      requestId,
      decision,
      ...(feedback ? { feedback } : {}),
    });
  }

  async respondUserInput(
    threadId: ThreadId,
    requestId: RuntimeRequestId,
    answers: ProviderUserInputAnswers,
    attachmentsByQuestionId?: Readonly<Record<string, readonly PendingChatAttachment[]>>,
  ) {
    let persistedByQuestionId: Record<string, readonly ChatAttachment[]> | undefined;
    if (attachmentsByQuestionId) {
      const entries = Object.entries(attachmentsByQuestionId).filter(
        ([, list]) => Array.isArray(list) && list.length > 0,
      );
      if (entries.length > 0) {
        persistedByQuestionId = {};
        for (const [qId, list] of entries) {
          const persisted = await this.#prepareChatAttachments(threadId, makeMessageId(), list);
          if (persisted.length > 0) {
            persistedByQuestionId[qId] = persisted;
          }
        }
        if (Object.keys(persistedByQuestionId).length === 0) {
          persistedByQuestionId = undefined;
        }
      }
    }
    return await this.#cmd("runtime-request.respond", {
      threadId,
      requestId,
      answers,
      ...(persistedByQuestionId ? { attachmentsByQuestionId: persistedByQuestionId } : {}),
    });
  }

  dismissUserInput(threadId: ThreadId, requestId: RuntimeRequestId) {
    return this.#cmd("thread.user-input.dismiss", { threadId, requestId });
  }

  async answerSecretRequest(
    threadId: ThreadId,
    turnItemId: TurnItemId,
    answer: SecretRequestAnswerPayload,
  ): Promise<void> {
    await this.#socket.call(WS_METHODS.secretsAnswerRequest, { threadId, turnItemId, answer });
  }

  async answerFeedbackRequest(
    threadId: ThreadId,
    turnItemId: TurnItemId,
    answer: "send" | "decline",
  ): Promise<void> {
    await this.#socket.call(WS_METHODS.agentFeedbackAnswerRequest, {
      threadId,
      turnItemId,
      answer,
    });
  }

  async startThreadHandoff(
    threadId: ThreadId,
    environmentId: string,
    projectId?: string,
    turnItemId?: TurnItemId,
  ): Promise<unknown> {
    return await this.#socket.call(WS_METHODS.threadHandoffStart, {
      threadId,
      environmentId,
      ...(projectId ? { projectId } : {}),
      ...(turnItemId ? { turnItemId } : {}),
    });
  }

  async cancelThreadHandoff(threadId: ThreadId, turnItemId?: TurnItemId): Promise<void> {
    await this.#socket.call(WS_METHODS.threadHandoffCancel, {
      threadId,
      ...(turnItemId ? { turnItemId } : {}),
    });
  }

  async answerLinkRequest(
    threadId: ThreadId,
    turnItemId: TurnItemId,
    answer:
      | { readonly type: "decline" }
      | { readonly type: "use-existing"; readonly environmentId: string },
  ): Promise<void> {
    await this.#socket.call(WS_METHODS.peerLinksAnswerRequest, {
      threadId,
      turnItemId,
      answer,
    });
  }

  setModelSelection(threadId: ThreadId, modelSelection: ModelSelection) {
    return this.#cmd("thread.model-selection.set", { threadId, modelSelection });
  }

  setRuntimeMode(threadId: ThreadId, runtimeMode: RuntimeMode) {
    return this.#cmd("thread.runtime-mode.set", { threadId, runtimeMode });
  }

  setInteractionMode(threadId: ThreadId, interactionMode: ProviderInteractionMode) {
    return this.#cmd("thread.interaction-mode.set", { threadId, interactionMode });
  }

  settleThread(threadId: ThreadId) {
    return this.#cmd("thread.settle", { threadId });
  }

  unsettleThread(threadId: ThreadId) {
    return this.#cmd("thread.unsettle", { threadId, reason: "user" });
  }

  archiveThread(threadId: ThreadId) {
    return this.#cmd("thread.archive", { threadId });
  }

  unarchiveThread(threadId: ThreadId) {
    return this.#cmd("thread.unarchive", { threadId });
  }

  deleteThread(threadId: ThreadId) {
    return this.#cmd("thread.delete", { threadId });
  }

  setThreadAutoSettle(threadId: ThreadId, enabled: boolean) {
    return this.#cmd("thread.auto-settle.set", { threadId, enabled });
  }

  setThreadToolOverrides(threadId: ThreadId, toolOverrides: ThreadToolOverrides) {
    return this.#cmd("thread.tool-overrides.set", { threadId, toolOverrides });
  }

  snoozeThread(threadId: ThreadId, snoozedUntil: string) {
    return this.#cmd("thread.snooze", { threadId, snoozedUntil });
  }

  unsnoozeThread(threadId: ThreadId) {
    return this.#cmd("thread.unsnooze", { threadId, reason: "user" });
  }

  visitThread(
    threadId: ThreadId,
    options?: { readonly opened?: boolean; readonly visitedAt?: string },
  ) {
    return this.#cmd("thread.visit", {
      threadId,
      visitedAt: options?.visitedAt ?? new Date().toISOString(),
      ...(options?.opened !== undefined ? { opened: options.opened } : {}),
    });
  }

  markThreadUnread(threadId: ThreadId) {
    return this.#cmd("thread.mark-unread", { threadId });
  }

  pinThread(threadId: ThreadId) {
    return this.#cmd("thread.pin", { threadId });
  }

  unpinThread(threadId: ThreadId) {
    return this.#cmd("thread.unpin", { threadId });
  }

  renameThread(threadId: ThreadId, title: string) {
    const clean = title.trim();
    if (!clean) return Promise.reject(new Error("Thread title cannot be empty."));
    return this.#cmd("thread.metadata.update", { threadId, title: clean });
  }

  async forkThread(
    sourceThreadId: ThreadId,
    options?: { readonly runId?: RunId; readonly title?: string },
  ): Promise<{ readonly threadId: ThreadId; readonly sequence: number }> {
    const targetThreadId = ThreadId.make(crypto.randomUUID());
    const cleanTitle = options?.title?.trim();
    const res = await this.#cmd("thread.fork", {
      sourceThreadId,
      targetThreadId,
      sourcePoint: options?.runId
        ? { type: "run", runId: options.runId }
        : { type: "latest_stable" },
      ...(cleanTitle ? { title: cleanTitle } : {}),
      createdBy: "user",
      creationSource: "web",
    });
    return { threadId: targetThreadId, sequence: res.sequence };
  }

  promoteQueuedToSteer(threadId: ThreadId, queuedRunId: RunId, targetRunId: RunId) {
    return this.#cmd("queued-message.promote-to-steer", { threadId, queuedRunId, targetRunId });
  }

  cancelQueuedRun(threadId: ThreadId, runId: RunId) {
    return this.#cmd("queued-run.cancel", { threadId, runId });
  }

  editQueuedRun(
    threadId: ThreadId,
    runId: RunId,
    text: string,
    options?: { readonly modelSelection?: ModelSelection },
  ) {
    return this.#cmd("queued-run.edit", {
      threadId,
      runId,
      text,
      ...(options?.modelSelection ? { modelSelection: options.modelSelection } : {}),
    });
  }

  retryWorkspacePreparation(threadId: ThreadId, runId: RunId) {
    return this.#cmd("prepared-run.retry", { threadId, runId });
  }

  watchPullRequest(
    threadId: ThreadId,
    pr: { readonly host: string; readonly repository: string; readonly number: number },
    watching: boolean,
  ) {
    return this.#cmd("thread.pull-request.watch", {
      threadId,
      host: pr.host,
      repository: pr.repository,
      number: pr.number,
      watching,
    });
  }

  unlinkPullRequest(
    threadId: ThreadId,
    pr: { readonly host: string; readonly repository: string; readonly number: number },
  ) {
    return this.#cmd("thread.pull-request.unlink", {
      threadId,
      host: pr.host,
      repository: pr.repository,
      number: pr.number,
    });
  }

  unlinkIssue(
    threadId: ThreadId,
    issue: {
      readonly tracker: string;
      readonly host: string;
      readonly scope: string;
      readonly key: string;
    },
  ) {
    return this.#cmd("thread.issue.unlink", {
      threadId,
      tracker: issue.tracker,
      host: issue.host,
      scope: issue.scope,
      key: issue.key,
    });
  }

  getTurnDiff(threadId: ThreadId, fromTurnCount: number, toTurnCount: number) {
    return this.#socket.call<OrchestrationGetTurnDiffResult>(
      ORCHESTRATION_V2_WS_METHODS.getTurnDiff,
      { threadId, fromTurnCount, toTurnCount },
    );
  }

  getFullThreadDiff(threadId: ThreadId, toTurnCount: number) {
    return this.#socket.call<OrchestrationGetFullThreadDiffResult>(
      ORCHESTRATION_V2_WS_METHODS.getFullThreadDiff,
      { threadId, toTurnCount },
    );
  }

  async getReviewDiffPreview(
    cwd: string,
    sourceKind: "working-tree" | "branch-range",
  ): Promise<readonly ReviewDiffPreviewSource[]> {
    const result = await this.#socket.call<{
      readonly sources: readonly ReviewDiffPreviewSource[];
    }>(WS_METHODS.reviewGetDiffPreview, { cwd, sourceKind });
    return result.sources;
  }

  revertCheckpoint(
    threadId: ThreadId,
    scopeId: CheckpointScopeId,
    checkpointId: CheckpointId,
    restoreFiles = true,
    commandId: CommandId = makeCommandId(),
  ) {
    return this.#cmd("checkpoint.rollback", {
      commandId,
      threadId,
      scopeId,
      checkpointId,
      restoreFiles,
    });
  }

  async searchWorkspaceEntries(
    cwd: string,
    query: string,
    limit = 20,
  ): Promise<readonly ProjectEntry[]> {
    const result = await this.#socket.call<{ readonly entries: readonly ProjectEntry[] }>(
      WS_METHODS.projectsSearchEntries,
      { cwd, query, limit },
    );
    return result.entries;
  }

  createAssetUrl(resource: AssetResource) {
    return this.#socket.call<AssetCreateUrlResult>(WS_METHODS.assetsCreateUrl, { resource });
  }

  async answerWorkflow(
    runId: string,
    name: string,
    choice: string,
    reason?: string,
  ): Promise<void> {
    await this.#socket.call(WS_METHODS.workflowsAnswer, {
      runId,
      name,
      choice,
      ...(reason ? { reason } : {}),
    });
  }

  async resumeWorkflow(runId: string): Promise<void> {
    await this.#socket.call(WS_METHODS.workflowsResume, { runId });
  }

  async cancelWorkflow(runId: string, reason?: string): Promise<void> {
    await this.#socket.call(WS_METHODS.workflowsCancel, { runId, ...(reason ? { reason } : {}) });
  }

  async upsertScheduledTask(input: ScheduledTaskUpsertInput): Promise<ScheduledTask> {
    const res = await this.#socket.call<{ readonly task: ScheduledTask }>(
      WS_METHODS.scheduledTasksUpsert,
      { ...input, commandId: input.commandId ?? makeCommandId() },
    );
    return res.task;
  }

  async setScheduledTaskEnabled(id: ScheduledTaskId, enabled: boolean): Promise<ScheduledTask> {
    const res = await this.#socket.call<{ readonly task: ScheduledTask }>(
      WS_METHODS.scheduledTasksSetEnabled,
      { id, enabled },
    );
    return res.task;
  }

  async deleteScheduledTask(id: ScheduledTaskId): Promise<{ readonly id: ScheduledTaskId }> {
    return await this.#socket.call<{ readonly id: ScheduledTaskId }>(
      WS_METHODS.scheduledTasksDelete,
      { id },
    );
  }

  async runScheduledTaskNow(id: ScheduledTaskId): Promise<ScheduledTask> {
    const res = await this.#socket.call<{ readonly task: ScheduledTask }>(
      WS_METHODS.scheduledTasksRunNow,
      { id },
    );
    return res.task;
  }

  async getServerConfig(): Promise<ServerConfig> {
    return this.serverConfig;
  }

  async refreshUsageLimits(fresh = true): Promise<ServerConfig> {
    await this.#socket
      .call(WS_METHODS.serverRefreshProviders, { limitsOnly: true, fresh, omitProviders: true })
      .catch(() => {});
    await new Promise((r) => setTimeout(r, 150));
    return this.serverConfig;
  }

  getUsageSummary(input: UsageSummaryInput) {
    return this.#socket.call<UsageSummary>(WS_METHODS.serverGetUsageSummary, input);
  }

  async listPeerLinks(): Promise<readonly PeerLinkSummary[]> {
    const res = await this.#socket.call<{ readonly links: readonly PeerLinkSummary[] }>(
      WS_METHODS.peerLinksList,
      {},
    );
    return res.links;
  }

  pairClientWithPeer(environmentId: EnvironmentId) {
    return this.#socket.call<PeerLinkClientPairingResult>(WS_METHODS.peerLinksPairClient, {
      environmentId,
    });
  }

  subscribeCommandOutput(
    threadId: ThreadId,
    itemId: TurnItemId,
    handlers: {
      readonly onFrame: (frame: OrchestrationV2CommandOutputFrame) => void;
      readonly onError?: (error: unknown) => void;
    },
  ): T3SubscriptionHandle {
    return this.#openTrackedStream((socket) =>
      socket.stream<OrchestrationV2CommandOutputFrame>(
        ORCHESTRATION_V2_WS_METHODS.subscribeCommandOutput,
        { threadId, itemId },
        {
          onChunk: (frame) => handlers.onFrame(frame),
          onError: (err) => {
            if (!this.#autoReconnect) handlers.onError?.(err);
          },
        },
      ),
    );
  }

  subscribePromptSuggestion(
    threadId: ThreadId,
    handlers: {
      readonly onSuggestion: (suggestion: OrchestrationV2PromptSuggestion) => void;
      readonly onError?: (error: unknown) => void;
    },
  ): T3SubscriptionHandle {
    return this.#openTrackedStream((socket) =>
      socket.stream<OrchestrationV2PromptSuggestion>(
        ORCHESTRATION_V2_WS_METHODS.subscribePromptSuggestion,
        { threadId },
        {
          onChunk: (suggestion) => handlers.onSuggestion(suggestion),
          onError: (err) => {
            if (!this.#autoReconnect) handlers.onError?.(err);
          },
        },
      ),
    );
  }

  subscribeWorktreeSetup(
    threadId: ThreadId,
    handlers: {
      readonly onSnapshot: (snapshot: WorktreeSetupSnapshot | null) => void;
      readonly onError?: (error: unknown) => void;
    },
  ): T3SubscriptionHandle {
    return this.#openTrackedStream((socket) =>
      socket.stream<WorktreeSetupSnapshot | null>(
        WS_METHODS.subscribeWorktreeSetup,
        { threadId },
        {
          onChunk: (snapshot) => handlers.onSnapshot(snapshot ?? null),
          onError: (err) => {
            if (!this.#autoReconnect) handlers.onError?.(err);
          },
        },
      ),
    );
  }

  async cancelWorktreeSetup(threadId: ThreadId): Promise<{ readonly cancelled: boolean }> {
    return await this.#socket.call<{ readonly cancelled: boolean }>(
      WS_METHODS.worktreeSetupCancel,
      { threadId },
    );
  }

  async forceStopThread(
    threadId: ThreadId,
    runId?: RunId,
  ): Promise<OrchestrationV2ForceStopThreadResult> {
    return await this.#socket.call<OrchestrationV2ForceStopThreadResult>(
      ORCHESTRATION_V2_WS_METHODS.forceStopThread,
      { threadId, ...(runId ? { runId } : {}) },
    );
  }

  async searchThreads(
    query: string,
    options?: { readonly limit?: number; readonly titlesOnly?: boolean },
  ): Promise<OrchestrationV2SearchThreadsResult> {
    return await this.#socket.call<OrchestrationV2SearchThreadsResult>(
      ORCHESTRATION_V2_WS_METHODS.searchThreads,
      {
        query: query.trim(),
        limit: options?.limit ?? 30,
        ...(options?.titlesOnly !== undefined ? { titlesOnly: options.titlesOnly } : {}),
      },
    );
  }

  async searchThread(
    threadId: ThreadId,
    query: string,
    options?: { readonly index?: number; readonly offset?: number },
  ): Promise<OrchestrationV2SearchThreadResult> {
    return await this.#socket.call<OrchestrationV2SearchThreadResult>(
      ORCHESTRATION_V2_WS_METHODS.searchThread,
      {
        threadId,
        query: query.trim(),
        ...(options?.index !== undefined ? { index: options.index } : {}),
        ...(options?.offset !== undefined ? { offset: options.offset } : {}),
      },
    );
  }

  async getTurnItem(
    threadId: ThreadId,
    itemId: TurnItemId,
  ): Promise<OrchestrationV2TurnItem | null> {
    const res = await this.#socket.call<{ readonly item: OrchestrationV2TurnItem | null }>(
      ORCHESTRATION_V2_WS_METHODS.getTurnItem,
      { threadId, itemId },
    );
    return res.item;
  }

  async getOlderSettledThreads(
    before: { readonly settledAt: string; readonly threadId?: ThreadId },
    limit = 30,
  ): Promise<OrchestrationV2OlderSettledThreadsPage> {
    return await this.#socket.call<OrchestrationV2OlderSettledThreadsPage>(
      ORCHESTRATION_V2_WS_METHODS.getOlderSettledThreads,
      {
        before: {
          settledAt: before.settledAt,
          ...(before.threadId ? { threadId: before.threadId } : {}),
        },
        limit: Math.max(0, Math.min(50, Math.floor(limit))),
      },
    );
  }

  async getArchivedShellSnapshot(): Promise<OrchestrationV2ShellSnapshot> {
    return await this.#socket.call<OrchestrationV2ShellSnapshot>(
      ORCHESTRATION_V2_WS_METHODS.getArchivedShellSnapshot,
      {},
    );
  }

  async listPullRequests(input?: {
    readonly state?: "open" | "closed" | "merged" | "all";
    readonly projectId?: ProjectId;
    readonly query?: string;
    readonly limit?: number;
  }): Promise<PullRequestListResult> {
    return await this.#socket.call<PullRequestListResult>(WS_METHODS.pullRequestsList, {
      state: input?.state ?? "open",
      ...(input?.projectId ? { projectId: input.projectId } : {}),
      ...(input?.query && input.query.trim().length > 0 ? { query: input.query.trim() } : {}),
      limit: input?.limit ?? 20,
    });
  }

  async listAgentTools(input?: {
    readonly threadId?: ThreadId;
    readonly projectId?: ProjectId;
  }): Promise<AgentToolsListResult> {
    return await this.#socket.call<AgentToolsListResult>(WS_METHODS.toolsList, {
      ...(input?.threadId ? { threadId: input.threadId } : {}),
      ...(input?.projectId ? { projectId: input.projectId } : {}),
    });
  }

  async readProjectFile(cwd: string, relativePath: string): Promise<ProjectReadFileResult> {
    return await this.#socket.call<ProjectReadFileResult>(WS_METHODS.projectsReadFile, {
      cwd,
      relativePath,
    });
  }

  async listVcsRefs(cwd: string, query?: string, limit = 50): Promise<VcsListRefsResult> {
    return await this.#socket.call<VcsListRefsResult>(WS_METHODS.vcsListRefs, {
      cwd,
      ...(query && query.trim().length > 0 ? { query: query.trim() } : {}),
      limit,
    });
  }

  async switchVcsRef(cwd: string, refName: string): Promise<VcsSwitchRefResult> {
    return await this.#socket.call<VcsSwitchRefResult>(WS_METHODS.vcsSwitchRef, {
      cwd,
      refName,
    });
  }

  async preparePullRequestThread(
    cwd: string,
    reference: string,
    mode: "local" | "worktree" = "worktree",
    threadId?: ThreadId,
  ): Promise<GitPreparePullRequestThreadResult> {
    return await this.#socket.call<GitPreparePullRequestThreadResult>(
      WS_METHODS.gitPreparePullRequestThread,
      {
        cwd,
        reference: reference.trim(),
        mode,
        ...(threadId ? { threadId } : {}),
      },
    );
  }

  onDisconnect(cb: (error: Error) => void): () => void {
    this.#disconnectCallbacks.add(cb);
    return () => {
      this.#disconnectCallbacks.delete(cb);
    };
  }

  async getThreadHistoryPage(
    threadId: ThreadId,
    cursor: string,
    limit?: number,
  ): Promise<OrchestrationV2ThreadHistoryPage> {
    const base = this.endpoint.httpBaseUrl.endsWith("/")
      ? this.endpoint.httpBaseUrl
      : `${this.endpoint.httpBaseUrl}/`;
    const url = new URL(`api/orchestration/threads/${encodeURIComponent(threadId)}/history`, base);
    url.searchParams.set("cursor", cursor);
    if (limit !== undefined && limit > 0) {
      url.searchParams.set("limit", String(Math.floor(limit)));
    }
    const headers: Record<string, string> = {
      accept: "application/json",
      "x-t3-orchestration-protocol": String(ORCHESTRATION_PROTOCOL_VERSION),
    };
    if (this.endpoint.bearerToken) {
      headers.authorization = `Bearer ${this.endpoint.bearerToken}`;
    }
    const res = await fetch(url.toString(), {
      method: "GET",
      headers,
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) {
      const detail = await res.text().catch(() => res.statusText);
      throw new Error(
        `Failed to load earlier turns (HTTP ${res.status}): ${detail || res.statusText}`,
      );
    }
    return (await res.json()) as OrchestrationV2ThreadHistoryPage;
  }

  async close(): Promise<void> {
    if (this.#closed) return;
    this.#closed = true;
    this.#socketDisconnectUnsub();
    if (this.#reconnectTimer !== null) {
      clearTimeout(this.#reconnectTimer);
      this.#reconnectTimer = null;
    }
    this.#trackedStreams.clear();
    if (this.#configSub) {
      await this.#configSub.close().catch(() => {});
      this.#configSub = null;
    }
    await this.#socket.close();
  }
}
