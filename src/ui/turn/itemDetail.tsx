/** @jsxImportSource @stencil-hq/tern */
import type { JSX } from "@stencil-hq/tern";
import type { OrchestrationV2TurnItem } from "../../t3/contracts.ts";

/** The on-demand body of an item whose output or diff T3 Code withheld. */
export type TurnItemDetail =
  | { readonly status: "loading" }
  | { readonly status: "ready"; readonly item: OrchestrationV2TurnItem }
  | { readonly status: "unavailable" }
  | { readonly status: "failed"; readonly error: string };

/** The fetched copy of `item`, or `item` itself until there is one. */
export function withFetchedBody<T extends OrchestrationV2TurnItem>(
  item: T,
  detail: TurnItemDetail | undefined,
): T {
  return detail?.status === "ready" && detail.item.type === item.type ? (detail.item as T) : item;
}

/** Why a fetch brought no body, or `null` while there is nothing to explain. */
export function describeMissingBody(
  detail: TurnItemDetail | undefined,
  subject: "output" | "diff",
): string | null {
  switch (detail?.status) {
    case "unavailable":
      return `This ${subject} is no longer available.`;
    case "failed":
      return `Couldn't load the ${subject}: ${detail.error}.`;
    default:
      return null;
  }
}

/** One muted line in place of a body that is not there; `null` while a fast fetch is under way. */
export function renderItemDetailNotice(
  detail: TurnItemDetail | undefined,
  subject: "output" | "diff",
): JSX.Element | null {
  if (!detail) return null;
  let text: string;
  switch (detail.status) {
    case "loading":
      text = `Loading ${subject}…`;
      break;
    case "ready":
      text = `No ${subject} was recorded.`;
      break;
    case "unavailable":
      text = describeMissingBody(detail, subject)!;
      break;
    case "failed":
      text = `${describeMissingBody(detail, subject)} Collapse and expand to retry.`;
      break;
  }
  return (
    <text key="detail_notice" tone={detail.status === "failed" ? "error" : "muted"}>
      {text}
    </text>
  );
}
