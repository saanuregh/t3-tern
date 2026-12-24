import { Node, type JsonObject, type JSX } from "@stencil-hq/tern";

/**
 * Clones a Tern JSX `Node` with extra wire props supported by Tern 1.0.3
 * (such as `chatPart`, `live`, `composerPart`, `hostChips`, `markdown`, `folded`,
 * `anchor`, `density`, `level`, `links`, and `omp.tray` props) that are not yet
 * declared on `@stencil-hq/tern@1.0.3`'s TypeScript prop interfaces.
 *
 * Uses explicit key copy into a fresh dictionary rather than object spread over unknown
 * shapes so Bun's AOT compiler keeps downstream property lookups monomorphic.
 */
export function withTspProps(element: JSX.Element, extra: JsonObject): JSX.Element {
  const raw = element as unknown as Node;
  if (!(raw instanceof Node)) return element;
  const merged: Record<string, unknown> = {};
  const base = raw.props as Record<string, unknown>;
  for (const k of Object.keys(base)) {
    merged[k] = base[k];
  }
  for (const k of Object.keys(extra)) {
    merged[k] = extra[k];
  }
  return new Node(
    raw.kind,
    merged as JsonObject,
    raw.children,
    raw.handlers,
    raw.slots,
  ) as unknown as JSX.Element;
}
