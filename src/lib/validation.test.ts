import { describe, expect, it } from "vitest";

import { creditAdjustmentSchema } from "@/lib/validation";

describe("administrator credit adjustment input", () => {
  it("accepts a nonzero integer and a two-character Chinese reason", () => {
    expect(
      creditAdjustmentSchema.parse({
        credits: 10,
        note: "测试",
        requestId: "7bb4ad1e-7532-4b02-a447-07daffde7c28",
        userId: "selected-account",
      })
    ).toMatchObject({ credits: 10, note: "测试" });
  });

  it("rejects one-character reasons, decimal values, zero and out-of-range values", () => {
    const valid = {
      note: "测试",
      requestId: "7bb4ad1e-7532-4b02-a447-07daffde7c28",
      userId: "selected-account",
    };
    expect(() =>
      creditAdjustmentSchema.parse({ ...valid, credits: 10, note: "测" })
    ).toThrow();
    expect(() =>
      creditAdjustmentSchema.parse({ ...valid, credits: 1.5 })
    ).toThrow();
    expect(() =>
      creditAdjustmentSchema.parse({ ...valid, credits: 0 })
    ).toThrow();
    expect(() =>
      creditAdjustmentSchema.parse({ ...valid, credits: 10_001 })
    ).toThrow();
    expect(() =>
      creditAdjustmentSchema.parse({ ...valid, credits: 10, requestId: "bad" })
    ).toThrow();
    const { requestId: _requestId, ...withoutRequestId } = valid;
    expect(() =>
      creditAdjustmentSchema.parse({ ...withoutRequestId, credits: 10 })
    ).toThrow();
  });
});
