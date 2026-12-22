import { appendFileSync, mkdirSync, renameSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

const MAX_LOG_BYTES = 512 * 1024;

export function isDebugLoggingEnabled(): boolean {
  const val = process.env.T3_TERN_DEBUG;
  return val === "1" || val === "true" || val === "yes";
}

export function defaultDebugLogPath(): string {
  if (process.env.T3_TERN_LOG && process.env.T3_TERN_LOG.length > 0) {
    return process.env.T3_TERN_LOG;
  }
  const cacheHome = process.env.XDG_CACHE_HOME || join(homedir(), ".cache");
  return join(cacheHome, "t3-tern", "mux.log");
}

export function debugLog(scope: string, message: string, err?: unknown): void {
  if (!isDebugLoggingEnabled()) return;
  const logPath = defaultDebugLogPath();
  try {
    mkdirSync(dirname(logPath), { recursive: true, mode: 0o700 });
    try {
      if (statSync(logPath).size >= MAX_LOG_BYTES) {
        renameSync(logPath, `${logPath}.1`);
      }
    } catch {
      // Log file does not exist yet
    }
    const detail =
      err === undefined ? "" : ` | ${err instanceof Error ? err.message : String(err)}`;
    const line = `${new Date().toISOString()} [pid=${process.pid}] [${scope}] ${message}${detail}\n`;
    appendFileSync(logPath, line, { mode: 0o600 });
  } catch {
    // Never break runtime paths if log disk is unwritable
  }
}
