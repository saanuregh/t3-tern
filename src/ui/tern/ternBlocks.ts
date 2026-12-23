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

function encodeFileUriPath(filePath: string): string {
  return encodeURI(filePath).replace(/#/g, "%23").replace(/\?/g, "%3F");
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
  const base = `file://${encodeFileUriPath(resolved)}`;
  return typeof line === "number" && Number.isFinite(line) && line > 0
    ? `${base}#L${Math.floor(line)}`
    : base;
}

export interface Osc7501Options {
  readonly id?: string;
  readonly app?: string;
  readonly kind?: "permission" | "question" | "auth";
  readonly title?: string;
  readonly msg?: string;
  readonly progress?: number;
  readonly model?: string;
  readonly tokens?: number;
}

const OSC7501_MAX_ID_BYTES = 128;
const OSC7501_MAX_ID_DEPTH = 8;
const OSC7501_ID_SEGMENT_RE = /^[A-Za-z0-9_.+-]{1,32}$/;
const OSC7501_MAX_TITLE_BYTES = 192;
const OSC7501_MAX_MSG_BYTES = 2048;
const OSC7501_MAX_MODEL_BYTES = 96;

export function isValidOsc7501Id(id: string): boolean {
  if (!id || Buffer.byteLength(id, "utf8") > OSC7501_MAX_ID_BYTES) return false;
  const segments = id.split("/");
  if (segments.length > OSC7501_MAX_ID_DEPTH) return false;
  return segments.every((seg) => OSC7501_ID_SEGMENT_RE.test(seg));
}

function sanitizeOsc7501Text(input: string, maxUtf8Bytes: number): string {
  if (!input || maxUtf8Bytes <= 0) return "";
  let cleaned = "";
  let pendingSpace = false;
  for (const ch of input) {
    const cp = ch.codePointAt(0)!;
    if (cp === 0x09 || cp === 0x0a || cp === 0x0d || ch === " ") {
      if (cleaned.length > 0) pendingSpace = true;
      continue;
    }
    if (cp < 0x20 || cp === 0x7f || (cp >= 0x80 && cp <= 0x9f)) {
      continue;
    }
    if (pendingSpace) {
      cleaned += " ";
      pendingSpace = false;
    }
    cleaned += ch;
  }
  if (Buffer.byteLength(cleaned, "utf8") <= maxUtf8Bytes) {
    return cleaned;
  }
  let out = "";
  let bytes = 0;
  for (const ch of cleaned) {
    const chBytes = Buffer.byteLength(ch, "utf8");
    if (bytes + chBytes > maxUtf8Bytes) break;
    out += ch;
    bytes += chBytes;
  }
  return out.trimEnd();
}

function sanitizeOsc7501Model(model: string): string {
  let out = "";
  for (const ch of model) {
    if (out.length >= OSC7501_MAX_MODEL_BYTES) break;
    if (/[A-Za-z0-9_.+\-/]/.test(ch)) {
      out += ch;
    } else if (ch === ":" || /\s/.test(ch)) {
      out += "-";
    }
  }
  return out;
}

export function formatOsc7501(
  state: "idle" | "working" | "blocked" | "done" | "error" | "clear",
  opts?: Osc7501Options,
): string {
  if (state === "clear") {
    const validId = opts?.id && isValidOsc7501Id(opts.id) ? opts.id : null;
    return validId ? `\x1b]7501;state=clear:id=${validId}\x1b\\` : "\x1b]7501;state=clear\x1b\\";
  }

  const parts: string[] = [`state=${state}`];
  const rawApp = opts?.app ?? "t3-tern";
  const app = sanitizeOsc7501Text(rawApp, 64).replace(/[:;=]/g, "");
  if (app) parts.push(`app=${app}`);
  if (opts?.id && isValidOsc7501Id(opts.id)) {
    parts.push(`id=${opts.id}`);
  }
  if (state === "blocked" && opts?.kind) {
    parts.push(`kind=${opts.kind}`);
  }
  if (opts?.title) {
    const clean = sanitizeOsc7501Text(opts.title, OSC7501_MAX_TITLE_BYTES);
    if (clean) parts.push(`title=${Buffer.from(clean, "utf8").toString("base64")}`);
  }
  if (opts?.msg) {
    const clean = sanitizeOsc7501Text(opts.msg, OSC7501_MAX_MSG_BYTES);
    if (clean) parts.push(`msg=${Buffer.from(clean, "utf8").toString("base64")}`);
  }
  if (
    (state === "working" || state === "blocked") &&
    typeof opts?.progress === "number" &&
    Number.isFinite(opts.progress)
  ) {
    const pct = Math.max(0, Math.min(100, Math.round(opts.progress)));
    parts.push(`progress=${pct}`);
  }
  if (opts?.model) {
    const cleanModel = sanitizeOsc7501Model(opts.model);
    if (cleanModel) parts.push(`model=${cleanModel}`);
  }
  if (
    (state === "working" || state === "blocked" || state === "done" || state === "error") &&
    typeof opts?.tokens === "number" &&
    Number.isFinite(opts.tokens) &&
    opts.tokens > 0
  ) {
    parts.push(`tokens=${Math.round(opts.tokens)}`);
  }
  return `\x1b]7501;${parts.join(":")}\x1b\\`;
}

export function writeOsc7501(
  state: "idle" | "working" | "blocked" | "done" | "error" | "clear",
  opts?: Osc7501Options,
): void {
  if (!process.stdout.isTTY) return;
  process.stdout.write(formatOsc7501(state, opts));
}

/**
 * Resolves the `tern` executable, preferring Tern's pane-injected `$TERN_EXE`
 * so dev/unlinked builds talk to the matching binary.
 */
export function resolveTernBin(
  env: Readonly<Record<string, string | undefined>> = process.env,
): string {
  const exe = env.TERN_EXE?.trim();
  return exe && exe.length > 0 ? exe : "tern";
}

/**
 * Invokes a Tern window plugin action (e.g. `plugin.t3code.quick_switch`,
 * `plugin.t3code.review_changes`, `plugin.t3code.git_block`) through Tern's
 * built-in pane-relayed `tern ctl` command (no `--control` socket required).
 */
export async function runTernPluginAction(actionId: string): Promise<boolean> {
  if (!process.env.TERN_PANE) return false;
  try {
    const proc = Bun.spawn([resolveTernBin(), "ctl", "plugins", "run", actionId], {
      stdin: "ignore",
      stdout: "pipe",
      stderr: "ignore",
    });
    const [code, stdout] = await Promise.all([proc.exited, new Response(proc.stdout).text()]);
    if (code !== 0) return false;
    try {
      const parsed = JSON.parse(stdout.trim()) as { readonly ok?: boolean };
      return parsed.ok === true;
    } catch {
      return true;
    }
  } catch {
    return false;
  }
}

/**
 * Reports the active T3 thread's checkout to Tern via OSC 7 so Tern's composer
 * branch widget, Review changes overlay, Git block, Files pane, and split shells
 * all track the active thread automatically.
 */
export function formatOsc7(cwd: string, host = hostname()): string | null {
  if (cwd.length === 0) return null;
  return `\x1b]7;file://${host}${encodeFileUriPath(cwd)}\x1b\\`;
}

export function writeOsc7(cwd: string): void {
  if (!process.stdout.isTTY || cwd.length === 0) return;
  const seq = formatOsc7(cwd);
  if (seq) process.stdout.write(seq);
}

export function sanitizeOscText(text: string, maxLen: number): string {
  let out = "";
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code === 0x09 || code === 0x0a || code === 0x0d) {
      out += " ";
    } else if (code < 0x20 || code === 0x7f || (code >= 0x80 && code <= 0x9f)) {
      continue;
    } else {
      out += text[i]!;
    }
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

export function buildTernOpenPathArgs(
  filePath: string,
  options: {
    readonly cwd?: string | null;
    readonly line?: number;
    readonly col?: number;
    readonly placement?: TernBlockPlacement;
  } = {},
): string[] | null {
  const resolved = resolvePathAgainstCwd(filePath, options.cwd);
  if (!resolved) return null;

  const placement = options.placement ?? "default";
  const ext = extname(resolved).toLowerCase();

  const ternBin = resolveTernBin();

  if (SQLITE_EXTENSIONS.has(ext)) {
    const args = [ternBin, "db"];
    if (placement === "beside") args.push("--split", "right");
    else if (placement === "down") args.push("--split", "down");
    else if (placement === "tab") args.push("--tab");
    args.push("--", resolved);
    return args;
  }

  const args = [ternBin, "open"];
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
  args.push("--", target);
  return args;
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
  const args = buildTernOpenPathArgs(filePath, options);
  return args ? spawnDetached(args) : false;
}

function shellQuoteSingle(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

export function resolveTernBlockTarget(
  rawPaneId: string | undefined = process.env.TERN_PANE,
): string {
  const trimmed = rawPaneId?.trim();
  return trimmed && trimmed.length > 0 ? trimmed : "@focused";
}

export function buildTernRemoteFileArgs(
  sshHost: string,
  filePath: string,
  options: {
    readonly cwd?: string | null;
    readonly line?: number;
    readonly placement?: TernBlockPlacement;
  } = {},
  rawPaneId: string | undefined = process.env.TERN_PANE,
): string[] | null {
  const host = sshHost.trim();
  const resolved = resolvePathAgainstCwd(filePath, options.cwd);
  if (!host || host.startsWith("-") || !resolved) return null;

  const lineArg =
    typeof options.line === "number" && Number.isFinite(options.line) && options.line > 0
      ? `+${Math.floor(options.line)} `
      : "";
  const remoteCmd = `"\${EDITOR:-vi}" ${lineArg}-- ${shellQuoteSingle(resolved)}`;
  const placement = options.placement ?? "beside";
  const block = resolveTernBlockTarget(rawPaneId);
  const ternBin = resolveTernBin();
  const ternPrefix =
    placement === "tab"
      ? [ternBin, "new", "tab", "--"]
      : placement === "down"
        ? [ternBin, "split", block, "down", "--"]
        : [ternBin, "split", block, "right", "--"];
  return [...ternPrefix, "ssh", "-t", host, remoteCmd];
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
  const args = buildTernRemoteFileArgs(sshHost, filePath, options);
  return args ? spawnDetached(args) : false;
}

function parseTernPaneId(raw: string | undefined): number | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return undefined;
  const num = Number(trimmed);
  return Number.isSafeInteger(num) && num > 0 ? num : undefined;
}

export function buildTernBrowserOpenPayload(
  url: string,
  how: "beside" | "below" | "over" | "pip" = "beside",
  rawPaneId: string | undefined = process.env.TERN_PANE,
): Record<string, unknown> {
  const owner = parseTernPaneId(rawPaneId);
  return {
    op: "open",
    ...(owner !== undefined ? { owner } : {}),
    url,
    ...(how !== "pip" ? { how } : {}),
  };
}

export function buildSystemBrowserArgs(
  url: string,
  platform: NodeJS.Platform = process.platform,
): string[] | null {
  const trimmed = url.trim();
  if (!/^https?:\/\//i.test(trimmed)) return null;
  if (platform === "darwin") return ["open", trimmed];
  if (platform === "win32") return ["rundll32", "url.dll,FileProtocolHandler", trimmed];
  return ["xdg-open", trimmed];
}

function openUrlInSystemBrowser(url: string): boolean {
  const args = buildSystemBrowserArgs(url);
  return args ? spawnDetached(args) : false;
}

/**
 * Opens an HTTP(S) URL in a native Tern Browser block beside the current pane,
 * falling back to the OS default browser when Tern is configured to open web
 * links externally (`Settings › General › Links`) or unavailable.
 * (For inline TSP nodes, prefer `href={url}` + `actions={{ click: "open" }}` so
 * Tern routes links natively without spawning a subprocess.)
 */
export function openUrlInTern(
  url: string,
  how: "beside" | "below" | "over" | "pip" = "beside",
): boolean {
  const trimmed = url.trim();
  if (!trimmed || !/^https?:\/\//i.test(trimmed)) return false;
  const payload = buildTernBrowserOpenPayload(trimmed, how);
  try {
    const proc = Bun.spawn([resolveTernBin(), "browser", JSON.stringify(payload)], {
      stdin: "ignore",
      stdout: "ignore",
      stderr: "ignore",
    });
    proc.unref();
    void proc.exited
      .then((code) => {
        if (code !== 0) {
          openUrlInSystemBrowser(trimmed);
        }
      })
      .catch(() => {
        openUrlInSystemBrowser(trimmed);
      });
    return true;
  } catch {
    return openUrlInSystemBrowser(trimmed);
  }
}

export function buildTernSplitShellArgs(
  cwd: string,
  direction: "down" | "right" = "down",
  rawPaneId: string | undefined = process.env.TERN_PANE,
): string[] | null {
  if (!cwd) return null;
  return [resolveTernBin(), "split", resolveTernBlockTarget(rawPaneId), direction, "--cwd", cwd];
}

export function buildTernRemoteShellArgs(
  sshHost: string,
  cwd: string,
  direction: "down" | "right" = "down",
  rawPaneId: string | undefined = process.env.TERN_PANE,
): string[] | null {
  const host = sshHost.trim();
  if (!host || host.startsWith("-") || !cwd) return null;
  const escaped = cwd.replace(/'/g, "'\\''");
  return [
    resolveTernBin(),
    "split",
    resolveTernBlockTarget(rawPaneId),
    direction,
    "--",
    "ssh",
    "-t",
    host,
    `cd -- '${escaped}' && exec $SHELL -l`,
  ];
}

/**
 * Opens a split terminal shell inside Tern in the thread's checkout directory.
 */
export function openShellInTern(cwd: string, direction: "down" | "right" = "down"): boolean {
  const args = buildTernSplitShellArgs(cwd, direction);
  return args ? spawnDetached(args) : false;
}

/**
 * Opens a split SSH shell inside Tern for a remote thread checkout.
 */
export function openRemoteShellInTern(
  sshHost: string,
  cwd: string,
  direction: "down" | "right" = "down",
): boolean {
  const args = buildTernRemoteShellArgs(sshHost, cwd, direction);
  return args ? spawnDetached(args) : false;
}

export function buildTernThreadOpenArgs(
  threadId: string,
  options: {
    readonly environmentId?: string;
    readonly placement?: "beside" | "down" | "tab";
    readonly t3TernBin?: string;
    readonly rawPaneId?: string;
    readonly env?: Readonly<Record<string, string | undefined>>;
  } = {},
): string[] {
  const ternBin = resolveTernBin(options.env);
  const bin = options.t3TernBin ?? options.env?.T3_TERN_BIN?.trim() ?? "t3-tern";
  const placement = options.placement ?? "beside";
  const block = resolveTernBlockTarget(options.rawPaneId ?? options.env?.TERN_PANE);
  const ternPrefix =
    placement === "tab"
      ? [ternBin, "new", "tab", "--"]
      : placement === "down"
        ? [ternBin, "split", block, "down", "--"]
        : [ternBin, "split", block, "right", "--"];
  const subargs = ["thread", threadId, "--pinned"];
  if (options.environmentId) {
    subargs.push("--env", options.environmentId);
  }
  return [...ternPrefix, bin, ...subargs];
}

/**
 * Opens a T3 thread (e.g. a peer-linked remote delegated subagent) in a native Tern split/tab.
 */
export function openThreadInTern(
  threadId: string,
  options: {
    readonly environmentId?: string;
    readonly placement?: "beside" | "down" | "tab";
  } = {},
): boolean {
  const args = buildTernThreadOpenArgs(threadId, {
    ...options,
    env: process.env,
  });
  return spawnDetached(args);
}
