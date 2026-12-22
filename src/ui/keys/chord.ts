import type { Key } from "@stencil-hq/tern";

export interface ParsedChord {
  readonly key: string;
  readonly ctrl: boolean;
  readonly alt: boolean;
  readonly shift: boolean;
  readonly meta: boolean;
}

const KEY_ALIASES: Readonly<Record<string, string>> = {
  esc: "escape",
  return: "enter",
  spacebar: "space",
  bs: "backspace",
  del: "delete",
  comma: ",",
  period: ".",
  slash: "/",
  semicolon: ";",
  minus: "-",
  equal: "=",
  equals: "=",
  bracket_left: "[",
  bracket_right: "]",
  arrow_up: "up",
  arrow_down: "down",
  arrow_left: "left",
  arrow_right: "right",
};

const DISPLAY_KEYS: Readonly<Record<string, string>> = {
  escape: "Esc",
  enter: "Enter",
  tab: "Tab",
  space: "Space",
  backspace: "Backspace",
  delete: "Del",
  up: "↑",
  down: "↓",
  left: "←",
  right: "→",
  ",": ",",
  ".": ".",
  "/": "/",
  ";": ";",
  "-": "-",
  "=": "=",
  "[": "[",
  "]": "]",
  "?": "?",
};

const parseCache = new Map<string, ParsedChord>();

export function normalizeKeyToken(raw: string): string {
  const lower = raw.trim().toLowerCase();
  if (lower.startsWith("digit_") && lower.length === 7) {
    return lower.slice(6);
  }
  if (lower.startsWith("key_") && lower.length === 5) {
    return lower.slice(4);
  }
  return KEY_ALIASES[lower] ?? lower;
}

export function parseChord(spec: string): ParsedChord {
  const cached = parseCache.get(spec);
  if (cached) return cached;

  const parts = spec
    .split("+")
    .map((p) => p.trim().toLowerCase())
    .filter((p) => p.length > 0);

  let ctrl = false;
  let alt = false;
  let shift = false;
  let meta = false;
  let key = "";

  for (const part of parts) {
    if (part === "ctrl" || part === "control") ctrl = true;
    else if (part === "alt" || part === "opt" || part === "option") alt = true;
    else if (part === "shift") shift = true;
    else if (part === "cmd" || part === "meta" || part === "super") meta = true;
    else key = normalizeKeyToken(part);
  }

  const parsed: ParsedChord = { key, ctrl, alt, shift, meta };
  parseCache.set(spec, parsed);
  return parsed;
}

export function matchesChord(key: Key, spec: string | ParsedChord): boolean {
  const parsed = typeof spec === "string" ? parseChord(spec) : spec;
  if (!parsed.key) return false;
  if (Boolean(key.ctrl) !== parsed.ctrl) return false;
  if (Boolean(key.alt) !== parsed.alt) return false;
  if (Boolean(key.shift) !== parsed.shift) return false;
  if (Boolean(key.meta) !== parsed.meta) return false;

  const evName = normalizeKeyToken(key.name || "");
  if (evName === parsed.key) return true;
  if (key.text && normalizeKeyToken(key.text) === parsed.key) return true;
  return false;
}

export function formatChord(spec: string): string {
  if (spec.includes(">")) {
    return spec
      .split(">")
      .map((step) => formatChord(step))
      .join(" ");
  }
  const p = parseChord(spec);
  const out: string[] = [];
  if (p.ctrl) out.push("Ctrl");
  if (p.alt) out.push("Alt");
  if (p.shift) out.push("Shift");
  if (p.meta) out.push("Cmd");
  if (p.key) {
    out.push(DISPLAY_KEYS[p.key] ?? (p.key.length === 1 ? p.key.toUpperCase() : p.key));
  }
  return out.join("+");
}

export function chordToKeysArray(spec: string): string[] {
  const p = parseChord(spec);
  const out: string[] = [];
  if (p.ctrl) out.push("ctrl");
  if (p.alt) out.push("alt");
  if (p.shift) out.push("shift");
  if (p.meta) out.push("cmd");
  if (p.key) out.push(p.key === "escape" ? "esc" : p.key);
  return out;
}
