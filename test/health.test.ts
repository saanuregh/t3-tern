import { describe, expect, test } from "bun:test";

import type {
  EnvironmentId,
  ExecutionEnvironmentDescriptor,
  OrchestrationV2ThreadProjection,
} from "../src/t3/contracts.ts";
import {
  createT3DriftTracker,
  EXPECTED_ORCHESTRATION_PROTOCOL,
  KNOWN_T3_ITEM_TYPES,
  KNOWN_T3_RUN_STATUSES,
} from "../src/t3/health.ts";

function makeDescriptor(
  overrides: Partial<ExecutionEnvironmentDescriptor> = {},
): ExecutionEnvironmentDescriptor {
  return {
    environmentId: "env_test" as EnvironmentId,
    label: "local",
    serverVersion: "0.1.18",
    orchestrationProtocolVersion: EXPECTED_ORCHESTRATION_PROTOCOL,
    capabilities: {},
    ...overrides,
  };
}

describe("T3 protocol drift tracker", () => {
  test("stays silent for matching protocol version and known items/statuses", () => {
    const tracker = createT3DriftTracker();
    expect(tracker.checkDescriptor(makeDescriptor())).toBeNull();
    expect(KNOWN_T3_ITEM_TYPES.has("assistant_message")).toBe(true);
    expect(KNOWN_T3_RUN_STATUSES.has("completed")).toBe(true);
    expect(KNOWN_T3_RUN_STATUSES.has("compacting")).toBe(true);

    const projection = {
      visibleTurnItems: [
        { item: { type: "user_message" } },
        { item: { type: "assistant_message" } },
      ],
      runs: [{ status: "running" }, { status: "compacting" }, { status: "completed" }],
    } as unknown as OrchestrationV2ThreadProjection;

    expect(tracker.inspectProjection(projection)).toEqual([]);
  });

  test("warns once per unknown protocol version, turn item type, and run status", () => {
    const tracker = createT3DriftTracker();
    const protoWarn = tracker.checkDescriptor(makeDescriptor({ orchestrationProtocolVersion: 3 }));
    expect(protoWarn).toContain("v0.1.18");
    expect(protoWarn).toContain("v3");
    expect(tracker.checkDescriptor(makeDescriptor({ orchestrationProtocolVersion: 3 }))).toBeNull();

    const projection = {
      visibleTurnItems: [
        { item: { type: "assistant_message" } },
        { item: { type: "future_widget" } },
        { item: { type: "future_widget" } },
      ],
      runs: [{ status: "completed" }, { status: "teleporting" }],
    } as unknown as OrchestrationV2ThreadProjection;

    const first = tracker.inspectProjection(projection);
    expect(first).toHaveLength(2);
    expect(first[0]).toContain("future_widget");
    expect(first[1]).toContain("teleporting");

    // Deduplicated on subsequent snapshots
    expect(tracker.inspectProjection(projection)).toEqual([]);
  });
});
