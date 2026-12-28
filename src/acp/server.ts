/**
 * Zero-dependency ACP v1 server over stdio backed by `T3Backend` (`MuxT3Client` / `T3Client`).
 * Supports Tern 1.0.3's native Agent pane (`agents.custom` / `tern acp t3`), including:
 * - Incremental streaming (`agent_message_chunk`, `agent_thought_chunk`, native `diff` & shell boxes)
 * - `session/cancel`, `session/load|resume|list|fork|close|delete`, `_session/steering`
 * - `configOptions` (`model`, `thought_level`, `mode`, `runtime`, `project`, `workspace`) with live sync
 * - `session/request_permission` & form-mode `elicitation/create` (user questions + masked secrets) with `$/cancel_request`
 * - Live native subagent cards (`subagent_spawned`, child thread streaming, `subagent_state_update`)
 * - Context-window `usage_update`, turn `_meta.quota`, `quota/status` + `quota/status_update`,
 *   `_auth/status_update`, `session_info_update`, `plan_update`, `compaction_update`, and `notice`
 */

import pkg from "../../package.json";
import type { SecretRequestAnswerPayload, T3Backend, T3SubscriptionHandle } from "../t3/backend.ts";
import {
  extractAvailableModels,
  isActiveRunStatus,
  resolveDefaultModelSelection,
} from "../t3/backend.ts";
import type {
  ModelSelection,
  OrchestrationProjectShell,
  OrchestrationV2ProjectedTurnItem,
  OrchestrationV2ShellSnapshot,
  OrchestrationV2ThreadProjection,
  OrchestrationV2TurnItem,
  ProviderApprovalDecision,
  ProviderInteractionMode,
  RuntimeMode,
  RuntimeRequestId,
  ThreadId,
} from "../t3/contracts.ts";
import {
  applyEffortChoice,
  applyFastModeToggle,
  applyModelOptionValue,
  resolveEffortControl,
  resolveExtraModelOptions,
  resolveFastModeControl,
  resolveProviderCapabilities,
} from "../ui/composer/modelOptions.ts";
import {
  createItemDetailManager,
  isBodyWithheld,
  type ItemDetailManager,
} from "../ui/thread/itemDetails.ts";
import {
  AcpJsonRpcConnection,
  JSONRPC_ERRORS,
  JsonRpcError,
  type AcpTransportWriter,
} from "./jsonrpc.ts";
import {
  buildAuthStatus,
  buildConfigOptions,
  buildPermissionRequestParams,
  buildQuotaStatus,
  buildSecretElicitationParams,
  buildTurnQuotaMeta,
  buildUsageUpdate,
  buildUserInputElicitationParams,
  decodeAcpEffortValue,
  decodeModelValue,
  EXTRA_MODEL_OPT_PREFIX,
  extractPromptInput,
  mapSubagentTerminalState,
  parseSecretElicitationResponse,
  parseUserInputElicitationResponse,
  resolveForkRunId,
  translateTurnItemToAcpUpdates,
  type AcpConfigOption,
  type AcpElicitationResponse,
  type TurnItemTrackingState,
} from "./translate.ts";

const AGENT_VERSION = pkg.version;

interface ActiveTurnState {
  readonly priorRunIds: Set<string>;
  observedRunId: string | null;
  cancelled: boolean;
  settled: boolean;
  readonly resolve: (result: Record<string, unknown>) => void;
  readonly reject: (err: Error) => void;
}

/** The turn items one ACP session shows, and the bodies fetched for them. */
interface ItemStream {
  readonly tracker: Map<string, TurnItemTrackingState>;
  readonly details: ItemDetailManager;
  /** Finished items from before a resume or fork, which the client already shows. */
  readonly alreadyShown: Set<string>;
  readonly send: (
    row: OrchestrationV2ProjectedTurnItem,
    options?: {
      readonly includeUserMessages?: boolean;
      readonly skipSubagentWithChildThread?: boolean;
    },
  ) => boolean;
}

interface SubagentStreamState {
  readonly childThreadId: ThreadId;
  sub: T3SubscriptionHandle | null;
  readonly items: ItemStream;
  emittedOutput: boolean;
  settled: boolean;
}

interface AcpSessionState {
  readonly sessionId: string;
  threadId: ThreadId | null;
  cwd: string;
  projectId: string | null;
  workspaceMode: "root" | "worktree";
  modelSelection: ModelSelection | null;
  interactionMode: ProviderInteractionMode;
  runtimeMode: RuntimeMode;
  threadSub: T3SubscriptionHandle | null;
  latestProjection: OrchestrationV2ThreadProjection | null;
  readonly items: ItemStream;
  readonly promptedApprovals: Set<string>;
  readonly promptedInputs: Set<string>;
  readonly promptedSecrets: Set<string>;
  /** Maps T3 request/item key -> outbound ACP JSON-RPC requestId for `$/cancel_request`. */
  readonly openClientRequests: Map<string, string>;
  /** Active child subagent sessions keyed by `childThreadId`. */
  readonly subagents: Map<string, SubagentStreamState>;
  lastTitle: string | null;
  lastUsageSig: string | null;
  lastConfigSig: string | null;
  activeTurn: ActiveTurnState | null;
  launching: boolean;
}

export interface T3AcpServerOptions {
  readonly backend: T3Backend;
  readonly writer?: AcpTransportWriter;
  readonly version?: string;
}

function matchProjectForCwd(
  projects: readonly OrchestrationProjectShell[],
  cwd?: string,
): OrchestrationProjectShell | null {
  if (projects.length === 0) return null;
  const norm = cwd?.trim().replace(/\/+$/, "");
  if (norm) {
    const exact = projects.find((p) => p.workspaceRoot.replace(/\/+$/, "") === norm);
    if (exact) return exact;
    const containing = projects.find((p) => {
      const root = p.workspaceRoot.replace(/\/+$/, "");
      return root.length > 0 && norm.startsWith(`${root}/`);
    });
    if (containing) return containing;
  }
  return projects[0] ?? null;
}

function configSignature(
  modelSelection: ModelSelection | null,
  interactionMode: ProviderInteractionMode,
  runtimeMode: RuntimeMode,
): string {
  return JSON.stringify([modelSelection, interactionMode, runtimeMode]);
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** A refusal can quote what was sent, and a notice stays in the transcript. */
function withoutSecrets(message: string, answer: SecretRequestAnswerPayload): string {
  if (answer.type !== "save") return message;
  const secrets = "values" in answer ? Object.values(answer.values) : [answer.secret];
  return secrets.filter(Boolean).reduce((text, s) => text.replaceAll(s, "•••"), message);
}

export class T3AcpServer {
  readonly #backend: T3Backend;
  readonly #conn: AcpJsonRpcConnection;
  readonly #version: string;
  readonly #sessions = new Map<string, AcpSessionState>();
  #shellSnapshot: OrchestrationV2ShellSnapshot | null = null;
  #shellSub: T3SubscriptionHandle | null = null;
  #lastQuotaSig: string | null = null;
  #lastAuthSig: string | null = null;
  #closed = false;

  constructor(options: T3AcpServerOptions) {
    this.#backend = options.backend;
    this.#version = options.version ?? AGENT_VERSION;
    const writer: AcpTransportWriter = options.writer ?? {
      write: (chunk: string) => {
        process.stdout.write(chunk);
      },
    };
    this.#conn = new AcpJsonRpcConnection(writer, {
      onRequest: (method, params) => this.#handleRequest(method, params),
      onNotification: (method, params) => this.#handleNotification(method, params),
    });
    this.#shellSub = this.#backend.subscribeShell({
      onSnapshot: (snap) => {
        this.#shellSnapshot = snap;
      },
    });
  }

  feed(chunk: Uint8Array | string): void {
    this.#conn.feed(chunk);
  }

  waitForIdle(timeoutMs = 2_000): Promise<void> {
    return this.#conn.waitForIdle(timeoutMs);
  }

  async close(): Promise<void> {
    if (this.#closed) return;
    this.#closed = true;
    for (const s of this.#sessions.values()) {
      await this.#detachSession(s);
    }
    this.#sessions.clear();
    if (this.#shellSub) {
      await this.#shellSub.close().catch(() => {});
      this.#shellSub = null;
    }
    this.#conn.close();
  }

  async #ensureShell(): Promise<OrchestrationV2ShellSnapshot> {
    if (this.#shellSnapshot) return this.#shellSnapshot;
    const snap = await this.#backend.waitForShellSnapshot(10_000);
    this.#shellSnapshot = snap;
    return snap;
  }

  async #getConfigOptionsFor(session: AcpSessionState) {
    const [cfg, snap] = await Promise.all([
      this.#backend.getServerConfig().catch(() => this.#backend.serverConfig),
      this.#ensureShell().catch(() => ({ projects: [] as readonly OrchestrationProjectShell[] })),
    ]);
    return buildConfigOptions({
      serverConfig: cfg,
      projects: snap.projects,
      modelSelection: session.modelSelection,
      interactionMode: session.interactionMode,
      runtimeMode: session.runtimeMode,
      projectId: session.projectId,
      workspaceMode: session.workspaceMode,
      isPreThread: session.threadId === null,
    });
  }

  #sendSessionUpdate(sessionId: string, update: Record<string, unknown>): void {
    this.#conn.sendNotification("session/update", { sessionId, update });
  }

  #createItemStream(sessionId: string): ItemStream {
    const tracker = new Map<string, TurnItemTrackingState>();
    const send: ItemStream["send"] = (row, options) => {
      const updates = translateTurnItemToAcpUpdates(row.item, tracker, {
        ...options,
        detail: details.itemDetails.get(row.sourceItemId),
      });
      for (const u of updates) this.#sendSessionUpdate(sessionId, u);
      return updates.length > 0;
    };
    const details = createItemDetailManager({
      client: this.#backend,
      onUpdate: (row) => void send(row),
    });
    return { tracker, details, alreadyShown: new Set(), send };
  }

  /** ACP has no "expanded" event, so every finished item the session shows gets its body. */
  #fetchBodies(items: ItemStream, proj: OrchestrationV2ThreadProjection): void {
    items.details.sync(proj, (id) => !items.alreadyShown.has(id));
  }

  #emitAuthStatus(modelSelection: ModelSelection | null): void {
    const status = buildAuthStatus(this.#backend.serverConfig, modelSelection);
    if (!status) return;
    const sig = JSON.stringify(status);
    if (sig === this.#lastAuthSig) return;
    this.#lastAuthSig = sig;
    this.#conn.sendNotification("_auth/status_update", { authStatus: status });
  }

  async #pushQuotaIfChanged(): Promise<void> {
    const cfg = await this.#backend.getServerConfig().catch(() => this.#backend.serverConfig);
    const status = buildQuotaStatus(cfg);
    const sig = JSON.stringify(status);
    if (sig === this.#lastQuotaSig) return;
    this.#lastQuotaSig = sig;
    this.#conn.sendNotification("quota/status_update", status);
  }

  async #emitAvailableCommands(sessionId: string): Promise<void> {
    this.#sendSessionUpdate(sessionId, {
      sessionUpdate: "available_commands_update",
      availableCommands: [
        { name: "plan", description: "Switch to Plan interaction mode" },
        { name: "default", description: "Switch back to Default interaction mode" },
        {
          name: "rename",
          description: "Rename this T3 Code thread",
          input: { hint: "New thread title" },
        },
        { name: "settle", description: "Mark this thread settled in T3 Code Inbox" },
        { name: "unsettle", description: "Move this thread back to T3 Code Inbox" },
        { name: "pin", description: "Pin this thread to the top of T3 Code Inbox" },
      ],
    });
  }

  async #detachSession(session: AcpSessionState): Promise<void> {
    if (session.activeTurn && !session.activeTurn.settled) {
      session.activeTurn.settled = true;
      session.activeTurn.resolve({ stopReason: "cancelled" });
      session.activeTurn = null;
    }
    for (const reqId of session.openClientRequests.values()) {
      this.#conn.cancelClientRequest(reqId);
    }
    session.openClientRequests.clear();
    session.items.details.clear();
    for (const child of session.subagents.values()) {
      child.items.details.clear();
      if (child.sub) {
        await child.sub.close().catch(() => {});
        child.sub = null;
      }
    }
    session.subagents.clear();
    if (session.threadSub) {
      await session.threadSub.close().catch(() => {});
      session.threadSub = null;
    }
  }

  #attachThreadStream(
    session: AcpSessionState,
    threadId: ThreadId,
    options?: { readonly replayHistory?: boolean; readonly skipInitialItems?: boolean },
  ): Promise<OrchestrationV2ThreadProjection | null> {
    if (session.threadSub) {
      void session.threadSub.close().catch(() => {});
      session.threadSub = null;
    }

    let firstSnapshotSeen = false;
    let resolveInitial!: (proj: OrchestrationV2ThreadProjection | null) => void;
    const initialPromise = new Promise<OrchestrationV2ThreadProjection | null>((resolve) => {
      resolveInitial = resolve;
    });
    const initialTimer = setTimeout(() => {
      if (!firstSnapshotSeen) {
        firstSnapshotSeen = true;
        resolveInitial(null);
      }
    }, 5_000);
    if (typeof (initialTimer as { unref?: () => void }).unref === "function") {
      (initialTimer as { unref: () => void }).unref();
    }

    session.threadSub = this.#backend.subscribeThread(threadId, {
      onState: (streamState) => {
        const proj = streamState.projection;
        if (!proj) return;
        session.latestProjection = proj;

        const prevConfigSig = session.lastConfigSig;
        session.modelSelection = proj.thread.modelSelection;
        session.interactionMode = proj.thread.interactionMode;
        session.runtimeMode = proj.thread.runtimeMode;
        session.projectId = proj.thread.projectId;
        const nextConfigSig = configSignature(
          session.modelSelection,
          session.interactionMode,
          session.runtimeMode,
        );
        session.lastConfigSig = nextConfigSig;

        if (!firstSnapshotSeen) {
          firstSnapshotSeen = true;
          clearTimeout(initialTimer);
          this.#syncTitleAndUsage(session, proj);
          this.#emitAuthStatus(session.modelSelection);
          if (options?.skipInitialItems) {
            for (const row of proj.visibleTurnItems) {
              if (row.item.type === "subagent" && row.item.childThreadId) {
                this.#seedInitialSubagent(session, row.item);
                continue;
              }
              translateTurnItemToAcpUpdates(row.item, session.items.tracker, {
                skipSubagentWithChildThread: true,
              });
              if (isBodyWithheld(row.item)) session.items.alreadyShown.add(row.sourceItemId);
            }
            this.#reconcileInteractiveRequests(session, proj);
            resolveInitial(proj);
            return;
          }
          if (options?.replayHistory) {
            for (const row of proj.visibleTurnItems) {
              if (row.item.type === "subagent" && row.item.childThreadId) {
                this.#seedInitialSubagent(session, row.item);
              }
              session.items.send(row, { includeUserMessages: true });
            }
            this.#fetchBodies(session.items, proj);
            this.#reconcileInteractiveRequests(session, proj);
            resolveInitial(proj);
            return;
          }
          resolveInitial(proj);
        } else if (prevConfigSig !== null && prevConfigSig !== nextConfigSig) {
          this.#emitAuthStatus(session.modelSelection);
          void this.#getConfigOptionsFor(session)
            .then((configOptions) => {
              this.#sendSessionUpdate(session.sessionId, {
                sessionUpdate: "config_option_update",
                configOptions,
              });
            })
            .catch(() => {});
        }

        this.#processProjectionUpdate(session, proj);
      },
      onError: (err) => {
        if (!firstSnapshotSeen) {
          firstSnapshotSeen = true;
          clearTimeout(initialTimer);
          resolveInitial(null);
        }
        if (session.activeTurn && !session.activeTurn.settled) {
          const msg = err instanceof Error ? err.message : String(err);
          if (!msg.startsWith("Reconnecting to ")) {
            const turn = session.activeTurn;
            turn.settled = true;
            session.activeTurn = null;
            turn.reject(err instanceof Error ? err : new Error(msg));
          }
        }
      },
    });

    return initialPromise;
  }

  #syncTitleAndUsage(session: AcpSessionState, proj: OrchestrationV2ThreadProjection): void {
    const title = proj.thread.title?.trim();
    if (title && title !== session.lastTitle) {
      session.lastTitle = title;
      this.#sendSessionUpdate(session.sessionId, {
        sessionUpdate: "session_info_update",
        title,
      });
    }

    const usage = buildUsageUpdate(proj);
    if (usage) {
      const sig = JSON.stringify(usage);
      if (sig !== session.lastUsageSig) {
        session.lastUsageSig = sig;
        this.#sendSessionUpdate(session.sessionId, usage);
      }
    }
  }

  #reconcileInteractiveRequests(
    session: AcpSessionState,
    proj: OrchestrationV2ThreadProjection,
  ): void {
    const activeKeys = new Set<string>();

    for (const row of proj.visibleTurnItems) {
      const item = row.item;
      if (
        item.type === "approval_request" &&
        (item.status === "pending" || item.status === "waiting") &&
        item.requestId
      ) {
        const key = `approval:${item.requestId}`;
        activeKeys.add(key);
        if (!session.promptedApprovals.has(item.requestId)) {
          session.promptedApprovals.add(item.requestId);
          this.#bridgeApprovalRequest(session, item, key);
        }
      } else if (
        item.type === "user_input_request" &&
        (item.status === "pending" || item.status === "waiting") &&
        item.requestId
      ) {
        const key = `input:${item.requestId}`;
        activeKeys.add(key);
        if (!session.promptedInputs.has(item.requestId)) {
          session.promptedInputs.add(item.requestId);
          this.#bridgeUserInputRequest(session, item, key);
        }
      } else if (
        item.type === "secret_request" &&
        item.secretStatus === "pending" &&
        !item.answered &&
        !item.declined
      ) {
        const key = `secret:${item.id}`;
        activeKeys.add(key);
        if (!session.promptedSecrets.has(item.id)) {
          session.promptedSecrets.add(item.id);
          this.#bridgeSecretRequest(session, item, key);
        }
      }
    }

    // Withdraw any Tern sheet whose underlying T3 request was answered/dismissed elsewhere
    for (const [key, rpcId] of [...session.openClientRequests.entries()]) {
      if (!activeKeys.has(key)) {
        session.openClientRequests.delete(key);
        this.#conn.cancelClientRequest(rpcId);
      }
    }
  }

  #attachChildSubagentStream(childState: SubagentStreamState): void {
    if (childState.settled || childState.sub) return;
    const childId = childState.childThreadId;
    childState.sub = this.#backend.subscribeThread(childId, {
      onState: (streamState) => {
        const cproj = streamState.projection;
        if (!cproj || childState.settled) return;
        for (const crow of cproj.visibleTurnItems) {
          if (childState.items.send(crow)) childState.emittedOutput = true;
        }
        this.#fetchBodies(childState.items, cproj);
      },
      onError: () => {
        // Child thread stream errors should not fail the parent turn
      },
    });
  }

  #seedInitialSubagent(
    session: AcpSessionState,
    item: Extract<OrchestrationV2TurnItem, { readonly type: "subagent" }>,
  ): void {
    const childId = item.childThreadId;
    if (!childId || session.subagents.has(childId)) return;
    const terminal = mapSubagentTerminalState(item.status);
    const tracked: SubagentStreamState = {
      childThreadId: childId,
      sub: null,
      items: this.#createItemStream(childId),
      emittedOutput: false,
      settled: terminal !== null,
    };
    session.subagents.set(childId, tracked);
    if (!tracked.settled) {
      this.#attachChildSubagentStream(tracked);
    }
  }

  #syncSubagentItem(
    session: AcpSessionState,
    item: Extract<OrchestrationV2TurnItem, { readonly type: "subagent" }>,
  ): void {
    const childId = item.childThreadId;
    if (!childId) return;

    let tracked = session.subagents.get(childId);
    if (!tracked) {
      const name =
        item.title?.trim() || item.remoteChild?.title?.trim() || item.driver || "Subagent";
      const task = (item.prompt ?? "").split("\n")[0]?.slice(0, 140) || name;
      this.#sendSessionUpdate(session.sessionId, {
        sessionUpdate: "subagent_spawned",
        subagentSessionId: childId,
        name,
        task,
        ...(item.prompt ? { prompt: item.prompt } : {}),
      });
      tracked = {
        childThreadId: childId,
        sub: null,
        items: this.#createItemStream(childId),
        emittedOutput: false,
        settled: false,
      };
      session.subagents.set(childId, tracked);

      const terminalNow = mapSubagentTerminalState(item.status);
      if (!terminalNow) {
        this.#attachChildSubagentStream(tracked);
      }
    }

    const terminal = mapSubagentTerminalState(item.status);
    if (terminal && !tracked.settled) {
      tracked.settled = true;
      if (tracked.sub) {
        void tracked.sub.close().catch(() => {});
        tracked.sub = null;
      }
      if (item.result && !tracked.emittedOutput) {
        tracked.emittedOutput = true;
        this.#sendSessionUpdate(childId, {
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: item.result },
        });
      }
      this.#sendSessionUpdate(session.sessionId, {
        sessionUpdate: "subagent_state_update",
        subagentSessionId: childId,
        state: terminal,
      });
    }
  }

  #processProjectionUpdate(session: AcpSessionState, proj: OrchestrationV2ThreadProjection): void {
    this.#syncTitleAndUsage(session, proj);
    this.#reconcileInteractiveRequests(session, proj);

    // 1. Stream incremental turn-item updates & live subagent cards
    for (const row of proj.visibleTurnItems) {
      const item = row.item;
      if (
        item.type === "approval_request" ||
        item.type === "user_input_request" ||
        item.type === "secret_request"
      ) {
        continue;
      }
      if (item.type === "subagent" && item.childThreadId) {
        this.#syncSubagentItem(session, item);
        continue;
      }

      session.items.send(row, { skipSubagentWithChildThread: true });
    }
    this.#fetchBodies(session.items, proj);

    // 2. Check active turn completion
    const turn = session.activeTurn;
    if (!turn || turn.settled) return;

    const newRuns = proj.runs.filter((r) => !turn.priorRunIds.has(r.id));
    const trackedRun =
      (turn.observedRunId ? proj.runs.find((r) => r.id === turn.observedRunId) : undefined) ??
      newRuns[newRuns.length - 1];

    if (!trackedRun) return;
    turn.observedRunId = trackedRun.id;

    if (!isActiveRunStatus(trackedRun.status)) {
      turn.settled = true;
      session.activeTurn = null;
      const stopReason =
        turn.cancelled || trackedRun.status === "cancelled" || trackedRun.status === "interrupted"
          ? "cancelled"
          : "end_turn";
      const quota = buildTurnQuotaMeta(proj, session.modelSelection);
      void this.#pushQuotaIfChanged().catch(() => {});
      turn.resolve(quota ? { stopReason, _meta: { quota } } : { stopReason });
    }
  }

  #warn(session: AcpSessionState, title: string, description: string): void {
    this.#sendSessionUpdate(session.sessionId, {
      sessionUpdate: "notice",
      severity: "warning",
      title,
      description,
    });
  }

  /** Shows a request again after T3 Code refused the reply, because the turn still waits for one. */
  #askAgain(session: AcpSessionState, title: string, description: string, ask: () => void): void {
    if (this.#sessions.get(session.sessionId) !== session) return;
    if (session.activeTurn?.cancelled) return;
    this.#warn(session, title, description);
    ask();
    // Withdraws it again if it was answered elsewhere in the meantime.
    if (session.latestProjection) {
      this.#reconcileInteractiveRequests(session, session.latestProjection);
    }
  }

  /** Sends a request to the client and hands over its reply unless the request was withdrawn. */
  #askClient<T>(
    session: AcpSessionState,
    key: string,
    method: string,
    params: unknown,
    handlers: {
      readonly onReply: (reply: T | undefined) => Promise<void>;
      /** The client could not show the request; lets the turn go on where T3 Code allows it. */
      readonly onNotShown: () => Promise<unknown> | undefined;
    },
  ): void {
    const { id: rpcId, promise } = this.#conn.callClientWithId<T>(method, params);
    session.openClientRequests.set(key, rpcId);
    const claim = () => {
      if (session.openClientRequests.get(key) !== rpcId) return false;
      session.openClientRequests.delete(key);
      return true;
    };
    void promise
      .then(
        async (reply) => {
          if (claim()) await handlers.onReply(reply);
        },
        async (err) => {
          if (!claim()) return;
          this.#warn(
            session,
            errorText(err),
            "Tern could not show a request from the agent. Answer it in T3 Code or stop the turn.",
          );
          await handlers.onNotShown();
        },
      )
      .catch((err) => this.#warn(session, errorText(err), "The turn may still be waiting."));
  }

  #bridgeApprovalRequest(
    session: AcpSessionState,
    item: Extract<OrchestrationV2TurnItem, { readonly type: "approval_request" }>,
    key: string,
  ): void {
    const tid = session.threadId;
    const reqId = item.requestId as RuntimeRequestId | undefined;
    if (!tid || !reqId) return;

    this.#askClient<{
      readonly outcome?:
        | { readonly outcome: "selected"; readonly optionId?: string }
        | { readonly outcome: "cancelled" };
    }>(
      session,
      key,
      "session/request_permission",
      buildPermissionRequestParams(session.sessionId, item),
      {
        onReply: async (reply) => {
          let decision: ProviderApprovalDecision = "decline";
          if (reply?.outcome?.outcome === "selected") {
            const opt = reply.outcome.optionId;
            if (opt === "accept" || opt === "acceptForSession" || opt === "decline") {
              decision = opt;
            }
          }
          try {
            await this.#backend.respondApproval(tid, reqId, decision);
          } catch (err) {
            this.#askAgain(
              session,
              errorText(err),
              "Your decision was not accepted. Try again.",
              () => this.#bridgeApprovalRequest(session, item, key),
            );
          }
        },
        onNotShown: () => this.#backend.respondApproval(tid, reqId, "decline"),
      },
    );
  }

  #bridgeUserInputRequest(
    session: AcpSessionState,
    item: Extract<OrchestrationV2TurnItem, { readonly type: "user_input_request" }>,
    key: string,
    closingStopsTurn = false,
  ): void {
    const tid = session.threadId;
    const reqId = item.requestId as RuntimeRequestId | undefined;
    if (!tid || !reqId) return;

    const askAgain = (err: unknown, description: string, nextCloseStopsTurn: boolean) =>
      this.#askAgain(session, errorText(err), description, () =>
        this.#bridgeUserInputRequest(session, item, key, nextCloseStopsTurn),
      );

    this.#askClient<AcpElicitationResponse>(
      session,
      key,
      "elicitation/create",
      buildUserInputElicitationParams(session.sessionId, item),
      {
        onReply: async (reply) => {
          const parsed = parseUserInputElicitationResponse(item, reply);
          if (parsed.action === "accept") {
            try {
              await this.#backend.respondUserInput(tid, reqId, parsed.answers);
            } catch (err) {
              askAgain(err, "Your answer was not accepted. Try again.", closingStopsTurn);
            }
            return;
          }
          if (closingStopsTurn) {
            await this.#backend.stopThread(tid);
            return;
          }
          try {
            await this.#backend.dismissUserInput?.(tid, reqId);
          } catch (err) {
            askAgain(err, "Close the question again to stop the turn.", true);
          }
        },
        // T3 Code refuses this for a question that needs an answer; the warning already says so.
        onNotShown: () => this.#backend.dismissUserInput?.(tid, reqId).catch(() => {}),
      },
    );
  }

  #bridgeSecretRequest(
    session: AcpSessionState,
    item: Extract<OrchestrationV2TurnItem, { readonly type: "secret_request" }>,
    key: string,
  ): void {
    const tid = session.threadId;
    if (!tid) return;

    this.#askClient<AcpElicitationResponse>(
      session,
      key,
      "elicitation/create",
      buildSecretElicitationParams(session.sessionId, item),
      {
        onReply: async (reply) => {
          const answer = parseSecretElicitationResponse(item, reply);
          try {
            await this.#backend.answerSecretRequest(tid, item.id, answer);
          } catch (err) {
            this.#askAgain(
              session,
              withoutSecrets(errorText(err), answer),
              "Your reply was not accepted. Try again.",
              () => this.#bridgeSecretRequest(session, item, key),
            );
          }
        },
        onNotShown: () => this.#backend.answerSecretRequest(tid, item.id, { type: "decline" }),
      },
    );
  }

  #requireSession(params: unknown): AcpSessionState {
    const sid =
      params && typeof params === "object"
        ? (params as { readonly sessionId?: unknown }).sessionId
        : undefined;
    if (typeof sid !== "string" || sid.length === 0) {
      throw new JsonRpcError(JSONRPC_ERRORS.INVALID_PARAMS, "sessionId is required");
    }
    const session = this.#sessions.get(sid);
    if (!session) {
      throw new JsonRpcError(JSONRPC_ERRORS.INVALID_PARAMS, `Unknown sessionId: ${sid}`);
    }
    return session;
  }

  #createEmptySession(fields: {
    readonly sessionId: string;
    readonly threadId: ThreadId | null;
    readonly cwd: string;
    readonly projectId: string | null;
    readonly workspaceMode: "root" | "worktree";
    readonly modelSelection: ModelSelection | null;
    readonly interactionMode: ProviderInteractionMode;
    readonly runtimeMode: RuntimeMode;
  }): AcpSessionState {
    return {
      ...fields,
      threadSub: null,
      latestProjection: null,
      items: this.#createItemStream(fields.sessionId),
      promptedApprovals: new Set(),
      promptedInputs: new Set(),
      promptedSecrets: new Set(),
      openClientRequests: new Map(),
      subagents: new Map(),
      lastTitle: null,
      lastUsageSig: null,
      lastConfigSig: configSignature(
        fields.modelSelection,
        fields.interactionMode,
        fields.runtimeMode,
      ),
      activeTurn: null,
      launching: false,
    };
  }

  async #handleRequest(method: string, params: unknown): Promise<unknown> {
    switch (method) {
      case "initialize":
        return {
          protocolVersion: 1,
          agentInfo: {
            name: "t3-tern",
            title: "T3 Code",
            version: this.#version,
          },
          agentCapabilities: {
            loadSession: true,
            promptCapabilities: {
              image: true,
              embeddedContext: true,
            },
            sessionCapabilities: {
              list: {},
              resume: {},
              fork: {},
              close: {},
              delete: {},
            },
            quota: {},
          },
          authMethods: [],
          _meta: {
            steering: { supported: true },
          },
        };

      case "authenticate":
        return {};

      case "quota/status": {
        const cfg = await this.#backend.getServerConfig().catch(() => this.#backend.serverConfig);
        const status = buildQuotaStatus(cfg);
        this.#lastQuotaSig = JSON.stringify(status);
        return status;
      }

      case "session/new": {
        const p = (params ?? {}) as { readonly cwd?: string };
        const [snap, cfg] = await Promise.all([
          this.#ensureShell(),
          this.#backend.getServerConfig().catch(() => this.#backend.serverConfig),
        ]);
        const project = matchProjectForCwd(snap.projects, p.cwd);
        const models = extractAvailableModels(cfg);
        const defaultModel = resolveDefaultModelSelection(models, project?.defaultModelSelection);
        const sessionId = `t3-new-${crypto.randomUUID()}`;
        const session = this.#createEmptySession({
          sessionId,
          threadId: null,
          cwd: p.cwd || project?.workspaceRoot || process.cwd(),
          projectId: project?.id ?? null,
          workspaceMode: "root",
          modelSelection: defaultModel,
          interactionMode: "default",
          runtimeMode: "auto-accept-edits",
        });
        this.#sessions.set(sessionId, session);
        const configOptions = await this.#getConfigOptionsFor(session);
        this.#emitAuthStatus(defaultModel);
        void this.#emitAvailableCommands(sessionId);
        return { sessionId, configOptions };
      }

      case "session/list": {
        const p = (params ?? {}) as { readonly cwd?: string };
        const snap = await this.#ensureShell();
        const projectsById = new Map(snap.projects.map((pr) => [pr.id, pr]));
        const normCwd = p.cwd?.trim().replace(/\/+$/, "");
        const sessions = [...snap.threads]
          .filter((t) => !t.archivedAt && !t.deletedAt)
          .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)))
          .map((t) => {
            const proj = projectsById.get(t.projectId);
            const cwd = t.worktreePath || proj?.workspaceRoot || process.cwd();
            return {
              sessionId: t.id,
              cwd,
              title: t.title,
              updatedAt: t.updatedAt,
            };
          })
          .filter((s) => {
            if (!normCwd) return true;
            const scwd = s.cwd.replace(/\/+$/, "");
            return (
              scwd === normCwd || scwd.startsWith(`${normCwd}/`) || normCwd.startsWith(`${scwd}/`)
            );
          })
          .slice(0, 60);
        return { sessions };
      }

      case "session/load":
      case "session/resume": {
        const p = (params ?? {}) as { readonly sessionId?: string; readonly cwd?: string };
        if (typeof p.sessionId !== "string" || p.sessionId.length === 0) {
          throw new JsonRpcError(JSONRPC_ERRORS.INVALID_PARAMS, "sessionId is required");
        }
        const snap = await this.#ensureShell();
        const shellThread = snap.threads.find((t) => t.id === p.sessionId);
        const existing = this.#sessions.get(p.sessionId);
        if (existing) await this.#detachSession(existing);

        const threadId = (existing?.threadId ?? p.sessionId) as ThreadId;
        const proj = shellThread
          ? snap.projects.find((pr) => pr.id === shellThread.projectId)
          : matchProjectForCwd(snap.projects, p.cwd);
        const session = this.#createEmptySession({
          sessionId: p.sessionId,
          threadId,
          cwd: p.cwd || shellThread?.worktreePath || proj?.workspaceRoot || process.cwd(),
          projectId: shellThread?.projectId ?? proj?.id ?? null,
          workspaceMode: shellThread?.worktreePath ? "worktree" : "root",
          modelSelection: shellThread?.modelSelection ?? null,
          interactionMode: shellThread?.interactionMode ?? "default",
          runtimeMode: shellThread?.runtimeMode ?? "auto-accept-edits",
        });
        this.#sessions.set(p.sessionId, session);
        const replayHistory = method === "session/load";
        await this.#attachThreadStream(session, threadId, {
          replayHistory,
          skipInitialItems: !replayHistory,
        });
        const configOptions = await this.#getConfigOptionsFor(session);
        void this.#emitAvailableCommands(p.sessionId);
        return { configOptions };
      }

      case "session/fork": {
        const p = (params ?? {}) as {
          readonly sessionId?: string;
          readonly cwd?: string;
          readonly _meta?: unknown;
        };
        if (typeof p.sessionId !== "string" || p.sessionId.length === 0) {
          throw new JsonRpcError(JSONRPC_ERRORS.INVALID_PARAMS, "sessionId is required");
        }
        const sourceSession = this.#sessions.get(p.sessionId);
        if (
          (sourceSession && sourceSession.threadId === null) ||
          (!sourceSession && p.sessionId.startsWith("t3-new-"))
        ) {
          throw new JsonRpcError(
            JSONRPC_ERRORS.INVALID_REQUEST,
            "Cannot fork a session before a T3 thread has been created.",
          );
        }
        const sourceThreadId = (sourceSession?.threadId ?? p.sessionId) as ThreadId;
        const forkRunId = resolveForkRunId(sourceSession?.latestProjection, p._meta);
        const forked = await this.#backend.forkThread(
          sourceThreadId,
          forkRunId ? { runId: forkRunId } : undefined,
        );
        const forkedSession = this.#createEmptySession({
          sessionId: forked.threadId,
          threadId: forked.threadId,
          cwd: p.cwd || sourceSession?.cwd || process.cwd(),
          projectId: sourceSession?.projectId ?? null,
          workspaceMode: sourceSession?.workspaceMode ?? "root",
          modelSelection: sourceSession?.modelSelection ?? null,
          interactionMode: sourceSession?.interactionMode ?? "default",
          runtimeMode: sourceSession?.runtimeMode ?? "auto-accept-edits",
        });
        this.#sessions.set(forked.threadId, forkedSession);
        await this.#attachThreadStream(forkedSession, forked.threadId, { skipInitialItems: true });
        const configOptions = await this.#getConfigOptionsFor(forkedSession);
        void this.#emitAvailableCommands(forked.threadId);
        return { sessionId: forked.threadId, configOptions };
      }

      case "session/close": {
        const session = this.#requireSession(params);
        await this.#detachSession(session);
        this.#sessions.delete(session.sessionId);
        return {};
      }

      case "session/delete": {
        const p = (params ?? {}) as { readonly sessionId?: string };
        if (typeof p.sessionId !== "string" || p.sessionId.length === 0) {
          throw new JsonRpcError(JSONRPC_ERRORS.INVALID_PARAMS, "sessionId is required");
        }
        const session = this.#sessions.get(p.sessionId);
        if (session) {
          const tid = session.threadId;
          await this.#detachSession(session);
          this.#sessions.delete(p.sessionId);
          if (tid) {
            await this.#backend.archiveThread(tid);
          }
          return {};
        }
        if (p.sessionId.startsWith("t3-new-")) {
          return {};
        }
        await this.#backend.archiveThread(p.sessionId as ThreadId);
        return {};
      }

      case "session/set_mode": {
        const p = (params ?? {}) as { readonly sessionId?: string; readonly modeId?: string };
        return await this.#applyConfigOption(
          this.#requireSession(p),
          "mode",
          String(p.modeId ?? ""),
        );
      }

      case "session/set_config_option": {
        const p = (params ?? {}) as {
          readonly sessionId?: string;
          readonly configId?: string;
          readonly value?: string | boolean;
        };
        if (
          typeof p.configId !== "string" ||
          (typeof p.value !== "string" && typeof p.value !== "boolean")
        ) {
          throw new JsonRpcError(JSONRPC_ERRORS.INVALID_PARAMS, "configId and value are required");
        }
        return await this.#applyConfigOption(this.#requireSession(p), p.configId, p.value);
      }

      case "session/prompt":
        return await this.#handlePrompt(params);

      case "_session/steering":
        return await this.#handleSteering(params);

      default:
        throw new JsonRpcError(JSONRPC_ERRORS.METHOD_NOT_FOUND, `Method not found: ${method}`);
    }
  }

  async #applyConfigOption(
    session: AcpSessionState,
    configId: string,
    value: string | boolean,
  ): Promise<{ readonly configOptions: readonly AcpConfigOption[] }> {
    let rejected = false;
    try {
      if (configId === "model") {
        const decoded = typeof value === "string" ? decodeModelValue(value) : null;
        if (!decoded) {
          rejected = true;
        } else {
          if (session.threadId) {
            await this.#backend.setModelSelection(session.threadId, decoded);
          }
          session.modelSelection = decoded;
          this.#emitAuthStatus(decoded);
        }
      } else if (configId === "effort") {
        const cfg = await this.#backend.getServerConfig().catch(() => this.#backend.serverConfig);
        const ctrl = resolveEffortControl(cfg, session.modelSelection);
        if (!ctrl || !session.modelSelection || typeof value !== "string") {
          rejected = true;
        } else {
          const decodedChoiceId = decodeAcpEffortValue(value, ctrl.choices);
          const nextSel = applyEffortChoice(
            session.modelSelection,
            ctrl.descriptor,
            decodedChoiceId,
          );
          if (session.threadId) {
            await this.#backend.setModelSelection(session.threadId, nextSel);
          }
          session.modelSelection = nextSel;
        }
      } else if (configId.startsWith(EXTRA_MODEL_OPT_PREFIX)) {
        const optId = configId.slice(EXTRA_MODEL_OPT_PREFIX.length);
        const cfg = await this.#backend.getServerConfig().catch(() => this.#backend.serverConfig);
        const fastCtrl = resolveFastModeControl(cfg, session.modelSelection);
        if (!session.modelSelection) {
          rejected = true;
        } else if (fastCtrl && fastCtrl.descriptorId === optId) {
          const wantActive =
            typeof value === "boolean" ? value : value === "true" || value === "on";
          const nextSel =
            wantActive === fastCtrl.active
              ? session.modelSelection
              : applyFastModeToggle(session.modelSelection, fastCtrl);
          if (session.threadId) {
            await this.#backend.setModelSelection(session.threadId, nextSel);
          }
          session.modelSelection = nextSel;
        } else {
          const extra = resolveExtraModelOptions(cfg, session.modelSelection).find(
            (o) => o.id === optId,
          );
          if (!extra) {
            rejected = true;
          } else {
            const parsedVal: string | boolean =
              extra.kind === "boolean"
                ? typeof value === "boolean"
                  ? value
                  : value === "true" || value === "on"
                : String(value);
            const nextSel = applyModelOptionValue(session.modelSelection, optId, parsedVal);
            if (session.threadId) {
              await this.#backend.setModelSelection(session.threadId, nextSel);
            }
            session.modelSelection = nextSel;
          }
        }
      } else if (configId === "mode") {
        if (value !== "default" && value !== "plan") {
          rejected = true;
        } else {
          if (session.threadId) {
            await this.#backend.setInteractionMode(session.threadId, value);
          }
          session.interactionMode = value;
        }
      } else if (configId === "runtime") {
        const supported = resolveProviderCapabilities(
          this.#backend.serverConfig,
          session.modelSelection,
        ).supportedRuntimeModes;
        if (
          (value !== "approval-required" &&
            value !== "auto-accept-edits" &&
            value !== "auto" &&
            value !== "full-access") ||
          (supported.length > 0 && !supported.includes(value))
        ) {
          rejected = true;
        } else {
          if (session.threadId) {
            await this.#backend.setRuntimeMode(session.threadId, value);
          }
          session.runtimeMode = value;
        }
      } else if (configId === "project") {
        if (session.threadId !== null || typeof value !== "string") {
          rejected = true;
        } else {
          const snap = await this.#ensureShell();
          const target = snap.projects.find((pr) => pr.id === value);
          if (!target) {
            rejected = true;
          } else {
            session.projectId = target.id;
            session.cwd = target.workspaceRoot;
          }
        }
      } else if (configId === "workspace") {
        if (session.threadId !== null || (value !== "root" && value !== "worktree")) {
          rejected = true;
        } else {
          session.workspaceMode = value;
        }
      } else {
        rejected = true;
      }
    } catch {
      rejected = true;
    }

    session.lastConfigSig = configSignature(
      session.modelSelection,
      session.interactionMode,
      session.runtimeMode,
    );
    const configOptions = await this.#getConfigOptionsFor(session);
    if (rejected) {
      this.#sendSessionUpdate(session.sessionId, {
        sessionUpdate: "config_option_update",
        configOptions,
      });
    }
    return { configOptions };
  }

  async #handleLocalSlashCommand(
    session: AcpSessionState,
    text: string,
  ): Promise<{ readonly stopReason: string } | null> {
    if (text === "/plan" || text === "/default") {
      const nextMode: ProviderInteractionMode = text === "/plan" ? "plan" : "default";
      const res = await this.#applyConfigOption(session, "mode", nextMode);
      this.#sendSessionUpdate(session.sessionId, {
        sessionUpdate: "config_option_update",
        configOptions: res.configOptions,
      });
      return { stopReason: "end_turn" };
    }

    if (text === "/rename" || text.startsWith("/rename ")) {
      const nextTitle = text.slice("/rename".length).trim();
      if (!session.threadId || nextTitle.length === 0) {
        this.#sendSessionUpdate(session.sessionId, {
          sessionUpdate: "notice",
          severity: "warning",
          title: session.threadId
            ? "Usage: /rename <new title>"
            : "Start a thread before renaming.",
        });
        return { stopReason: "end_turn" };
      }
      await this.#backend.renameThread(session.threadId, nextTitle);
      session.lastTitle = nextTitle;
      this.#sendSessionUpdate(session.sessionId, {
        sessionUpdate: "session_info_update",
        title: nextTitle,
      });
      return { stopReason: "end_turn" };
    }

    if (text === "/settle" || text === "/unsettle" || text === "/pin") {
      if (!session.threadId) {
        this.#sendSessionUpdate(session.sessionId, {
          sessionUpdate: "notice",
          severity: "warning",
          title: "Send a prompt first to create a T3 thread.",
        });
        return { stopReason: "end_turn" };
      }
      if (text === "/settle") {
        await this.#backend.settleThread(session.threadId);
        this.#sendSessionUpdate(session.sessionId, {
          sessionUpdate: "notice",
          severity: "info",
          title: "Thread settled in T3 Code Inbox.",
        });
      } else if (text === "/unsettle") {
        await this.#backend.unsettleThread(session.threadId);
        this.#sendSessionUpdate(session.sessionId, {
          sessionUpdate: "notice",
          severity: "info",
          title: "Thread moved back to T3 Code Inbox.",
        });
      } else {
        await this.#backend.pinThread(session.threadId);
        this.#sendSessionUpdate(session.sessionId, {
          sessionUpdate: "notice",
          severity: "info",
          title: "Thread pinned in T3 Code Inbox.",
        });
      }
      return { stopReason: "end_turn" };
    }

    return null;
  }

  async #handlePrompt(params: unknown): Promise<Record<string, unknown>> {
    const session = this.#requireSession(params);
    const p = (params ?? {}) as { readonly prompt?: unknown };
    const { text, attachments } = extractPromptInput(p.prompt);
    if (text.length === 0 && attachments.length === 0) {
      return { stopReason: "end_turn" };
    }

    const slashResult = await this.#handleLocalSlashCommand(session, text);
    if (slashResult) return slashResult;

    if (session.activeTurn && !session.activeTurn.settled) {
      throw new JsonRpcError(
        JSONRPC_ERRORS.INVALID_REQUEST,
        "A turn is already in progress on this session (use _session/steering to steer).",
      );
    }

    if (session.launching) {
      throw new JsonRpcError(
        JSONRPC_ERRORS.INVALID_REQUEST,
        "Session is still starting its initial thread.",
      );
    }

    const priorRunIds = new Set<string>();

    let resolveTurn!: (result: Record<string, unknown>) => void;
    let rejectTurn!: (err: Error) => void;
    const turnPromise = new Promise<Record<string, unknown>>((resolve, reject) => {
      resolveTurn = resolve;
      rejectTurn = reject;
    });

    const turn: ActiveTurnState = {
      priorRunIds,
      observedRunId: null,
      cancelled: false,
      settled: false,
      resolve: resolveTurn,
      reject: rejectTurn,
    };
    session.activeTurn = turn;

    const settleCancelledIfIdle = () => {
      if (!turn.cancelled || turn.settled) return;
      const runs = session.latestProjection?.runs ?? [];
      const trackedRun =
        (turn.observedRunId ? runs.find((r) => r.id === turn.observedRunId) : undefined) ??
        runs.filter((r) => !turn.priorRunIds.has(r.id)).at(-1);
      if (!trackedRun || !isActiveRunStatus(trackedRun.status)) {
        turn.settled = true;
        if (session.activeTurn === turn) {
          session.activeTurn = null;
        }
        turn.resolve({ stopReason: "cancelled" });
      }
    };

    try {
      if (session.threadId === null) {
        session.launching = true;
        const [snap, cfg] = await Promise.all([
          this.#ensureShell(),
          this.#backend.getServerConfig().catch(() => this.#backend.serverConfig),
        ]);
        const project =
          (session.projectId ? snap.projects.find((pr) => pr.id === session.projectId) : null) ??
          matchProjectForCwd(snap.projects, session.cwd);
        if (!project) {
          throw new Error("No projects configured on the T3 Code server.");
        }
        const modelSel =
          session.modelSelection ??
          resolveDefaultModelSelection(extractAvailableModels(cfg), project.defaultModelSelection);
        if (!modelSel) {
          throw new Error("No enabled provider model available on the T3 Code server.");
        }

        const createdId = await this.#backend.launchThread({
          projectId: project.id,
          title: text.split("\n")[0]?.slice(0, 72) || "New thread",
          modelSelection: modelSel,
          runtimeMode: session.runtimeMode,
          interactionMode: session.interactionMode,
          workspaceMode: session.workspaceMode,
          initialPrompt: text,
          ...(attachments.length > 0 ? { attachments } : {}),
        });
        session.launching = false;

        if (turn.settled || this.#closed || !this.#sessions.has(session.sessionId)) {
          void this.#backend.stopThread(createdId).catch(() => {});
          return await turnPromise;
        }

        session.threadId = createdId;
        session.projectId = project.id;
        session.modelSelection = modelSel;

        if (turn.cancelled) {
          await this.#backend.stopThread(createdId).catch(() => {});
        }
        await this.#attachThreadStream(session, createdId, {
          replayHistory: false,
          skipInitialItems: false,
        });
        if (this.#closed || !this.#sessions.has(session.sessionId)) {
          if (session.threadSub) {
            await session.threadSub.close().catch(() => {});
            session.threadSub = null;
          }
          session.items.details.clear();
          return await turnPromise;
        }
        if (session.latestProjection) {
          this.#processProjectionUpdate(session, session.latestProjection);
        }
        settleCancelledIfIdle();
      } else {
        if (!session.threadSub) {
          await this.#attachThreadStream(session, session.threadId, { skipInitialItems: true });
        }
        if (turn.settled || this.#closed || !this.#sessions.has(session.sessionId)) {
          return await turnPromise;
        }
        const existingRuns = session.latestProjection?.runs ?? [];
        const activeExistingRun = [...existingRuns]
          .reverse()
          .find((r) => isActiveRunStatus(r.status));
        for (const r of existingRuns) {
          if (activeExistingRun && r.id === activeExistingRun.id) continue;
          turn.priorRunIds.add(r.id);
        }
        if (activeExistingRun) {
          turn.observedRunId = activeExistingRun.id;
        }
        await this.#backend.sendMessage(session.threadId, text, {
          dispatchMode: "auto",
          ...(attachments.length > 0 ? { attachments } : {}),
        });
        settleCancelledIfIdle();
      }
    } catch (err) {
      session.launching = false;
      if (!turn.settled) {
        turn.settled = true;
        session.activeTurn = null;
        rejectTurn(err instanceof Error ? err : new Error(String(err)));
      }
    }

    return await turnPromise;
  }

  async #handleSteering(params: unknown): Promise<{ readonly outcome: string }> {
    const session = this.#requireSession(params);
    if (!session.activeTurn || session.activeTurn.settled || !session.threadId) {
      return { outcome: "promptRequired" };
    }
    const p = (params ?? {}) as { readonly prompt?: unknown };
    const { text, attachments } = extractPromptInput(p.prompt);
    if (text.length === 0 && attachments.length === 0) {
      return { outcome: "failed" };
    }
    try {
      await this.#backend.sendMessage(session.threadId, text, {
        dispatchMode: "steer",
        ...(attachments.length > 0 ? { attachments } : {}),
      });
      return { outcome: "injected" };
    } catch {
      return { outcome: "failed" };
    }
  }

  async #handleNotification(method: string, params: unknown): Promise<void> {
    if (method === "session/cancel") {
      const sid =
        params && typeof params === "object"
          ? (params as { readonly sessionId?: unknown }).sessionId
          : undefined;
      if (typeof sid !== "string") return;

      const session = this.#sessions.get(sid);
      if (session) {
        const turn = session.activeTurn;
        if (turn) {
          turn.cancelled = true;
        }
        if (session.threadId) {
          await this.#backend.stopThread(session.threadId).catch(() => {});
        }
        if (turn && !turn.settled && !session.launching) {
          const runs = session.latestProjection?.runs ?? [];
          const trackedRun =
            (turn.observedRunId ? runs.find((r) => r.id === turn.observedRunId) : undefined) ??
            runs.filter((r) => !turn.priorRunIds.has(r.id)).at(-1);
          if (!trackedRun || !isActiveRunStatus(trackedRun.status)) {
            turn.settled = true;
            if (session.activeTurn === turn) {
              session.activeTurn = null;
            }
            turn.resolve({ stopReason: "cancelled" });
          }
        }
        return;
      }

      // Support cancelling a live subagent directly from Tern's `/agents` roster
      for (const parent of this.#sessions.values()) {
        const child = parent.subagents.get(sid);
        if (child && !child.settled) {
          await this.#backend.stopThread(child.childThreadId).catch(() => {});
          return;
        }
      }
    }
  }
}

/**
 * Runs `t3-tern acp` attached to `process.stdin` / `process.stdout` until EOF or signal.
 */
export async function runAcpStdioServer(backend: T3Backend): Promise<void> {
  const server = new T3AcpServer({ backend });
  await new Promise<void>((resolve) => {
    let finished = false;
    const shutdown = (drain: boolean) => {
      if (finished) return;
      finished = true;
      process.stdin.pause();
      const finish = () => void server.close().finally(resolve);
      if (drain) {
        void server.waitForIdle(2_000).finally(finish);
      } else {
        finish();
      }
    };
    process.stdin.on("data", (chunk) => {
      server.feed(typeof chunk === "string" ? chunk : new Uint8Array(chunk));
    });
    process.stdin.on("end", () => shutdown(true));
    process.stdin.on("error", () => shutdown(false));
    process.stdout.on("error", () => shutdown(false));
    process.on("SIGINT", () => shutdown(false));
    process.on("SIGTERM", () => shutdown(false));
    process.stdin.resume();
  });
}
