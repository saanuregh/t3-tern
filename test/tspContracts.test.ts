import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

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
          if (!val.startsWith("provider:") && !VALID_ICONS.has(val)) {
            violations.push(`${rel}:${idx + 1} invalid icon "${val}"`);
          }
        }
      });
    }

    expect(violations).toEqual([]);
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
