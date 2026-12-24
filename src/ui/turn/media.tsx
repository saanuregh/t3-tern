/** @jsxImportSource @stencil-hq/tern */
import { node, type ActionEvent, type JSX } from "@stencil-hq/tern";
import type { ThreadId } from "../../t3/contracts.ts";
import { resolvePathAgainstCwd } from "../tern/ternBlocks.ts";

export interface AnnotatedImageEvent {
  readonly mimeType: string;
  readonly bytes: Uint8Array;
  readonly name: string;
}

function safeDecodeUriComponent(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

export function extractThreadIdFromLink(rawHref: string): ThreadId | null {
  const trimmed = rawHref.trim();
  const conv = /^conversation:\/\/([^\s/?#]+)/i.exec(trimmed);
  if (conv?.[1]) return safeDecodeUriComponent(conv[1]) as ThreadId;
  const t3 = /^t3:\/\/(?:[^/\s]+\/)?threads?\/([^\s/?#]+)/i.exec(trimmed);
  if (t3?.[1]) return safeDecodeUriComponent(t3[1]) as ThreadId;
  return null;
}

export function renderLinkedMd(input: {
  readonly key: string;
  readonly text: string;
  readonly stream?: boolean;
  readonly cwd?: string | null;
  readonly isRemote?: boolean;
  readonly onOpenThreadLink?: (threadId: ThreadId) => void;
}): JSX.Element {
  return node("md", {
    key: input.key,
    text: input.text,
    icons: true,
    ...(input.stream ? { stream: true } : {}),
    ...(!input.isRemote && input.cwd ? { cwd: input.cwd } : {}),
    ...(input.isRemote ? { run: false } : {}),
    ...(input.onOpenThreadLink
      ? {
          links: ["conversation", "t3"],
          onAction: {
            link: (ev: ActionEvent) => {
              const target = typeof ev.value === "string" ? ev.value : "";
              const tid = extractThreadIdFromLink(target);
              if (tid) input.onOpenThreadLink?.(tid);
            },
          },
        }
      : {}),
  }) as unknown as JSX.Element;
}

const MEDIA_EXTENSIONS = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".webp",
  ".gif",
  ".svg",
  ".pdf",
  ".mp4",
  ".webm",
  ".mp3",
  ".wav",
  ".ogg",
  ".glb",
  ".gltf",
]);

export function isMediaFilePath(path: string | undefined): boolean {
  if (!path) return false;
  const clean = path.split("?")[0]?.split("#")[0]?.toLowerCase() ?? "";
  const dot = clean.lastIndexOf(".");
  if (dot < 0) return false;
  return MEDIA_EXTENSIONS.has(clean.slice(dot));
}

const RASTER_IMAGE_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif"]);

export interface MarkdownLocalMediaEmbed {
  readonly alt: string;
  readonly rawPath: string;
  readonly resolvedPath: string;
  readonly kind: "image" | "media";
}

function resolveLocalMediaDestination(rawDest: string, cwd?: string | null): string | null {
  let dest = rawDest.trim();
  if (dest.startsWith("<") && dest.endsWith(">")) {
    dest = dest.slice(1, -1).trim();
  } else {
    const spaceQuote = dest.search(/\s+["']/);
    if (spaceQuote > 0) dest = dest.slice(0, spaceQuote).trim();
  }
  if (!dest) return null;
  if (/^(?:https?:|data:|blob:|javascript:|mailto:)/i.test(dest)) return null;
  dest = dest.split(/[?#]/, 1)[0]?.trim() ?? "";
  if (!dest) return null;
  if (/^file:\/\//i.test(dest)) {
    const filePart = dest.replace(/^file:\/\//i, "").replace(/^localhost(?=\/)/i, "");
    dest = safeDecodeUriComponent(filePart);
  }
  if (!isMediaFilePath(dest)) return null;
  return resolvePathAgainstCwd(dest, cwd);
}

export function extractMarkdownLocalMedia(
  markdown: string,
  cwd?: string | null,
): MarkdownLocalMediaEmbed[] {
  if (!markdown.includes("![")) return [];
  const results: MarkdownLocalMediaEmbed[] = [];
  const seen = new Set<string>();

  const withoutFences = markdown.replace(/```[\s\S]*?```|~~~[\s\S]*?~~~/g, "");
  const imgRe = /!\[([^\]]*)\]\(([^)\n]+)\)/g;
  let match: RegExpExecArray | null;
  while ((match = imgRe.exec(withoutFences)) !== null) {
    const alt = (match[1] ?? "").trim();
    const rawDest = (match[2] ?? "").trim();
    const resolvedPath = resolveLocalMediaDestination(rawDest, cwd);
    if (!resolvedPath || seen.has(resolvedPath)) continue;
    seen.add(resolvedPath);
    const clean = resolvedPath.toLowerCase();
    const dot = clean.lastIndexOf(".");
    const ext = dot >= 0 ? clean.slice(dot) : "";
    results.push({
      alt: alt || resolvedPath.split("/").pop() || "Media",
      rawPath: rawDest,
      resolvedPath,
      kind: RASTER_IMAGE_EXTENSIONS.has(ext) ? "image" : "media",
    });
    if (results.length >= 12) break;
  }
  return results;
}

export function stripRenderedMarkdownLocalMedia(
  markdown: string,
  renderedPaths: ReadonlySet<string>,
  cwd?: string | null,
): string {
  if (renderedPaths.size === 0 || !markdown.includes("![")) return markdown;
  const parts = markdown.split(/(```[\s\S]*?```|~~~[\s\S]*?~~~)/g);
  const rewritten = parts
    .map((part, idx) => {
      // Odd segments are fenced code blocks — leave them untouched
      if (idx % 2 === 1) return part;
      return part.replace(/!\[[^\]]*\]\(([^)\n]+)\)/g, (full, rawDest: string) => {
        const resolved = resolveLocalMediaDestination(rawDest, cwd);
        return resolved && renderedPaths.has(resolved) ? "" : full;
      });
    })
    .join("");
  return rewritten
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function renderInteractiveImage(input: {
  readonly key: string;
  readonly blobId: string;
  readonly alt: string;
  readonly onAnnotatedImage?: (event: AnnotatedImageEvent) => void;
}): JSX.Element {
  return (
    <image
      key={input.key}
      role="t3.chat.image"
      blob={input.blobId}
      alt={input.alt}
      actions={{
        click: "zoom",
        menu: [
          { id: "zoom", label: "Zoom image", icon: "zoom-in" },
          { id: "annotate", label: "Annotate image", icon: "pen" },
          { id: "copy", label: "Copy", icon: "copy" },
        ],
      }}
      onChange={
        input.onAnnotatedImage
          ? (ev) => {
              const val = ev.value as
                { readonly mime?: unknown; readonly data?: unknown } | undefined;
              if (
                !val ||
                typeof val !== "object" ||
                typeof val.data !== "string" ||
                val.data.length === 0
              ) {
                return;
              }
              const mimeType =
                typeof val.mime === "string" && val.mime.startsWith("image/")
                  ? val.mime
                  : "image/png";
              const b64 = val.data.startsWith("data:")
                ? val.data.slice(val.data.indexOf(",") + 1)
                : val.data;
              try {
                const bytes = new Uint8Array(Buffer.from(b64, "base64"));
                if (bytes.byteLength === 0) return;
                const ext = mimeType.split("/")[1]?.replace("jpeg", "jpg") || "png";
                const base =
                  input.alt.replace(/\.[^.]+$/, "").replace(/[^a-zA-Z0-9._-]/g, "_") || "image";
                input.onAnnotatedImage?.({
                  mimeType,
                  bytes,
                  name: `${base}-annotated.${ext}`,
                });
              } catch {
                // Ignore malformed base64
              }
            }
          : undefined
      }
    />
  );
}

export function splitMarkdownLocalMedia(
  markdown: string,
  opts: {
    readonly cwd?: string | null;
    readonly isRemote?: boolean;
    readonly attachmentBlobs?: ReadonlyMap<string, string>;
    readonly onAnnotatedImage?: (event: AnnotatedImageEvent) => void;
  },
): { readonly markdown: string; readonly mediaNode: JSX.Element | null } {
  const embeds = extractMarkdownLocalMedia(markdown, opts.cwd);
  if (embeds.length === 0) return { markdown, mediaNode: null };
  const children: JSX.Element[] = [];
  const renderedPaths = new Set<string>();
  embeds.forEach((embed, idx) => {
    const blobId = opts.attachmentBlobs?.get(`mdimg:${embed.resolvedPath}`);
    if (embed.kind === "image" && blobId) {
      renderedPaths.add(embed.resolvedPath);
      children.push(
        renderInteractiveImage({
          key: `mdi_${idx}`,
          blobId,
          alt: embed.alt,
          onAnnotatedImage: opts.onAnnotatedImage,
        }),
      );
    } else if (!opts.isRemote) {
      renderedPaths.add(embed.resolvedPath);
      children.push(<media key={`mdm_${idx}`} path={embed.resolvedPath} />);
    }
  });
  if (children.length === 0) return { markdown, mediaNode: null };
  return {
    markdown: stripRenderedMarkdownLocalMedia(markdown, renderedPaths, opts.cwd),
    mediaNode: (
      <col key="md_media" gap="xs">
        {children}
      </col>
    ),
  };
}

export function renderMarkdownLocalMedia(
  markdown: string,
  opts: {
    readonly cwd?: string | null;
    readonly isRemote?: boolean;
    readonly attachmentBlobs?: ReadonlyMap<string, string>;
    readonly onAnnotatedImage?: (event: AnnotatedImageEvent) => void;
  },
): JSX.Element | null {
  return splitMarkdownLocalMedia(markdown, opts).mediaNode;
}

export function renderMessageAttachments(
  attachments: readonly {
    readonly id?: string;
    readonly type?: string;
    readonly name: string;
    readonly mimeType?: string;
    readonly sizeBytes?: number;
  }[],
  attachmentBlobs?: ReadonlyMap<string, string>,
  onAnnotatedImage?: (event: AnnotatedImageEvent) => void,
): JSX.Element | null {
  if (attachments.length === 0) return null;
  const images: JSX.Element[] = [];
  const chips: JSX.Element[] = [];

  attachments.forEach((att, idx) => {
    const blobId = att.id ? attachmentBlobs?.get(att.id) : undefined;
    if (att.type === "image" && blobId) {
      images.push(
        renderInteractiveImage({
          key: `img_${att.id ?? idx}`,
          blobId,
          alt: att.name,
          onAnnotatedImage,
        }),
      );
    } else {
      chips.push(
        <attachment
          key={`a${att.id ?? idx}`}
          variant="chip"
          name={att.name}
          mime={att.mimeType}
          size={att.sizeBytes}
        />,
      );
    }
  });

  return (
    <col key="att" gap="xs">
      {images.length > 0 ? (
        <row key="att_imgs" gap="xs" wrap>
          {images}
        </row>
      ) : null}
      {chips.length > 0 ? (
        <row key="att_chips" gap="xs" wrap>
          {chips}
        </row>
      ) : null}
    </col>
  );
}

export const T3_MCP_FRIENDLY_LABELS: Record<
  string,
  { readonly title: string; readonly name: string }
> = {
  delegate_task: { title: "Delegate task", name: "task" },
  task_status: { title: "Task status", name: "task" },
  task_cancel: { title: "Cancel task", name: "task" },
  orchestrator_capabilities: { title: "Orchestrator capabilities", name: "t3" },
  html_preview: { title: "HTML preview", name: "web" },
  html_render: { title: "HTML visual", name: "web" },
  send_to_user: { title: "Message", name: "message" },
  preview_status: { title: "Preview browser", name: "web" },
  preview_open: { title: "Open preview", name: "web" },
  preview_navigate: { title: "Navigate preview", name: "web" },
  preview_snapshot: { title: "Preview snapshot", name: "web" },
  preview_screenshot: { title: "Preview screenshot", name: "web" },
  preview_act: { title: "Preview action", name: "web" },
  preview_close: { title: "Close preview", name: "web" },
  preview_recording_start: { title: "Start recording", name: "web" },
  preview_recording_stop: { title: "Stop recording", name: "web" },
  t3_thread_read: { title: "Read thread", name: "message" },
  t3_thread_launch: { title: "Launch thread", name: "message" },
  t3_thread_send: { title: "Send to thread", name: "message" },
  t3_thread_wait: { title: "Wait for thread", name: "clock" },
  t3_thread_organize: { title: "Organize thread", name: "message" },
  t3_thread_handoff: { title: "Thread handoff", name: "message" },
  pull_request_create: { title: "Create pull request", name: "git" },
  pull_request_read: { title: "Read pull request", name: "git" },
  pull_request_review: { title: "Review pull request", name: "git" },
  link_pull_request: { title: "Link pull request", name: "git" },
  watch_pull_request: { title: "Watch pull request", name: "git" },
  unwatch_pull_request: { title: "Unwatch pull request", name: "git" },
  ci_logs: { title: "CI logs", name: "bash" },
  ci_rerun: { title: "Rerun CI", name: "bash" },
  schedule_task: { title: "Schedule task", name: "clock" },
  request_secret: { title: "Request secret", name: "lock" },
  t3_widget_set: { title: "Home widget", name: "t3" },
};

export function compactSingleLineTarget(
  raw: string | null | undefined,
  maxLen = 72,
): string | undefined {
  if (!raw) return undefined;
  const flat = raw.replace(/\s+/g, " ").trim();
  if (flat.length === 0) return undefined;
  if (flat.length <= maxLen) return flat;
  return `${flat.slice(0, maxLen - 1)}…`;
}

export function inferDynamicToolDisplay(
  toolName: string | null | undefined,
  input: unknown,
): {
  readonly name: string;
  readonly title: string;
  readonly target?: string;
  readonly rawPath?: string;
  readonly rawCommand?: string;
  readonly startLine?: number;
  readonly url?: string;
  readonly targetKind?: "command" | "path" | "pattern" | "query" | "text";
} {
  const rawName = (toolName ?? "Tool").trim();
  const lower = rawName.toLowerCase();
  const obj =
    input && typeof input === "object" && !Array.isArray(input)
      ? (input as Record<string, unknown>)
      : null;

  const pickStr = (...keys: readonly string[]): string | undefined => {
    if (!obj) return undefined;
    for (const k of keys) {
      const v = obj[k];
      if (typeof v === "string" && v.trim().length > 0) return v.trim();
    }
    return undefined;
  };

  const pickNum = (...keys: readonly string[]): number | undefined => {
    if (!obj) return undefined;
    for (const k of keys) {
      const v = obj[k];
      if (typeof v === "number" && Number.isFinite(v) && v > 0) return Math.floor(v);
    }
    return undefined;
  };

  const formatPathWithRange = (
    p: string | undefined,
  ): { readonly target?: string; readonly rawPath?: string; readonly startLine?: number } => {
    if (!p) return {};
    const startLine = pickNum("StartLine", "start_line", "offset", "line");
    const endLine = pickNum("EndLine", "end_line");
    const target =
      startLine && endLine && endLine > startLine
        ? `${p}:${startLine}-${endLine}`
        : startLine
          ? `${p}:${startLine}`
          : p;
    return { target, rawPath: p, startLine };
  };

  if (lower.includes("read") || lower === "view_file") {
    const p = pickStr("Path", "file_path", "path", "AbsolutePath", "filePath");
    return { name: "read", title: "Read", ...formatPathWithRange(p), targetKind: "path" };
  }
  if (lower.includes("write") || lower.includes("create")) {
    const p = pickStr("Path", "file_path", "path", "TargetFile");
    return { name: "write", title: rawName, ...formatPathWithRange(p), targetKind: "path" };
  }
  if (lower.includes("edit") || lower.includes("replace") || lower.includes("patch")) {
    const p = pickStr("Path", "file_path", "path", "TargetFile");
    return { name: "edit", title: "Edit", ...formatPathWithRange(p), targetKind: "path" };
  }
  if (
    lower.includes("bash") ||
    lower.includes("shell") ||
    lower.includes("command") ||
    lower === "run"
  ) {
    const rawCmd = pickStr("CommandLine", "command", "cmd");
    const desc = pickStr("toolSummary", "description");
    const isLongCmd = rawCmd ? rawCmd.includes("\n") || rawCmd.length > 72 : false;
    const inlineCmd =
      rawCmd && !isLongCmd && (!desc || desc.length + rawCmd.length <= 84) ? rawCmd : undefined;
    const target = inlineCmd ?? (desc ? undefined : compactSingleLineTarget(rawCmd, 72));
    return {
      name: "bash",
      title: desc ?? "Run",
      target,
      rawCommand: rawCmd,
      ...(target ? { targetKind: "command" as const } : {}),
    };
  }
  if (
    lower.includes("web") ||
    lower.includes("fetch") ||
    lower.includes("url") ||
    lower.includes("browser")
  ) {
    const u = pickStr("url", "Url");
    const q = compactSingleLineTarget(pickStr("query", "Query") ?? u, 72);
    return {
      name: "web",
      title: rawName,
      target: q,
      ...(u && /^https?:\/\//i.test(u) ? { url: u } : {}),
      targetKind: "query",
    };
  }
  if (
    lower.includes("grep") ||
    lower.includes("glob") ||
    lower.includes("find") ||
    lower.includes("search")
  ) {
    return {
      name: "search",
      title: rawName,
      target: compactSingleLineTarget(
        pickStr("pattern", "Pattern", "query", "Query", "path", "Path"),
        72,
      ),
      targetKind: "pattern",
    };
  }
  return {
    name: "tools",
    title: rawName,
    target: compactSingleLineTarget(
      pickStr(
        "toolSummary",
        "path",
        "Path",
        "file_path",
        "query",
        "Query",
        "command",
        "url",
        "name",
      ),
      72,
    ),
    targetKind: "text",
  };
}
