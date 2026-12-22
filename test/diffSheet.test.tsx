import { describe, expect, test } from "bun:test";
import { Node, plain } from "@stencil-hq/tern";

import {
  createDiffPanelState,
  renderDiffPanelBody,
  splitUnifiedDiff,
} from "../src/ui/overlays/diffSheet.tsx";

describe("diffSheet", () => {
  test("splits multi-file unified diffs and counts additions/deletions", () => {
    const raw = [
      "diff --git a/src/a.ts b/src/a.ts",
      "--- a/src/a.ts",
      "+++ b/src/a.ts",
      "@@ -1,2 +1,3 @@",
      " const x = 1;",
      "-const y = 2;",
      "+const y = 3;",
      "+const z = 4;",
      "diff --git a/src/b.ts b/src/b.ts",
      "--- a/src/b.ts",
      "+++ b/src/b.ts",
      "@@ -1 +1 @@",
      "-old",
      "+new",
    ].join("\n");

    const files = splitUnifiedDiff(raw);
    expect(files).toHaveLength(2);
    expect(files[0]!.path).toBe("src/a.ts");
    expect(files[0]!.additions).toBe(2);
    expect(files[0]!.deletions).toBe(1);
    expect(files[1]!.path).toBe("src/b.ts");
    expect(files[1]!.additions).toBe(1);
    expect(files[1]!.deletions).toBe(1);
  });

  test("renders diff panel body as valid Tern TSP node tree", () => {
    const state = createDiffPanelState();
    state.tab = "thread";
    state.files = splitUnifiedDiff(
      "diff --git a/foo.ts b/foo.ts\n--- a/foo.ts\n+++ b/foo.ts\n@@ -1 +1 @@\n-a\n+b\n",
    );
    state.selectedFile = "foo.ts";

    const el = renderDiffPanelBody({
      state,
      projection: null,
      callbacks: {
        onSelectTab: () => {},
        onRefresh: () => {},
        onSelectFile: () => {},
        onRequestRevert: () => {},
        onConfirmRevert: () => {},
      },
    });
    expect(el).toBeInstanceOf(Node);
    const text = plain(el as unknown as Node);
    expect(text).toContain("foo.ts");
  });
});
