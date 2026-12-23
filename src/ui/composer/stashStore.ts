import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export interface PromptStashEntry {
  readonly id: string;
  readonly text: string;
  readonly threadId?: string;
  readonly threadTitle?: string;
  readonly createdAt: number;
}

export interface PromptStashStore {
  list(): readonly PromptStashEntry[];
  push(
    text: string,
    meta?: { readonly threadId?: string; readonly threadTitle?: string },
  ): PromptStashEntry | null;
  pop(id: string): PromptStashEntry | undefined;
  remove(id: string): boolean;
  clear(): number;
}

const MAX_STASH_ENTRIES = 30;

export function defaultStashStorePath(): string {
  const cacheHome = process.env.XDG_CACHE_HOME || join(homedir(), ".cache");
  return join(cacheHome, "t3-tern", "stashes.json");
}

function readStashFile(filePath: string): PromptStashEntry[] {
  try {
    const raw = readFileSync(filePath, "utf8");
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const out: PromptStashEntry[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== "object" || Array.isArray(item)) continue;
      const rec = item as Record<string, unknown>;
      if (typeof rec.id !== "string" || rec.id.length === 0) continue;
      if (typeof rec.text !== "string" || rec.text.trim().length === 0) continue;
      const createdAt =
        typeof rec.createdAt === "number" && Number.isFinite(rec.createdAt) ? rec.createdAt : 0;
      out.push({
        id: rec.id,
        text: rec.text,
        ...(typeof rec.threadId === "string" && rec.threadId.length > 0
          ? { threadId: rec.threadId }
          : {}),
        ...(typeof rec.threadTitle === "string" && rec.threadTitle.length > 0
          ? { threadTitle: rec.threadTitle }
          : {}),
        createdAt,
      });
    }
    return out;
  } catch {
    return [];
  }
}

function writeStashFile(filePath: string, entries: readonly PromptStashEntry[]): void {
  try {
    mkdirSync(dirname(filePath), { recursive: true, mode: 0o700 });
    const tmp = `${filePath}.${process.pid}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(entries, null, 2)}\n`, { mode: 0o600 });
    renameSync(tmp, filePath);
  } catch {
    // Ignore disk errors so composer interaction never fails
  }
}

export function formatStashPreview(
  entry: PromptStashEntry,
  nowMs = Date.now(),
): { readonly label: string; readonly detail: string } {
  const firstLine =
    entry.text
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find((l) => l.length > 0) ?? "(empty)";
  const label = firstLine.length > 68 ? `${firstLine.slice(0, 67)}…` : firstLine;
  const lineCount = entry.text.split(/\r?\n/).length;
  const ageSec = Math.max(0, Math.floor((nowMs - entry.createdAt) / 1000));
  const age =
    ageSec < 60
      ? "just now"
      : ageSec < 3600
        ? `${Math.floor(ageSec / 60)}m ago`
        : ageSec < 86400
          ? `${Math.floor(ageSec / 3600)}h ago`
          : `${Math.floor(ageSec / 86400)}d ago`;
  const parts: string[] = [];
  if (entry.threadTitle) parts.push(entry.threadTitle.slice(0, 32));
  parts.push(lineCount === 1 ? "1 line" : `${lineCount} lines`);
  parts.push(age);
  return { label, detail: parts.join(" · ") };
}

export function createPromptStashStore(options?: {
  readonly filePath?: string;
  readonly maxEntries?: number;
}): PromptStashStore {
  const filePath = options?.filePath ?? defaultStashStorePath();
  const maxEntries = options?.maxEntries ?? MAX_STASH_ENTRIES;

  return {
    list(): readonly PromptStashEntry[] {
      return readStashFile(filePath);
    },

    push(text, meta) {
      if (text.trim().length === 0) return null;
      const current = readStashFile(filePath);
      const entry: PromptStashEntry = {
        id: randomUUID().slice(0, 12),
        text,
        ...(meta?.threadId ? { threadId: meta.threadId } : {}),
        ...(meta?.threadTitle ? { threadTitle: meta.threadTitle } : {}),
        createdAt: Date.now(),
      };
      const next = [entry, ...current].slice(0, maxEntries);
      writeStashFile(filePath, next);
      return entry;
    },

    pop(id: string): PromptStashEntry | undefined {
      const current = readStashFile(filePath);
      const idx = current.findIndex((e) => e.id === id);
      if (idx === -1) return undefined;
      const [removed] = current.splice(idx, 1);
      writeStashFile(filePath, current);
      return removed;
    },

    remove(id: string): boolean {
      const current = readStashFile(filePath);
      const next = current.filter((e) => e.id !== id);
      if (next.length === current.length) return false;
      writeStashFile(filePath, next);
      return true;
    },

    clear(): number {
      const current = readStashFile(filePath);
      if (current.length === 0) return 0;
      writeStashFile(filePath, []);
      return current.length;
    },
  };
}
