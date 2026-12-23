import type { StackFrame } from "@stencil-hq/tern";

export interface ParsedStacktrace {
  readonly type?: string;
  readonly message: string;
  readonly frames: readonly StackFrame[];
}

// eslint-disable-next-line no-control-regex
const ANSI_ESCAPE_RE = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g;

export function stripAnsi(text: string): string {
  return text.replace(ANSI_ESCAPE_RE, "");
}

function isLibraryFrame(file: string): boolean {
  const norm = file.replace(/\\/g, "/");
  return (
    norm.includes("/node_modules/") ||
    norm.startsWith("node_modules/") ||
    norm.startsWith("node:") ||
    norm.startsWith("bun:") ||
    norm.startsWith("internal/") ||
    norm === "<anonymous>" ||
    norm === "native" ||
    norm === "[native code]" ||
    norm.includes("/site-packages/") ||
    norm.includes("/dist-packages/") ||
    norm.startsWith("/usr/lib/") ||
    norm.includes("/.cargo/registry/") ||
    norm.startsWith("/rustc/") ||
    norm.includes("/go/pkg/mod/")
  );
}

function cleanFilePath(raw: string): string {
  let file = raw.trim();
  if (file.startsWith("file://")) {
    try {
      file = decodeURIComponent(file.slice(7));
    } catch {
      file = file.slice(7);
    }
  }
  return file;
}

// V8 / Node / Bun: "    at fnName (/path/to/file.ts:12:34)" or "    at /path/to/file.ts:12:34"
const V8_FRAME_WITH_FN_RE = /^\s*at\s+(?:async\s+)?(.+?)\s+\((.+?):(\d+)(?::(\d+))?\)\s*$/;
const V8_FRAME_BARE_RE = /^\s*at\s+(?:async\s+)?(.+?):(\d+)(?::(\d+))?\s*$/;

// JavaScriptCore / Bun compact: "fnName@/path/to/file.ts:12:34"
const JSC_FRAME_RE = /^\s*([^@\s]+)@(.+?):(\d+)(?::(\d+))?\s*$/;

// Python: '  File "/path/to/file.py", line 42, in my_func'
const PY_FRAME_RE = /^\s*File\s+"([^"]+)",\s+line\s+(\d+)(?:,\s+in\s+(.+))?\s*$/;

// Rust backtrace: "             at ./src/main.rs:42:5" (preceded by "   0: crate::fn_name")
const RUST_AT_RE = /^\s*at\s+(.+?):(\d+)(?::(\d+))?\s*$/;
const RUST_FN_RE = /^\s*\d+:\s+(?:0x[0-9a-f]+\s+-\s+)?(.+?)\s*$/;
const RUST_PANIC_RE = /thread\s+'[^']+'\s+panicked\s+at\s+([^:\s]+):(\d+):(\d+):?/;

// Go panic stack: "\t/path/to/file.go:42 +0x1a"
const GO_FRAME_RE = /^\s+(.+?\.go):(\d+)(?:\s+\+0x[0-9a-f]+)?\s*$/;

// Error header line: "TypeError: Cannot read properties of undefined"
const ERROR_HEADER_RE =
  /^(?:Uncaught\s+)?([A-Za-z_][A-Za-z0-9_$.]*(?:Error|Exception|Panic|Failure|Fault|AssertionError))\s*:\s*(.*)$/;

/**
 * Parses JS/TS/Bun/Node, Python, Rust, and Go stack traces out of an error message or failed
 * command output into Tern `<stacktrace>` frames. Returns `null` when no actionable file frames
 * are found.
 */
export function parseStacktrace(rawText: string): ParsedStacktrace | null {
  if (!rawText || rawText.length < 12) return null;
  const text = stripAnsi(rawText);
  const lines = text.split(/\r?\n/);

  const frames: StackFrame[] = [];
  let errorType: string | undefined;
  let errorMessage = "";
  let firstFrameLineIdx = -1;
  let sawPythonFrame = false;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!;
    const trimmed = line.trim();
    if (!trimmed) continue;

    // 1. V8 / Node / Bun frame with function name
    let match = V8_FRAME_WITH_FN_RE.exec(line);
    if (match) {
      const fn = match[1]!.trim();
      const file = cleanFilePath(match[2]!);
      const lineNum = Number(match[3]);
      const colNum = match[4] ? Number(match[4]) : undefined;
      if (firstFrameLineIdx < 0) firstFrameLineIdx = i;
      frames.push({
        fn,
        file,
        line: lineNum,
        ...(colNum !== undefined ? { col: colNum } : {}),
        app: !isLibraryFrame(file),
      });
      continue;
    }

    // 2. V8 bare frame (also catches Rust "at src/foo.rs:12:5")
    match = V8_FRAME_BARE_RE.exec(line);
    if (match) {
      const file = cleanFilePath(match[1]!);
      // Avoid false matches on plain prose like "at http://..."
      if (
        !/^https?:\/\//i.test(file) &&
        (file.includes("/") || file.includes("\\") || /\.[a-z0-9]{1,5}$/i.test(file))
      ) {
        const lineNum = Number(match[2]);
        const colNum = match[3] ? Number(match[3]) : undefined;
        // Check if previous line was a Rust numbered frame header
        let fn: string | undefined;
        const prev = i > 0 ? RUST_FN_RE.exec(lines[i - 1]!) : null;
        if (prev?.[1]) fn = prev[1].trim();
        if (firstFrameLineIdx < 0) firstFrameLineIdx = i;
        frames.push({
          ...(fn ? { fn } : {}),
          file,
          line: lineNum,
          ...(colNum !== undefined ? { col: colNum } : {}),
          app: !isLibraryFrame(file),
        });
        continue;
      }
    }

    // 3. JSC / Bun `fn@file:line:col`
    match = JSC_FRAME_RE.exec(line);
    if (match) {
      const fn = match[1]!.trim();
      const file = cleanFilePath(match[2]!);
      if (file.includes("/") || file.includes("\\") || /\.[jt]sx?$/i.test(file)) {
        const lineNum = Number(match[3]);
        const colNum = match[4] ? Number(match[4]) : undefined;
        if (firstFrameLineIdx < 0) firstFrameLineIdx = i;
        frames.push({
          fn,
          file,
          line: lineNum,
          ...(colNum !== undefined ? { col: colNum } : {}),
          app: !isLibraryFrame(file),
        });
        continue;
      }
    }

    // 4. Python traceback frame
    match = PY_FRAME_RE.exec(line);
    if (match) {
      sawPythonFrame = true;
      const file = cleanFilePath(match[1]!);
      const lineNum = Number(match[2]);
      const fn = match[3]?.trim();
      if (firstFrameLineIdx < 0) firstFrameLineIdx = i;
      frames.push({
        ...(fn ? { fn } : {}),
        file,
        line: lineNum,
        app: !isLibraryFrame(file),
      });
      continue;
    }

    // 5. Rust panic header with location
    match = RUST_PANIC_RE.exec(line);
    if (match) {
      const file = cleanFilePath(match[1]!);
      const lineNum = Number(match[2]);
      const colNum = Number(match[3]);
      if (firstFrameLineIdx < 0) firstFrameLineIdx = i;
      errorType ??= "Panic";
      const nextLine = lines[i + 1]?.trim();
      if (!errorMessage) {
        errorMessage = nextLine && !RUST_AT_RE.test(nextLine) ? nextLine : trimmed;
      }
      frames.push({
        fn: "panic",
        file,
        line: lineNum,
        col: colNum,
        app: !isLibraryFrame(file),
      });
      continue;
    }

    // 6. Go stack frame
    match = GO_FRAME_RE.exec(line);
    if (match) {
      const file = cleanFilePath(match[1]!);
      const lineNum = Number(match[2]);
      const prevTrimmed = i > 0 ? lines[i - 1]!.trim() : "";
      const fn = prevTrimmed.includes("(")
        ? prevTrimmed.slice(0, prevTrimmed.indexOf("("))
        : undefined;
      if (firstFrameLineIdx < 0) firstFrameLineIdx = i;
      frames.push({
        ...(fn ? { fn } : {}),
        file,
        line: lineNum,
        app: !isLibraryFrame(file),
      });
      continue;
    }

    // Error header detection (prefer lines before first frame or trailing Python exception line)
    const errMatch = ERROR_HEADER_RE.exec(trimmed);
    if (errMatch) {
      errorType = errMatch[1];
      errorMessage = errMatch[2]?.trim() || trimmed;
    }
  }

  if (frames.length === 0) return null;

  // Python puts innermost frame last; Tern `<stacktrace>` expects innermost first.
  const isPython =
    sawPythonFrame && frames.every((f) => f.file?.endsWith(".py") || f.file?.startsWith("<"));
  const orderedFrames = isPython ? [...frames].reverse() : frames;

  if (!errorMessage && firstFrameLineIdx > 0) {
    for (let i = firstFrameLineIdx - 1; i >= 0; i -= 1) {
      const prev = lines[i]!.trim();
      if (prev && !prev.startsWith("Traceback (most recent call last)")) {
        errorMessage = prev;
        break;
      }
    }
  }

  return {
    ...(errorType ? { type: errorType } : {}),
    message: errorMessage || "Stack trace",
    frames: orderedFrames.slice(0, 40),
  };
}
