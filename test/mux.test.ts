import { describe, expect, test } from "bun:test";
import { existsSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { MuxT3Client } from "../src/daemon/client.ts";
import { startMuxDaemon } from "../src/daemon/mux.ts";
import {
  createNdjsonLineReader,
  decodeNdjson,
  encodeNdjson,
  type MuxClientRequest,
  type MuxServerMessage,
} from "../src/daemon/protocol.ts";

describe("local Unix-socket mux daemon", () => {
  test("starts, responds to ping, and removes socket on stop", async () => {
    const socketPath = join(tmpdir(), `t3-tern-test-${process.pid}-${Date.now()}.sock`);
    const daemon = await startMuxDaemon({ socketPath, idleExitMs: 0 });
    expect(existsSync(socketPath)).toBe(true);

    try {
      const response = await new Promise<MuxServerMessage>((resolve, reject) => {
        const feed = createNdjsonLineReader((line) => {
          resolve(JSON.parse(line) as MuxServerMessage);
        });
        void Bun.connect({
          unix: socketPath,
          socket: {
            open(sock) {
              sock.write(encodeNdjson({ id: 42, op: "ping" }));
            },
            data(sock, data) {
              feed(data);
              sock.end();
            },
            error(_sock, err) {
              reject(err);
            },
          },
        });
      });

      expect(response.kind).toBe("response");
      if (response.kind === "response" && response.ok) {
        expect(response.id).toBe(42);
        const result = response.result as Record<string, unknown>;
        expect(typeof result.version).toBe("number");
        expect(typeof result.buildStamp).toBe("string");
        expect((result.buildStamp as string).length).toBeGreaterThan(0);
      }
    } finally {
      await daemon.stop();
    }

    expect(existsSync(socketPath)).toBe(false);
  });

  test("preserves ISO timestamps and decodes legacy tagged timestamps across NDJSON", () => {
    const iso = "2026-12-21T13:45:00.000Z";
    const encoded = encodeNdjson({
      kind: "event",
      subId: "s1",
      eventKind: "thread",
      data: { updatedAt: iso, nested: { completedAt: { __t3_dt: Date.parse(iso) } } },
    });
    const decoded = decodeNdjson<{
      kind: "event";
      data: { updatedAt: unknown; nested: { completedAt: unknown } };
    }>(encoded.trim());

    expect(decoded.data.updatedAt).toBe(iso);
    expect(decoded.data.nested.completedAt).toBe(iso);
  });

  test("MuxT3Client surfaces reconnect notice on disconnect and replays subscriptions after daemon restart", async () => {
    const socketPath = join(tmpdir(), `t3-tern-reconn-${process.pid}-${Date.now()}.sock`);
    const subscribedCounts: number[] = [];

    const startFakeMux = () => {
      if (existsSync(socketPath)) unlinkSync(socketPath);
      const clients = new Set<import("bun").Socket<undefined>>();
      const server = Bun.listen<undefined>({
        unix: socketPath,
        socket: {
          open(sock) {
            clients.add(sock);
          },
          close(sock) {
            clients.delete(sock);
          },
          data(sock, chunk) {
            const feed = createNdjsonLineReader((line) => {
              const req = decodeNdjson<MuxClientRequest>(line);
              if (req.op === "hello") {
                sock.write(
                  encodeNdjson({
                    kind: "response",
                    id: req.id,
                    ok: true,
                    result: {
                      descriptor: {
                        environmentId: "env-test",
                        label: "test-host",
                        serverVersion: "0.1.0",
                        capabilities: {},
                      },
                      serverConfig: { providers: [] },
                    },
                  }),
                );
              } else if (req.op === "subscribe") {
                subscribedCounts.push(1);
                sock.write(encodeNdjson({ kind: "response", id: req.id, ok: true, result: null }));
                sock.write(
                  encodeNdjson({
                    kind: "event",
                    subId: req.subId,
                    eventKind: "shell",
                    data: {
                      snapshotSequence: subscribedCounts.length,
                      projects: [],
                      threads: [],
                    },
                  }),
                );
              } else if (req.op === "unsubscribe") {
                sock.write(encodeNdjson({ kind: "response", id: req.id, ok: true, result: null }));
              }
            });
            feed(chunk);
          },
        },
      });
      return {
        stop() {
          for (const c of clients) c.end();
          server.stop(true);
          if (existsSync(socketPath)) unlinkSync(socketPath);
        },
      };
    };

    let fakeMux = startFakeMux();
    const client = await MuxT3Client.connect(
      {
        httpBaseUrl: "http://127.0.0.1:3774",
        wsBaseUrl: "ws://127.0.0.1:3774",
        bearerToken: "tok_test",
        source: "flags",
      },
      socketPath,
    );

    const seenSeqs: number[] = [];
    const seenErrors: string[] = [];
    const sub = client.subscribeShell({
      onSnapshot: (snap) => seenSeqs.push(snap.snapshotSequence),
      onError: (err) => seenErrors.push(err instanceof Error ? err.message : String(err)),
    });

    try {
      // Wait for initial snapshot
      await new Promise((r) => setTimeout(r, 40));
      expect(seenSeqs).toEqual([1]);

      // Simulate mux daemon restart
      fakeMux.stop();
      await new Promise((r) => setTimeout(r, 40));
      expect(seenErrors.some((m) => m.startsWith("Reconnecting to test-host"))).toBe(true);

      // Bring mux daemon back on the same socket path and verify automatic subscription replay
      fakeMux = startFakeMux();
      const deadline = Date.now() + 2_500;
      while (seenSeqs.length < 2 && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 40));
      }
      expect(seenSeqs).toEqual([1, 2]);
    } finally {
      await sub.close();
      await client.close();
      fakeMux.stop();
    }
  });

  test("createNdjsonLineReader handles reused caller buffers and mid-UTF-8 chunk splits", () => {
    const lines: string[] = [];
    const feed = createNdjsonLineReader((line) => lines.push(line));
    const payload = `${JSON.stringify({ text: "🚀 café 日本語" })}\r\n${JSON.stringify({ ok: true })}\n`;
    const bytes = new TextEncoder().encode(payload);

    // Split directly inside the 4-byte 🚀 sequence and overwrite the caller buffer after every push
    const cuts = [1, 10, 12, 16, 22, bytes.length];
    let prev = 0;
    const shared = new Uint8Array(bytes.length);
    for (const cut of cuts) {
      const len = cut - prev;
      shared.set(bytes.subarray(prev, cut), 0);
      feed(shared.subarray(0, len));
      shared.fill(0xff);
      prev = cut;
    }

    expect(lines.length).toBe(2);
    expect(decodeNdjson<{ text: string }>(lines[0]!)).toEqual({ text: "🚀 café 日本語" });
    expect(decodeNdjson<{ ok: boolean }>(lines[1]!)).toEqual({ ok: true });
  });

  test("refuses to hijack a live socket and stop() never unlinks a replaced socket inode", async () => {
    const socketPath = join(tmpdir(), `t3-tern-own-${process.pid}-${Date.now()}.sock`);
    const daemon1 = await startMuxDaemon({ socketPath, idleExitMs: 0 });
    try {
      // A second daemon on the same live socket must fail rather than unlink daemon1
      await expect(startMuxDaemon({ socketPath, idleExitMs: 0 })).rejects.toThrow(
        /already running/i,
      );

      // Simulate an external replacement of the socket file on disk (different inode)
      unlinkSync(socketPath);
      const replacement = Bun.listen<undefined>({
        unix: socketPath,
        socket: {
          data() {},
        },
      });
      try {
        await daemon1.stop();
        // Stopping daemon1 must NOT delete the replacement socket
        expect(existsSync(socketPath)).toBe(true);
      } finally {
        replacement.stop(true);
        if (existsSync(socketPath)) unlinkSync(socketPath);
      }
    } finally {
      await daemon1.stop().catch(() => {});
      if (existsSync(socketPath)) unlinkSync(socketPath);
    }
  });
});
