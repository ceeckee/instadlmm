import { describe, expect, it } from "vitest";

import {
  LaunchPlanError,
  buildLaunchPlan,
  parseUiAmount
} from "./launch-plan.js";

const baseInput = {
  network: "devnet" as const,
  tokenMint: "So11111111111111111111111111111111111111112",
  tokenDecimals: 6,
  walletTokenBalanceRaw: "1000000000",
  amountUi: "125.5",
  initialPriceSol: "0.000001",
  rangePercent: 500 as const,
  feeBps: 100 as const,
  binStep: 125 as const
};

describe("parseUiAmount", () => {
  it("converts a decimal amount to exact integer base units", () => {
    expect(parseUiAmount("125.500001", 6)).toBe(125_500_001n);
  });

  it("rejects more fractional digits than the mint supports", () => {
    expect(() => parseUiAmount("0.0000001", 6)).toThrowError(
      expect.objectContaining({ code: "AMOUNT_PRECISION" })
    );
  });
});

describe("buildLaunchPlan", () => {
  it("builds token-X-only BidAsk liquidity over the 500% ask range", () => {
    const plan = buildLaunchPlan(baseInput);

    expect(plan.amountRaw).toBe("125500000");
    expect(plan.upperMultiplier).toBe(6);
    expect(plan.upperPriceSol).toBe("0.000006");
    expect(plan.minBinId).toBe(plan.activeBinId);
    expect(plan.maxBinId).toBeGreaterThan(plan.activeBinId);
    expect(plan.binCount).toBe(plan.maxBinId - plan.minBinId + 1);
    expect(plan.strategy).toEqual({
      type: "BidAsk",
      singleSidedX: true,
      totalYAmount: "0"
    });
  });

  it.each([
    [1000, 11],
    [2000, 21],
    [5000, 51]
  ] as const)("maps a %s%% preset to a %sx upper price", (rangePercent, upperMultiplier) => {
    const plan = buildLaunchPlan({ ...baseInput, rangePercent });
    expect(plan.upperMultiplier).toBe(upperMultiplier);
  });

  it("rejects the requested 500 bin step because Meteora caps it at 400", () => {
    expect(() =>
      buildLaunchPlan({ ...baseInput, binStep: 500 as 125 })
    ).toThrowError(
      expect.objectContaining({
        code: "BIN_STEP_UNSUPPORTED",
        message: expect.stringContaining("400")
      })
    );
  });

  it("rejects an amount above the wallet token balance", () => {
    expect(() =>
      buildLaunchPlan({ ...baseInput, amountUi: "1000.000001" })
    ).toThrowError(
      expect.objectContaining({ code: "AMOUNT_EXCEEDS_BALANCE" })
    );
  });

  it("exposes stable error codes", () => {
    const error = new LaunchPlanError("INVALID_PRICE", "bad price");
    expect(error).toMatchObject({ code: "INVALID_PRICE", message: "bad price" });
  });
});
