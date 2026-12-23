import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";

export interface T3ServerEndpoint {
  readonly httpBaseUrl: string;
  readonly wsBaseUrl: string;
  readonly bearerToken: string;
  readonly source: "flags" | "local-runtime";
  /** True when `bearerToken` came from the local runtime RAM cache (safe to auto-reissue on 401). */
  readonly fromCache?: boolean;
}

export interface DiscoverOptions {
  readonly url?: string;
  readonly token?: string;
  readonly baseDir?: string;
  readonly label?: string;
  readonly forceRefreshToken?: boolean;
}

interface ServerRuntimeJson {
  readonly origin?: string;
  readonly host?: string;
  readonly port?: number;
  readonly pid?: number;
  readonly serverVersion?: string;
}

interface LocalTokenCacheEntry {
  readonly token: string;
  readonly pid: number | null;
  readonly expiresAtMs: number;
}

type LocalTokenCacheFile = Record<string, LocalTokenCacheEntry>;

const LOCAL_TOKEN_CACHE_TTL_MS = 11 * 60 * 60 * 1000; // 11h (1h safety margin under 12h TTL)

export function defaultLocalTokenCachePath(): string {
  const runtimeDir = process.env.XDG_RUNTIME_DIR;
  if (runtimeDir && runtimeDir.length > 0 && existsSync(runtimeDir)) {
    return join(runtimeDir, "t3-tern-local-auth.json");
  }
  if (process.platform === "win32") {
    return join(tmpdir(), "t3-tern-local-auth.json");
  }
  const cacheHome = process.env.XDG_CACHE_HOME;
  const cacheBase = cacheHome && cacheHome.length > 0 ? cacheHome : join(homedir(), ".cache");
  return join(cacheBase, "t3-tern", "local-auth.json");
}

function checkSafeCacheFile(cachePath: string): "missing" | "valid" | "unsafe" {
  let st: ReturnType<typeof lstatSync>;
  try {
    st = lstatSync(cachePath);
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === "ENOENT") return "missing";
    return "unsafe";
  }
  if (!st.isFile() || st.isSymbolicLink()) return "unsafe";
  if (typeof process.getuid === "function" && st.uid !== process.getuid()) {
    return "unsafe";
  }
  return "valid";
}

function writeCacheFileAtomically(cachePath: string, content: string): void {
  const dir = dirname(cachePath);
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    try {
      chmodSync(dir, 0o700);
    } catch {
      // Best-effort directory permission hardening
    }
  }
  const tmpPath = join(dir, `.${basename(cachePath)}.${process.pid}.${crypto.randomUUID()}.tmp`);
  try {
    writeFileSync(tmpPath, content, { encoding: "utf8", mode: 0o600, flag: "wx" });
    try {
      chmodSync(tmpPath, 0o600);
    } catch {
      // Best-effort permission hardening
    }
    renameSync(tmpPath, cachePath);
  } catch (err) {
    try {
      unlinkSync(tmpPath);
    } catch {
      // Ignore temp file cleanup errors
    }
    throw err;
  }
}

function readLocalServerRuntime(baseDir?: string): {
  readonly origin: string;
  readonly pid: number | null;
} | null {
  const root = baseDir ?? process.env.T3CODE_HOME ?? join(homedir(), ".t3");
  const runtimePath = join(root, "userdata", "server-runtime.json");
  if (!existsSync(runtimePath)) return null;
  try {
    const parsed = JSON.parse(readFileSync(runtimePath, "utf8")) as ServerRuntimeJson;
    const pid = typeof parsed.pid === "number" ? parsed.pid : null;
    if (typeof parsed.origin === "string" && parsed.origin.length > 0) {
      return { origin: parsed.origin, pid };
    }
    if (typeof parsed.port === "number") {
      const host = parsed.host && parsed.host !== "0.0.0.0" ? parsed.host : "127.0.0.1";
      return { origin: `http://${host}:${parsed.port}`, pid };
    }
    return null;
  } catch {
    return null;
  }
}

export function readCachedLocalToken(
  httpBaseUrl: string,
  expectedPid: number | null,
  cachePath = defaultLocalTokenCachePath(),
  nowMs = Date.now(),
): string | null {
  if (process.env.T3_TERN_NO_TOKEN_CACHE === "1") return null;
  if (checkSafeCacheFile(cachePath) !== "valid") return null;
  try {
    const data = JSON.parse(readFileSync(cachePath, "utf8")) as LocalTokenCacheFile;
    const entry = data[httpBaseUrl];
    if (!entry || typeof entry.token !== "string" || entry.token.length === 0) return null;
    if (typeof entry.expiresAtMs !== "number" || entry.expiresAtMs <= nowMs) return null;
    if (expectedPid !== null && entry.pid !== null && entry.pid !== expectedPid) return null;
    return entry.token;
  } catch {
    return null;
  }
}

export function writeCachedLocalToken(
  httpBaseUrl: string,
  token: string,
  pid: number | null,
  cachePath = defaultLocalTokenCachePath(),
  nowMs = Date.now(),
): void {
  if (process.env.T3_TERN_NO_TOKEN_CACHE === "1") return;
  try {
    const status = checkSafeCacheFile(cachePath);
    if (status === "unsafe") return;
    let data: LocalTokenCacheFile = {};
    if (status === "valid") {
      try {
        const parsed = JSON.parse(readFileSync(cachePath, "utf8")) as LocalTokenCacheFile;
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          data = parsed;
        }
      } catch {
        data = {};
      }
    }
    data[httpBaseUrl] = {
      token,
      pid,
      expiresAtMs: nowMs + LOCAL_TOKEN_CACHE_TTL_MS,
    };
    writeCacheFileAtomically(cachePath, `${JSON.stringify(data)}\n`);
  } catch {
    // Cache is strictly best-effort
  }
}

export function invalidateCachedLocalToken(
  httpBaseUrl: string,
  cachePath = defaultLocalTokenCachePath(),
): void {
  if (checkSafeCacheFile(cachePath) !== "valid") return;
  try {
    const parsed = JSON.parse(readFileSync(cachePath, "utf8")) as LocalTokenCacheFile;
    if (parsed && typeof parsed === "object" && httpBaseUrl in parsed) {
      delete parsed[httpBaseUrl];
      if (Object.keys(parsed).length === 0) {
        unlinkSync(cachePath);
      } else {
        writeCacheFileAtomically(cachePath, `${JSON.stringify(parsed)}\n`);
      }
    }
  } catch {
    // Ignore cache cleanup errors
  }
}

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

export function toHttpAndWsBaseUrls(rawUrl: string): {
  readonly httpBaseUrl: string;
  readonly wsBaseUrl: string;
} {
  const normalized = rawUrl.includes("://") ? rawUrl : `http://${rawUrl}`;
  const url = new URL(normalized);
  if (url.protocol === "ws:" || url.protocol === "wss:") {
    const httpProtocol = url.protocol === "wss:" ? "https:" : "http:";
    const httpUrl = new URL(url.toString());
    httpUrl.protocol = httpProtocol;
    httpUrl.pathname = "/";
    httpUrl.search = "";
    httpUrl.hash = "";
    const wsUrl = new URL(url.toString());
    wsUrl.pathname = "/";
    wsUrl.search = "";
    wsUrl.hash = "";
    return {
      httpBaseUrl: httpUrl.toString().replace(/\/$/, ""),
      wsBaseUrl: wsUrl.toString().replace(/\/$/, ""),
    };
  }
  url.pathname = "/";
  url.search = "";
  url.hash = "";
  const httpBaseUrl = url.toString().replace(/\/$/, "");
  const wsUrl = new URL(url.toString());
  wsUrl.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  const wsBaseUrl = wsUrl.toString().replace(/\/$/, "");
  return { httpBaseUrl, wsBaseUrl };
}

export function isLoopbackUrl(httpBaseUrl: string): boolean {
  try {
    const url = new URL(httpBaseUrl);
    return LOOPBACK_HOSTS.has(url.hostname.toLowerCase());
  } catch {
    return false;
  }
}

export function readLocalServerOrigin(baseDir?: string): string | null {
  return readLocalServerRuntime(baseDir)?.origin ?? null;
}

export async function issueLocalBearerToken(options?: {
  readonly baseDir?: string;
  readonly label?: string;
  readonly ttl?: string;
}): Promise<string> {
  const args = [
    "t3",
    "auth",
    "session",
    "issue",
    "--token-only",
    "--label",
    options?.label ?? "t3-tern",
    "--ttl",
    options?.ttl ?? "12h",
  ];
  if (options?.baseDir) {
    args.push("--base-dir", options.baseDir);
  }
  const proc = Bun.spawn(args, {
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  const token = stdout.trim();
  if (exitCode !== 0 || token.length === 0) {
    throw new Error(
      `Failed to issue local T3 session token via \`t3 auth session issue\` (exit ${exitCode}): ${stderr.trim() || "empty token"}`,
    );
  }
  return token;
}

export async function discoverT3Server(options: DiscoverOptions = {}): Promise<T3ServerEndpoint> {
  const explicitUrl = options.url ?? process.env.T3_URL;
  const localRuntime = explicitUrl ? null : readLocalServerRuntime(options.baseDir);
  const discoveredOrigin = explicitUrl ?? localRuntime?.origin ?? null;
  if (!discoveredOrigin) {
    throw new Error(
      "Could not find a running local T3 Code server (~/.t3/userdata/server-runtime.json). Start T3 Code or pass --url <http://host:port>.",
    );
  }

  const { httpBaseUrl, wsBaseUrl } = toHttpAndWsBaseUrls(discoveredOrigin);
  const explicitToken = options.token ?? process.env.T3_TOKEN;
  if (explicitToken) {
    return {
      httpBaseUrl,
      wsBaseUrl,
      bearerToken: explicitToken,
      source: explicitUrl ? "flags" : "local-runtime",
    };
  }

  if (!isLoopbackUrl(httpBaseUrl)) {
    throw new Error(
      `Connecting to remote T3 server ${httpBaseUrl} requires a bearer token. Pass --token <token> or set T3_TOKEN.`,
    );
  }

  const expectedPid = localRuntime?.pid ?? null;
  if (!options.forceRefreshToken) {
    const cached = readCachedLocalToken(httpBaseUrl, expectedPid);
    if (cached) {
      return {
        httpBaseUrl,
        wsBaseUrl,
        bearerToken: cached,
        source: explicitUrl ? "flags" : "local-runtime",
        fromCache: true,
      };
    }
  }

  const bearerToken = await issueLocalBearerToken({
    baseDir: options.baseDir,
    label: options.label ?? "t3-tern",
  });
  writeCachedLocalToken(httpBaseUrl, bearerToken, expectedPid);

  return {
    httpBaseUrl,
    wsBaseUrl,
    bearerToken,
    source: explicitUrl ? "flags" : "local-runtime",
  };
}
