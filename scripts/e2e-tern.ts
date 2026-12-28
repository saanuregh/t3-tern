#!/usr/bin/env bun
/**
 * Live headless Tern E2E smoke test against an isolated throwaway mock T3 Code server
 * (see `ternHarness.ts` for the isolation).
 *
 * Usage:
 *   bun scripts/e2e-tern.ts              # run full headless E2E smoke suite
 *   bun scripts/e2e-tern.ts --shots DIR  # also capture dark & light PNG shots
 */

import { copyFileSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  type MockRpcReply,
  REPO_DIR,
  type TernHarness,
  runCmd,
  waitFor,
  withTernHarness,
} from "./ternHarness.ts";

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

function createMockT3(workspaceRoot: string) {
  const nowIso = new Date().toISOString();
  const nextRunIso = new Date(Date.now() + 30 * 60_000).toISOString();
  const rpcTags: string[] = [];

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

  const onRequest = (tag: string, payload: unknown, reply: MockRpcReply): void => {
    rpcTags.push(tag);
    if (tag === "subscribeServerConfig") {
      reply.chunk({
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
      reply.chunk({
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
      reply.chunk({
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
      reply.chunk({
        _tag: "WorkflowRunsSnapshot",
        runs: [],
        questions: [],
        workflows: [],
      });
    } else if (tag === "scheduledTasks.subscribe") {
      reply.chunk({ tasks: [task], timeZone: "UTC" });
    } else if (tag === "scheduledTasks.runNow") {
      task.runCount += 1;
      reply.success({ task });
    } else if (tag === "scheduledTasks.setEnabled") {
      const p = (payload ?? {}) as { readonly enabled?: boolean };
      if (typeof p.enabled === "boolean") task.enabled = p.enabled;
      reply.success({ task });
    } else {
      reply.success({});
    }
  };

  return {
    environment: {
      environmentId: MOCK_ENV_ID,
      label: "e2e-mock-host",
      serverVersion: "0.1.17",
      orchestrationProtocolVersion: 2,
      capabilities: {},
    },
    onRequest,
    rpcTags,
  };
}

async function runSmokeChecks(
  tern: TernHarness,
  rpcTags: readonly string[],
  shotsDir: string | undefined,
): Promise<void> {
  const captureShots = async (name: string): Promise<void> => {
    if (!shotsDir) return;
    for (const appearance of ["dark", "light"] as const) {
      const file = `${name}-${appearance}`;
      copyFileSync(await tern.shot(file, appearance), join(shotsDir, `${file}.png`));
    }
  };

  // 1. Verify CLI + mux daemon end-to-end against the isolated mock T3 server
  const checkRes = await runCmd([tern.cliShim, "check"], tern.env);
  if (checkRes.code !== 0) {
    throw new Error(`t3-tern check failed:\n${checkRes.stdout}\n${checkRes.stderr}`);
  }
  if (!checkRes.stdout.includes(MOCK_THREAD_TITLE)) {
    throw new Error(`t3-tern check missing mock thread title:\n${checkRes.stdout}`);
  }
  console.log(`[e2e] 1/5 t3-tern check OK (isolated mock T3 server)`);

  // 2. Verify Tern discovers our plugin in the isolated config dir
  const plugRes = await runCmd([tern.ternBin, "plugin", "list"], tern.env);
  if (plugRes.code !== 0 || !plugRes.stdout.includes("t3code")) {
    throw new Error(
      `tern plugin list did not report t3code:\n${plugRes.stdout}\n${plugRes.stderr}`,
    );
  }
  console.log(`[e2e] 2/5 Tern plugin discovery OK (t3code ready)`);

  // 3. Launch headless Tern session with control socket
  await tern.serve();
  console.log(`[e2e] 3/5 Headless tern serve ready`);

  // 4. Launch Scheduled Tasks tab inside Tern, verify rendered TSP boxes + interactive RPCs
  await tern.runInShell(`${tern.cliShim} schedules`);
  await tern.waitForBoxes("Scheduled Tasks TSP surface", [
    "Scheduled Tasks",
    MOCK_SCHED_TITLE,
    "Every 1h",
  ]);
  await tern.ctl(["key", "r"]);
  await waitFor("scheduledTasks.runNow RPC", async () => rpcTags.includes("scheduledTasks.runNow"));
  await tern.ctl(["key", "Space"]);
  await waitFor("scheduledTasks.setEnabled RPC", async () =>
    rpcTags.includes("scheduledTasks.setEnabled"),
  );
  await captureShots("e2e-schedules");
  await tern.ctl(["key", "q"]);
  await tern.waitForPrompt("shell prompt after closing schedules");
  console.log(`[e2e] 4/5 Scheduled Tasks TSP surface + runNow/setEnabled interactive RPCs OK`);

  // 5. Launch Thread Tab inside Tern, verify transcript TSP rendering in dark & light themes.
  // On Tern 1.0.6 a session's first tab keeps the session's name, so only a later tab shows OSC titles.
  await tern.ctl(["tab", "new"]);
  await tern.waitForPrompt("shell prompt in second tab");
  await tern.runInShell(`${tern.cliShim} thread ${MOCK_THREAD_ID} --pinned`);
  await tern.waitForBoxes("Thread Tab TSP surface", [MOCK_THREAD_TITLE, MOCK_ASSISTANT_TEXT]);
  await captureShots("e2e-thread");
  console.log(`[e2e] 5/5 Thread Tab TSP surface rendered "${MOCK_THREAD_TITLE}" OK`);
}

async function main(): Promise<void> {
  const { shotsDir } = parseCliFlags(process.argv.slice(2));
  if (shotsDir) mkdirSync(shotsDir, { recursive: true });

  const mock = createMockT3(REPO_DIR);
  await withTernHarness(mock, async (tern) => {
    const ver = await runCmd([tern.ternBin, "--version"], tern.env);
    if (ver.code !== 0) {
      throw new Error(`Tern CLI unavailable (${tern.ternBin}): ${ver.stderr.trim()}`);
    }
    console.log(`[e2e] Using ${ver.stdout.trim()}`);
    await runSmokeChecks(tern, mock.rpcTags, shotsDir);
    console.log(`[e2e] PASS — all live headless Tern smoke checks succeeded.`);
  });
}

main().catch((err) => {
  console.error(`[e2e] FAIL: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
