import {
  existsSync,
  type FSWatcher,
  mkdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  watch,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";

import { resolveTernBin, resolveTernBlockTarget } from "../tern/ternBlocks.ts";

export type DraftEditorMode = "tern" | "external";

export interface DraftEditorSession {
  readonly filePath: string;
  readonly mode: DraftEditorMode;
  readonly isOpen: () => boolean;
  readonly focus: () => boolean;
  readonly dispose: () => void;
}

const GUI_WAIT_EDITORS = new Set(["code", "code-insiders", "cursor", "windsurf", "zed"]);
const SUBL_EDITORS = new Set(["subl", "sublime_text"]);

export function defaultPreferencesPath(): string {
  const configHome = process.env.XDG_CONFIG_HOME || join(homedir(), ".config");
  return join(configHome, "t3-tern", "preferences.json");
}

export function defaultDraftEditsDir(): string {
  const cacheHome = process.env.XDG_CACHE_HOME || join(homedir(), ".cache");
  return join(cacheHome, "t3-tern", "draft-edits");
}

export function loadDraftEditorMode(filePath = defaultPreferencesPath()): DraftEditorMode {
  try {
    const raw = readFileSync(filePath, "utf8");
    const parsed = JSON.parse(raw) as unknown;
    if (
      parsed &&
      typeof parsed === "object" &&
      !Array.isArray(parsed) &&
      (parsed as Record<string, unknown>).draftEditor === "external"
    ) {
      return "external";
    }
  } catch {
    // Missing or unreadable preferences default to Tern's native editor block
  }
  return "tern";
}

export function saveDraftEditorMode(
  mode: DraftEditorMode,
  filePath = defaultPreferencesPath(),
): void {
  try {
    let existing: Record<string, unknown> = {};
    try {
      const raw = readFileSync(filePath, "utf8");
      const parsed = JSON.parse(raw) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        existing = parsed as Record<string, unknown>;
      }
    } catch {
      // Fresh preferences file
    }
    const next = { ...existing, draftEditor: mode };
    mkdirSync(dirname(filePath), { recursive: true, mode: 0o700 });
    const tmp = `${filePath}.${process.pid}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
    renameSync(tmp, filePath);
  } catch {
    // Ignore disk errors so UI toggling never throws
  }
}

export function splitEditorWords(raw: string): string[] {
  const parts: string[] = [];
  let cur = "";
  let quote: "'" | '"' | null = null;
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i]!;
    if (quote) {
      if (ch === quote) quote = null;
      else cur += ch;
    } else if (ch === "'" || ch === '"') {
      quote = ch;
    } else if (/\s/.test(ch)) {
      if (cur.length > 0) {
        parts.push(cur);
        cur = "";
      }
    } else {
      cur += ch;
    }
  }
  if (cur.length > 0) parts.push(cur);
  return parts;
}

export interface ExternalEditorLaunch {
  readonly kind: "direct" | "tern-split";
  readonly argv: readonly string[];
  readonly label: string;
}

/**
 * Resolves `$VISUAL` / `$EDITOR` (defaulting to `vi`) into either a direct GUI
 * launch (`code --wait`, `zed --wait`, `subl -w`) or a native Tern split pane
 * running the terminal editor.
 */
export function buildExternalEditorLaunch(
  filePath: string,
  env: Readonly<Record<string, string | undefined>> = process.env,
): ExternalEditorLaunch {
  const raw = (env.VISUAL || env.EDITOR || "").trim();
  const tokens = raw ? splitEditorWords(raw) : [];
  const cmd = tokens[0] || "vi";
  const extraArgs = tokens.slice(1);
  const base = basename(cmd).toLowerCase();

  if (GUI_WAIT_EDITORS.has(base)) {
    const hasWait = extraArgs.some((a) => a === "--wait" || a === "-w");
    return {
      kind: "direct",
      argv: [cmd, ...extraArgs, ...(hasWait ? [] : ["--wait"]), filePath],
      label: base,
    };
  }
  if (SUBL_EDITORS.has(base)) {
    const hasWait = extraArgs.some((a) => a === "-w" || a === "--wait");
    return {
      kind: "direct",
      argv: [cmd, ...extraArgs, ...(hasWait ? [] : ["-w"]), filePath],
      label: base,
    };
  }

  return {
    kind: "tern-split",
    argv: [
      resolveTernBin(env),
      "split",
      resolveTernBlockTarget(env.TERN_PANE),
      "right",
      "--",
      cmd,
      ...extraArgs,
      filePath,
    ],
    label: base,
  };
}

export function buildTernDraftOpenArgv(
  filePath: string,
  options?: {
    readonly wait?: boolean;
    readonly split?: boolean;
    readonly env?: Readonly<Record<string, string | undefined>>;
  },
): string[] {
  const bin = resolveTernBin(options?.env);
  const args = [bin, "open"];
  if (options?.split !== false) args.push("--split", "right");
  if (options?.wait) args.push("--wait");
  args.push(filePath);
  return args;
}

function sanitizeDraftFilenameKey(key: string): string {
  const clean = key.replace(/[^a-zA-Z0-9_.-]/g, "_").slice(0, 48);
  return clean.length > 0 ? clean : "draft";
}

function normalizeDraftText(raw: string): string {
  const lf = raw.replace(/\r\n/g, "\n");
  // Trim a single trailing newline added automatically by editors (e.g. Vim/POSIX EOL)
  return lf.endsWith("\n") ? lf.slice(0, -1) : lf;
}

/**
 * Opens the composer draft in Tern's native File block (`tern open --split right --wait`)
 * or an external `$VISUAL`/`$EDITOR`, watching the file for live sync on every save.
 */
export function startDraftEditorSession(input: {
  readonly draftKey: string;
  readonly initialText: string;
  readonly mode: DraftEditorMode;
  readonly editsDir?: string;
  readonly onSync: (nextText: string) => void;
  readonly onClosed?: (saved: boolean) => void;
  readonly onError?: (message: string) => void;
}): DraftEditorSession {
  const editsDir = input.editsDir ?? defaultDraftEditsDir();
  mkdirSync(editsDir, { recursive: true, mode: 0o700 });
  const fileName = `${sanitizeDraftFilenameKey(input.draftKey)}-${process.pid}.md`;
  const filePath = join(editsDir, fileName);

  const initialNormalized = normalizeDraftText(input.initialText);
  const diskSeed = initialNormalized.length > 0 ? `${initialNormalized}\n` : "";
  writeFileSync(filePath, diskSeed, { mode: 0o600 });

  let lastSyncedText = initialNormalized;
  let open = true;
  let disposed = false;
  let watcher: FSWatcher | null = null;
  let syncTimer: ReturnType<typeof setTimeout> | null = null;

  const readAndSync = (): void => {
    if (disposed || !existsSync(filePath)) return;
    try {
      const nextText = normalizeDraftText(readFileSync(filePath, "utf8"));
      if (nextText !== lastSyncedText) {
        lastSyncedText = nextText;
        input.onSync(nextText);
      }
    } catch {
      // Transient read during atomic rename; next watch event retries
    }
  };

  const cleanupWatcherAndFile = (): void => {
    if (syncTimer !== null) {
      clearTimeout(syncTimer);
      syncTimer = null;
    }
    if (watcher !== null) {
      try {
        watcher.close();
      } catch {
        // ignore
      }
      watcher = null;
    }
    try {
      if (existsSync(filePath)) unlinkSync(filePath);
    } catch {
      // ignore
    }
  };

  try {
    watcher = watch(editsDir, (_event, changedName) => {
      if (disposed) return;
      const name = changedName?.toString();
      if (name && name !== fileName && !name.startsWith(`${fileName}.`)) return;
      if (syncTimer !== null) clearTimeout(syncTimer);
      syncTimer = setTimeout(() => {
        syncTimer = null;
        readAndSync();
      }, 100);
      if (typeof (syncTimer as { unref?: () => void }).unref === "function") {
        (syncTimer as { unref: () => void }).unref();
      }
    });
    watcher.unref?.();
  } catch {
    // Watch unavailable; `--wait` exit still syncs final content
  }

  try {
    if (input.mode === "tern") {
      const argv = buildTernDraftOpenArgv(filePath, { split: true, wait: true });
      const proc = Bun.spawn(argv, { stdin: "ignore", stdout: "ignore", stderr: "ignore" });
      proc.unref();
      void proc.exited
        .then((code) => {
          open = false;
          if (disposed) return;
          const saved = code === 0;
          if (saved) readAndSync();
          cleanupWatcherAndFile();
          input.onClosed?.(saved);
        })
        .catch(() => {
          open = false;
          if (!disposed) cleanupWatcherAndFile();
        });
    } else {
      const launch = buildExternalEditorLaunch(filePath);
      const proc = Bun.spawn([...launch.argv], {
        stdin: "ignore",
        stdout: "ignore",
        stderr: "ignore",
      });
      proc.unref();
      if (launch.kind === "direct") {
        void proc.exited
          .then((code) => {
            open = false;
            if (disposed) return;
            const saved = code === 0;
            if (saved) readAndSync();
            cleanupWatcherAndFile();
            input.onClosed?.(saved);
          })
          .catch(() => {
            open = false;
            if (!disposed) cleanupWatcherAndFile();
          });
      }
    }
  } catch (err) {
    open = false;
    cleanupWatcherAndFile();
    input.onError?.(err instanceof Error ? err.message : String(err));
  }

  return {
    filePath,
    mode: input.mode,
    isOpen: () => open && !disposed,
    focus: () => {
      if (disposed || !existsSync(filePath)) return false;
      if (input.mode === "tern") {
        try {
          const focusProc = Bun.spawn(
            buildTernDraftOpenArgv(filePath, { split: false, wait: false }),
            { stdin: "ignore", stdout: "ignore", stderr: "ignore" },
          );
          focusProc.unref();
          return true;
        } catch {
          return false;
        }
      }
      return false;
    },
    dispose: () => {
      if (disposed) return;
      disposed = true;
      open = false;
      cleanupWatcherAndFile();
    },
  };
}
