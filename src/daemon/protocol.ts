import { existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";

export const MUX_PROTOCOL_VERSION = 9 as const;

export const MUX_CALL_METHODS = [
  "sendMessage",
  "launchThread",
  "stopThread",
  "respondApproval",
  "respondUserInput",
  "dismissUserInput",
  "answerSecretRequest",
  "answerFeedbackRequest",
  "startThreadHandoff",
  "cancelThreadHandoff",
  "answerLinkRequest",
  "setModelSelection",
  "setRuntimeMode",
  "setInteractionMode",
  "settleThread",
  "unsettleThread",
  "archiveThread",
  "unarchiveThread",
  "deleteThread",
  "setThreadAutoSettle",
  "setThreadToolOverrides",
  "snoozeThread",
  "unsnoozeThread",
  "visitThread",
  "markThreadUnread",
  "pinThread",
  "unpinThread",
  "undoLastTriage",
  "getLastTriageUndo",
  "renameThread",
  "forkThread",
  "promoteQueuedToSteer",
  "cancelQueuedRun",
  "editQueuedRun",
  "retryWorkspacePreparation",
  "watchPullRequest",
  "unlinkPullRequest",
  "unlinkIssue",
  "getTurnDiff",
  "getFullThreadDiff",
  "getReviewDiffPreview",
  "revertCheckpoint",
  "searchWorkspaceEntries",
  "createAssetUrl",
  "answerWorkflow",
  "resumeWorkflow",
  "cancelWorkflow",
  "upsertScheduledTask",
  "setScheduledTaskEnabled",
  "deleteScheduledTask",
  "runScheduledTaskNow",
  "getServerConfig",
  "refreshUsageLimits",
  "getUsageSummary",
  "listPeerLinks",
  "pairClientWithPeer",
  "forceStopThread",
  "searchThreads",
  "searchThread",
  "getTurnItem",
  "getOlderSettledThreads",
  "getArchivedShellSnapshot",
  "listPullRequests",
  "listAgentTools",
  "getThreadHistoryPage",
  "readProjectFile",
  "listVcsRefs",
  "switchVcsRef",
  "preparePullRequestThread",
  "cancelWorktreeSetup",
] as const;

let cachedBuildStamp: string | null = null;

function statStamp(path: string): string | null {
  try {
    const st = statSync(path);
    return `${Math.trunc(st.mtimeMs)}:${st.size}`;
  } catch {
    return null;
  }
}

export function detectAotProgramFileFromCmdline(): string | null {
  const envAot = process.env.T3_TERN_AOT_FILE;
  if (envAot && statStamp(envAot) !== null) {
    return envAot;
  }
  if (process.platform === "linux") {
    try {
      const args = readFileSync("/proc/self/cmdline", "utf8").split("\0");
      for (let i = 0; i < args.length; i += 1) {
        const arg = args[i] ?? "";
        if (arg === "--aot-program-file" && args[i + 1]) {
          return args[i + 1]!;
        }
        if (arg.startsWith("--aot-program-file=")) {
          return arg.slice("--aot-program-file=".length);
        }
      }
    } catch {
      // Ignore if /proc/self/cmdline is unavailable
    }
  }
  const cwdCandidate = join(process.cwd(), "dist", ["t3-tern", "aot"].join("."));
  if (statStamp(cwdCandidate) !== null) return cwdCandidate;
  return null;
}

/**
 * Stable per-build fingerprint so clients automatically restart a stale mux daemon
 * after `bun run build` produces a newer AOT/standalone binary.
 */
export function computeMuxBuildStamp(): string {
  if (cachedBuildStamp !== null) return cachedBuildStamp;
  const selfPath = fileURLToPath(import.meta.url);
  const isCompiledBunfs = selfPath.includes("/$bunfs/") || selfPath.includes("\\$bunfs\\");
  if (isCompiledBunfs) {
    const execBase = basename(process.execPath).toLowerCase();
    const isBunHost = execBase === "bun" || execBase === "bun.exe";
    const target = isBunHost ? detectAotProgramFileFromCmdline() : process.execPath;
    const stamp = target ? statStamp(target) : null;
    cachedBuildStamp = stamp ? `aot:${stamp}` : `v${MUX_PROTOCOL_VERSION}`;
  } else {
    const stamp = statStamp(selfPath);
    cachedBuildStamp = stamp ? `src:${stamp}` : `v${MUX_PROTOCOL_VERSION}`;
  }
  return cachedBuildStamp;
}

export function defaultMuxSocketPath(): string {
  if (process.env.T3_TERN_SOCKET && process.env.T3_TERN_SOCKET.length > 0) {
    return process.env.T3_TERN_SOCKET;
  }
  const uid = typeof process.getuid === "function" ? process.getuid() : "user";
  const runtimeDir = process.env.XDG_RUNTIME_DIR;
  if (runtimeDir && runtimeDir.length > 0) {
    return join(runtimeDir, `t3-tern-${uid}.sock`);
  }
  if (process.platform === "win32") {
    return join(tmpdir(), `t3-tern-${uid}.sock`);
  }
  const xdgCache = process.env.XDG_CACHE_HOME;
  const home = homedir();
  const preferredDir =
    xdgCache && xdgCache.length > 0
      ? join(xdgCache, "t3-tern")
      : home && home.length > 0
        ? join(home, ".cache", "t3-tern")
        : join(tmpdir(), `t3-tern-${uid}`);
  const preferredSock = join(preferredDir, `t3-tern-${uid}.sock`);
  // Keep Unix socket path well within the 104-108 byte sun_path limit.
  const dir = preferredSock.length <= 96 ? preferredDir : join(tmpdir(), `t3-tern-${uid}`);
  try {
    if (!existsSync(dir)) {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
    }
  } catch {
    // startMuxDaemon enforces parent directory creation and permissions strictly.
  }
  return join(dir, `t3-tern-${uid}.sock`);
}

export type MuxClientRequest =
  | { readonly id: number; readonly op: "ping" }
  | { readonly id: number; readonly op: "shutdown" }
  | {
      readonly id: number;
      readonly op: "hello";
      readonly httpBaseUrl: string;
      readonly wsBaseUrl: string;
      readonly bearerToken: string;
    }
  | {
      readonly id: number;
      readonly op: "subscribe";
      readonly subId: string;
      readonly kind:
        | "shell"
        | "thread"
        | "workflows"
        | "scheduledTasks"
        | "status"
        | "nav"
        | "commandOutput"
        | "promptSuggestion"
        | "worktreeSetup";
      readonly threadId?: string;
      readonly itemId?: string;
    }
  | {
      readonly id: number;
      readonly op: "unsubscribe";
      readonly subId: string;
    }
  | {
      readonly id: number;
      readonly op: "nav";
      readonly threadId: string;
      readonly source?: string;
    }
  | {
      readonly id: number;
      readonly op: "call";
      readonly method: string;
      readonly args: readonly unknown[];
    };

export type MuxServerMessage =
  | { readonly kind: "response"; readonly id: number; readonly ok: true; readonly result: unknown }
  | { readonly kind: "response"; readonly id: number; readonly ok: false; readonly error: string }
  | {
      readonly kind: "event";
      readonly subId: string;
      readonly eventKind:
        | "shell"
        | "thread"
        | "workflows"
        | "scheduledTasks"
        | "status"
        | "nav"
        | "commandOutput"
        | "promptSuggestion"
        | "worktreeSetup"
        | "error";
      readonly data: unknown;
    };

const DT_TAG = "__t3_dt";

export function encodeNdjson(msg: MuxClientRequest | MuxServerMessage): string {
  return `${JSON.stringify(msg)}\n`;
}

export function decodeNdjson<T>(line: string): T {
  return JSON.parse(line, (_key, value) => {
    if (
      value !== null &&
      typeof value === "object" &&
      !Array.isArray(value) &&
      DT_TAG in value &&
      typeof (value as Record<string, unknown>)[DT_TAG] === "number" &&
      Object.keys(value).length === 1
    ) {
      return new Date((value as Record<string, number>)[DT_TAG]!).toISOString();
    }
    return value;
  }) as T;
}

export const DEFAULT_MAX_QUEUED_BYTES = 16 * 1024 * 1024;

export interface BufferedWriterOptions {
  readonly maxQueuedBytes?: number;
  readonly onOverflow?: () => void;
}

export interface BufferedWriter {
  readonly write: (data: string) => void;
  readonly flush: () => void;
}

export function createBufferedSocketWriter(
  socket: {
    write(data: Uint8Array | string): number;
  },
  options?: BufferedWriterOptions,
): BufferedWriter {
  const encoder = new TextEncoder();
  const maxQueuedBytes = options?.maxQueuedBytes ?? DEFAULT_MAX_QUEUED_BYTES;
  const onOverflow = options?.onOverflow;
  const queue: Uint8Array[] = [];
  let offset = 0;
  let queuedBytes = 0;

  const clearQueue = (): void => {
    queue.length = 0;
    offset = 0;
    queuedBytes = 0;
  };

  const flush = (): void => {
    while (queue.length > 0) {
      const head = queue[0]!;
      const slice = offset > 0 ? head.subarray(offset) : head;
      let written: number;
      try {
        written = socket.write(slice);
      } catch {
        clearQueue();
        return;
      }
      if (written <= 0) {
        return;
      }
      if (written >= slice.byteLength) {
        queuedBytes -= slice.byteLength;
        queue.shift();
        offset = 0;
      } else {
        queuedBytes -= written;
        offset += written;
        return;
      }
    }
  };

  return {
    write(data: string) {
      const bytes = encoder.encode(data);
      if (maxQueuedBytes > 0 && queuedBytes + bytes.byteLength > maxQueuedBytes) {
        clearQueue();
        onOverflow?.();
        return;
      }
      queue.push(bytes);
      queuedBytes += bytes.byteLength;
      if (queue.length === 1) {
        flush();
      }
    },
    flush,
  };
}

export function createNdjsonLineReader(
  onLine: (line: string) => void,
): (chunk: Uint8Array | string) => void {
  const decoder = new TextDecoder();
  let buffer = "";
  return (chunk) => {
    buffer += typeof chunk === "string" ? chunk : decoder.decode(chunk, { stream: true });
    let newlineIndex = buffer.indexOf("\n");
    while (newlineIndex !== -1) {
      const line = buffer.slice(0, newlineIndex).trim();
      buffer = buffer.slice(newlineIndex + 1);
      if (line.length > 0) {
        onLine(line);
      }
      newlineIndex = buffer.indexOf("\n");
    }
  };
}
