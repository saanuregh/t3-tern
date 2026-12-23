import { describe, expect, test } from "bun:test";

import { Osc5522Interceptor } from "../src/ui/composer/clipboardPaste.ts";

describe("OSC 5522 clipboard paste interceptor", () => {
  test("intercepts image paste offers, requests image/png, reassembles bytes, and passes normal keys through", () => {
    const writes: string[] = [];
    const images: Array<{ mimeType: string; bytes: Uint8Array; name: string }> = [];
    const texts: string[] = [];

    const ic = new Osc5522Interceptor({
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

    // Split right in the middle of an OSC 5522 prefix to test partial buffering
    const part1 = ic.feed(offer.slice(0, 6));
    const part2 = ic.feed(offer.slice(6));
    expect(Buffer.concat([part1, part2]).toString("utf8")).toBe("abcd");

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

    const rest = ic.feed(reply);
    expect(rest.byteLength).toBe(0);
    expect(texts).toEqual([]);
    expect(images.length).toBe(1);
    expect(images[0]!.mimeType).toBe("image/png");
    expect(images[0]!.name).toBe("pasted-1.png");
    expect(Array.from(images[0]!.bytes)).toEqual(Array.from(pngBytes));
  });

  test("falls back to text/plain when no image MIME type is offered", () => {
    const writes: string[] = [];
    const texts: string[] = [];

    const ic = new Osc5522Interceptor({
      writeOutput: (chunk) => writes.push(chunk),
      onImagePaste: () => {},
      onTextPaste: (t) => texts.push(t),
    });

    const pw = Buffer.from("pw2").toString("base64");
    const typesB64 = Buffer.from("text/plain").toString("base64");
    ic.feed(
      `\x1b]5522;type=read:status=OK:pw=${pw}\x1b\\` +
        `\x1b]5522;type=read:status=DATA:mime=Lg==:pw=${pw};${typesB64}\x1b\\` +
        `\x1b]5522;type=read:status=DONE:pw=${pw}\x1b\\`,
    );

    expect(writes.length).toBe(1);
    const body = Buffer.from("hello from clipboard", "utf8").toString("base64");
    ic.feed(
      `\x1b]5522;type=read:id=p1:status=DATA;${body}\x1b\\` +
        `\x1b]5522;type=read:id=p1:status=DONE\x1b\\`,
    );

    expect(texts).toEqual(["hello from clipboard"]);
  });

  test("flushes held standalone Escape prefix and drops stalled incomplete OSC 5522 packets", () => {
    const ic = new Osc5522Interceptor({
      writeOutput: () => {},
      onImagePaste: () => {},
      onTextPaste: () => {},
    });

    // Standalone Escape is held briefly while waiting to see if `]5522;` follows, then flushed cleanly
    expect(ic.feed("\x1b").byteLength).toBe(0);
    expect(ic.hasHeldPrefix()).toBe(true);
    expect(ic.flushHeldPrefix().toString("latin1")).toBe("\x1b");
    expect(ic.hasHeldPrefix()).toBe(false);

    // Truncated OSC 5522 packet without terminator can be dropped without eating subsequent keys
    expect(ic.feed("\x1b]5522;type=read:status=DATA;unterminated").byteLength).toBe(0);
    expect(ic.hasIncompletePacket()).toBe(true);
    ic.dropStalledPacket();
    expect(ic.hasIncompletePacket()).toBe(false);
    expect(ic.feed("hi").toString("utf8")).toBe("hi");
  });

  test("preserves non-ASCII UTF-8 strings passed to feed() without latin1 corruption", () => {
    const ic = new Osc5522Interceptor({
      writeOutput: () => {},
      onImagePaste: () => {},
      onTextPaste: () => {},
    });

    const out = ic.feed("héllo 🚀 世界");
    expect(out.toString("utf8")).toBe("héllo 🚀 世界");
  });

  test("enforces cumulative byte cap, evicts stale in-flight reads, and clears state on disable()", () => {
    let nowMs = 1_000;
    const images: Array<{ mimeType: string; bytes: Uint8Array; name: string }> = [];
    const texts: string[] = [];

    const ic = new Osc5522Interceptor({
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
      ic.feed(
        `\x1b]5522;type=read:status=OK:pw=${pw}\x1b\\` +
          `\x1b]5522;type=read:status=DATA:mime=Lg==:pw=${pw};${typesB64}\x1b\\` +
          `\x1b]5522;type=read:status=DONE:pw=${pw}\x1b\\`,
      );
    };

    // 1. Oversized cumulative read (6 + 6 > 8 bytes) is aborted and dropped
    offer("pw-big", "text/plain");
    expect(ic.inFlightCount).toBe(1);
    const chunk6 = Buffer.from("123456", "utf8").toString("base64");
    ic.feed(`\x1b]5522;type=read:id=p1:status=DATA;${chunk6}\x1b\\`);
    expect(ic.inFlightCount).toBe(1);
    ic.feed(`\x1b]5522;type=read:id=p1:status=DATA;${chunk6}\x1b\\`);
    expect(ic.inFlightCount).toBe(0);
    ic.feed(`\x1b]5522;type=read:id=p1:status=DONE\x1b\\`);
    expect(texts).toEqual([]);

    // 2. Stale in-flight read older than TTL is evicted when a later packet arrives
    offer("pw-stale", "image/png");
    expect(ic.inFlightCount).toBe(1);
    nowMs += 31_000;
    ic.feed(`\x1b]5522;type=read:id=p2:status=DONE\x1b\\`);
    expect(ic.inFlightCount).toBe(0);
    expect(images).toEqual([]);

    // 3. disable() clears any remaining in-flight reads
    offer("pw-active", "text/plain");
    expect(ic.inFlightCount).toBe(1);
    ic.disable();
    expect(ic.inFlightCount).toBe(0);
  });
});
