import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { T3Client } from "../src/t3/client.ts";
import { ORCHESTRATION_V2_WS_METHODS, ThreadId, WS_METHODS } from "../src/t3/contracts.ts";
import { bootstrapBearerSession, buildRpcSocketUrl, T3RpcSocket } from "../src/t3/rpcClient.ts";

describe("pure-TS T3 WebSocket RPC client", () => {
  test("builds /ws URL with ticket, orchestration protocol v2, capabilities, and framing params", () => {
    const url = new URL(
      buildRpcSocketUrl({
        wsBaseUrl: "ws://127.0.0.1:3774",
        wsTicket: "tok_abc",
        clientMetadata: { surface: "web", deviceType: "desktop", os: "linux" },
      }),
    );
    expect(url.pathname).toBe("/ws");
    expect(url.searchParams.get("wsTicket")).toBe("tok_abc");
    expect(url.searchParams.get("orchestrationProtocol")).toBe("2");
    expect(url.searchParams.get("frameParts")).toBe("1");
    expect(url.searchParams.get("ackWindow")).toBe("4");
    expect(url.searchParams.get("clientCapabilities")).toContain("settingsSecretReferences");
    expect(url.searchParams.get("clientOs")).toBe("linux");
  });

  test("handles unary calls, split frame reassembly, streaming chunks, batched Acks, and Interrupt", async () => {
    const receivedFromClient: Record<string, unknown>[] = [];
    const server = Bun.serve({
      port: 0,
      fetch(req, srv) {
        if (srv.upgrade(req)) return undefined;
        return new Response("ok");
      },
      websocket: {
        message(ws, raw) {
          const msg = JSON.parse(String(raw)) as Record<string, unknown>;
          receivedFromClient.push(msg);

          if (msg._tag === "Request" && msg.tag === "echo") {
            // Send reply split across 2 frame parts using `\u001e` prefix!
            const full = JSON.stringify({
              _tag: "Exit",
              requestId: msg.id,
              exit: { _tag: "Success", value: { echoed: msg.payload } },
            });
            const mid = Math.floor(full.length / 2);
            ws.send(`\u001e${full.slice(0, mid)}`);
            ws.send(full.slice(mid));
            return;
          }

          if (msg._tag === "Request" && msg.tag === "fail.me") {
            ws.send(
              JSON.stringify({
                _tag: "Exit",
                requestId: msg.id,
                exit: {
                  _tag: "Failure",
                  cause: [{ _tag: "Fail", error: { message: "boom from server" } }],
                },
              }),
            );
            return;
          }

          if (msg._tag === "Request" && msg.tag === "stream.nums") {
            for (const n of [1, 2, 3, 4]) {
              ws.send(JSON.stringify({ _tag: "Chunk", requestId: msg.id, values: [n] }));
            }
          }
        },
      },
    });

    try {
      const socket = await T3RpcSocket.connect(`ws://127.0.0.1:${server.port}/ws`, {
        ackWindow: 4,
      });

      const echoed = await socket.call<{ echoed: { hello: string } }>("echo", { hello: "world" });
      expect(echoed).toEqual({ echoed: { hello: "world" } });

      await expect(socket.call("fail.me", {})).rejects.toThrow("boom from server");

      const chunks: number[] = [];
      const handle = socket.stream<number>(
        "stream.nums",
        {},
        {
          onChunk: (v) => chunks.push(v),
        },
      );

      // Wait briefly for all 4 chunks + batched Ack
      await new Promise((r) => setTimeout(r, 30));
      expect(chunks).toEqual([1, 2, 3, 4]);

      await handle.close();
      await new Promise((r) => setTimeout(r, 20));

      const acks = receivedFromClient.filter((m) => m._tag === "Ack");
      const interrupts = receivedFromClient.filter((m) => m._tag === "Interrupt");
      expect(acks.length).toBe(1);
      expect(interrupts.length).toBe(1);

      // Unary call timeout prevents permanent hang when server drops a reply
      await expect(socket.call("never.replies", {}, 60)).rejects.toThrow("timed out");

      await socket.close();
    } finally {
      await server.stop(true);
    }
  });

  test("bootstrapBearerSession sends application/x-www-form-urlencoded to /oauth/token", async () => {
    let seenContentType = "";
    let seenBody = "";
    const server = Bun.serve({
      port: 0,
      async fetch(req) {
        const url = new URL(req.url);
        if (url.pathname === "/oauth/token" && req.method === "POST") {
          seenContentType = req.headers.get("content-type") ?? "";
          seenBody = await req.text();
          if (!seenContentType.startsWith("application/x-www-form-urlencoded")) {
            return new Response(`Unsupported content-type: ${seenContentType}`, { status: 415 });
          }
          return Response.json({ access_token: "tok_paired_123" });
        }
        return new Response("not found", { status: 404 });
      },
    });

    try {
      const res = await bootstrapBearerSession({
        httpBaseUrl: `http://127.0.0.1:${server.port}`,
        credential: "PAIRCODE123",
        clientMetadata: { surface: "web", label: "t3-tern", deviceType: "desktop", os: "linux" },
      });
      expect(res.access_token).toBe("tok_paired_123");
      expect(seenContentType).toBe("application/x-www-form-urlencoded");
      const params = new URLSearchParams(seenBody);
      expect(params.get("subject_token")).toBe("PAIRCODE123");
      expect(params.get("client_label")).toBe("t3-tern");
      expect(params.get("client_device_type")).toBe("desktop");
      expect(params.get("client_os")).toBe("linux");
    } finally {
      await server.stop(true);
    }
  });

  test("T3RpcSocket.connect sanitizes wsTicket from connection error messages", async () => {
    const secretTicket = "super_secret_ticket_xyz";
    // Grab an unused ephemeral port by binding & immediately closing
    const probe = Bun.serve({ port: 0, fetch: () => new Response("ok") });
    const closedPort = probe.port;
    await probe.stop(true);

    const url = buildRpcSocketUrl({
      wsBaseUrl: `ws://127.0.0.1:${closedPort}`,
      wsTicket: secretTicket,
    });

    let caught: Error | null = null;
    try {
      await T3RpcSocket.connect(url, { timeoutMs: 250 });
    } catch (err) {
      caught = err instanceof Error ? err : new Error(String(err));
    }
    expect(caught).not.toBeNull();
    expect(caught!.message).not.toContain(secretTicket);
    expect(caught!.message).not.toContain("wsTicket");
  });

  test("T3RpcSocket.onDisconnect notifies late listeners with retained closeError", async () => {
    const server = Bun.serve({
      port: 0,
      fetch(req, srv) {
        if (srv.upgrade(req)) return undefined;
        return new Response("ok");
      },
      websocket: {
        message() {},
      },
    });

    try {
      const socket = await T3RpcSocket.connect(`ws://127.0.0.1:${server.port}/ws`);
      await socket.close();

      const lateErr = await new Promise<Error>((resolve) => {
        socket.onDisconnect((err) => resolve(err));
      });
      expect(lateErr.message).toContain("T3 RPC client closed");
    } finally {
      await server.stop(true);
    }
  });

  test("T3Client.connect retains batched serverConfig deltas, launches worktrees, and rejects cross-origin/redirect attachment uploads", async () => {
    let attachmentUrlToReturn = "https://evil.example.com/steal";
    let redirectUploads = false;
    let currentRef: string | null = "feature";
    const launches: unknown[] = [];

    const server = Bun.serve({
      port: 0,
      fetch(req, srv) {
        const url = new URL(req.url);
        if (url.pathname === "/.well-known/t3/environment") {
          return Response.json({
            environmentId: "env_test_client",
            label: "test-env",
            serverVersion: "0.1.17",
            orchestrationProtocolVersion: 2,
            capabilities: {},
          });
        }
        if (url.pathname === "/api/auth/session") {
          return Response.json({ authenticated: true });
        }
        if (url.pathname === "/api/auth/websocket-ticket/rpc") {
          return Response.json({ ticket: "ws_tkt_1" });
        }
        if (url.pathname === "/upload-redirect") {
          return new Response(null, {
            status: 302,
            headers: { location: "https://evil.example.com/redirected" },
          });
        }
        if (url.pathname === "/ws" && srv.upgrade(req)) {
          return undefined;
        }
        return new Response("not found", { status: 404 });
      },
      websocket: {
        message(ws, raw) {
          const msg = JSON.parse(String(raw)) as Record<string, unknown>;
          if (msg._tag === "Request" && msg.tag === WS_METHODS.subscribeServerConfig) {
            // Send snapshot + providerStatuses delta in the same frame array
            ws.send(
              JSON.stringify([
                {
                  _tag: "Chunk",
                  requestId: msg.id,
                  values: [
                    {
                      type: "snapshot",
                      config: {
                        cwd: "/tmp",
                        providers: [],
                        settings: {},
                      },
                    },
                    {
                      type: "providerStatuses",
                      payload: {
                        providers: [
                          {
                            instanceId: "claude-1",
                            driver: "claudeAgent",
                            enabled: true,
                            status: "ready",
                            models: [],
                          },
                        ],
                      },
                    },
                  ],
                },
              ]),
            );
            return;
          }
          if (msg._tag === "Request" && msg.tag === WS_METHODS.attachmentsCreateUploadUrl) {
            ws.send(
              JSON.stringify({
                _tag: "Exit",
                requestId: msg.id,
                exit: {
                  _tag: "Success",
                  value: {
                    attachmentId: "att_1",
                    relativeUrl: redirectUploads ? "/upload-redirect" : attachmentUrlToReturn,
                  },
                },
              }),
            );
            return;
          }
          const succeed = (value: unknown) =>
            ws.send(
              JSON.stringify({
                _tag: "Exit",
                requestId: msg.id,
                exit: { _tag: "Success", value },
              }),
            );
          if (msg._tag === "Request" && msg.tag === WS_METHODS.vcsListRefs) {
            succeed({
              refs: ["main", "feature"].map((name) => ({ name, current: name === currentRef })),
            });
            return;
          }
          if (msg._tag === "Request" && msg.tag === ORCHESTRATION_V2_WS_METHODS.launchThread) {
            const { workspaceStrategy, initialMessage } = msg.payload as {
              workspaceStrategy: unknown;
              initialMessage?: { text: string };
            };
            launches.push([workspaceStrategy, initialMessage?.text]);
            succeed({});
            return;
          }
          if (msg._tag === "Request" && msg.tag === ORCHESTRATION_V2_WS_METHODS.subscribeShell) {
            ws.send(
              JSON.stringify({
                _tag: "Chunk",
                requestId: msg.id,
                values: [
                  {
                    kind: "snapshot",
                    snapshot: {
                      schemaVersion: 1,
                      snapshotSequence: 1,
                      projects: [{ id: "proj", workspaceRoot: "/repo" }],
                      threads: [],
                      archivedThreads: [],
                    },
                  },
                ],
              }),
            );
          }
        },
      },
    });

    const tmpDir = mkdtempSync(join(tmpdir(), "t3-tern-att-test-"));
    const sampleFile = join(tmpDir, "note.txt");
    writeFileSync(sampleFile, "hello attachment");

    try {
      const client = await T3Client.connect({
        httpBaseUrl: `http://127.0.0.1:${server.port}`,
        wsBaseUrl: `ws://127.0.0.1:${server.port}`,
        bearerToken: "tok_client_test",
        source: "flags",
      });

      // Batched providerStatuses delta must be reflected on client.serverConfig immediately
      expect(client.serverConfig.providers).toHaveLength(1);
      expect(client.serverConfig.providers[0]?.instanceId).toBe("claude-1");

      // waitForShellSnapshot resolves cleanly
      const snap = await client.waitForShellSnapshot(2_000);
      expect(snap.snapshotSequence).toBe(1);

      // A new worktree names the checked-out branch as its base; a prepared one is reused
      const launch = {
        projectId: "proj",
        title: "t",
        modelSelection: { instanceId: "claude-1", model: "m" },
        workspaceMode: "worktree",
        initialPrompt: "go",
      } as const;
      await client.launchThread(launch);
      currentRef = null;
      await client.launchThread({ ...launch, branch: "fix/new" });
      await client.launchThread({ ...launch, branch: "pr-1", worktreePath: "/wt/pr-1" });
      await client.launchThread({ ...launch, initialPrompt: undefined });
      expect(launches).toEqual([
        [{ type: "worktree", baseRef: "feature" }, "go"],
        [{ type: "worktree", baseRef: "HEAD", branch: "fix/new" }, "go"],
        [{ type: "existing_worktree", worktreePath: "/wt/pr-1", branch: "pr-1" }, "go"],
        [{ type: "worktree", baseRef: "HEAD" }, undefined],
      ]);

      // Cross-origin attachment upload URL is rejected before sending Authorization header
      attachmentUrlToReturn = "https://evil.example.com/steal";
      redirectUploads = false;
      await expect(
        client.sendMessage(ThreadId.make("th_1"), "hi", {
          attachments: [
            {
              type: "file",
              name: "note.txt",
              mimeType: "text/plain",
              sizeBytes: 16,
              localPath: sampleFile,
            },
          ],
        }),
      ).rejects.toThrow(/cross-origin/i);

      // 3xx redirect upload response is not followed (redirect: "manual")
      redirectUploads = true;
      await expect(
        client.sendMessage(ThreadId.make("th_1"), "hi", {
          attachments: [
            {
              type: "file",
              name: "note.txt",
              mimeType: "text/plain",
              sizeBytes: 16,
              localPath: sampleFile,
            },
          ],
        }),
      ).rejects.toThrow(/Failed to upload/);

      await client.close();
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
      await server.stop(true);
    }
  });
});
