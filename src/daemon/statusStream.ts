import { readFileSync, statSync } from "node:fs";
import type {
  ProjectId,
  ProviderApprovalDecision,
  RuntimeRequestId,
  ThreadId,
  WorkflowRunsSnapshot,
} from "../t3/contracts.ts";
import {
  extractAvailableModels,
  resolveDefaultModelSelection,
  type T3Backend,
} from "../t3/backend.ts";
import { T3Client } from "../t3/client.ts";
import {
  discoverAllEnvironments,
  pairAndSaveRemoteEnvironment,
  removeSavedEnvironmentAsync,
  resolveEnvironmentEndpoint,
  syncPeerLinkedEnvironments,
  type ResolvedEnvironmentTarget,
} from "../t3/environments.ts";
import {
  computeInboxSnapshot,
  computeNextSnoozeWakeDelayMs,
  mergeMultiEnvInboxSnapshots,
  SNOOZE_FOREVER_ISO,
  type InboxSnapshot,
  type MultiEnvInboxSource,
} from "../t3/inbox.ts";
import { createThreadDraftStore, defaultDraftStorePath } from "../ui/composer/draftStore.ts";
import { ensureMuxDaemonRunning, MuxT3Client } from "./client.ts";
import { debugLog } from "./debugLog.ts";
import { createNdjsonLineReader, defaultMuxSocketPath } from "./protocol.ts";

export interface StatusStreamOptions {
  readonly url?: string;
  readonly token?: string;
  readonly baseDir?: string;
  readonly direct?: boolean;
  readonly socketPath?: string;
}

export interface StatusStreamCommand {
  readonly cmd: string;
  readonly environmentId?: string;
  readonly threadId?: string;
  readonly paneId?: number;
  readonly title?: string;
  readonly text?: string;
  readonly successMessage?: string;
  readonly hours?: number | null;
  readonly untilIso?: string | null;
  readonly projectId?: string;
  readonly prompt?: string;
  readonly query?: string;
  readonly cwd?: string;
  readonly workspaceMode?: "root" | "worktree";
  readonly url?: string;
  readonly pairingCode?: string;
  readonly token?: string;
  readonly label?: string;
  readonly sshHost?: string;
  readonly decision?: ProviderApprovalDecision;
  readonly approvalRequestId?: string;
  readonly requestId?: string;
}

let cachedDraftsMtime = -1;
let cachedDraftThreadIds: string[] = [];

function readDraftThreadIdsCached(filePath = defaultDraftStorePath()): readonly string[] {
  try {
    const mtime = statSync(filePath).mtimeMs;
    if (mtime === cachedDraftsMtime) return cachedDraftThreadIds;
    const raw = JSON.parse(readFileSync(filePath, "utf8")) as Record<string, unknown>;
    // `draftStore.ts` writes a flat `{ [threadId]: { text, cursor, updatedAt } }` object;
    // also tolerate legacy `{ drafts: { ... } }` wrappers.
    const mapObj =
      raw && typeof raw === "object" && raw.drafts && typeof raw.drafts === "object"
        ? (raw.drafts as Record<string, { text?: string }>)
        : (raw as Record<string, { text?: string }>);
    cachedDraftsMtime = mtime;
    cachedDraftThreadIds =
      mapObj && typeof mapObj === "object"
        ? Object.entries(mapObj)
            .filter(
              ([id, entry]) =>
                id !== "__draft__" &&
                typeof entry?.text === "string" &&
                entry.text.trim().length > 0,
            )
            .map(([id]) => id)
        : [];
    return cachedDraftThreadIds;
  } catch {
    cachedDraftsMtime = -1;
    cachedDraftThreadIds = [];
    return cachedDraftThreadIds;
  }
}

interface EnvLiveEntry {
  readonly key: string;
  target: ResolvedEnvironmentTarget;
  id: string;
  label: string;
  url: string;
  readonly isLocal: boolean;
  sshHost?: string;
  backend: T3Backend | null;
  snapshot: InboxSnapshot | null;
  error?: string;
  cleanup?: () => Promise<void>;
  reconnectAttempt: number;
  reconnectTimer: ReturnType<typeof setTimeout> | null;
  connecting: boolean;
  reconnectRequested: boolean;
  disposed: boolean;
}

export function computeReconnectDelayMs(attempt: number): number {
  const clamped = Math.max(0, Math.min(5, Math.floor(attempt)));
  return Math.min(60_000, 2_000 * 2 ** clamped);
}

function emitJson(payload: Record<string, unknown>): void {
  process.stdout.write(`${JSON.stringify(payload)}\n`);
}

const SIMPLE_THREAD_CMDS: Readonly<
  Record<string, (backend: T3Backend, tid: ThreadId) => Promise<unknown> | undefined>
> = {
  select: (b, id) => b.notifyActiveThread?.(id, "inbox"),
  settle: (b, id) => b.settleThread(id),
  unsettle: (b, id) => b.unsettleThread(id),
  unsnooze: (b, id) => b.unsnoozeThread(id),
  archive: (b, id) => b.archiveThread(id),
  stop: (b, id) => b.stopThread(id),
  visit: (b, id) => b.visitThread(id, { opened: true }),
  mark_unread: (b, id) => b.markThreadUnread(id),
  pin: (b, id) => b.pinThread(id),
  unpin: (b, id) => b.unpinThread(id),
};

async function handleStatusStreamCommand(
  backend: T3Backend,
  cmd: StatusStreamCommand,
  onRefresh?: () => void,
): Promise<void> {
  if (cmd.cmd === "refresh") {
    onRefresh?.();
    return;
  }
  if (cmd.cmd === "refresh_limits") {
    await backend.refreshUsageLimits(true);
    onRefresh?.();
    return;
  }
  if (cmd.cmd === "switch_pane") {
    if (cmd.threadId && typeof cmd.paneId === "number") {
      await backend.notifyActiveThread?.(cmd.threadId as ThreadId, `pane:${cmd.paneId}`);
    }
    return;
  }
  if (cmd.cmd === "new_thread") {
    const snap = await backend.waitForShellSnapshot(5_000).catch(() => null);
    const projects = snap?.projects ?? [];
    const normCwd = cmd.cwd?.replace(/\/+$/, "");
    const project =
      (cmd.projectId ? projects.find((p) => p.id === cmd.projectId) : undefined) ??
      (normCwd
        ? (projects.find((p) => p.workspaceRoot.replace(/\/+$/, "") === normCwd) ??
          projects.find((p) => {
            const root = p.workspaceRoot.replace(/\/+$/, "");
            return normCwd.startsWith(`${root}/`);
          }))
        : undefined) ??
      projects[0];
    if (!project) {
      emitJson({
        event: "thread_create_error",
        error: "No projects available on this T3 Code server.",
        requestId: cmd.requestId,
      });
      return;
    }
    const cfg = await backend.getServerConfig().catch(() => backend.serverConfig);
    const defaultModel = resolveDefaultModelSelection(
      extractAvailableModels(cfg),
      project.defaultModelSelection,
    );
    if (!defaultModel) {
      emitJson({
        event: "thread_create_error",
        error: "No enabled provider models available.",
        requestId: cmd.requestId,
      });
      return;
    }
    const prompt = (cmd.prompt ?? "").trim();
    const explicitTitle = (cmd.title ?? "").trim();
    const createdId = await backend.launchThread({
      projectId: project.id as ProjectId,
      title: (explicitTitle || prompt.slice(0, 60) || "New thread").slice(0, 72),
      modelSelection: defaultModel,
      runtimeMode: "auto-accept-edits",
      interactionMode: "default",
      workspaceMode: cmd.workspaceMode === "root" ? "root" : "worktree",
      initialPrompt: prompt || undefined,
    });
    emitJson({
      event: "thread_created",
      threadId: createdId,
      environmentId: backend.descriptor.environmentId,
      cwd: project.workspaceRoot,
      requestId: cmd.requestId,
    });
    return;
  }
  if (cmd.cmd === "stage_context") {
    const text = (cmd.text ?? "").trim();
    if (text.length === 0) {
      emitJson({ event: "send_error", error: "Context text is empty.", requestId: cmd.requestId });
      return;
    }
    let targetId = cmd.threadId as ThreadId | undefined;
    if (!targetId || targetId === ("latest" as ThreadId)) {
      const snapshot = await backend.waitForShellSnapshot(5_000).catch(() => null);
      const active = (snapshot?.threads ?? [])
        .filter((t) => !t.settledAt)
        .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
      targetId = active[0]?.id ?? snapshot?.threads[0]?.id;
    }
    if (!targetId) {
      emitJson({ event: "send_error", error: "No target thread found.", requestId: cmd.requestId });
      return;
    }
    try {
      const store = createThreadDraftStore({ debounceMs: 0 });
      const prev = store.get(targetId)?.text ?? "";
      const nextText = prev.trim().length > 0 ? `${prev.trimEnd()}\n\n${text}\n\n` : `${text}\n\n`;
      store.set(targetId, nextText, nextText.length);
      store.flush();
      await backend.notifyActiveThread?.(targetId, "triage:draft").catch(() => {});
      emitJson({
        event: "open_thread",
        threadId: targetId,
        environmentId: backend.descriptor.environmentId,
        requestId: cmd.requestId,
      });
      emitJson({
        event: "send_ok",
        threadId: targetId,
        message: cmd.successMessage ?? "Staged context in composer",
        requestId: cmd.requestId,
      });
    } catch (err) {
      emitJson({
        event: "send_error",
        error: err instanceof Error ? err.message : String(err),
        requestId: cmd.requestId,
      });
    }
    return;
  }
  if (cmd.cmd === "send") {
    const text = (cmd.text ?? "").trim();
    if (text.length === 0) {
      emitJson({ event: "send_error", error: "Message text is empty.", requestId: cmd.requestId });
      return;
    }
    let targetId = cmd.threadId as ThreadId | undefined;
    if (!targetId || targetId === ("latest" as ThreadId)) {
      const snapshot = await backend.waitForShellSnapshot(5_000).catch(() => null);
      const active = (snapshot?.threads ?? [])
        .filter((t) => !t.settledAt)
        .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
      targetId = active[0]?.id ?? snapshot?.threads[0]?.id;
    }
    if (!targetId) {
      emitJson({ event: "send_error", error: "No target thread found.", requestId: cmd.requestId });
      return;
    }
    try {
      await backend.sendMessage(targetId, text, { dispatchMode: "auto" });
      emitJson({
        event: "send_ok",
        threadId: targetId,
        message: cmd.successMessage ?? "Sent to T3 Code thread",
        requestId: cmd.requestId,
      });
    } catch (err) {
      emitJson({
        event: "send_error",
        error: err instanceof Error ? err.message : String(err),
        requestId: cmd.requestId,
      });
    }
    return;
  }
  if (cmd.cmd === "prepare_pr_thread") {
    const ref = (cmd.url ?? "").trim();
    if (!ref || !backend.preparePullRequestThread) {
      emitJson({
        event: "thread_create_error",
        error: "PR thread preparation is unavailable on this server.",
        requestId: cmd.requestId,
      });
      return;
    }
    try {
      const snap = await backend.waitForShellSnapshot(5_000);
      const normCwd = cmd.cwd?.replace(/\/+$/, "");
      const proj =
        (cmd.projectId ? snap.projects.find((p) => p.id === cmd.projectId) : undefined) ??
        (normCwd
          ? (snap.projects.find((p) => p.workspaceRoot.replace(/\/+$/, "") === normCwd) ??
            snap.projects.find((p) => {
              const root = p.workspaceRoot.replace(/\/+$/, "");
              return normCwd.startsWith(`${root}/`);
            }))
          : undefined) ??
        snap.projects[0];
      if (!proj) throw new Error("No T3 Code project found for this PR.");
      const cwd = proj.workspaceRoot;
      const models = extractAvailableModels(backend.serverConfig);
      const modelSelection = resolveDefaultModelSelection(models);
      if (!modelSelection) throw new Error("No enabled provider model available.");
      const prepared = await backend.preparePullRequestThread(cwd, ref, "worktree");
      const pr = prepared.pullRequest;
      const prompt = (cmd.prompt ?? "").trim();
      const createdId = await backend.launchThread({
        projectId: proj.id,
        title: `PR #${pr.number}: ${pr.title}`.slice(0, 72),
        modelSelection,
        runtimeMode: "auto-accept-edits",
        interactionMode: "default",
        workspaceMode: "worktree",
        branch: prepared.branch,
        worktreePath: prepared.worktreePath ?? null,
        ...(prompt ? { initialPrompt: prompt } : {}),
      });
      emitJson({
        event: "thread_created",
        threadId: createdId,
        environmentId: backend.descriptor.environmentId,
        cwd: prepared.worktreePath ?? cwd,
        requestId: cmd.requestId,
      });
    } catch (err) {
      emitJson({
        event: "thread_create_error",
        error: err instanceof Error ? err.message : String(err),
        requestId: cmd.requestId,
      });
    }
    return;
  }
  if (cmd.cmd === "undo_triage") {
    try {
      if (!backend.undoLastTriage) {
        emitJson({
          event: "triage_undo_error",
          error: "Nothing to undo",
          requestId: cmd.requestId,
        });
        return;
      }
      const res = await backend.undoLastTriage();
      if (!res.undone) {
        emitJson({
          event: "triage_undo_error",
          error: "Nothing to undo",
          requestId: cmd.requestId,
        });
        return;
      }
      emitJson({
        event: "triage_undone",
        label: res.label ?? "Undone",
        threadId: res.threadId,
        threadTitle: res.threadTitle,
        requestId: cmd.requestId,
      });
    } catch (err) {
      emitJson({
        event: "triage_undo_error",
        error: err instanceof Error ? err.message : String(err),
        requestId: cmd.requestId,
      });
    }
    return;
  }
  const tid = cmd.threadId as ThreadId | undefined;
  if (!tid) return;
  const simple = SIMPLE_THREAD_CMDS[cmd.cmd];
  if (simple) {
    await simple(backend, tid);
    return;
  }
  if (cmd.cmd === "snooze") {
    const untilIso =
      typeof cmd.untilIso === "string" && cmd.untilIso.length > 0
        ? cmd.untilIso
        : cmd.hours === null || cmd.hours === undefined
          ? SNOOZE_FOREVER_ISO
          : new Date(Date.now() + cmd.hours * 3600_000).toISOString();
    await backend.snoozeThread(tid, untilIso);
    return;
  }
  if (cmd.cmd === "rename" && typeof cmd.title === "string" && cmd.title.trim().length > 0) {
    await backend.renameThread(tid, cmd.title.trim());
    return;
  }
  if (cmd.cmd === "approve") {
    const decision: ProviderApprovalDecision =
      cmd.decision === "accept" ||
      cmd.decision === "acceptForSession" ||
      cmd.decision === "decline" ||
      cmd.decision === "cancel"
        ? cmd.decision
        : "decline";
    try {
      const expectedReqId =
        typeof cmd.approvalRequestId === "string" ? cmd.approvalRequestId.trim() : "";
      if (!expectedReqId) {
        throw new Error("Missing approval request id — open thread to approve safely.");
      }
      const snap = await backend.waitForShellSnapshot(5_000);
      const thread = snap.threads.find((t) => t.id === tid);
      const pending = thread?.pendingRuntimeRequest;
      const pendingId = pending
        ? String(pending.id ?? (pending as { readonly requestId?: unknown }).requestId ?? "")
        : "";
      const isApprovalKind =
        pending !== null &&
        pending !== undefined &&
        (pending.kind === "approval" ||
          pending.kind === "command" ||
          pending.kind === "file-change");
      if (!pending || !isApprovalKind || !pendingId) {
        throw new Error("That approval request was already answered.");
      }
      if (pendingId !== expectedReqId) {
        throw new Error("That approval request changed — open the thread to inspect it.");
      }
      await backend.respondApproval(tid, pendingId as RuntimeRequestId, decision);
      process.stdout.write(
        `${JSON.stringify({
          event: "approval_sent",
          threadId: tid,
          decision,
          title: thread?.title ?? tid,
          requestId: cmd.requestId,
        })}\n`,
      );
    } catch (err) {
      process.stdout.write(
        `${JSON.stringify({
          event: "approval_error",
          threadId: tid,
          error: err instanceof Error ? err.message : String(err),
          requestId: cmd.requestId,
        })}\n`,
      );
    }
    return;
  }
  if (cmd.cmd === "fork") {
    const res = await backend.forkThread(tid);
    process.stdout.write(
      `${JSON.stringify({
        event: "thread_created",
        threadId: res.threadId,
        environmentId: backend.descriptor.environmentId,
        requestId: cmd.requestId,
      })}\n`,
    );
  }
}

export async function runStatusStream(options: StatusStreamOptions): Promise<void> {
  const socketPath = options.socketPath ?? defaultMuxSocketPath();
  const useMux = !options.direct && (await ensureMuxDaemonRunning(socketPath));

  const envEntries = new Map<string, EnvLiveEntry>();
  let activeThreadId: string | null = null;
  let activeEnvironmentId: string | null = null;
  let closing = false;

  const emitMerged = (): void => {
    const sources: MultiEnvInboxSource[] = [...envEntries.values()].map((e) => ({
      id: e.id,
      label: e.label,
      url: e.url,
      isLocal: e.isLocal,
      ...(e.sshHost ? { sshHost: e.sshHost } : {}),
      snapshot: e.snapshot,
      ...(e.error ? { error: e.error } : {}),
    }));
    const merged = mergeMultiEnvInboxSnapshots(sources, {
      activeThreadId,
      activeEnvironmentId,
    });
    const draftThreadIds = readDraftThreadIdsCached();
    process.stdout.write(
      `${JSON.stringify(draftThreadIds.length > 0 ? { ...merged, draftThreadIds } : merged)}\n`,
    );
  };

  const clearReconnectTimer = (entry: EnvLiveEntry): void => {
    if (entry.reconnectTimer !== null) {
      clearTimeout(entry.reconnectTimer);
      entry.reconnectTimer = null;
    }
  };

  const scheduleReconnect = (entry: EnvLiveEntry): void => {
    if (closing || entry.disposed || entry.reconnectTimer !== null) return;
    const delayMs = computeReconnectDelayMs(entry.reconnectAttempt);
    entry.reconnectAttempt += 1;
    debugLog("status-stream", `Scheduling reconnect for ${entry.label} in ${delayMs}ms`);
    entry.reconnectTimer = setTimeout(() => {
      entry.reconnectTimer = null;
      if (closing || entry.disposed) return;
      void connectEntry(entry);
    }, delayMs);
  };

  const connectEntry = async (entry: EnvLiveEntry): Promise<void> => {
    if (closing || entry.disposed || entry.connecting) return;
    entry.connecting = true;
    clearReconnectTimer(entry);

    if (entry.cleanup) {
      const prevCleanup = entry.cleanup;
      entry.cleanup = undefined;
      entry.backend = null;
      await prevCleanup().catch(() => {});
    }

    const { target } = entry;
    try {
      if (useMux) {
        const mux = await MuxT3Client.connect(target.endpoint, socketPath);
        if (closing || entry.disposed) {
          await mux.close().catch(() => {});
          return;
        }
        entry.backend = mux;
        entry.id = mux.descriptor.environmentId;
        entry.label = target.isLocal ? mux.descriptor.label : target.label || mux.descriptor.label;
        const sub = mux.subscribeStatus({
          onSummary: (summary) => {
            entry.reconnectAttempt = 0;
            clearReconnectTimer(entry);
            entry.error = undefined;
            entry.snapshot = summary;
            emitMerged();
          },
          onError: (err) => {
            const msg = err instanceof Error ? err.message : String(err);
            debugLog("status-stream", `Mux status error for ${entry.label}`, err);
            entry.error = msg;
            entry.snapshot = null;
            if (!msg.startsWith("Reconnecting to ")) {
              entry.backend = null;
              scheduleReconnect(entry);
            }
            emitMerged();
          },
        });
        const navSub = mux.subscribeNav({
          onSelect: (ev) => {
            if (ev.source === "triage:open" && ev.threadId) {
              process.stdout.write(
                `${JSON.stringify({
                  event: "open_thread",
                  threadId: ev.threadId,
                  environmentId: entry.id,
                })}\n`,
              );
            } else if (ev.source === "triage:next") {
              process.stdout.write(
                `${JSON.stringify({ event: "next_waiting_thread", excludeThreadId: ev.threadId })}\n`,
              );
            } else if (ev.source === "triage:new") {
              process.stdout.write(`${JSON.stringify({ event: "new_thread_prompt" })}\n`);
            } else if (ev.source?.startsWith("triage:new:")) {
              const pid = ev.source.slice("triage:new:".length);
              process.stdout.write(
                `${JSON.stringify({
                  event: "new_thread_prompt",
                  projectId: pid || undefined,
                  environmentId: entry.id,
                })}\n`,
              );
            }
          },
        });
        entry.cleanup = async () => {
          await navSub.close().catch(() => {});
          await sub.close().catch(() => {});
          await mux.close().catch(() => {});
        };
      } else {
        const client = await T3Client.connect(target.endpoint);
        if (closing || entry.disposed) {
          await client.close().catch(() => {});
          return;
        }
        entry.backend = client;
        entry.id = client.descriptor.environmentId;
        entry.label = target.isLocal
          ? client.descriptor.label
          : target.label || client.descriptor.label;
        let latestShell = null as Awaited<ReturnType<T3Client["waitForShellSnapshot"]>> | null;
        let latestWf = null as WorkflowRunsSnapshot | null;
        let snoozeWakeTimer: ReturnType<typeof setTimeout> | null = null;
        const clearSnoozeTimer = () => {
          if (snoozeWakeTimer !== null) {
            clearTimeout(snoozeWakeTimer);
            snoozeWakeTimer = null;
          }
        };
        const recompute = () => {
          entry.reconnectAttempt = 0;
          clearReconnectTimer(entry);
          clearSnoozeTimer();
          entry.error = undefined;
          entry.snapshot = computeInboxSnapshot({
            descriptor: client.descriptor,
            serverConfig: client.serverConfig,
            serverUrl: client.endpoint.httpBaseUrl,
            shell: latestShell,
            workflows: latestWf,
            activeThreadId,
            sshHost: target.sshHost,
          });
          const wakeDelayMs = computeNextSnoozeWakeDelayMs(entry.snapshot);
          if (wakeDelayMs !== null && !closing && !entry.disposed) {
            snoozeWakeTimer = setTimeout(() => {
              snoozeWakeTimer = null;
              if (!closing && !entry.disposed) recompute();
            }, wakeDelayMs);
            if (typeof (snoozeWakeTimer as { unref?: () => void }).unref === "function") {
              (snoozeWakeTimer as { unref: () => void }).unref();
            }
          }
          emitMerged();
        };
        const shellSub = client.subscribeShell({
          onSnapshot: (snap) => {
            latestShell = snap;
            recompute();
          },
          onError: (err) => {
            debugLog("status-stream", `Direct shell error for ${entry.label}`, err);
            clearSnoozeTimer();
            entry.error = err instanceof Error ? err.message : String(err);
            entry.snapshot = null;
            entry.backend = null;
            emitMerged();
            scheduleReconnect(entry);
          },
        });
        const wfSub = client.subscribeWorkflows({
          onSnapshot: (snap) => {
            latestWf = snap;
            recompute();
          },
        });
        entry.cleanup = async () => {
          clearSnoozeTimer();
          await shellSub.close().catch(() => {});
          await wfSub.close().catch(() => {});
          await client.close().catch(() => {});
        };
      }
    } catch (err) {
      debugLog("status-stream", `Connect failed for ${entry.label}`, err);
      entry.error = err instanceof Error ? err.message : String(err);
      entry.snapshot = null;
      entry.backend = null;
      emitMerged();
      scheduleReconnect(entry);
    } finally {
      entry.connecting = false;
      if (entry.reconnectRequested && !closing && !entry.disposed) {
        entry.reconnectRequested = false;
        void connectEntry(entry);
      }
    }
  };

  const attachEnvironment = async (target: ResolvedEnvironmentTarget): Promise<void> => {
    const key = target.endpoint.httpBaseUrl;
    const existing = envEntries.get(key);
    if (existing) {
      const targetChanged =
        existing.target.endpoint.httpBaseUrl !== target.endpoint.httpBaseUrl ||
        existing.target.endpoint.wsBaseUrl !== target.endpoint.wsBaseUrl ||
        existing.target.endpoint.bearerToken !== target.endpoint.bearerToken ||
        existing.target.label !== target.label ||
        existing.target.sshHost !== target.sshHost;
      if (!targetChanged) return;
      existing.target = target;
      existing.url = target.endpoint.httpBaseUrl;
      existing.label = target.label;
      existing.sshHost = target.sshHost;
      existing.reconnectAttempt = 0;
      clearReconnectTimer(existing);
      if (existing.connecting) {
        existing.reconnectRequested = true;
        return;
      }
      if (existing.cleanup) {
        const prevCleanup = existing.cleanup;
        existing.cleanup = undefined;
        existing.backend = null;
        await prevCleanup().catch(() => {});
      }
      await connectEntry(existing);
      return;
    }

    const staleSameId = !target.isLocal
      ? [...envEntries.values()].find((e) => !e.isLocal && e.id === target.id && e.key !== key)
      : undefined;
    if (staleSameId) {
      await detachEnvironmentByUrl(staleSameId.key);
    }

    const entry: EnvLiveEntry = {
      key,
      target,
      id: target.id,
      label: target.label,
      url: target.endpoint.httpBaseUrl,
      isLocal: target.isLocal,
      ...(target.sshHost ? { sshHost: target.sshHost } : {}),
      backend: null,
      snapshot: null,
      reconnectAttempt: 0,
      reconnectTimer: null,
      connecting: false,
      reconnectRequested: false,
      disposed: false,
    };
    envEntries.set(key, entry);
    await connectEntry(entry);
  };

  const resolveBackendForCommand = (cmd: StatusStreamCommand): T3Backend | null => {
    const entries = [...envEntries.values()].filter((e) => e.backend !== null);
    if (entries.length === 0) return null;

    if (cmd.environmentId) {
      const hit = entries.find(
        (e) =>
          e.id === cmd.environmentId || e.label.toLowerCase() === cmd.environmentId!.toLowerCase(),
      );
      // Never silently redirect a command targeting an explicitly named offline host to local.
      return hit?.backend ?? null;
    }

    if (cmd.threadId) {
      for (const e of entries) {
        const snap = e.snapshot;
        if (!snap) continue;
        const all = [...snap.inbox, ...snap.working, ...snap.snoozed, ...snap.settled];
        if (all.some((t) => t.id === cmd.threadId)) {
          return e.backend;
        }
      }
    }

    if (cmd.projectId) {
      for (const e of entries) {
        if (e.snapshot?.projects.some((p) => p.id === cmd.projectId)) {
          return e.backend;
        }
      }
    }

    return entries.find((e) => e.isLocal)?.backend ?? entries[0]?.backend ?? null;
  };

  const detachEnvironmentByUrl = async (url: string): Promise<boolean> => {
    const existing = envEntries.get(url);
    if (!existing) return false;
    existing.disposed = true;
    clearReconnectTimer(existing);
    envEntries.delete(url);
    await existing.cleanup?.().catch(() => {});
    return true;
  };

  const syncAllPeers = async (): Promise<{
    readonly pairedCount: number;
    readonly removedCount: number;
  }> => {
    const localEntry = [...envEntries.values()].find((e) => e.isLocal && e.backend);
    if (!localEntry?.backend) return { pairedCount: 0, removedCount: 0 };
    const res = await syncPeerLinkedEnvironments(localEntry.backend);
    for (const removed of res.removed) {
      await detachEnvironmentByUrl(removed.httpBaseUrl);
    }
    for (const { entry: saved, bearerToken } of res.paired) {
      await attachEnvironment({
        id: saved.id,
        label: saved.label,
        isLocal: false,
        ...(saved.sshHost ? { sshHost: saved.sshHost } : {}),
        endpoint: {
          httpBaseUrl: saved.httpBaseUrl,
          wsBaseUrl: saved.wsBaseUrl,
          bearerToken,
          source: "flags",
        },
      });
    }
    if (res.removed.length > 0) {
      emitMerged();
    }
    return { pairedCount: res.paired.length, removedCount: res.removed.length };
  };

  const initialTargets = options.url
    ? [
        await resolveEnvironmentEndpoint({
          url: options.url,
          token: options.token,
          baseDir: options.baseDir,
        }),
      ]
    : await discoverAllEnvironments({ baseDir: options.baseDir });

  if (initialTargets.length === 0) {
    process.stdout.write(
      `${JSON.stringify({
        connected: false,
        error: "No running local or saved remote T3 Code servers found.",
        environments: [],
      })}\n`,
    );
  } else {
    await Promise.all(initialTargets.map((t) => attachEnvironment(t)));
    void syncAllPeers().catch(() => {});
  }

  const feed = createNdjsonLineReader((line) => {
    let parsed: StatusStreamCommand;
    try {
      parsed = JSON.parse(line) as StatusStreamCommand;
    } catch {
      return;
    }
    if (!parsed || typeof parsed.cmd !== "string") return;

    void (async () => {
      if (parsed.cmd === "select" && parsed.threadId) {
        activeThreadId = parsed.threadId;
        if (parsed.environmentId) activeEnvironmentId = parsed.environmentId;
      }

      if (parsed.cmd === "env_add" && parsed.url) {
        try {
          const { entry: saved, bearerToken } = await pairAndSaveRemoteEnvironment({
            url: parsed.url,
            pairingCode: parsed.pairingCode,
            bearerToken: parsed.token,
            label: parsed.label,
            sshHost: parsed.sshHost,
            source: "manual",
          });
          await attachEnvironment({
            id: saved.id,
            label: saved.label,
            isLocal: false,
            ...(saved.sshHost ? { sshHost: saved.sshHost } : {}),
            endpoint: {
              httpBaseUrl: saved.httpBaseUrl,
              wsBaseUrl: saved.wsBaseUrl,
              bearerToken,
              source: "flags",
            },
          });
          process.stdout.write(
            `${JSON.stringify({
              event: "env_added",
              environmentId: saved.id,
              label: saved.label,
              requestId: parsed.requestId,
            })}\n`,
          );
          emitMerged();
        } catch (err) {
          process.stdout.write(
            `${JSON.stringify({
              event: "env_error",
              error: err instanceof Error ? err.message : String(err),
              requestId: parsed.requestId,
            })}\n`,
          );
        }
        return;
      }

      if (parsed.cmd === "env_remove" && parsed.environmentId) {
        const { removed } = await removeSavedEnvironmentAsync(parsed.environmentId);
        if (removed) {
          await detachEnvironmentByUrl(removed.httpBaseUrl);
          emitMerged();
        }
        return;
      }

      if (parsed.cmd === "env_reconnect") {
        const wanted = parsed.environmentId?.trim().toLowerCase();
        const targets = [...envEntries.values()].filter((e) =>
          wanted
            ? e.id.toLowerCase() === wanted ||
              e.label.toLowerCase() === wanted ||
              e.url.toLowerCase() === wanted
            : e.backend === null,
        );
        await Promise.all(
          targets.map((e) => {
            e.reconnectAttempt = 0;
            clearReconnectTimer(e);
            return connectEntry(e);
          }),
        );
        emitMerged();
        return;
      }

      if (parsed.cmd === "refresh") {
        if (!options.url) {
          const desired = await discoverAllEnvironments({ baseDir: options.baseDir });
          const desiredUrls = new Set(desired.map((d) => d.endpoint.httpBaseUrl));
          for (const [url, entry] of [...envEntries.entries()]) {
            if (!entry.isLocal && !desiredUrls.has(url)) {
              await detachEnvironmentByUrl(url);
            }
          }
          for (const target of desired) {
            void attachEnvironment(target);
          }
        }
        const offline = [...envEntries.values()].filter((e) => e.backend === null);
        for (const e of offline) {
          e.reconnectAttempt = 0;
          clearReconnectTimer(e);
          void connectEntry(e);
        }
        emitMerged();
        return;
      }

      if (parsed.cmd === "env_sync_peers") {
        const { pairedCount, removedCount } = await syncAllPeers();
        process.stdout.write(
          `${JSON.stringify({
            event: "env_synced",
            pairedCount,
            removedCount,
            requestId: parsed.requestId,
          })}\n`,
        );
        emitMerged();
        return;
      }

      if (parsed.cmd === "refresh_limits") {
        await Promise.all(
          [...envEntries.values()]
            .filter((e) => e.backend)
            .map((e) => e.backend!.refreshUsageLimits(true).catch(() => {})),
        );
        emitMerged();
        return;
      }

      if (parsed.cmd === "search_threads") {
        const query = (parsed.query ?? "").trim();
        if (!query) {
          emitJson({
            event: "search_threads_result",
            query,
            matches: [],
            requestId: parsed.requestId,
          });
          return;
        }
        const targets = [...envEntries.values()].filter(
          (e) => typeof e.backend?.searchThreads === "function",
        );
        const perHost = await Promise.all(
          targets.map(async (entry) => {
            const b = entry.backend!;
            try {
              const [res, snap] = await Promise.all([
                b.searchThreads!(query, { limit: 20 }),
                b.waitForShellSnapshot(5_000),
              ]);
              const byId = new Map(snap.threads.map((t) => [t.id, t]));
              const projById = new Map(snap.projects.map((p) => [p.id, p.title]));
              return (res.matches ?? []).map((m) => {
                const th = byId.get(m.threadId);
                return {
                  threadId: m.threadId,
                  title: th?.title ?? m.threadId,
                  project: th ? (projById.get(th.projectId) ?? "") : "",
                  snippet: m.snippet,
                  environmentId: b.descriptor.environmentId,
                  environment: entry.label,
                };
              });
            } catch {
              return [];
            }
          }),
        );
        emitJson({
          event: "search_threads_result",
          query,
          matches: perHost.flat().slice(0, 40),
          requestId: parsed.requestId,
        });
        return;
      }

      const backend = resolveBackendForCommand(parsed);
      if (!backend) {
        emitJson({
          event: "cmd_error",
          cmd: parsed.cmd,
          error: parsed.environmentId
            ? `Host “${parsed.environmentId}” is offline.`
            : "No connected T3 Code host available for that action.",
          requestId: parsed.requestId,
        });
        return;
      }
      await handleStatusStreamCommand(backend, parsed, emitMerged);
    })().catch((err) => {
      const msg = err instanceof Error ? err.message : String(err);
      debugLog("status-stream", `cmd ${parsed.cmd} failed`, err);
      emitJson({
        event: "cmd_error",
        cmd: parsed.cmd,
        error: msg,
        requestId: parsed.requestId,
      });
      process.stderr.write(`t3-tern status-stream cmd ${parsed.cmd} failed: ${msg}\n`);
    });
  });

  process.stdin.on("data", (chunk) => {
    feed(typeof chunk === "string" ? chunk : new Uint8Array(chunk));
  });

  await new Promise<void>((resolve) => {
    const done = () => {
      if (closing) return;
      closing = true;
      process.stdin.pause();
      for (const e of envEntries.values()) {
        e.disposed = true;
        clearReconnectTimer(e);
      }
      void Promise.all([...envEntries.values()].map((e) => e.cleanup?.().catch(() => {}))).finally(
        () => {
          resolve();
          process.exit(0);
        },
      );
    };
    process.on("SIGINT", done);
    process.on("SIGTERM", done);
    process.stdout.on("error", done);
    process.stdin.on("end", done);
    process.stdin.resume();
  });
}
