import type {
  ExecutionEnvironmentDescriptor,
  OrchestrationV2ThreadProjection,
} from "./contracts.ts";

export const EXPECTED_ORCHESTRATION_PROTOCOL = 2 as const;

export const KNOWN_T3_ITEM_TYPES: ReadonlySet<string> = new Set([
  "approval_request",
  "assistant_message",
  "checkpoint",
  "command_execution",
  "compaction",
  "context_handoff",
  "dynamic_tool",
  "error",
  "feedback_request",
  "file_change",
  "file_read",
  "file_search",
  "fork",
  "handoff",
  "handoff_request",
  "link_request",
  "note",
  "notification",
  "proposed_plan",
  "reasoning",
  "run_interrupt_request",
  "run_interrupt_result",
  "secret_request",
  "status_notice",
  "subagent",
  "system_notice",
  "thread_created",
  "todo_list",
  "user_input_request",
  "user_message",
  "web_search",
]);

export const KNOWN_T3_RUN_STATUSES: ReadonlySet<string> = new Set([
  "preparing",
  "queued",
  "starting",
  "running",
  "waiting",
  "compacting",
  "completed",
  "interrupted",
  "failed",
  "cancelled",
  "rolled_back",
  "idle",
]);

export interface T3DriftTracker {
  checkDescriptor(descriptor: ExecutionEnvironmentDescriptor): string | null;
  inspectProjection(projection: OrchestrationV2ThreadProjection | null | undefined): string[];
}

function versionSuffix(serverVersion: string | undefined): string {
  const clean = serverVersion?.trim();
  return clean && clean.length > 0 ? ` v${clean}` : "";
}

/**
 * Tracks one-time protocol drift warnings when a newer T3 Code server changes
 * `orchestrationProtocolVersion` or emits unknown turn-item types / run statuses.
 */
export function createT3DriftTracker(
  initialDescriptor?: Pick<ExecutionEnvironmentDescriptor, "serverVersion">,
): T3DriftTracker {
  const seen = new Set<string>();
  let serverVersion = initialDescriptor?.serverVersion;

  const emitOnce = (key: string, message: string): string | null => {
    if (seen.has(key)) return null;
    seen.add(key);
    return message;
  };

  return {
    checkDescriptor(descriptor) {
      if (descriptor.serverVersion) serverVersion = descriptor.serverVersion;
      const proto = descriptor.orchestrationProtocolVersion;
      if (typeof proto === "number" && proto !== EXPECTED_ORCHESTRATION_PROTOCOL) {
        return emitOnce(
          `protocol:${proto}`,
          `T3 server${versionSuffix(serverVersion)} speaks orchestration protocol v${proto} (t3-tern expects v${EXPECTED_ORCHESTRATION_PROTOCOL}) — update t3-tern if views look incomplete.`,
        );
      }
      return null;
    },

    inspectProjection(projection) {
      if (!projection) return [];
      const notices: string[] = [];

      const items = projection.visibleTurnItems?.map((r) => r.item) ?? [];
      for (const item of items) {
        const type = (item as { readonly type?: unknown }).type;
        if (typeof type === "string" && type.length > 0 && !KNOWN_T3_ITEM_TYPES.has(type)) {
          const msg = emitOnce(
            `item:${type}`,
            `T3${versionSuffix(serverVersion)} sent unknown item type "${type}" — update t3-tern to render it.`,
          );
          if (msg) notices.push(msg);
        }
      }

      for (const run of projection.runs ?? []) {
        const status = (run as { readonly status?: unknown }).status;
        if (typeof status === "string" && status.length > 0 && !KNOWN_T3_RUN_STATUSES.has(status)) {
          const msg = emitOnce(
            `run:${status}`,
            `T3${versionSuffix(serverVersion)} reported unknown run status "${status}" — update t3-tern if run state looks stale.`,
          );
          if (msg) notices.push(msg);
        }
      }

      return notices;
    },
  };
}
