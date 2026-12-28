import type { T3Backend } from "../../t3/backend.ts";
import type {
  CheckpointId,
  CheckpointScopeId,
  CommandId,
  OrchestrationV2ThreadProjection,
  ThreadId,
} from "../../t3/contracts.ts";
import { makeCommandId } from "../../t3/client.ts";
import type { DiffPanelState } from "../overlays/diffSheet.tsx";
import type { ComposerToastNotice } from "./composer.tsx";

const RESTORE_TIMEOUT_MS = 120_000;
const UNDOABLE_RUN_STATUSES: ReadonlySet<string> = new Set([
  "completed",
  "interrupted",
  "failed",
  "cancelled",
]);

export interface CheckpointRestoreDeps {
  readonly client: Pick<T3Backend, "revertCheckpoint">;
  readonly diffState: DiffPanelState;
  readonly getThread: () => {
    readonly threadId: ThreadId;
    readonly projection: OrchestrationV2ThreadProjection;
  } | null;
  readonly notify: (message: string, opts?: Pick<ComposerToastNotice, "tone">) => void;
  readonly render: () => void;
}

export interface CheckpointRestoreController {
  start(scopeId: CheckpointScopeId, checkpointId: CheckpointId, restoreFiles: boolean): void;
  /** Call on every thread update; the server reports how a restore ended on the thread itself. */
  inspect(): void;
  /** Forgets the restore of a thread the user left. */
  clear(): void;
}

interface PendingRestore {
  readonly requestId: CommandId;
  readonly restoreFiles: boolean;
  readonly isApplied: (projection: OrchestrationV2ThreadProjection) => boolean;
  accepted: boolean;
}

/** Recognizes the thread update that the server commits once the rewind is done. */
function createAppliedCheck(
  before: OrchestrationV2ThreadProjection,
  checkpointId: CheckpointId,
): PendingRestore["isApplied"] {
  const target = before.checkpoints.find((cp) => cp.id === checkpointId);
  const targetOrdinal = target?.appRunOrdinal ?? target?.ordinalWithinScope ?? 0;
  const undoneRun = before.runs.findLast(
    (run) => run.ordinal > targetOrdinal && UNDOABLE_RUN_STATUSES.has(run.status),
  );
  if (undoneRun) {
    return (now) => now.runs.some((r) => r.id === undoneRun.id && r.status === "rolled_back");
  }
  // Restoring the latest turn undoes no run; only its provider thread is written again.
  const providerThreadId = before.thread.activeProviderThreadId;
  const providerThread = (projection: OrchestrationV2ThreadProjection) =>
    projection.providerThreads.find((pt) => pt.id === providerThreadId);
  const previous = providerThread(before)?.updatedAt;
  return (now) => {
    const current = providerThread(now);
    // The rewind clears the usage measured before it; other writes keep it.
    return current?.updatedAt !== previous && !current?.contextUsage;
  };
}

/** Accepting a restore only queues it, so success and failure both arrive later. */
export function createCheckpointRestore(deps: CheckpointRestoreDeps): CheckpointRestoreController {
  const { diffState } = deps;
  let pending: PendingRestore | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const settle = (result: DiffPanelState["restoreResult"]): void => {
    clearTimeout(timer);
    pending = null;
    diffState.restoringId = null;
    diffState.restoreResult = result;
    if (!result) return;
    const { tone, text } = result;
    deps.notify(tone === "error" ? `Restore failed: ${text}` : text, { tone });
  };

  const fail = (text: string): void => settle({ tone: "error", text });

  const inspect = (): void => {
    const projection = deps.getThread()?.projection;
    if (!pending || !projection) return;
    const { rollbackFailure, rollbackUnrestored } = projection.thread;
    if (rollbackFailure?.requestId === pending.requestId) {
      fail(rollbackFailure.message);
      return;
    }
    if (!pending.accepted || !pending.isApplied(projection)) return;
    const { requestId, restoreFiles } = pending;
    if (rollbackUnrestored?.requestId === requestId) {
      const skipped = rollbackUnrestored.repositories.join(", ");
      settle({
        tone: "warning",
        text: `Reverted, but these had no snapshot and were left as is: ${skipped}`,
      });
      return;
    }
    settle({
      tone: "success",
      text: restoreFiles ? "Reverted files & conversation" : "Rewound conversation only",
    });
  };

  return {
    inspect,
    clear() {
      settle(null);
    },
    start(scopeId, checkpointId, restoreFiles) {
      const thread = deps.getThread();
      if (!thread || pending) return;
      const restore: PendingRestore = {
        requestId: makeCommandId(),
        restoreFiles,
        isApplied: createAppliedCheck(thread.projection, checkpointId),
        accepted: false,
      };
      pending = restore;
      diffState.confirmRevertId = null;
      diffState.restoreResult = null;
      diffState.restoringId = checkpointId;
      timer = setTimeout(
        () => fail("T3 Code did not confirm it within 2 minutes. Check the thread, then retry."),
        RESTORE_TIMEOUT_MS,
      );
      deps.render();
      void deps.client
        .revertCheckpoint(thread.threadId, scopeId, checkpointId, restoreFiles, restore.requestId)
        .then(
          () => {
            restore.accepted = true;
            if (pending === restore) inspect();
          },
          (err) => {
            if (pending === restore) fail(err instanceof Error ? err.message : String(err));
          },
        );
    },
  };
}
