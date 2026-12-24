import { describe, expect, test } from "bun:test";
import { InputParser } from "@stencil-hq/tern";

import { Osc5522ClipboardHandler } from "../src/ui/composer/clipboardPaste.ts";

describe("OSC 5522 clipboard paste handler (via @stencil-hq/tern native InputParser)", () => {
  test("parses OSC 5522 offers through Tern InputParser, requests image/png, reassembles bytes, and preserves surrounding keys", () => {
    const writes: string[] = [];
    const images: Array<{ mimeType: string; bytes: Uint8Array; name: string }> = [];
    const texts: string[] = [];

    const parser = new InputParser();
    const handler = new Osc5522ClipboardHandler({
      writeOutput: (chunk) => writes.push(chunk),
      onImagePaste: (ev) => images.push(ev),
      onTextPaste: (t) => texts.push(t),
    });

    const pw = Buffer.from("secret-pw").toString("base64");
    const typesB64 = Buffer.from("text/plain image/png").toString("base64");
    const offer =
      `ab\x1b]5522;type=read:status=OK:pw=${pw}\x1b\\` +
      `\x1b]5522;type=read:status=DATA:mime=Lg==:pw=${pw};${typesB64}\x1b\\` +
      `\x1b]5522;type=read:status=DONE:pw=${pw}\x1b\\cd`;

    // Split right in the middle of an OSC 5522 prefix to exercise streaming packet framing
    const rawBytes = new TextEncoder().encode(offer);
    const items = [...parser.feed(rawBytes.subarray(0, 6)), ...parser.feed(rawBytes.subarray(6))];
    const keyChunks: Uint8Array[] = [];
    for (const item of items) {
      if (item.type === "keys") keyChunks.push(item.bytes);
      else if (item.type === "clipboard") handler.handlePacket(item.bytes);
    }
    expect(Buffer.concat(keyChunks).toString("utf8")).toBe("abcd");

    expect(writes.length).toBe(1);
    expect(writes[0]).toContain(`type=read:id=p1:pw=${pw}:name=`);
    expect(writes[0]).toContain(Buffer.from("image/png").toString("base64"));

    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a]);
    const chunk1 = Buffer.from(pngBytes.subarray(0, 3)).toString("base64");
    const chunk2 = Buffer.from(pngBytes.subarray(3)).toString("base64");
    const reply =
      `\x1b]5522;type=read:id=p1:status=OK\x1b\\` +
      `\x1b]5522;type=read:id=p1:status=DATA;${chunk1}\x1b\\` +
      `\x1b]5522;type=read:id=p1:status=DATA;${chunk2}\x1b\\` +
      `\x1b]5522;type=read:id=p1:status=DONE\x1b\\`;

    const replyItems = parser.feed(new TextEncoder().encode(reply));
    expect(replyItems.every((it) => it.type === "clipboard")).toBe(true);
    for (const item of replyItems) {
      if (item.type === "clipboard") handler.handlePacket(item.bytes);
    }

    expect(texts).toEqual([]);
    expect(images.length).toBe(1);
    expect(images[0]!.mimeType).toBe("image/png");
    expect(images[0]!.name).toBe("pasted-1.png");
    expect(Array.from(images[0]!.bytes)).toEqual(Array.from(pngBytes));
  });

  test("falls back to text/plain when no image MIME type is offered", () => {
    const writes: string[] = [];
    const texts: string[] = [];

    const handler = new Osc5522ClipboardHandler({
      writeOutput: (chunk) => writes.push(chunk),
      onImagePaste: () => {},
      onTextPaste: (t) => texts.push(t),
    });

    const pw = Buffer.from("pw2").toString("base64");
    const typesB64 = Buffer.from("text/plain").toString("base64");
    handler.handlePacket(`type=read:status=OK:pw=${pw}`);
    handler.handlePacket(`type=read:status=DATA:mime=Lg==:pw=${pw};${typesB64}`);
    handler.handlePacket(`type=read:status=DONE:pw=${pw}`);

    expect(writes.length).toBe(1);
    const body = Buffer.from("hello from clipboard", "utf8").toString("base64");
    handler.handlePacket(`type=read:id=p1:status=DATA;${body}`);
    handler.handlePacket(`type=read:id=p1:status=DONE`);

    expect(texts).toEqual(["hello from clipboard"]);
  });

  test("enforces cumulative byte cap, evicts stale in-flight reads, and clears state on reset()", () => {
    let nowMs = 1_000;
    const images: Array<{ mimeType: string; bytes: Uint8Array; name: string }> = [];
    const texts: string[] = [];

    const handler = new Osc5522ClipboardHandler({
      writeOutput: () => {},
      onImagePaste: (ev) => images.push(ev),
      onTextPaste: (t) => texts.push(t),
      maxBytes: 8,
      staleTtlMs: 30_000,
      now: () => nowMs,
    });

    const offer = (pwRaw: string, mime: string) => {
      const pw = Buffer.from(pwRaw).toString("base64");
      const typesB64 = Buffer.from(mime).toString("base64");
      handler.handlePacket(`type=read:status=OK:pw=${pw}`);
      handler.handlePacket(`type=read:status=DATA:mime=Lg==:pw=${pw};${typesB64}`);
      handler.handlePacket(`type=read:status=DONE:pw=${pw}`);
    };

    // 1. Oversized cumulative read (6 + 6 > 8 bytes) is aborted and dropped
    offer("pw-big", "text/plain");
    expect(handler.inFlightCount).toBe(1);
    const chunk6 = Buffer.from("123456", "utf8").toString("base64");
    handler.handlePacket(`type=read:id=p1:status=DATA;${chunk6}`);
    expect(handler.inFlightCount).toBe(1);
    handler.handlePacket(`type=read:id=p1:status=DATA;${chunk6}`);
    expect(handler.inFlightCount).toBe(0);
    handler.handlePacket(`type=read:id=p1:status=DONE`);
    expect(texts).toEqual([]);

    // 2. Stale in-flight read older than TTL is evicted when a later packet arrives
    offer("pw-stale", "image/png");
    expect(handler.inFlightCount).toBe(1);
    nowMs += 31_000;
    handler.handlePacket(`type=read:id=p2:status=DONE`);
    expect(handler.inFlightCount).toBe(0);
    expect(images).toEqual([]);

    // 3. reset() clears any remaining in-flight reads
    offer("pw-active", "text/plain");
    expect(handler.inFlightCount).toBe(1);
    handler.reset();
    expect(handler.inFlightCount).toBe(0);
  });
});
