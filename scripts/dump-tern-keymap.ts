#!/usr/bin/env bun
/**
 * Dumps the real effective Tern keymap (`cx.actions:keys()`) across all 5 built-in
 * presets (`tern`, `tmux`, `ghostty`, `kitty`, `cmux`) using an isolated headless
 * `tern serve` window and a throwaway probe plugin loaded via `STENCIL_FIXTURE_ROOT`.
 *
 * Usage:
 *   bun scripts/dump-tern-keymap.ts [out-path]
 */

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const PRESETS = ["tern", "tmux", "ghostty", "kitty", "cmux"] as const;
const outPath = process.argv[2] ?? join(process.cwd(), "test/fixtures/tern-keymap-pc.json");

function runSync(cmd: string[], env: Record<string, string | undefined>): string {
  const proc = Bun.spawnSync(cmd, { env, stdout: "pipe", stderr: "pipe" });
  const stdout = new TextDecoder().decode(proc.stdout);
  const stderr = new TextDecoder().decode(proc.stderr);
  if (proc.exitCode !== 0) {
    throw new Error(`Command failed (${cmd.join(" ")}): ${stderr || stdout}`);
  }
  return stdout.trim();
}

async function waitForFile(path: string, timeoutMs = 8_000): Promise<string> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const content = readFileSync(path, "utf8");
      if (content.trim().length > 0) return content;
    } catch {
      // Wait for plugin dump
    }
    await Bun.sleep(100);
  }
  throw new Error(`Timed out waiting for ${path}`);
}

const ternVersion = runSync(["tern", "--version"], process.env);
const tmpBase = mkdtempSync(join(tmpdir(), "t3-tern-keymap-dump-"));

try {
  const fakeHome = join(tmpBase, "home");
  const configDir = join(tmpBase, "config");
  const fixtureRoot = join(tmpBase, "app", "tern");
  const probeDir = join(tmpBase, "app", "tern-plugins", "fixtures", "keymap-probe");
  const dumpFile = join(tmpBase, "dump.json");
  const ctlSock = join(tmpBase, "ctl.sock");

  mkdirSync(fakeHome, { recursive: true });
  mkdirSync(configDir, { recursive: true });
  mkdirSync(fixtureRoot, { recursive: true });
  mkdirSync(probeDir, { recursive: true });

  writeFileSync(
    join(probeDir, "plugin.toml"),
    `schema = 1\nid = "keymap-probe"\nname = "Keymap Probe"\nversion = "0.1.0"\nwindow = "window.luau"\n`,
  );
  writeFileSync(
    join(probeDir, "window.luau"),
    `--!strict
local function write_dump(cx: any)
	local keys = cx.actions:keys()
	tern.fs.write("${dumpFile}", tern.json.encode(keys))
end

for _, preset in ipairs({ "tern", "tmux", "ghostty", "kitty", "cmux" }) do
	tern.command({
		id = "dump_" .. preset,
		title = "Dump " .. preset,
		run = function(cx: any)
			if preset ~= "tern" then
				pcall(function() cx.settings:set("keymap", preset) end)
			end
			write_dump(cx)
		end,
	})
end
`,
  );

  const presetsOut: Record<string, Record<string, string | string[]>> = {};

  for (const preset of PRESETS) {
    try {
      rmSync(dumpFile, { force: true });
      rmSync(ctlSock, { force: true });
    } catch {
      // ignore
    }
    writeFileSync(
      join(configDir, "settings.json"),
      JSON.stringify(preset === "tern" ? {} : { keymap: preset }, null, 2),
    );

    const childEnv: Record<string, string | undefined> = {
      ...process.env,
      HOME: fakeHome,
      TERN_CONFIG_DIR: configDir,
      STENCIL_FIXTURE_ROOT: fixtureRoot,
    };

    const server = Bun.spawn(["tern", "serve", "--control", ctlSock], {
      env: childEnv,
      stdout: "pipe",
      stderr: "pipe",
    });

    try {
      // Wait for control socket to accept commands
      let ready = false;
      for (let i = 0; i < 60; i += 1) {
        const probe = Bun.spawnSync(["tern", "ctl", "--control", ctlSock, "plugins", "fixtures"], {
          env: childEnv,
          stdout: "pipe",
          stderr: "pipe",
        });
        if (probe.exitCode === 0) {
          ready = true;
          break;
        }
        await Bun.sleep(150);
      }
      if (!ready) {
        throw new Error(`Headless tern serve failed to become ready for preset ${preset}`);
      }
      const runOut = runSync(
        [
          "tern",
          "ctl",
          "--control",
          ctlSock,
          "plugins",
          "run",
          `plugin.keymap-probe.dump_${preset}`,
        ],
        childEnv,
      );
      if (runOut) console.log(`ctl run (${preset}): ${runOut}`);

      let raw: string;
      try {
        raw = await waitForFile(dumpFile, 4_000);
      } catch (e) {
        server.kill();
        const errText = await new Response(server.stderr).text();
        throw new Error(
          `${e instanceof Error ? e.message : String(e)}\n--- tern serve stderr ---\n${errText.slice(0, 2000)}`,
        );
      }
      const parsed = JSON.parse(raw) as Record<string, string | string[]>;
      const sorted: Record<string, string | string[]> = {};
      for (const k of Object.keys(parsed).sort()) {
        sorted[k.toLowerCase()] = parsed[k]!;
      }
      presetsOut[preset] = sorted;
      console.log(`Dumped preset ${preset}: ${Object.keys(sorted).length} bindings`);
    } finally {
      server.kill();
      await server.exited.catch(() => {});
    }
  }

  const output = {
    ternVersion,
    platform: process.platform,
    source: "live-dump",
    dumpedAt: new Date().toISOString().slice(0, 10),
    presets: presetsOut,
  };
  writeFileSync(outPath, `${JSON.stringify(output, null, 2)}\n`);
  console.log(`Wrote ${outPath}`);
} finally {
  rmSync(tmpBase, { recursive: true, force: true });
}
