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

  test("sibling tab flush does not resurrect a draft deleted by another tab", () => {
    const filePath = tempDraftPath("multi-tab");
    try {
      const tab1 = createThreadDraftStore({ filePath, debounceMs: 5_000 });
      tab1.set("th_1", "First draft", 11);
      tab1.set("th_2", "Second draft", 12);
      tab1.flush();

      // Both tabs start with both drafts loaded in memory
      const tab2 = createThreadDraftStore({ filePath, debounceMs: 5_000 });
      expect(tab2.get("th_1")?.text).toBe("First draft");

      // Tab 1 sends th_1 and deletes its draft
      tab1.delete("th_1");
      tab1.flush();

      // Tab 2 edits th_2 and flushes — must NOT bring th_1 back
      tab2.set("th_2", "Second draft edited", 19);
      tab2.flush();

      const verify = createThreadDraftStore({ filePath });
      expect(verify.get("th_1")).toBeUndefined();
      expect(verify.get("th_2")?.text).toBe("Second draft edited");
      expect(tab2.get("th_1")).toBeUndefined();
    } finally {
      rmSync(filePath, { force: true });
    }
  });

  test("deleting a nonexistent draft does not wipe a sibling tab's later draft on flush", () => {
    const filePath = tempDraftPath("no-phantom-delete");
    try {
      const tab1 = createThreadDraftStore({ filePath, debounceMs: 5_000 });
      const tab2 = createThreadDraftStore({ filePath, debounceMs: 5_000 });

      // Tab 1 switches away from th_empty (which has no draft anywhere)
      tab1.delete("th_empty");

      // Sibling tab 2 later creates and flushes a draft for th_empty
      tab2.set("th_empty", "Draft created in tab 2", 22);
      tab2.flush();

      // Tab 1 edits an unrelated thread and flushes — must NOT wipe tab 2's draft for th_empty
      tab1.set("th_other", "Tab 1 draft", 11);
      tab1.flush();

      const verify = createThreadDraftStore({ filePath });
      expect(verify.get("th_empty")?.text).toBe("Draft created in tab 2");
      expect(verify.get("th_other")?.text).toBe("Tab 1 draft");
      expect(tab1.get("th_empty")?.text).toBe("Draft created in tab 2");
    } finally {
      rmSync(filePath, { force: true });
    }
  });
});
