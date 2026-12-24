import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { resolveProviderVisual } from "../src/t3/inbox.ts";

const REPO_ROOT = join(import.meta.dir, "..");
const PROPS_DTS = readFileSync(
  join(REPO_ROOT, "node_modules/@stencil-hq/tern/dist/props.d.ts"),
  "utf8",
);

function parseUnionLiterals(typeName: string): Set<string> {
  const m = PROPS_DTS.match(new RegExp(`export type ${typeName} = ([^;]+);`));
  if (!m?.[1]) throw new Error(`Could not parse ${typeName} from @stencil-hq/tern props.d.ts`);
  return new Set([...m[1].matchAll(/'([^']+)'/g)].map((hit) => hit[1]!));
}

const VALID_ICONS = parseUnionLiterals("IconName");
const VALID_TONES = parseUnionLiterals("Tone");
const VALID_SPAN_TOKENS = parseUnionLiterals("SpanToken");
const VALID_BUTTON_VARIANTS = parseUnionLiterals("ButtonVariant");

function walkFiles(dir: string, extRe: RegExp, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walkFiles(full, extRe, out);
    else if (extRe.test(entry.name)) out.push(full);
  }
  return out;
}

describe("Tern TSP & Luau static contracts", () => {
  test("every icon literal in src/ui and plugin/*.luau is a valid Tern IconName", () => {
    const violations: string[] = [];
    const tsFiles = walkFiles(join(REPO_ROOT, "src/ui"), /\.(ts|tsx)$/);
    for (const file of tsFiles) {
      const rel = file.slice(REPO_ROOT.length + 1);
      const lines = readFileSync(file, "utf8").split("\n");
      lines.forEach((line, idx) => {
        for (const m of line.matchAll(/\bicon\s*(?:=|:)\s*"([^"]+)"/g)) {
          const val = m[1]!;
          if (!val.startsWith("provider:") && !VALID_ICONS.has(val)) {
            violations.push(`${rel}:${idx + 1} invalid icon "${val}"`);
          }
        }
        const icEl = line.match(/<icon\b[^>]*\bname="([^"]+)"/);
        if (icEl?.[1] && !icEl[1].startsWith("provider:") && !VALID_ICONS.has(icEl[1])) {
          violations.push(`${rel}:${idx + 1} invalid <icon name="${icEl[1]}">`);
        }
      });
    }

    const luauFiles = walkFiles(join(REPO_ROOT, "plugin"), /\.luau$/).filter(
      (f) => !f.endsWith(".d.luau"),
    );
    for (const file of luauFiles) {
      const rel = file.slice(REPO_ROOT.length + 1);
      const lines = readFileSync(file, "utf8").split("\n");
      lines.forEach((line, idx) => {
        for (const m of line.matchAll(/\bicon\s*=\s*"([^"]+)"/g)) {
          const val = m[1]!;
          if (val.startsWith("provider:")) {
            violations.push(
              `${rel}:${idx + 1} colon provider icon "${val}" faults in ui.icon; use "${val.replace(/^provider:/, "provider-")}"`,
            );
          } else if (!val.startsWith("provider-") && !VALID_ICONS.has(val)) {
            violations.push(`${rel}:${idx + 1} invalid icon "${val}"`);
          }
        }
      });
    }

    expect(violations).toEqual([]);
  });

  test("sidebar, composer, and model picker share native Tern provider icons without forked SVGs", () => {
    const panelSrc = readFileSync(join(REPO_ROOT, "plugin/inbox_panel.luau"), "utf8");
    expect(panelSrc).not.toContain("PROVIDER_SVGS");
    expect(panelSrc).not.toContain("<svg");

    const allowlistBlock = panelSrc.match(/local NATIVE_PROVIDER_ICONS[\s\S]*?\n\}/)?.[0] ?? "";
    const sidebarIcons = new Set(
      [...allowlistBlock.matchAll(/\["(provider-[a-z0-9-]+)"\]\s*=\s*true/g)].map((m) => m[1]!),
    );
    expect(sidebarIcons.size).toBeGreaterThanOrEqual(8);

    const drivers = [
      "claudeAgent",
      "anthropic",
      "antigravity",
      "codex",
      "openai",
      "gemini",
      "google",
      "copilot",
      "cursor",
      "opencode",
      "kiro",
    ];
    for (const driver of drivers) {
      const { icon } = resolveProviderVisual(driver);
      expect(icon.startsWith("provider:")).toBe(true);
      const canonical = icon.replace(/^provider:/, "provider-");
      expect(sidebarIcons.has(canonical)).toBe(true);
    }

    const modalsSrc = readFileSync(join(REPO_ROOT, "src/ui/overlays/modals.tsx"), "utf8");
    expect(modalsSrc).toContain("resolveProviderVisual");
    expect(modalsSrc).not.toContain('"provider:anthropic"');

    // Tern renders built-in `provider-*` icons in sidebar.panel as `<img>`, so CSS must constrain
    // both `svg` and `img` inside `.t3p-prov-ico` to keep sidebar icons from blowing up to 24x24+.
    const panelCss = readFileSync(join(REPO_ROOT, "plugin/inbox_panel.css"), "utf8");
    expect(panelCss).toMatch(/\.t3p-prov-ico\s+img\b/);
    expect(panelCss).toContain("box-shadow: 0 0 0 1.5px var(--t3p-card-bg");

    // Composer must render T3 Code's composite provider logo + inline overlapping CL/CP pill.
    const renderSrc = readFileSync(join(REPO_ROOT, "src/ui/thread/render.tsx"), "utf8");
    expect(renderSrc).toContain("providerVisual.mark");
    const composerSrc = readFileSync(join(REPO_ROOT, "src/ui/thread/composer.tsx"), "utf8");
    expect(composerSrc).toContain('role="t3.composer.prov"');
    expect(composerSrc).toContain('role="t3.composer.pmark"');
    expect(composerSrc).not.toContain('role="t3.composer.pmark_ic"');
  });

  test("every TSP tone, dot, SpanToken, and button variant in src/ui is valid", () => {
    const violations: string[] = [];
    const tsFiles = walkFiles(join(REPO_ROOT, "src/ui"), /\.(ts|tsx)$/);
    for (const file of tsFiles) {
      const rel = file.slice(REPO_ROOT.length + 1);
      // src/ui/keys/ask.ts defines an internal AskOption.tone ("primary" | "danger") mapped to ButtonVariant
      const isInternalAsk = rel === "src/ui/keys/ask.ts";
      const lines = readFileSync(file, "utf8").split("\n");
      lines.forEach((line, idx) => {
        if (!isInternalAsk) {
          for (const m of line.matchAll(/\b(?:tone|dot)\s*(?:=|:)\s*"([^"]+)"/g)) {
            const val = m[1]!;
            if (!VALID_TONES.has(val)) {
              violations.push(`${rel}:${idx + 1} invalid tone/dot "${val}"`);
            }
          }
          if (/\b(?:tone|dot)\s*[:=?]/.test(line)) {
            const cleaned = line
              .replace(/\b(?:key|name|icon|role|id)\s*=\s*"[^"]*"/g, "")
              .replace(/(?:===|!==|case)\s*"(?:warn|ok|bad|err)"/g, "");
            for (const bad of ["warn", "ok", "bad", "err"]) {
              if (new RegExp(`["']${bad}["']`).test(cleaned)) {
                violations.push(`${rel}:${idx + 1} suspect tone/dot "${bad}" in: ${line.trim()}`);
              }
            }
          }
        }
        if (/<button\b/.test(line)) {
          const m = line.match(/\bvariant="([^"]+)"/);
          if (m?.[1] && !VALID_BUTTON_VARIANTS.has(m[1])) {
            violations.push(`${rel}:${idx + 1} invalid button variant "${m[1]}"`);
          }
        }
        for (const m of line.matchAll(/\bs:\s*\[([^\]]+)\]/g)) {
          for (const sm of m[1]!.matchAll(/"([^"]+)"/g)) {
            if (!VALID_SPAN_TOKENS.has(sm[1]!)) {
              violations.push(`${rel}:${idx + 1} invalid SpanToken "${sm[1]}"`);
            }
          }
        }
      });
    }

    expect(violations).toEqual([]);
  });
});
