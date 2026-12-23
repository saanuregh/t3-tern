#!/usr/bin/env bun
/** @jsxImportSource @stencil-hq/tern */
import { print } from "@stencil-hq/tern";
import pluginKeymap from "../plugin/keymap.json";
import type { ProjectId, ThreadId } from "./t3/contracts.ts";
import { formatChord } from "./ui/keys/chord.ts";
import { THREAD_ACTION_LIST } from "./ui/keys/threadActions.ts";

import {
  connectBackend,
  ensureMuxDaemonRunning,
  getMuxDaemonStatus,
  stopMuxDaemon,
} from "./daemon/client.ts";
import { startMuxDaemon } from "./daemon/mux.ts";
import { defaultMuxSocketPath } from "./daemon/protocol.ts";
import { computeReconnectDelayMs, runStatusStream } from "./daemon/statusStream.ts";
import { type T3Backend, type T3SubscriptionHandle } from "./t3/backend.ts";
import {
  discoverAllEnvironments,
  loadSavedEnvironments,
  pairAndSaveRemoteEnvironment,
  removeSavedEnvironmentAsync,
  resolveEnvironmentEndpoint,
  syncPeerLinkedEnvironments,
} from "./t3/environments.ts";
import { getDefaultSecretStore } from "./t3/secretStore.ts";
import { createT3DriftTracker } from "./t3/health.ts";
import {
  getTernAcpInstallStatus,
  installTernAcpConfig,
  uninstallTernAcpConfig,
} from "./acp/install.ts";
import { runAcpStdioServer } from "./acp/server.ts";
import { runLimitsTab } from "./ui/tabs/limitsTab.tsx";
import { runSchedulesTab } from "./ui/tabs/schedulesTab.tsx";
import { runThreadPane } from "./ui/thread/pane.tsx";
import { runWorkflowsTab } from "./ui/tabs/workflowsTab.tsx";

export { computeReconnectDelayMs };

type CliCommand =
  | "chat"
  | "new"
  | "acp"
  | "workflows"
  | "limits"
  | "schedules"
  | "keys"
  | "env"
  | "ls"
  | "check"
  | "daemon"
  | "status-stream"
  | "send"
  | "help";

interface CliArgs {
  readonly command: CliCommand;
  readonly subcommand?: string;
  readonly subarg?: string;
  readonly threadId?: ThreadId;
  readonly projectId?: ProjectId;
  readonly workspaceMode?: "root" | "worktree";
  readonly branch?: string;
  readonly messageText?: string;
  readonly env?: string;
  readonly url?: string;
  readonly token?: string;
  readonly pairCode?: string;
  readonly label?: string;
  readonly sshHost?: string;
  readonly baseDir?: string;
  readonly socketPath?: string;
  readonly includeSettled: boolean;
  readonly direct: boolean;
  readonly persist: boolean;
  readonly pinned: boolean;
}

const VALUE_FLAGS: Readonly<Record<string, keyof CliArgs>> = {
  "--env": "env",
  "-e": "env",
  "--url": "url",
  "--token": "token",
  "--pair": "pairCode",
  "--pairing-code": "pairCode",
  "--label": "label",
  "--ssh": "sshHost",
  "--base-dir": "baseDir",
  "--socket": "socketPath",
  "--thread": "threadId",
  "--project": "projectId",
  "-p": "projectId",
  "--branch": "branch",
};

const BOOL_FLAGS: Readonly<Record<string, "includeSettled" | "direct" | "persist" | "pinned">> = {
  "--all": "includeSettled",
  "-a": "includeSettled",
  "--direct": "direct",
  "--persist": "persist",
  "--pinned": "pinned",
};

const COMMAND_ALIASES: Readonly<Record<string, CliCommand>> = {
  new: "new",
  acp: "acp",
  workflows: "workflows",
  wf: "workflows",
  limits: "limits",
  usage: "limits",
  schedules: "schedules",
  schedule: "schedules",
  cron: "schedules",
  keys: "keys",
  keybinds: "keys",
  env: "env",
  envs: "env",
  host: "env",
  hosts: "env",
  ls: "ls",
  list: "ls",
  check: "check",
  daemon: "daemon",
  "status-stream": "status-stream",
  send: "send",
  thread: "chat",
};

export function parseArgs(argv: readonly string[]): CliArgs {
  const out: Record<string, unknown> = {
    command: "chat" as CliCommand,
    includeSettled: false,
    direct: false,
    persist: false,
    pinned: false,
  };
  const positional: string[] = [];

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg === "--help" || arg === "-h") {
      return {
        command: "help",
        includeSettled: false,
        direct: false,
        persist: false,
        pinned: false,
      };
    }
    const valKey = VALUE_FLAGS[arg];
    if (valKey) {
      const next = argv[i + 1];
      if (
        next === undefined ||
        next in VALUE_FLAGS ||
        next in BOOL_FLAGS ||
        next === "--help" ||
        next === "-h" ||
        next === "--worktree" ||
        next === "--local" ||
        next === "--root"
      ) {
        throw new Error(`Flag "${arg}" requires a value.`);
      }
      out[valKey] = argv[++i];
      continue;
    }
    const boolKey = BOOL_FLAGS[arg];
    if (boolKey) {
      out[boolKey] = true;
      continue;
    }
    if (arg === "--worktree") {
      out.workspaceMode = "worktree";
      continue;
    }
    if (arg === "--local" || arg === "--root") {
      out.workspaceMode = "root";
      continue;
    }
    positional.push(arg);
  }

  const head = positional[0];
  const mapped = head ? COMMAND_ALIASES[head] : undefined;
  if (mapped) {
    out.command = mapped;
    if (mapped === "new" && !out.projectId && positional[1]) out.projectId = positional[1];
    else if (mapped === "acp") {
      out.subcommand = positional[1];
      out.subarg = positional[2];
    } else if (mapped === "env") {
      out.subcommand = positional[1] ?? "ls";
      out.subarg = positional[2];
    } else if (mapped === "daemon") {
      out.subcommand = positional[1];
      out.subarg = positional[2];
    } else if (mapped === "send") {
      if (!out.threadId && positional[1]) {
        out.threadId = positional[1];
        if (positional.length > 2) out.messageText = positional.slice(2).join(" ");
      } else if (out.threadId && positional.length > 1) {
        out.messageText = positional.slice(1).join(" ");
      }
    } else if ((mapped === "check" || head === "thread") && !out.threadId && positional[1]) {
      out.threadId = positional[1];
    }
  } else if (head && !head.startsWith("-")) {
    if (!out.threadId) out.threadId = head;
  }

  return out as unknown as CliArgs;
}

function printHelp(): void {
  console.log(`t3-tern — Native Tern UI for T3 Code Server (Multi-Host / Multi-Environment)

Usage:
  t3-tern                         Open Tern chat tab with thread picker (Ctrl+K)
  t3-tern new [--project <id>]    Open a T3-style Draft Thread tab (creates thread on send)
  t3-tern thread <id|latest>      Open a T3 Code thread in a native Tern tab
  t3-tern workflows               Open the T3 Code Workflows tab (questions, runs, definitions)
  t3-tern limits                  Open the T3 Code Limits & Usage tab (provider quotas, spend)
  t3-tern schedules               Open the T3 Code Scheduled Tasks tab (cron/interval/webhook)
  t3-tern acp                     Run streaming ACP v1 stdio server for Tern's native Agent pane
  t3-tern acp install|uninstall|status  Register/check 't3' custom agent in Tern settings.json
  t3-tern keys                    Print all global and Thread Tab keyboard shortcuts
  t3-tern env ls                  List local, saved remote, and peer-linked T3 Code hosts
  t3-tern env add <url>           Pair & save a remote host (--pair <code> or --token <tok>)
  t3-tern env remove <id|label>   Remove a saved remote host
  t3-tern env sync                Auto-pair reachable peer-linked hosts from local T3 Code
  t3-tern ls [--all]              List T3 Code threads (native Tern table or plain text)
  t3-tern check [thread-id]       Verify T3 Code server connection, auth, and live streams
  t3-tern send <id|latest> <msg>  Send a message/review comment to a thread (reads stdin if no msg)
  t3-tern daemon [start|status|stop|restart]  Manage the shared local Unix-socket mux daemon
  t3-tern status-stream           Emit unified multi-host NDJSON inbox stream for the Tern plugin

Options:
  --env, -e <id|label>            Target a specific T3 Code environment / host (default: local)
  --url <url>                     Explicit T3 Code server URL
  --token <token>                 Bearer token (default: T3_TOKEN or local \`t3 auth session issue\`)
  --pair <code>                   One-time pairing code from \`t3 pair\` (for \`env add\`)
  --label <name>                  Friendly display label for a remote host (for \`env add\`)
  --ssh <host>                    SSH host alias for opening remote worktree shells
  --base-dir <dir>                Explicit T3 Code home directory (default: T3CODE_HOME or ~/.t3)
  --socket <path>                 Custom Unix socket path for the local mux daemon
  --direct                        Bypass the local mux daemon and connect directly over WebSocket
  --pinned                        Pin this tab to its own thread (ignore cross-pane nav switches)
  --all, -a                       Include settled threads in lists/picker
  -h, --help                      Show this help`);
}

function isTernTty(): boolean {
  return Boolean(
    process.stdout.isTTY &&
    (process.env.TERN_PANE ||
      process.env.TERN_BLOB_DIR ||
      process.env.TERM_PROGRAM?.toLowerCase() === "tern"),
  );
}

function formatPlainTable(
  headers: readonly string[],
  rows: readonly (readonly string[])[],
): string {
  const widths = headers.map((h, i) => Math.max(h.length, ...rows.map((r) => (r[i] ?? "").length)));
  const fmt = (cols: readonly string[]) =>
    cols.map((c, i) => (i === cols.length - 1 ? c : c.padEnd(widths[i]!))).join("  ");
  return [fmt(headers), ...rows.map(fmt)].join("\n");
}

async function runList(client: T3Backend, includeSettled: boolean): Promise<void> {
  const snapshot = await client.waitForShellSnapshot();
  const projectsById = new Map(snapshot.projects.map((p) => [p.id, p.title]));
  const rows = [...snapshot.threads]
    .filter((t) => includeSettled || !t.settledAt)
    .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)))
    .slice(0, 40);

  if (!isTernTty()) {
    console.log(
      `T3 Code · ${client.descriptor.label} (${rows.length} of ${snapshot.threads.length} threads)`,
    );
    console.log(
      formatPlainTable(
        ["Status", "Project", "Thread", "Model", "ID"],
        rows.map((t) => [
          t.pendingRuntimeRequest !== null ? "needs you" : t.settledAt ? "settled" : t.status,
          projectsById.get(t.projectId) ?? "—",
          t.title,
          t.modelSelection.model,
          t.id,
        ]),
      ),
    );
    return;
  }

  await print(
    <col gap="xs">
      <row key="head" gap="sm" align="center">
        <text key="title" tone="accent">
          {`T3 Code · ${client.descriptor.label}`}
        </text>
        <badge key="cnt" tone="muted">
          {`${rows.length} of ${snapshot.threads.length} threads`}
        </badge>
      </row>
      <table
        key="tbl"
        cols={[
          { id: "status", head: "Status" },
          { id: "project", head: "Project" },
          { id: "title", head: "Thread", grow: 1 },
          { id: "model", head: "Model", mono: true },
          { id: "id", head: "ID", mono: true },
        ]}
        rows={rows.map((thread) => {
          const isBlocked = thread.pendingRuntimeRequest !== null;
          const statusLabel = isBlocked
            ? "needs you"
            : thread.settledAt
              ? "settled"
              : thread.status;
          const statusTone = isBlocked
            ? "warning"
            : thread.status === "running" || thread.status === "waiting"
              ? "accent"
              : thread.lastError
                ? "error"
                : "muted";
          return {
            id: thread.id,
            cells: {
              status: { text: statusLabel, dot: statusTone, tone: statusTone },
              project: projectsById.get(thread.projectId) ?? "—",
              title: thread.title,
              model: thread.modelSelection.model,
              id: thread.id,
            },
          };
        })}
      />
    </col>,
    { font: "sans" },
  );
}

async function runCheck(client: T3Backend, explicitThreadId?: ThreadId): Promise<void> {
  console.log(
    `Server:      ${client.endpoint.httpBaseUrl} (${client.endpoint.source}${client.viaMux ? ", via mux" : ", direct"})`,
  );
  console.log(
    `Environment: ${client.descriptor.label} (${client.descriptor.environmentId}) v${client.descriptor.serverVersion}`,
  );
  const protoDrift = createT3DriftTracker(client.descriptor).checkDescriptor(client.descriptor);
  if (protoDrift) {
    console.log(`Warning:     ${protoDrift}`);
  }
  console.log(
    `Providers:   ${client.serverConfig.providers.map((p) => `${p.driver}:${p.status}`).join(", ")}`,
  );

  const snapshot = await client.waitForShellSnapshot();
  const activeCount = snapshot.threads.filter((t) => !t.settledAt).length;
  const waitingCount = snapshot.threads.filter((t) => t.pendingRuntimeRequest !== null).length;
  console.log(
    `Shell:       seq=${snapshot.snapshotSequence} projects=${snapshot.projects.length} threads=${snapshot.threads.length} (active=${activeCount}, needs_you=${waitingCount})`,
  );

  const targetId =
    explicitThreadId ??
    [...snapshot.threads].sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)))[0]
      ?.id;

  if (targetId) {
    const state = await new Promise<{ readonly items: number; readonly title: string }>(
      (resolve, reject) => {
        let settled = false;
        let sub: T3SubscriptionHandle | null = null;
        const timer = setTimeout(() => {
          if (settled) return;
          settled = true;
          void sub?.close();
          reject(new Error("Thread stream timed out"));
        }, 5000);
        sub = client.subscribeThread(targetId, {
          onState: (s) => {
            if (settled || !s.projection) return;
            settled = true;
            clearTimeout(timer);
            void sub?.close();
            resolve({
              items: s.projection.visibleTurnItems.length,
              title: s.projection.thread.title,
            });
          },
          onError: (err) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            void sub?.close();
            reject(err);
          },
        });
        if (settled) {
          void sub.close();
        }
      },
    );
    console.log(`Thread OK:   ${targetId} "${state.title}" (${state.items} visible turn items)`);
  }
}

async function runEnvCommand(args: CliArgs): Promise<void> {
  const sub = (args.subcommand ?? "ls").toLowerCase();

  if (sub === "add" || sub === "pair" || sub === "connect") {
    const rawUrl = args.url ?? args.subarg;
    if (!rawUrl) {
      throw new Error(
        "Usage: t3-tern env add <url> (--pair <code> | --token <token>) [--label <name>] [--ssh <host>]",
      );
    }
    const { entry } = await pairAndSaveRemoteEnvironment({
      url: rawUrl,
      pairingCode: args.pairCode,
      bearerToken: args.token,
      label: args.label,
      sshHost: args.sshHost,
      source: "manual",
    });
    const storageNote =
      entry.tokenStorage === "file"
        ? "token in file (0600)"
        : `token in ${entry.tokenStorage ?? "secret-store"}`;
    console.log(
      `Saved remote environment: ${entry.label} (${entry.id}) at ${entry.httpBaseUrl}${entry.sshHost ? ` [ssh: ${entry.sshHost}]` : ""} (${storageNote})`,
    );
    return;
  }

  if (sub === "rm" || sub === "remove" || sub === "delete") {
    const target = args.subarg ?? args.env;
    if (!target) {
      throw new Error("Usage: t3-tern env remove <id|label>");
    }
    const { removed, deletedSecret } = await removeSavedEnvironmentAsync(target);
    if (!removed) {
      throw new Error(`No saved environment matching "${target}".`);
    }
    console.log(
      `Removed saved environment: ${removed.label} (${removed.id})${deletedSecret ? " and purged secret from keyring" : ""}`,
    );
    return;
  }

  if (sub === "sync") {
    const localTarget = await resolveEnvironmentEndpoint({
      env: "local",
      baseDir: args.baseDir,
    });
    const client = await connectBackend(localTarget.endpoint, {
      direct: args.direct,
      socketPath: args.socketPath,
    });
    try {
      const result = await syncPeerLinkedEnvironments(client);
      console.log(
        `Peer link sync (${client.descriptor.label}): ${result.discovered} peer link(s), ${result.paired.length} newly paired, ${result.removed.length} removed.`,
      );
      for (const { entry: p } of result.paired) {
        console.log(`  + ${p.label} (${p.id}) -> ${p.httpBaseUrl} (${p.tokenStorage ?? "file"})`);
      }
      for (const r of result.removed) {
        console.log(`  - ${r.label} (${r.id}) -> ${r.httpBaseUrl}`);
      }
      for (const s of result.skipped) {
        console.log(`  · ${s.label} (${s.id}): ${s.reason}`);
      }
    } finally {
      await client.close();
    }
    return;
  }

  // Default: `env ls`
  const store = await getDefaultSecretStore();
  const discovered = await discoverAllEnvironments({
    baseDir: args.baseDir,
    secretStore: store,
  });
  const saved = loadSavedEnvironments();
  const seenUrls = new Set<string>();

  const rows: {
    readonly id: string;
    readonly label: string;
    readonly kind: string;
    readonly storage: string;
    readonly url: string;
    readonly ssh: string;
  }[] = [];

  for (const env of discovered) {
    if (!env.isLocal) continue;
    seenUrls.add(env.endpoint.httpBaseUrl);
    rows.push({
      id: env.id,
      label: env.label,
      kind: "local",
      storage: "local-auth",
      url: env.endpoint.httpBaseUrl,
      ssh: env.sshHost ?? "—",
    });
  }

  for (const s of saved) {
    if (seenUrls.has(s.httpBaseUrl)) continue;
    seenUrls.add(s.httpBaseUrl);
    rows.push({
      id: s.id,
      label: s.label,
      kind: s.source,
      storage: s.tokenStorage ?? (s.bearerToken ? "file" : "secret-store"),
      url: s.httpBaseUrl,
      ssh: s.sshHost ?? "—",
    });
  }

  if (!isTernTty()) {
    console.log(
      `T3 Code Environments (${rows.length} configured, secrets: ${store.backend === "none" ? "file (0600)" : store.backend})`,
    );
    if (rows.length === 0) {
      console.log(
        "No local or saved remote T3 Code servers found. Run `t3-tern env add <url> --pair <code>`.",
      );
      return;
    }
    console.log(
      formatPlainTable(
        ["Label", "Source", "Storage", "URL", "SSH", "ID"],
        rows.map((r) => [r.label, r.kind, r.storage, r.url, r.ssh, r.id]),
      ),
    );
    return;
  }

  await print(
    <col gap="xs">
      <row key="eh" gap="sm" align="center">
        <text key="et" tone="accent">
          T3 Code Environments
        </text>
        <badge key="ec" tone="muted">
          {`${rows.length} configured`}
        </badge>
        <badge key="es" tone={store.backend === "none" ? "warning" : "success"}>
          {`secrets: ${store.backend === "none" ? "file (0600)" : store.backend}`}
        </badge>
      </row>
      <table
        key="etbl"
        empty="No local or saved remote T3 Code servers found. Run `t3-tern env add <url> --pair <code>`."
        cols={[
          { id: "label", head: "Label" },
          { id: "kind", head: "Source" },
          { id: "storage", head: "Storage" },
          { id: "url", head: "URL", mono: true, grow: 1 },
          { id: "ssh", head: "SSH", mono: true },
          { id: "id", head: "ID", mono: true },
        ]}
        rows={rows.map((r) => ({
          id: r.url,
          cells: {
            label: r.label,
            kind: { text: r.kind, dot: r.kind === "local" ? "success" : "accent" },
            storage: {
              text: r.storage,
              tone:
                r.storage === "file" ? "warning" : r.storage === "local-auth" ? "muted" : "success",
            },
            url: r.url,
            ssh: r.ssh,
            id: r.id,
          },
        }))}
      />
    </col>,
  );
}

async function runSend(client: T3Backend, args: CliArgs): Promise<void> {
  let text = args.messageText ?? "";
  if (text.trim().length === 0 && !process.stdin.isTTY) {
    text = await new Response(Bun.stdin.stream()).text();
  }
  text = text.trim();
  if (text.length === 0) {
    throw new Error("Message text is empty. Pass text as arguments or pipe it on stdin.");
  }

  let targetId = args.threadId;
  if (!targetId || targetId === ("latest" as ThreadId)) {
    const snapshot = await client.waitForShellSnapshot();
    const active = snapshot.threads
      .filter((t) => !t.settledAt)
      .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
    targetId = active[0]?.id ?? snapshot.threads[0]?.id;
  }
  if (!targetId) {
    throw new Error("No target thread found on the T3 Code server.");
  }
  const receipt = await client.sendMessage(targetId, text, { dispatchMode: "auto" });
  console.log(`Sent to ${targetId} (seq=${receipt.sequence})`);
}

async function runKeysCommand(): Promise<void> {
  const leader = pluginKeymap.defaultLeader;
  const globalRows = pluginKeymap.commands.map((cmd) => {
    const keys: string[] = [];
    if ("isLeaderTrigger" in cmd && cmd.isLeaderTrigger === true) {
      keys.push(formatChord(leader));
    }
    if (Array.isArray(cmd.direct)) {
      for (const d of cmd.direct) keys.push(formatChord(d));
    }
    if (typeof cmd.leader === "string" && cmd.leader.length > 0) {
      keys.push(formatChord(`${leader}>${cmd.leader}`));
    }
    return {
      id: cmd.id,
      group: cmd.category ?? "General",
      keys: keys.length > 0 ? keys.join(" / ") : "Hub / Palette",
      title: cmd.title,
    };
  });

  const threadRows = THREAD_ACTION_LIST.map((act) => ({
    id: act.id,
    group: act.group,
    keys: act.shortcutLabel ?? (act.slash ? `/${act.slash} · Palette` : "Palette"),
    title: act.title,
  }));

  if (!isTernTty()) {
    console.log(
      `T3 Code Global Shortcuts (default leader: ${formatChord(leader)}, change via <leader> ,)\n`,
    );
    console.log(
      formatPlainTable(
        ["Group", "Shortcut", "Command"],
        globalRows.map((r) => [r.group, r.keys, r.title]),
      ),
    );
    console.log("\nThread Tab Shortcuts (modeless; Ctrl+1..9 answers waiting cards)\n");
    console.log(
      formatPlainTable(
        ["Group", "Shortcut", "Action"],
        threadRows.map((r) => [r.group, r.keys, r.title]),
      ),
    );
    return;
  }

  await print(
    <col gap="sm">
      <row key="kh1" gap="sm" align="center">
        <text key="kt1" tone="accent">
          T3 Code Global Shortcuts
        </text>
        <badge key="kl1" tone="muted">
          {`Leader: ${formatChord(leader)} (change via ${formatChord(`${leader}>,`)})`}
        </badge>
      </row>
      <table
        key="gtbl"
        cols={[
          { id: "group", head: "Group" },
          { id: "keys", head: "Shortcut", mono: true },
          { id: "title", head: "Command", grow: 1 },
        ]}
        rows={globalRows.map((r) => ({
          id: r.id,
          cells: { group: r.group, keys: r.keys, title: r.title },
        }))}
      />
      <row key="kh2" gap="sm" align="center">
        <text key="kt2" tone="accent">
          Thread Tab Shortcuts
        </text>
        <badge key="kl2" tone="muted">
          Modeless · Ctrl+1..9 answers waiting cards · Ctrl+P palette
        </badge>
      </row>
      <table
        key="ttbl"
        cols={[
          { id: "group", head: "Group" },
          { id: "keys", head: "Shortcut", mono: true },
          { id: "title", head: "Action", grow: 1 },
        ]}
        rows={threadRows.map((r) => ({
          id: r.id,
          cells: { group: r.group, keys: r.keys, title: r.title },
        }))}
      />
    </col>,
  );
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  if (args.command === "help") {
    printHelp();
    return;
  }
  if (args.command === "keys") {
    await runKeysCommand();
    return;
  }

  if (args.command === "daemon") {
    const sub = (args.subcommand ?? "start").toLowerCase();
    const sock = args.socketPath ?? defaultMuxSocketPath();
    if (args.subarg) {
      throw new Error(
        `Unexpected argument "${args.subarg}" for daemon command. Use: start, status, stop, restart.`,
      );
    }
    if (sub === "status") {
      const status = await getMuxDaemonStatus(sock);
      if (!status.running) {
        console.log(`Mux daemon: stopped (${status.socketPath})`);
        return;
      }
      console.log(
        `Mux daemon: running (pid=${status.pid ?? "?"}, v${status.version ?? "?"}, clients=${status.clients ?? 0}, upstreams=${status.upstreams ?? 0})`,
      );
      console.log(`Socket:     ${status.socketPath}`);
      for (const u of status.upstreamDetails ?? []) {
        const state = u.reconnecting ? "reconnecting" : "connected";
        console.log(`  · ${u.label} (${u.url}) — ${state}, ${u.threads} thread stream(s)`);
      }
      return;
    }
    if (sub === "stop") {
      const stopped = await stopMuxDaemon(sock);
      console.log(stopped ? `Stopped mux daemon (${sock})` : `Mux daemon is not running (${sock})`);
      return;
    }
    if (sub === "restart") {
      await stopMuxDaemon(sock);
      const started = await ensureMuxDaemonRunning(sock);
      if (!started) {
        throw new Error(`Failed to restart mux daemon (${sock}).`);
      }
      const status = await getMuxDaemonStatus(sock);
      console.log(`Restarted mux daemon (pid=${status.pid ?? "?"}, socket=${sock})`);
      return;
    }
    if (sub !== "start") {
      throw new Error(
        `Unknown daemon subcommand or flag "${args.subcommand}". Use: start, status, stop, restart.`,
      );
    }
    const handle = await startMuxDaemon({
      socketPath: args.socketPath,
      idleExitMs: args.persist ? 0 : 5 * 60_000,
    });
    const shutdown = () => {
      void handle.stop().finally(() => process.exit(0));
    };
    process.on("SIGINT", shutdown);
    process.on("SIGTERM", shutdown);
    // Keep event loop alive until shutdown or idle exit, then exit cleanly
    await handle.stopped;
    process.exit(0);
  }

  if (args.command === "acp" && args.subcommand) {
    const sub = args.subcommand.toLowerCase();
    if (sub === "install") {
      const res = installTernAcpConfig();
      console.log(
        `${res.changed ? "Registered" : "Already registered"} Tern ACP agent "${res.agentId}" (${res.command} acp) in ${res.settingsPath}`,
      );
      console.log(`Launch in Tern with: tern acp ${res.agentId}`);
      return;
    }
    if (sub === "uninstall" || sub === "remove") {
      const res = uninstallTernAcpConfig();
      console.log(
        res.removed
          ? `Removed Tern ACP agent "t3" from ${res.settingsPath}`
          : `Tern ACP agent "t3" was not configured in ${res.settingsPath}`,
      );
      return;
    }
    if (sub === "status") {
      const st = getTernAcpInstallStatus();
      console.log(`Settings:  ${st.settingsPath}${st.exists ? "" : " (not found)"}`);
      console.log(
        `Agent t3:  ${st.installed ? `installed (${st.command ?? "?"} ${(st.args ?? []).join(" ")})` : "not installed"}`,
      );
      console.log(`own_tools: ${st.ownTools ? "yes" : "no"}`);
      return;
    }
    throw new Error(
      `Unknown acp subcommand "${args.subcommand}". Use: install, uninstall, status.`,
    );
  }

  if (args.command === "env") {
    await runEnvCommand(args);
    return;
  }

  if (args.command === "status-stream") {
    await runStatusStream(args);
    return;
  }

  if (
    (args.command === "workflows" || args.command === "limits" || args.command === "schedules") &&
    !args.env &&
    !args.url &&
    !process.env.T3_URL?.trim()
  ) {
    const allTargets = await discoverAllEnvironments({ baseDir: args.baseDir });
    const connected: { readonly id: string; readonly label: string; readonly client: T3Backend }[] =
      [];
    await Promise.all(
      allTargets.map(async (t) => {
        try {
          const c = await connectBackend(t.endpoint, {
            direct: args.direct,
            socketPath: args.socketPath,
          });
          connected.push({
            id: c.descriptor.environmentId,
            label: t.isLocal ? c.descriptor.label : t.label || c.descriptor.label,
            client: c,
          });
        } catch {
          // Ignore offline remote hosts when aggregating
        }
      }),
    );
    if (connected.length === 0) {
      throw new Error("No reachable local or saved remote T3 Code servers found.");
    }
    try {
      if (args.command === "workflows") {
        await runWorkflowsTab({ client: connected[0]!.client, clients: connected });
      } else if (args.command === "schedules") {
        await runSchedulesTab({ client: connected[0]!.client, clients: connected });
      } else {
        await runLimitsTab({ client: connected[0]!.client, clients: connected });
      }
    } finally {
      await Promise.all(connected.map((entry) => entry.client.close().catch(() => {})));
    }
    return;
  }

  const target = await resolveEnvironmentEndpoint({
    env: args.env,
    url: args.url,
    token: args.token,
    baseDir: args.baseDir,
    label: args.label,
  });

  const client = await connectBackend(target.endpoint, {
    direct: args.direct,
    socketPath: args.socketPath,
  });

  try {
    if (args.command === "acp") {
      await runAcpStdioServer(client);
    } else if (args.command === "check") {
      await runCheck(client, args.threadId);
    } else if (args.command === "ls") {
      await runList(client, args.includeSettled);
    } else if (args.command === "send") {
      await runSend(client, args);
    } else if (args.command === "workflows") {
      await runWorkflowsTab({ client });
    } else if (args.command === "limits") {
      await runLimitsTab({ client });
    } else if (args.command === "schedules") {
      await runSchedulesTab({ client });
    } else if (args.command === "new") {
      await runThreadPane({
        client,
        sshHost: target.sshHost,
        initialDraft: {
          ...(args.projectId ? { projectId: args.projectId } : {}),
          ...(args.workspaceMode ? { workspaceMode: args.workspaceMode } : {}),
          ...(args.branch ? { branch: args.branch } : {}),
        },
        includeSettled: args.includeSettled,
        pinned: args.pinned,
      });
    } else {
      const autoSelectLatest = args.threadId === ("latest" as ThreadId);
      await runThreadPane({
        client,
        sshHost: target.sshHost,
        initialThreadId: autoSelectLatest ? undefined : args.threadId,
        autoSelectLatest,
        includeSettled: args.includeSettled,
        pinned: args.pinned,
      });
    }
  } finally {
    await client.close();
  }
}

if (import.meta.main) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
