import { describe, expect, test } from "bun:test";

import {
  buildTernRemoteFileArgs,
  buildTernRemoteShellArgs,
  buildTernSplitShellArgs,
  formatOsc7501,
  isValidOsc7501Id,
  resolveTernBin,
} from "../src/ui/tern/ternBlocks.ts";

function decodeOscField(seq: string, key: string): string | null {
  const match = seq.match(new RegExp(`(?:^|;|:)${key}=([^:\\x1b]+)`));
  return match?.[1] ?? null;
}

describe("OSC 7501 Program Status formatting", () => {
  test("emits spec-compliant state=clear sequences", () => {
    expect(formatOsc7501("clear")).toBe("\x1b]7501;state=clear\x1b\\");
    expect(formatOsc7501("clear", { id: "build/step-1" })).toBe(
      "\x1b]7501;state=clear:id=build/step-1\x1b\\",
    );
    // Invalid >32-byte segment ID falls back to root clear rather than mangling
    expect(formatOsc7501("clear", { id: "a".repeat(33) })).toBe("\x1b]7501;state=clear\x1b\\");
  });

  test("validates hierarchical id grammar (<=32 bytes/segment, <=8 segments, <=128 bytes)", () => {
    expect(isValidOsc7501Id("deploy")).toBe(true);
    expect(isValidOsc7501Id("a/b_1.2-3+4")).toBe(true);
    expect(isValidOsc7501Id("a".repeat(32))).toBe(true);
    expect(isValidOsc7501Id("a".repeat(33))).toBe(false);
    expect(isValidOsc7501Id("a/b/c/d/e/f/g/h")).toBe(true);
    expect(isValidOsc7501Id("a/b/c/d/e/f/g/h/i")).toBe(false);
    expect(isValidOsc7501Id("bad:char")).toBe(false);
    expect(isValidOsc7501Id("")).toBe(false);
  });

  test("gates kind to blocked and progress to working/blocked", () => {
    const blocked = formatOsc7501("blocked", {
      kind: "permission",
      progress: 42.6,
      title: "Fix auth",
      msg: "Approve bash",
    });
    expect(decodeOscField(blocked, "state")).toBe("blocked");
    expect(decodeOscField(blocked, "kind")).toBe("permission");
    expect(decodeOscField(blocked, "progress")).toBe("43");

    const done = formatOsc7501("done", {
      kind: "permission",
      progress: 100,
      msg: "Turn finished",
    });
    expect(decodeOscField(done, "kind")).toBeNull();
    expect(decodeOscField(done, "progress")).toBeNull();
  });

  test("strips C0/DEL/C1 controls and truncates UTF-8 on code-point boundaries", () => {
    const dirty = "hello\x00\x1b\x7f\u0085\u009b\tworld\n\rnext";
    const seq = formatOsc7501("working", { title: dirty, msg: `${"🚀".repeat(600)}` });
    const titleB64 = decodeOscField(seq, "title")!;
    expect(Buffer.from(titleB64, "base64").toString("utf8")).toBe("hello world next");

    const msgB64 = decodeOscField(seq, "msg")!;
    const decodedMsg = Buffer.from(msgB64, "base64").toString("utf8");
    expect(Buffer.byteLength(decodedMsg, "utf8")).toBeLessThanOrEqual(2048);
    // 2048 / 4 = 512 whole emoji with no broken surrogate pairs
    expect(decodedMsg).toBe("🚀".repeat(512));
  });

  test("emits sanitized model and positive tokens matching Tern 1.0.1", () => {
    const seq = formatOsc7501("working", {
      model: "claude:opus 4.6/fast",
      tokens: 1234.4,
    });
    expect(decodeOscField(seq, "model")).toBe("claude-opus-4.6/fast");
    expect(decodeOscField(seq, "tokens")).toBe("1234");

    const idle = formatOsc7501("idle", { model: "gpt-5", tokens: 500 });
    expect(decodeOscField(idle, "model")).toBe("gpt-5");
    expect(decodeOscField(idle, "tokens")).toBeNull();
  });
});

describe("Tern binary resolution ($TERN_EXE)", () => {
  test("prefers non-empty TERN_EXE and falls back to tern", () => {
    expect(resolveTernBin({ TERN_EXE: "/Applications/Tern.app/Contents/MacOS/tern" })).toBe(
      "/Applications/Tern.app/Contents/MacOS/tern",
    );
    expect(resolveTernBin({ TERN_EXE: "   " })).toBe("tern");
    expect(resolveTernBin({})).toBe("tern");
  });

  test("uses resolved Tern binary in split/remote helper argv", () => {
    const prev = process.env.TERN_EXE;
    process.env.TERN_EXE = "/custom/bin/tern";
    try {
      expect(buildTernSplitShellArgs("/tmp/repo", "down", "42")).toEqual([
        "/custom/bin/tern",
        "split",
        "42",
        "down",
        "--cwd",
        "/tmp/repo",
      ]);
      expect(buildTernRemoteShellArgs("prod", "/srv/app", "right", "42")?.[0]).toBe(
        "/custom/bin/tern",
      );
      expect(buildTernRemoteFileArgs("prod", "/srv/app/a.ts", { line: 10 }, "42")?.[0]).toBe(
        "/custom/bin/tern",
      );
    } finally {
      if (prev === undefined) delete process.env.TERN_EXE;
      else process.env.TERN_EXE = prev;
    }
  });
});
