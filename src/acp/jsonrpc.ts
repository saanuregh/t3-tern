/**
 * Zero-dependency bidirectional JSON-RPC 2.0 NDJSON transport over stdio (or in-memory streams).
 * Used by `t3-tern acp` to speak ACP v1 directly without adding `@agentclientprotocol/sdk`.
 */

import { createNdjsonLineReader } from "../daemon/protocol.ts";

export type JsonRpcId = string | number;

export interface JsonRpcErrorObject {
  readonly code: number;
  readonly message: string;
  readonly data?: unknown;
}

export class JsonRpcError extends Error {
  readonly code: number;
  readonly data?: unknown;

  constructor(code: number, message: string, data?: unknown) {
    super(message);
    this.name = "JsonRpcError";
    this.code = code;
    this.data = data;
  }
}

export const JSONRPC_ERRORS = {
  PARSE_ERROR: -32700,
  INVALID_REQUEST: -32600,
  METHOD_NOT_FOUND: -32601,
  INVALID_PARAMS: -32602,
  INTERNAL_ERROR: -32603,
} as const;

export interface AcpTransportWriter {
  write(chunk: string): void;
}

export interface AcpJsonRpcHandlers {
  readonly onRequest: (method: string, params: unknown, id: JsonRpcId) => Promise<unknown>;
  readonly onNotification?: (method: string, params: unknown) => void | Promise<void>;
}

interface PendingOutboundCall {
  readonly resolve: (value: unknown) => void;
  readonly reject: (error: Error) => void;
  readonly timer?: ReturnType<typeof setTimeout>;
}

export class AcpJsonRpcConnection {
  readonly #writer: AcpTransportWriter;
  readonly #handlers: AcpJsonRpcHandlers;
  readonly #pending = new Map<string, PendingOutboundCall>();
  readonly #feed: (chunk: Uint8Array | string) => void;
  #nextId = 1;
  #inflight = 0;
  readonly #idleResolvers: (() => void)[] = [];
  #closed = false;

  constructor(writer: AcpTransportWriter, handlers: AcpJsonRpcHandlers) {
    this.#writer = writer;
    this.#handlers = handlers;
    this.#feed = createNdjsonLineReader((line) => {
      const trimmed = line.trim();
      if (trimmed.length === 0) return;
      this.#handleLine(trimmed);
    });
  }

  feed(chunk: Uint8Array | string): void {
    if (this.#closed) return;
    this.#feed(chunk);
  }

  #send(payload: Record<string, unknown>): void {
    if (this.#closed) return;
    this.#writer.write(`${JSON.stringify({ jsonrpc: "2.0", ...payload })}\n`);
  }

  sendNotification(method: string, params?: unknown): void {
    this.#send(params === undefined ? { method } : { method, params });
  }

  cancelClientRequest(requestId: string): void {
    const pending = this.#pending.get(requestId);
    if (pending) {
      this.#pending.delete(requestId);
      if (pending.timer !== undefined) clearTimeout(pending.timer);
      pending.reject(new Error(`ACP client request "${requestId}" was withdrawn`));
    }
    this.sendNotification("$/cancel_request", { requestId });
  }

  callClientWithId<T = unknown>(
    method: string,
    params?: unknown,
    timeoutMs = 0,
  ): { readonly id: string; readonly promise: Promise<T> } {
    const id = `srv-${this.#nextId++}`;
    if (this.#closed) {
      return {
        id,
        promise: Promise.reject(new Error(`ACP connection is closed (cannot call ${method})`)),
      };
    }
    const promise = new Promise<T>((resolve, reject) => {
      const timer =
        timeoutMs > 0
          ? setTimeout(() => {
              this.#pending.delete(id);
              reject(new Error(`ACP client request "${method}" timed out after ${timeoutMs}ms`));
            }, timeoutMs)
          : undefined;
      if (timer && typeof (timer as { unref?: () => void }).unref === "function") {
        (timer as { unref: () => void }).unref();
      }
      this.#pending.set(id, {
        resolve: resolve as (v: unknown) => void,
        reject,
        timer,
      });
      this.#send(params === undefined ? { id, method } : { id, method, params });
    });
    return { id, promise };
  }

  callClient<T = unknown>(method: string, params?: unknown, timeoutMs = 0): Promise<T> {
    return this.callClientWithId<T>(method, params, timeoutMs).promise;
  }

  #handleLine(line: string): void {
    let raw: unknown;
    try {
      raw = JSON.parse(line);
    } catch (err) {
      this.#send({
        id: null,
        error: {
          code: JSONRPC_ERRORS.PARSE_ERROR,
          message: err instanceof Error ? err.message : "Invalid JSON",
        },
      });
      return;
    }

    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      this.#send({
        id: null,
        error: { code: JSONRPC_ERRORS.INVALID_REQUEST, message: "Expected JSON-RPC object" },
      });
      return;
    }

    const msg = raw as Record<string, unknown>;
    const hasId = "id" in msg && (typeof msg.id === "string" || typeof msg.id === "number");
    const hasMethod = typeof msg.method === "string" && msg.method.length > 0;

    // Inbound response to one of our server->client calls (e.g. session/request_permission)
    if (hasId && !hasMethod && ("result" in msg || "error" in msg)) {
      const key = String(msg.id);
      const pending = this.#pending.get(key);
      if (!pending) return;
      this.#pending.delete(key);
      if (pending.timer !== undefined) clearTimeout(pending.timer);
      if ("error" in msg && msg.error && typeof msg.error === "object") {
        const errObj = msg.error as Record<string, unknown>;
        pending.reject(
          new JsonRpcError(
            typeof errObj.code === "number" ? errObj.code : JSONRPC_ERRORS.INTERNAL_ERROR,
            typeof errObj.message === "string" ? errObj.message : "Client request failed",
            errObj.data,
          ),
        );
      } else {
        pending.resolve(msg.result);
      }
      return;
    }

    if (!hasMethod) {
      if (hasId) {
        this.#send({
          id: msg.id as JsonRpcId,
          error: { code: JSONRPC_ERRORS.INVALID_REQUEST, message: "Missing method" },
        });
      }
      return;
    }

    const method = msg.method as string;
    const params = msg.params;

    if (!hasId) {
      void Promise.resolve(this.#handlers.onNotification?.(method, params)).catch(() => {
        // Notifications have no reply channel
      });
      return;
    }

    const id = msg.id as JsonRpcId;
    this.#inflight += 1;
    void this.#handlers
      .onRequest(method, params, id)
      .then((result) => {
        this.#send({ id, result: result ?? {} });
      })
      .catch((err) => {
        const error: JsonRpcErrorObject =
          err instanceof JsonRpcError
            ? {
                code: err.code,
                message: err.message,
                ...(err.data !== undefined ? { data: err.data } : {}),
              }
            : {
                code: JSONRPC_ERRORS.INTERNAL_ERROR,
                message: err instanceof Error ? err.message : String(err),
              };
        this.#send({ id, error });
      })
      .finally(() => {
        this.#inflight -= 1;
        if (this.#inflight === 0 && this.#idleResolvers.length > 0) {
          const resolvers = this.#idleResolvers.splice(0, this.#idleResolvers.length);
          for (const r of resolvers) r();
        }
      });
  }

  waitForIdle(timeoutMs = 2_000): Promise<void> {
    if (this.#inflight === 0 || this.#closed) return Promise.resolve();
    return new Promise<void>((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(done, timeoutMs);
      if (typeof (timer as { unref?: () => void }).unref === "function") {
        (timer as { unref: () => void }).unref();
      }
      this.#idleResolvers.push(done);
    });
  }

  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    const err = new Error("ACP connection closed");
    for (const entry of this.#pending.values()) {
      if (entry.timer !== undefined) clearTimeout(entry.timer);
      entry.reject(err);
    }
    this.#pending.clear();
  }
}
