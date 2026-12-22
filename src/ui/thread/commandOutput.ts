import type { T3Backend, T3SubscriptionHandle } from "../../t3/backend.ts";
import type { OrchestrationV2ThreadProjection, ThreadId, TurnItemId } from "../../t3/contracts.ts";
import {
  appendTerminalOutput,
  EMPTY_TERMINAL_OUTPUT,
  type TerminalOutputState,
} from "../../t3/helpers.ts";

export interface CommandOutputManagerDeps {
  readonly client: T3Backend;
  readonly getActiveThreadId: () => ThreadId | null;
  readonly onUpdate: () => void;
}

export interface CommandOutputManager {
  readonly liveCommandOutputs: Map<string, string>;
  clear(): void;
  sync(
    activeThreadId: ThreadId | null,
    projection: OrchestrationV2ThreadProjection | null | undefined,
    collapsedOverrides: ReadonlyMap<string, boolean>,
  ): void;
}

export function createCommandOutputManager(deps: CommandOutputManagerDeps): CommandOutputManager {
  const subs = new Map<string, T3SubscriptionHandle>();
  const states = new Map<string, TerminalOutputState>();
  const liveCommandOutputs = new Map<string, string>();

  const clear = (): void => {
    for (const sub of subs.values()) {
      void sub.close().catch(() => {});
    }
    subs.clear();
    states.clear();
    liveCommandOutputs.clear();
  };

  const sync = (
    activeThreadId: ThreadId | null,
    projection: OrchestrationV2ThreadProjection | null | undefined,
    collapsedOverrides: ReadonlyMap<string, boolean>,
  ): void => {
    const rows = projection?.visibleTurnItems;
    if (!activeThreadId || !rows || !deps.client.subscribeCommandOutput) {
      if (subs.size > 0) clear();
      return;
    }

    const wanted = new Set<string>();
    for (const row of rows) {
      if (row.item.type !== "command_execution") continue;
      const st = row.item.status;
      const isRunning = st === "running" || st === "pending" || st === "waiting";
      if (!isRunning) continue;
      const key = `ti_${row.sourceItemId}`;
      const collapsed = collapsedOverrides.get(key) ?? false;
      if (!collapsed) {
        wanted.add(row.sourceItemId);
      }
    }

    for (const [itemId, sub] of subs) {
      if (!wanted.has(itemId)) {
        subs.delete(itemId);
        void sub.close().catch(() => {});
      }
    }

    for (const itemId of wanted) {
      if (subs.has(itemId)) continue;
      const tid = activeThreadId;
      const sub = deps.client.subscribeCommandOutput(tid, itemId as TurnItemId, {
        onFrame: (frame) => {
          if (deps.getActiveThreadId() !== tid) return;
          const prev =
            frame.kind === "replace"
              ? EMPTY_TERMINAL_OUTPUT
              : (states.get(itemId) ?? EMPTY_TERMINAL_OUTPUT);
          const next = appendTerminalOutput(prev, frame.text);
          states.set(itemId, next);
          liveCommandOutputs.set(itemId, next.text);
          if (!frame.running) {
            const doneSub = subs.get(itemId);
            if (doneSub) {
              subs.delete(itemId);
              void doneSub.close().catch(() => {});
            }
          }
          deps.onUpdate();
        },
        onError: () => {
          subs.delete(itemId);
        },
      });
      subs.set(itemId, sub);
    }
  };

  return {
    liveCommandOutputs,
    clear,
    sync,
  };
}
