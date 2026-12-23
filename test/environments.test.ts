import { describe, expect, test } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { computeReconnectDelayMs } from "../src/cli.tsx";
import {
  DbusReader,
  DbusWriter,
  parseDbusUnixSocketPath,
  tryDecodeDbusMessage,
} from "../src/t3/dbus.ts";
import {
  defaultLocalTokenCachePath,
  invalidateCachedLocalToken,
  readCachedLocalToken,
  writeCachedLocalToken,
} from "../src/t3/discover.ts";
import {
  discoverAllEnvironments,
  findSavedEnvironment,
  loadSavedEnvironments,
  pairAndSaveRemoteEnvironment,
  removeSavedEnvironment,
  removeSavedEnvironmentAsync,
  resolveEnvironmentEndpoint,
  resolveSavedEnvironmentToken,
  saveEnvironmentWithSecret,
  SECRET_SERVICE_NAME,
  secretAccountName,
  syncPeerLinkedEnvironments,
  upsertSavedEnvironment,
  type SavedEnvironmentEntry,
} from "../src/t3/environments.ts";
import {
  computeInboxSnapshot,
  computeNextSnoozeWakeDelayMs,
  mergeMultiEnvInboxSnapshots,
  type MultiEnvInboxSource,
} from "../src/t3/inbox.ts";
import {
  buildDbusSecretCall,
  createDbusSecretStore,
  decodeGetSecretsResponse,
  NOOP_SECRET_STORE,
  type SecretStore,
} from "../src/t3/secretStore.ts";
import { mergeUsageSummaries, summarizeUsageBuckets } from "../src/ui/tabs/limitsTab.tsx";

function createMemorySecretStore(
  backend: "keychain" | "dbus-secret-service" = "keychain",
): SecretStore & { readonly items: Map<string, string> } {
  const items = new Map<string, string>();
  return {
    backend,
    items,
    async get(service, name) {
      return items.get(`${service}:${name}`) ?? null;
    },
    async set(service, name, value) {
      items.set(`${service}:${name}`, value);
    },
    async delete(service, name) {
      return items.delete(`${service}:${name}`);
    },
  };
}

describe("multi-environment registry and unified inbox merging", () => {
  test("persists, looks up, and removes saved remote environments with 0600 permissions", () => {
    const dir = mkdtempSync(join(tmpdir(), "t3-tern-env-test-"));
    const cfg = join(dir, "environments.json");
    try {
      const vps: SavedEnvironmentEntry = {
        id: "env-vps-1",
        label: "prod-vps",
        httpBaseUrl: "https://vps.ts.net:3774",
        wsBaseUrl: "wss://vps.ts.net:3774",
        bearerToken: "tok_secret_123",
        sshHost: "vps.ts.net",
        source: "manual",
        enabled: true,
        addedAt: "2026-12-21T12:00:00.000Z",
      };
      upsertSavedEnvironment(vps, cfg);

      const mode = statSync(cfg).mode & 0o777;
      expect(mode).toBe(0o600);

      const loaded = loadSavedEnvironments(cfg);
      expect(loaded).toHaveLength(1);
      expect(findSavedEnvironment("prod-vps", cfg)?.id).toBe("env-vps-1");
      expect(findSavedEnvironment("env-vps-1", cfg)?.sshHost).toBe("vps.ts.net");

      // Upserting same id replaces rather than duplicates
      upsertSavedEnvironment({ ...vps, label: "prod-vps-2" }, cfg);
      expect(loadSavedEnvironments(cfg)).toHaveLength(1);
      expect(findSavedEnvironment("prod-vps-2", cfg)?.id).toBe("env-vps-1");

      const { removed, remaining } = removeSavedEnvironment("prod-vps-2", cfg);
      expect(removed?.id).toBe("env-vps-1");
      expect(remaining).toHaveLength(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("stores tokens in OS secret store without plaintext on disk and cleans up on remove", async () => {
    const dir = mkdtempSync(join(tmpdir(), "t3-tern-secret-test-"));
    const cfg = join(dir, "environments.json");
    const store = createMemorySecretStore("keychain");
    try {
      const { entry, bearerToken } = await saveEnvironmentWithSecret(
        {
          id: "env-vps-keychain",
          label: "prod-vps",
          httpBaseUrl: "https://vps.ts.net:3774",
          wsBaseUrl: "wss://vps.ts.net:3774",
          sshHost: "vps.ts.net",
          source: "manual",
          enabled: true,
          addedAt: "2026-12-21T12:00:00.000Z",
        },
        "tok_super_secret_999",
        { configPath: cfg, secretStore: store },
      );

      expect(bearerToken).toBe("tok_super_secret_999");
      expect(entry.tokenStorage).toBe("keychain");
      expect(entry.bearerToken).toBeUndefined();

      // Confirm zero plaintext token exists on disk
      const rawJson = readFileSync(cfg, "utf8");
      expect(rawJson).not.toContain("tok_super_secret_999");
      expect(rawJson).toContain('"tokenStorage": "keychain"');

      // Confirm secret is stored in keyring and resolved cleanly
      expect(
        store.items.get(`${SECRET_SERVICE_NAME}:${secretAccountName("env-vps-keychain")}`),
      ).toBe("tok_super_secret_999");

      const resolved = await resolveEnvironmentEndpoint({
        env: "prod-vps",
        configPath: cfg,
        secretStore: store,
      });
      expect(resolved.endpoint.bearerToken).toBe("tok_super_secret_999");
      expect(resolved.id).toBe("env-vps-keychain");

      // Confirm remove deletes both metadata and keyring secret
      const res = await removeSavedEnvironmentAsync("prod-vps", {
        configPath: cfg,
        secretStore: store,
      });
      expect(res.removed?.id).toBe("env-vps-keychain");
      expect(res.deletedSecret).toBe(true);
      expect(store.items.size).toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("auto-migrates legacy plaintext token into secret store and falls back cleanly when headless", async () => {
    const dir = mkdtempSync(join(tmpdir(), "t3-tern-migrate-test-"));
    const cfg = join(dir, "environments.json");
    const store = createMemorySecretStore("dbus-secret-service");
    try {
      // Simulate legacy plaintext entry written prior to secret store support
      upsertSavedEnvironment(
        {
          id: "env-legacy",
          label: "legacy-box",
          httpBaseUrl: "https://legacy.ts.net:3774",
          wsBaseUrl: "wss://legacy.ts.net:3774",
          bearerToken: "tok_legacy_plaintext",
          source: "manual",
          enabled: true,
          addedAt: "2026-12-20T00:00:00.000Z",
        },
        cfg,
      );
      expect(readFileSync(cfg, "utf8")).toContain("tok_legacy_plaintext");

      const savedBefore = findSavedEnvironment("legacy-box", cfg)!;
      const token = await resolveSavedEnvironmentToken(savedBefore, {
        configPath: cfg,
        secretStore: store,
      });
      expect(token).toBe("tok_legacy_plaintext");

      // Legacy plaintext should now be migrated to keyring and scrubbed from disk
      const rawAfter = readFileSync(cfg, "utf8");
      expect(rawAfter).not.toContain("tok_legacy_plaintext");
      expect(findSavedEnvironment("legacy-box", cfg)?.tokenStorage).toBe("dbus-secret-service");
      expect(store.items.get(`${SECRET_SERVICE_NAME}:${secretAccountName("env-legacy")}`)).toBe(
        "tok_legacy_plaintext",
      );

      // Headless fallback with NOOP_SECRET_STORE persists to 0600 file
      const headless = await saveEnvironmentWithSecret(
        {
          id: "env-headless",
          label: "ci-runner",
          httpBaseUrl: "https://ci.ts.net:3774",
          wsBaseUrl: "wss://ci.ts.net:3774",
          source: "manual",
          enabled: true,
          addedAt: "2026-12-21T00:00:00.000Z",
        },
        "tok_headless_file",
        { configPath: cfg, secretStore: NOOP_SECRET_STORE },
      );
      expect(headless.entry.tokenStorage).toBe("file");
      expect(headless.entry.bearerToken).toBe("tok_headless_file");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("D-Bus Secret Service codec aligns header fields and decodes GetSecrets replies", () => {
    const pkt = buildDbusSecretCall({
      serial: 7,
      destination: "org.freedesktop.secrets",
      path: "/org/freedesktop/secrets",
      iface: "org.freedesktop.Secret.Service",
      member: "OpenSession",
    });
    // Fixed header is 12 bytes, array length is bytes 12..16, first struct starts at byte 16 (code = 1 PATH)
    expect(pkt[0]).toBe(0x6c); // 'l'
    expect(pkt[1]).toBe(1); // METHOD_CALL
    expect(pkt[16]).toBe(1); // Header field code 1 (PATH), no spurious padding!

    // Construct a minimal little-endian `a{o(oayays)}` GetSecrets body
    const enc = new TextEncoder();
    const parts: number[] = [];
    const align = (n: number) => {
      while (parts.length % n !== 0) parts.push(0);
    };
    const pushU32 = (v: number) => {
      align(4);
      parts.push(v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff);
    };
    const pushStr = (s: string) => {
      const b = enc.encode(s);
      pushU32(b.byteLength);
      parts.push(...b, 0);
    };
    const pushBytes = (s: string) => {
      const b = enc.encode(s);
      pushU32(b.byteLength);
      parts.push(...b);
    };

    // Build dict entry starting at offset 0 of dict payload (which lands at offset 8 in body)
    const entryStart = 8;
    // Placeholder for dict byte length (0..4) + 4 bytes padding to align 8 (4..8)
    pushU32(0);
    align(8);
    pushStr("/org/freedesktop/secrets/collection/default/1");
    align(8);
    pushStr("/org/freedesktop/secrets/session/s1");
    pushBytes("");
    pushBytes("tok_from_dbus_keepassxc");
    pushStr("text/plain");
    const dictLen = parts.length - entryStart;
    parts[0] = dictLen & 0xff;
    parts[1] = (dictLen >>> 8) & 0xff;
    parts[2] = (dictLen >>> 16) & 0xff;
    parts[3] = (dictLen >>> 24) & 0xff;

    const decoded = decodeGetSecretsResponse(new Uint8Array(parts), true);
    expect(decoded.get("/org/freedesktop/secrets/collection/default/1")).toBe(
      "tok_from_dbus_keepassxc",
    );
  });

  test("merges local, connected remote, and offline environments into one unified InboxSnapshot", () => {
    const now = Date.parse("2026-12-21T18:00:00.000Z");

    const localSnap = computeInboxSnapshot({
      descriptor: {
        environmentId: "env-local" as never,
        label: "dev-workstation",
        serverVersion: "0.1.17",
      } as never,
      serverUrl: "http://127.0.0.1:3774",
      shell: {
        projects: [{ id: "p-local", title: "t3-tern", workspaceRoot: "/work/t3-tern" }],
        threads: [
          {
            id: "t-local-1",
            title: "Local thread",
            projectId: "p-local",
            providerInstanceId: "claude-1",
            modelSelection: { instanceId: "claude-1", model: "claude-opus-4-6" },
            status: "idle",
            updatedAt: "2026-12-21T17:50:00.000Z",
            deletedAt: null,
            archivedAt: null,
            settledAt: null,
            snoozedUntil: null,
            pinnedAt: null,
            pendingRuntimeRequest: null,
            hasActionableProposedPlan: false,
          },
        ],
      } as never,
      workflows: null,
      nowMs: now,
    });

    const remoteSnap = computeInboxSnapshot({
      descriptor: {
        environmentId: "env-vps" as never,
        label: "prod-vps",
        serverVersion: "0.1.17",
      } as never,
      serverUrl: "https://vps.ts.net:3774",
      sshHost: "vps.ts.net",
      shell: {
        projects: [{ id: "p-vps", title: "infra", workspaceRoot: "/srv/infra" }],
        threads: [
          {
            id: "t-vps-1",
            title: "Remote deploy thread",
            projectId: "p-vps",
            providerInstanceId: "codex-1",
            modelSelection: { instanceId: "codex-1", model: "gpt-5" },
            status: "running",
            updatedAt: "2026-12-21T17:59:00.000Z",
            latestRunStartedAt: "2026-12-21T17:58:00.000Z",
            deletedAt: null,
            archivedAt: null,
            settledAt: null,
            snoozedUntil: null,
            pinnedAt: null,
            pendingRuntimeRequest: null,
            hasActionableProposedPlan: false,
          },
        ],
      } as never,
      workflows: null,
      nowMs: now,
    });

    const sources: MultiEnvInboxSource[] = [
      {
        id: "env-vps",
        label: "prod-vps",
        url: "https://vps.ts.net:3774",
        isLocal: false,
        sshHost: "vps.ts.net",
        snapshot: remoteSnap,
      },
      {
        id: "env-local",
        label: "dev-workstation",
        url: "http://127.0.0.1:3774",
        isLocal: true,
        snapshot: localSnap,
      },
      {
        id: "env-offline",
        label: "mac-mini",
        url: "https://mac.ts.net:3774",
        isLocal: false,
        snapshot: null,
        error: "ECONNREFUSED",
      },
    ];

    const merged = mergeMultiEnvInboxSnapshots(sources, { nowMs: now });
    expect(merged.connected).toBe(true);
    expect(merged.environment).toBe("dev-workstation +1");
    expect(merged.environments?.map((e) => [e.label, e.connected])).toEqual([
      ["dev-workstation", true],
      ["mac-mini", false],
      ["prod-vps", true],
    ]);
    expect(merged.inbox.map((t) => [t.id, t.environmentId, t.isRemote ?? false])).toEqual([
      ["t-local-1", "env-local", false],
    ]);
    expect(
      merged.working.map((t) => [t.id, t.environmentId, t.isRemote ?? false, t.sshHost]),
    ).toEqual([["t-vps-1", "env-vps", true, "vps.ts.net"]]);
    expect(merged.projects).toHaveLength(2);
    expect(merged.activeThreads).toBe(2);
    expect(merged.runningThreads).toBe(1);
  });

  test("computes bounded exponential reconnect backoff delays", () => {
    expect(computeReconnectDelayMs(0)).toBe(2000);
    expect(computeReconnectDelayMs(1)).toBe(4000);
    expect(computeReconnectDelayMs(2)).toBe(8000);
    expect(computeReconnectDelayMs(5)).toBe(60000);
    expect(computeReconnectDelayMs(99)).toBe(60000);
  });

  test("merges multi-host usage summaries cleanly across hosts", () => {
    const s1 = {
      buckets: [
        {
          day: "2026-12-21",
          provider: "claudeAgent",
          model: "claude-opus-4-6",
          costUsd: 1.5,
          cacheSavingsUsd: 0.4,
          sessions: 2,
          totals: {
            uncachedInputTokens: 1000,
            cachedInputTokens: 2000,
            cacheCreationTokens: 500,
            outputTokens: 300,
          },
        },
      ],
      sources: [{ distinctSessions: 2 }],
    } as never;
    const s2 = {
      buckets: [
        {
          day: "2026-12-21",
          provider: "claudeAgent",
          model: "claude-opus-4-6",
          costUsd: 2.25,
          cacheSavingsUsd: 0.6,
          sessions: 3,
          totals: {
            uncachedInputTokens: 4000,
            cachedInputTokens: 1000,
            cacheCreationTokens: 0,
            outputTokens: 700,
          },
        },
      ],
      sources: [{ distinctSessions: 3 }],
    } as never;

    const merged = mergeUsageSummaries([s1, null, s2]);
    const totals = summarizeUsageBuckets(merged);
    expect(totals.totalCostUsd).toBeCloseTo(3.75, 5);
    expect(totals.cacheSavingsUsd).toBeCloseTo(1.0, 5);
    expect(totals.totalSessions).toBe(5);
    expect(totals.modelRows).toHaveLength(1);
    expect(totals.modelRows[0]?.inputTokens).toBe(5500);
    expect(totals.modelRows[0]?.outputTokens).toBe(1000);
    expect(totals.dailySeries).toHaveLength(1);
    expect(totals.dailySeries[0]?.value).toBe(3.75);
  });

  test("caches local loopback bearer token with 0600 permissions, PID binding, and expiry", () => {
    const dir = mkdtempSync(join(tmpdir(), "t3-tern-tok-cache-"));
    const cacheFile = join(dir, "local-auth.json");
    const now = Date.parse("2026-12-22T00:00:00.000Z");
    try {
      writeCachedLocalToken("http://127.0.0.1:3774", "tok_local_abc", 4321, cacheFile, now);
      expect(statSync(cacheFile).mode & 0o777).toBe(0o600);

      // Valid hit with matching PID & within TTL
      expect(readCachedLocalToken("http://127.0.0.1:3774", 4321, cacheFile, now + 60_000)).toBe(
        "tok_local_abc",
      );
      // Invalidated on server PID change (server restarted)
      expect(
        readCachedLocalToken("http://127.0.0.1:3774", 9999, cacheFile, now + 60_000),
      ).toBeNull();
      // Invalidated after TTL expires
      expect(
        readCachedLocalToken("http://127.0.0.1:3774", 4321, cacheFile, now + 12 * 3600_000),
      ).toBeNull();

      // Explicit invalidation deletes entry
      invalidateCachedLocalToken("http://127.0.0.1:3774", cacheFile);
      expect(readCachedLocalToken("http://127.0.0.1:3774", 4321, cacheFile, now + 1000)).toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("syncPeerLinkedEnvironments prunes unlinked peer-link entries, keeps manual entries, and skips pruning on RPC errors", async () => {
    const dir = mkdtempSync(join(tmpdir(), "t3-tern-peer-sync-"));
    const cfgPath = join(dir, "environments.json");
    const store = createMemorySecretStore("dbus-secret-service");
    try {
      await saveEnvironmentWithSecret(
        {
          id: "peer-stale",
          label: "laptop-dev",
          httpBaseUrl: "https://laptop-dev.ts.net",
          wsBaseUrl: "wss://laptop-dev.ts.net",
          enabled: true,
          source: "peer-link",
          addedAt: "2026-12-21T10:00:00.000Z",
        },
        "tok_stale_peer",
        { configPath: cfgPath, secretStore: store },
      );
      await saveEnvironmentWithSecret(
        {
          id: "manual-keep",
          label: "prod-box",
          httpBaseUrl: "https://prod.ts.net",
          wsBaseUrl: "wss://prod.ts.net",
          enabled: true,
          source: "manual",
          addedAt: "2026-12-21T10:05:00.000Z",
        },
        "tok_manual_keep",
        { configPath: cfgPath, secretStore: store },
      );

      // 1. Transient RPC error must NOT prune saved peer-link environments
      const failingBackend = {
        descriptor: { environmentId: "env-local", label: "local" },
        listPeerLinks: async () => {
          throw new Error("RPC timeout");
        },
        pairClientWithPeer: async () => ({ type: "unsupported", reason: "unused" }),
      } as never;
      const errRes = await syncPeerLinkedEnvironments(failingBackend, {
        configPath: cfgPath,
        secretStore: store,
      });
      expect(errRes.removed).toHaveLength(0);
      expect(loadSavedEnvironments(cfgPath).map((e) => e.id)).toEqual([
        "peer-stale",
        "manual-keep",
      ]);

      // 2. Empty peer list prunes stale peer-link + purges its secret, while keeping manual entry
      const emptyBackend = {
        descriptor: { environmentId: "env-local", label: "local" },
        listPeerLinks: async () => [],
        pairClientWithPeer: async () => ({ type: "unsupported", reason: "unused" }),
      } as never;
      const syncRes = await syncPeerLinkedEnvironments(emptyBackend, {
        configPath: cfgPath,
        secretStore: store,
      });
      expect(syncRes.removed.map((e) => e.id)).toEqual(["peer-stale"]);
      expect(loadSavedEnvironments(cfgPath).map((e) => e.id)).toEqual(["manual-keep"]);
      expect(store.items.has(`${SECRET_SERVICE_NAME}:${secretAccountName("peer-stale")}`)).toBe(
        false,
      );
      expect(store.items.has(`${SECRET_SERVICE_NAME}:${secretAccountName("manual-keep")}`)).toBe(
        true,
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("computeNextSnoozeWakeDelayMs picks earliest finite snooze and ignores snoozeForever", () => {
    const now = 1_700_000_000_000;
    expect(computeNextSnoozeWakeDelayMs({ snoozed: [] }, now)).toBeNull();
    expect(
      computeNextSnoozeWakeDelayMs(
        {
          snoozed: [
            { snoozeForever: true, snoozedUntilMs: now + 10_000 } as never,
            { snoozeForever: false, snoozedUntilMs: null } as never,
          ],
        },
        now,
      ),
    ).toBeNull();
    expect(
      computeNextSnoozeWakeDelayMs(
        {
          snoozed: [
            { snoozeForever: false, snoozedUntilMs: now + 60_000 } as never,
            { snoozeForever: false, snoozedUntilMs: now + 15_000 } as never,
            { snoozeForever: true, snoozedUntilMs: now + 1_000 } as never,
          ],
        },
        now,
      ),
    ).toBe(15_050);
    expect(
      computeNextSnoozeWakeDelayMs(
        { snoozed: [{ snoozeForever: false, snoozedUntilMs: now - 5_000 } as never] },
        now,
      ),
    ).toBe(100);
  });

  test("defaultLocalTokenCachePath falls back to private XDG_CACHE_HOME dir and rejects symlinks", () => {
    const dir = mkdtempSync(join(tmpdir(), "t3-tern-cache-sec-"));
    const prevRuntime = process.env.XDG_RUNTIME_DIR;
    const prevCache = process.env.XDG_CACHE_HOME;
    try {
      delete process.env.XDG_RUNTIME_DIR;
      process.env.XDG_CACHE_HOME = dir;
      const cachePath = defaultLocalTokenCachePath();
      expect(cachePath).toBe(join(dir, "t3-tern", "local-auth.json"));

      const now = Date.parse("2026-12-23T00:00:00.000Z");
      writeCachedLocalToken("http://127.0.0.1:3774", "tok_priv", 101, cachePath, now);
      expect(statSync(dirname(cachePath)).mode & 0o777).toBe(0o700);
      expect(statSync(cachePath).mode & 0o777).toBe(0o600);
      expect(readCachedLocalToken("http://127.0.0.1:3774", 101, cachePath, now + 1_000)).toBe(
        "tok_priv",
      );

      // Symlink must neither be read nor overwritten
      const victim = join(dir, "victim.txt");
      writeFileSync(victim, "ORIGINAL");
      const linkPath = join(dir, "symlink-auth.json");
      symlinkSync(victim, linkPath);
      expect(readCachedLocalToken("http://127.0.0.1:3774", 101, linkPath, now + 1_000)).toBeNull();
      writeCachedLocalToken("http://127.0.0.1:3774", "tok_evil", 101, linkPath, now);
      expect(readFileSync(victim, "utf8")).toBe("ORIGINAL");
    } finally {
      if (prevRuntime === undefined) delete process.env.XDG_RUNTIME_DIR;
      else process.env.XDG_RUNTIME_DIR = prevRuntime;
      if (prevCache === undefined) delete process.env.XDG_CACHE_HOME;
      else process.env.XDG_CACHE_HOME = prevCache;
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("loadSavedEnvironments validates label and rejects leading '-' in sshHost; pairAndSaveRemoteEnvironment rejects leading '-'", async () => {
    const dir = mkdtempSync(join(tmpdir(), "t3-tern-env-val-"));
    const cfg = join(dir, "environments.json");
    try {
      writeFileSync(
        cfg,
        JSON.stringify({
          version: 1,
          environments: [
            {
              id: "ok-1",
              label: "good-host",
              httpBaseUrl: "https://good.ts.net:3774",
              wsBaseUrl: "wss://good.ts.net:3774",
              bearerToken: "tok_good",
              sshHost: "good.ts.net",
              source: "manual",
              enabled: true,
              addedAt: "2026-12-23T00:00:00.000Z",
            },
            {
              id: "bad-label",
              label: 12345,
              httpBaseUrl: "https://nolabel.ts.net:3774",
              wsBaseUrl: "wss://nolabel.ts.net:3774",
              bearerToken: "tok_nolabel",
              source: "manual",
              enabled: true,
              addedAt: "2026-12-23T00:00:00.000Z",
            },
            {
              id: "bad-ssh",
              label: "injected-ssh",
              httpBaseUrl: "https://bad.ts.net:3774",
              wsBaseUrl: "wss://bad.ts.net:3774",
              bearerToken: "tok_bad",
              sshHost: "-oProxyCommand=id",
              source: "manual",
              enabled: true,
              addedAt: "2026-12-23T00:00:00.000Z",
            },
          ],
        }),
      );
      const loaded = loadSavedEnvironments(cfg);
      expect(loaded.map((e) => e.id)).toEqual(["ok-1"]);

      await expect(
        pairAndSaveRemoteEnvironment({
          url: "https://example.ts.net:3774",
          bearerToken: "tok_x",
          sshHost: "-oProxyCommand=evil",
          configPath: cfg,
          secretStore: NOOP_SECRET_STORE,
        }),
      ).rejects.toThrow(/Invalid SSH host/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("syncPeerLinkedEnvironments scopes pruning by syncedFromEnvironmentId", async () => {
    const dir = mkdtempSync(join(tmpdir(), "t3-tern-peer-scope-"));
    const cfg = join(dir, "environments.json");
    const store = createMemorySecretStore("keychain");
    try {
      await saveEnvironmentWithSecret(
        {
          id: "peer-from-a",
          label: "box-a",
          httpBaseUrl: "https://a.ts.net:3774",
          wsBaseUrl: "wss://a.ts.net:3774",
          enabled: true,
          source: "peer-link",
          syncedFromEnvironmentId: "env-host-a",
          addedAt: "2026-12-23T00:00:00.000Z",
        },
        "tok_a",
        { configPath: cfg, secretStore: store },
      );
      await saveEnvironmentWithSecret(
        {
          id: "peer-from-b",
          label: "box-b",
          httpBaseUrl: "https://b.ts.net:3774",
          wsBaseUrl: "wss://b.ts.net:3774",
          enabled: true,
          source: "peer-link",
          syncedFromEnvironmentId: "env-host-b",
          addedAt: "2026-12-23T00:00:00.000Z",
        },
        "tok_b",
        { configPath: cfg, secretStore: store },
      );

      const backendA = {
        descriptor: { environmentId: "env-host-a", label: "host-a" },
        listPeerLinks: async () => [],
        pairClientWithPeer: async () => ({ type: "unsupported", reason: "unused" }),
      } as never;

      const res = await syncPeerLinkedEnvironments(backendA, {
        configPath: cfg,
        secretStore: store,
      });
      expect(res.removed.map((e) => e.id)).toEqual(["peer-from-a"]);
      expect(loadSavedEnvironments(cfg).map((e) => e.id)).toEqual(["peer-from-b"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("resolveEnvironmentEndpoint(--env local) and discoverAllEnvironments ignore T3_URL hijack", async () => {
    const dir = mkdtempSync(join(tmpdir(), "t3-tern-local-origin-"));
    const userdataDir = join(dir, "userdata");
    mkdirSync(userdataDir, { recursive: true });
    writeFileSync(
      join(userdataDir, "server-runtime.json"),
      JSON.stringify({ origin: "http://127.0.0.1:41234", pid: 777 }),
    );
    const cfg = join(dir, "environments.json");

    const prevT3Url = process.env.T3_URL;
    const prevT3Token = process.env.T3_TOKEN;
    try {
      process.env.T3_URL = "https://remote-hijack.ts.net:3774";
      process.env.T3_TOKEN = "tok_for_test";

      const localTarget = await resolveEnvironmentEndpoint({
        env: "local",
        baseDir: dir,
        configPath: cfg,
      });
      expect(localTarget.isLocal).toBe(true);
      expect(localTarget.endpoint.httpBaseUrl).toBe("http://127.0.0.1:41234");

      const all = await discoverAllEnvironments({ baseDir: dir, configPath: cfg });
      expect(all).toHaveLength(1);
      expect(all[0]?.endpoint.httpBaseUrl).toBe("http://127.0.0.1:41234");
    } finally {
      if (prevT3Url === undefined) delete process.env.T3_URL;
      else process.env.T3_URL = prevT3Url;
      if (prevT3Token === undefined) delete process.env.T3_TOKEN;
      else process.env.T3_TOKEN = prevT3Token;
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("D-Bus decoder validates endianness, max size, signatures, array progress, and socket URL encoding", () => {
    // Malformed percent-encoding returns null or falls through to valid address
    expect(parseDbusUnixSocketPath("unix:path=%ZZ")).toBeNull();
    expect(parseDbusUnixSocketPath("unix:path=%ZZ;unix:path=/run/user/1000/bus")).toBe(
      "/run/user/1000/bus",
    );

    // Invalid endianness throws
    const badEndian = new Uint8Array(16);
    badEndian[0] = 0x58; // 'X'
    expect(() => tryDecodeDbusMessage(badEndian)).toThrow(/endianness/i);

    // Oversized message throws
    const oversized = new Uint8Array(16);
    oversized[0] = 0x6c;
    const view = new DataView(oversized.buffer);
    view.setUint32(4, 200 * 1024 * 1024, true); // bodyLen = 200 MiB
    expect(() => tryDecodeDbusMessage(oversized)).toThrow(/max size/i);

    // Large fieldsLen (that would overflow signed 32-bit `& ~7`) is rejected cleanly by max size
    const hugeFields = new Uint8Array(16);
    hugeFields[0] = 0x6c;
    new DataView(hugeFields.buffer).setUint32(12, 0x8000_0000, true);
    expect(() => tryDecodeDbusMessage(hugeFields)).toThrow(/max size/i);

    // Unknown signature character throws
    const r1 = new DbusReader(new Uint8Array(16), true, 0);
    expect(() => r1.readValue("z")).toThrow(/Unknown D-Bus signature/);

    // Non-advancing array loop (e.g. array of empty structs `a()`) throws instead of hanging
    const w = new DbusWriter();
    w.writeUint32(8); // byteLen = 8
    w.align(8);
    w.writeRaw(new Uint8Array(8));
    const r2 = new DbusReader(w.toUint8Array(), true, 0);
    expect(() => r2.readValue("a()")).toThrow(/Non-advancing/);
  });

  test("createDbusSecretStore fails loudly when CreateItem or Item.Delete requires a prompt", async () => {
    const dir = mkdtempSync(join(tmpdir(), "t3-tern-dbus-mock-"));
    const sockPath = join(dir, "bus");

    const buildMethodReturn = (replySerial: number, body: Uint8Array): Uint8Array => {
      const msg = new DbusWriter();
      msg.writeByte(0x6c); // 'l'
      msg.writeByte(2); // METHOD_RETURN
      msg.writeByte(0);
      msg.writeByte(1);
      msg.writeUint32(body.byteLength);
      msg.writeUint32(replySerial + 100);
      msg.writeArray(8, (fields) => {
        fields.writeStruct((s) => {
          s.writeByte(5); // REPLY_SERIAL
          s.writeVariant("u", (vw) => vw.writeUint32(replySerial));
        });
      });
      msg.align(8);
      msg.writeRaw(body);
      return msg.toUint8Array();
    };

    const connStates = new WeakMap<object, { sentOk: boolean; authed: boolean; buf: Uint8Array }>();
    const server = Bun.listen({
      unix: sockPath,
      socket: {
        data(socket, raw) {
          let state = connStates.get(socket);
          if (!state) {
            state = { sentOk: false, authed: false, buf: new Uint8Array(0) };
            connStates.set(socket, state);
          }
          const merged = new Uint8Array(state.buf.byteLength + raw.byteLength);
          merged.set(state.buf, 0);
          merged.set(new Uint8Array(raw), state.buf.byteLength);
          state.buf = merged;

          if (!state.sentOk) {
            const nl = state.buf.indexOf(0x0a);
            if (nl < 0) return;
            state.buf = state.buf.slice(nl + 1);
            state.sentOk = true;
            socket.write("OK 12345678\r\n");
          }
          if (!state.authed) {
            const nl = state.buf.indexOf(0x0a);
            if (nl < 0) return;
            state.buf = state.buf.slice(nl + 1);
            state.authed = true;
          }

          while (state.buf.byteLength >= 16) {
            const msg = tryDecodeDbusMessage(state.buf);
            if (!msg) break;
            state.buf = state.buf.slice(msg.bytesConsumed);

            const body = new DbusWriter();
            if (msg.member === "Hello") {
              body.writeString(":1.42");
            } else if (msg.member === "OpenSession") {
              body.writeVariant("s", (w) => w.writeString(""));
              body.writeObjectPath("/org/freedesktop/secrets/session/s1");
            } else if (msg.member === "CreateItem") {
              // Locked keyring: item="/", prompt="/org/freedesktop/secrets/prompt/p1"
              body.writeObjectPath("/");
              body.writeObjectPath("/org/freedesktop/secrets/prompt/p1");
            } else if (msg.member === "SearchItems") {
              body.writeArray(4, (a) => a.writeObjectPath("/org/freedesktop/secrets/item/1"));
              body.writeArray(4, () => {});
            } else if (msg.member === "Delete") {
              body.writeObjectPath("/org/freedesktop/secrets/prompt/p2");
            }
            socket.write(buildMethodReturn(msg.serial, body.toUint8Array()));
          }
        },
      },
    });

    try {
      const store = createDbusSecretStore(sockPath);
      await expect(store.set("t3-tern", "env:1", "secret-val")).rejects.toThrow(/CreateItem/);
      await expect(store.delete("t3-tern", "env:1")).rejects.toThrow(/Item\.Delete/);
    } finally {
      server.stop(true);
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
