#!/usr/bin/env bun
/**
 * Retakes the README screenshots (docs/screenshot.png and docs/screenshot-light.png) in a headless Tern.
 * Edit `screenshotDemo.ts` to change what they show. Nothing is written unless both captures succeed.
 */

import { copyFileSync } from "node:fs";
import { join } from "node:path";
import { DEMO_ENVIRONMENT, DEMO_THREAD, answerDemoRequest } from "./screenshotDemo.ts";
import { PLUGIN_DIR, REPO_DIR, withTernHarness } from "./ternHarness.ts";

await withTernHarness(
  { environment: DEMO_ENVIRONMENT, onRequest: answerDemoRequest },
  async (tern) => {
    await tern.serve();
    await tern.ctl(["size", "1440", "900", "2"]);
    // Headless Tern loads plugins only on request.
    await tern.ctl(["plugins", "load", PLUGIN_DIR], 30_000);
    await tern.waitForPrompt("shell prompt after loading the plugin");
    await tern.runInShell(`${tern.cliShim} thread ${DEMO_THREAD.id}`);
    await tern.waitForBoxes("Demo thread", [DEMO_THREAD.replyText]);
    // Headless time only advances on `wait`, and the sidebar refreshes on timers.
    await tern.ctl(["wait", "3000"]);
    await tern.waitForBoxes("Sidebar inbox", [DEMO_THREAD.title, "Approval", "Working"]);
    await tern.ctl(["rename", JSON.stringify(DEMO_THREAD.tabName)]);

    const dark = await tern.shot("readme-dark", "dark");
    const light = await tern.shot("readme-light", "light");
    for (const [png, name] of [
      [dark, "screenshot.png"],
      [light, "screenshot-light.png"],
    ] as const) {
      const target = join(REPO_DIR, "docs", name);
      copyFileSync(png, target);
      console.log(`Wrote ${target}`);
    }
  },
);
