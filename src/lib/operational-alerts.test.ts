import { describe, expect, it } from "vitest";
import {
  evaluateOperationalAlerts,
  type OperationalSnapshot,
} from "@/lib/operational-alerts";

const normal: OperationalSnapshot = {
  channels: [{ enabled: true, health: "healthy", modelCount: 2 }],
  completed: 10,
  failed: 0,
  stalePending: 0,
  storageBytes: 100,
  storageLimitBytes: 1000,
};

describe("operational alert thresholds", () => {
  it("does not emit events for normal operation or an idle healthy system", () => {
    expect(evaluateOperationalAlerts(normal)).toEqual([]);
    expect(
      evaluateOperationalAlerts({ ...normal, completed: 0, failed: 0 })
    ).toEqual([]);
  });

  it("requires at least three failures and a failure rate of at least 50%", () => {
    expect(
      evaluateOperationalAlerts({ ...normal, completed: 2, failed: 2 })
    ).toEqual([]);
    expect(
      evaluateOperationalAlerts({ ...normal, completed: 7, failed: 3 })
    ).toEqual([]);
    expect(
      evaluateOperationalAlerts({ ...normal, completed: 6, failed: 3 })
    ).toEqual([
      {
        code: "generation_failure_rate_high",
        metrics: {
          completed: 6,
          failed: 3,
          failureRate: 0.5,
          windowMinutes: 15,
        },
      },
    ]);
  });

  it("warns on stale pending work and at the 90% storage boundary", () => {
    expect(evaluateOperationalAlerts({ ...normal, storageBytes: 899 })).toEqual(
      []
    );
    expect(
      evaluateOperationalAlerts({
        ...normal,
        stalePending: 2,
        storageBytes: 900,
      }).map((alert) => alert.code)
    ).toEqual(["generation_pending_stale", "image_storage_near_limit"]);
  });

  it.each([
    { channels: [] },
    { channels: [{ enabled: false, health: "healthy", modelCount: 1 }] },
    { channels: [{ enabled: true, health: "paused", modelCount: 1 }] },
    { channels: [{ enabled: true, health: "healthy", modelCount: 0 }] },
  ])("warns when no enabled healthy channel has models: %j", ({ channels }) => {
    expect(
      evaluateOperationalAlerts({ ...normal, channels }).map(
        (alert) => alert.code
      )
    ).toEqual(["mcp_no_usable_channel"]);
  });

  it("accepts a usable channel even while another channel is paused", () => {
    expect(
      evaluateOperationalAlerts({
        ...normal,
        channels: [
          ...normal.channels,
          { enabled: true, health: "paused", modelCount: 1 },
        ],
      })
    ).toEqual([]);
  });
});
