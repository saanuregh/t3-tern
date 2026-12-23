import {
  chmodSync,
  closeSync,
  existsSync,
  openSync,
  readFileSync,
  statSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import type { Socket } from "bun";
import type {
  OrchestrationV2CommandOutputFrame,
  OrchestrationV2PromptSuggestion,
  OrchestrationV2ShellSnapshot,
  ScheduledTaskListResult,
  ThreadId,
  TurnItemId,
  WorkflowRunsSnapshot,
  WorktreeSetupSnapshot,
} from "../t3/contracts.ts";
import type { ThreadStreamState } from "../t3/reducers.ts";

import { type NavSelectionEvent, type T3SubscriptionHandle } from "../t3/backend.ts";
import {
  computeInboxSnapshot,
  computeNextSnoozeWakeDelayMs,
  type InboxSnapshot,
} from "../t3/inbox.ts";
import { T3Client } from "../t3/client.ts";
import {
  discoverT3Server,
  invalidateCachedLocalToken,
  isLoopbackUrl,
  type T3ServerEndpoint,
} from "../t3/discover.ts";
import { debugLog } from "./debugLog.ts";
import {
  computeMuxBuildStamp,
  createBufferedSocketWriter,
  createNdjsonLineReader,
  decodeNdjson,
  defaultMuxSocketPath,
  encodeNdjson,
  MUX_CALL_METHODS,
  MUX_PROTOCOL_VERSION,
  type BufferedWriter,
  type MuxClientRequest,
  type MuxServerMessage,
} from "./protocol.ts";

interface SharedThreadStream {
  latest: ThreadStreamState | null;
  sub: T3SubscriptionHandle;
  readonly listeners: Set<(state: ThreadStreamState) => void>;
  readonly errorListeners: Set<(err: string) => void>;
}

interface ReplayableCommandOutputSub {
  readonly threadId: ThreadId;
  readonly itemId: TurnItemId;
  sub: T3SubscriptionHandle;
  readonly onFrame: (frame: OrchestrationV2CommandOutputFrame) => void;
  readonly onError: (err: unknown) => void;
}

interface ReplayablePromptSuggestionSub {
  readonly threadId: ThreadId;
  sub: T3SubscriptionHandle;
  readonly onSuggestion: (suggestion: OrchestrationV2PromptSuggestion) => void;
  readonly onError: (err: unknown) => void;
}

interface ReplayableWorktreeSetupSub {
  readonly threadId: ThreadId;
  sub: T3SubscriptionHandle;
  readonly onSnapshot: (snapshot: WorktreeSetupSnapshot | null) => void;
  readonly onError: (err: unknown) => void;
}

interface UpstreamEntry {
  readonly key: string;
  endpoint: T3ServerEndpoint;
  client: T3Client;
  shellSnapshot: OrchestrationV2ShellSnapshot | null;
  workflowsSnapshot: WorkflowRunsSnapshot | null;
  scheduledTasksSnapshot: ScheduledTaskListResult | null;
  activeThreadId: string | null;
  shellSub: T3SubscriptionHandle;
  workflowsSub: T3SubscriptionHandle;
  scheduledTasksSub: T3SubscriptionHandle | null;
  disconnectUnsub: () => void;
  reconnecting: boolean;
  reconnectAttempt: number;
  reconnectTimer: ReturnType<typeof setTimeout> | null;
  snoozeWakeTimer: ReturnType<typeof setTimeout> | null;
  readonly shellListeners: Set<(snap: OrchestrationV2ShellSnapshot) => void>;
  readonly workflowListeners: Set<(snap: WorkflowRunsSnapshot) => void>;
  readonly scheduledTasksListeners: Set<(snap: ScheduledTaskListResult) => void>;
  readonly scheduledTasksErrorListeners: Set<(err: string) => void>;
  readonly statusListeners: Set<(summary: InboxSnapshot) => void>;
  readonly statusErrorListeners: Set<(err: string) => void>;
  readonly navListeners: Set<(ev: NavSelectionEvent) => void>;
  readonly threadStreams: Map<string, SharedThreadStream>;
  readonly commandOutputSubs: Map<string, ReplayableCommandOutputSub>;
  readonly promptSuggestionSubs: Map<string, ReplayablePromptSuggestionSub>;
  readonly worktreeSetupSubs: Map<string, ReplayableWorktreeSetupSub>;
}

interface ClientConnState {
  upstreamKey: string | null;
  readonly cleanups: Map<string, () => void>;
  readonly feed: (chunk: Uint8Array | string) => void;
  readonly writer: BufferedWriter;
}

export interface MuxServerOptions {
  readonly socketPath?: string;
  readonly idleExitMs?: number;
}

export interface MuxServerHandle {
  readonly socketPath: string;
  readonly stop: () => Promise<void>;
  readonly stopped: Promise<void>;
}

async function isUnixSocketLive(socketPath: string): Promise<boolean> {
  if (!existsSync(socketPath)) return false;
  return await new Promise<boolean>((resolve) => {
    let settled = false;
    const done = (val: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(val);
    };
    const timer = setTimeout(() => done(false), 300);
    Bun.connect({
      unix: socketPath,
      socket: {
        open(sock) {
          done(true);
          try {
            sock.end();
          } catch {
            // ignore
          }
        },
        data() {},
        error() {
          done(false);
        },
        close() {
          done(false);
        },
        connectError() {
          done(false);
        },
      },
    }).catch(() => done(false));
  });
}

function acquireStartupLock(lockPath: string): () => void {
  const tryCreate = (): number | null => {
    try {
      const fd = openSync(lockPath, "wx", 0o600);
      writeSync(fd, String(process.pid));
      return fd;
    } catch {
      return null;
    }
  };
  let fd = tryCreate();
  if (fd === null) {
    try {
      const ownerPid = Number(readFileSync(lockPath, "utf8").trim());
      let alive = false;
      if (Number.isInteger(ownerPid) && ownerPid > 0) {
        try {
          process.kill(ownerPid, 0);
          alive = true;
        } catch {
          alive = false;
        }
      }
      if (!alive) {
        unlinkSync(lockPath);
        fd = tryCreate();
      }
    } catch {
      // Another starter just finished or unlinked it
    }
  }
  if (fd === null) {
    throw new Error(`Another mux daemon is already starting (${lockPath})`);
  }
  return () => {
    try {
      closeSync(fd!);
    } catch {
      // ignore
    }
    try {
      unlinkSync(lockPath);
    } catch {
      // ignore
    }
  };
}

interface TriageUndoRecord {
  readonly upstreamKey: string;
  readonly threadId: ThreadId;
  readonly threadTitle: string;
  readonly method:
    | "settleThread"
    | "unsettleThread"
    | "snoozeThread"
    | "unsnoozeThread"
    | "pinThread"
    | "unpinThread"
    | "markThreadUnread";
  readonly prevSettled: boolean;
  readonly prevSnoozedUntil: string | null;
  readonly prevPinned: boolean;
  readonly label: string;
}

const TRIAGE_UNDO_METHODS = new Set<string>([
  "settleThread",
  "unsettleThread",
  "snoozeThread",
  "unsnoozeThread",
  "pinThread",
  "unpinThread",
  "markThreadUnread",
]);

function describeUndoAction(method: TriageUndoRecord["method"], title: string): string {
  switch (method) {
    case "settleThread":
      return `Undo settle “${title}”`;
    case "unsettleThread":
      return `Undo move to Inbox “${title}”`;
    case "snoozeThread":
      return `Undo snooze “${title}”`;
    case "unsnoozeThread":
      return `Undo unsnooze “${title}”`;
    case "pinThread":
      return `Undo pin “${title}”`;
    case "unpinThread":
      return `Undo unpin “${title}”`;
    case "markThreadUnread":
      return `Undo mark unread “${title}”`;
  }
}

const ALLOWED_CALL_METHODS = new Set<string>(MUX_CALL_METHODS);

function send(socket: Socket<ClientConnState>, msg: MuxServerMessage): void {
  socket.data.writer.write(encodeNdjson(msg));
}

export async function startMuxDaemon(options: MuxServerOptions = {}): Promise<MuxServerHandle> {
  const socketPath = options.socketPath ?? defaultMuxSocketPath();
  const idleExitMs = options.idleExitMs ?? 5 * 60_000;
  const releaseLock = acquireStartupLock(`${socketPath}.lock`);
  let ownedSocketIno: number | null = null;
  let resolveStopped!: () => void;
  const stoppedPromise = new Promise<void>((resolve) => {
    resolveStopped = resolve;
  });

  try {
    if (await isUnixSocketLive(socketPath)) {
      throw new Error(`Mux daemon already running on ${socketPath}`);
    }
    if (existsSync(socketPath)) {
      try {
        unlinkSync(socketPath);
      } catch {
        // Ignore unlink failure
      }
    }
  } catch (err) {
    releaseLock();
    throw err;
  }

  const upstreams = new Map<string, UpstreamEntry>();
  const pendingUpstreams = new Map<string, Promise<UpstreamEntry>>();
  const activeSockets = new Set<Socket<ClientConnState>>();
  let lastTriageRecord: TriageUndoRecord | null = null;
  let idleTimer: ReturnType<typeof setTimeout> | null = null;
  let stopped = false;

  const scheduleIdleExit = (): void => {
    if (idleExitMs <= 0 || stopped) return;
    if (idleTimer !== null) clearTimeout(idleTimer);
    if (activeSockets.size > 0) {
      idleTimer = null;
      return;
    }
    idleTimer = setTimeout(() => {
      if (activeSockets.size === 0) {
        void stop();
      }
    }, idleExitMs);
  };

  const armSnoozeWakeTimer = (entry: UpstreamEntry, summary: InboxSnapshot): void => {
    if (entry.snoozeWakeTimer !== null) {
      clearTimeout(entry.snoozeWakeTimer);
      entry.snoozeWakeTimer = null;
    }
    if (stopped || entry.statusListeners.size === 0) return;
    const delayMs = computeNextSnoozeWakeDelayMs(summary);
    if (delayMs === null) return;
    entry.snoozeWakeTimer = setTimeout(() => {
      entry.snoozeWakeTimer = null;
      if (!stopped && upstreams.has(entry.key)) {
        broadcastStatus(entry);
      }
    }, delayMs);
    if (typeof (entry.snoozeWakeTimer as { unref?: () => void }).unref === "function") {
      (entry.snoozeWakeTimer as { unref: () => void }).unref();
    }
  };

  const broadcastStatus = (entry: UpstreamEntry): void => {
    if (entry.statusListeners.size === 0) {
      if (entry.snoozeWakeTimer !== null) {
        clearTimeout(entry.snoozeWakeTimer);
        entry.snoozeWakeTimer = null;
      }
      return;
    }
    const summary = computeInboxSnapshot({
      descriptor: entry.client.descriptor,
      serverConfig: entry.client.serverConfig,
      serverUrl: entry.client.endpoint.httpBaseUrl,
      shell: entry.shellSnapshot,
      workflows: entry.workflowsSnapshot,
      activeThreadId: entry.activeThreadId,
      connectedChatPanes: entry.navListeners.size,
    });
    armSnoozeWakeTimer(entry, summary);
    for (const listener of entry.statusListeners) {
      listener(summary);
    }
  };

  const attachUpstreamSubscriptions = (entry: UpstreamEntry): void => {
    entry.shellSub = entry.client.subscribeShell({
      onSnapshot: (snap) => {
        entry.shellSnapshot = snap;
        for (const listener of entry.shellListeners) {
          listener(snap);
        }
        broadcastStatus(entry);
      },
    });
    entry.workflowsSub = entry.client.subscribeWorkflows({
      onSnapshot: (snap) => {
        entry.workflowsSnapshot = snap;
        for (const listener of entry.workflowListeners) {
          listener(snap);
        }
        broadcastStatus(entry);
      },
    });
    if (entry.scheduledTasksListeners.size > 0) {
      entry.scheduledTasksSub = entry.client.subscribeScheduledTasks({
        onSnapshot: (snap) => {
          entry.scheduledTasksSnapshot = snap;
          for (const listener of entry.scheduledTasksListeners) listener(snap);
        },
        onError: (err) => {
          const msg = err instanceof Error ? err.message : String(err);
          for (const listener of entry.scheduledTasksErrorListeners) listener(msg);
        },
      });
    }
    // Replay every active thread, commandOutput, and promptSuggestion subscription on the new socket
    for (const [threadId, shared] of entry.threadStreams.entries()) {
      shared.sub = entry.client.subscribeThread(threadId as ThreadId, {
        onState: (state) => {
          shared.latest = state;
          for (const fn of shared.listeners) fn(state);
        },
        onError: (err) => {
          const msg = err instanceof Error ? err.message : String(err);
          for (const fn of shared.errorListeners) fn(msg);
        },
      });
    }
    for (const holder of entry.commandOutputSubs.values()) {
      holder.sub = entry.client.subscribeCommandOutput(holder.threadId, holder.itemId, {
        onFrame: holder.onFrame,
        onError: holder.onError,
      });
    }
    for (const holder of entry.promptSuggestionSubs.values()) {
      holder.sub = entry.client.subscribePromptSuggestion(holder.threadId, {
        onSuggestion: holder.onSuggestion,
        onError: holder.onError,
      });
    }
    for (const holder of entry.worktreeSetupSubs.values()) {
      holder.sub = entry.client.subscribeWorktreeSetup(holder.threadId, {
        onSnapshot: holder.onSnapshot,
        onError: holder.onError,
      });
    }
    entry.disconnectUnsub = entry.client.onDisconnect(() => {
      scheduleUpstreamReconnect(entry);
    });
  };

  const scheduleUpstreamReconnect = (entry: UpstreamEntry): void => {
    if (stopped || entry.reconnecting || !upstreams.has(entry.key)) return;
    entry.reconnecting = true;
    const notifyRetry = (msg: string) => {
      for (const fn of entry.statusErrorListeners) fn(msg);
      for (const shared of entry.threadStreams.values()) {
        for (const fn of shared.errorListeners) fn(msg);
      }
    };
    notifyRetry(`Reconnecting to ${entry.client.descriptor.label}…`);

    const attemptReconnect = async (): Promise<void> => {
      if (stopped || !upstreams.has(entry.key)) {
        entry.reconnecting = false;
        return;
      }
      const delayMs = Math.min(30_000, 1_000 * 2 ** Math.min(entry.reconnectAttempt, 5));
      entry.reconnectAttempt += 1;
      entry.reconnectTimer = setTimeout(() => {
        entry.reconnectTimer = null;
        void (async () => {
          if (stopped || !upstreams.has(entry.key)) {
            entry.reconnecting = false;
            return;
          }
          try {
            let nextEndpoint = entry.endpoint;
            let nextClient: T3Client;
            try {
              nextClient = await T3Client.connect(nextEndpoint);
            } catch (err) {
              const msg = err instanceof Error ? err.message : String(err);
              if (
                isLoopbackUrl(nextEndpoint.httpBaseUrl) &&
                msg.includes("Bearer token was rejected")
              ) {
                invalidateCachedLocalToken(nextEndpoint.httpBaseUrl);
                nextEndpoint = await discoverT3Server({ label: "t3-tern" });
                nextClient = await T3Client.connect(nextEndpoint);
              } else {
                throw err;
              }
            }

            if (stopped || !upstreams.has(entry.key)) {
              await nextClient.close().catch(() => {});
              entry.reconnecting = false;
              return;
            }

            entry.endpoint = nextEndpoint;
            entry.client = nextClient;
            entry.reconnecting = false;
            entry.reconnectAttempt = 0;
            attachUpstreamSubscriptions(entry);
            broadcastStatus(entry);
          } catch {
            void attemptReconnect();
          }
        })();
      }, delayMs);
    };

    void attemptReconnect();
  };

  const getOrConnectUpstream = async (endpoint: T3ServerEndpoint): Promise<UpstreamEntry> => {
    const key = endpoint.httpBaseUrl;
    const existing = upstreams.get(key);
    if (existing) {
      // Keep the freshest bearer token if a caller re-authenticated
      existing.endpoint = endpoint;
      return existing;
    }

    const inflight = pendingUpstreams.get(key);
    if (inflight) return await inflight;

    const promise = (async () => {
      const client = await T3Client.connect(endpoint);
      if (stopped) {
        await client.close().catch(() => {});
        throw new Error("Mux daemon stopped");
      }
      const entry: UpstreamEntry = {
        key,
        endpoint,
        client,
        shellSnapshot: null,
        workflowsSnapshot: null,
        scheduledTasksSnapshot: null,
        activeThreadId: null,
        shellSub: { close: async () => {} },
        workflowsSub: { close: async () => {} },
        scheduledTasksSub: null,
        disconnectUnsub: () => {},
        reconnecting: false,
        reconnectAttempt: 0,
        reconnectTimer: null,
        snoozeWakeTimer: null,
        shellListeners: new Set(),
        workflowListeners: new Set(),
        scheduledTasksListeners: new Set(),
        scheduledTasksErrorListeners: new Set(),
        statusListeners: new Set(),
        statusErrorListeners: new Set(),
        navListeners: new Set(),
        threadStreams: new Map(),
        commandOutputSubs: new Map(),
        promptSuggestionSubs: new Map(),
        worktreeSetupSubs: new Map(),
      };

      upstreams.set(key, entry);
      attachUpstreamSubscriptions(entry);
      return entry;
    })();

    pendingUpstreams.set(key, promise);
    try {
      return await promise;
    } finally {
      pendingUpstreams.delete(key);
    }
  };

  const buildStamp = computeMuxBuildStamp();
  const handleRequest = async (
    socket: Socket<ClientConnState>,
    req: MuxClientRequest,
  ): Promise<void> => {
    try {
      if (req.op === "ping") {
        send(socket, {
          kind: "response",
          id: req.id,
          ok: true,
          result: {
            version: MUX_PROTOCOL_VERSION,
            buildStamp,
            pid: process.pid,
            socketPath,
            upstreams: upstreams.size,
            upstreamDetails: Array.from(upstreams.values()).map((u) => ({
              url: u.key,
              label: u.client.descriptor.label,
              reconnecting: u.reconnecting,
              threads: u.threadStreams.size,
            })),
            clients: activeSockets.size,
          },
        });
        return;
      }

      if (req.op === "shutdown") {
        debugLog("mux", "Shutdown requested via socket");
        send(socket, { kind: "response", id: req.id, ok: true, result: { stopping: true } });
        setTimeout(() => void stop(), 10);
        return;
      }

      if (req.op === "hello") {
        const entry = await getOrConnectUpstream({
          httpBaseUrl: req.httpBaseUrl,
          wsBaseUrl: req.wsBaseUrl,
          bearerToken: req.bearerToken,
          source: "flags",
        });
        socket.data.upstreamKey = entry.key;
        send(socket, {
          kind: "response",
          id: req.id,
          ok: true,
          result: {
            descriptor: entry.client.descriptor,
            serverConfig: entry.client.serverConfig,
          },
        });
        return;
      }

      const key = socket.data.upstreamKey;
      const entry = key ? upstreams.get(key) : undefined;
      if (!entry) {
        send(socket, {
          kind: "response",
          id: req.id,
          ok: false,
          error: "Not initialized. Send hello first.",
        });
        return;
      }

      if (req.op === "unsubscribe") {
        const cleanup = socket.data.cleanups.get(req.subId);
        if (cleanup) {
          cleanup();
          socket.data.cleanups.delete(req.subId);
        }
        send(socket, { kind: "response", id: req.id, ok: true, result: true });
        return;
      }

      if (req.op === "nav") {
        entry.activeThreadId = req.threadId;
        const navEvent: NavSelectionEvent = {
          threadId: req.threadId as ThreadId,
          ...(req.source ? { source: req.source } : {}),
          ts: Date.now(),
        };
        for (const listener of entry.navListeners) {
          listener(navEvent);
        }
        broadcastStatus(entry);
        send(socket, { kind: "response", id: req.id, ok: true, result: true });
        return;
      }

      if (req.op === "subscribe") {
        const prev = socket.data.cleanups.get(req.subId);
        if (prev) {
          prev();
          socket.data.cleanups.delete(req.subId);
        }

        if (req.kind === "shell") {
          const listener = (snap: OrchestrationV2ShellSnapshot) => {
            send(socket, { kind: "event", subId: req.subId, eventKind: "shell", data: snap });
          };
          entry.shellListeners.add(listener);
          socket.data.cleanups.set(req.subId, () => entry.shellListeners.delete(listener));
          send(socket, { kind: "response", id: req.id, ok: true, result: true });
          if (entry.shellSnapshot) {
            listener(entry.shellSnapshot);
          }
          return;
        }

        if (req.kind === "workflows") {
          const listener = (snap: WorkflowRunsSnapshot) => {
            send(socket, { kind: "event", subId: req.subId, eventKind: "workflows", data: snap });
          };
          entry.workflowListeners.add(listener);
          socket.data.cleanups.set(req.subId, () => entry.workflowListeners.delete(listener));
          send(socket, { kind: "response", id: req.id, ok: true, result: true });
          if (entry.workflowsSnapshot) {
            listener(entry.workflowsSnapshot);
          }
          return;
        }

        if (req.kind === "scheduledTasks") {
          const listener = (snap: ScheduledTaskListResult) => {
            send(socket, {
              kind: "event",
              subId: req.subId,
              eventKind: "scheduledTasks",
              data: snap,
            });
          };
          const errListener = (msg: string) => {
            send(socket, { kind: "event", subId: req.subId, eventKind: "error", data: msg });
          };
          if (!entry.scheduledTasksSub) {
            entry.scheduledTasksSub = entry.client.subscribeScheduledTasks({
              onSnapshot: (snap) => {
                entry.scheduledTasksSnapshot = snap;
                for (const fn of entry.scheduledTasksListeners) fn(snap);
              },
              onError: (err) => {
                const msg = err instanceof Error ? err.message : String(err);
                for (const fn of entry.scheduledTasksErrorListeners) fn(msg);
              },
            });
          }
          entry.scheduledTasksListeners.add(listener);
          entry.scheduledTasksErrorListeners.add(errListener);
          socket.data.cleanups.set(req.subId, () => {
            entry.scheduledTasksListeners.delete(listener);
            entry.scheduledTasksErrorListeners.delete(errListener);
            if (entry.scheduledTasksListeners.size === 0 && entry.scheduledTasksSub) {
              const sub = entry.scheduledTasksSub;
              entry.scheduledTasksSub = null;
              entry.scheduledTasksSnapshot = null;
              void sub.close().catch(() => {});
            }
          });
          send(socket, { kind: "response", id: req.id, ok: true, result: true });
          if (entry.scheduledTasksSnapshot) {
            listener(entry.scheduledTasksSnapshot);
          }
          return;
        }

        if (req.kind === "status") {
          const listener = (summary: InboxSnapshot) => {
            send(socket, { kind: "event", subId: req.subId, eventKind: "status", data: summary });
          };
          const errListener = (msg: string) => {
            send(socket, { kind: "event", subId: req.subId, eventKind: "error", data: msg });
          };
          entry.statusListeners.add(listener);
          entry.statusErrorListeners.add(errListener);
          socket.data.cleanups.set(req.subId, () => {
            entry.statusListeners.delete(listener);
            entry.statusErrorListeners.delete(errListener);
            if (entry.statusListeners.size === 0 && entry.snoozeWakeTimer !== null) {
              clearTimeout(entry.snoozeWakeTimer);
              entry.snoozeWakeTimer = null;
            }
          });
          send(socket, { kind: "response", id: req.id, ok: true, result: true });
          if (entry.reconnecting) {
            errListener(`Reconnecting to ${entry.client.descriptor.label}…`);
          } else {
            const initialSummary = computeInboxSnapshot({
              descriptor: entry.client.descriptor,
              serverConfig: entry.client.serverConfig,
              serverUrl: entry.client.endpoint.httpBaseUrl,
              shell: entry.shellSnapshot,
              workflows: entry.workflowsSnapshot,
              activeThreadId: entry.activeThreadId,
              connectedChatPanes: entry.navListeners.size,
            });
            armSnoozeWakeTimer(entry, initialSummary);
            listener(initialSummary);
          }
          return;
        }

        if (req.kind === "nav") {
          const listener = (ev: NavSelectionEvent) => {
            send(socket, { kind: "event", subId: req.subId, eventKind: "nav", data: ev });
          };
          entry.navListeners.add(listener);
          socket.data.cleanups.set(req.subId, () => {
            entry.navListeners.delete(listener);
            broadcastStatus(entry);
          });
          send(socket, { kind: "response", id: req.id, ok: true, result: true });
          broadcastStatus(entry);
          return;
        }

        if (req.kind === "thread") {
          if (!req.threadId) {
            send(socket, { kind: "response", id: req.id, ok: false, error: "threadId required" });
            return;
          }
          const threadId = req.threadId;
          let shared = entry.threadStreams.get(threadId);
          if (!shared) {
            const listeners = new Set<(state: ThreadStreamState) => void>();
            const errorListeners = new Set<(err: string) => void>();
            const holder = {
              latest: null as ThreadStreamState | null,
              listeners,
              errorListeners,
              sub: null as unknown as T3SubscriptionHandle,
            };
            holder.sub = entry.client.subscribeThread(threadId as ThreadId, {
              onState: (state) => {
                holder.latest = state;
                for (const fn of holder.listeners) fn(state);
              },
              onError: (err) => {
                const msg = err instanceof Error ? err.message : String(err);
                for (const fn of holder.errorListeners) fn(msg);
              },
            });
            shared = holder;
            entry.threadStreams.set(threadId, shared);
          }

          const stateListener = (state: ThreadStreamState) => {
            send(socket, { kind: "event", subId: req.subId, eventKind: "thread", data: state });
          };
          const errListener = (msg: string) => {
            send(socket, { kind: "event", subId: req.subId, eventKind: "error", data: msg });
          };
          shared.listeners.add(stateListener);
          shared.errorListeners.add(errListener);

          const sharedRef = shared;
          socket.data.cleanups.set(req.subId, () => {
            sharedRef.listeners.delete(stateListener);
            sharedRef.errorListeners.delete(errListener);
            if (sharedRef.listeners.size === 0) {
              entry.threadStreams.delete(threadId);
              void sharedRef.sub.close().catch(() => {});
            }
          });

          send(socket, { kind: "response", id: req.id, ok: true, result: true });
          if (shared.latest) {
            stateListener(shared.latest);
          }
          return;
        }

        if (req.kind === "commandOutput") {
          if (!req.threadId || !req.itemId) {
            send(socket, {
              kind: "response",
              id: req.id,
              ok: false,
              error: "threadId and itemId required",
            });
            return;
          }
          const subKey = `${req.subId}:${Math.random().toString(36).slice(2, 8)}`;
          const onFrame = (frame: OrchestrationV2CommandOutputFrame) => {
            send(socket, {
              kind: "event",
              subId: req.subId,
              eventKind: "commandOutput",
              data: frame,
            });
          };
          const onError = (err: unknown) => {
            send(socket, {
              kind: "event",
              subId: req.subId,
              eventKind: "error",
              data: err instanceof Error ? err.message : String(err),
            });
          };
          const holder: ReplayableCommandOutputSub = {
            threadId: req.threadId as ThreadId,
            itemId: req.itemId as TurnItemId,
            sub: entry.client.subscribeCommandOutput(
              req.threadId as ThreadId,
              req.itemId as TurnItemId,
              { onFrame, onError },
            ),
            onFrame,
            onError,
          };
          entry.commandOutputSubs.set(subKey, holder);
          socket.data.cleanups.set(req.subId, () => {
            entry.commandOutputSubs.delete(subKey);
            void holder.sub.close().catch(() => {});
          });
          send(socket, { kind: "response", id: req.id, ok: true, result: true });
          return;
        }

        if (req.kind === "promptSuggestion") {
          if (!req.threadId) {
            send(socket, { kind: "response", id: req.id, ok: false, error: "threadId required" });
            return;
          }
          const subKey = `${req.subId}:${Math.random().toString(36).slice(2, 8)}`;
          const onSuggestion = (suggestion: OrchestrationV2PromptSuggestion) => {
            send(socket, {
              kind: "event",
              subId: req.subId,
              eventKind: "promptSuggestion",
              data: suggestion,
            });
          };
          const onError = (err: unknown) => {
            send(socket, {
              kind: "event",
              subId: req.subId,
              eventKind: "error",
              data: err instanceof Error ? err.message : String(err),
            });
          };
          const holder: ReplayablePromptSuggestionSub = {
            threadId: req.threadId as ThreadId,
            sub: entry.client.subscribePromptSuggestion(req.threadId as ThreadId, {
              onSuggestion,
              onError,
            }),
            onSuggestion,
            onError,
          };
          entry.promptSuggestionSubs.set(subKey, holder);
          socket.data.cleanups.set(req.subId, () => {
            entry.promptSuggestionSubs.delete(subKey);
            void holder.sub.close().catch(() => {});
          });
          send(socket, { kind: "response", id: req.id, ok: true, result: true });
          return;
        }

        if (req.kind === "worktreeSetup") {
          if (!req.threadId) {
            send(socket, { kind: "response", id: req.id, ok: false, error: "threadId required" });
            return;
          }
          const subKey = `${req.subId}:${Math.random().toString(36).slice(2, 8)}`;
          const onSnapshot = (snapshot: WorktreeSetupSnapshot | null) => {
            send(socket, {
              kind: "event",
              subId: req.subId,
              eventKind: "worktreeSetup",
              data: snapshot,
            });
          };
          const onError = (err: unknown) => {
            send(socket, {
              kind: "event",
              subId: req.subId,
              eventKind: "error",
              data: err instanceof Error ? err.message : String(err),
            });
          };
          const holder: ReplayableWorktreeSetupSub = {
            threadId: req.threadId as ThreadId,
            sub: entry.client.subscribeWorktreeSetup(req.threadId as ThreadId, {
              onSnapshot,
              onError,
            }),
            onSnapshot,
            onError,
          };
          entry.worktreeSetupSubs.set(subKey, holder);
          socket.data.cleanups.set(req.subId, () => {
            entry.worktreeSetupSubs.delete(subKey);
            void holder.sub.close().catch(() => {});
          });
          send(socket, { kind: "response", id: req.id, ok: true, result: true });
          return;
        }
      }

      if (req.op === "call") {
        if (req.method === "getLastTriageUndo") {
          send(socket, {
            kind: "response",
            id: req.id,
            ok: true,
            result: lastTriageRecord
              ? {
                  available: true,
                  label: lastTriageRecord.label,
                  threadId: lastTriageRecord.threadId,
                  threadTitle: lastTriageRecord.threadTitle,
                }
              : { available: false },
          });
          return;
        }
        if (req.method === "undoLastTriage") {
          const rec = lastTriageRecord;
          if (!rec) {
            send(socket, { kind: "response", id: req.id, ok: true, result: { undone: false } });
            return;
          }
          const targetEntry = upstreams.get(rec.upstreamKey);
          if (!targetEntry) {
            lastTriageRecord = null;
            send(socket, { kind: "response", id: req.id, ok: true, result: { undone: false } });
            return;
          }
          lastTriageRecord = null;
          switch (rec.method) {
            case "settleThread":
              await targetEntry.client.unsettleThread(rec.threadId);
              break;
            case "unsettleThread":
              await targetEntry.client.settleThread(rec.threadId);
              break;
            case "snoozeThread":
              if (rec.prevSnoozedUntil) {
                await targetEntry.client.snoozeThread(rec.threadId, rec.prevSnoozedUntil);
              } else {
                await targetEntry.client.unsnoozeThread(rec.threadId);
              }
              break;
            case "unsnoozeThread":
              if (rec.prevSnoozedUntil) {
                await targetEntry.client.snoozeThread(rec.threadId, rec.prevSnoozedUntil);
              }
              break;
            case "pinThread":
              await targetEntry.client.unpinThread(rec.threadId);
              break;
            case "unpinThread":
              await targetEntry.client.pinThread(rec.threadId);
              break;
            case "markThreadUnread":
              await targetEntry.client.visitThread(rec.threadId, { opened: true });
              break;
          }
          send(socket, {
            kind: "response",
            id: req.id,
            ok: true,
            result: {
              undone: true,
              label: rec.label,
              threadId: rec.threadId,
              threadTitle: rec.threadTitle,
            },
          });
          return;
        }
        if (!ALLOWED_CALL_METHODS.has(req.method)) {
          send(socket, {
            kind: "response",
            id: req.id,
            ok: false,
            error: `Unsupported RPC method: ${req.method}`,
          });
          return;
        }
        const fn = (
          entry.client as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>
        )[req.method];
        if (typeof fn !== "function") {
          send(socket, {
            kind: "response",
            id: req.id,
            ok: false,
            error: `Missing method: ${req.method}`,
          });
          return;
        }
        let pendingUndo: TriageUndoRecord | null = null;
        if (TRIAGE_UNDO_METHODS.has(req.method) && typeof req.args[0] === "string") {
          const tid = req.args[0] as ThreadId;
          const prev = entry.shellSnapshot?.threads.find((t) => t.id === tid);
          const title = prev?.title ?? tid;
          const method = req.method as TriageUndoRecord["method"];
          pendingUndo = {
            upstreamKey: entry.key,
            threadId: tid,
            threadTitle: title,
            method,
            prevSettled: prev
              ? prev.settledOverride === "settled" || prev.settledAt !== null
              : false,
            prevSnoozedUntil: prev?.snoozedUntil ?? null,
            prevPinned: Boolean(prev?.pinnedAt),
            label: describeUndoAction(method, title),
          };
        }
        const result = await fn.apply(entry.client, [...req.args]);
        if (pendingUndo) {
          lastTriageRecord = pendingUndo;
        }
        send(socket, { kind: "response", id: req.id, ok: true, result: result ?? null });
        return;
      }
    } catch (error) {
      send(socket, {
        kind: "response",
        id: req.id,
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  };

  let listener: ReturnType<typeof Bun.listen<ClientConnState>>;
  try {
    listener = Bun.listen<ClientConnState>({
      unix: socketPath,
      socket: {
        open(socket) {
          const cleanups = new Map<string, () => void>();
          socket.data = {
            upstreamKey: null,
            cleanups,
            writer: createBufferedSocketWriter(socket),
            feed: createNdjsonLineReader((line) => {
              let parsed: MuxClientRequest;
              try {
                parsed = decodeNdjson<MuxClientRequest>(line);
              } catch {
                return;
              }
              void handleRequest(socket, parsed);
            }),
          };
          activeSockets.add(socket);
          if (idleTimer !== null) {
            clearTimeout(idleTimer);
            idleTimer = null;
          }
        },
        data(socket, data) {
          socket.data.feed(data);
        },
        drain(socket) {
          socket.data.writer.flush();
        },
        close(socket) {
          for (const cleanup of socket.data.cleanups.values()) {
            cleanup();
          }
          socket.data.cleanups.clear();
          activeSockets.delete(socket);
          scheduleIdleExit();
        },
        error(socket) {
          for (const cleanup of socket.data.cleanups.values()) {
            cleanup();
          }
          socket.data.cleanups.clear();
          activeSockets.delete(socket);
          scheduleIdleExit();
        },
      },
    });
    try {
      chmodSync(socketPath, 0o600);
      ownedSocketIno = statSync(socketPath).ino;
    } catch {
      // Best-effort permission hardening & inode capture
    }
  } finally {
    releaseLock();
  }

  const stop = async (): Promise<void> => {
    if (stopped) return;
    stopped = true;
    if (idleTimer !== null) {
      clearTimeout(idleTimer);
      idleTimer = null;
    }
    let socketReplaced = false;
    if (ownedSocketIno !== null && existsSync(socketPath)) {
      try {
        socketReplaced = statSync(socketPath).ino !== ownedSocketIno;
      } catch {
        socketReplaced = false;
      }
    }
    // Bun's listener.stop() unconditionally unlinks the Unix socket path by name;
    // if another daemon now owns a different inode at socketPath, only unref() so
    // we never delete the live replacement socket.
    if (socketReplaced) {
      listener.unref();
    } else {
      listener.stop(true);
    }
    for (const sock of activeSockets) {
      try {
        sock.end();
      } catch {
        // Ignore close errors
      }
    }
    activeSockets.clear();
    for (const entry of upstreams.values()) {
      entry.disconnectUnsub();
      if (entry.reconnectTimer !== null) {
        clearTimeout(entry.reconnectTimer);
        entry.reconnectTimer = null;
      }
      if (entry.snoozeWakeTimer !== null) {
        clearTimeout(entry.snoozeWakeTimer);
        entry.snoozeWakeTimer = null;
      }
      for (const stream of entry.threadStreams.values()) {
        await stream.sub.close().catch(() => {});
      }
      for (const holder of entry.commandOutputSubs.values()) {
        await holder.sub.close().catch(() => {});
      }
      for (const holder of entry.promptSuggestionSubs.values()) {
        await holder.sub.close().catch(() => {});
      }
      for (const holder of entry.worktreeSetupSubs.values()) {
        await holder.sub.close().catch(() => {});
      }
      entry.commandOutputSubs.clear();
      entry.promptSuggestionSubs.clear();
      entry.worktreeSetupSubs.clear();
      await entry.shellSub.close().catch(() => {});
      await entry.workflowsSub.close().catch(() => {});
      if (entry.scheduledTasksSub) {
        await entry.scheduledTasksSub.close().catch(() => {});
        entry.scheduledTasksSub = null;
      }
      await entry.client.close().catch(() => {});
    }
    upstreams.clear();
    if (existsSync(socketPath)) {
      try {
        const curIno = statSync(socketPath).ino;
        if (ownedSocketIno === null || curIno === ownedSocketIno) {
          unlinkSync(socketPath);
        }
      } catch {
        // Ignore unlink errors
      }
    }
    resolveStopped();
  };

  scheduleIdleExit();

  return { socketPath, stop, stopped: stoppedPromise };
}
