import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import type { T3Backend } from "./backend.ts";
import type {
  AuthClientPresentationMetadata,
  ExecutionEnvironmentDescriptor,
} from "./contracts.ts";
import {
  bootstrapBearerSession,
  fetchAuthSessionState,
  fetchEnvironmentDescriptor,
} from "./rpcClient.ts";

import {
  discoverT3Server,
  isLoopbackUrl,
  readLocalServerOrigin,
  toHttpAndWsBaseUrls,
  type T3ServerEndpoint,
} from "./discover.ts";
import { getDefaultSecretStore, type SecretStore } from "./secretStore.ts";

export type TokenStorageKind = "keychain" | "dbus-secret-service" | "file";

export const SECRET_SERVICE_NAME = "t3-tern";

export function secretAccountName(envId: string): string {
  return `env:${envId}`;
}

export interface SavedEnvironmentEntry {
  readonly id: string;
  readonly label: string;
  readonly httpBaseUrl: string;
  readonly wsBaseUrl: string;
  /**
   * Only persisted on disk when no OS secret store is available (`tokenStorage === "file"`),
   * or in legacy configs prior to automatic migration.
   */
  readonly bearerToken?: string;
  readonly tokenStorage?: TokenStorageKind;
  readonly sshHost?: string;
  readonly source: "manual" | "peer-link";
  readonly syncedFromEnvironmentId?: string;
  readonly enabled: boolean;
  readonly addedAt: string;
}

export interface PairedEnvironmentResult {
  readonly entry: SavedEnvironmentEntry;
  readonly bearerToken: string;
}

interface SavedEnvironmentsFile {
  readonly version: 1;
  readonly environments: readonly SavedEnvironmentEntry[];
}

export interface ResolvedEnvironmentTarget {
  readonly id: string;
  readonly label: string;
  readonly isLocal: boolean;
  readonly sshHost?: string;
  readonly endpoint: T3ServerEndpoint;
}

const CLIENT_METADATA: AuthClientPresentationMetadata = {
  label: "t3-tern",
  surface: "cli",
  deviceType: "desktop",
  os: process.platform === "darwin" ? "macos" : process.platform === "win32" ? "windows" : "linux",
};

export function defaultEnvironmentsConfigPath(): string {
  if (process.env.T3_TERN_ENVS_FILE && process.env.T3_TERN_ENVS_FILE.length > 0) {
    return process.env.T3_TERN_ENVS_FILE;
  }
  const xdg = process.env.XDG_CONFIG_HOME;
  const base = xdg && xdg.length > 0 ? xdg : join(homedir(), ".config");
  return join(base, "t3-tern", "environments.json");
}

export function loadSavedEnvironments(
  configPath = defaultEnvironmentsConfigPath(),
): SavedEnvironmentEntry[] {
  if (!existsSync(configPath)) return [];
  try {
    const raw = JSON.parse(readFileSync(configPath, "utf8")) as Partial<SavedEnvironmentsFile>;
    if (!Array.isArray(raw.environments)) return [];
    return raw.environments.filter(
      (entry): entry is SavedEnvironmentEntry =>
        entry !== null &&
        typeof entry === "object" &&
        typeof entry.id === "string" &&
        entry.id.length > 0 &&
        typeof entry.label === "string" &&
        entry.label.length > 0 &&
        typeof entry.httpBaseUrl === "string" &&
        entry.httpBaseUrl.length > 0 &&
        typeof entry.wsBaseUrl === "string" &&
        entry.wsBaseUrl.length > 0 &&
        (entry.sshHost === undefined ||
          (typeof entry.sshHost === "string" && !entry.sshHost.trim().startsWith("-"))) &&
        ((typeof entry.bearerToken === "string" && entry.bearerToken.length > 0) ||
          entry.tokenStorage === "keychain" ||
          entry.tokenStorage === "dbus-secret-service"),
    );
  } catch {
    return [];
  }
}

export function saveSavedEnvironments(
  entries: readonly SavedEnvironmentEntry[],
  configPath = defaultEnvironmentsConfigPath(),
): void {
  const dir = dirname(configPath);
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
  }
  const payload: SavedEnvironmentsFile = {
    version: 1,
    environments: entries,
  };
  const tmpPath = join(dir, `.${basename(configPath)}.${process.pid}.${crypto.randomUUID()}.tmp`);
  try {
    writeFileSync(tmpPath, `${JSON.stringify(payload, null, 2)}\n`, {
      encoding: "utf8",
      mode: 0o600,
      flag: "wx",
    });
    try {
      chmodSync(tmpPath, 0o600);
    } catch {
      // Best-effort permission hardening
    }
    renameSync(tmpPath, configPath);
  } catch (err) {
    try {
      unlinkSync(tmpPath);
    } catch {
      // Ignore temp file cleanup errors
    }
    throw err;
  }
}

export function upsertSavedEnvironment(
  entry: SavedEnvironmentEntry,
  configPath = defaultEnvironmentsConfigPath(),
): SavedEnvironmentEntry[] {
  const existing = loadSavedEnvironments(configPath);
  const filtered = existing.filter(
    (item) => item.id !== entry.id && item.httpBaseUrl !== entry.httpBaseUrl,
  );
  const next = [...filtered, entry];
  saveSavedEnvironments(next, configPath);
  return next;
}

export function removeSavedEnvironment(
  idOrLabel: string,
  configPath = defaultEnvironmentsConfigPath(),
): { readonly removed: SavedEnvironmentEntry | null; readonly remaining: SavedEnvironmentEntry[] } {
  const needle = idOrLabel.trim().toLowerCase();
  const existing = loadSavedEnvironments(configPath);
  const hit =
    existing.find(
      (item) =>
        item.id.toLowerCase() === needle ||
        item.label.toLowerCase() === needle ||
        item.httpBaseUrl.toLowerCase() === needle,
    ) ?? null;
  if (!hit) {
    return { removed: null, remaining: existing };
  }
  const remaining = existing.filter((item) => item.id !== hit.id);
  saveSavedEnvironments(remaining, configPath);
  return { removed: hit, remaining };
}

/**
 * Removes a saved environment from disk AND deletes its bearer token from the OS secret store.
 */
export async function removeSavedEnvironmentAsync(
  idOrLabel: string,
  options?: {
    readonly configPath?: string;
    readonly secretStore?: SecretStore;
  },
): Promise<{
  readonly removed: SavedEnvironmentEntry | null;
  readonly remaining: SavedEnvironmentEntry[];
  readonly deletedSecret: boolean;
}> {
  const { removed, remaining } = removeSavedEnvironment(idOrLabel, options?.configPath);
  if (!removed) {
    return { removed: null, remaining, deletedSecret: false };
  }
  let deletedSecret = false;
  try {
    const store = options?.secretStore ?? (await getDefaultSecretStore());
    if (store.backend !== "none") {
      deletedSecret = await store.delete(SECRET_SERVICE_NAME, secretAccountName(removed.id));
    }
  } catch {
    // Best-effort cleanup in secret store
  }
  return { removed, remaining, deletedSecret };
}

/**
 * Persists an environment entry, storing its bearer token in the OS secret store when available
 * (omitting plaintext `bearerToken` from `environments.json`) and falling back to `0600` file
 * storage only on headless hosts with no keyring.
 */
export async function saveEnvironmentWithSecret(
  metadata: Omit<SavedEnvironmentEntry, "bearerToken" | "tokenStorage">,
  bearerToken: string,
  options?: {
    readonly configPath?: string;
    readonly secretStore?: SecretStore;
  },
): Promise<PairedEnvironmentResult> {
  const store = options?.secretStore ?? (await getDefaultSecretStore());
  if (store.backend !== "none") {
    try {
      await store.set(
        SECRET_SERVICE_NAME,
        secretAccountName(metadata.id),
        bearerToken,
        `T3 Code (${metadata.label})`,
      );
      const entry: SavedEnvironmentEntry = {
        ...metadata,
        tokenStorage: store.backend,
      };
      upsertSavedEnvironment(entry, options?.configPath);
      return { entry, bearerToken };
    } catch {
      // Fall back to 0600 file if keyring rejects the write (e.g. locked or cancelled)
    }
  }

  const fallbackEntry: SavedEnvironmentEntry = {
    ...metadata,
    bearerToken,
    tokenStorage: "file",
  };
  upsertSavedEnvironment(fallbackEntry, options?.configPath);
  return { entry: fallbackEntry, bearerToken };
}

/**
 * Resolves the bearer token for a saved environment.
 * If a legacy plaintext `bearerToken` is present on disk and an OS secret store is available,
 * transparently migrates the token into the secret store and scrubs plaintext from disk.
 */
export async function resolveSavedEnvironmentToken(
  entry: SavedEnvironmentEntry,
  options?: {
    readonly configPath?: string;
    readonly secretStore?: SecretStore;
  },
): Promise<string | null> {
  const store = options?.secretStore ?? (await getDefaultSecretStore());

  if (entry.bearerToken && entry.bearerToken.length > 0) {
    if (store.backend !== "none") {
      try {
        await store.set(
          SECRET_SERVICE_NAME,
          secretAccountName(entry.id),
          entry.bearerToken,
          `T3 Code (${entry.label})`,
        );
        const { bearerToken: _scrubbed, ...rest } = entry;
        upsertSavedEnvironment(
          {
            ...rest,
            tokenStorage: store.backend,
          },
          options?.configPath,
        );
      } catch {
        // Keep file copy if keyring migration fails
      }
    }
    return entry.bearerToken;
  }

  if (store.backend === "none") {
    return null;
  }
  try {
    return await store.get(SECRET_SERVICE_NAME, secretAccountName(entry.id));
  } catch {
    return null;
  }
}

export function findSavedEnvironment(
  idOrLabel: string,
  configPath = defaultEnvironmentsConfigPath(),
): SavedEnvironmentEntry | null {
  const needle = idOrLabel.trim().toLowerCase();
  if (!needle) return null;
  const entries = loadSavedEnvironments(configPath);
  return (
    entries.find((e) => e.id.toLowerCase() === needle) ??
    entries.find((e) => e.label.toLowerCase() === needle) ??
    entries.find((e) => e.httpBaseUrl.toLowerCase() === needle) ??
    null
  );
}

/**
 * Exchanges a one-time pairing code (from `t3 pair` or `peerLinks.pairClient`) for a bearer
 * session token via T3 Code's `/oauth/token` endpoint.
 */
export async function exchangePairingCodeForToken(input: {
  readonly httpBaseUrl: string;
  readonly pairingCode: string;
  readonly timeoutMs?: number;
}): Promise<string> {
  const response = await bootstrapBearerSession({
    httpBaseUrl: input.httpBaseUrl,
    credential: input.pairingCode.trim(),
    clientMetadata: CLIENT_METADATA,
    timeoutMs: input.timeoutMs ?? 10_000,
  });
  const token = response.access_token;
  if (typeof token !== "string" || token.length === 0) {
    throw new Error("T3 server returned an empty access token during pairing.");
  }
  return token;
}

export async function probeEnvironmentDescriptor(input: {
  readonly httpBaseUrl: string;
  readonly bearerToken: string;
  readonly timeoutMs?: number;
}): Promise<ExecutionEnvironmentDescriptor> {
  const session = await fetchAuthSessionState({
    httpBaseUrl: input.httpBaseUrl,
    bearerToken: input.bearerToken,
    timeoutMs: input.timeoutMs ?? 10_000,
  });
  if (!session.authenticated) {
    throw new Error(`Authentication failed for ${input.httpBaseUrl}.`);
  }
  return await fetchEnvironmentDescriptor({
    httpBaseUrl: input.httpBaseUrl,
    timeoutMs: input.timeoutMs ?? 10_000,
  });
}

/**
 * Connects to a remote T3 Code host using either a pairing code or an existing bearer token,
 * verifies its environment descriptor, stores the token in the OS secret store (with `0600`
 * file fallback on headless hosts), and persists metadata in `~/.config/t3-tern/environments.json`.
 */
export async function pairAndSaveRemoteEnvironment(input: {
  readonly url: string;
  readonly alternateUrls?: readonly string[];
  readonly pairingCode?: string;
  readonly bearerToken?: string;
  readonly label?: string;
  readonly sshHost?: string;
  readonly source?: "manual" | "peer-link";
  readonly syncedFromEnvironmentId?: string;
  readonly configPath?: string;
  readonly secretStore?: SecretStore;
}): Promise<PairedEnvironmentResult> {
  const explicitSsh = input.sshHost?.trim();
  if (explicitSsh && explicitSsh.startsWith("-")) {
    throw new Error(`Invalid SSH host "${explicitSsh}": must not start with "-".`);
  }
  const candidates = [input.url, ...(input.alternateUrls ?? [])]
    .map((u) => u.trim())
    .filter((u) => u.length > 0);
  if (candidates.length === 0) {
    throw new Error("At least one remote URL is required.");
  }

  let lastErr: unknown = null;
  for (const rawUrl of candidates) {
    try {
      const { httpBaseUrl, wsBaseUrl } = toHttpAndWsBaseUrls(rawUrl);
      const token =
        input.bearerToken?.trim() ||
        (input.pairingCode?.trim()
          ? await exchangePairingCodeForToken({
              httpBaseUrl,
              pairingCode: input.pairingCode,
            })
          : "");
      if (!token) {
        throw new Error("Provide either a pairing code (--pair) or bearer token (--token).");
      }

      const descriptor = await probeEnvironmentDescriptor({
        httpBaseUrl,
        bearerToken: token,
      });

      const hostName = (() => {
        try {
          return new URL(httpBaseUrl).hostname;
        } catch {
          return undefined;
        }
      })();
      const candidateSsh =
        explicitSsh || (hostName && !isLoopbackUrl(httpBaseUrl) ? hostName : undefined);
      const inferredSsh = candidateSsh && !candidateSsh.startsWith("-") ? candidateSsh : undefined;

      return await saveEnvironmentWithSecret(
        {
          id: descriptor.environmentId,
          label: input.label?.trim() || descriptor.label || hostName || descriptor.environmentId,
          httpBaseUrl,
          wsBaseUrl,
          ...(inferredSsh ? { sshHost: inferredSsh } : {}),
          source: input.source ?? "manual",
          ...(input.syncedFromEnvironmentId
            ? { syncedFromEnvironmentId: input.syncedFromEnvironmentId }
            : {}),
          enabled: true,
          addedAt: new Date().toISOString(),
        },
        token,
        {
          configPath: input.configPath,
          secretStore: input.secretStore,
        },
      );
    } catch (err) {
      lastErr = err;
    }
  }

  throw lastErr instanceof Error
    ? lastErr
    : new Error(String(lastErr ?? "Failed to connect to remote host"));
}

/**
 * Resolves a single target T3 endpoint from CLI flags (`--env`, `--url`, `--token`),
 * saved remote hosts, or the local T3 Code server.
 */
export async function resolveEnvironmentEndpoint(options: {
  readonly env?: string;
  readonly url?: string;
  readonly token?: string;
  readonly baseDir?: string;
  readonly label?: string;
  readonly configPath?: string;
  readonly secretStore?: SecretStore;
}): Promise<ResolvedEnvironmentTarget> {
  // 1. Explicit URL takes precedence
  if (options.url) {
    const endpoint = await discoverT3Server({
      url: options.url,
      token: options.token,
      baseDir: options.baseDir,
      label: options.label,
    });
    const saved = findSavedEnvironment(endpoint.httpBaseUrl, options.configPath);
    return {
      id: saved?.id ?? endpoint.httpBaseUrl,
      label: saved?.label ?? options.label ?? new URL(endpoint.httpBaseUrl).hostname,
      isLocal: isLoopbackUrl(endpoint.httpBaseUrl),
      ...(saved?.sshHost ? { sshHost: saved.sshHost } : {}),
      endpoint,
    };
  }

  // 2. Explicit `--env <id|label>` lookup
  if (options.env && options.env.trim().length > 0) {
    const wanted = options.env.trim();
    if (wanted.toLowerCase() !== "local") {
      const saved = findSavedEnvironment(wanted, options.configPath);
      if (saved) {
        const token = await resolveSavedEnvironmentToken(saved, {
          configPath: options.configPath,
          secretStore: options.secretStore,
        });
        if (!token) {
          throw new Error(
            `Bearer token for environment "${saved.label}" was not found in ${saved.tokenStorage ?? "secret store"}. Unlock your keyring or re-pair with \`t3-tern env add ${saved.httpBaseUrl} --pair <code>\`.`,
          );
        }
        return {
          id: saved.id,
          label: saved.label,
          isLocal: isLoopbackUrl(saved.httpBaseUrl),
          ...(saved.sshHost ? { sshHost: saved.sshHost } : {}),
          endpoint: {
            httpBaseUrl: saved.httpBaseUrl,
            wsBaseUrl: saved.wsBaseUrl,
            bearerToken: token,
            source: "flags",
          },
        };
      }
    }

    // Check if `--env` matches the local server's environmentId or hostname/label
    const localOrigin = readLocalServerOrigin(options.baseDir);
    if (localOrigin) {
      const localEp = await discoverT3Server({
        url: localOrigin,
        baseDir: options.baseDir,
        label: options.label,
      });
      if (wanted.toLowerCase() === "local") {
        return {
          id: "local",
          label: "local",
          isLocal: true,
          endpoint: localEp,
        };
      }
      const desc = await probeEnvironmentDescriptor({
        httpBaseUrl: localEp.httpBaseUrl,
        bearerToken: localEp.bearerToken,
      }).catch(() => null);
      if (
        desc &&
        (desc.environmentId.toLowerCase() === wanted.toLowerCase() ||
          desc.label.toLowerCase() === wanted.toLowerCase())
      ) {
        return {
          id: desc.environmentId,
          label: desc.label,
          isLocal: true,
          endpoint: localEp,
        };
      }
    }

    throw new Error(
      `Unknown T3 Code environment "${wanted}". Run \`t3-tern env ls\` to see configured environments.`,
    );
  }

  // 3. Default: local server if running, else first enabled saved remote host
  try {
    const localEp = await discoverT3Server({
      token: options.token,
      baseDir: options.baseDir,
      label: options.label,
    });
    return {
      id: "local",
      label: "local",
      isLocal: isLoopbackUrl(localEp.httpBaseUrl),
      endpoint: localEp,
    };
  } catch (localErr) {
    for (const saved of loadSavedEnvironments(options.configPath)) {
      if (!saved.enabled) continue;
      const token = await resolveSavedEnvironmentToken(saved, {
        configPath: options.configPath,
        secretStore: options.secretStore,
      });
      if (!token) continue;
      return {
        id: saved.id,
        label: saved.label,
        isLocal: isLoopbackUrl(saved.httpBaseUrl),
        ...(saved.sshHost ? { sshHost: saved.sshHost } : {}),
        endpoint: {
          httpBaseUrl: saved.httpBaseUrl,
          wsBaseUrl: saved.wsBaseUrl,
          bearerToken: token,
          source: "flags",
        },
      };
    }
    throw localErr;
  }
}

/**
 * Discovers all available T3 Code environments: the local server (if running) plus every enabled
 * saved remote host in `~/.config/t3-tern/environments.json`, deduplicated by HTTP origin.
 */
export async function discoverAllEnvironments(options?: {
  readonly baseDir?: string;
  readonly configPath?: string;
  readonly secretStore?: SecretStore;
}): Promise<ResolvedEnvironmentTarget[]> {
  const results: ResolvedEnvironmentTarget[] = [];
  const seenUrls = new Set<string>();

  try {
    const localOrigin = readLocalServerOrigin(options?.baseDir);
    if (localOrigin) {
      const localEp = await discoverT3Server({
        url: localOrigin,
        baseDir: options?.baseDir,
      });
      seenUrls.add(localEp.httpBaseUrl);
      results.push({
        id: "local",
        label: "local",
        isLocal: true,
        endpoint: localEp,
      });
    }
  } catch {
    // Local server may not be running (pure remote workstation)
  }

  const saved = loadSavedEnvironments(options?.configPath);
  for (const entry of saved) {
    if (!entry.enabled) continue;
    if (seenUrls.has(entry.httpBaseUrl)) continue;
    const token = await resolveSavedEnvironmentToken(entry, {
      configPath: options?.configPath,
      secretStore: options?.secretStore,
    });
    if (!token) continue;
    seenUrls.add(entry.httpBaseUrl);
    results.push({
      id: entry.id,
      label: entry.label,
      isLocal: isLoopbackUrl(entry.httpBaseUrl),
      ...(entry.sshHost ? { sshHost: entry.sshHost } : {}),
      endpoint: {
        httpBaseUrl: entry.httpBaseUrl,
        wsBaseUrl: entry.wsBaseUrl,
        bearerToken: token,
        source: "flags",
      },
    });
  }

  return results;
}

export interface PeerSyncResult {
  readonly discovered: number;
  readonly paired: readonly PairedEnvironmentResult[];
  readonly removed: readonly SavedEnvironmentEntry[];
  readonly skipped: readonly {
    readonly id: string;
    readonly label: string;
    readonly reason: string;
  }[];
}

/**
 * Queries a connected T3 Code server for peer-linked remote environments (`peerLinks.list`),
 * automatically pairs any reachable peer not yet saved in `~/.config/t3-tern/environments.json`
 * via `peerLinks.pairClient`, and prunes previously synced `peer-link` entries that are no
 * longer present on the server (leaving `manual` entries untouched).
 */
export async function syncPeerLinkedEnvironments(
  backend: T3Backend,
  options?: {
    readonly configPath?: string;
    readonly forceRepairs?: boolean;
    readonly secretStore?: SecretStore;
  },
): Promise<PeerSyncResult> {
  if (!backend.listPeerLinks || !backend.pairClientWithPeer) {
    return { discovered: 0, paired: [], removed: [], skipped: [] };
  }
  let links: Awaited<ReturnType<NonNullable<T3Backend["listPeerLinks"]>>>;
  try {
    links = await backend.listPeerLinks();
  } catch {
    // Do not prune saved peer-link environments on transient RPC failures.
    return { discovered: 0, paired: [], removed: [], skipped: [] };
  }
  const saved = loadSavedEnvironments(options?.configPath);
  const savedById = new Map(saved.map((e) => [e.id, e]));
  const activePeerIds = new Set(
    links
      .filter((link) => link.environmentId !== backend.descriptor.environmentId)
      .map((link) => link.environmentId),
  );
  const paired: PairedEnvironmentResult[] = [];
  const removed: SavedEnvironmentEntry[] = [];
  const skipped: { readonly id: string; readonly label: string; readonly reason: string }[] = [];

  const sourceEnvId = String(backend.descriptor.environmentId);
  for (const entry of saved) {
    if (entry.source !== "peer-link") continue;
    if (
      entry.syncedFromEnvironmentId !== undefined &&
      entry.syncedFromEnvironmentId !== sourceEnvId
    ) {
      continue;
    }
    if (activePeerIds.has(entry.id)) continue;
    const res = await removeSavedEnvironmentAsync(entry.id, {
      configPath: options?.configPath,
      secretStore: options?.secretStore,
    });
    if (res.removed) {
      removed.push(res.removed);
    }
  }

  for (const link of links) {
    if (link.environmentId === backend.descriptor.environmentId) continue;
    const existing = savedById.get(link.environmentId);
    if (existing && !options?.forceRepairs) {
      skipped.push({ id: link.environmentId, label: link.label, reason: "already-saved" });
      continue;
    }
    if (link.status === "expired") {
      skipped.push({ id: link.environmentId, label: link.label, reason: "expired" });
      continue;
    }
    try {
      const pairing = await backend.pairClientWithPeer(link.environmentId);
      if (pairing.type !== "credential") {
        skipped.push({
          id: link.environmentId,
          label: link.label,
          reason: `unsupported:${pairing.reason}`,
        });
        continue;
      }
      const urls = pairing.urls.length > 0 ? pairing.urls : link.urls;
      if (urls.length === 0) {
        skipped.push({ id: link.environmentId, label: link.label, reason: "no-urls" });
        continue;
      }
      const res = await pairAndSaveRemoteEnvironment({
        url: urls[0]!,
        alternateUrls: urls.slice(1),
        pairingCode: pairing.credential,
        label: pairing.label || link.label,
        source: "peer-link",
        syncedFromEnvironmentId: sourceEnvId,
        configPath: options?.configPath,
        secretStore: options?.secretStore,
      });
      paired.push(res);
    } catch (err) {
      skipped.push({
        id: link.environmentId,
        label: link.label,
        reason: err instanceof Error ? err.message : String(err),
      });
    }
  }

  return { discovered: links.length, paired, removed, skipped };
}
