import type { Socket } from "bun";

const enc = new TextEncoder();
const dec = new TextDecoder();

export function parseDbusUnixSocketPath(address: string | undefined): string | null {
  if (!address) return null;
  for (const part of address.split(";")) {
    const trimmed = part.trim();
    if (!trimmed.startsWith("unix:")) continue;
    for (const kv of trimmed.slice(5).split(",")) {
      const eq = kv.indexOf("=");
      if (eq < 0) continue;
      const key = kv.slice(0, eq).trim();
      const val = kv.slice(eq + 1).trim();
      if (key === "path" && val.length > 0) {
        try {
          return decodeURIComponent(val);
        } catch {
          continue;
        }
      }
    }
  }
  return null;
}

export class DbusWriter {
  #chunks: Uint8Array[] = [];
  #length = 0;

  get length(): number {
    return this.#length;
  }

  align(boundary: number): void {
    const rem = this.#length % boundary;
    if (rem !== 0) this.writeRaw(new Uint8Array(boundary - rem));
  }

  writeRaw(bytes: Uint8Array): void {
    if (bytes.byteLength === 0) return;
    this.#chunks.push(bytes);
    this.#length += bytes.byteLength;
  }

  writeByte(value: number): void {
    this.writeRaw(new Uint8Array([value & 0xff]));
  }

  writeUint32(value: number): void {
    this.align(4);
    const buf = new Uint8Array(4);
    new DataView(buf.buffer).setUint32(0, value >>> 0, true);
    this.writeRaw(buf);
  }

  writeBoolean(value: boolean): void {
    this.writeUint32(value ? 1 : 0);
  }

  writeString(value: string): void {
    const encoded = enc.encode(value);
    this.writeUint32(encoded.byteLength);
    this.writeRaw(encoded);
    this.writeByte(0);
  }

  writeObjectPath(value: string): void {
    this.writeString(value);
  }

  writeSignature(value: string): void {
    const encoded = enc.encode(value);
    this.writeByte(encoded.byteLength);
    this.writeRaw(encoded);
    this.writeByte(0);
  }

  writeByteArray(bytes: Uint8Array): void {
    this.writeUint32(bytes.byteLength);
    this.writeRaw(bytes);
  }

  writeArray(elemAlign: number, writeElems: (sub: DbusWriter) => void): void {
    const sub = new DbusWriter();
    writeElems(sub);
    const payload = sub.toUint8Array();
    this.writeUint32(payload.byteLength);
    this.align(elemAlign);
    this.writeRaw(payload);
  }

  writeStruct(writeFields: (w: DbusWriter) => void): void {
    this.align(8);
    writeFields(this);
  }

  writeVariant(sig: string, writeValue: (w: DbusWriter) => void): void {
    this.writeSignature(sig);
    writeValue(this);
  }

  writeStringDict(entries: Readonly<Record<string, string>>): void {
    this.writeArray(8, (sub) => {
      for (const [k, v] of Object.entries(entries)) {
        sub.writeStruct((s) => {
          s.writeString(k);
          s.writeString(v);
        });
      }
    });
  }

  writeDictStringVariant(
    entries: readonly {
      readonly key: string;
      readonly sig: string;
      readonly write: (w: DbusWriter) => void;
    }[],
  ): void {
    this.writeArray(8, (sub) => {
      for (const entry of entries) {
        sub.writeStruct((s) => {
          s.writeString(entry.key);
          s.writeVariant(entry.sig, entry.write);
        });
      }
    });
  }

  toUint8Array(): Uint8Array {
    const out = new Uint8Array(this.#length);
    let offset = 0;
    for (const chunk of this.#chunks) {
      out.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return out;
  }
}

export interface DbusMethodCallSpec {
  readonly serial: number;
  readonly destination: string;
  readonly path: string;
  readonly iface: string;
  readonly member: string;
  readonly signature?: string;
  readonly body?: Uint8Array;
}

export function encodeDbusMethodCall(spec: DbusMethodCallSpec): Uint8Array {
  const body = spec.body ?? new Uint8Array(0);
  const msg = new DbusWriter();
  msg.writeByte(0x6c); // 'l' little-endian
  msg.writeByte(1); // METHOD_CALL
  msg.writeByte(0); // flags
  msg.writeByte(1); // protocol version
  msg.writeUint32(body.byteLength);
  msg.writeUint32(spec.serial);
  msg.writeArray(8, (fields) => {
    const pushField = (code: number, sig: string, write: (w: DbusWriter) => void) => {
      fields.writeStruct((s) => {
        s.writeByte(code);
        s.writeVariant(sig, write);
      });
    };
    pushField(1, "o", (w) => w.writeObjectPath(spec.path));
    pushField(2, "s", (w) => w.writeString(spec.iface));
    pushField(3, "s", (w) => w.writeString(spec.member));
    pushField(6, "s", (w) => w.writeString(spec.destination));
    if (spec.signature && spec.signature.length > 0) {
      pushField(8, "g", (w) => w.writeSignature(spec.signature!));
    }
  });
  msg.align(8);
  msg.writeRaw(body);
  return msg.toUint8Array();
}

export class DbusReader {
  #buf: Uint8Array;
  #view: DataView;
  #le: boolean;
  #pos = 0;

  constructor(buf: Uint8Array, littleEndian = true, startPos = 0) {
    this.#buf = buf;
    this.#view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    this.#le = littleEndian;
    this.#pos = startPos;
  }

  get pos(): number {
    return this.#pos;
  }

  align(boundary: number): void {
    const rem = this.#pos % boundary;
    if (rem !== 0) this.#pos += boundary - rem;
  }

  readByte(): number {
    return this.#buf[this.#pos++] ?? 0;
  }

  readUint16(): number {
    this.align(2);
    const v = this.#view.getUint16(this.#pos, this.#le);
    this.#pos += 2;
    return v;
  }

  readInt16(): number {
    this.align(2);
    const v = this.#view.getInt16(this.#pos, this.#le);
    this.#pos += 2;
    return v;
  }

  readUint32(): number {
    this.align(4);
    const v = this.#view.getUint32(this.#pos, this.#le);
    this.#pos += 4;
    return v;
  }

  readInt32(): number {
    this.align(4);
    const v = this.#view.getInt32(this.#pos, this.#le);
    this.#pos += 4;
    return v;
  }

  readUint64(): bigint {
    this.align(8);
    const v = this.#view.getBigUint64(this.#pos, this.#le);
    this.#pos += 8;
    return v;
  }

  readFloat64(): number {
    this.align(8);
    const v = this.#view.getFloat64(this.#pos, this.#le);
    this.#pos += 8;
    return v;
  }

  readString(): string {
    const len = this.readUint32();
    const s = dec.decode(this.#buf.subarray(this.#pos, this.#pos + len));
    this.#pos += len + 1;
    return s;
  }

  readSignature(): string {
    const len = this.readByte();
    const s = dec.decode(this.#buf.subarray(this.#pos, this.#pos + len));
    this.#pos += len + 1;
    return s;
  }

  readByteArray(): Uint8Array {
    const len = this.readUint32();
    const slice = this.#buf.slice(this.#pos, this.#pos + len);
    this.#pos += len;
    return slice;
  }

  readStringArray(): string[] {
    const byteLen = this.readUint32();
    this.align(4);
    const end = this.#pos + byteLen;
    if (end > this.#buf.byteLength) {
      throw new Error(
        `D-Bus string array exceeds buffer bounds (${end} > ${this.#buf.byteLength})`,
      );
    }
    const out: string[] = [];
    while (this.#pos < end) {
      const before = this.#pos;
      out.push(this.readString());
      if (this.#pos <= before) {
        throw new Error("Non-advancing D-Bus string array loop");
      }
    }
    return out;
  }

  readValue(sig: string): unknown {
    return this.#readSingle(sig, 0).value;
  }

  #alignmentFor(sig: string, idx: number): number {
    const ch = sig[idx];
    if (ch === "y" || ch === "g" || ch === "v") return 1;
    if (ch === "n" || ch === "q") return 2;
    if (ch === "x" || ch === "t" || ch === "d" || ch === "(" || ch === "{") return 8;
    return 4;
  }

  #endOfSingleType(sig: string, idx: number): number {
    if (idx >= sig.length) {
      throw new Error(`Unexpected end of D-Bus signature "${sig}"`);
    }
    const ch = sig[idx];
    if (ch === "a") return this.#endOfSingleType(sig, idx + 1);
    if (ch === "(" || ch === "{") {
      const close = ch === "(" ? ")" : "}";
      let cur = idx + 1;
      while (cur < sig.length && sig[cur] !== close) {
        cur = this.#endOfSingleType(sig, cur);
      }
      if (cur >= sig.length || sig[cur] !== close) {
        throw new Error(`Unterminated D-Bus container in signature "${sig}"`);
      }
      return cur + 1;
    }
    return idx + 1;
  }

  #readSingle(sig: string, idx: number): { readonly value: unknown; readonly nextIdx: number } {
    switch (sig[idx]) {
      case "y":
        return { value: this.readByte(), nextIdx: idx + 1 };
      case "b":
        return { value: this.readUint32() !== 0, nextIdx: idx + 1 };
      case "n":
        return { value: this.readInt16(), nextIdx: idx + 1 };
      case "q":
        return { value: this.readUint16(), nextIdx: idx + 1 };
      case "i":
        return { value: this.readInt32(), nextIdx: idx + 1 };
      case "u":
      case "h":
        return { value: this.readUint32(), nextIdx: idx + 1 };
      case "x":
      case "t":
        return { value: this.readUint64(), nextIdx: idx + 1 };
      case "d":
        return { value: this.readFloat64(), nextIdx: idx + 1 };
      case "s":
      case "o":
        return { value: this.readString(), nextIdx: idx + 1 };
      case "g":
        return { value: this.readSignature(), nextIdx: idx + 1 };
      case "v": {
        const innerSig = this.readSignature();
        return { value: this.readValue(innerSig), nextIdx: idx + 1 };
      }
      case "a": {
        const elemStart = idx + 1;
        const elemEnd = this.#endOfSingleType(sig, elemStart);
        const elemSig = sig.slice(elemStart, elemEnd);
        const byteLen = this.readUint32();
        this.align(this.#alignmentFor(sig, elemStart));
        const endPos = this.#pos + byteLen;
        if (endPos > this.#buf.byteLength) {
          throw new Error(
            `D-Bus array exceeds buffer bounds (${endPos} > ${this.#buf.byteLength})`,
          );
        }
        if (elemSig.startsWith("{")) {
          const obj: Record<string, unknown> = {};
          const keyEnd = this.#endOfSingleType(elemSig, 1);
          const keySig = elemSig.slice(1, keyEnd);
          const valSig = elemSig.slice(keyEnd, elemSig.length - 1);
          while (this.#pos < endPos) {
            const before = this.#pos;
            this.align(8);
            obj[String(this.readValue(keySig))] = this.readValue(valSig);
            if (this.#pos <= before) {
              throw new Error(`Non-advancing D-Bus dict array loop for signature "${elemSig}"`);
            }
          }
          return { value: obj, nextIdx: elemEnd };
        }
        if (elemSig === "y") {
          const bytes = this.#buf.slice(this.#pos, endPos);
          this.#pos = endPos;
          return { value: bytes, nextIdx: elemEnd };
        }
        const arr: unknown[] = [];
        while (this.#pos < endPos) {
          const before = this.#pos;
          arr.push(this.readValue(elemSig));
          if (this.#pos <= before) {
            throw new Error(`Non-advancing D-Bus array loop for signature "${elemSig}"`);
          }
        }
        return { value: arr, nextIdx: elemEnd };
      }
      case "(": {
        this.align(8);
        const items: unknown[] = [];
        let cur = idx + 1;
        while (cur < sig.length && sig[cur] !== ")") {
          const res = this.#readSingle(sig, cur);
          items.push(res.value);
          cur = res.nextIdx;
        }
        if (cur >= sig.length || sig[cur] !== ")") {
          throw new Error(`Unterminated D-Bus struct in signature "${sig}"`);
        }
        return { value: items, nextIdx: cur + 1 };
      }
      default:
        throw new Error(`Unknown D-Bus signature character "${sig[idx] ?? ""}" in "${sig}"`);
    }
  }
}

export interface DecodedDbusMessage {
  readonly type: number;
  readonly serial: number;
  readonly replySerial?: number;
  readonly path?: string;
  readonly iface?: string;
  readonly member?: string;
  readonly errorName?: string;
  readonly signature?: string;
  readonly littleEndian: boolean;
  readonly body: Uint8Array;
  readonly bytesConsumed: number;
}

const MAX_DBUS_MESSAGE_BYTES = 128 * 1024 * 1024;

export function tryDecodeDbusMessage(buf: Uint8Array): DecodedDbusMessage | null {
  if (buf.byteLength < 16) return null;
  const endian = buf[0];
  if (endian !== 0x6c && endian !== 0x42) {
    throw new Error(`Invalid D-Bus endianness byte: 0x${(endian ?? 0).toString(16)}`);
  }
  const littleEndian = endian === 0x6c;
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const type = buf[1]!;
  const bodyLen = view.getUint32(4, littleEndian);
  const serial = view.getUint32(8, littleEndian);
  const fieldsLen = view.getUint32(12, littleEndian);
  const headerLen = Math.ceil((16 + fieldsLen) / 8) * 8;
  const totalLen = headerLen + bodyLen;
  if (totalLen > MAX_DBUS_MESSAGE_BYTES) {
    throw new Error(`D-Bus message exceeds max size (${totalLen} > ${MAX_DBUS_MESSAGE_BYTES})`);
  }
  if (buf.byteLength < totalLen) return null;

  const reader = new DbusReader(buf.subarray(0, headerLen), littleEndian, 16);
  const fieldsEnd = 16 + fieldsLen;
  let path: string | undefined;
  let iface: string | undefined;
  let member: string | undefined;
  let errorName: string | undefined;
  let replySerial: number | undefined;
  let signature: string | undefined;

  while (reader.pos < fieldsEnd) {
    reader.align(8);
    if (reader.pos >= fieldsEnd) break;
    const code = reader.readByte();
    const valSig = reader.readSignature();
    const val = reader.readValue(valSig);
    if (code === 1) path = String(val);
    else if (code === 2) iface = String(val);
    else if (code === 3) member = String(val);
    else if (code === 4) errorName = String(val);
    else if (code === 5) replySerial = Number(val);
    else if (code === 8) signature = String(val);
  }

  return {
    type,
    serial,
    replySerial,
    path,
    iface,
    member,
    errorName,
    signature,
    littleEndian,
    body: buf.slice(headerLen, totalLen),
    bytesConsumed: totalLen,
  };
}

export class DbusSessionConnection {
  readonly #sock: Socket<undefined>;
  readonly #onSignal?: (msg: DecodedDbusMessage) => void;
  readonly #onClose?: () => void;
  #serial = 0;
  #buf = new Uint8Array(0);
  #authed = false;
  #uniqueName = "";
  #pendingAuth: { resolve: () => void; reject: (err: Error) => void } | null = null;
  #pendingReplies = new Map<
    number,
    { resolve: (msg: DecodedDbusMessage) => void; reject: (err: Error) => void }
  >();

  private constructor(
    sock: Socket<undefined>,
    options?: {
      readonly onSignal?: (msg: DecodedDbusMessage) => void;
      readonly onClose?: () => void;
    },
  ) {
    this.#sock = sock;
    this.#onSignal = options?.onSignal;
    this.#onClose = options?.onClose;
  }

  get uniqueName(): string {
    return this.#uniqueName;
  }

  static async connect(
    socketPath: string,
    options: {
      readonly timeoutMs?: number;
      readonly onSignal?: (msg: DecodedDbusMessage) => void;
      readonly onClose?: () => void;
    } = {},
  ): Promise<DbusSessionConnection> {
    const timeoutMs = options.timeoutMs ?? 4_000;
    return await new Promise<DbusSessionConnection>((resolve, reject) => {
      let settled = false;
      let conn: DbusSessionConnection | null = null;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        conn?.close();
        reject(new Error("Timed out connecting to D-Bus session bus"));
      }, timeoutMs);

      void Bun.connect({
        unix: socketPath,
        socket: {
          open(sock) {
            if (settled) {
              try {
                sock.end();
              } catch {
                // ignore
              }
              return;
            }
            conn = new DbusSessionConnection(sock, options);
            const uidHex = Buffer.from(
              String(typeof process.getuid === "function" ? process.getuid() : 1000),
              "ascii",
            ).toString("hex");
            conn.#pendingAuth = {
              resolve: () => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                resolve(conn!);
              },
              reject: (err) => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                conn?.close();
                reject(err);
              },
            };
            sock.write(`\0AUTH EXTERNAL ${uidHex}\r\n`);
          },
          data(_sock, chunk) {
            if (conn) conn.#onData(new Uint8Array(chunk));
          },
          error(_sock, err) {
            if (!settled) {
              settled = true;
              clearTimeout(timer);
              reject(err);
            }
            if (conn) conn.#failAll(err);
          },
          close() {
            if (!settled) {
              settled = true;
              clearTimeout(timer);
              reject(new Error("D-Bus socket closed during handshake"));
            }
            if (conn) {
              conn.#failAll(new Error("D-Bus socket closed"));
              conn.#onClose?.();
            }
          },
        },
      }).catch((err) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(err);
        }
      });
    });
  }

  #failAll(err: Error): void {
    this.#pendingAuth?.reject(err);
    this.#pendingAuth = null;
    for (const waiter of this.#pendingReplies.values()) waiter.reject(err);
    this.#pendingReplies.clear();
  }

  #onData(chunk: Uint8Array): void {
    const merged = new Uint8Array(this.#buf.byteLength + chunk.byteLength);
    merged.set(this.#buf, 0);
    merged.set(chunk, this.#buf.byteLength);
    this.#buf = merged;

    if (!this.#authed) {
      const nl = this.#buf.indexOf(0x0a);
      if (nl < 0) return;
      const line = dec.decode(this.#buf.subarray(0, nl)).trim();
      this.#buf = this.#buf.slice(nl + 1);
      const waiter = this.#pendingAuth;
      this.#pendingAuth = null;
      if (line.startsWith("OK ")) {
        this.#authed = true;
        this.#sock.write("BEGIN\r\n");
        void this.call({
          destination: "org.freedesktop.DBus",
          path: "/org/freedesktop/DBus",
          iface: "org.freedesktop.DBus",
          member: "Hello",
        })
          .then((reply) => {
            if (reply.body.byteLength >= 4) {
              this.#uniqueName = new DbusReader(reply.body, reply.littleEndian, 0).readString();
            }
            waiter?.resolve();
          })
          .catch((e) => waiter?.reject(e instanceof Error ? e : new Error(String(e))));
      } else {
        waiter?.reject(new Error(`D-Bus SASL auth failed: ${line}`));
      }
      if (this.#buf.byteLength < 16) return;
    }

    while (this.#buf.byteLength >= 16) {
      let parsed: DecodedDbusMessage | null;
      try {
        parsed = tryDecodeDbusMessage(this.#buf);
      } catch (err) {
        const decodeErr = err instanceof Error ? err : new Error(String(err));
        this.#failAll(decodeErr);
        this.close();
        return;
      }
      if (!parsed) break;
      this.#buf = this.#buf.slice(parsed.bytesConsumed);
      if (parsed.type === 2 || parsed.type === 3) {
        const waiter =
          parsed.replySerial !== undefined
            ? this.#pendingReplies.get(parsed.replySerial)
            : undefined;
        if (waiter && parsed.replySerial !== undefined) {
          this.#pendingReplies.delete(parsed.replySerial);
          if (parsed.type === 3) {
            let errMsg = parsed.errorName || "D-Bus error";
            try {
              if (parsed.body.byteLength >= 4) {
                errMsg = `${errMsg}: ${new DbusReader(parsed.body, parsed.littleEndian, 0).readString()}`;
              }
            } catch {
              // ignore
            }
            waiter.reject(new Error(errMsg));
          } else {
            waiter.resolve(parsed);
          }
        }
      } else if (parsed.type === 4) {
        this.#onSignal?.(parsed);
      }
    }
  }

  async call(
    input: Omit<DbusMethodCallSpec, "serial"> & { readonly timeoutMs?: number },
  ): Promise<DecodedDbusMessage> {
    const serial = ++this.#serial;
    const packet = encodeDbusMethodCall({ serial, ...input });
    return await new Promise<DecodedDbusMessage>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pendingReplies.delete(serial);
        reject(new Error(`D-Bus call ${input.member} timed out`));
      }, input.timeoutMs ?? 4_000);
      this.#pendingReplies.set(serial, {
        resolve: (msg) => {
          clearTimeout(timer);
          resolve(msg);
        },
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        },
      });
      this.#sock.write(packet);
    });
  }

  close(): void {
    try {
      this.#sock.end();
    } catch {
      // ignore
    }
  }
}
