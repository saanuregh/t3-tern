import { statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Socket } from "bun";
import type {
  ExecutionEnvironmentDescriptor,
  OrchestrationV2CommandOutputFrame,
  OrchestrationV2PromptSuggestion,
  OrchestrationV2ShellSnapshot,
  ScheduledTaskListResult,
  ServerConfig,
  ThreadId,
  TurnItemId,
  WorkflowRunsSnapshot,
  WorktreeSetupSnapshot,
} from "../t3/contracts.ts";
import type { ThreadStreamState } from "../t3/reducers.ts";

import type { NavSelectionEvent, T3Backend, T3SubscriptionHandle } from "../t3/backend.ts";
import type { InboxSnapshot } from "../t3/inbox.ts";
import { T3Client } from "../t3/client.ts";
import {
  discoverT3Server,
  invalidateCachedLocalToken,
  isLoopbackUrl,
  issueLocalBearerToken,
  writeCachedLocalToken,
  type T3ServerEndpoint,
} from "../t3/discover.ts";
import { debugLog } from "./debugLog.ts";
import {
  computeMuxBuildStamp,
  createBufferedSocketWriter,
  createNdjsonLineReader,
  decodeNdjson,
  defaultMuxSocketPath,
  detectAotProgramFileFromCmdline,
  encodeNdjson,
  MUX_CALL_METHODS,
  MUX_PROTOCOL_VERSION,
  type BufferedWriter,
  type MuxClientRequest,
  type MuxServerMessage,
} from "./protocol.ts";

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
type MuxClientPayload = DistributiveOmit<MuxClientRequest, "id">;
type MuxSubKind =
  | "shell"
  | "thread"
  | "workflows"
  | "scheduledTasks"
  | "status"
  | "nav"
  | "commandOutput"
  | "promptSuggestion"
  | "worktreeSetup";

const DEFAULT_MUX_REQUEST_TIMEOUT_MS = 30_000;
const MUX_HELLO_TIMEOUT_MS = 10_000;

interface PendingRequest {
  readonly resolve: (value: unknown) => void;
  readonly reject: (error: Error) => void;
  readonly timer?: ReturnType<typeof setTimeout>;
}

interface SubHandlers {
  readonly onData: (eventKind: string, data: unknown) => void;
  readonly onError?: (error: unknown) => void;
}

interface TrackedMuxSub {
  readonly kind: MuxSubKind;
  readonly threadId?: string;
  readonly itemId?: string;
  readonly handlers: SubHandlers;
}

function assertSafeMuxSocket(socketPath: string): void {
  const st = statSync(socketPath);
  if (process.platform !== "win32" && typeof process.getuid === "function") {
    const uid = process.getuid();
    if (st.uid !== uid) {
      throw new Error(
        `Refusing to connect to mux socket ${socketPath} owned by uid ${st.uid} (expected ${uid}).`,
      );
    }
    if ((st.mode & 0o077) !== 0) {
      throw new Error(
        `Refusing to connect to mux socket ${socketPath} with insecure permissions 0o${(st.mode & 0o777).toString(8)}.`,
      );
    }
  }
}

function isAuthRejectionError(err: unknown): boolean {
  const status = (err as { status?: number } | null | undefined)?.status;
  if (status === 401 || status === 403) return true;
  const msg = err instanceof Error ? err.message : String(err);
  return msg.includes("Bearer token was rejected") || /\b401\b/.test(msg) || /\b403\b/.test(msg);
}

interface OpenedMuxSocket {
  readonly socket: Socket<undefined>;
  readonly writer: BufferedWriter;
  readonly descriptor: ExecutionEnvironmentDescriptor;
  readonly serverConfig: ServerConfig;
  readonly getClosedError: () => Error | null;
  readonly isClosed: () => boolean;
}

async function openMuxSocket(input: {
  readonly endpoint: T3ServerEndpoint;
  readonly socketPath: string;
  readonly onMessage: (msg: MuxServerMessage) => void;
  readonly onClose: (err: Error, sock: Socket<undefined>) => void;
  readonly helloId: number;
}): Promise<OpenedMuxSocket> {
  assertSafeMuxSocket(input.socketPath);

  let writerRef: BufferedWriter | null = null;
  let socketRef: Socket<undefined> | null = null;
  let handshaked = false;
  let closeNotified = false;
  const closeState: { err: Error | null } = { err: null };
  let helloResolve:
    | ((v: {
        readonly descriptor: ExecutionEnvironmentDescriptor;
        readonly serverConfig: ServerConfig;
      }) => void)
    | null = null;
  let helloReject: ((err: Error) => void) | null = null;

  const notifyClose = (err: Error) => {
    if (closeNotified) return;
    closeNotified = true;
    closeState.err = err;
    if (!handshaked) {
      helloReject?.(err);
      helloResolve = null;
      helloReject = null;
    } else if (socketRef) {
      input.onClose(err, socketRef);
    }
  };

  const feed = createNdjsonLineReader((line) => {
    let msg: MuxServerMessage;
    try {
      msg = decodeNdjson<MuxServerMessage>(line);
    } catch {
      return;
    }
    if (!handshaked && msg.kind === "response" && msg.id === input.helloId) {
      if (msg.ok) {
        handshaked = true;
        helloResolve?.(msg.result as never);
      } else {
        helloReject?.(new Error(msg.error));
        try {
          socketRef?.end();
        } catch {
          // ignore
        }
      }
      helloResolve = null;
      helloReject = null;
      return;
    }
    input.onMessage(msg);
  });

  const socket = await Bun.connect({
    unix: input.socketPath,
    socket: {
      data(_sock, data) {
        feed(data);
      },
      drain() {
        writerRef?.flush();
      },
      close() {
        notifyClose(new Error("Mux daemon connection closed."));
      },
      error(_sock, err) {
        notifyClose(err instanceof Error ? err : new Error(String(err)));
      },
    },
  });
  const writer = createBufferedSocketWriter(socket);
  writerRef = writer;
  socketRef = socket;

  if (closeState.err) {
    throw closeState.err;
  }

  const helloResult = await new Promise<{
    readonly descriptor: ExecutionEnvironmentDescriptor;
    readonly serverConfig: ServerConfig;
  }>((resolve, reject) => {
    if (closeState.err) {
      reject(closeState.err);
      return;
    }
    const timer = setTimeout(() => {
      if (handshaked) return;
      const err = new Error(`Timed out after ${MUX_HELLO_TIMEOUT_MS}ms waiting for mux hello.`);
      helloResolve = null;
      helloReject = null;
      try {
        socket.end();
      } catch {
        // ignore
      }
      reject(err);
    }, MUX_HELLO_TIMEOUT_MS);
    if (typeof (timer as { unref?: () => void }).unref === "function") {
      (timer as { unref: () => void }).unref();
    }
    helloResolve = (val) => {
      clearTimeout(timer);
      resolve(val);
    };
    helloReject = (err) => {
      clearTimeout(timer);
      reject(err);
    };
    writer.write(
      encodeNdjson({
        id: input.helloId,
        op: "hello",
        httpBaseUrl: input.endpoint.httpBaseUrl,
        wsBaseUrl: input.endpoint.wsBaseUrl,
        bearerToken: input.endpoint.bearerToken,
      }),
    );
  });

  return {
    socket,
    writer,
    descriptor: helloResult.descriptor,
    serverConfig: helloResult.serverConfig,
    getClosedError: () => closeState.err,
    isClosed: () => closeState.err !== null,
  };
}

class MuxT3ClientImpl {
  readonly descriptor: ExecutionEnvironmentDescriptor;
  readonly serverConfig: ServerConfig;
  endpoint: T3ServerEndpoint;
  readonly viaMux = true;

  readonly #socketPath: string;
  #socket: Socket<undefined> | null;
  #writer: BufferedWriter | null;
  readonly #pending = new Map<number, PendingRequest>();
  readonly #subs = new Map<string, TrackedMuxSub>();
  #nextId = 2;
  #nextSub = 1;
  #closed = false;
  #reconnecting = false;
  #reconnectAttempt = 0;
  #reconnectTimer: ReturnType<typeof setTimeout> | null = null;

  private constructor(input: {
    readonly socketPath: string;
    readonly socket: Socket<undefined>;
    readonly writer: BufferedWriter;
    readonly descriptor: ExecutionEnvironmentDescriptor;
    readonly serverConfig: ServerConfig;
    readonly endpoint: T3ServerEndpoint;
  }) {
    this.#socketPath = input.socketPath;
    this.#socket = input.socket;
    this.#writer = input.writer;
    this.descriptor = input.descriptor;
    this.serverConfig = input.serverConfig;
    this.endpoint = input.endpoint;
    for (const method of MUX_CALL_METHODS) {
      (this as unknown as Record<string, unknown>)[method] = (...args: unknown[]) =>
        this.#call(method, ...args);
    }
  }

  static async connect(
    endpoint: T3ServerEndpoint,
    socketPath = defaultMuxSocketPath(),
  ): Promise<MuxT3Client> {
    let clientRef: MuxT3ClientImpl | null = null;
    const opened = await openMuxSocket({
      endpoint,
      socketPath,
      helloId: 1,
      onMessage: (msg) => {
        if (clientRef) clientRef.#onMessage(msg);
      },
      onClose: (err, sock) => {
        if (clientRef) clientRef.#onSocketDisconnect(err, sock);
      },
    });
    const earlyCloseErr = opened.getClosedError();
    if (earlyCloseErr) {
      throw earlyCloseErr;
    }
    const client = new MuxT3ClientImpl({
      socketPath,
      socket: opened.socket,
      writer: opened.writer,
      descriptor: opened.descriptor,
      serverConfig: opened.serverConfig,
      endpoint,
    });
    clientRef = client;
    return client as unknown as MuxT3Client;
  }

  #onMessage(msg: MuxServerMessage): void {
    if (msg.kind === "response") {
      const entry = this.#pending.get(msg.id);
      if (!entry) return;
      this.#pending.delete(msg.id);
      if (entry.timer !== undefined) clearTimeout(entry.timer);
      if (msg.ok) entry.resolve(msg.result);
      else entry.reject(new Error(msg.error));
      return;
    }
    if (msg.kind === "event") {
      const sub = this.#subs.get(msg.subId);
      if (!sub) return;
      if (msg.eventKind === "error") {
        sub.handlers.onError?.(new Error(String(msg.data)));
      } else {
        try {
          sub.handlers.onData(msg.eventKind, msg.data);
        } catch (err) {
          sub.handlers.onError?.(err);
        }
      }
    }
  }

  #rejectAllPending(err: Error): void {
    for (const entry of this.#pending.values()) {
      if (entry.timer !== undefined) clearTimeout(entry.timer);
      entry.reject(err);
    }
    this.#pending.clear();
  }

  #onSocketDisconnect(err: Error, sock: Socket<undefined>): void {
    if (this.#socket !== sock) return;
    this.#socket = null;
    this.#writer = null;
    this.#rejectAllPending(err);
    if (this.#closed) return;
    const notice = new Error(`Reconnecting to ${this.descriptor.label}…`);
    for (const sub of this.#subs.values()) {
      sub.handlers.onError?.(notice);
    }
    this.#scheduleReconnect();
  }

  #scheduleReconnect(): void {
    if (this.#closed || this.#reconnecting) return;
    this.#reconnecting = true;

    const attempt = (): void => {
      if (this.#closed) {
        this.#reconnecting = false;
        return;
      }
      const delayMs = Math.min(5_000, 350 * 2 ** Math.min(this.#reconnectAttempt, 4));
      this.#reconnectAttempt += 1;
      this.#reconnectTimer = setTimeout(() => {
        this.#reconnectTimer = null;
        void (async () => {
          if (this.#closed) {
            this.#reconnecting = false;
            return;
          }
          try {
            const openOnce = () =>
              openMuxSocket({
                endpoint: this.endpoint,
                socketPath: this.#socketPath,
                helloId: this.#nextId++,
                onMessage: (msg) => this.#onMessage(msg),
                onClose: (err, sock) => this.#onSocketDisconnect(err, sock),
              });
            const refreshLocalToken = async () => {
              invalidateCachedLocalToken(this.endpoint.httpBaseUrl);
              this.endpoint = await discoverT3Server({
                url: this.endpoint.httpBaseUrl,
                label: "t3-tern",
                forceRefreshToken: true,
              });
            };
            let opened: OpenedMuxSocket;
            try {
              opened = await openOnce();
            } catch (firstErr) {
              if (isLoopbackUrl(this.endpoint.httpBaseUrl) && isAuthRejectionError(firstErr)) {
                await refreshLocalToken();
                opened = await openOnce();
              } else {
                if (this.#socketPath === defaultMuxSocketPath()) {
                  await ensureMuxDaemonRunning(this.#socketPath);
                }
                try {
                  opened = await openOnce();
                } catch (secondErr) {
                  if (isLoopbackUrl(this.endpoint.httpBaseUrl) && isAuthRejectionError(secondErr)) {
                    await refreshLocalToken();
                    opened = await openOnce();
                  } else {
                    throw secondErr;
                  }
                }
              }
            }
            if (this.#closed) {
              try {
                opened.socket.end();
              } catch {
                // ignore
              }
              this.#reconnecting = false;
              return;
            }
            const earlyCloseErr = opened.getClosedError();
            if (earlyCloseErr) {
              throw earlyCloseErr;
            }
            this.#socket = opened.socket;
            this.#writer = opened.writer;
            this.#reconnecting = false;
            this.#reconnectAttempt = 0;

            for (const [subId, sub] of this.#subs.entries()) {
              void this.#request({
                op: "subscribe",
                subId,
                kind: sub.kind,
                ...(sub.threadId ? { threadId: sub.threadId } : {}),
                ...(sub.itemId ? { itemId: sub.itemId } : {}),
              }).catch((subErr) => {
                sub.handlers.onError?.(subErr);
              });
            }
          } catch (err) {
            debugLog("mux-client", "reconnect attempt failed", err);
            attempt();
          }
        })();
      }, delayMs);
      if (typeof (this.#reconnectTimer as { unref?: () => void }).unref === "function") {
        (this.#reconnectTimer as { unref: () => void }).unref();
      }
    };

    attempt();
  }

  #request(
    payload: MuxClientPayload,
    timeoutMs = DEFAULT_MUX_REQUEST_TIMEOUT_MS,
  ): Promise<unknown> {
    if (this.#closed) {
      return Promise.reject(new Error("Mux client is closed."));
    }
    if (!this.#writer) {
      return Promise.reject(
        new Error(`Reconnecting to ${this.descriptor.label} — please retry in a moment.`),
      );
    }
    const id = this.#nextId++;
    return new Promise((resolve, reject) => {
      const timer =
        timeoutMs > 0
          ? setTimeout(() => {
              const entry = this.#pending.get(id);
              if (!entry) return;
              this.#pending.delete(id);
              reject(new Error(`Mux request "${payload.op}" timed out after ${timeoutMs}ms`));
            }, timeoutMs)
          : undefined;
      if (timer && typeof (timer as { unref?: () => void }).unref === "function") {
        (timer as { unref: () => void }).unref();
      }
      this.#pending.set(id, { resolve, reject, timer });
      this.#writer!.write(encodeNdjson({ ...payload, id } as MuxClientRequest));
    });
  }

  #call<T>(method: string, ...args: unknown[]): Promise<T> {
    return this.#request({ op: "call", method, args }) as Promise<T>;
  }

  #subscribe(
    kind: MuxSubKind,
    handlers: SubHandlers,
    threadId?: string,
    itemId?: string,
  ): T3SubscriptionHandle {
    const subId = `sub_${this.#nextSub++}`;
    this.#subs.set(subId, { kind, threadId, itemId, handlers });
    if (this.#writer) {
      void this.#request({
        op: "subscribe",
        subId,
        kind,
        ...(threadId ? { threadId } : {}),
        ...(itemId ? { itemId } : {}),
      }).catch((err) => {
        handlers.onError?.(err);
      });
    } else {
      handlers.onError?.(new Error(`Reconnecting to ${this.descriptor.label}…`));
    }

    return {
      close: async () => {
        this.#subs.delete(subId);
        if (!this.#closed && this.#writer) {
          await this.#request({ op: "unsubscribe", subId }, 1_000).catch(() => {});
        }
      },
    };
  }

  #sub<T>(
    kind: MuxSubKind,
    onData: (data: T) => void,
    onError?: (error: unknown) => void,
    threadId?: string,
    itemId?: string,
  ): T3SubscriptionHandle {
    return this.#subscribe(
      kind,
      { onData: (_kind, data) => onData(data as T), onError },
      threadId,
      itemId,
    );
  }

  subscribeShell(h: {
    readonly onSnapshot: (s: OrchestrationV2ShellSnapshot) => void;
    readonly onError?: (e: unknown) => void;
  }) {
    return this.#sub("shell", h.onSnapshot, h.onError);
  }

  subscribeThread(
    threadId: ThreadId,
    h: {
      readonly onState: (s: ThreadStreamState) => void;
      readonly onError?: (e: unknown) => void;
    },
  ) {
    return this.#sub("thread", h.onState, h.onError, threadId);
  }

  subscribeWorkflows(h: {
    readonly onSnapshot: (s: WorkflowRunsSnapshot) => void;
    readonly onError?: (e: unknown) => void;
  }) {
    return this.#sub("workflows", h.onSnapshot, h.onError);
  }

  subscribeScheduledTasks(h: {
    readonly onSnapshot: (s: ScheduledTaskListResult) => void;
    readonly onError?: (e: unknown) => void;
  }) {
    return this.#sub("scheduledTasks", h.onSnapshot, h.onError);
  }

  subscribeStatus(h: {
    readonly onSummary: (s: InboxSnapshot) => void;
    readonly onError?: (e: unknown) => void;
  }) {
    return this.#sub("status", h.onSummary, h.onError);
  }

  subscribeNav(h: {
    readonly onSelect: (ev: NavSelectionEvent) => void;
    readonly onError?: (e: unknown) => void;
  }) {
    return this.#sub("nav", h.onSelect, h.onError);
  }

  subscribeCommandOutput(
    threadId: ThreadId,
    itemId: TurnItemId,
    h: {
      readonly onFrame: (f: OrchestrationV2CommandOutputFrame) => void;
      readonly onError?: (e: unknown) => void;
    },
  ) {
    return this.#sub("commandOutput", h.onFrame, h.onError, threadId, itemId);
  }

  subscribePromptSuggestion(
    threadId: ThreadId,
    h: {
      readonly onSuggestion: (s: OrchestrationV2PromptSuggestion) => void;
      readonly onError?: (e: unknown) => void;
    },
  ) {
    return this.#sub("promptSuggestion", h.onSuggestion, h.onError, threadId);
  }

  subscribeWorktreeSetup(
    threadId: ThreadId,
    h: {
      readonly onSnapshot: (s: WorktreeSetupSnapshot | null) => void;
      readonly onError?: (e: unknown) => void;
    },
  ) {
    return this.#sub("worktreeSetup", h.onSnapshot, h.onError, threadId);
  }

  async notifyActiveThread(threadId: ThreadId, source?: string): Promise<void> {
    await this.#request({
      op: "nav",
      threadId,
      ...(source ? { source } : {}),
    });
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

  async close(): Promise<void> {
    if (this.#closed) return;
    this.#closed = true;
    if (this.#reconnectTimer !== null) {
      clearTimeout(this.#reconnectTimer);
      this.#reconnectTimer = null;
    }
    this.#rejectAllPending(new Error("Mux client closed."));
    this.#subs.clear();
    const sock = this.#socket;
    this.#socket = null;
    this.#writer = null;
    if (sock) {
      try {
        sock.end();
      } catch {
        // Ignore close errors
      }
    }
  }
}

export type MuxT3Client = MuxT3ClientImpl & T3Backend;
export const MuxT3Client = MuxT3ClientImpl as unknown as {
  connect: typeof MuxT3ClientImpl.connect;
};

function fileExistsRuntime(path: string): boolean {
  try {
    statSync(path);
    return true;
  } catch {
    return false;
  }
}

async function muxOneShot(
  socketPath: string,
  payload: MuxClientRequest,
  timeoutMs: number,
): Promise<{ readonly ok: boolean; readonly result?: unknown } | null> {
  try {
    assertSafeMuxSocket(socketPath);
  } catch (err) {
    debugLog("mux-client", "Skipping unsafe or missing mux socket", err);
    return null;
  }
  try {
    return await new Promise((resolve) => {
      let settled = false;
      let sockRef: Socket<undefined> | undefined;
      const done = (val: { readonly ok: boolean; readonly result?: unknown } | null) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        try {
          sockRef?.end();
        } catch {
          // ignore
        }
        resolve(val);
      };
      const timer = setTimeout(() => done(null), timeoutMs);
      const feed = createNdjsonLineReader((line) => {
        try {
          const msg = JSON.parse(line) as MuxServerMessage;
          if (msg.kind === "response") {
            done(msg.ok ? { ok: true, result: msg.result } : { ok: false });
          }
        } catch {
          done(null);
        }
      });
      void Bun.connect({
        unix: socketPath,
        socket: {
          open(sock) {
            sockRef = sock;
            sock.write(encodeNdjson(payload));
          },
          data(_sock, data) {
            feed(data);
          },
          error() {
            done(null);
          },
          close() {
            done(null);
          },
        },
      }).catch(() => done(null));
    });
  } catch {
    return null;
  }
}

async function pingMux(socketPath: string): Promise<boolean> {
  const reply = await muxOneShot(socketPath, { id: 1, op: "ping" }, 1_200);
  if (!reply?.ok) return false;
  const res = reply.result as { version?: number; buildStamp?: string } | null;
  const expectedStamp = computeMuxBuildStamp();
  const versionMatches = res?.version === MUX_PROTOCOL_VERSION;
  const stampMatches = !res?.buildStamp || res.buildStamp === expectedStamp;
  if (versionMatches && stampMatches) return true;
  // Stale mux daemon from an older build — request graceful shutdown so a fresh one starts
  debugLog(
    "mux-client",
    `Restarting stale mux daemon (version=${String(res?.version)} stamp=${String(res?.buildStamp)} expected=${expectedStamp})`,
  );
  await muxOneShot(socketPath, { id: 2, op: "shutdown" }, 300);
  await Bun.sleep(150);
  return false;
}

export interface MuxDaemonStatus {
  readonly running: boolean;
  readonly socketPath: string;
  readonly version?: number;
  readonly buildStamp?: string;
  readonly pid?: number;
  readonly upstreams?: number;
  readonly upstreamDetails?: readonly {
    readonly url: string;
    readonly label: string;
    readonly reconnecting: boolean;
    readonly threads: number;
  }[];
  readonly clients?: number;
}

export async function getMuxDaemonStatus(
  socketPath = defaultMuxSocketPath(),
): Promise<MuxDaemonStatus> {
  const reply = await muxOneShot(socketPath, { id: 1, op: "ping" }, 800);
  if (!reply?.ok) return { running: false, socketPath };
  const res = reply.result as Record<string, unknown>;
  return {
    running: true,
    socketPath,
    version: typeof res.version === "number" ? res.version : undefined,
    buildStamp: typeof res.buildStamp === "string" ? res.buildStamp : undefined,
    pid: typeof res.pid === "number" ? res.pid : undefined,
    upstreams: typeof res.upstreams === "number" ? res.upstreams : undefined,
    upstreamDetails: Array.isArray(res.upstreamDetails)
      ? (res.upstreamDetails as MuxDaemonStatus["upstreamDetails"])
      : undefined,
    clients: typeof res.clients === "number" ? res.clients : undefined,
  };
}

export async function stopMuxDaemon(socketPath = defaultMuxSocketPath()): Promise<boolean> {
  const reply = await muxOneShot(socketPath, { id: 1, op: "shutdown" }, 1_000);
  if (!reply?.ok) return false;
  for (let i = 0; i < 20; i += 1) {
    await Bun.sleep(40);
    if (!fileExistsRuntime(socketPath)) return true;
  }
  return true;
}

export async function ensureMuxDaemonRunning(
  socketPath = defaultMuxSocketPath(),
): Promise<boolean> {
  if (await pingMux(socketPath)) return true;

  const selfPath = fileURLToPath(import.meta.url);
  const isCompiledBunfs = selfPath.includes("/$bunfs/") || selfPath.includes("\\$bunfs\\");
  let repoRoot: string | undefined;
  let spawnArgs: string[];
  if (isCompiledBunfs) {
    const execBase = basename(process.execPath).toLowerCase();
    const isBunHost = execBase === "bun" || execBase === "bun.exe";
    if (!isBunHost) {
      // Standalone AOT executable (`dist/t3-tern`)
      spawnArgs = [process.execPath, "daemon", "--socket", socketPath];
    } else {
      const aotFile = detectAotProgramFileFromCmdline();
      if (!aotFile) return false;
      spawnArgs = [
        process.execPath,
        "--aot-program-file",
        aotFile,
        "daemon",
        "--socket",
        socketPath,
      ];
    }
  } else if (selfPath.endsWith("/dist/t3-tern.js") || selfPath.endsWith("\\dist\\t3-tern.js")) {
    repoRoot = dirname(dirname(selfPath));
    spawnArgs = [process.execPath, selfPath, "daemon", "--socket", socketPath];
  } else {
    repoRoot = dirname(dirname(dirname(selfPath)));
    const srcCliPath = join(dirname(dirname(selfPath)), "cli.tsx");
    spawnArgs = [
      process.execPath,
      "--cwd",
      repoRoot,
      "run",
      srcCliPath,
      "daemon",
      "--socket",
      socketPath,
    ];
  }
  const proc = Bun.spawn(spawnArgs, {
    ...(repoRoot ? { cwd: repoRoot } : {}),
    stdin: "ignore",
    stdout: "ignore",
    stderr: "ignore",
    detached: true,
  });
  proc.unref();

  for (let attempt = 0; attempt < 25; attempt += 1) {
    await Bun.sleep(60);
    if (await pingMux(socketPath)) return true;
  }
  return false;
}

async function connectWithEndpoint(
  endpoint: T3ServerEndpoint,
  options: { readonly direct?: boolean; readonly socketPath?: string },
): Promise<T3Backend> {
  if (options.direct) {
    return await T3Client.connect(endpoint, { autoReconnect: true });
  }
  const socketPath = options.socketPath ?? defaultMuxSocketPath();
  const ready = await ensureMuxDaemonRunning(socketPath);
  if (ready) {
    try {
      return await MuxT3Client.connect(endpoint, socketPath);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes("Bearer token was rejected")) {
        throw err;
      }
      debugLog(
        "mux-client",
        `Mux handshake failed for ${endpoint.httpBaseUrl}, falling back to direct`,
        err,
      );
      // Fall back cleanly to a direct connection if mux handshake fails.
    }
  }
  return await T3Client.connect(endpoint, { autoReconnect: true });
}

export async function connectBackend(
  endpoint: T3ServerEndpoint,
  options: { readonly direct?: boolean; readonly socketPath?: string } = {},
): Promise<T3Backend> {
  try {
    return await connectWithEndpoint(endpoint, options);
  } catch (err) {
    if (endpoint.fromCache && endpoint.source === "local-runtime") {
      invalidateCachedLocalToken(endpoint.httpBaseUrl);
      const freshToken = await issueLocalBearerToken({ label: "t3-tern" });
      writeCachedLocalToken(endpoint.httpBaseUrl, freshToken, null);
      return await connectWithEndpoint(
        {
          ...endpoint,
          bearerToken: freshToken,
          fromCache: false,
        },
        options,
      );
    }
    throw err;
  }
}
