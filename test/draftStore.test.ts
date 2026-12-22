import { describe, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createThreadDraftStore } from "../src/ui/composer/draftStore.ts";

function tempDraftPath(label: string): string {
  return join(tmpdir(), `t3-tern-drafts-${label}-${process.pid}-${Date.now()}.json`);
}

describe("persistent thread draft store", () => {
  test("saves, reloads across instances, and deletes cleanly", () => {
    const filePath = tempDraftPath("roundtrip");
    try {
      const store1 = createThreadDraftStore({ filePath, debounceMs: 5_000 });
      store1.set("th_1", "Draft message for thread one", 12);
      store1.set("th_2", "Another draft", 5);
      store1.flush();

      const store2 = createThreadDraftStore({ filePath });
      expect(store2.get("th_1")?.text).toBe("Draft message for thread one");
      expect(store2.get("th_1")?.cursor).toBe(12);
      expect(store2.get("th_2")?.text).toBe("Another draft");

      store2.delete("th_1");
      store2.flush();

      const store3 = createThreadDraftStore({ filePath });
      expect(store3.get("th_1")).toBeUndefined();
      expect(store3.get("th_2")?.text).toBe("Another draft");
    } finally {
      rmSync(filePath, { force: true });
    }
  });

  test("prunes oldest drafts beyond maxEntries and clamps cursor", () => {
    const filePath = tempDraftPath("prune");
    try {
      const store = createThreadDraftStore({ filePath, maxEntries: 2 });
      store.set("th_a", "hello", 999);
      expect(store.get("th_a")?.cursor).toBe(5);
      store.set("th_b", "world", -3);
      expect(store.get("th_b")?.cursor).toBe(0);
      store.set("th_c", "third", 2);
      store.flush();

      const reloaded = createThreadDraftStore({ filePath, maxEntries: 2 });
      expect(reloaded.get("th_c")?.text).toBe("third");
      const present = ["th_a", "th_b", "th_c"].filter((id) => reloaded.get(id) !== undefined);
      expect(present.length).toBe(2);
    } finally {
      rmSync(filePath, { force: true });
    }
  });

  test("empty text deletes the draft entry", () => {
    const filePath = tempDraftPath("empty");
    try {
      const store = createThreadDraftStore({ filePath });
      store.set("th_1", "unsent", 6);
      store.flush();
      store.set("th_1", "", 0);
      store.flush();

      const reloaded = createThreadDraftStore({ filePath });
      expect(reloaded.get("th_1")).toBeUndefined();
    } finally {
      rmSync(filePath, { force: true });
    }
  });
});
