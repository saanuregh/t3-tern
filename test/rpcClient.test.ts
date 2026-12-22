import { describe, expect, test } from "bun:test";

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
      server.stop(true);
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
      server.stop(true);
    }
  });
});
