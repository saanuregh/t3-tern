import { describe, expect, test } from "bun:test";

import {
  buildSystemBrowserArgs,
  buildTernOpenPathArgs,
  buildTernRemoteFileArgs,
  buildTernRemoteShellArgs,
  buildTernSplitShellArgs,
  formatOsc7,
  formatOsc7501,
  isValidOsc7501Id,
  openUrlInTern,
  resolveTernBin,
  sanitizeOscText,
  toFileHref,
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

describe("URL, path, SSH, and OSC hardening", () => {
  test("validates http(s) URLs in openUrlInTern and uses rundll32 on win32", () => {
    expect(openUrlInTern("javascript:alert(1)")).toBe(false);
    expect(openUrlInTern("file:///etc/passwd")).toBe(false);
    expect(openUrlInTern("   ")).toBe(false);

    expect(buildSystemBrowserArgs("https://example.com/a&b", "win32")).toEqual([
      "rundll32",
      "url.dll,FileProtocolHandler",
      "https://example.com/a&b",
    ]);
    expect(buildSystemBrowserArgs("https://example.com", "darwin")).toEqual([
      "open",
      "https://example.com",
    ]);
    expect(buildSystemBrowserArgs("https://example.com", "linux")).toEqual([
      "xdg-open",
      "https://example.com",
    ]);
    expect(buildSystemBrowserArgs("file:///tmp/a", "win32")).toBeNull();
  });

  test("rejects dash-prefixed sshHost and inserts -- separators in remote & local open args", () => {
    expect(buildTernRemoteFileArgs("-oProxyCommand=id", "/srv/app/a.ts")).toBeNull();
    expect(buildTernRemoteShellArgs("-oProxyCommand=id", "/srv/app")).toBeNull();

    expect(buildTernRemoteFileArgs("prod", "-weird.ts", { cwd: "/srv/app", line: 5 }, "9")).toEqual(
      [
        "tern",
        "split",
        "9",
        "right",
        "--",
        "ssh",
        "-t",
        "prod",
        "\"${EDITOR:-vi}\" +5 -- '/srv/app/-weird.ts'",
      ],
    );
    expect(buildTernRemoteShellArgs("prod", "/srv/-dir", "down", "9")).toEqual([
      "tern",
      "split",
      "9",
      "down",
      "--",
      "ssh",
      "-t",
      "prod",
      "cd -- '/srv/-dir' && exec $SHELL -l",
    ]);

    expect(buildTernOpenPathArgs("-flag.ts", { cwd: "/repo", line: 12 })).toEqual([
      "tern",
      "open",
      "--",
      "/repo/-flag.ts:12",
    ]);
    expect(buildTernOpenPathArgs("-flag.sqlite", { cwd: "/repo", placement: "beside" })).toEqual([
      "tern",
      "db",
      "--split",
      "right",
      "--",
      "/repo/-flag.sqlite",
    ]);
  });

  test("strips C1 control chars in sanitizeOscText and encodes # and ? in file URIs and OSC 7", () => {
    expect(sanitizeOscText("hello\x1b\x7f\u0085\u009bworld\t!", 64)).toBe("helloworld !");
    expect(toFileHref("/repo/a#1?b=2.ts", null, 7)).toBe("file:///repo/a%231%3Fb=2.ts#L7");
    expect(formatOsc7("/repo/dir#1?v=2", "myhost")).toBe(
      "\x1b]7;file://myhost/repo/dir%231%3Fv=2\x1b\\",
    );
  });
});
