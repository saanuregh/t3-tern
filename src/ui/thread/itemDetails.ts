import type { T3Backend } from "../../t3/backend.ts";
import type {
  OrchestrationV2ProjectedTurnItem,
  OrchestrationV2ThreadProjection,
  OrchestrationV2TurnItem,
} from "../../t3/contracts.ts";
import type { TurnItemDetail } from "../turn/itemDetail.tsx";

/** "Expand all tools" can ask for hundreds of bodies at once. */
const MAX_CONCURRENT_FETCHES = 4;
/** Fast answers never flash a loading line. */
const LOADING_NOTICE_DELAY_MS = 300;

const SETTLED_STATUSES: ReadonlySet<string> = new Set([
  "completed",
  "failed",
  "cancelled",
  "interrupted",
]);

/** T3 Code sends finished items without their output or diff; `getTurnItem` returns the full item. */
function isBodyWithheld(item: OrchestrationV2TurnItem): boolean {
  if (!SETTLED_STATUSES.has(item.status)) return false;
  switch (item.type) {
    case "command_execution":
    case "dynamic_tool":
      return item.outputOmitted === true;
    case "file_change":
      // Diffs are stripped without a flag; a failed edit keeps a clipped one.
      return !item.newStr && (!item.diffStr || item.status === "failed");
    default:
      return false;
  }
}

export interface ItemDetailManagerDeps {
  readonly client: Pick<T3Backend, "getTurnItem">;
  readonly onUpdate: () => void;
}

export interface ItemDetailManager {
  /** Fetched bodies and fetch states, keyed by `row.sourceItemId`. */
  readonly itemDetails: ReadonlyMap<string, TurnItemDetail>;
  clear(): void;
  /** Fetches the withheld body of every row the user expanded. */
  sync(
    projection: OrchestrationV2ThreadProjection | null | undefined,
    collapsedOverrides: ReadonlyMap<string, boolean>,
    liveCommandOutputs: ReadonlyMap<string, string>,
  ): void;
}

export function createItemDetailManager(deps: ItemDetailManagerDeps): ItemDetailManager {
  const itemDetails = new Map<string, TurnItemDetail>();
  /** Item revision each fetch was made for, so an item that changes afterwards is fetched again. */
  const revisions = new Map<string, string>();
  let wanted = new Map<string, OrchestrationV2ProjectedTurnItem>();
  let running = 0;
  /** Bumped by `clear`, so answers for a thread the user left are dropped. */
  let generation = 0;

  const fetchDetail = async (row: OrchestrationV2ProjectedTurnItem): Promise<void> => {
    const id = row.sourceItemId;
    const revision = String(row.item.updatedAt);
    const startedIn = generation;
    const isCurrent = () => startedIn === generation && revisions.get(id) === revision;
    revisions.set(id, revision);
    running += 1;
    const loadingTimer = setTimeout(() => {
      if (!isCurrent() || itemDetails.get(id)?.status === "ready") return;
      itemDetails.set(id, { status: "loading" });
      deps.onUpdate();
    }, LOADING_NOTICE_DELAY_MS);
    let detail: TurnItemDetail;
    try {
      const item = await deps.client.getTurnItem!(row.sourceThreadId, id);
      detail = item ? { status: "ready", item } : { status: "unavailable" };
    } catch (err) {
      detail = { status: "failed", error: err instanceof Error ? err.message : String(err) };
    } finally {
      clearTimeout(loadingTimer);
      running -= 1;
    }
    if (isCurrent()) {
      itemDetails.set(id, detail);
      deps.onUpdate();
    }
    startNext();
  };

  const startNext = (): void => {
    for (const [id, row] of wanted) {
      if (running >= MAX_CONCURRENT_FETCHES) return;
      wanted.delete(id);
      void fetchDetail(row);
    }
  };

  return {
    itemDetails,
    clear() {
      generation += 1;
      wanted.clear();
      revisions.clear();
      itemDetails.clear();
    },
    sync(projection, collapsedOverrides, liveCommandOutputs) {
      if (!deps.client.getTurnItem) return;
      const next = new Map<string, OrchestrationV2ProjectedTurnItem>();
      const rows = projection?.visibleTurnItems ?? [];
      // Newest first: the reader is usually at the end of the transcript.
      for (let i = rows.length - 1; i >= 0; i -= 1) {
        const row = rows[i]!;
        const id = row.sourceItemId;
        if (collapsedOverrides.get(`ti_${id}`) !== false) {
          // Collapsing and expanding again retries a failed fetch.
          if (itemDetails.get(id)?.status === "failed") {
            itemDetails.delete(id);
            revisions.delete(id);
          }
          continue;
        }
        if (!isBodyWithheld(row.item) || liveCommandOutputs.get(id)) continue;
        if (revisions.get(id) !== String(row.item.updatedAt)) next.set(id, row);
      }
      wanted = next;
      startNext();
    },
  };
}
