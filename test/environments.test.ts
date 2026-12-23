import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { computeReconnectDelayMs } from "../src/cli.tsx";
import {
  invalidateCachedLocalToken,
  readCachedLocalToken,
  writeCachedLocalToken,
} from "../src/t3/discover.ts";
import {
  findSavedEnvironment,
  loadSavedEnvironments,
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
        label: "rk-sr-p16v",
        serverVersion: "0.1.17",
      } as never,
      serverUrl: "http://127.0.0.1:3774",
      shell: {
        projects: [{ id: "p-local", title: "t3-tern", workspaceRoot: "/home/sr/t3-tern" }],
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
        label: "rk-sr-p16v",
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
    expect(merged.environment).toBe("rk-sr-p16v +1");
    expect(merged.environments?.map((e) => [e.label, e.connected])).toEqual([
      ["rk-sr-p16v", true],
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
          label: "sr-m1-dev",
          httpBaseUrl: "https://sr-m1-dev.ts.net",
          wsBaseUrl: "wss://sr-m1-dev.ts.net",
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
});
