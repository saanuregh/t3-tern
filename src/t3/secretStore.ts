import { existsSync } from "node:fs";

import {
  DbusReader,
  DbusSessionConnection,
  DbusWriter,
  encodeDbusMethodCall,
  parseDbusUnixSocketPath,
} from "./dbus.ts";

export type SecretStoreBackend = "keychain" | "dbus-secret-service" | "none";

export interface SecretStore {
  readonly backend: SecretStoreBackend;
  get(service: string, name: string): Promise<string | null>;
  set(service: string, name: string, value: string, label?: string): Promise<void>;
  delete(service: string, name: string): Promise<boolean>;
}

const enc = new TextEncoder();
const dec = new TextDecoder();

export const buildDbusSecretCall = encodeDbusMethodCall;

export function parseDbusSessionSocketPath(
  address = process.env.DBUS_SESSION_BUS_ADDRESS,
): string | null {
  const fromEnv = parseDbusUnixSocketPath(address);
  if (fromEnv) return fromEnv;
  const xdg = process.env.XDG_RUNTIME_DIR;
  if (xdg) {
    const candidate = `${xdg}/bus`;
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

export function decodeGetSecretsResponse(
  body: Uint8Array,
  littleEndian = true,
): Map<string, string> {
  const out = new Map<string, string>();
  const r = new DbusReader(body, littleEndian, 0);
  const dictLen = r.readUint32();
  r.align(8);
  const end = r.pos + dictLen;
  while (r.pos < end) {
    r.align(8);
    const itemPath = r.readString();
    // struct (o session, ay params, ay value, s content_type)
    r.align(8);
    r.readString(); // session
    r.readByteArray(); // params
    const secretBytes = r.readByteArray();
    r.readString(); // content_type
    out.set(itemPath, dec.decode(secretBytes));
  }
  return out;
}

const SECRET_SERVICE_DEST = "org.freedesktop.secrets";
const SECRET_SERVICE_PATH = "/org/freedesktop/secrets";
const SECRET_DEFAULT_COLLECTION = "/org/freedesktop/secrets/aliases/default";

async function withSecretServiceSession<T>(
  socketPath: string,
  fn: (conn: DbusSessionConnection, sessionPath: string) => Promise<T>,
): Promise<T> {
  const conn = await DbusSessionConnection.connect(socketPath);
  let sessionPath = "";
  try {
    const openBody = new DbusWriter();
    openBody.writeString("plain");
    openBody.writeVariant("s", (w) => w.writeString(""));
    const openReply = await conn.call({
      destination: SECRET_SERVICE_DEST,
      path: SECRET_SERVICE_PATH,
      iface: "org.freedesktop.Secret.Service",
      member: "OpenSession",
      signature: "sv",
      body: openBody.toUint8Array(),
    });
    const openReader = new DbusReader(openReply.body, openReply.littleEndian, 0);
    openReader.readValue("v");
    sessionPath = openReader.readString();

    return await fn(conn, sessionPath);
  } finally {
    if (sessionPath) {
      await conn
        .call({
          destination: SECRET_SERVICE_DEST,
          path: sessionPath,
          iface: "org.freedesktop.Secret.Session",
          member: "Close",
          timeoutMs: 1_000,
        })
        .catch(() => {});
    }
    conn.close();
  }
}

async function searchSecretItems(
  conn: DbusSessionConnection,
  service: string,
  name: string,
): Promise<{ readonly unlocked: string[]; readonly locked: string[] }> {
  const body = new DbusWriter();
  body.writeStringDict({ service, account: name });
  const reply = await conn.call({
    destination: SECRET_SERVICE_DEST,
    path: SECRET_SERVICE_PATH,
    iface: "org.freedesktop.Secret.Service",
    member: "SearchItems",
    signature: "a{ss}",
    body: body.toUint8Array(),
  });
  const r = new DbusReader(reply.body, reply.littleEndian, 0);
  return { unlocked: r.readStringArray(), locked: r.readStringArray() };
}

export function createDbusSecretStore(socketPath: string): SecretStore {
  return {
    backend: "dbus-secret-service",

    async get(service: string, name: string): Promise<string | null> {
      return await withSecretServiceSession(socketPath, async (conn, sessionPath) => {
        const { unlocked } = await searchSecretItems(conn, service, name);
        const target = unlocked[0];
        if (!target) return null;

        const body = new DbusWriter();
        body.writeArray(4, (a) => a.writeObjectPath(target));
        body.writeObjectPath(sessionPath);
        const reply = await conn.call({
          destination: SECRET_SERVICE_DEST,
          path: SECRET_SERVICE_PATH,
          iface: "org.freedesktop.Secret.Service",
          member: "GetSecrets",
          signature: "aoo",
          body: body.toUint8Array(),
        });
        return decodeGetSecretsResponse(reply.body, reply.littleEndian).get(target) ?? null;
      });
    },

    async set(service: string, name: string, value: string, label?: string): Promise<void> {
      await withSecretServiceSession(socketPath, async (conn, sessionPath) => {
        const body = new DbusWriter();
        body.writeDictStringVariant([
          {
            key: "org.freedesktop.Secret.Item.Label",
            sig: "s",
            write: (w) => w.writeString(label ?? `${service} (${name})`),
          },
          {
            key: "org.freedesktop.Secret.Item.Attributes",
            sig: "a{ss}",
            write: (w) => w.writeStringDict({ service, account: name }),
          },
        ]);
        body.writeStruct((s) => {
          s.writeObjectPath(sessionPath);
          s.writeByteArray(new Uint8Array(0));
          s.writeByteArray(enc.encode(value));
          s.writeString("text/plain");
        });
        body.writeBoolean(true);

        const reply = await conn.call({
          destination: SECRET_SERVICE_DEST,
          path: SECRET_DEFAULT_COLLECTION,
          iface: "org.freedesktop.Secret.Collection",
          member: "CreateItem",
          signature: "a{sv}(oayays)b",
          body: body.toUint8Array(),
        });
        const r = new DbusReader(reply.body, reply.littleEndian, 0);
        const itemPath = r.readString();
        const promptPath = r.readString();
        if (!itemPath || itemPath === "/" || promptPath !== "/") {
          throw new Error(
            `D-Bus Secret Service CreateItem requires interactive unlock/prompt (item=${itemPath}, prompt=${promptPath})`,
          );
        }
      });
    },

    async delete(service: string, name: string): Promise<boolean> {
      return await withSecretServiceSession(socketPath, async (conn) => {
        const { unlocked } = await searchSecretItems(conn, service, name);
        if (unlocked.length === 0) return false;
        for (const itemPath of unlocked) {
          const reply = await conn.call({
            destination: SECRET_SERVICE_DEST,
            path: itemPath,
            iface: "org.freedesktop.Secret.Item",
            member: "Delete",
          });
          if (reply.body.byteLength >= 4) {
            const promptPath = new DbusReader(reply.body, reply.littleEndian, 0).readString();
            if (promptPath !== "/") {
              throw new Error(
                `D-Bus Secret Service Item.Delete requires interactive unlock/prompt (prompt=${promptPath})`,
              );
            }
          }
        }
        return true;
      });
    },
  };
}

// ---------------------------------------------------------------------------
// Bun.secrets native adapter (macOS Keychain, Windows Credential Manager, Linux libsecret)
// ---------------------------------------------------------------------------

interface BunSecretsApi {
  get(opts: { readonly service: string; readonly name: string }): Promise<string | null>;
  set(opts: {
    readonly service: string;
    readonly name: string;
    readonly value: string;
  }): Promise<void>;
  delete(opts: { readonly service: string; readonly name: string }): Promise<boolean>;
}

function getBunSecretsApi(): BunSecretsApi | null {
  const api = (Bun as unknown as { readonly secrets?: BunSecretsApi }).secrets;
  return api &&
    typeof api.get === "function" &&
    typeof api.set === "function" &&
    typeof api.delete === "function"
    ? api
    : null;
}

export const NOOP_SECRET_STORE: SecretStore = {
  backend: "none",
  async get() {
    return null;
  },
  async set() {
    throw new Error("No OS secret store available");
  },
  async delete() {
    return false;
  },
};

let cachedStorePromise: Promise<SecretStore> | null = null;

/**
 * Probes for the best available OS secret store (cached per process):
 *  1. `Bun.secrets` (macOS Keychain, Windows Credential Manager, Linux libsecret)
 *  2. Zero-dep Linux D-Bus `org.freedesktop.secrets` (KeePassXC, GNOME Keyring, KWallet, oo7)
 *  3. `NOOP_SECRET_STORE` (caller falls back gracefully to `0600` file)
 */
export async function getDefaultSecretStore(options?: {
  readonly disableKeyring?: boolean;
}): Promise<SecretStore> {
  if (options?.disableKeyring || process.env.T3_TERN_NO_KEYRING === "1") {
    return NOOP_SECRET_STORE;
  }
  if (!cachedStorePromise) {
    cachedStorePromise = (async (): Promise<SecretStore> => {
      const bunApi = getBunSecretsApi();
      if (bunApi) {
        try {
          await bunApi.get({ service: "t3-tern", name: "__probe__" });
          return {
            backend: "keychain",
            get: (service, name) => bunApi.get({ service, name }),
            set: (service, name, value) => bunApi.set({ service, name, value }),
            delete: (service, name) => bunApi.delete({ service, name }),
          };
        } catch {
          // Fall through (e.g. libsecret-1.so missing on NixOS)
        }
      }

      if (process.platform === "linux") {
        const socketPath = parseDbusSessionSocketPath(process.env.DBUS_SESSION_BUS_ADDRESS);
        if (socketPath) {
          try {
            const dbusStore = createDbusSecretStore(socketPath);
            await dbusStore.get("t3-tern", "__probe__");
            return dbusStore;
          } catch {
            // No active/unlocked Secret Service on D-Bus
          }
        }
      }

      return NOOP_SECRET_STORE;
    })().catch((err) => {
      cachedStorePromise = null;
      throw err;
    });
  }
  return await cachedStorePromise;
}
