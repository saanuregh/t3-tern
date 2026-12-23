import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  buildExternalEditorLaunch,
  buildTernDraftOpenArgv,
  loadDraftEditorMode,
  saveDraftEditorMode,
  splitEditorWords,
} from "../src/ui/composer/draftEditor.ts";
import { createPromptStashStore, formatStashPreview } from "../src/ui/composer/stashStore.ts";

describe("draft editor preferences & launch commands", () => {
  test("defaults to tern and persists preferences without clobbering unknown keys", () => {
    const dir = mkdtempSync(join(tmpdir(), "t3-tern-prefs-"));
    const prefsPath = join(dir, "preferences.json");
    try {
      expect(loadDraftEditorMode(prefsPath)).toBe("tern");

      writeFileSync(prefsPath, JSON.stringify({ customFlag: 42 }), "utf8");
      saveDraftEditorMode("external", prefsPath);
      expect(loadDraftEditorMode(prefsPath)).toBe("external");

      const persisted = JSON.parse(readFileSync(prefsPath, "utf8")) as Record<string, unknown>;
      expect(persisted.customFlag).toBe(42);
      expect(persisted.draftEditor).toBe("external");

      saveDraftEditorMode("tern", prefsPath);
      expect(loadDraftEditorMode(prefsPath)).toBe("tern");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("builds Tern File block open argv with --split right --wait and $TERN_EXE", () => {
    expect(
      buildTernDraftOpenArgv("/tmp/draft.md", {
        split: true,
        wait: true,
        env: { TERN_EXE: "/opt/tern/bin/tern" },
      }),
    ).toEqual(["/opt/tern/bin/tern", "open", "--split", "right", "--wait", "/tmp/draft.md"]);

    expect(buildTernDraftOpenArgv("/tmp/draft.md", { split: false, wait: false, env: {} })).toEqual(
      ["tern", "open", "/tmp/draft.md"],
    );
  });

  test("resolves terminal vs GUI $VISUAL / $EDITOR launches cleanly", () => {
    expect(splitEditorWords('nvim -u "my init.lua" --clean')).toEqual([
      "nvim",
      "-u",
      "my init.lua",
      "--clean",
    ]);

    const nvim = buildExternalEditorLaunch("/tmp/d.md", {
      EDITOR: "nvim -c startinsert",
      TERN_EXE: "/usr/local/bin/tern",
      TERN_PANE: "19",
    });
    expect(nvim.kind).toBe("tern-split");
    expect(nvim.argv).toEqual([
      "/usr/local/bin/tern",
      "split",
      "19",
      "right",
      "--",
      "nvim",
      "-c",
      "startinsert",
      "/tmp/d.md",
    ]);

    const code = buildExternalEditorLaunch("/tmp/d.md", { VISUAL: "code --reuse-window" });
    expect(code.kind).toBe("direct");
    expect(code.argv).toEqual(["code", "--reuse-window", "--wait", "/tmp/d.md"]);

    const subl = buildExternalEditorLaunch("/tmp/d.md", { EDITOR: "subl" });
    expect(subl.kind).toBe("direct");
    expect(subl.argv).toEqual(["subl", "-w", "/tmp/d.md"]);
  });
});

describe("prompt stash store", () => {
  test("pushes, lists newest first, pops, prunes, and shares across instances", () => {
    const dir = mkdtempSync(join(tmpdir(), "t3-tern-stash-"));
    const stashPath = join(dir, "stashes.json");
    try {
      const storeA = createPromptStashStore({ filePath: stashPath, maxEntries: 3 });
      const storeB = createPromptStashStore({ filePath: stashPath, maxEntries: 3 });

      expect(storeA.push("   \n  ")).toBeNull();
      const s1 = storeA.push("First prompt", { threadId: "t1", threadTitle: "Fix auth" })!;
      const s2 = storeA.push("Second\nmultiline prompt", { threadTitle: "Refactor DB" })!;
      const s3 = storeB.push("Third prompt")!;
      const s4 = storeB.push("Fourth prompt")!;

      // Pruned to maxEntries = 3, newest first, visible from both instances
      const list = storeA.list();
      expect(list.map((e) => e.id)).toEqual([s4.id, s3.id, s2.id]);
      expect(list.some((e) => e.id === s1.id)).toBe(false);

      const preview = formatStashPreview(s2, s2.createdAt + 125_000);
      expect(preview.label).toBe("Second");
      expect(preview.detail).toContain("Refactor DB");
      expect(preview.detail).toContain("2 lines");
      expect(preview.detail).toContain("2m ago");

      const popped = storeA.pop(s3.id);
      expect(popped?.text).toBe("Third prompt");
      expect(storeB.list().map((e) => e.id)).toEqual([s4.id, s2.id]);

      expect(storeA.remove(s4.id)).toBe(true);
      expect(storeA.remove("missing")).toBe(false);
      expect(storeB.clear()).toBe(1);
      expect(storeA.list()).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
