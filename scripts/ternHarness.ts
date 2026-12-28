/**
 * Shared harness for scripts that drive a headless Tern against a throwaway mock T3 Code server.
 *
 * All state lives in one temporary directory (Tern config and daemon, T3 home, saved hosts, mux socket),
 * so real threads, hostnames, ~/.t3, ~/.config/tern, and OS keyrings are never touched.
 */

import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { resolveTernBin } from "../src/ui/tern/ternBlocks.ts";

export const REPO_DIR = resolve(import.meta.dir, "..");
export const PLUGIN_DIR = join(REPO_DIR, "plugin");
const CLI_PATH = join(REPO_DIR, "src", "cli.tsx");
const MOCK_TOKEN = "mock-token";

export interface MockRpcReply {
  readonly chunk: (value: unknown) => void;
  readonly success: (value: unknown) => void;
}

export interface MockT3ServerOptions {
  readonly environment: Readonly<Record<string, unknown>>;
  readonly onRequest: (tag: string, payload: unknown, reply: MockRpcReply) => void;
}

interface CmdResult {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

export interface TernHarness {
  readonly ternBin: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  /** Runs the working-tree CLI with the isolated environment. */
  readonly cliShim: string;
  /** Starts headless Tern and waits for its first shell prompt. `ctl` works from then on. */
  readonly serve: () => Promise<void>;
  /** Sends one control command to Tern and returns its reply; throws when Tern refuses it. */
  readonly ctl: (args: readonly string[], timeoutMs?: number) => Promise<string>;
  readonly runInShell: (command: string) => Promise<void>;
  readonly waitForPrompt: (label: string) => Promise<void>;
  readonly waitForBoxes: (label: string, expected: readonly string[]) => Promise<void>;
  /** Captures the window and returns the PNG path. */
  readonly shot: (name: string, appearance: "dark" | "light") => Promise<string>;
}

function startMockT3Server(options: MockT3ServerOptions) {
  return Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req, srv) {
      const { pathname } = new URL(req.url);
      if (pathname === "/.well-known/t3/environment") return Response.json(options.environment);
      if (pathname === "/api/auth/session") {
        const authenticated = req.headers.get("authorization") === `Bearer ${MOCK_TOKEN}`;
        return Response.json({ authenticated });
      }
      if (
        pathname === "/api/auth/websocket-ticket/rpc" ||
        pathname === "/api/auth/websocket-ticket"
      ) {
        return Response.json({ ticket: "mock-ws-ticket" });
      }
      if (pathname === "/ws") {
        return srv.upgrade(req) ? undefined : new Response("Upgrade failed", { status: 400 });
      }
      return new Response("Not found", { status: 404 });
    },
    websocket: {
      message(ws, raw) {
        const text = typeof raw === "string" ? raw : new TextDecoder().decode(raw);
        let parsed: unknown;
        try {
          parsed = JSON.parse(text);
        } catch {
          return;
        }
        for (const frame of Array.isArray(parsed) ? parsed : [parsed]) {
          if (!frame || typeof frame !== "object") continue;
          const msg = frame as Record<string, unknown>;
          if (msg._tag === "Ping") {
            ws.send(JSON.stringify({ _tag: "Pong" }));
            continue;
          }
          if (msg._tag !== "Request") continue;
          const requestId = msg.id;
          options.onRequest(String(msg.tag ?? ""), msg.payload, {
            chunk: (value) =>
              ws.send(JSON.stringify({ _tag: "Chunk", requestId, values: [value] })),
            success: (value) =>
              ws.send(
                JSON.stringify({ _tag: "Exit", requestId, exit: { _tag: "Success", value } }),
              ),
          });
        }
      },
    },
  });
}

export async function runCmd(
  argv: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
  timeoutMs = 15_000,
): Promise<CmdResult> {
  const proc = Bun.spawn([...argv], {
    cwd: REPO_DIR,
    env,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  const timer = setTimeout(() => proc.kill("SIGKILL"), timeoutMs);
  try {
    const [stdout, stderr, code] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    return { code, stdout, stderr };
  } finally {
    clearTimeout(timer);
  }
}

export async function waitFor(
  label: string,
  fn: () => Promise<boolean>,
  timeoutMs = 15_000,
  intervalMs = 250,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let lastErr: unknown;
  while (Date.now() < deadline) {
    try {
      if (await fn()) return;
      lastErr = undefined;
    } catch (err) {
      lastErr = err;
    }
    await Bun.sleep(intervalMs);
  }
  throw new Error(`Timed out waiting for ${label} after ${timeoutMs}ms`, { cause: lastErr });
}

/** Sets up an isolated Tern and mock T3 server, runs `body`, and always tears both down. */
export async function withTernHarness(
  mockOptions: MockT3ServerOptions,
  body: (harness: TernHarness) => Promise<void>,
): Promise<void> {
  const ternBin = resolveTernBin();
  // Short /tmp dir so Unix socket paths always stay well under the 104-byte sun_path limit.
  const tmpRoot = mkdtempSync("/tmp/t3e2e-");
  const ternSock = join(tmpRoot, "tern.sock");
  const ternDaemonSock = join(tmpRoot, "tern-d.sock");
  const muxSock = join(tmpRoot, "mux.sock");
  const envsFile = join(tmpRoot, "envs.json");
  const ternConfigDir = join(tmpRoot, "tern-cfg");
  const t3Home = join(tmpRoot, "t3-home");
  const cliShim = join(tmpRoot, "t3-tern-dev.sh");

  const mock = startMockT3Server(mockOptions);
  const mockUrl = `http://127.0.0.1:${mock.port}`;

  mkdirSync(join(ternConfigDir, "plugins"), { recursive: true });
  mkdirSync(join(t3Home, "userdata"), { recursive: true });
  writeFileSync(join(ternConfigDir, "plugins", "t3code.path"), `${PLUGIN_DIR}\n`);
  writeFileSync(envsFile, JSON.stringify({ version: 1, environments: [] }));
  // `status-stream` (the sidebar) ignores T3_URL and discovers the server from T3CODE_HOME.
  writeFileSync(
    join(t3Home, "userdata", "server-runtime.json"),
    JSON.stringify({ origin: mockUrl, pid: process.pid }),
  );

  const cliEnv = {
    T3_URL: mockUrl,
    T3_TOKEN: MOCK_TOKEN,
    T3CODE_HOME: t3Home,
    T3_TERN_ENVS_FILE: envsFile,
    T3_TERN_SOCKET: muxSock,
    T3_TERN_NO_TOKEN_CACHE: "1",
  };
  // Exported in the shim too, because shell panes may not inherit Tern's environment.
  writeFileSync(
    cliShim,
    [
      "#!/bin/sh",
      ...Object.entries(cliEnv).map(([k, v]) => `export ${k}=${JSON.stringify(v)}`),
      `cd ${JSON.stringify(REPO_DIR)} || exit 1`,
      `exec ${JSON.stringify(process.execPath)} run ${JSON.stringify(CLI_PATH)} "$@"`,
      "",
    ].join("\n"),
  );
  chmodSync(cliShim, 0o755);

  const env: Record<string, string | undefined> = {
    ...process.env,
    ...cliEnv,
    TERN_CONFIG_DIR: ternConfigDir,
    TERN_DAEMON_SOCKET: ternDaemonSock,
    T3_TERN_BIN: cliShim,
    T3_TERN_CLI: CLI_PATH,
    STENCIL_GPU: process.env.STENCIL_GPU ?? "cpu",
  };

  const ctl = async (args: readonly string[], timeoutMs = 10_000): Promise<string> => {
    const res = await runCmd([ternBin, "ctl", "--control", ternSock, ...args], env, timeoutMs);
    if (res.code !== 0 || res.stdout.startsWith('{"ok":false')) {
      const detail = (res.stderr || res.stdout).trim().slice(0, 500);
      throw new Error(`tern ctl ${args.join(" ")} failed (exit ${res.code}): ${detail}`);
    }
    return res.stdout;
  };

  const waitForPrompt = (label: string) =>
    waitFor(
      label,
      async () => {
        const state = JSON.parse(await ctl(["state"], 5_000)) as {
          readonly focused?: { readonly prompt?: boolean };
        };
        return state.focused?.prompt === true;
      },
      10_000,
      200,
    );

  const waitForBoxes = async (label: string, expected: readonly string[]) => {
    let lastOut = "";
    try {
      await waitFor(label, async () => {
        lastOut = await ctl(["boxes"], 5_000);
        return expected.every((needle) => lastOut.includes(needle));
      });
    } catch (err) {
      const missing = expected.filter((s) => !lastOut.includes(s)).join(", ");
      const shown = [...lastOut.matchAll(/\\"(.+?)\\"/g)].map((m) => m[1]).slice(-20);
      throw new Error(
        `${label} never appeared (missing: ${missing})\nLast box text:\n${shown.join("\n")}`,
        { cause: err },
      );
    }
  };

  let ternProc: Bun.Subprocess<"ignore", "ignore", "pipe"> | null = null;

  const harness: TernHarness = {
    ternBin,
    env,
    cliShim,
    ctl,
    waitForPrompt,
    waitForBoxes,
    async serve() {
      const proc = Bun.spawn(
        [ternBin, "serve", "--control", ternSock, "--out", join(tmpRoot, "shots"), REPO_DIR],
        { cwd: REPO_DIR, env, stdin: "ignore", stdout: "ignore", stderr: "pipe" },
      );
      ternProc = proc;
      await Promise.race([
        waitFor("tern serve ready", async () => (await ctl(["ready"], 5_000)).length > 0),
        proc.exited.then(async (code) => {
          const stderr = await new Response(proc.stderr).text();
          throw new Error(`tern serve exited early (${code}): ${stderr.slice(-2_000)}`);
        }),
      ]);
      await waitForPrompt("initial shell prompt");
    },
    async runInShell(command) {
      await ctl(["type", JSON.stringify(command)], 5_000);
      await ctl(["key", "Enter"], 5_000);
    },
    async shot(name, appearance) {
      await ctl(["appearance", appearance], 5_000);
      await ctl(["wait", "500"], 5_000);
      const reply = JSON.parse(await ctl(["shot", name])) as { readonly png: string };
      return reply.png;
    },
  };

  try {
    await body(harness);
  } finally {
    const proc = ternProc as Bun.Subprocess<"ignore", "ignore", "pipe"> | null;
    if (proc && proc.exitCode === null) {
      await ctl(["quit"], 2_000).catch(() => {});
      await Promise.race([proc.exited, Bun.sleep(1_500)]);
      if (proc.exitCode === null) proc.kill("SIGKILL");
    }
    await runCmd([cliShim, "daemon", "stop", "--socket", muxSock], env, 5_000).catch(() => {});
    await runCmd([ternBin, "daemon", "stop", "--socket", ternDaemonSock], env, 5_000).catch(
      () => {},
    );
    await mock.stop(true);
    rmSync(tmpRoot, { recursive: true, force: true });
  }
}
