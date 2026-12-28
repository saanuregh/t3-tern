import { describe, expect, test } from "bun:test";
import { Node } from "@stencil-hq/tern";
import type { T3Backend } from "../src/t3/backend.ts";
import type {
  OrchestrationV2ProjectedTurnItem,
  OrchestrationV2ThreadProjection,
  OrchestrationV2TurnItem,
} from "../src/t3/contracts.ts";
import { createItemDetailManager } from "../src/ui/thread/itemDetails.ts";
import { TurnItemRenderCache } from "../src/ui/turn/cache.ts";
import type { TurnItemRenderCallbacks } from "../src/ui/turn/renderTurnItem.tsx";

/** A finished item as T3 Code sends it: the output or diff is withheld until `getTurnItem`. */
function makeRow(
  id: string,
  item: Record<string, unknown>,
  sourceThreadId = "t1",
): OrchestrationV2ProjectedTurnItem {
  return {
    position: 0,
    visibility: "local",
    sourceThreadId,
    sourceItemId: id,
    item: {
      id: `local-${id}`,
      threadId: "t1",
      runId: "r1",
      nodeId: "n1",
      ordinal: 1,
      status: "completed",
      updatedAt: "2026-12-28T10:00:00.000Z",
      ...item,
    },
  } as unknown as OrchestrationV2ProjectedTurnItem;
}

const command = (id: string, extra: Record<string, unknown> = {}, sourceThreadId?: string) =>
  makeRow(
    id,
    { type: "command_execution", input: "bun test", exitCode: 0, outputOmitted: true, ...extra },
    sourceThreadId,
  );

type Reply = OrchestrationV2TurnItem | null | Error;

/** Drives the manager and the real transcript renderer the way the thread pane does. */
function makePane(
  rows: OrchestrationV2ProjectedTurnItem[],
  reply: (itemId: string) => Reply | Promise<Reply>,
) {
  const calls: { readonly threadId: string; readonly itemId: string }[] = [];
  const collapsedOverrides = new Map<string, boolean>();
  const cache = new TurnItemRenderCache();
  const liveCommandOutputs = new Map<string, string>();
  const state = { updates: 0 };
  const manager = createItemDetailManager({
    client: {
      getTurnItem: async (threadId: string, itemId: string) => {
        calls.push({ threadId, itemId });
        const res = await reply(itemId);
        if (res instanceof Error) throw res;
        return res;
      },
    } as unknown as T3Backend,
    onUpdate: () => {
      state.updates += 1;
    },
  });
  const sync = () =>
    manager.sync(
      { visibleTurnItems: rows } as unknown as OrchestrationV2ThreadProjection,
      (id) => collapsedOverrides.get(`ti_${id}`) === false && !liveCommandOutputs.get(id),
    );
  return {
    calls,
    collapsedOverrides,
    liveCommandOutputs,
    manager,
    rows,
    state,
    sync,
    nodes: () =>
      cache.renderList(
        rows,
        {
          authorLabel: "Claude",
          collapsedOverrides,
          questionDrafts: new Map(),
          liveCommandOutputs,
          itemDetails: manager.itemDetails,
          onToggleCollapse: () => {},
          onApprovalDecision: () => {},
          onQuestionChange: () => {},
          onQuestionSubmit: () => {},
          onOpenSubagentThread: () => {},
        } satisfies TurnItemRenderCallbacks,
        0,
      ),
    toggle(id: string, collapsed: boolean) {
      collapsedOverrides.set(`ti_${id}`, collapsed);
      sync();
    },
    text(): string {
      return JSON.stringify(this.nodes().map((n) => (n as unknown as Node).toJSON()));
    },
  };
}

const withBody = (row: OrchestrationV2ProjectedTurnItem, body: Record<string, unknown>) =>
  ({ ...row.item, outputOmitted: undefined, ...body }) as unknown as OrchestrationV2TurnItem;

describe("withheld turn item bodies", () => {
  test("expanding a finished command, tool, or edit fetches and shows its body once", async () => {
    const cmd = command("cmd");
    const tool = makeRow("tool", {
      type: "dynamic_tool",
      toolName: "mcp__db__query",
      input: { summary: "select…" },
      outputOmitted: true,
    });
    const edit = makeRow("edit", { type: "file_change", fileName: "src/a.ts", operation: "edit" });
    const bodies: Record<string, OrchestrationV2TurnItem> = {
      cmd: withBody(cmd, { output: "193 pass" }),
      tool: withBody(tool, { input: { sql: "select 1" }, output: { rows: ["alpha"] } }),
      edit: withBody(edit, { diffStr: "@@ -1 +1 @@\n-old line\n+new line" }),
    };
    const pane = makePane([cmd, tool, edit], (id) => bodies[id]!);

    // Collapsed rows cost nothing, but must offer the expander.
    pane.sync();
    expect(pane.calls).toEqual([]);
    const head = () => (pane.nodes()[0] as unknown as Node).toJSON().p;
    expect(head()?.collapsible).toBe(true);
    // With a preview, Tern opens the row without a toggle event and the fetch never starts.
    expect(head()?.preview).toBeUndefined();

    for (const id of ["cmd", "tool", "edit"]) pane.toggle(id, false);
    await Bun.sleep(5);
    const shown = pane.text();
    for (const needle of ["193 pass", "select 1", "alpha", "new line"]) {
      expect(shown).toContain(needle);
    }

    pane.toggle("cmd", true);
    expect(head()?.preview).toEqual({ tail: 6 });
    pane.toggle("cmd", false);
    await Bun.sleep(5);
    expect(pane.calls.length).toBe(3);
  });

  test("explains a slow, missing, or failed body, and retries after collapsing", async () => {
    let reply: Reply | Promise<Reply> = Bun.sleep(350).then(() => null);
    const pane = makePane([command("cmd")], () => reply);

    pane.toggle("cmd", false);
    await Bun.sleep(50);
    expect(pane.text()).not.toContain("Loading output");
    await Bun.sleep(270);
    expect(pane.text()).toContain("Loading output");
    await Bun.sleep(80);
    expect(pane.text()).toContain("This output is no longer available.");

    // A changed item is fetched again.
    reply = new Error("socket closed");
    const changed = command("cmd", { updatedAt: "2026-12-28T10:05:00.000Z" });
    pane.rows[0] = changed;
    pane.sync();
    await Bun.sleep(5);
    expect(pane.text()).toContain("Couldn't load the output: socket closed");
    pane.sync();
    await Bun.sleep(5);
    expect(pane.calls.length).toBe(2);

    reply = withBody(changed, { output: "second try" });
    pane.toggle("cmd", true);
    pane.toggle("cmd", false);
    await Bun.sleep(5);
    expect(pane.text()).toContain("second try");
  });

  test("asks the thread a forked row came from, and skips running or already streamed commands", async () => {
    const forked = command("forked", {}, "parent");
    const running = command("running", { status: "running" });
    const streamed = command("streamed");
    const pane = makePane([forked, running, streamed], () => null);
    pane.liveCommandOutputs.set("streamed", "already here");

    for (const row of pane.rows) pane.toggle(row.sourceItemId, false);
    await Bun.sleep(5);
    expect(pane.calls).toEqual([{ threadId: "parent", itemId: "forked" }]);
  });

  test("limits parallel fetches and drops answers after leaving the thread", async () => {
    const release: (() => void)[] = [];
    const rows = Array.from({ length: 10 }, (_, i) => command(`c${i}`));
    const pane = makePane(rows, async () => {
      await new Promise<void>((done) => release.push(done));
      return withBody(rows[0]!, { output: "late" });
    });
    for (const row of rows) pane.collapsedOverrides.set(`ti_${row.sourceItemId}`, false);
    pane.sync();
    expect(pane.calls.length).toBe(4);

    release.shift()!();
    await Bun.sleep(5);
    expect(pane.calls.length).toBe(5);

    const { updates } = pane.state;
    pane.manager.clear();
    for (const done of release) done();
    await Bun.sleep(5);
    expect(pane.manager.itemDetails.size).toBe(0);
    expect(pane.state.updates).toBe(updates);
    expect(pane.calls.length).toBe(5);
  });
});
