import { Node } from "@stencil-hq/tern";
import { describe, expect, test } from "bun:test";
import type {
  EnvironmentId,
  NodeId,
  OrchestrationV2RemoteTaskChild,
  OrchestrationV2Subagent,
  OrchestrationV2ThreadProjection,
  ThreadId,
} from "../src/t3/contracts.ts";
import { dispatchThreadModalKey, type ThreadModalKeyContext } from "../src/ui/keys/sheets.ts";
import {
  formatSubagentRows,
  renderMinimalSubagentStrip,
  renderSubagentsSheet,
} from "../src/ui/overlays/subagentViews.tsx";
import { buildTernThreadOpenArgs } from "../src/ui/tern/ternBlocks.ts";

describe("peer-linked remote subagents", () => {
  const remoteChild: OrchestrationV2RemoteTaskChild = {
    environmentId: "env_prod" as EnvironmentId,
    threadId: "thr_remote_1" as ThreadId,
    label: "prod-vps",
    title: "Audit prod logs",
  };

  const remoteSubagent: OrchestrationV2Subagent = {
    id: "sub_remote_1" as NodeId,
    origin: "app_owned",
    driver: "claudeAgent",
    prompt: "Check production error spikes",
    result: null,
    status: "running",
    childThreadId: null,
    remoteChild,
  };

  test("resolves remoteChild title and label in formatted subagent rows and strip/sheet", () => {
    const rows = formatSubagentRows([remoteSubagent]);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.title).toBe("Audit prod logs");
    expect(rows[0]?.childThreadId).toBeNull();
    expect(rows[0]?.remoteChild).toEqual(remoteChild);

    const projection = {
      subagents: [remoteSubagent],
    } as unknown as OrchestrationV2ThreadProjection;
    const strip = renderMinimalSubagentStrip({
      projection,
      onOpenSheet: () => {},
      onOpenChildThread: () => {},
      onOpenRemoteChild: () => {},
    });
    expect(JSON.stringify(strip)).toContain("prod-vps");

    const sheet = renderSubagentsSheet({
      projection,
      filter: "all",
      onFilter: () => {},
      onToggleExpand: () => {},
      onOpenChildThread: () => {},
      onOpenRemoteChild: () => {},
      onClose: () => {},
    });
    expect(JSON.stringify(sheet)).toContain("prod-vps");
  });

  test("Enter on a remote subagent in the Agents modal opens it via openRemoteSubagent", () => {
    const opened: OrchestrationV2RemoteTaskChild[] = [];
    let modal: string = "agents";
    const ctx = {
      activeModal: "agents",
      setModal: (m: string) => {
        modal = m;
      },
      render: () => {},
      ui: { agentsFilter: "all", agentsSelectedId: remoteSubagent.id, agentsExpandedId: null },
      sheets: {},
      projects: [],
      availableModels: [],
      getSubagents: () => [remoteSubagent],
      openRemoteSubagent: (r: OrchestrationV2RemoteTaskChild) => {
        opened.push(r);
      },
      selectThread: async () => {},
    } as unknown as ThreadModalKeyContext;

    const handled = dispatchThreadModalKey({ name: "enter" } as never, ctx);
    expect(handled).toBe(true);
    expect(modal).toBe("none");
    expect(opened).toEqual([remoteChild]);
  });

  test("the Agents modal keys follow the drawn order and move the highlight", () => {
    const sub = (id: string, status: string, minute: number) =>
      ({
        ...remoteSubagent,
        id,
        status,
        prompt: `Task ${id}`,
        remoteChild: null,
        childThreadId: `child_${id}`,
        startedAt: `2026-12-21T10:0${minute}:00.000Z`,
      }) as never;
    // Server order differs from the drawn order: working, failed, then done
    const subagents = [sub("done", "completed", 1), sub("failed", "failed", 2)];
    subagents.push(sub("working", "running", 3));
    const ui = {
      agentsFilter: "all" as const,
      agentsSelectedId: undefined as string | undefined,
      agentsExpandedId: null,
    };
    let drawnIds: string[] = [];
    const stopped: string[] = [];
    const revealed: string[] = [];
    const ctx = {
      activeModal: "agents",
      setModal: () => {},
      render: () => {},
      revealNode: (id: string) => revealed.push(id),
      stopChildThread: (id: string) => stopped.push(id),
      ui,
      sheets: {},
      projects: [],
      availableModels: [],
      getSubagents: () => subagents,
    } as unknown as ThreadModalKeyContext;
    const nodeIds = (node: Node, parent: string): string[] => {
      const id = `${parent}.${String(node.props["key"])}`;
      return [id, ...node.children.flatMap((c) => (c instanceof Node ? nodeIds(c, id) : []))];
    };
    const highlighted = () => {
      const sheet = renderSubagentsSheet({
        projection: { subagents } as never,
        filter: ui.agentsFilter,
        selectedId: ui.agentsSelectedId,
        onFilter: () => {},
        onToggleExpand: () => {},
        onOpenChildThread: () => {},
        onClose: () => {},
      });
      drawnIds = nodeIds(sheet as unknown as Node, "layer");
      const json = JSON.stringify(sheet);
      const row = json.indexOf("t3.agents.row-sel");
      expect(json.indexOf("t3.agents.row-sel", row + 1)).toBe(-1);
      return /Task (\w+)/.exec(json.slice(row))?.[1];
    };

    expect(highlighted()).toBe("working");
    dispatchThreadModalKey({ name: "x", ctrl: true } as never, ctx);
    expect(stopped).toEqual(["child_working"]);

    dispatchThreadModalKey({ name: "down" } as never, ctx);
    expect(highlighted()).toBe("failed");
    expect(drawnIds).toContain(revealed.at(-1)!);
    dispatchThreadModalKey({ name: "down" } as never, ctx);
    expect(highlighted()).toBe("done");
  });

  test("buildTernThreadOpenArgs constructs pinned split argv targeting remote env", () => {
    expect(
      buildTernThreadOpenArgs("thr_remote_1", {
        environmentId: "env_prod",
        placement: "beside",
        t3TernBin: "/usr/local/bin/t3-tern",
        env: { TERN_EXE: "/opt/tern/tern", TERN_PANE: "7" },
      }),
    ).toEqual([
      "/opt/tern/tern",
      "split",
      "7",
      "right",
      "--",
      "/usr/local/bin/t3-tern",
      "thread",
      "thr_remote_1",
      "--pinned",
      "--env",
      "env_prod",
    ]);
  });
});
