export const ENABLE_OSC_5522 = "\x1b[?5522h";
export const DISABLE_OSC_5522 = "\x1b[?5522l";
export const MAX_OSC_5522_PASTE_BYTES = 16 * 1024 * 1024;

const IMAGE_MIME_PRIORITY = ["image/png", "image/webp", "image/jpeg", "image/gif"] as const;
const TEXT_MIME_PRIORITY = ["text/plain;charset=utf-8", "text/plain"] as const;
const DEFAULT_IN_FLIGHT_TTL_MS = 30_000;
const decoder = new TextDecoder();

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
 * Stateful OSC 5522 paste protocol handler consuming decoded packet bodies
 * (`{ type: "clipboard", bytes }`) delivered natively by `@stencil-hq/tern` 1.0.3+.
 */
export class Osc5522ClipboardHandler {
  readonly #cb: Osc5522Callbacks;
  readonly #maxBytes: number;
  readonly #staleTtlMs: number;
  readonly #now: () => number;
  readonly #inFlight = new Map<string, PendingRead>();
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

  /** Clears pending offer and in-flight paste reads. */
  reset(): void {
    this.#inFlight.clear();
    this.#pendingOfferPw = null;
    this.#pendingOfferTypes = [];
  }

  /**
   * Processes one OSC 5522 packet body (the bytes after `5522;` and before BEL/ST)
   * as yielded by `@stencil-hq/tern`'s `SessionInput` (`type: "clipboard"`).
   */
  handlePacket(packet: Uint8Array | string): void {
    this.#evictStaleInFlight();
    const body = typeof packet === "string" ? packet : decoder.decode(packet);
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

  #evictStaleInFlight(): void {
    if (this.#inFlight.size === 0) return;
    const cutoff = this.#now() - this.#staleTtlMs;
    for (const [id, entry] of this.#inFlight) {
      if (entry.createdAtMs < cutoff) {
        this.#inFlight.delete(id);
      }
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

export interface Osc5522ClipboardController {
  readonly enable: () => void;
  readonly disable: () => void;
  readonly handlePacket: (packet: Uint8Array) => void;
}

/**
 * Manages OSC 5522 mode toggling (`CSI ? 5522 h/l`) and processes clipboard packets
 * routed out of stdin by `@stencil-hq/tern`'s native `InputParser`.
 */
export function createOsc5522ClipboardController(callbacks: {
  readonly onImagePaste: (event: PastedImageEvent) => void;
  readonly onTextPaste: (text: string) => void;
}): Osc5522ClipboardController {
  const handler = new Osc5522ClipboardHandler({
    writeOutput: (chunk) => {
      if (process.stdout.isTTY) process.stdout.write(chunk);
    },
    onImagePaste: callbacks.onImagePaste,
    onTextPaste: callbacks.onTextPaste,
  });

  let enabled = false;

  return {
    enable() {
      if (enabled || !process.stdout.isTTY) return;
      enabled = true;
      process.stdout.write(ENABLE_OSC_5522);
    },
    disable() {
      handler.reset();
      if (enabled && process.stdout.isTTY) {
        enabled = false;
        process.stdout.write(DISABLE_OSC_5522);
      }
    },
    handlePacket(packet: Uint8Array) {
      handler.handlePacket(packet);
    },
  };
}
