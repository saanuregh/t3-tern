import type { EditEvent, Key } from "@stencil-hq/tern";

export interface DraftSnapshot {
  readonly text: string;
  readonly cursor: number;
}

export interface DraftState {
  text: string;
  cursor: number;
  readonly undoStack: DraftSnapshot[];
}

export function createDraft(initial = ""): DraftState {
  return {
    text: initial,
    cursor: initial.length,
    undoStack: [],
  };
}

function pushUndo(draft: DraftState): void {
  const top = draft.undoStack.at(-1);
  if (top && top.text === draft.text && top.cursor === draft.cursor) return;
  draft.undoStack.push({ text: draft.text, cursor: draft.cursor });
  if (draft.undoStack.length > 64) {
    draft.undoStack.shift();
  }
}

export function clearDraft(draft: DraftState): void {
  if (draft.text.length > 0) {
    pushUndo(draft);
  }
  draft.text = "";
  draft.cursor = 0;
}

export function insertDraftText(draft: DraftState, text: string): void {
  if (text.length === 0) return;
  pushUndo(draft);
  const pos = Math.max(0, Math.min(draft.cursor, draft.text.length));
  draft.text = draft.text.slice(0, pos) + text + draft.text.slice(pos);
  draft.cursor = pos + text.length;
}

export function applyNativeEdit(draft: DraftState, event: EditEvent): void {
  pushUndo(draft);
  const from = Math.max(0, Math.min(event.from, draft.text.length));
  const to = Math.max(from, Math.min(event.to, draft.text.length));
  draft.text = draft.text.slice(0, from) + event.text + draft.text.slice(to);
  draft.cursor = Math.max(0, Math.min(event.cursor, draft.text.length));
}

export function undoDraft(draft: DraftState): boolean {
  const prev = draft.undoStack.pop();
  if (!prev) return false;
  draft.text = prev.text;
  draft.cursor = prev.cursor;
  return true;
}

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
}

function prevCharIndex(text: string, cursor: number): number {
  if (cursor <= 0) return 0;
  const prev = cursor - 1;
  if (
    prev > 0 &&
    isLowSurrogate(text.charCodeAt(prev)) &&
    isHighSurrogate(text.charCodeAt(prev - 1))
  ) {
    return prev - 1;
  }
  return prev;
}

function nextCharIndex(text: string, cursor: number): number {
  if (cursor >= text.length) return text.length;
  if (
    cursor + 1 < text.length &&
    isHighSurrogate(text.charCodeAt(cursor)) &&
    isLowSurrogate(text.charCodeAt(cursor + 1))
  ) {
    return cursor + 2;
  }
  return cursor + 1;
}

export function applyDraftKey(draft: DraftState, key: Key): boolean {
  if (key.ctrl && key.name === "z") {
    return undoDraft(draft);
  }

  if (key.name === "paste" && key.text) {
    insertDraftText(draft, key.text);
    return true;
  }

  if (key.name === "enter" && key.shift && !key.ctrl && !key.alt && !key.meta) {
    insertDraftText(draft, "\n");
    return true;
  }

  if (key.name === "backspace") {
    if (draft.cursor === 0) return false;
    pushUndo(draft);
    if (key.alt || key.ctrl) {
      const before = draft.text.slice(0, draft.cursor);
      const trimmed = before.replace(/\s*\S+\s*$/, "");
      draft.text = trimmed + draft.text.slice(draft.cursor);
      draft.cursor = trimmed.length;
    } else {
      const prev = prevCharIndex(draft.text, draft.cursor);
      draft.text = draft.text.slice(0, prev) + draft.text.slice(draft.cursor);
      draft.cursor = prev;
    }
    return true;
  }

  if (key.name === "delete" || (key.alt && !key.ctrl && !key.meta && key.name === "d")) {
    if (draft.cursor >= draft.text.length) return false;
    pushUndo(draft);
    if (key.alt || key.ctrl) {
      const after = draft.text.slice(draft.cursor);
      const rest = after.replace(/^\s*\S+/, "");
      draft.text = draft.text.slice(0, draft.cursor) + rest;
    } else {
      const next = nextCharIndex(draft.text, draft.cursor);
      draft.text = draft.text.slice(0, draft.cursor) + draft.text.slice(next);
    }
    return true;
  }

  if (key.name === "left" || (key.alt && !key.ctrl && !key.meta && key.name === "b")) {
    if (draft.cursor === 0) return false;
    if (key.ctrl || key.alt) {
      const before = draft.text.slice(0, draft.cursor);
      const trimmed = before.replace(/\s*\S+\s*$/, "");
      draft.cursor = trimmed.length;
    } else {
      draft.cursor = prevCharIndex(draft.text, draft.cursor);
    }
    return true;
  }

  if (key.name === "right" || (key.alt && !key.ctrl && !key.meta && key.name === "f")) {
    if (draft.cursor >= draft.text.length) return false;
    if (key.ctrl || key.alt) {
      const after = draft.text.slice(draft.cursor);
      const match = /^\s*\S+/.exec(after);
      draft.cursor = match ? draft.cursor + match[0].length : draft.text.length;
    } else {
      draft.cursor = nextCharIndex(draft.text, draft.cursor);
    }
    return true;
  }

  if (key.name === "home" || (key.ctrl && key.name === "a")) {
    draft.cursor = 0;
    return true;
  }

  if (key.name === "end" || (key.ctrl && key.name === "e")) {
    draft.cursor = draft.text.length;
    return true;
  }

  if (key.ctrl && key.name === "u") {
    if (draft.cursor === 0) return false;
    pushUndo(draft);
    draft.text = draft.text.slice(draft.cursor);
    draft.cursor = 0;
    return true;
  }

  if (key.ctrl && key.name === "w") {
    if (draft.cursor === 0) return false;
    pushUndo(draft);
    const before = draft.text.slice(0, draft.cursor);
    const trimmed = before.replace(/\s*\S+\s*$/, "");
    draft.text = trimmed + draft.text.slice(draft.cursor);
    draft.cursor = trimmed.length;
    return true;
  }

  if (key.text && !key.ctrl && !key.meta && !key.alt) {
    insertDraftText(draft, key.text);
    return true;
  }

  return false;
}

export interface DraftEditorDecoration {
  readonly from: number;
  readonly to: number;
  readonly s: string;
  readonly atomic?: boolean;
  readonly plain?: string;
}

/**
 * Highlights `@path`/`@model`, `$skill`, and `/command` tokens in the composer
 * using Tern's native `editor.decor`. Completed tokens (outside the active caret)
 * are marked `atomic: true` so arrowing and Backspace snap cleanly around chips.
 */
export function computeDraftDecorations(text: string, cursor: number): DraftEditorDecoration[] {
  if (text.length === 0) return [];
  const out: DraftEditorDecoration[] = [];
  const tokenRe = /(^|[\s(])([@$][A-Za-z0-9_./:~-]+|\/[A-Za-z0-9_:-]+)/g;
  for (const m of text.matchAll(tokenRe)) {
    const lead = m[1] ?? "";
    const tok = m[2] ?? "";
    if (tok.length < 2) continue;
    const from = (m.index ?? 0) + lead.length;
    const to = from + tok.length;
    // Skip URLs or paths like `foo/bar` (leading char must be start or whitespace/`(` — already enforced)
    // Skip bare `/path/to/file` (only treat single-segment `/cmd` at line/whitespace boundary as slash command)
    if (tok.startsWith("/") && text[to] === "/") continue;
    const editingThis = cursor > from && cursor <= to;
    const style = tok.startsWith("@") ? "accent" : tok.startsWith("$") ? "info" : "accent strong";
    out.push({
      from,
      to,
      s: style,
      ...(!editingThis ? { atomic: true, plain: tok } : {}),
    });
  }
  return out;
}
