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
