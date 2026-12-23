import { existsSync } from "node:fs";
import { stat } from "node:fs/promises";
import { basename, extname } from "node:path";
import { fileURLToPath } from "node:url";

import type { PendingChatAttachment } from "../../t3/backend.ts";
import {
  DbusReader,
  DbusSessionConnection,
  DbusWriter,
  encodeDbusMethodCall,
  parseDbusUnixSocketPath,
  tryDecodeDbusMessage,
  type DecodedDbusMessage,
} from "../../t3/dbus.ts";

export {
  DbusReader,
  DbusWriter,
  encodeDbusMethodCall,
  parseDbusUnixSocketPath,
  tryDecodeDbusMessage,
};

export type NativeFilePickerResult =
  | { readonly kind: "picked"; readonly paths: readonly string[] }
  | { readonly kind: "cancelled" }
  | { readonly kind: "unavailable"; readonly reason: string };

export interface PickLocalFilesOptions {
  readonly title?: string;
  readonly startDir?: string;
  readonly multiple?: boolean;
  readonly timeoutMs?: number;
}

const SUPPORTED_IMAGE_MIMES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_FILE_BYTES = 50 * 1024 * 1024;

const EXT_TO_MIME: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".svg": "image/svg+xml",
  ".bmp": "image/bmp",
  ".ico": "image/x-icon",
  ".pdf": "application/pdf",
  ".txt": "text/plain",
  ".log": "text/plain",
  ".md": "text/markdown",
  ".markdown": "text/markdown",
  ".json": "application/json",
  ".jsonl": "application/json",
  ".csv": "text/csv",
  ".tsv": "text/tab-separated-values",
  ".xml": "application/xml",
  ".html": "text/html",
  ".htm": "text/html",
  ".css": "text/css",
  ".js": "text/javascript",
  ".mjs": "text/javascript",
  ".cjs": "text/javascript",
  ".jsx": "text/javascript",
  ".ts": "text/typescript",
  ".mts": "text/typescript",
  ".tsx": "text/typescript",
  ".py": "text/x-python",
  ".rs": "text/x-rust",
  ".go": "text/x-go",
  ".rb": "text/x-ruby",
  ".sh": "text/x-shellscript",
  ".bash": "text/x-shellscript",
  ".zsh": "text/x-shellscript",
  ".nix": "text/plain",
  ".toml": "application/toml",
  ".yaml": "application/yaml",
  ".yml": "application/yaml",
  ".sql": "application/sql",
  ".diff": "text/x-diff",
  ".patch": "text/x-diff",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".mov": "video/quicktime",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".ogg": "audio/ogg",
  ".m4a": "audio/mp4",
  ".zip": "application/zip",
  ".gz": "application/gzip",
  ".tar": "application/x-tar",
};

export function inferAttachmentMimeType(filePath: string, fallbackType?: string): string {
  const ext = extname(filePath).toLowerCase();
  if (ext && EXT_TO_MIME[ext]) return EXT_TO_MIME[ext]!;
  const cleanFallback = fallbackType?.split(";")[0]?.trim().toLowerCase();
  if (
    cleanFallback &&
    cleanFallback.includes("/") &&
    cleanFallback !== "application/octet-stream"
  ) {
    return cleanFallback;
  }
  return "application/octet-stream";
}

export interface LoadedLocalAttachment {
  readonly attachment: PendingChatAttachment;
  readonly bytes: Uint8Array;
}

export async function readAttachmentFromPath(filePath: string): Promise<LoadedLocalAttachment> {
  const info = await stat(filePath);
  if (!info.isFile()) throw new Error(`Not a file: ${basename(filePath)}`);
  if (info.size === 0) throw new Error(`File is empty: ${basename(filePath)}`);

  const bunFile = Bun.file(filePath);
  const mimeType = inferAttachmentMimeType(filePath, bunFile.type);
  const isImage = SUPPORTED_IMAGE_MIMES.has(mimeType);
  const maxBytes = isImage ? MAX_IMAGE_BYTES : MAX_FILE_BYTES;
  if (info.size > maxBytes) {
    throw new Error(
      `${basename(filePath)} exceeds the ${Math.round(maxBytes / (1024 * 1024))} MB attachment limit.`,
    );
  }

  const bytes = new Uint8Array(await bunFile.arrayBuffer());
  const name = basename(filePath) || "attachment";
  return {
    attachment: {
      type: isImage ? "image" : "file",
      name,
      mimeType,
      sizeBytes: bytes.byteLength,
      localPath: filePath,
    },
    bytes,
  };
}

export function decodePortalResponseBody(
  body: Uint8Array,
  littleEndian = true,
): { readonly responseCode: number; readonly uris: readonly string[] } {
  const reader = new DbusReader(body, littleEndian, 0);
  const responseCode = reader.readUint32();
  const results = reader.readValue("a{sv}") as Record<string, unknown>;
  const rawUris = results?.uris;
  return {
    responseCode,
    uris: Array.isArray(rawUris) ? rawUris.map((u) => String(u)) : [],
  };
}

function uriToLocalPath(uri: string): string | null {
  if (uri.startsWith("file://")) {
    try {
      return fileURLToPath(uri);
    } catch {
      return null;
    }
  }
  return uri.startsWith("/") ? uri : null;
}

async function addPortalResponseMatch(conn: DbusSessionConnection, path: string): Promise<void> {
  const matchBody = new DbusWriter();
  matchBody.writeString(
    `type='signal',interface='org.freedesktop.portal.Request',member='Response',path='${path}'`,
  );
  await conn.call({
    destination: "org.freedesktop.DBus",
    path: "/org/freedesktop/DBus",
    iface: "org.freedesktop.DBus",
    member: "AddMatch",
    signature: "s",
    body: matchBody.toUint8Array(),
  });
}

async function pickViaXdgPortal(options: PickLocalFilesOptions): Promise<NativeFilePickerResult> {
  const uid = typeof process.getuid === "function" ? process.getuid() : null;
  const socketPath =
    parseDbusUnixSocketPath(process.env.DBUS_SESSION_BUS_ADDRESS) ??
    (uid !== null && existsSync(`/run/user/${uid}/bus`) ? `/run/user/${uid}/bus` : null);

  if (!socketPath || uid === null || !existsSync(socketPath)) {
    return { kind: "unavailable", reason: "No D-Bus session socket available" };
  }

  const token = `t3_tern_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
  const title = options.title ?? "Attach files";
  const multiple = options.multiple !== false;

  let expectedRequestPath: string | null = null;
  let resolveResult!: (result: NativeFilePickerResult) => void;
  const resultPromise = new Promise<NativeFilePickerResult>((resolve) => {
    resolveResult = resolve;
  });

  let conn: DbusSessionConnection;
  try {
    conn = await DbusSessionConnection.connect(socketPath, {
      onSignal: (msg: DecodedDbusMessage) => {
        if (
          msg.iface !== "org.freedesktop.portal.Request" ||
          msg.member !== "Response" ||
          (expectedRequestPath && msg.path !== expectedRequestPath)
        ) {
          return;
        }
        const { responseCode, uris } = decodePortalResponseBody(msg.body, msg.littleEndian);
        if (responseCode !== 0) {
          resolveResult({ kind: "cancelled" });
          return;
        }
        const paths = uris.map(uriToLocalPath).filter((p): p is string => Boolean(p));
        resolveResult(paths.length > 0 ? { kind: "picked", paths } : { kind: "cancelled" });
      },
      onClose: () => resolveResult({ kind: "cancelled" }),
    });
  } catch (err) {
    return { kind: "unavailable", reason: err instanceof Error ? err.message : String(err) };
  }

  const timer =
    options.timeoutMs && options.timeoutMs > 0
      ? setTimeout(() => resolveResult({ kind: "cancelled" }), options.timeoutMs)
      : null;

  try {
    const senderSlug = conn.uniqueName.replace(/^:/, "").replace(/\./g, "_");
    expectedRequestPath = `/org/freedesktop/portal/desktop/request/${senderSlug}/${token}`;
    await addPortalResponseMatch(conn, expectedRequestPath);

    const openBody = new DbusWriter();
    openBody.writeString(""); // parent_window
    openBody.writeString(title);
    const dictEntries: {
      readonly key: string;
      readonly sig: string;
      readonly write: (w: DbusWriter) => void;
    }[] = [
      { key: "handle_token", sig: "s", write: (w) => w.writeString(token) },
      { key: "multiple", sig: "b", write: (w) => w.writeBoolean(multiple) },
      { key: "modal", sig: "b", write: (w) => w.writeBoolean(true) },
    ];
    if (options.startDir && existsSync(options.startDir)) {
      const folderBytes = new TextEncoder().encode(`${options.startDir}\0`);
      dictEntries.push({
        key: "current_folder",
        sig: "ay",
        write: (w) => w.writeByteArray(folderBytes),
      });
    }
    openBody.writeDictStringVariant(dictEntries);

    const openReply = await conn.call({
      destination: "org.freedesktop.portal.Desktop",
      path: "/org/freedesktop/portal/desktop",
      iface: "org.freedesktop.portal.FileChooser",
      member: "OpenFile",
      signature: "ssa{sv}",
      body: openBody.toUint8Array(),
    });
    if (openReply.body.byteLength > 0) {
      const handlePath = new DbusReader(openReply.body, openReply.littleEndian, 0).readString();
      if (handlePath && handlePath !== expectedRequestPath) {
        expectedRequestPath = handlePath;
        await addPortalResponseMatch(conn, handlePath);
      }
    }

    return await resultPromise;
  } catch (err) {
    return { kind: "unavailable", reason: err instanceof Error ? err.message : String(err) };
  } finally {
    if (timer) clearTimeout(timer);
    conn.close();
  }
}

export async function pickViaCliTool(
  cmd: string[],
  separator = "\n",
  timeoutMs?: number,
): Promise<NativeFilePickerResult> {
  try {
    const proc = Bun.spawn(cmd, { stdin: "ignore", stdout: "pipe", stderr: "ignore" });
    let timedOut = false;
    const timer =
      timeoutMs && timeoutMs > 0
        ? setTimeout(() => {
            timedOut = true;
            try {
              proc.kill();
            } catch {
              // ignore if process already exited
            }
          }, timeoutMs)
        : null;
    try {
      const [out, exitCode] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
      if (timedOut || exitCode !== 0) return { kind: "cancelled" };
      const paths = out
        .split(separator)
        .map((line) => line.replace(/[\r\n]+/g, ""))
        .filter((line) => line.length > 0);
      return paths.length > 0 ? { kind: "picked", paths } : { kind: "cancelled" };
    } finally {
      if (timer) clearTimeout(timer);
    }
  } catch (err) {
    return { kind: "unavailable", reason: err instanceof Error ? err.message : String(err) };
  }
}

export async function pickLocalFiles(
  options: PickLocalFilesOptions = {},
): Promise<NativeFilePickerResult> {
  const title = options.title ?? "Attach files";
  const multiple = options.multiple !== false;

  if (process.platform === "darwin") {
    const folderClause = options.startDir
      ? ` default location (POSIX file ${JSON.stringify(options.startDir)})`
      : "";
    const script = [
      `set chosen to choose file with prompt ${JSON.stringify(title)}${folderClause}${multiple ? " with multiple selections allowed" : ""}`,
      `if class of chosen is not list then set chosen to {chosen}`,
      `set out to ""`,
      `repeat with f in chosen`,
      `  set out to out & (POSIX path of f) & linefeed`,
      `end repeat`,
      `return out`,
    ].join("\n");
    return await pickViaCliTool(["osascript", "-e", script], "\n", options.timeoutMs);
  }

  if (process.platform === "linux") {
    if (!process.env.WAYLAND_DISPLAY && !process.env.DISPLAY) {
      return { kind: "unavailable", reason: "No graphical display (headless/SSH session)" };
    }
    const portalResult = await pickViaXdgPortal(options);
    if (portalResult.kind !== "unavailable") return portalResult;

    if (Bun.which("zenity")) {
      const args = ["zenity", "--file-selection", `--title=${title}`];
      if (multiple) args.push("--multiple", "--separator=\n");
      if (options.startDir) args.push(`--filename=${options.startDir.replace(/\/?$/, "/")}`);
      return await pickViaCliTool(args, "\n", options.timeoutMs);
    }

    if (Bun.which("kdialog")) {
      const args = ["kdialog", "--getopenfilename", options.startDir ?? process.env.HOME ?? "/"];
      if (multiple) args.push("--multiple", "--separate-output");
      return await pickViaCliTool(args, "\n", options.timeoutMs);
    }

    return portalResult;
  }

  return { kind: "unavailable", reason: `Unsupported platform: ${process.platform}` };
}
