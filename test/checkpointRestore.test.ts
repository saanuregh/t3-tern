import { describe, expect, test } from "bun:test";
import type { OrchestrationV2ThreadProjection } from "../src/t3/contracts.ts";
import { createDiffPanelState } from "../src/ui/overlays/diffSheet.tsx";
import { createCheckpointRestore } from "../src/ui/thread/checkpointRestore.ts";

function createHarness() {
  const state = {
    requestId: "",
    providerUpdatedAt: "t1",
    lastRunStatus: "completed",
    rollbackFailure: null as { requestId: string; message: string } | null,
    refuse: null as string | null,
  };
  const notices: string[] = [];
  const diffState = createDiffPanelState();
  const restore = createCheckpointRestore({
    client: {
      revertCheckpoint: async (_thread, _scope, _checkpoint, _files, commandId) => {
        if (state.refuse) throw new Error(state.refuse);
        state.requestId = commandId ?? "";
        return { sequence: 1 };
      },
    },
    diffState,
    getThread: () => ({
      threadId: "th",
      projection: {
        thread: { activeProviderThreadId: "pt", rollbackFailure: state.rollbackFailure },
        providerThreads: [{ id: "pt", updatedAt: state.providerUpdatedAt }],
        checkpoints: [
          { id: "cp1", appRunOrdinal: 1 },
          { id: "cp2", appRunOrdinal: 2 },
        ],
        runs: [
          { id: "r1", ordinal: 1, status: "completed" },
          { id: "r2", ordinal: 2, status: state.lastRunStatus },
        ],
      } as unknown as OrchestrationV2ThreadProjection,
    }),
    notify: (message) => void notices.push(message),
    render: () => {},
  });
  const start = async (checkpointId: string) => {
    restore.start("scope", checkpointId, true);
    await Bun.sleep(0);
  };
  return { state, notices, diffState, restore, start };
}

describe("checkpoint restore", () => {
  test("reports success only once the later turn is rolled back", async () => {
    const h = createHarness();
    await h.start("cp1");
    h.state.providerUpdatedAt = "t2";
    h.restore.inspect();
    expect(h.notices).toEqual([]);
    expect(h.diffState.restoringId).toBe("cp1");

    h.state.lastRunStatus = "rolled_back";
    h.restore.inspect();
    expect(h.notices).toEqual(["Reverted files & conversation"]);
    expect(h.diffState.restoringId).toBeNull();
  });

  test("restoring the latest turn finishes when its provider thread is written", async () => {
    const h = createHarness();
    await h.start("cp2");
    expect(h.notices).toEqual([]);
    h.state.providerUpdatedAt = "t2";
    h.restore.inspect();
    expect(h.notices).toEqual(["Reverted files & conversation"]);
  });

  test("shows a failure reported after the restore was accepted, but not an older one", async () => {
    const h = createHarness();
    h.state.rollbackFailure = { requestId: "older", message: "old" };
    await h.start("cp1");
    expect(h.notices).toEqual([]);

    h.state.rollbackFailure = { requestId: h.state.requestId, message: "Git's index is locked." };
    h.restore.inspect();
    expect(h.diffState.restoreResult).toEqual({ tone: "error", text: "Git's index is locked." });
    expect(h.diffState.restoringId).toBeNull();
    expect(h.notices).toEqual(["Restore failed: Git's index is locked."]);
  });

  test("shows a refusal", async () => {
    const h = createHarness();
    h.state.refuse = "File restore requires an isolated worktree.";
    await h.start("cp1");
    expect(h.diffState.restoreResult?.text).toBe("File restore requires an isolated worktree.");
  });
});
