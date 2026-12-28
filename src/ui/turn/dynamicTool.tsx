import { node, type Json, type JSX } from "@stencil-hq/tern";
import type { OrchestrationV2TurnItem, ThreadId } from "../../t3/contracts.ts";
import {
  compactDynamicToolOutput,
  homeWidgetFromToolItem,
  HTML_RENDER_COLUMN_WIDTH,
  htmlRenderFrameHeight,
  htmlRenderFromToolItem,
  MCP_APP_DEFAULT_HEIGHT,
  mcpAppFromToolItem,
  previewRecordingIdFromToolItem,
  resolveT3McpToolId,
  sentMessageFromToolItem,
  toolOutputImages,
} from "../../t3/helpers.ts";
import { renderItemDetailNotice, type TurnItemDetail, withFetchedBody } from "./itemDetail.tsx";
import type { TurnItemRenderCallbacks } from "./renderTurnItem.tsx";
import { toFileHref } from "../tern/ternBlocks.ts";
import { withTspProps } from "../tern/tspProps.ts";
import {
  compactSingleLineTarget,
  inferDynamicToolDisplay,
  isMediaFilePath,
  renderInteractiveImage,
  renderLinkedMd,
  T3_MCP_FRIENDLY_LABELS,
} from "./media.tsx";

type DynamicToolTurnItem = Extract<OrchestrationV2TurnItem, { readonly type: "dynamic_tool" }>;

export interface DynamicToolRenderContext {
  readonly key: string;
  readonly time: string | undefined;
  readonly useOmp: boolean;
  readonly cb: TurnItemRenderCallbacks;
  readonly detail: TurnItemDetail | undefined;
  readonly mapToolStatus: (status: string) => import("@stencil-hq/tern").Status;
  readonly computeToolTiming: (item: {
    readonly status?: string;
    readonly startedAt?: unknown;
    readonly completedAt?: unknown;
    readonly updatedAt?: unknown;
  }) => { readonly age?: number; readonly took?: number; readonly at?: number };
  readonly formatJsonPreview: (value: unknown) => string;
  readonly isInteractiveJsonValue: (value: unknown) => value is Json;
}

const TERN_WEB_MAX_PX_HEIGHT = 560;
const TERN_WEB_TALL_VH_HEIGHT = "55vh";

export function ternWebFrameHeight(frameHeight: number): number | string {
  return frameHeight <= TERN_WEB_MAX_PX_HEIGHT ? frameHeight : TERN_WEB_TALL_VH_HEIGHT;
}

function isExpiredWaitTool(
  item: DynamicToolTurnItem,
  t3ToolId: string | null,
  hasInlineImages: boolean,
): boolean {
  if (hasInlineImages) return false;
  const rawStatus = item.status as string;
  if (rawStatus === "expired" || rawStatus === "timed_out") return true;
  if (rawStatus === "pending" || rawStatus === "running" || rawStatus === "waiting") return false;
  const isWaitTool =
    t3ToolId === "t3_thread_wait" || /(?:^|[_.:/-])wait(?:$|[_.:/-])/i.test(item.toolName ?? "");
  if (!isWaitTool) return false;
  const out = item.output;
  if (out && typeof out === "object" && !Array.isArray(out)) {
    const rec = out as Record<string, unknown>;
    if (
      rec.timedOut === true ||
      rec.expired === true ||
      rec.status === "timed_out" ||
      rec.status === "expired"
    ) {
      return true;
    }
  }
  return false;
}

export function renderDynamicToolItem(
  item: DynamicToolTurnItem,
  ctx: DynamicToolRenderContext,
): JSX.Element {
  const { key, time, useOmp, cb } = ctx;

  // 1. `send_to_user`: T3 Code renders mid-turn user messages directly as assistant prose
  const sentMessage = sentMessageFromToolItem(item);
  if (sentMessage) {
    const mdEl = renderLinkedMd({
      key: "md",
      text: sentMessage,
      cwd: cb.cwd,
      isRemote: cb.isRemote,
      onOpenThreadLink: cb.onOpenThreadLink,
    });
    return useOmp ? (
      withTspProps(
        <col key={key} role="omp.assistant">
          {mdEl}
        </col>,
        { chatPart: "reply" },
      )
    ) : (
      <message key={key} variant="auto" side="start" author={cb.authorLabel} time={time}>
        {mdEl}
      </message>
    );
  }

  // 2. `html_render`: Interactive charts, diagrams, mockups & custom HTML visuals
  const htmlRef = htmlRenderFromToolItem(item);
  if (htmlRef) {
    const url = cb.assetUrls?.get(`html:${htmlRef.attachmentId}`);
    const frameHeight = htmlRenderFrameHeight(htmlRef, HTML_RENDER_COLUMN_WIDTH);
    if (url && cb.supportsWebNode !== false) {
      return (
        <col key={key} role="t3.html_render" gap="xs">
          {node(
            "web" as never,
            {
              key: "web",
              url,
              title: htmlRef.title,
              w: "100%",
              h: ternWebFrameHeight(frameHeight),
            } as never,
          )}
          {cb.onOpenUrl ? (
            <row key="hr_bar" gap="xs" align="center">
              <spacer key="sp" grow={1} />
              <button
                key="hr_beside"
                size="sm"
                variant="quiet"
                icon="split"
                onClick={() => cb.onOpenUrl?.(url, "beside")}
              >
                Open beside
              </button>
              <button
                key="hr_pip"
                size="sm"
                variant="quiet"
                icon="pip"
                onClick={() => cb.onOpenUrl?.(url, "pip")}
              >
                PiP
              </button>
            </row>
          ) : null}
        </col>
      );
    }
    return (
      <card key={key} head={htmlRef.title} icon="globe" tone="neutral">
        <row key="hr_fb" gap="sm" align="center">
          <text key="t" tone="muted">
            {url ? "Interactive HTML visual" : "Loading HTML visual…"}
          </text>
          <spacer key="sp" grow={1} />
          {url && cb.onOpenUrl ? (
            <buttons key="btns">
              <button
                key="open_beside"
                size="sm"
                variant="primary"
                icon="globe"
                onClick={() => cb.onOpenUrl?.(url, "beside")}
              >
                Open in Tern Browser
              </button>
              <button
                key="open_pip"
                size="sm"
                variant="quiet"
                onClick={() => cb.onOpenUrl?.(url, "pip")}
              >
                PiP
              </button>
            </buttons>
          ) : null}
        </row>
      </card>
    );
  }

  // 3. MCP Apps (`ui://...` interactive app frames returned by MCP servers)
  const mcpApp = mcpAppFromToolItem(item);
  if (mcpApp) {
    const url = cb.assetUrls?.get(`mcp:${mcpApp.attachmentId}`);
    const appTitle = `${mcpApp.server} · ${mcpApp.tool}`;
    const appHeight = MCP_APP_DEFAULT_HEIGHT;
    if (url && cb.supportsWebNode !== false) {
      return (
        <col key={key} role="t3.mcp_app" gap="xs">
          {node(
            "web" as never,
            {
              key: "web",
              url,
              title: appTitle,
              w: "100%",
              h: appHeight,
            } as never,
          )}
          {cb.onOpenUrl ? (
            <row key="ma_bar" gap="xs" align="center">
              <spacer key="sp" grow={1} />
              <button
                key="ma_beside"
                size="sm"
                variant="quiet"
                icon="split"
                onClick={() => cb.onOpenUrl?.(url, "beside")}
              >
                Open beside
              </button>
            </row>
          ) : null}
        </col>
      );
    }
    return (
      <card key={key} head={appTitle} icon="globe" tone="neutral">
        <row key="ma_fb" gap="sm" align="center">
          <text key="t" tone="muted">
            {url ? "Interactive MCP App" : "Loading MCP App…"}
          </text>
          <spacer key="sp" grow={1} />
          {url && cb.onOpenUrl ? (
            <button
              key="open_app"
              size="sm"
              variant="primary"
              icon="globe"
              onClick={() => cb.onOpenUrl?.(url, "beside")}
            >
              Open in Tern Browser
            </button>
          ) : null}
        </row>
      </card>
    );
  }

  // 4. `t3_widget_set` Home Screen widgets
  const homeWidget = homeWidgetFromToolItem(item);
  if (homeWidget) {
    return (
      <card
        key={key}
        head={homeWidget.title ?? "Home widget"}
        meta={homeWidget.kind ?? homeWidget.id}
        icon="box"
        tone="neutral"
      >
        <row key="hw_row" gap="sm" align="center">
          <text key="hw_txt" tone="muted">
            {homeWidget.summary ?? `Updated Home Screen widget (${homeWidget.id})`}
          </text>
          <spacer key="hw_sp" grow={1} />
          <badge key="hw_id" tone="accent">
            {homeWidget.id}
          </badge>
        </row>
      </card>
    );
  }

  // 5. `preview_recording_stop` browser recordings
  const recordingId = previewRecordingIdFromToolItem(item);
  if (recordingId) {
    const recUrl = cb.assetUrls?.get(`rec:${recordingId}`);
    return (
      <card key={key} head="Browser recording" icon="play" tone="neutral">
        <row key="rec_row" gap="sm" align="center">
          <text key="t" tone="muted">
            {recUrl ? "Recorded browser session" : "Loading recording…"}
          </text>
          <spacer key="sp" grow={1} />
          {recUrl && cb.onOpenUrl ? (
            <button
              key="watch_rec"
              size="sm"
              variant="primary"
              icon="play"
              onClick={() => cb.onOpenUrl?.(recUrl, "beside")}
            >
              Watch in Tern Browser
            </button>
          ) : null}
        </row>
      </card>
    );
  }

  const status = ctx.mapToolStatus(item.status);
  const outputImgs = toolOutputImages(item.output);
  const stagedOutputBlobs = outputImgs
    .map((img, idx) => ({
      idx,
      mimeType: img.mimeType,
      blobId: cb.attachmentBlobs?.get(`toolimg:${item.id}:${idx}`),
    }))
    .filter(
      (
        entry,
      ): entry is {
        readonly idx: number;
        readonly mimeType: string;
        readonly blobId: string;
      } => Boolean(entry.blobId),
    );

  const hasInlineImages = stagedOutputBlobs.length > 0;
  const collapsed = cb.collapsedOverrides.get(key) ?? !hasInlineImages;
  // Only the body uses the fetched copy, so the header never changes when it arrives.
  const { input: bodyInput, output: bodyOutput } = withFetchedBody(item, ctx.detail);
  const inputStr = ctx.formatJsonPreview(bodyInput);
  const outputStr = ctx.formatJsonPreview(bodyOutput);
  const display = inferDynamicToolDisplay(item.toolName, item.input);
  const t3ToolId =
    resolveT3McpToolId(item.toolName) ??
    (item.toolName?.startsWith("mcp__t3-code__")
      ? item.toolName.slice("mcp__t3-code__".length)
      : item.toolName?.startsWith("t3-code.")
        ? item.toolName.slice("t3-code.".length)
        : null);
  const friendly = t3ToolId ? T3_MCP_FRIENDLY_LABELS[t3ToolId] : undefined;
  const compact = t3ToolId ? compactDynamicToolOutput(item.output, item.toolName) : undefined;
  const linkedThreadId = (compact?.thread?.threadId ?? compact?.threadId) as ThreadId | undefined;
  const filePath = display.rawPath;
  const fileHref =
    filePath && !cb.isRemote ? toFileHref(filePath, cb.cwd, display.startLine) : undefined;
  const canOpenFile = Boolean(filePath && cb.onOpenFile);
  const canOpenUrl = Boolean(display.url && cb.onOpenUrl);
  const timing = ctx.computeToolTiming(item);

  const toolTitle = friendly ? friendly.title : display.title;
  const toolName = friendly ? friendly.name : display.name;
  const rawTarget = friendly && compact?.thread?.title ? compact.thread.title : display.target;
  const toolTarget =
    display.targetKind === "path" ? rawTarget : compactSingleLineTarget(rawTarget, 72);
  const showCmdInBody = Boolean(
    display.rawCommand && display.rawCommand !== toolTarget && display.rawCommand.length > 0,
  );

  if (isExpiredWaitTool(item, t3ToolId, hasInlineImages)) {
    return (
      <tool
        key={key}
        name={toolName}
        title={toolTitle}
        target={toolTarget}
        targetKind={display.targetKind}
        status="done"
        expired
        note="timed out"
        took={timing.took}
        frame="inline"
      />
    );
  }

  const fileMenuEntries = canOpenFile
    ? [
        { id: "open-file", label: "Open in File block", icon: "file" as const },
        { id: "preview-file", label: "Preview beside chat", icon: "eye" as const },
        { id: "open-file-split", label: "Open in new split", icon: "split" as const },
        { id: "open-file-tab", label: "Open in new tab", icon: "tabs-h" as const },
        "-" as const,
        { id: "copy", label: "Copy path", icon: "copy" as const },
      ]
    : undefined;
  const urlMenuEntries = canOpenUrl
    ? [
        { id: "open-url", label: "Open in Browser block", icon: "globe" as const },
        { id: "copy", label: "Copy URL", icon: "copy" as const },
      ]
    : undefined;

  return (
    <tool
      key={key}
      name={toolName}
      title={toolTitle}
      target={toolTarget}
      targetKind={display.targetKind}
      href={fileHref ?? display.url}
      status={compact?.isError ? "error" : status}
      age={timing.age}
      took={timing.took}
      collapsible
      collapsed={collapsed}
      tools={
        canOpenFile
          ? [
              { id: "open-file", label: "Open" },
              { id: "preview-file", label: "Preview" },
            ]
          : linkedThreadId
            ? [{ id: "open-thread", label: "Open thread" }]
            : canOpenUrl
              ? [{ id: "open-url", label: "Open" }]
              : undefined
      }
      actions={
        fileMenuEntries
          ? { menu: fileMenuEntries, hold: fileMenuEntries }
          : urlMenuEntries
            ? { menu: urlMenuEntries, hold: urlMenuEntries }
            : undefined
      }
      onAction={
        canOpenFile && filePath
          ? {
              "open-file": () =>
                cb.onOpenFile?.(filePath, { line: display.startLine, placement: "default" }),
              "preview-file": () =>
                cb.onOpenFile?.(filePath, { line: display.startLine, placement: "preview" }),
              "open-file-split": () =>
                cb.onOpenFile?.(filePath, { line: display.startLine, placement: "beside" }),
              "open-file-tab": () =>
                cb.onOpenFile?.(filePath, { line: display.startLine, placement: "tab" }),
              ...(cb.onCopyText ? { copy: () => cb.onCopyText?.(filePath) } : {}),
            }
          : linkedThreadId
            ? {
                "open-thread": () => cb.onOpenSubagentThread(linkedThreadId),
              }
            : canOpenUrl && display.url
              ? {
                  "open-url": () => cb.onOpenUrl?.(display.url!),
                  ...(cb.onCopyText ? { copy: () => cb.onCopyText?.(display.url!) } : {}),
                }
              : undefined
      }
      onToggle={(ev) => cb.onToggleCollapse(key, ev.collapsed ?? !collapsed)}
    >
      {hasInlineImages ? (
        <col key="t_imgs" gap="xs">
          {stagedOutputBlobs.map((img) =>
            renderInteractiveImage({
              key: `ti_${img.idx}`,
              blobId: img.blobId,
              alt: `${toolTitle} output ${img.idx + 1}`,
              onAnnotatedImage: cb.onAnnotatedImage,
            }),
          )}
        </col>
      ) : !cb.isRemote && display.targetKind === "path" && filePath && isMediaFilePath(filePath) ? (
        <media key="media" path={filePath} />
      ) : (
        <>
          {showCmdInBody ? (
            <code key="cmd" lang="bash">
              {display.rawCommand!.length > 4000
                ? `${display.rawCommand!.slice(0, 4000)}…`
                : display.rawCommand!}
            </code>
          ) : cb.supportsJsonNode !== false && ctx.isInteractiveJsonValue(bodyInput) ? (
            <json key="in" value={bodyInput} open={1} />
          ) : inputStr.length > 0 ? (
            <code key="in" lang="json">
              {inputStr}
            </code>
          ) : null}
          {cb.supportsJsonNode !== false && ctx.isInteractiveJsonValue(bodyOutput) ? (
            <json key="out" value={bodyOutput} open={1} />
          ) : outputStr.length > 0 ? (
            <code key="out" lang="json">
              {outputStr}
            </code>
          ) : null}
          {outputStr.length === 0 || ctx.detail?.status !== "ready"
            ? renderItemDetailNotice(ctx.detail, "output")
            : null}
        </>
      )}
    </tool>
  );
}
