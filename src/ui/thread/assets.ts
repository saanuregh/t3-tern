import { existsSync, statSync } from "node:fs";
import type { Session } from "@stencil-hq/tern";
import type {
  AssetResource,
  OrchestrationV2ProjectedTurnItem,
  ThreadId,
} from "../../t3/contracts.ts";
import {
  htmlRenderFileName,
  htmlRenderFromToolItem,
  mcpAppFileName,
  mcpAppFromToolItem,
  previewRecordingIdFromToolItem,
  toolOutputImages,
} from "../../t3/helpers.ts";

import type { PendingChatAttachment, T3Backend } from "../../t3/backend.ts";
import { readAttachmentFromPath } from "../composer/filePicker.ts";
import { extractMarkdownLocalMedia } from "../turn/renderTurnItem.tsx";
import { stageTernBlob } from "../tern/ternBlocks.ts";

export interface StagedPendingAttachment {
  readonly id: string;
  readonly type: "image" | "file";
  readonly name: string;
  readonly mimeType: string;
  readonly sizeBytes: number;
  readonly dataUrl?: string;
  readonly localPath?: string;
  readonly blobId?: string;
}

export function toPendingChatAttachments(
  staged: readonly StagedPendingAttachment[],
): PendingChatAttachment[] {
  return staged.map((att) =>
    att.type === "image"
      ? {
          type: "image" as const,
          name: att.name,
          mimeType: att.mimeType,
          sizeBytes: att.sizeBytes,
          ...(att.dataUrl ? { dataUrl: att.dataUrl } : {}),
          ...(att.localPath ? { localPath: att.localPath } : {}),
        }
      : {
          type: "file" as const,
          name: att.name,
          mimeType: att.mimeType,
          sizeBytes: att.sizeBytes,
          localPath: att.localPath!,
        },
  );
}

export function writeOsc52Copy(text: string): void {
  if (!process.stdout.isTTY || !text) return;
  const b64 = Buffer.from(text, "utf8").toString("base64");
  process.stdout.write(`\x1b]52;c;${b64}\x07`);
}

export interface ThreadAssetManager {
  readonly attachmentBlobs: Map<string, string>;
  readonly assetUrls: Map<string, string>;
  readonly pendingAttachments: StagedPendingAttachment[];
  queuePendingImage(ev: {
    readonly mimeType: string;
    readonly bytes: Uint8Array;
    readonly name: string;
  }): void;
  attachLocalFilePaths(paths: readonly string[]): Promise<void>;
  preloadTurnMedia(
    rows: readonly OrchestrationV2ProjectedTurnItem[] | undefined,
    threadId: ThreadId | null,
    cwd: string | null,
  ): void;
}

const MAX_MEDIA_BYTES = 16 * 1024 * 1024;

export function createThreadAssetManager(input: {
  readonly client: T3Backend;
  readonly session: Session;
  readonly isRemoteEnv?: boolean;
  readonly onUpdate: () => void;
  readonly onNotify: (msg: string) => void;
  readonly onError: (msg: string) => void;
}): ThreadAssetManager {
  const { client, session, isRemoteEnv = false, onUpdate, onNotify, onError } = input;
  const attachmentBlobs = new Map<string, string>();
  const attachmentInFlight = new Set<string>();
  const assetUrls = new Map<string, string>();
  const assetUrlsInFlight = new Set<string>();
  const pendingAttachments: StagedPendingAttachment[] = [];
  let pendingAttSeq = 0;

  const fetchAssetBytes = async (resource: AssetResource): Promise<Uint8Array | null> => {
    const res = await client.createAssetUrl(resource);
    const url = new URL(res.relativeUrl, client.endpoint.httpBaseUrl).toString();
    const headers: Record<string, string> = {};
    if (client.endpoint.bearerToken) {
      headers.Authorization = `Bearer ${client.endpoint.bearerToken}`;
    }
    const httpRes = await fetch(url, { headers });
    if (!httpRes.ok) return null;
    const bytes = new Uint8Array(await httpRes.arrayBuffer());
    return bytes.byteLength > 0 ? bytes : null;
  };

  const mintAssetUrlOnce = (cacheKey: string, resource: AssetResource): boolean => {
    if (assetUrls.has(cacheKey) || assetUrlsInFlight.has(cacheKey)) return false;
    assetUrlsInFlight.add(cacheKey);
    void client
      .createAssetUrl(resource)
      .then((res) => {
        const url = new URL(res.relativeUrl, client.endpoint.httpBaseUrl).toString();
        assetUrls.set(cacheKey, url);
        onUpdate();
      })
      .catch(() => {
        // Keep fallback card if asset mint fails
      })
      .finally(() => {
        assetUrlsInFlight.delete(cacheKey);
      });
    return true;
  };

  const queuePendingImage = (ev: {
    readonly mimeType: string;
    readonly bytes: Uint8Array;
    readonly name: string;
  }): void => {
    if (ev.bytes.byteLength === 0) return;
    if (ev.bytes.byteLength > MAX_MEDIA_BYTES) {
      onError(
        `${ev.name} exceeds the ${Math.round(MAX_MEDIA_BYTES / (1024 * 1024))} MB paste limit.`,
      );
      onUpdate();
      return;
    }
    let blobId: string;
    try {
      blobId = stageTernBlob(session, ev.bytes, ev.mimeType);
    } catch (err) {
      onError(
        `Could not stage pasted image ${ev.name}: ${err instanceof Error ? err.message : String(err)}`,
      );
      onUpdate();
      return;
    }
    const b64 = Buffer.from(ev.bytes).toString("base64");
    pendingAttachments.push({
      id: `patt_${++pendingAttSeq}`,
      type: "image",
      name: ev.name,
      mimeType: ev.mimeType,
      sizeBytes: ev.bytes.byteLength,
      dataUrl: `data:${ev.mimeType};base64,${b64}`,
      blobId,
    });
    onNotify(`Attached ${ev.name}`);
  };

  const attachLocalFilePaths = async (paths: readonly string[]): Promise<void> => {
    const addedNames: string[] = [];
    for (const filePath of paths) {
      try {
        const { attachment, bytes } = await readAttachmentFromPath(filePath);
        const blobId =
          attachment.type === "image"
            ? stageTernBlob(session, bytes, attachment.mimeType)
            : undefined;
        pendingAttachments.push({
          id: `patt_${++pendingAttSeq}`,
          type: attachment.type,
          name: attachment.name,
          mimeType: attachment.mimeType,
          sizeBytes: attachment.sizeBytes,
          localPath: filePath,
          ...(blobId ? { blobId } : {}),
        });
        addedNames.push(attachment.name);
      } catch (err) {
        onError(err instanceof Error ? err.message : String(err));
      }
    }
    if (addedNames.length === 1) {
      onNotify(`Attached ${addedNames[0]}`);
    } else if (addedNames.length > 1) {
      onNotify(`Attached ${addedNames.length} files`);
    } else {
      onUpdate();
    }
  };

  const preloadTurnMedia = (
    rows: readonly OrchestrationV2ProjectedTurnItem[] | undefined,
    threadId: ThreadId | null,
    cwd: string | null,
  ): void => {
    if (!rows || rows.length === 0) return;
    let queued = 0;

    for (let i = rows.length - 1; i >= 0 && queued < 32; i -= 1) {
      const item = rows[i]!.item;

      // 1. Message image attachments & local markdown image embeds (`![alt](/path/shot.png)`)
      if (item.type === "user_message" || item.type === "assistant_message") {
        const attachments = item.attachments ?? [];
        for (const att of attachments) {
          if (att.type !== "image") continue;
          if (attachmentBlobs.has(att.id) || attachmentInFlight.has(att.id)) continue;
          attachmentInFlight.add(att.id);
          queued += 1;
          void fetchAssetBytes({
            _tag: "attachment",
            attachmentId: att.id,
            fileName: att.name,
            mimeType: att.mimeType,
            disposition: "inline",
          })
            .then((bytes) => {
              if (!bytes) return;
              attachmentBlobs.set(att.id, stageTernBlob(session, bytes, att.mimeType));
              onUpdate();
            })
            .catch(() => {})
            .finally(() => {
              attachmentInFlight.delete(att.id);
            });
        }

        if (item.type === "assistant_message" && !item.streaming) {
          const mdEmbeds = extractMarkdownLocalMedia(item.text, cwd);
          for (const embed of mdEmbeds) {
            if (embed.kind !== "image") continue;
            const cacheKey = `mdimg:${embed.resolvedPath}`;
            if (attachmentBlobs.has(cacheKey) || attachmentInFlight.has(cacheKey)) continue;
            attachmentInFlight.add(cacheKey);
            queued += 1;
            const loadLocalOrRemote = async (): Promise<void> => {
              let bytes: Uint8Array | null = null;
              let mime = "image/png";
              if (!isRemoteEnv && existsSync(embed.resolvedPath)) {
                const info = statSync(embed.resolvedPath);
                if (info.isFile() && info.size > 0 && info.size <= MAX_MEDIA_BYTES) {
                  const file = Bun.file(embed.resolvedPath);
                  const arr = new Uint8Array(await file.arrayBuffer());
                  if (arr.byteLength > 0 && arr.byteLength <= MAX_MEDIA_BYTES) {
                    bytes = arr;
                    mime = file.type || mime;
                  }
                }
              } else if (threadId) {
                bytes = await fetchAssetBytes({
                  _tag: "media-file",
                  threadId,
                  path: embed.rawPath,
                });
              }
              if (bytes && bytes.byteLength <= MAX_MEDIA_BYTES) {
                attachmentBlobs.set(cacheKey, stageTernBlob(session, bytes, mime));
                onUpdate();
              }
            };
            void loadLocalOrRemote()
              .catch(() => {})
              .finally(() => {
                attachmentInFlight.delete(cacheKey);
              });
          }
        }
        continue;
      }

      // 2. Dynamic tool visual outputs: html_render, mcpApp, preview_recording_stop, toolOutputImages
      if (item.type === "dynamic_tool") {
        const htmlRef = htmlRenderFromToolItem(item);
        if (htmlRef) {
          if (
            mintAssetUrlOnce(`html:${htmlRef.attachmentId}`, {
              _tag: "attachment",
              attachmentId: htmlRef.attachmentId,
              fileName: htmlRenderFileName(htmlRef.title),
              mimeType: "text/html",
              disposition: "inline",
            })
          ) {
            queued += 1;
          }
          continue;
        }

        const mcpApp = mcpAppFromToolItem(item);
        if (mcpApp) {
          if (
            mintAssetUrlOnce(`mcp:${mcpApp.attachmentId}`, {
              _tag: "attachment",
              attachmentId: mcpApp.attachmentId,
              fileName: mcpAppFileName(mcpApp),
              mimeType: "text/html",
              disposition: "inline",
              renderIntent: "mcp-app",
            })
          ) {
            queued += 1;
          }
          continue;
        }

        const recordingId = previewRecordingIdFromToolItem(item);
        if (recordingId) {
          if (
            mintAssetUrlOnce(`rec:${recordingId}`, {
              _tag: "attachment",
              attachmentId: recordingId,
              disposition: "inline",
            })
          ) {
            queued += 1;
          }
          continue;
        }

        const outImages = toolOutputImages(item.output);
        if (outImages.length > 0) {
          outImages.forEach((img, idx) => {
            const cacheKey = `toolimg:${item.id}:${idx}`;
            if (attachmentBlobs.has(cacheKey) || attachmentInFlight.has(cacheKey)) return;
            if (img.data) {
              try {
                const bytes = new Uint8Array(Buffer.from(img.data, "base64"));
                if (bytes.byteLength > 0) {
                  attachmentBlobs.set(cacheKey, stageTernBlob(session, bytes, img.mimeType));
                }
              } catch {
                // ignore malformed base64
              }
              return;
            }
            if (!threadId) return;
            attachmentInFlight.add(cacheKey);
            queued += 1;
            void fetchAssetBytes({
              _tag: "tool-output-image",
              threadId,
              itemId: item.id,
              index: idx,
            })
              .then((bytes) => {
                if (!bytes) return;
                attachmentBlobs.set(cacheKey, stageTernBlob(session, bytes, img.mimeType));
                onUpdate();
              })
              .catch(() => {})
              .finally(() => {
                attachmentInFlight.delete(cacheKey);
              });
          });
        }
      }
    }
  };

  return {
    attachmentBlobs,
    assetUrls,
    pendingAttachments,
    queuePendingImage,
    attachLocalFilePaths,
    preloadTurnMedia,
  };
}
