import { PassThrough } from "node:stream";
import type { TermInput } from "@stencil-hq/tern";

const IMAGE_MIME_PRIORITY = ["image/png", "image/webp", "image/jpeg", "image/gif"] as const;

const TEXT_MIME_PRIORITY = ["text/plain;charset=utf-8", "text/plain"] as const;

export const ENABLE_OSC_5522 = "\x1b[?5522h";
export const DISABLE_OSC_5522 = "\x1b[?5522l";
export const MAX_OSC_5522_PASTE_BYTES = 16 * 1024 * 1024;
const DEFAULT_IN_FLIGHT_TTL_MS = 30_000;

export interface PastedImageEvent {
  readonly mimeType: string;
  readonly bytes: Uint8Array;
  readonly name: string;
}

export interface Osc5522Callbacks {
  readonly writeOutput: (chunk: string) => void;
  readonly onImagePaste: (event: PastedImageEvent) => void;
  readonly onTextPaste: (text: string) => void;
  readonly maxBytes?: number;
  readonly staleTtlMs?: number;
  readonly now?: () => number;
}

interface PendingRead {
  readonly id: string;
  readonly kind: "image" | "text";
  readonly mimeType: string;
  readonly chunks: Buffer[];
  totalBytes: number;
  readonly createdAtMs: number;
}

function decodeBase64Utf8(b64: string): string {
  try {
    return Buffer.from(b64, "base64").toString("utf8");
  } catch {
    return "";
  }
}

function parseParams(raw: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of raw.split(":")) {
    const eq = part.indexOf("=");
    if (eq > 0) {
      out[part.slice(0, eq)] = part.slice(eq + 1);
    }
  }
  return out;
}

function mimeExtension(mime: string): string {
  switch (mime.toLowerCase()) {
    case "image/png":
      return "png";
    case "image/jpeg":
      return "jpg";
    case "image/webp":
      return "webp";
    case "image/gif":
      return "gif";
    default:
      return "bin";
  }
}

/**
 * Stateful OSC 5522 paste protocol handler.
 * Splits OSC 5522 packets out of a byte stream and passes all other bytes through untouched.
 */
export class Osc5522Interceptor {
  readonly #cb: Osc5522Callbacks;
  readonly #maxBytes: number;
  readonly #staleTtlMs: number;
  readonly #now: () => number;
  #buffer = "";
  #inFlight = new Map<string, PendingRead>();
  #readSeq = 0;
  #pasteSeq = 0;
  #pendingOfferPw: string | null = null;
  #pendingOfferTypes: string[] = [];

  constructor(callbacks: Osc5522Callbacks) {
    this.#cb = callbacks;
    this.#maxBytes = callbacks.maxBytes ?? MAX_OSC_5522_PASTE_BYTES;
    this.#staleTtlMs = callbacks.staleTtlMs ?? DEFAULT_IN_FLIGHT_TTL_MS;
    this.#now = callbacks.now ?? (() => Date.now());
  }

  /** Number of currently tracked in-flight paste reads (for diagnostics/tests). */
  get inFlightCount(): number {
    return this.#inFlight.size;
  }

  /** Clears buffered/in-flight paste reads when disabling the interceptor. */
  disable(): void {
    this.#inFlight.clear();
    this.#pendingOfferPw = null;
    this.#pendingOfferTypes = [];
    this.#buffer = "";
  }

  /** True when trailing bytes are held waiting to see if they start `\x1b]5522;`. */
  hasHeldPrefix(): boolean {
    return this.#buffer.length > 0 && !this.#buffer.startsWith("\x1b]5522;");
  }

  /** True when an incomplete `\x1b]5522;` packet is awaiting its ST/BEL terminator. */
  hasIncompletePacket(): boolean {
    return this.#buffer.startsWith("\x1b]5522;");
  }

  /** Flushes any held partial prefix bytes (e.g. a standalone Escape key `\x1b`). */
  flushHeldPrefix(): Buffer {
    if (!this.hasHeldPrefix()) return Buffer.alloc(0);
    const out = Buffer.from(this.#buffer, "latin1");
    this.#buffer = "";
    return out;
  }

  /** Drops a stalled/truncated incomplete OSC 5522 packet so stdin can never deadlock. */
  dropStalledPacket(): void {
    if (this.hasIncompletePacket()) {
      this.#buffer = "";
    }
  }

  /**
   * Feeds raw bytes from stdin, handles any complete OSC 5522 packets,
   * and returns the remaining non-5522 bytes to forward to Tern's TSP session.
   */
  feed(chunk: Buffer | Uint8Array | string): Buffer {
    const rawBytes = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : Buffer.from(chunk);
    const text = rawBytes.toString("latin1");
    this.#buffer += text;

    const passParts: string[] = [];
    const prefix = "\x1b]5522;";

    while (this.#buffer.length > 0) {
      const idx = this.#buffer.indexOf(prefix);
      if (idx < 0) {
        // Check if buffer ends with a partial prefix of `\x1b]5522;`
        let hold = 0;
        for (let len = Math.min(prefix.length - 1, this.#buffer.length); len > 0; len -= 1) {
          if (prefix.startsWith(this.#buffer.slice(-len))) {
            hold = len;
            break;
          }
        }
        if (hold < this.#buffer.length) {
          passParts.push(this.#buffer.slice(0, this.#buffer.length - hold));
        }
        this.#buffer = hold > 0 ? this.#buffer.slice(-hold) : "";
        break;
      }

      if (idx > 0) {
        passParts.push(this.#buffer.slice(0, idx));
      }

      // Find ST (\x1b\\) or BEL (\x07) terminator
      const afterPrefix = idx + prefix.length;
      const stIdx = this.#buffer.indexOf("\x1b\\", afterPrefix);
      const belIdx = this.#buffer.indexOf("\x07", afterPrefix);
      let endIdx = -1;
      let termLen = 0;
      if (stIdx >= 0 && (belIdx < 0 || stIdx < belIdx)) {
        endIdx = stIdx;
        termLen = 2;
      } else if (belIdx >= 0) {
        endIdx = belIdx;
        termLen = 1;
      }

      if (endIdx < 0) {
        // Wait for more bytes (unless impossibly huge > 16 MB)
        if (this.#buffer.length - idx > 16 * 1024 * 1024) {
          this.#buffer = "";
        } else {
          this.#buffer = this.#buffer.slice(idx);
        }
        break;
      }

      const body = this.#buffer.slice(afterPrefix, endIdx);
      this.#buffer = this.#buffer.slice(endIdx + termLen);
      this.#handlePacket(body);
    }

    return Buffer.from(passParts.join(""), "latin1");
  }

  #evictStaleInFlight(): void {
    if (this.#inFlight.size === 0) return;
    const cutoff = this.#now() - this.#staleTtlMs;
    for (const [id, entry] of this.#inFlight) {
      if (entry.createdAtMs < cutoff) {
        this.#inFlight.delete(id);
      }
    }
  }

  #handlePacket(body: string): void {
    this.#evictStaleInFlight();
    const semi = body.indexOf(";");
    const metaRaw = semi >= 0 ? body.slice(0, semi) : body;
    const payload = semi >= 0 ? body.slice(semi + 1) : "";
    const params = parseParams(metaRaw);
    if (params.type !== "read") return;

    const status = params.status;
    const id = params.id;

    // 1. Unsolicited paste offer (no `id`, carries `pw`)
    if (!id) {
      if (status === "OK" && params.pw) {
        this.#pendingOfferPw = params.pw;
        this.#pendingOfferTypes = [];
        return;
      }
      if (status === "DATA" && params.pw) {
        this.#pendingOfferPw = params.pw;
        const mime = params.mime ? decodeBase64Utf8(params.mime) : "";
        if (mime === ".") {
          const types = decodeBase64Utf8(payload)
            .split(/\s+/)
            .map((t) => t.trim())
            .filter((t) => t.length > 0);
          this.#pendingOfferTypes.push(...types);
        }
        return;
      }
      if (status === "DONE") {
        const pw = params.pw ?? this.#pendingOfferPw;
        const types = this.#pendingOfferTypes;
        this.#pendingOfferPw = null;
        this.#pendingOfferTypes = [];
        if (pw && types.length > 0) {
          this.#requestBestPasteType(pw, types);
        }
      }
      return;
    }

    // 2. Response packets for one of our `id` reads
    const pending = this.#inFlight.get(id);
    if (!pending) return;

    if (status === "DATA" && payload.length > 0) {
      const decoded = Buffer.from(payload, "base64");
      if (pending.totalBytes + decoded.byteLength > this.#maxBytes) {
        this.#inFlight.delete(id);
        return;
      }
      pending.chunks.push(decoded);
      pending.totalBytes += decoded.byteLength;
      return;
    }

    if (status === "DONE") {
      this.#inFlight.delete(id);
      const bytes = new Uint8Array(Buffer.concat(pending.chunks));
      if (bytes.byteLength === 0) return;
      if (pending.kind === "image") {
        const seq = ++this.#pasteSeq;
        this.#cb.onImagePaste({
          mimeType: pending.mimeType,
          bytes,
          name: `pasted-${seq}.${mimeExtension(pending.mimeType)}`,
        });
      } else {
        this.#cb.onTextPaste(Buffer.from(bytes).toString("utf8"));
      }
      return;
    }

    if (status && status !== "OK") {
      // EPERM / ENOENT / error
      this.#inFlight.delete(id);
    }
  }

  #requestBestPasteType(pw: string, offeredTypes: readonly string[]): void {
    const lowerMap = new Map(offeredTypes.map((t) => [t.toLowerCase(), t]));

    let chosenKind: "image" | "text" | null = null;
    let chosenMime: string | null = null;

    for (const candidate of IMAGE_MIME_PRIORITY) {
      const hit = lowerMap.get(candidate);
      if (hit) {
        chosenKind = "image";
        chosenMime = hit;
        break;
      }
    }

    if (!chosenMime) {
      for (const candidate of TEXT_MIME_PRIORITY) {
        const hit = lowerMap.get(candidate);
        if (hit) {
          chosenKind = "text";
          chosenMime = hit;
          break;
        }
      }
    }

    if (!chosenKind || !chosenMime) return;

    const id = `p${++this.#readSeq}`;
    this.#inFlight.set(id, {
      id,
      kind: chosenKind,
      mimeType: chosenMime,
      chunks: [],
      totalBytes: 0,
      createdAtMs: this.#now(),
    });

    const nameB64 = Buffer.from("t3-tern", "utf8").toString("base64");
    const mimeB64 = Buffer.from(chosenMime, "utf8").toString("base64");
    this.#cb.writeOutput(`\x1b]5522;type=read:id=${id}:pw=${pw}:name=${nameB64};${mimeB64}\x1b\\`);
  }
}

/**
 * Wraps `process.stdin` with an OSC 5522 filter stream compatible with `@stencil-hq/tern`'s `TermInput`,
 * so clipboard image/text paste events never leak into the TSP key decoder.
 */
export function createOsc5522FilteredInput(callbacks: {
  readonly onImagePaste: (event: PastedImageEvent) => void;
  readonly onTextPaste: (text: string) => void;
}): {
  readonly input: TermInput;
  readonly enable: () => void;
  readonly disable: () => void;
  readonly dispose: () => void;
} {
  const stdin = process.stdin;
  const pass = new PassThrough();
  const interceptor = new Osc5522Interceptor({
    writeOutput: (chunk) => {
      if (process.stdout.isTTY) process.stdout.write(chunk);
    },
    onImagePaste: callbacks.onImagePaste,
    onTextPaste: callbacks.onTextPaste,
  });

  let prefixFlushTimer: ReturnType<typeof setTimeout> | null = null;
  let stalledPacketTimer: ReturnType<typeof setTimeout> | null = null;

  const clearTimers = () => {
    if (prefixFlushTimer !== null) {
      clearTimeout(prefixFlushTimer);
      prefixFlushTimer = null;
    }
    if (stalledPacketTimer !== null) {
      clearTimeout(stalledPacketTimer);
      stalledPacketTimer = null;
    }
  };

  const onStdinData = (chunk: Buffer | string) => {
    clearTimers();
    const rest = interceptor.feed(chunk);
    if (rest.byteLength > 0) {
      pass.write(rest);
    }
    if (interceptor.hasHeldPrefix()) {
      prefixFlushTimer = setTimeout(() => {
        prefixFlushTimer = null;
        const flushed = interceptor.flushHeldPrefix();
        if (flushed.byteLength > 0) {
          pass.write(flushed);
        }
      }, 25);
    } else if (interceptor.hasIncompletePacket()) {
      stalledPacketTimer = setTimeout(() => {
        stalledPacketTimer = null;
        interceptor.dropStalledPacket();
      }, 2_000);
    }
  };
  stdin.on("data", onStdinData);

  let enabled = false;

  const input: TermInput = {
    get isTTY() {
      return Boolean(stdin.isTTY);
    },
    get isRaw() {
      return Boolean(stdin.isRaw);
    },
    setRawMode(mode: boolean) {
      stdin.setRawMode?.(mode);
    },
    on(event: "data", listener: (chunk: Buffer | string) => void) {
      pass.on(event, listener);
    },
    off(event: "data", listener: (chunk: Buffer | string) => void) {
      pass.off(event, listener);
    },
    resume() {
      stdin.resume();
      pass.resume();
    },
    pause() {
      pass.pause();
      stdin.pause();
    },
  };

  const disable = () => {
    clearTimers();
    interceptor.disable();
    if (enabled && process.stdout.isTTY) {
      enabled = false;
      process.stdout.write(DISABLE_OSC_5522);
    }
  };

  return {
    input,
    enable() {
      if (enabled || !process.stdout.isTTY) return;
      enabled = true;
      process.stdout.write(ENABLE_OSC_5522);
    },
    disable,
    dispose() {
      disable();
      stdin.off("data", onStdinData);
      pass.end();
    },
  };
}
