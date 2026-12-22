import { describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  DbusWriter,
  decodePortalResponseBody,
  encodeDbusMethodCall,
  inferAttachmentMimeType,
  parseDbusUnixSocketPath,
  readAttachmentFromPath,
  tryDecodeDbusMessage,
} from "../src/ui/composer/filePicker.ts";

describe("native file picker & D-Bus portal codec", () => {
  test("parses DBUS_SESSION_BUS_ADDRESS unix socket path", () => {
    expect(parseDbusUnixSocketPath("unix:path=/run/user/1000/bus")).toBe("/run/user/1000/bus");
    expect(parseDbusUnixSocketPath("unix:path=/tmp/my%20bus,guid=1234")).toBe("/tmp/my bus");
    expect(parseDbusUnixSocketPath("tcp:host=127.0.0.1,port=1234")).toBeNull();
    expect(parseDbusUnixSocketPath(undefined)).toBeNull();
  });

  test("round-trips D-Bus method call header and portal Response signal body", () => {
    const body = new DbusWriter();
    body.writeString("");
    body.writeString("Attach files");
    body.writeDictStringVariant([
      { key: "handle_token", sig: "s", write: (w) => w.writeString("t3_tern_abc") },
      { key: "multiple", sig: "b", write: (w) => w.writeBoolean(true) },
    ]);

    const encoded = encodeDbusMethodCall({
      serial: 7,
      destination: "org.freedesktop.portal.Desktop",
      path: "/org/freedesktop/portal/desktop",
      iface: "org.freedesktop.portal.FileChooser",
      member: "OpenFile",
      signature: "ssa{sv}",
      body: body.toUint8Array(),
    });

    const decoded = tryDecodeDbusMessage(encoded);
    expect(decoded).not.toBeNull();
    expect(decoded?.type).toBe(1);
    expect(decoded?.serial).toBe(7);
    expect(decoded?.path).toBe("/org/freedesktop/portal/desktop");
    expect(decoded?.iface).toBe("org.freedesktop.portal.FileChooser");
    expect(decoded?.member).toBe("OpenFile");
    expect(decoded?.signature).toBe("ssa{sv}");
    expect(decoded?.bytesConsumed).toBe(encoded.byteLength);

    // Build a synthetic org.freedesktop.portal.Request.Response body: (u, a{sv})
    const resp = new DbusWriter();
    resp.writeUint32(0); // accepted
    resp.writeDictStringVariant([
      {
        key: "writable",
        sig: "b",
        write: (w) => w.writeBoolean(true),
      },
      {
        key: "uris",
        sig: "as",
        write: (w) => {
          const arr = new DbusWriter();
          arr.writeString("file:///home/sr/photo.png");
          arr.writeString("file:///home/sr/notes%20v2.pdf");
          const arrBytes = arr.toUint8Array();
          w.writeUint32(arrBytes.byteLength);
          w.writeRaw(arrBytes);
        },
      },
    ]);

    const parsed = decodePortalResponseBody(resp.toUint8Array(), true);
    expect(parsed.responseCode).toBe(0);
    expect(parsed.uris).toEqual(["file:///home/sr/photo.png", "file:///home/sr/notes%20v2.pdf"]);
  });

  test("infers attachment MIME types and classifies images vs general files", async () => {
    expect(inferAttachmentMimeType("diagram.png")).toBe("image/png");
    expect(inferAttachmentMimeType("spec.pdf")).toBe("application/pdf");
    expect(inferAttachmentMimeType("build.log")).toBe("text/plain");
    expect(inferAttachmentMimeType("icon.svg")).toBe("image/svg+xml");

    const dir = await mkdtemp(join(tmpdir(), "t3-tern-att-"));
    try {
      const txtPath = join(dir, "notes.md");
      await writeFile(txtPath, "# Hello\n");
      const loadedTxt = await readAttachmentFromPath(txtPath);
      expect(loadedTxt.attachment.type).toBe("file");
      expect(loadedTxt.attachment.mimeType).toBe("text/markdown");
      expect(loadedTxt.attachment.name).toBe("notes.md");

      const pngPath = join(dir, "shot.png");
      await writeFile(pngPath, new Uint8Array([0x89, 0x50, 0x4e, 0x47]));
      const loadedPng = await readAttachmentFromPath(pngPath);
      expect(loadedPng.attachment.type).toBe("image");
      expect(loadedPng.attachment.mimeType).toBe("image/png");

      // SVG is not in T3 Code's image MIME allowlist, so it uploads as a general file
      const svgPath = join(dir, "logo.svg");
      await writeFile(svgPath, "<svg></svg>");
      const loadedSvg = await readAttachmentFromPath(svgPath);
      expect(loadedSvg.attachment.type).toBe("file");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
