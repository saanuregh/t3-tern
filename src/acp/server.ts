/**
 * Zero-dependency ACP v1 server over stdio backed by `T3Backend` (`MuxT3Client` / `T3Client`).
 * Supports Tern 1.0.1's native Agent pane (`agents.custom` / `tern acp t3`), including
 * incremental streaming, `session/cancel`, `session/load|resume|list|fork|close|delete`,
 * `configOptions` (`model`, `thought_level`, `mode`, `runtime`, `project`, `workspace`),
 * `session/request_permission`, `_session/steering`, and `quota/status`.
 */

import type { T3Backend, T3SubscriptionHandle } from "../t3/backend.ts";
import {
  extractAvailableModels,
  isActiveRunStatus,
  resolveDefaultModelSelection,
} from "../t3/backend.ts";
import type {
  ModelSelection,
  OrchestrationProjectShell,
  OrchestrationV2ShellSnapshot,
  OrchestrationV2ThreadProjection,
  ProviderApprovalDecision,
  ProviderInteractionMode,
  RuntimeMode,
  RuntimeRequestId,
  ThreadId,
} from "../t3/contracts.ts";
import { applyEffortChoice, resolveEffortControl } from "../ui/composer/modelOptions.ts";
import {
  AcpJsonRpcConnection,
  JSONRPC_ERRORS,
  JsonRpcError,
  type AcpTransportWriter,
} from "./jsonrpc.ts";
import {
  buildConfigOptions,
  buildPermissionRequestParams,
  buildQuotaStatus,
  decodeModelValue,
  extractPromptInput,
  translateTurnItemToAcpUpdates,
  type AcpConfigOption,
  type TurnItemTrackingState,
} from "./translate.ts";

const AGENT_VERSION = "0.2.1";

interface ActiveTurnState {
  readonly priorRunIds: ReadonlySet<string>;
  observedRunId: string | null;
  cancelled: boolean;
  settled: boolean;
  readonly resolve: (result: { readonly stopReason: string }) => void;
  readonly reject: (err: Error) => void;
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
  readonly itemTracker: Map<string, TurnItemTrackingState>;
  readonly promptedApprovals: Set<string>;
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

export class T3AcpServer {
  readonly #backend: T3Backend;
  readonly #conn: AcpJsonRpcConnection;
  readonly #version: string;
  readonly #sessions = new Map<string, AcpSessionState>();
  #shellSnapshot: OrchestrationV2ShellSnapshot | null = null;
  #shellSub: T3SubscriptionHandle | null = null;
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

  async #emitAvailableCommands(sessionId: string): Promise<void> {
    this.#sendSessionUpdate(sessionId, {
      sessionUpdate: "available_commands_update",
      availableCommands: [
        { name: "plan", description: "Toggle Plan mode on/off" },
        { name: "default", description: "Switch back to Default interaction mode" },
      ],
    });
  }

  async #detachSession(session: AcpSessionState): Promise<void> {
    if (session.activeTurn && !session.activeTurn.settled) {
      session.activeTurn.settled = true;
      session.activeTurn.resolve({ stopReason: "cancelled" });
      session.activeTurn = null;
    }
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
        // Sync thread metadata back to session state
        session.modelSelection = proj.thread.modelSelection;
        session.interactionMode = proj.thread.interactionMode;
        session.runtimeMode = proj.thread.runtimeMode;
        session.projectId = proj.thread.projectId;

        if (!firstSnapshotSeen) {
          firstSnapshotSeen = true;
          clearTimeout(initialTimer);
          if (options?.skipInitialItems) {
            // Seed tracker with existing items so only new items stream on future prompts
            for (const row of proj.visibleTurnItems) {
              translateTurnItemToAcpUpdates(row.item, session.itemTracker);
            }
            resolveInitial(proj);
            return;
          }
          if (options?.replayHistory) {
            for (const row of proj.visibleTurnItems) {
              const updates = translateTurnItemToAcpUpdates(row.item, session.itemTracker, {
                includeUserMessages: true,
              });
              for (const u of updates) {
                this.#sendSessionUpdate(session.sessionId, u);
              }
            }
            resolveInitial(proj);
            return;
          }
          resolveInitial(proj);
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
          // Reconnecting notices are transient; only fail if connection closed fatally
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

  #processProjectionUpdate(session: AcpSessionState, proj: OrchestrationV2ThreadProjection): void {
    // 1. Stream incremental turn-item updates & bridge live approval requests
    for (const row of proj.visibleTurnItems) {
      const item = row.item;
      if (
        item.type === "approval_request" &&
        (item.status === "pending" || item.status === "waiting") &&
        item.requestId &&
        !session.promptedApprovals.has(item.requestId)
      ) {
        session.promptedApprovals.add(item.requestId);
        this.#bridgeApprovalRequest(session, item);
        continue;
      }

      const updates = translateTurnItemToAcpUpdates(item, session.itemTracker);
      for (const u of updates) {
        this.#sendSessionUpdate(session.sessionId, u);
      }
    }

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
      turn.resolve({ stopReason });
    }
  }

  #bridgeApprovalRequest(
    session: AcpSessionState,
    item: Extract<
      OrchestrationV2ThreadProjection["visibleTurnItems"][number]["item"],
      { readonly type: "approval_request" }
    >,
  ): void {
    const tid = session.threadId;
    const reqId = item.requestId as RuntimeRequestId | undefined;
    if (!tid || !reqId) return;

    const params = buildPermissionRequestParams(session.sessionId, item);
    void this.#conn
      .callClient<{
        readonly outcome?:
          | { readonly outcome: "selected"; readonly optionId?: string }
          | { readonly outcome: "cancelled" };
      }>("session/request_permission", params)
      .then((res) => {
        let decision: ProviderApprovalDecision = "decline";
        if (res?.outcome && res.outcome.outcome === "selected") {
          const opt = res.outcome.optionId;
          if (opt === "accept" || opt === "acceptForSession" || opt === "decline") {
            decision = opt;
          }
        }
        return this.#backend.respondApproval(tid, reqId, decision);
      })
      .catch(() => {
        void this.#backend.respondApproval(tid, reqId, "decline").catch(() => {});
      });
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
        return buildQuotaStatus(cfg);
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
        const session: AcpSessionState = {
          sessionId,
          threadId: null,
          cwd: p.cwd || project?.workspaceRoot || process.cwd(),
          projectId: project?.id ?? null,
          workspaceMode: "root",
          modelSelection: defaultModel,
          interactionMode: "default",
          runtimeMode: "auto-accept-edits",
          threadSub: null,
          latestProjection: null,
          itemTracker: new Map(),
          promptedApprovals: new Set(),
          activeTurn: null,
          launching: false,
        };
        this.#sessions.set(sessionId, session);
        const configOptions = await this.#getConfigOptionsFor(session);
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
        const session: AcpSessionState = {
          sessionId: p.sessionId,
          threadId,
          cwd: p.cwd || shellThread?.worktreePath || proj?.workspaceRoot || process.cwd(),
          projectId: shellThread?.projectId ?? proj?.id ?? null,
          workspaceMode: shellThread?.worktreePath ? "worktree" : "root",
          modelSelection: shellThread?.modelSelection ?? null,
          interactionMode: shellThread?.interactionMode ?? "default",
          runtimeMode: shellThread?.runtimeMode ?? "auto-accept-edits",
          threadSub: null,
          latestProjection: null,
          itemTracker: new Map(),
          promptedApprovals: new Set(),
          activeTurn: null,
          launching: false,
        };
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
        const p = (params ?? {}) as { readonly sessionId?: string; readonly cwd?: string };
        if (typeof p.sessionId !== "string" || p.sessionId.length === 0) {
          throw new JsonRpcError(JSONRPC_ERRORS.INVALID_PARAMS, "sessionId is required");
        }
        const sourceSession = this.#sessions.get(p.sessionId);
        const sourceThreadId = (sourceSession?.threadId ?? p.sessionId) as ThreadId;
        const forked = await this.#backend.forkThread(sourceThreadId);
        const forkedSession: AcpSessionState = {
          sessionId: forked.threadId,
          threadId: forked.threadId,
          cwd: p.cwd || sourceSession?.cwd || process.cwd(),
          projectId: sourceSession?.projectId ?? null,
          workspaceMode: sourceSession?.workspaceMode ?? "root",
          modelSelection: sourceSession?.modelSelection ?? null,
          interactionMode: sourceSession?.interactionMode ?? "default",
          runtimeMode: sourceSession?.runtimeMode ?? "auto-accept-edits",
          threadSub: null,
          latestProjection: null,
          itemTracker: new Map(),
          promptedApprovals: new Set(),
          activeTurn: null,
          launching: false,
        };
        this.#sessions.set(forked.threadId, forkedSession);
        await this.#attachThreadStream(forkedSession, forked.threadId, { skipInitialItems: true });
        const configOptions = await this.#getConfigOptionsFor(forkedSession);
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
        const tid = (session?.threadId ?? p.sessionId) as ThreadId;
        if (session) {
          await this.#detachSession(session);
          this.#sessions.delete(p.sessionId);
        }
        await this.#backend.archiveThread(tid);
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
          readonly value?: string;
        };
        if (typeof p.configId !== "string" || typeof p.value !== "string") {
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
    value: string,
  ): Promise<{ readonly configOptions: readonly AcpConfigOption[] }> {
    let rejected = false;
    try {
      if (configId === "model") {
        const decoded = decodeModelValue(value);
        if (!decoded) {
          rejected = true;
        } else {
          if (session.threadId) {
            await this.#backend.setModelSelection(session.threadId, decoded);
          }
          session.modelSelection = decoded;
        }
      } else if (configId === "effort") {
        const cfg = await this.#backend.getServerConfig().catch(() => this.#backend.serverConfig);
        const ctrl = resolveEffortControl(cfg, session.modelSelection);
        if (!ctrl || !session.modelSelection) {
          rejected = true;
        } else {
          const nextSel = applyEffortChoice(session.modelSelection, ctrl.descriptor, value);
          if (session.threadId) {
            await this.#backend.setModelSelection(session.threadId, nextSel);
          }
          session.modelSelection = nextSel;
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
        if (
          value !== "approval-required" &&
          value !== "auto-accept-edits" &&
          value !== "full-access"
        ) {
          rejected = true;
        } else {
          if (session.threadId) {
            await this.#backend.setRuntimeMode(session.threadId, value);
          }
          session.runtimeMode = value;
        }
      } else if (configId === "project") {
        if (session.threadId !== null) {
          // Project cannot be changed after the T3 thread is created; snap chip back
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

    const configOptions = await this.#getConfigOptionsFor(session);
    if (rejected) {
      // Snap back Tern's optimistic chip UI to authoritative values
      this.#sendSessionUpdate(session.sessionId, {
        sessionUpdate: "config_option_update",
        configOptions,
      });
    }
    return { configOptions };
  }

  async #handlePrompt(params: unknown): Promise<{ readonly stopReason: string }> {
    const session = this.#requireSession(params);
    const p = (params ?? {}) as { readonly prompt?: unknown };
    const { text, attachments } = extractPromptInput(p.prompt);
    if (text.length === 0 && attachments.length === 0) {
      return { stopReason: "end_turn" };
    }

    // Handle local slash mode shortcuts cleanly
    if (text === "/plan" || text === "/default") {
      const nextMode: ProviderInteractionMode = text === "/plan" ? "plan" : "default";
      const res = await this.#applyConfigOption(session, "mode", nextMode);
      this.#sendSessionUpdate(session.sessionId, {
        sessionUpdate: "config_option_update",
        configOptions: res.configOptions,
      });
      return { stopReason: "end_turn" };
    }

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

    const priorRunIds = new Set<string>(session.latestProjection?.runs.map((r) => r.id) ?? []);

    let resolveTurn!: (result: { readonly stopReason: string }) => void;
    let rejectTurn!: (err: Error) => void;
    const turnPromise = new Promise<{ readonly stopReason: string }>((resolve, reject) => {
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
        session.threadId = createdId;
        session.projectId = project.id;
        session.modelSelection = modelSel;
        session.launching = false;

        if (turn.cancelled) {
          void this.#backend.stopThread(createdId).catch(() => {});
        }
        await this.#attachThreadStream(session, createdId, {
          replayHistory: false,
          skipInitialItems: false,
        });
        // Re-check immediately in case the initial snapshot already contained the completed run
        if (session.latestProjection) {
          this.#processProjectionUpdate(session, session.latestProjection);
        }
      } else {
        if (!session.threadSub) {
          await this.#attachThreadStream(session, session.threadId, { skipInitialItems: true });
        }
        await this.#backend.sendMessage(session.threadId, text, {
          dispatchMode: "auto",
          ...(attachments.length > 0 ? { attachments } : {}),
        });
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
      if (!session) return;
      if (session.activeTurn) {
        session.activeTurn.cancelled = true;
      }
      if (session.threadId) {
        await this.#backend.stopThread(session.threadId).catch(() => {});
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
