import { existsSync, renameSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { extname, isAbsolute, join } from "node:path";
import { blobId as computeBlobId, type Session } from "@stencil-hq/tern";

export type TernBlockPlacement = "default" | "beside" | "down" | "tab" | "preview";

const SQLITE_EXTENSIONS = new Set([".db", ".sqlite", ".sqlite3", ".sqbpro"]);

export function resolvePathAgainstCwd(filePath: string, cwd?: string | null): string {
  const trimmed = filePath.trim();
  if (trimmed.length === 0) return "";
  if (isAbsolute(trimmed) || !cwd) return trimmed;
  return join(cwd, trimmed);
}

/**
 * Formats a local file path as a `file://` URI suitable for Tern TSP `href` props.
 * Supports optional 1-based `line` (`#L<line>`).
 */
export function toFileHref(
  filePath: string,
  cwd?: string | null,
  line?: number,
): string | undefined {
  const resolved = resolvePathAgainstCwd(filePath, cwd);
  if (!resolved || !isAbsolute(resolved)) return undefined;
  const base = `file://${encodeURI(resolved)}`;
  return typeof line === "number" && Number.isFinite(line) && line > 0
    ? `${base}#L${Math.floor(line)}`
    : base;
}

export function writeOsc7501(state: "idle" | "working" | "blocked"): void {
  if (!process.stdout.isTTY) return;
  process.stdout.write(`\x1b]7501;state=${state}\x1b\\`);
}

/**
 * Reports the active T3 thread's checkout to Tern via OSC 7 so Tern's composer
 * branch widget, Review changes overlay, Git block, Files pane, and split shells
 * all track the active thread automatically.
 */
export function writeOsc7(cwd: string): void {
  if (!process.stdout.isTTY || cwd.length === 0) return;
  const host = hostname();
  process.stdout.write(`\x1b]7;file://${host}${encodeURI(cwd)}\x1b\\`);
}

function sanitizeOscText(text: string, maxLen: number): string {
  let out = "";
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    out += code < 0x20 || code === 0x7f ? " " : text[i]!;
  }
  return out.trim().slice(0, maxLen);
}

/**
 * Sets the Tern pane/tab title via OSC 2 (`<project> · <thread>`).
 */
export function writeOsc2(title: string): void {
  if (!process.stdout.isTTY || title.length === 0) return;
  const clean = sanitizeOscText(title, 120);
  if (clean.length === 0) return;
  process.stdout.write(`\x1b]2;${clean}\x1b\\`);
}

/**
 * Sends a native desktop notification via Tern/Kitty OSC 99.
 */
export function writeOsc99(title: string, body: string): void {
  if (!process.stdout.isTTY) return;
  const cleanTitle = sanitizeOscText(title, 100);
  const cleanBody = sanitizeOscText(body, 220);
  if (!cleanTitle && !cleanBody) return;
  process.stdout.write(
    `\x1b]99;i=t3-tern:d=0:p=title;${cleanTitle}\x1b\\\x1b]99;i=t3-tern:d=1:p=body;${cleanBody}\x1b\\`,
  );
}

/**
 * Hands image bytes to Tern without PTY overhead when `TERN_BLOB_DIR` is set
 * (atomic write into Tern's content-addressed blob cache + `blobs` query),
 * falling back to `session.blob(bytes, mime)` over TSP otherwise.
 */
export function stageTernBlob(session: Session, bytes: Uint8Array, mimeType: string): string {
  const blobDir = process.env.TERN_BLOB_DIR;
  if (blobDir && blobDir.length > 0) {
    try {
      const id = computeBlobId(bytes);
      const target = join(blobDir, id);
      if (!existsSync(target)) {
        const tmp = join(
          blobDir,
          `${id}.tmp.${process.pid}.${Math.random().toString(36).slice(2, 8)}`,
        );
        writeFileSync(tmp, bytes);
        renameSync(tmp, target);
      }
      // Inform Tern so it indexes the cached blob and refreshes LRU
      void session.blobs([id]).catch(() => {});
      return id;
    } catch {
      // Fall through to inline TSP blob transfer
    }
  }
  return session.blob(bytes, mimeType);
}

function spawnDetached(argv: readonly string[]): boolean {
  try {
    const proc = Bun.spawn([...argv], {
      stdin: "ignore",
      stdout: "ignore",
      stderr: "ignore",
    });
    proc.unref();
    return true;
  } catch {
    return false;
  }
}

/**
 * Opens a file in the most appropriate native Tern block:
 * - `.db` / `.sqlite` / `.sqlite3` / `.sqbpro` -> SQLite block (`tern db`)
 * - Code, Markdown, `.ipynb` (Notebook), `.canvas` (Canvas), images/SVG/PDF/audio/video -> File/Media block (`tern open`)
 */
export function openPathInTern(
  filePath: string,
  options: {
    readonly cwd?: string | null;
    readonly line?: number;
    readonly col?: number;
    readonly placement?: TernBlockPlacement;
  } = {},
): boolean {
  const resolved = resolvePathAgainstCwd(filePath, options.cwd);
  if (!resolved) return false;

  const placement = options.placement ?? "default";
  const ext = extname(resolved).toLowerCase();

  if (SQLITE_EXTENSIONS.has(ext)) {
    const args = ["tern", "db"];
    if (placement === "beside") args.push("--split", "right");
    else if (placement === "down") args.push("--split", "down");
    else if (placement === "tab") args.push("--tab");
    args.push(resolved);
    return spawnDetached(args);
  }

  const args = ["tern", "open"];
  if (placement === "beside") args.push("--split", "right");
  else if (placement === "down") args.push("--split", "down");
  else if (placement === "tab") args.push("--tab");
  else if (placement === "preview") args.push("--preview");

  let target = resolved;
  if (typeof options.line === "number" && Number.isFinite(options.line) && options.line > 0) {
    target += `:${Math.floor(options.line)}`;
    if (typeof options.col === "number" && Number.isFinite(options.col) && options.col > 0) {
      target += `:${Math.floor(options.col)}`;
    }
  }
  args.push(target);
  return spawnDetached(args);
}

function shellQuoteSingle(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

/**
 * Opens a remote file over SSH inside a native Tern split/tab (`$EDITOR` with optional line jump).
 */
export function openRemoteFileViaSsh(
  sshHost: string,
  filePath: string,
  options: {
    readonly cwd?: string | null;
    readonly line?: number;
    readonly placement?: TernBlockPlacement;
  } = {},
): boolean {
  const host = sshHost.trim();
  const resolved = resolvePathAgainstCwd(filePath, options.cwd);
  if (!host || !resolved) return false;

  const lineArg =
    typeof options.line === "number" && Number.isFinite(options.line) && options.line > 0
      ? `+${Math.floor(options.line)} `
      : "";
  const remoteCmd = `"\${EDITOR:-vi}" ${lineArg}${shellQuoteSingle(resolved)}`;
  const placement = options.placement ?? "beside";
  const ternPrefix =
    placement === "tab"
      ? ["tern", "tab", "new", "--"]
      : placement === "down"
        ? ["tern", "split", "down", "--"]
        : ["tern", "split", "right", "--"];
  return spawnDetached([...ternPrefix, "ssh", "-t", host, remoteCmd]);
}

/**
 * Opens an HTTP(S) URL in a native Tern Browser block beside the current pane.
 * (For inline TSP nodes, prefer `href={url}` so Tern also routes github.com URLs
 * straight into native GitHub blocks.)
 */
export function openUrlInTern(
  url: string,
  how: "beside" | "below" | "over" | "pip" = "beside",
): boolean {
  const trimmed = url.trim();
  if (!trimmed) return false;
  const owner = process.env.TERN_PANE;
  const payload =
    how === "pip"
      ? owner
        ? { op: "open", owner, url: trimmed }
        : { op: "open", url: trimmed }
      : owner
        ? { op: "open", owner, url: trimmed, how }
        : { op: "open", url: trimmed, how };
  return spawnDetached(["tern", "browser", JSON.stringify(payload)]);
}

/**
 * Opens a split terminal shell inside Tern in the thread's checkout directory.
 */
export function openShellInTern(cwd: string, direction: "down" | "right" = "down"): boolean {
  if (!cwd) return false;
  return spawnDetached(["tern", "split", direction, "--cwd", cwd]);
}
