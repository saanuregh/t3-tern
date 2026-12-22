import { describe, expect, test } from "bun:test";
import type { ProjectEntry } from "../src/t3/contracts.ts";

import type { ModelChoice } from "../src/t3/backend.ts";
import { createDraft } from "../src/ui/composer/draft.ts";
import {
  applyMentionInsertion,
  buildMentionCandidates,
  findActiveMention,
  scoreFuzzyMatch,
} from "../src/ui/composer/mentions.ts";

describe("composer triggers (@ files/models, / commands, $ skills)", () => {
  test("detects active @, /, and $ queries before caret and ignores email addresses", () => {
    expect(findActiveMention("check @src/cli", 14)).toEqual({
      trigger: "@",
      start: 6,
      end: 14,
      query: "src/cli",
    });
    expect(findActiveMention("@", 1)).toEqual({ trigger: "@", start: 0, end: 1, query: "" });
    expect(findActiveMention("/com", 4)).toEqual({ trigger: "/", start: 0, end: 4, query: "com" });
    expect(findActiveMention("/", 1)).toEqual({ trigger: "/", start: 0, end: 1, query: "" });
    expect(findActiveMention("run $sr-ui", 10)).toEqual({
      trigger: "$",
      start: 4,
      end: 10,
      query: "sr-ui",
    });
    expect(findActiveMention("$", 1)).toEqual({ trigger: "$", start: 0, end: 1, query: "" });
    expect(findActiveMention("user@example.com", 16)).toBeNull();
    expect(findActiveMention("hello world", 11)).toBeNull();
  });

  test("builds / slash commands (provider + built-in) and $ skills candidates", () => {
    const slashCommands = [
      { name: "compact", description: "Compact conversation context" },
      { name: "sr-review", description: "Review the diff" },
    ];
    const skills = [
      {
        name: "sr-ui",
        path: "/skills/sr-ui/SKILL.md",
        description: "UI polish rules",
        enabled: true,
      },
      {
        name: "disabled-skill",
        path: "/skills/disabled/SKILL.md",
        description: "Hidden",
        enabled: false,
      },
    ];

    const cmdHits = buildMentionCandidates({
      trigger: "/",
      query: "",
      files: [],
      models: [],
      slashCommands,
      skills,
    });
    expect(cmdHits.map((c) => c.label)).toContain("/compact");
    expect(cmdHits.map((c) => c.label)).toContain("/plan");
    expect(cmdHits.find((c) => c.label === "/plan")?.builtInAction).toBe("toggle-plan");
    expect(cmdHits.find((c) => c.label === "/fork")?.builtInAction).toBe("fork-thread");
    expect(cmdHits.find((c) => c.label === "/pin")?.builtInAction).toBe("toggle-pin");
    expect(cmdHits.find((c) => c.label === "/settle")?.builtInAction).toBe("toggle-settle");
    expect(cmdHits.find((c) => c.label === "/stop")?.builtInAction).toBe("stop-run");
    expect(cmdHits.find((c) => c.label === "/unread")?.builtInAction).toBe("mark-unread");

    const skillHits = buildMentionCandidates({
      trigger: "$",
      query: "sr",
      files: [],
      models: [],
      slashCommands,
      skills,
    });
    expect(skillHits.map((c) => c.label)).toEqual(["$sr-ui", "$sr-review"]);
  });

  test("combines matching files and ready models and inserts cleanly", () => {
    const files: ProjectEntry[] = [
      { path: "src/cli.tsx", kind: "file" },
      { path: "src/ui/threadPane.tsx", kind: "file" },
    ];
    const models: ModelChoice[] = [
      {
        id: "p1::claude-opus",
        providerInstanceId: "p1" as never,
        providerLabel: "Claude",
        driver: "claudeAgent",
        model: "claude-opus",
        name: "Claude Opus",
        ready: true,
      },
      {
        id: "p2::offline-model",
        providerInstanceId: "p2" as never,
        providerLabel: "Offline",
        driver: "pi",
        model: "offline-model",
        name: "Offline",
        ready: false,
      },
    ];

    const fileHits = buildMentionCandidates({ query: "cli", files, models });
    expect(fileHits.map((c) => c.label)).toEqual(["src/cli.tsx"]);

    const modelHits = buildMentionCandidates({ query: "opus", files, models });
    expect(modelHits.map((c) => c.label)).toEqual(["claude-opus"]);

    const draft = createDraft("inspect @cli please");
    draft.cursor = 12;
    const active = findActiveMention(draft.text, draft.cursor)!;
    applyMentionInsertion(draft, active, fileHits[0]!);
    expect(draft.text).toBe("inspect @src/cli.tsx  please");
    expect(draft.cursor).toBe(21);
  });

  test("ranks fuzzy subsequence matches and exposes /fold built-in command", () => {
    expect(scoreFuzzyMatch("settle", "stl")).toBeGreaterThan(0);
    expect(scoreFuzzyMatch("settle", "set")).toBeGreaterThan(scoreFuzzyMatch("settle", "stl"));
    expect(scoreFuzzyMatch("settle", "xyz")).toBe(0);

    const hits = buildMentionCandidates({
      trigger: "/",
      query: "fld",
      files: [],
      models: [],
    });
    expect(hits.some((c) => c.label === "/fold" && c.builtInAction === "toggle-fold-all")).toBe(
      true,
    );
  });
});
