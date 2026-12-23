import { describe, expect, test } from "bun:test";
import type { EditEvent, Key } from "@stencil-hq/tern";
import {
  applyDraftKey,
  applyNativeEdit,
  clearDraft,
  computeDraftDecorations,
  createDraft,
  undoDraft,
} from "../src/ui/composer/draft.ts";

describe("draft editor state", () => {
  test("inserts, deletes, moves cursor, and supports undo", () => {
    const draft = createDraft();
    applyDraftKey(draft, { name: "char", text: "hi" } as Key);
    applyDraftKey(draft, { name: "char", text: "!" } as Key);
    expect(draft.text).toBe("hi!");
    expect(draft.cursor).toBe(3);

    applyDraftKey(draft, { name: "left" } as Key);
    applyDraftKey(draft, { name: "char", text: " there" } as Key);
    expect(draft.text).toBe("hi there!");

    expect(undoDraft(draft)).toBe(true);
    expect(draft.text).toBe("hi!");
  });

  test("applies native Tern edit events and clears cleanly", () => {
    const draft = createDraft("hello world");
    const ev: EditEvent = {
      ev: "edit",
      sf: "s1",
      id: "dock.ed",
      from: 6,
      to: 11,
      text: "tern",
      cursor: 10,
      len: 10,
      raw: {},
    };
    applyNativeEdit(draft, ev);
    expect(draft.text).toBe("hello tern");
    expect(draft.cursor).toBe(10);

    clearDraft(draft);
    expect(draft.text).toBe("");
    expect(draft.cursor).toBe(0);
    expect(undoDraft(draft)).toBe(true);
    expect(draft.text).toBe("hello tern");
  });

  test("supports Shift+Enter newline insertion", () => {
    const draft = createDraft("line1");
    applyDraftKey(draft, { name: "enter", shift: true } as Key);
    applyDraftKey(draft, { name: "char", text: "line2" } as Key);
    expect(draft.text).toBe("line1\nline2");
  });

  test("steps across surrogate pairs cleanly for Left, Right, Backspace, and Delete", () => {
    const draft = createDraft("a😀b");
    expect(draft.cursor).toBe(4);

    // Move left past 'b', then past '😀' (2 UTF-16 code units)
    applyDraftKey(draft, { name: "left" } as Key);
    expect(draft.cursor).toBe(3);
    applyDraftKey(draft, { name: "left" } as Key);
    expect(draft.cursor).toBe(1);

    // Move right across '😀' in a single step
    applyDraftKey(draft, { name: "right" } as Key);
    expect(draft.cursor).toBe(3);

    // Backspace deletes the entire emoji without leaving a lone surrogate
    applyDraftKey(draft, { name: "backspace" } as Key);
    expect(draft.text).toBe("ab");
    expect(draft.cursor).toBe(1);

    // Forward Delete deletes the entire emoji without leaving a lone surrogate
    const draft2 = createDraft("a🚀b");
    draft2.cursor = 1;
    applyDraftKey(draft2, { name: "delete" } as Key);
    expect(draft2.text).toBe("ab");
    expect(draft2.cursor).toBe(1);
  });

  test("computes atomic editor decorations for @files, $skills, and /commands", () => {
    const text = "/plan check @src/cli.tsx with $sr-debug ";
    const decors = computeDraftDecorations(text, text.length);
    expect(decors).toHaveLength(3);
    expect(decors[0]).toMatchObject({ from: 0, to: 5, atomic: true, plain: "/plan" });
    expect(decors[1]).toMatchObject({ from: 12, to: 24, atomic: true, plain: "@src/cli.tsx" });
    expect(decors[2]).toMatchObject({ from: 30, to: 39, atomic: true, plain: "$sr-debug" });

    // Token currently under the caret is highlighted but not atomic so typing continues naturally
    const editing = computeDraftDecorations(text, 18);
    expect(editing[1]?.atomic).toBeUndefined();
    expect(editing[0]?.atomic).toBe(true);
  });
});
