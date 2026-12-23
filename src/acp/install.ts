/**
 * Manages registering/unregistering `t3-tern acp` in Tern's `settings.json`
 * (`agents.custom` + `agents.own_tools`) so `tern acp t3` and Tern's Agent picker
 * work out of the box.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export const TERN_ACP_AGENT_ID = "t3";
export const TERN_ACP_AGENT_NAME = "T3 Code";

export interface TernAcpInstallOptions {
  /** Override path to Tern's `settings.json` (defaults to `$TERN_CONFIG_DIR/settings.json` or `~/.config/tern/settings.json`). */
  readonly settingsPath?: string;
  /** Override the `t3-tern` executable path written to `agents.custom[].command`. */
  readonly commandPath?: string;
  /** Custom agent ID (defaults to `"t3"`). */
  readonly agentId?: string;
  /** Custom agent display name (defaults to `"T3 Code"`). */
  readonly agentName?: string;
}

export interface TernAcpInstallResult {
  readonly settingsPath: string;
  readonly command: string;
  readonly agentId: string;
  readonly changed: boolean;
  readonly ownToolsAdded: boolean;
}

export interface TernAcpStatus {
  readonly settingsPath: string;
  readonly exists: boolean;
  readonly installed: boolean;
  readonly ownTools: boolean;
  readonly command?: string;
  readonly args?: readonly string[];
}

export function resolveTernSettingsPath(explicit?: string): string {
  if (explicit && explicit.trim().length > 0) return explicit.trim();
  const envDir = process.env.TERN_CONFIG_DIR?.trim();
  if (envDir) return join(envDir, "settings.json");
  const xdg = process.env.XDG_CONFIG_HOME?.trim();
  if (xdg) return join(xdg, "tern", "settings.json");
  return join(homedir(), ".config", "tern", "settings.json");
}

export function resolveT3TernCommandPath(explicit?: string): string {
  if (explicit && explicit.trim().length > 0) return explicit.trim();
  const localBin = join(homedir(), ".local", "bin", "t3-tern");
  if (existsSync(localBin)) return localBin;
  const execPath = process.execPath;
  if (execPath && execPath.endsWith("/t3-tern") && existsSync(execPath)) {
    return execPath;
  }
  return "t3-tern";
}

function readSettingsObject(settingsPath: string): Record<string, unknown> {
  if (!existsSync(settingsPath)) return {};
  const raw = readFileSync(settingsPath, "utf8").trim();
  if (raw.length === 0) return {};
  const parsed: unknown = JSON.parse(raw);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`Expected JSON object in ${settingsPath}`);
  }
  return parsed as Record<string, unknown>;
}

/**
 * Installs or updates the `t3` custom ACP agent entry in Tern's `settings.json`
 * and ensures `"t3"` is listed under `agents.own_tools` (since T3 Code runs tools server-side).
 */
export function installTernAcpConfig(options: TernAcpInstallOptions = {}): TernAcpInstallResult {
  const settingsPath = resolveTernSettingsPath(options.settingsPath);
  const command = resolveT3TernCommandPath(options.commandPath);
  const agentId = options.agentId ?? TERN_ACP_AGENT_ID;
  const agentName = options.agentName ?? TERN_ACP_AGENT_NAME;

  const settings = readSettingsObject(settingsPath);
  const agentsRaw = settings.agents;
  const agents: Record<string, unknown> =
    agentsRaw && typeof agentsRaw === "object" && !Array.isArray(agentsRaw)
      ? { ...(agentsRaw as Record<string, unknown>) }
      : {};

  const existingCustom = Array.isArray(agents.custom)
    ? (agents.custom as Record<string, unknown>[])
    : [];
  const nextEntry = {
    id: agentId,
    name: agentName,
    command,
    args: ["acp"],
  };

  let changed = false;
  const idx = existingCustom.findIndex((c) => c && typeof c === "object" && c.id === agentId);
  const nextCustom = [...existingCustom];
  if (idx >= 0) {
    if (JSON.stringify(existingCustom[idx]) !== JSON.stringify(nextEntry)) {
      nextCustom[idx] = nextEntry;
      changed = true;
    }
  } else {
    nextCustom.push(nextEntry);
    changed = true;
  }
  agents.custom = nextCustom;

  const existingOwnTools = Array.isArray(agents.own_tools)
    ? agents.own_tools.filter((x): x is string => typeof x === "string")
    : [];
  let ownToolsAdded = false;
  if (!existingOwnTools.includes(agentId)) {
    agents.own_tools = [...existingOwnTools, agentId];
    ownToolsAdded = true;
    changed = true;
  }

  if (changed || !existsSync(settingsPath)) {
    settings.agents = agents;
    mkdirSync(dirname(settingsPath), { recursive: true });
    writeFileSync(settingsPath, `${JSON.stringify(settings, null, 2)}\n`, "utf8");
  }

  return { settingsPath, command, agentId, changed, ownToolsAdded };
}

/**
 * Removes the `t3` custom ACP agent entry from Tern's `settings.json`.
 */
export function uninstallTernAcpConfig(options: TernAcpInstallOptions = {}): {
  readonly settingsPath: string;
  readonly removed: boolean;
} {
  const settingsPath = resolveTernSettingsPath(options.settingsPath);
  const agentId = options.agentId ?? TERN_ACP_AGENT_ID;
  if (!existsSync(settingsPath)) {
    return { settingsPath, removed: false };
  }
  const settings = readSettingsObject(settingsPath);
  const agentsRaw = settings.agents;
  if (!agentsRaw || typeof agentsRaw !== "object" || Array.isArray(agentsRaw)) {
    return { settingsPath, removed: false };
  }
  const agents = { ...(agentsRaw as Record<string, unknown>) };
  let removed = false;

  if (Array.isArray(agents.custom)) {
    const filtered = agents.custom.filter(
      (c) => !(c && typeof c === "object" && (c as Record<string, unknown>).id === agentId),
    );
    if (filtered.length !== agents.custom.length) {
      removed = true;
      if (filtered.length > 0) {
        agents.custom = filtered;
      } else {
        delete agents.custom;
      }
    }
  }

  if (Array.isArray(agents.own_tools)) {
    const filtered = agents.own_tools.filter((x) => x !== agentId);
    if (filtered.length !== agents.own_tools.length) {
      removed = true;
      if (filtered.length > 0) {
        agents.own_tools = filtered;
      } else {
        delete agents.own_tools;
      }
    }
  }

  if (removed) {
    settings.agents = agents;
    writeFileSync(settingsPath, `${JSON.stringify(settings, null, 2)}\n`, "utf8");
  }
  return { settingsPath, removed };
}

export function getTernAcpInstallStatus(options: TernAcpInstallOptions = {}): TernAcpStatus {
  const settingsPath = resolveTernSettingsPath(options.settingsPath);
  const agentId = options.agentId ?? TERN_ACP_AGENT_ID;
  if (!existsSync(settingsPath)) {
    return { settingsPath, exists: false, installed: false, ownTools: false };
  }
  const settings = readSettingsObject(settingsPath);
  const agents =
    settings.agents && typeof settings.agents === "object" && !Array.isArray(settings.agents)
      ? (settings.agents as Record<string, unknown>)
      : {};
  const custom = Array.isArray(agents.custom)
    ? (agents.custom as Record<string, unknown>[]).find(
        (c) => c && typeof c === "object" && c.id === agentId,
      )
    : undefined;
  const ownTools = Array.isArray(agents.own_tools) && agents.own_tools.includes(agentId);

  return {
    settingsPath,
    exists: true,
    installed: Boolean(custom),
    ownTools,
    ...(typeof custom?.command === "string" ? { command: custom.command } : {}),
    ...(Array.isArray(custom?.args)
      ? { args: custom.args.filter((a): a is string => typeof a === "string") }
      : {}),
  };
}
