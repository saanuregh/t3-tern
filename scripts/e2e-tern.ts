#!/usr/bin/env bun
/**
 * Live headless Tern 1.0.3 E2E smoke harness against an isolated throwaway mock T3 Code server.
 *
 * Isolates all state (TERN_CONFIG_DIR, TERN_DAEMON_SOCKET, T3_URL, T3_TOKEN,
 * T3_TERN_ENVS_FILE, T3_TERN_SOCKET, T3_TERN_NO_TOKEN_CACHE) so real user threads,
 * hostnames, ~/.t3/userdata, ~/.config/tern, and OS keyrings are never touched.
 *
 * Usage:
 *   bun scripts/e2e-tern.ts              # run full headless E2E smoke suite
 *   bun scripts/e2e-tern.ts --shots DIR  # also capture dark & light PNG + layout JSON shots
 */

import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { resolveTernBin } from "../src/ui/tern/ternBlocks.ts";

const REPO_DIR = resolve(import.meta.dir, "..");
const MOCK_TOKEN = "e2e-mock-token";
const MOCK_ENV_ID = "env_e2e_mock";
const MOCK_THREAD_ID = "thr_e2e_1";
const MOCK_THREAD_TITLE = "Ship E2E smoke check";
const MOCK_ASSISTANT_TEXT = "All E2E smoke checks are green.";
const MOCK_SCHED_TITLE = "Nightly smoke audit";

function parseCliFlags(argv: readonly string[]): { readonly shotsDir?: string } {
  let shotsDir: string | undefined;
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--shots" && argv[i + 1]) {
      shotsDir = resolve(argv[++i]!);
    }
  }
  return { shotsDir };
}

function startMockT3Server(workspaceRoot: string) {
  const nowIso = new Date().toISOString();
  const nextRunIso = new Date(Date.now() + 30 * 60_000).toISOString();
  const rpcCalls: { readonly tag: string; readonly payload: unknown }[] = [];

  const task = {
    id: "sched_e2e_1",
    title: MOCK_SCHED_TITLE,
    prompt: "Audit dependencies and report regressions.",
    enabled: true,
    schedule: { type: "interval", everyMs: 3_600_000 },
    projectId: "proj_e2e",
    threadId: MOCK_THREAD_ID,
    threadMode: "continue",
    sendMode: "queue",
    workspaceStrategy: { type: "root" },
    modelSelection: { instanceId: "prov_mock", model: "mock-sonnet" },
    runtimeMode: "auto-accept-edits",
    interactionMode: "default",
    createdAt: nowIso,
    updatedAt: nowIso,
    nextRunAt: nextRunIso,
    lastRunAt: nowIso,
    lastRunStatus: "succeeded",
    lastRunError: null,
    runCount: 3,
  };

  const server = Bun.serve<{ readonly authenticated: boolean }>({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req, srv) {
      const url = new URL(req.url);
      if (url.pathname === "/.well-known/t3/environment") {
        return Response.json({
          environmentId: MOCK_ENV_ID,
          label: "e2e-mock-host",
          serverVersion: "0.1.17",
          orchestrationProtocolVersion: 2,
          capabilities: {},
        });
      }
      if (url.pathname === "/api/auth/session") {
        const auth = req.headers.get("authorization") ?? "";
        return Response.json({ authenticated: auth === `Bearer ${MOCK_TOKEN}` });
      }
      if (
        url.pathname === "/api/auth/websocket-ticket/rpc" ||
        url.pathname === "/api/auth/websocket-ticket"
      ) {
        return Response.json({ ticket: "e2e-ws-ticket" });
      }
      if (url.pathname === "/ws") {
        const upgraded = srv.upgrade(req, { data: { authenticated: true } });
        if (upgraded) return undefined;
        return new Response("Upgrade failed", { status: 400 });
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
        const frames = Array.isArray(parsed) ? parsed : [parsed];
        for (const frame of frames) {
          if (!frame || typeof frame !== "object") continue;
          const msg = frame as Record<string, unknown>;
          if (msg._tag === "Ping") {
            ws.send(JSON.stringify({ _tag: "Pong" }));
            continue;
          }
          if (msg._tag !== "Request") continue;
          const reqId = msg.id;
          const tag = String(msg.tag ?? "");
          rpcCalls.push({ tag, payload: msg.payload });

          const sendChunk = (value: unknown) => {
            ws.send(JSON.stringify({ _tag: "Chunk", requestId: reqId, values: [value] }));
          };
          const sendSuccess = (value: unknown) => {
            ws.send(
              JSON.stringify({
                _tag: "Exit",
                requestId: reqId,
                exit: { _tag: "Success", value },
              }),
            );
          };

          if (tag === "subscribeServerConfig") {
            sendChunk({
              type: "snapshot",
              config: {
                providers: [
                  {
                    instanceId: "prov_mock",
                    driver: "anthropic",
                    displayName: "Mock Anthropic",
                    status: "ready",
                    enabled: true,
                    models: [{ slug: "mock-sonnet", name: "Mock Sonnet" }],
                  },
                ],
                keybindings: [],
                issues: [],
                availableEditors: [],
                settings: {},
              },
            });
          } else if (tag === "orchestration.subscribeShell") {
            sendChunk({
              kind: "snapshot",
              snapshot: {
                snapshotSequence: 1,
                projects: [
                  {
                    id: "proj_e2e",
                    title: "demo-app",
                    workspaceRoot,
                    repositoryIdentity: null,
                    defaultModelSelection: { instanceId: "prov_mock", model: "mock-sonnet" },
                    scripts: [],
                    createdAt: nowIso,
                    updatedAt: nowIso,
                  },
                ],
                threads: [
                  {
                    id: MOCK_THREAD_ID,
                    projectId: "proj_e2e",
                    title: MOCK_THREAD_TITLE,
                    modelSelection: { instanceId: "prov_mock", model: "mock-sonnet" },
                    runtimeMode: "auto-accept-edits",
                    interactionMode: "default",
                    branch: "main",
                    worktreePath: workspaceRoot,
                    createdAt: nowIso,
                    updatedAt: nowIso,
                    settledAt: null,
                    settledOverride: null,
                    snoozedUntil: null,
                    pinnedAt: null,
                    archivedAt: null,
                    lastVisitedAt: null,
                    status: "idle",
                    pendingRuntimeRequest: null,
                    latestRun: {
                      id: "run_e2e_1",
                      status: "completed",
                      startedAt: nowIso,
                      completedAt: nowIso,
                    },
                  },
                ],
              },
            });
          } else if (tag === "orchestration.subscribeThread") {
            const userItem = {
              id: "item_u1",
              threadId: MOCK_THREAD_ID,
              runId: "run_e2e_1",
              attemptId: "att_e2e_1",
              nodeId: "node_e2e_1",
              turnOrdinal: 1,
              ordinal: 1,
              type: "user_message",
              status: "completed",
              createdAt: nowIso,
              updatedAt: nowIso,
              text: "Run E2E verification",
              attachments: [],
            };
            const assistantItem = {
              id: "item_a1",
              threadId: MOCK_THREAD_ID,
              runId: "run_e2e_1",
              attemptId: "att_e2e_1",
              nodeId: "node_e2e_1",
              turnOrdinal: 1,
              ordinal: 2,
              type: "assistant_message",
              status: "completed",
              streaming: false,
              createdAt: nowIso,
              updatedAt: nowIso,
              text: MOCK_ASSISTANT_TEXT,
              attachments: [],
            };
            sendChunk({
              kind: "snapshot",
              snapshotSequence: 1,
              projection: {
                updatedAt: nowIso,
                thread: {
                  id: MOCK_THREAD_ID,
                  projectId: "proj_e2e",
                  title: MOCK_THREAD_TITLE,
                  modelSelection: { instanceId: "prov_mock", model: "mock-sonnet" },
                  runtimeMode: "auto-accept-edits",
                  interactionMode: "default",
                  branch: "main",
                  worktreePath: workspaceRoot,
                  createdAt: nowIso,
                  updatedAt: nowIso,
                  settledAt: null,
                  settledOverride: null,
                  snoozedUntil: null,
                  pinnedAt: null,
                  archivedAt: null,
                  lastVisitedAt: null,
                  status: "idle",
                  pendingRuntimeRequest: null,
                },
                runs: [
                  {
                    id: "run_e2e_1",
                    status: "completed",
                    startedAt: nowIso,
                    completedAt: nowIso,
                  },
                ],
                attempts: [],
                nodes: [],
                subagents: [],
                providerSessions: [],
                providerThreads: [],
                providerTurns: [],
                runtimeRequests: [],
                messages: [],
                plans: [],
                turnItems: [userItem, assistantItem],
                visibleTurnItems: [
                  {
                    position: 0,
                    visibility: "local",
                    sourceThreadId: MOCK_THREAD_ID,
                    sourceItemId: userItem.id,
                    item: userItem,
                  },
                  {
                    position: 1,
                    visibility: "local",
                    sourceThreadId: MOCK_THREAD_ID,
                    sourceItemId: assistantItem.id,
                    item: assistantItem,
                  },
                ],
                checkpointScopes: [],
                checkpoints: [],
                contextHandoffs: [],
                contextTransfers: [],
              },
            });
          } else if (tag === "workflows.subscribe") {
            sendChunk({
              _tag: "WorkflowRunsSnapshot",
              runs: [],
              questions: [],
              workflows: [],
            });
          } else if (tag === "scheduledTasks.subscribe") {
            sendChunk({ tasks: [task], timeZone: "UTC" });
          } else if (tag === "scheduledTasks.runNow") {
            task.runCount += 1;
            sendSuccess({ task });
          } else if (tag === "scheduledTasks.setEnabled") {
            const p = (msg.payload ?? {}) as { readonly enabled?: boolean };
            if (typeof p.enabled === "boolean") task.enabled = p.enabled;
            sendSuccess({ task });
          } else {
            sendSuccess({});
          }
        }
      },
    },
  });

  return {
    httpBaseUrl: `http://127.0.0.1:${server.port}`,
    rpcCalls,
    stop: () => server.stop(true),
  };
}

async function runCmd(
  argv: readonly string[],
  env: Record<string, string | undefined>,
  timeoutMs = 15_000,
): Promise<{ readonly code: number; readonly stdout: string; readonly stderr: string }> {
  const proc = Bun.spawn([...argv], {
    cwd: REPO_DIR,
    env,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  const timer = setTimeout(() => {
    try {
      proc.kill("SIGKILL");
    } catch {
      // ignore
    }
  }, timeoutMs);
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

async function waitFor<T>(
  label: string,
  fn: () => Promise<T | null>,
  timeoutMs = 15_000,
  intervalMs = 250,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let lastErr: unknown;
  while (Date.now() < deadline) {
    try {
      const val = await fn();
      if (val !== null) return val;
    } catch (err) {
      lastErr = err;
    }
    await Bun.sleep(intervalMs);
  }
  const detail = lastErr instanceof Error ? ` (${lastErr.message})` : "";
  throw new Error(`Timed out waiting for ${label} after ${timeoutMs}ms${detail}`);
}

async function main(): Promise<void> {
  const { shotsDir } = parseCliFlags(process.argv.slice(2));
  const ternBin = resolveTernBin();
  const ver = await runCmd(
    [ternBin, "--version"],
    process.env as Record<string, string | undefined>,
  );
  if (ver.code !== 0) {
    throw new Error(`Tern CLI unavailable (${ternBin}): ${ver.stderr.trim()}`);
  }
  console.log(`[e2e] Using ${ver.stdout.trim()}`);

  // Short /tmp dir so Unix socket paths always stay well under the 104-byte sun_path limit.
  const tmpRoot = mkdtempSync("/tmp/t3e2e-");
  const envsFile = join(tmpRoot, "envs.json");
  const muxSock = join(tmpRoot, "mux.sock");
  const ternSock = join(tmpRoot, "tern.sock");
  const ternDaemonSock = join(tmpRoot, "tern-d.sock");
  const ternConfigDir = join(tmpRoot, "tern-cfg");
  const ternPluginsDir = join(ternConfigDir, "plugins");
  const shotOut = shotsDir ?? join(tmpRoot, "shots");
  mkdirSync(shotOut, { recursive: true });
  mkdirSync(ternPluginsDir, { recursive: true });
  writeFileSync(envsFile, JSON.stringify({ version: 1, environments: [] }), "utf8");
  writeFileSync(join(ternPluginsDir, "t3code.path"), `${join(REPO_DIR, "plugin")}\n`, "utf8");

  const mock = startMockT3Server(tmpRoot);
  // Always invoke the current working-tree CLI with isolated env exported cleanly for shell panes.
  const cliShim = join(tmpRoot, "t3-tern-dev.sh");
  writeFileSync(
    cliShim,
    [
      "#!/bin/sh",
      `export T3_URL=${JSON.stringify(mock.httpBaseUrl)}`,
      `export T3_TOKEN=${JSON.stringify(MOCK_TOKEN)}`,
      `export T3_TERN_ENVS_FILE=${JSON.stringify(envsFile)}`,
      `export T3_TERN_SOCKET=${JSON.stringify(muxSock)}`,
      "export T3_TERN_NO_TOKEN_CACHE=1",
      `exec ${JSON.stringify(process.execPath)} run ${JSON.stringify(join(REPO_DIR, "src", "cli.tsx"))} "$@"`,
      "",
    ].join("\n"),
    "utf8",
  );
  chmodSync(cliShim, 0o755);

  const isolatedEnv: Record<string, string | undefined> = {
    ...process.env,
    TERN_CONFIG_DIR: ternConfigDir,
    TERN_DAEMON_SOCKET: ternDaemonSock,
    T3_URL: mock.httpBaseUrl,
    T3_TOKEN: MOCK_TOKEN,
    T3_TERN_ENVS_FILE: envsFile,
    T3_TERN_SOCKET: muxSock,
    T3_TERN_NO_TOKEN_CACHE: "1",
    T3_TERN_BIN: cliShim,
    T3_TERN_CLI: join(REPO_DIR, "src", "cli.tsx"),
    STENCIL_GPU: process.env.STENCIL_GPU ?? "cpu",
  };

  let ternProc: Bun.Subprocess<"ignore", "pipe", "pipe"> | null = null;
  const ctl = (args: readonly string[], timeoutMs = 10_000) =>
    runCmd([ternBin, "ctl", "--control", ternSock, ...args], isolatedEnv, timeoutMs);

  const waitForPrompt = (label: string, timeoutMs = 10_000) =>
    waitFor(
      label,
      async () => {
        const res = await ctl(["state"], 5_000);
        if (res.code !== 0) return null;
        const parsed = JSON.parse(res.stdout) as {
          readonly focused?: { readonly prompt?: boolean };
        };
        return parsed.focused?.prompt === true ? true : null;
      },
      timeoutMs,
      200,
    );

  const waitForBoxes = (
    label: string,
    expectedSubstrings: readonly string[],
    timeoutMs = 15_000,
  ) => {
    let lastOut = "";
    return waitFor(
      label,
      async () => {
        const res = await ctl(["boxes"], 5_000);
        if (res.code !== 0) return null;
        lastOut = res.stdout;
        if (expectedSubstrings.every((needle) => res.stdout.includes(needle))) {
          return res.stdout;
        }
        return null;
      },
      timeoutMs,
      250,
    ).catch((err) => {
      const missing = expectedSubstrings.filter((s) => !lastOut.includes(s));
      const textLines = lastOut
        .split("\n")
        .filter((l) => l.includes('"'))
        .slice(-20)
        .join("\n");
      throw new Error(
        `${err instanceof Error ? err.message : String(err)} (missing: ${missing.join(", ")})\nLast box text:\n${textLines}`,
      );
    });
  };

  try {
    // 1. Verify CLI + mux daemon end-to-end against the isolated mock T3 server
    const checkRes = await runCmd([cliShim, "check"], isolatedEnv);
    if (checkRes.code !== 0) {
      throw new Error(`t3-tern check failed:\n${checkRes.stdout}\n${checkRes.stderr}`);
    }
    if (!checkRes.stdout.includes(MOCK_THREAD_TITLE)) {
      throw new Error(`t3-tern check missing mock thread title:\n${checkRes.stdout}`);
    }
    console.log(`[e2e] 1/5 t3-tern check OK (isolated mock T3 server)`);

    // 2. Verify Tern discovers our plugin in the isolated config dir
    const plugRes = await runCmd([ternBin, "plugin", "list"], isolatedEnv);
    if (plugRes.code !== 0 || !plugRes.stdout.includes("t3code")) {
      throw new Error(
        `tern plugin list did not report t3code:\n${plugRes.stdout}\n${plugRes.stderr}`,
      );
    }
    console.log(`[e2e] 2/5 Tern plugin discovery OK (t3code ready)`);

    // 3. Launch headless Tern session with control socket
    ternProc = Bun.spawn([ternBin, "serve", "--control", ternSock, "--out", shotOut, REPO_DIR], {
      cwd: REPO_DIR,
      env: isolatedEnv,
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
    });

    await waitFor("tern serve ready", async () => {
      if (ternProc!.exitCode !== null) {
        const stderr = await new Response(ternProc!.stderr).text();
        throw new Error(`tern serve exited early (${ternProc!.exitCode}): ${stderr}`);
      }
      const res = await ctl(["ready"], 5_000);
      return res.code === 0 ? true : null;
    });
    await waitForPrompt("initial shell prompt");
    console.log(`[e2e] 3/5 Headless tern serve ready (${ternSock})`);

    // 4. Launch Scheduled Tasks tab inside Tern, verify rendered TSP boxes + interactive RPCs
    await ctl(["type", JSON.stringify(`${cliShim} schedules`)], 5_000);
    await ctl(["key", "Enter"], 5_000);
    await waitForBoxes("Scheduled Tasks TSP surface", [
      "Scheduled Tasks",
      MOCK_SCHED_TITLE,
      "Every 1h",
    ]);
    await ctl(["key", "r"], 5_000);
    await waitFor("scheduledTasks.runNow RPC", async () =>
      mock.rpcCalls.some((c) => c.tag === "scheduledTasks.runNow") ? true : null,
    );
    await ctl(["key", "Space"], 5_000);
    await waitFor("scheduledTasks.setEnabled RPC", async () =>
      mock.rpcCalls.some((c) => c.tag === "scheduledTasks.setEnabled") ? true : null,
    );
    if (shotsDir) {
      await ctl(["appearance", "dark"], 5_000);
      await ctl(["shot", "e2e-schedules-dark"], 10_000);
      await ctl(["appearance", "light"], 5_000);
      await ctl(["shot", "e2e-schedules-light"], 10_000);
    }
    await ctl(["key", "q"], 5_000);
    await waitForPrompt("shell prompt after closing schedules");
    console.log(`[e2e] 4/5 Scheduled Tasks TSP surface + runNow/setEnabled interactive RPCs OK`);

    // 5. Launch Thread Tab inside Tern, verify transcript TSP rendering in dark & light themes
    await ctl(["type", JSON.stringify(`${cliShim} thread ${MOCK_THREAD_ID} --pinned`)], 5_000);
    await ctl(["key", "Enter"], 5_000);
    await waitForBoxes("Thread Tab TSP surface", [MOCK_THREAD_TITLE, MOCK_ASSISTANT_TEXT]);
    if (shotsDir) {
      await ctl(["appearance", "dark"], 5_000);
      await ctl(["shot", "e2e-thread-dark"], 10_000);
      await ctl(["appearance", "light"], 5_000);
      await ctl(["shot", "e2e-thread-light"], 10_000);
    }
    console.log(`[e2e] 5/5 Thread Tab TSP surface rendered "${MOCK_THREAD_TITLE}" OK`);

    await ctl(["quit"], 5_000).catch(() => {});
    console.log(`[e2e] PASS — all live headless Tern 1.0.3 smoke checks succeeded.`);
  } finally {
    if (ternProc && ternProc.exitCode === null) {
      await ctl(["quit"], 2_000).catch(() => {});
      await Promise.race([ternProc.exited, Bun.sleep(1_500)]);
      if (ternProc.exitCode === null) {
        try {
          ternProc.kill("SIGKILL");
        } catch {
          // ignore
        }
      }
    }
    await runCmd([cliShim, "daemon", "stop", "--socket", muxSock], isolatedEnv, 5_000).catch(
      () => {},
    );
    await runCmd([ternBin, "daemon", "stop", "--socket", ternDaemonSock], isolatedEnv, 5_000).catch(
      () => {},
    );
    mock.stop();
    rmSync(tmpRoot, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(`[e2e] FAIL: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
