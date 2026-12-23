import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export interface PersistedDraft {
  readonly text: string;
  readonly cursor: number;
  readonly updatedAt: number;
}

export interface ThreadDraftStore {
  get(threadId: string): PersistedDraft | undefined;
  set(threadId: string, text: string, cursor: number): void;
  delete(threadId: string): void;
  flush(): void;
  dispose(): void;
}

const MAX_STORED_DRAFTS = 50;
const FLUSH_DEBOUNCE_MS = 400;

export function defaultDraftStorePath(): string {
  const cacheHome = process.env.XDG_CACHE_HOME || join(homedir(), ".cache");
  return join(cacheHome, "t3-tern", "drafts.json");
}

function readDraftFile(filePath: string): Map<string, PersistedDraft> {
  const out = new Map<string, PersistedDraft>();
  try {
    const raw = readFileSync(filePath, "utf8");
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return out;
    for (const [id, entry] of Object.entries(parsed as Record<string, unknown>)) {
      if (!entry || typeof entry !== "object") continue;
      const rec = entry as Record<string, unknown>;
      if (typeof rec.text !== "string" || rec.text.length === 0) continue;
      const cursor =
        typeof rec.cursor === "number" && Number.isFinite(rec.cursor)
          ? Math.max(0, Math.min(rec.cursor, rec.text.length))
          : rec.text.length;
      const updatedAt =
        typeof rec.updatedAt === "number" && Number.isFinite(rec.updatedAt) ? rec.updatedAt : 0;
      out.set(id, { text: rec.text, cursor, updatedAt });
    }
  } catch {
    // Missing or unreadable cache file starts empty
  }
  return out;
}

function pruneDrafts(map: Map<string, PersistedDraft>, limit: number): void {
  if (map.size <= limit) return;
  const sorted = [...map.entries()].sort((a, b) => b[1].updatedAt - a[1].updatedAt);
  map.clear();
  for (const [id, entry] of sorted.slice(0, limit)) {
    map.set(id, entry);
  }
}

export function createThreadDraftStore(options?: {
  readonly filePath?: string;
  readonly maxEntries?: number;
  readonly debounceMs?: number;
}): ThreadDraftStore {
  const filePath = options?.filePath ?? defaultDraftStorePath();
  const maxEntries = options?.maxEntries ?? MAX_STORED_DRAFTS;
  const debounceMs = options?.debounceMs ?? FLUSH_DEBOUNCE_MS;

  const entries = readDraftFile(filePath);
  let lastUpdatedAt = 0;
  for (const e of entries.values()) {
    if (e.updatedAt > lastUpdatedAt) lastUpdatedAt = e.updatedAt;
  }
  const dirtyKeys = new Set<string>();
  const deletedKeys = new Set<string>();
  let dirty = false;
  let flushTimer: ReturnType<typeof setTimeout> | null = null;

  const flush = (): void => {
    if (flushTimer !== null) {
      clearTimeout(flushTimer);
      flushTimer = null;
    }
    if (!dirty) return;
    dirty = false;
    try {
      // Merge ONLY keys modified or deleted by THIS tab into the fresh disk snapshot
      // so a sibling tab's deletion is never resurrected by stale in-memory entries.
      const disk = readDraftFile(filePath);
      for (const id of dirtyKeys) {
        const entry = entries.get(id);
        if (!entry) continue;
        const existing = disk.get(id);
        if (!existing || entry.updatedAt >= existing.updatedAt) {
          disk.set(id, entry);
        }
      }
      for (const id of deletedKeys) {
        disk.delete(id);
      }
      dirtyKeys.clear();
      deletedKeys.clear();
      pruneDrafts(disk, maxEntries);

      mkdirSync(dirname(filePath), { recursive: true, mode: 0o700 });
      const tmpPath = `${filePath}.${process.pid}.tmp`;
      const obj: Record<string, PersistedDraft> = {};
      for (const [id, entry] of disk) {
        obj[id] = entry;
      }
      writeFileSync(tmpPath, JSON.stringify(obj), { mode: 0o600 });
      renameSync(tmpPath, filePath);
    } catch {
      // Ignore disk errors so composer input is never disrupted
    }
  };

  const scheduleFlush = (): void => {
    dirty = true;
    if (flushTimer !== null) return;
    flushTimer = setTimeout(flush, debounceMs);
  };

  return {
    get(threadId: string): PersistedDraft | undefined {
      if (dirtyKeys.has(threadId)) return entries.get(threadId);
      if (deletedKeys.has(threadId)) return undefined;
      const fresh = readDraftFile(filePath).get(threadId);
      if (fresh) entries.set(threadId, fresh);
      else entries.delete(threadId);
      return fresh;
    },

    set(threadId: string, text: string, cursor: number): void {
      if (text.length === 0) {
        this.delete(threadId);
        return;
      }
      deletedKeys.delete(threadId);
      dirtyKeys.add(threadId);
      lastUpdatedAt = Math.max(Date.now(), lastUpdatedAt + 1);
      entries.set(threadId, {
        text,
        cursor: Math.max(0, Math.min(cursor, text.length)),
        updatedAt: lastUpdatedAt,
      });
      pruneDrafts(entries, maxEntries);
      scheduleFlush();
    },

    delete(threadId: string): void {
      const had = entries.delete(threadId);
      dirtyKeys.delete(threadId);
      if (had || readDraftFile(filePath).has(threadId)) {
        deletedKeys.add(threadId);
        scheduleFlush();
      }
    },

    flush,

    dispose(): void {
      flush();
    },
  };
}
