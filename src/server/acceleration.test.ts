import { describe, expect, it } from "vitest";
import { Keypair } from "@solana/web3.js";
import { vi } from "vitest";

import {
  AccelerationLimitError,
  LiveAccelerationService,
  selectAccelerationPlan,
  solToLamports
} from "./acceleration.js";

describe("acceleration policy", () => {
  it("uses high-percentile live fees with compute headroom below the normal budget", () => {
    const plan = selectAccelerationPlan({
      unitsConsumed: 100_000,
      recentMicroLamports: [10_000, 20_000, 30_000, 40_000, 50_000],
      jitoTipSol: "0.002",
      normalBudgetLamports: solToLamports("0.1"),
      maxBudgetLamports: solToLamports("0.5")
    });

    expect(plan.computeUnitLimit).toBe(110_000);
    expect(plan.computeUnitPriceMicroLamports).toBe(50_000);
    expect(plan.priorityFeeLamports).toBe(5_500);
    expect(plan.jitoTipLamports).toBe(2_000_000);
    expect(plan.totalAccelerationLamports).toBe(2_005_500);
    expect(plan.usesEmergencyBudget).toBe(false);
  });

  it("allows live fees above 0.1 SOL but marks the emergency budget", () => {
    const plan = selectAccelerationPlan({
      unitsConsumed: 1_000_000,
      recentMicroLamports: [120_000_000],
      jitoTipSol: "0.01",
      normalBudgetLamports: solToLamports("0.1"),
      maxBudgetLamports: solToLamports("0.5")
    });

    expect(plan.totalAccelerationLamports).toBeGreaterThan(solToLamports("0.1"));
    expect(plan.totalAccelerationLamports).toBeLessThanOrEqual(solToLamports("0.5"));
    expect(plan.usesEmergencyBudget).toBe(true);
  });

  it("fails closed above a 0.3 SOL remaining launch ceiling", () => {
    expect(() => selectAccelerationPlan({
      unitsConsumed: 1_000_000,
      recentMicroLamports: [600_000_000],
      jitoTipSol: "0.01",
      normalBudgetLamports: solToLamports("0.1"),
      maxBudgetLamports: solToLamports("0.3")
    })).toThrowError(AccelerationLimitError);
  });

  it("uses the Jito minimum tip and validates exact SOL values", () => {
    const plan = selectAccelerationPlan({
      unitsConsumed: 10,
      recentMicroLamports: [],
      jitoTipSol: "0",
      normalBudgetLamports: solToLamports("0.1"),
      maxBudgetLamports: solToLamports("0.5")
    });
    expect(plan.jitoTipLamports).toBe(1_000);
    expect(solToLamports("0.000000001")).toBe(1);
    expect(() => solToLamports("0.0000000001")).toThrow();
  });

  it("rounds a fractional-lamport live Jito quote up instead of rejecting the transaction", () => {
    const plan = selectAccelerationPlan({
      unitsConsumed: 100_000,
      recentMicroLamports: [],
      jitoTipSol: "0.0000589435",
      normalBudgetLamports: solToLamports("0.1"),
      maxBudgetLamports: solToLamports("0.3")
    });

    expect(plan.jitoTipLamports).toBe(58_944);
  });

  it("loads recent RPC fees and the current Jito tip floor for every transaction", async () => {
    const getRecentPrioritizationFees = vi.fn().mockResolvedValue([
        { slot: 1, prioritizationFee: 10_000 },
        { slot: 2, prioritizationFee: 20_000 }
      ]);
    const connection = { getRecentPrioritizationFees };
    const jito = { tipFloorSol: async () => "0.002" };
    const service = new LiveAccelerationService(connection as never, jito as never, {
      normalBudgetLamports: solToLamports("0.1"),
      maxBudgetLamports: solToLamports("0.5")
    });

    const writable = [Keypair.generate().publicKey];
    await expect(service.planFor(100_000, writable)).resolves.toMatchObject({
      computeUnitPriceMicroLamports: 20_000,
      jitoTipLamports: 2_000_000
    });
    expect(getRecentPrioritizationFees).toHaveBeenCalledWith({ lockedWritableAccounts: writable });
  });

  it("limits each plan to the remaining total launch budget", async () => {
    const connection = {
      getRecentPrioritizationFees: vi.fn().mockResolvedValue([
        { slot: 1, prioritizationFee: 50_000 }
      ])
    };
    const jito = { tipFloorSol: async () => "0.002" };
    const service = new LiveAccelerationService(connection as never, jito as never, {
      normalBudgetLamports: solToLamports("0.1"),
      maxBudgetLamports: solToLamports("0.3")
    });

    await expect(
      service.planFor(100_000, [], 1_000_000)
    ).rejects.toBeInstanceOf(AccelerationLimitError);
  });
});
