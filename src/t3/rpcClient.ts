/**
 * Pure TypeScript HTTP & WebSocket client for T3 Code's `@effect/rpc` JSON wire protocol.
 * Zero external dependencies — uses Bun's native `fetch` and `WebSocket`.
 */

import {
  AuthAccessTokenType,
  AuthEnvironmentBootstrapTokenType,
  AuthTokenExchangeGrantType,
  CLIENT_CAPABILITIES_QUERY_PARAM,
  DEFAULT_SOCKET_ACK_WINDOW,
  HTTP_USAGE_LIMIT_SOURCES_CAPABILITY,
  ORCHESTRATION_PROTOCOL_QUERY_PARAM,
  ORCHESTRATION_PROTOCOL_VERSION,
  SETTINGS_SECRET_REFERENCES_CAPABILITY,
  SOCKET_ACK_WINDOW_QUERY_PARAM,
  SOCKET_FRAME_PARTS_QUERY_PARAM,
  WS_METHODS,
  type AuthClientPresentationMetadata,
  type ExecutionEnvironmentDescriptor,
} from "./contracts.ts";

const DEFAULT_HTTP_TIMEOUT_MS = 10_000;
const SOCKET_OPEN_TIMEOUT_MS = 10_000;
const DEFAULT_RPC_CALL_TIMEOUT_MS = 30_000;
const PING_INTERVAL_MS = 10_000;
const PING_TIMEOUT_MS = 15_000;
const PART_PREFIX = "\u001e";

const BYTE_WINDOWED_STREAMS = new Set<string>([
  WS_METHODS.terminalAttach,
  WS_METHODS.terminalObserve,
]);

function endpointUrl(httpBaseUrl: string, path: string): string {
  const base = httpBaseUrl.endsWith("/") ? httpBaseUrl : `${httpBaseUrl}/`;
  const rel = path.startsWith("/") ? path.slice(1) : path;
  return new URL(rel, base).toString();
}

async function fetchJson<T>(
  url: string,
  init: RequestInit,
  timeoutMs = DEFAULT_HTTP_TIMEOUT_MS,
): Promise<{ readonly status: number; readonly data: T }> {
  const res = await fetch(url, {
    ...init,
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await res.text();
  if (!res.ok) {
    let detail = text.trim();
    try {
      const parsed = JSON.parse(text) as Record<string, unknown>;
      if (typeof parsed.message === "string") detail = parsed.message;
      else if (typeof parsed.error_description === "string") detail = parsed.error_description;
      else if (typeof parsed.error === "string") detail = parsed.error;
    } catch {
      // Keep raw text
    }
    const err = new Error(
      `HTTP ${res.status} from ${url}: ${detail || res.statusText}`,
    ) as Error & {
      status?: number;
    };
    err.status = res.status;
    throw err;
  }
  const data = (text.length > 0 ? JSON.parse(text) : {}) as T;
  return { status: res.status, data };
}

export async function fetchEnvironmentDescriptor(input: {
  readonly httpBaseUrl: string;
  readonly timeoutMs?: number;
}): Promise<ExecutionEnvironmentDescriptor> {
  const { data } = await fetchJson<ExecutionEnvironmentDescriptor>(
    endpointUrl(input.httpBaseUrl, "/.well-known/t3/environment"),
    { method: "GET", headers: { accept: "application/json" } },
    input.timeoutMs,
  );
  return data;
}

export async function fetchAuthSessionState(input: {
  readonly httpBaseUrl: string;
  readonly bearerToken: string;
  readonly timeoutMs?: number;
}): Promise<{ readonly authenticated: boolean; readonly [key: string]: unknown }> {
  const { data } = await fetchJson<{ readonly authenticated: boolean }>(
    endpointUrl(input.httpBaseUrl, "/api/auth/session"),
    {
      method: "GET",
      headers: {
        accept: "application/json",
        authorization: `Bearer ${input.bearerToken}`,
      },
    },
    input.timeoutMs,
  );
  return data;
}

export async function bootstrapBearerSession(input: {
  readonly httpBaseUrl: string;
  readonly credential: string;
  readonly clientMetadata?: AuthClientPresentationMetadata;
  readonly timeoutMs?: number;
}): Promise<{ readonly access_token: string; readonly [key: string]: unknown }> {
  const displayOs = input.clientMetadata?.os;
  const form = new URLSearchParams();
  form.set("grant_type", AuthTokenExchangeGrantType);
  form.set("subject_token", input.credential);
  form.set("subject_token_type", AuthEnvironmentBootstrapTokenType);
  form.set("requested_token_type", AuthAccessTokenType);
  if (input.clientMetadata?.label) {
    form.set("client_label", input.clientMetadata.label);
  }
  if (input.clientMetadata?.deviceType) {
    form.set("client_device_type", input.clientMetadata.deviceType);
  }
  if (displayOs && displayOs !== "unknown" && displayOs !== "other") {
    form.set("client_os", displayOs);
  }
  const { data } = await fetchJson<{ readonly access_token: string }>(
    endpointUrl(input.httpBaseUrl, "/oauth/token"),
    {
      method: "POST",
      headers: {
        accept: "application/json",
        "content-type": "application/x-www-form-urlencoded",
      },
      body: form.toString(),
    },
    input.timeoutMs,
  );
  return data;
}

export async function issueWebSocketTicket(input: {
  readonly httpBaseUrl: string;
  readonly bearerToken: string;
  readonly use?: "rpc";
  readonly timeoutMs?: number;
}): Promise<{ readonly ticket: string }> {
  const headers = {
    accept: "application/json",
    authorization: `Bearer ${input.bearerToken}`,
  };
  if (input.use) {
    try {
      const { data } = await fetchJson<{ readonly ticket: string }>(
        endpointUrl(input.httpBaseUrl, `/api/auth/websocket-ticket/${input.use}`),
        { method: "POST", headers },
        input.timeoutMs,
      );
      return data;
    } catch (err) {
      if ((err as { status?: number })?.status !== 404) throw err;
    }
  }
  const { data } = await fetchJson<{ readonly ticket: string }>(
    endpointUrl(input.httpBaseUrl, "/api/auth/websocket-ticket"),
    { method: "POST", headers },
    input.timeoutMs,
  );
  return data;
}

export function buildRpcSocketUrl(input: {
  readonly wsBaseUrl: string;
  readonly wsTicket: string;
  readonly clientMetadata?: AuthClientPresentationMetadata;
}): string {
  const url = new URL(input.wsBaseUrl);
  if (url.pathname === "" || url.pathname === "/") {
    url.pathname = "/ws";
  }
  url.searchParams.set("wsTicket", input.wsTicket);
  url.searchParams.set(ORCHESTRATION_PROTOCOL_QUERY_PARAM, String(ORCHESTRATION_PROTOCOL_VERSION));
  url.searchParams.set(
    CLIENT_CAPABILITIES_QUERY_PARAM,
    [SETTINGS_SECRET_REFERENCES_CAPABILITY, HTTP_USAGE_LIMIT_SOURCES_CAPABILITY].join(","),
  );
  url.searchParams.set(SOCKET_FRAME_PARTS_QUERY_PARAM, "1");
  url.searchParams.set(SOCKET_ACK_WINDOW_QUERY_PARAM, String(DEFAULT_SOCKET_ACK_WINDOW));
  const meta = input.clientMetadata;
  if (meta?.surface) url.searchParams.set("clientSurface", meta.surface);
  if (meta?.appVersion) url.searchParams.set("clientAppVersion", meta.appVersion);
  if (meta?.deviceType) {
    const dt =
      meta.deviceType === "mobile"
        ? "phone"
        : meta.deviceType === "desktop" || meta.deviceType === "tablet"
          ? meta.deviceType
          : "unknown";
    url.searchParams.set("clientDeviceType", dt);
  }
  if (meta?.os) url.searchParams.set("clientOs", meta.os);
  return url.toString();
}

function formatRpcFailure(exit: Record<string, unknown>, tag: string): Error {
  const cause = exit.cause;
  if (Array.isArray(cause)) {
    for (const entry of cause) {
      if (entry && typeof entry === "object") {
        const rec = entry as Record<string, unknown>;
        const err = rec.error ?? rec.defect;
        if (typeof err === "string" && err.length > 0) return new Error(err);
        if (err && typeof err === "object") {
          const errObj = err as Record<string, unknown>;
          if (typeof errObj.message === "string" && errObj.message.length > 0) {
            return new Error(errObj.message);
          }
          if (typeof errObj.detail === "string" && errObj.detail.length > 0) {
            return new Error(errObj.detail);
          }
          if (typeof errObj._tag === "string") {
            return new Error(`${tag}: ${errObj._tag}`);
          }
        }
      }
    }
  }
  return new Error(`T3 RPC "${tag}" failed`);
}

interface PendingUnary {
  readonly kind: "unary";
  readonly tag: string;
  readonly resolve: (value: unknown) => void;
  readonly reject: (error: Error) => void;
  readonly timer?: ReturnType<typeof setTimeout>;
}

interface PendingStream {
  readonly kind: "stream";
  readonly tag: string;
  readonly byteWindowed: boolean;
  ackedChunks: number;
  readonly onChunk: (value: unknown) => void;
  readonly onError?: (error: Error) => void;
  readonly onEnd?: () => void;
}

type PendingEntry = PendingUnary | PendingStream;

export interface RpcStreamHandle {
  readonly close: () => Promise<void>;
}

function sanitizeSocketUrl(socketUrl: string): string {
  try {
    const parsed = new URL(socketUrl);
    return `${parsed.origin}${parsed.pathname}`;
  } catch {
    return socketUrl.split("?")[0] ?? socketUrl;
  }
}

/**
 * Pure-TS WebSocket client speaking T3 Code's `@effect/rpc` JSON protocol.
 */
export class T3RpcSocket {
  readonly #ws: WebSocket;
  readonly #ackWindow: number;
  readonly #pending = new Map<string, PendingEntry>();
  #nextId = 1;
  #pendingFramePart = "";
  #closed = false;
  #closeError: Error | null = null;
  #lastInboundAt = Date.now();
  #pingTimer: ReturnType<typeof setInterval> | null = null;
  #pongDeadlineTimer: ReturnType<typeof setTimeout> | null = null;
  readonly #onCloseCallbacks = new Set<(error: Error) => void>();

  private constructor(ws: WebSocket, ackWindow: number) {
    this.#ws = ws;
    this.#ackWindow = ackWindow;

    ws.addEventListener("message", (ev) => {
      this.#onRawMessage(ev.data);
    });
    ws.addEventListener("close", (ev) => {
      const reason = ev.reason ? ` (${ev.reason})` : "";
      this.#handleDisconnect(new Error(`T3 WebSocket closed: code ${ev.code}${reason}`));
    });
    ws.addEventListener("error", () => {
      this.#handleDisconnect(new Error("T3 WebSocket error"));
    });

    this.#startPingLoop();
  }

  static async connect(
    socketUrl: string,
    options?: { readonly ackWindow?: number; readonly timeoutMs?: number },
  ): Promise<T3RpcSocket> {
    const ackWindow = Math.max(
      1,
      Math.min(DEFAULT_SOCKET_ACK_WINDOW, options?.ackWindow ?? DEFAULT_SOCKET_ACK_WINDOW),
    );
    const timeoutMs = options?.timeoutMs ?? SOCKET_OPEN_TIMEOUT_MS;
    const safeUrl = sanitizeSocketUrl(socketUrl);

    return await new Promise<T3RpcSocket>((resolve, reject) => {
      let settled = false;
      const ws = new WebSocket(socketUrl);
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        try {
          ws.close();
        } catch {
          // ignore
        }
        reject(new Error(`Timed out after ${timeoutMs}ms connecting to ${safeUrl}`));
      }, timeoutMs);

      ws.addEventListener(
        "open",
        () => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve(new T3RpcSocket(ws, ackWindow));
        },
        { once: true },
      );

      ws.addEventListener(
        "error",
        () => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          reject(new Error(`Failed to open T3 WebSocket connection to ${safeUrl}`));
        },
        { once: true },
      );

      ws.addEventListener(
        "close",
        (ev) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          reject(
            new Error(
              `T3 WebSocket closed before open (code ${ev.code}${ev.reason ? `: ${ev.reason}` : ""})`,
            ),
          );
        },
        { once: true },
      );
    });
  }

  onDisconnect(cb: (error: Error) => void): () => void {
    if (this.#closed) {
      let cancelled = false;
      const err = this.#closeError ?? new Error("T3 WebSocket closed");
      queueMicrotask(() => {
        if (cancelled) return;
        try {
          cb(err);
        } catch {
          // ignore
        }
      });
      return () => {
        cancelled = true;
      };
    }
    this.#onCloseCallbacks.add(cb);
    return () => {
      this.#onCloseCallbacks.delete(cb);
    };
  }

  #startPingLoop(): void {
    this.#pingTimer = setInterval(
      () => {
        if (this.#closed) return;
        const idleMs = Date.now() - this.#lastInboundAt;
        if (idleMs < PING_INTERVAL_MS - 500) return;
        if (this.#pongDeadlineTimer !== null) return;
        this.#sendJson({ _tag: "Ping" });
        if (this.#closed) return;
        this.#pongDeadlineTimer = setTimeout(() => {
          this.#pongDeadlineTimer = null;
          if (this.#closed) return;
          try {
            this.#ws.close(4000, "ping timeout");
          } catch {
            // ignore
          }
          this.#handleDisconnect(new Error("T3 WebSocket ping timeout"));
        }, PING_TIMEOUT_MS);
        if (typeof (this.#pongDeadlineTimer as { unref?: () => void }).unref === "function") {
          (this.#pongDeadlineTimer as { unref: () => void }).unref();
        }
      },
      Math.floor(PING_INTERVAL_MS / 2),
    );
    if (typeof (this.#pingTimer as { unref?: () => void }).unref === "function") {
      (this.#pingTimer as { unref: () => void }).unref();
    }
  }

  #sendJson(msg: unknown): void {
    if (this.#closed) return;
    if (this.#ws.readyState !== WebSocket.OPEN) {
      this.#handleDisconnect(new Error("T3 WebSocket is no longer open"));
      return;
    }
    try {
      this.#ws.send(JSON.stringify(msg));
    } catch (err) {
      this.#handleDisconnect(err instanceof Error ? err : new Error(String(err)));
    }
  }

  #onRawMessage(raw: unknown): void {
    this.#lastInboundAt = Date.now();
    if (this.#pongDeadlineTimer !== null) {
      clearTimeout(this.#pongDeadlineTimer);
      this.#pongDeadlineTimer = null;
    }

    let text: string;
    if (typeof raw === "string") {
      text = raw;
    } else if (raw instanceof ArrayBuffer) {
      text = new TextDecoder().decode(raw);
    } else if (ArrayBuffer.isView(raw)) {
      text = new TextDecoder().decode(raw);
    } else {
      return;
    }

    // Reassemble split frames (`\u001e` marks every part except the final part).
    if (text.startsWith(PART_PREFIX)) {
      this.#pendingFramePart += text.slice(PART_PREFIX.length);
      return;
    }
    if (this.#pendingFramePart.length > 0) {
      text = this.#pendingFramePart + text;
      this.#pendingFramePart = "";
    }

    let decoded: unknown;
    try {
      decoded = JSON.parse(text);
    } catch {
      return;
    }
    const messages = Array.isArray(decoded) ? decoded : [decoded];
    for (const msg of messages) {
      if (msg && typeof msg === "object") {
        this.#handleEnvelope(msg as Record<string, unknown>);
      }
    }
  }

  #handleEnvelope(msg: Record<string, unknown>): void {
    const tag = msg._tag;
    if (tag === "Pong") return;

    if (tag === "Chunk") {
      const reqId = String(msg.requestId);
      const entry = this.#pending.get(reqId);
      if (!entry || entry.kind !== "stream") return;
      const values = Array.isArray(msg.values) ? msg.values : [];
      for (const value of values) {
        try {
          entry.onChunk(value);
        } catch (err) {
          entry.onError?.(err instanceof Error ? err : new Error(String(err)));
        }
      }
      if (!this.#pending.has(reqId)) return;
      if (entry.byteWindowed || this.#ackWindow <= 1) {
        entry.ackedChunks = 0;
        this.#sendJson({ _tag: "Ack", requestId: msg.requestId });
      } else {
        entry.ackedChunks += 1;
        if (entry.ackedChunks >= this.#ackWindow) {
          entry.ackedChunks = 0;
          this.#sendJson({ _tag: "Ack", requestId: msg.requestId });
        }
      }
      return;
    }

    if (tag === "Exit") {
      const reqId = String(msg.requestId);
      const entry = this.#pending.get(reqId);
      if (!entry) return;
      this.#pending.delete(reqId);
      if (entry.kind === "unary" && entry.timer !== undefined) {
        clearTimeout(entry.timer);
      }
      const exit = (msg.exit ?? {}) as Record<string, unknown>;
      if (exit._tag === "Success") {
        if (entry.kind === "unary") {
          entry.resolve(exit.value);
        } else {
          entry.onEnd?.();
        }
      } else {
        const err = formatRpcFailure(exit, entry.tag);
        if (entry.kind === "unary") {
          entry.reject(err);
        } else {
          entry.onError?.(err);
        }
      }
      return;
    }

    if (tag === "Defect" || tag === "ClientProtocolError") {
      const detail =
        typeof msg.defect === "string"
          ? msg.defect
          : typeof msg.message === "string"
            ? msg.message
            : `T3 RPC protocol ${String(tag)}`;
      this.#handleDisconnect(new Error(detail));
    }
  }

  #handleDisconnect(error: Error): void {
    if (this.#closed) return;
    this.#closed = true;
    this.#closeError = error;
    if (this.#pingTimer !== null) {
      clearInterval(this.#pingTimer);
      this.#pingTimer = null;
    }
    if (this.#pongDeadlineTimer !== null) {
      clearTimeout(this.#pongDeadlineTimer);
      this.#pongDeadlineTimer = null;
    }
    const entries = Array.from(this.#pending.values());
    this.#pending.clear();
    for (const entry of entries) {
      if (entry.kind === "unary") {
        if (entry.timer !== undefined) clearTimeout(entry.timer);
        entry.reject(error);
      } else {
        entry.onError?.(error);
      }
    }
    for (const cb of this.#onCloseCallbacks) {
      try {
        cb(error);
      } catch {
        // ignore
      }
    }
  }

  call<T>(tag: string, payload: unknown = {}, timeoutMs = DEFAULT_RPC_CALL_TIMEOUT_MS): Promise<T> {
    if (this.#closed) {
      return Promise.reject(new Error(`T3 RPC socket is closed (cannot call ${tag})`));
    }
    const id = this.#nextId++;
    const key = String(id);
    return new Promise<T>((resolve, reject) => {
      const timer =
        timeoutMs > 0
          ? setTimeout(() => {
              const pending = this.#pending.get(key);
              if (!pending || pending.kind !== "unary") return;
              this.#pending.delete(key);
              this.#sendJson({ _tag: "Interrupt", requestId: id });
              reject(new Error(`T3 RPC "${tag}" timed out after ${timeoutMs}ms`));
            }, timeoutMs)
          : undefined;
      if (timer && typeof (timer as { unref?: () => void }).unref === "function") {
        (timer as { unref: () => void }).unref();
      }
      this.#pending.set(key, {
        kind: "unary",
        tag,
        resolve: resolve as (v: unknown) => void,
        reject,
        timer,
      });
      this.#sendJson({
        _tag: "Request",
        id,
        tag,
        payload,
        headers: [],
      });
    });
  }

  stream<T>(
    tag: string,
    payload: unknown,
    handlers: {
      readonly onChunk: (value: T) => void;
      readonly onError?: (error: Error) => void;
      readonly onEnd?: () => void;
    },
  ): RpcStreamHandle {
    if (this.#closed) {
      handlers.onError?.(new Error(`T3 RPC socket is closed (cannot subscribe to ${tag})`));
      return { close: async () => {} };
    }
    const id = this.#nextId++;
    const key = String(id);
    this.#pending.set(key, {
      kind: "stream",
      tag,
      byteWindowed: BYTE_WINDOWED_STREAMS.has(tag),
      ackedChunks: 0,
      onChunk: handlers.onChunk as (v: unknown) => void,
      onError: handlers.onError,
      onEnd: handlers.onEnd,
    });
    this.#sendJson({
      _tag: "Request",
      id,
      tag,
      payload,
      headers: [],
    });

    return {
      close: async () => {
        if (!this.#pending.has(key)) return;
        this.#pending.delete(key);
        this.#sendJson({ _tag: "Interrupt", requestId: id });
      },
    };
  }

  async close(): Promise<void> {
    if (this.#closed) return;
    const activeIds = Array.from(this.#pending.keys());
    for (const key of activeIds) {
      this.#sendJson({ _tag: "Interrupt", requestId: Number(key) });
    }
    this.#handleDisconnect(new Error("T3 RPC client closed"));
    try {
      this.#ws.close(1000, "client closing");
    } catch {
      // ignore
    }
  }
}
