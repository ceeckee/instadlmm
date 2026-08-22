import { describe, expect, it } from "vitest";

import { buildExistingPoolCost, buildFreshPoolCost, lamportsToSolString } from "./launch-cost.js";

describe("launch cost model", () => {
  it("aggregates fresh-pool setup, working balance, acceleration ceiling, and shortfall", () => {
    const result = buildFreshPoolCost({
      poolAddress: "pool",
      walletBalanceLamports: 145_000_000,
      maxAccelerationLamports: 300_000_000,
      capturedPriceSolPerToken: "0.000001",
      components: {
        poolAccountRentLamports: 7_182_720,
        oracleAccountRentLamports: 23_385_600,
        reserveTokenAccountsRentLamports: 4_078_560,
        positionAccountRentLamports: 117_429_120,
        binArrayAccountsRentLamports: 214_312_320,
        bitmapExtensionRentLamports: 0,
        baseTransactionFeesLamports: 30_000,
        temporaryWrappedSolRentLamports: 2_039_280
      },
      counts: {
        binArrays: 3,
        liquidityTransactions: 3,
        totalTransactions: 5,
        signatures: 6
      }
    });

    expect(result.poolStatus).toBe("new");
    expect(result.estimatedSetupLamports).toBe(366_418_320);
    expect(result.minimumWalletLamports).toBe(368_457_600);
    expect(result.safeWalletLamports).toBe(668_457_600);
    expect(result.shortfallLamports).toBe(523_457_600);
    expect(result.estimatedSetupSol).toBe("0.36641832");
    expect(result.safeWalletSol).toBe("0.6684576");
  });

  it("includes bitmap extension rent and never returns a negative shortfall", () => {
    const result = buildFreshPoolCost({
      poolAddress: "pool",
      walletBalanceLamports: 1_000_000_000,
      maxAccelerationLamports: 0,
      capturedPriceSolPerToken: "1",
      components: {
        poolAccountRentLamports: 1,
        oracleAccountRentLamports: 2,
        reserveTokenAccountsRentLamports: 3,
        positionAccountRentLamports: 4,
        binArrayAccountsRentLamports: 5,
        bitmapExtensionRentLamports: 6,
        baseTransactionFeesLamports: 7,
        temporaryWrappedSolRentLamports: 8
      },
      counts: { binArrays: 1, liquidityTransactions: 1, totalTransactions: 3, signatures: 4 }
    });

    expect(result.estimatedSetupLamports).toBe(28);
    expect(result.minimumWalletLamports).toBe(36);
    expect(result.shortfallLamports).toBe(0);
    expect(result.components.bitmapExtensionRentSol).toBe("0.000000006");
  });

  it("calculates only new position and missing-array costs for a compatible existing pool", () => {
    const result = buildExistingPoolCost({
      poolAddress: "pool",
      walletBalanceLamports: 145_000_000,
      maxAccelerationLamports: 100_000_000,
      capturedPriceSolPerToken: "0.5",
      components: {
        poolAccountRentLamports: 0,
        oracleAccountRentLamports: 0,
        reserveTokenAccountsRentLamports: 0,
        positionAccountRentLamports: 117_429_120,
        binArrayAccountsRentLamports: 214_312_320,
        bitmapExtensionRentLamports: 0,
        baseTransactionFeesLamports: 25_000,
        temporaryWrappedSolRentLamports: 0
      },
      counts: { binArrays: 3, liquidityTransactions: 3, totalTransactions: 4, signatures: 5 }
    });

    expect(result.poolStatus).toBe("existing-compatible");
    expect(result.estimatedSetupLamports).toBe(331_766_440);
    expect(result.safeWalletLamports).toBe(431_766_440);
    expect(result.shortfallLamports).toBe(286_766_440);
    expect(result.components.poolAccountRentLamports).toBe(0);
    expect(result.components.temporaryWrappedSolRentLamports).toBe(0);
    expect(result.message).toMatch(/reused/i);
  });

  it("formats lamports exactly without floating-point rounding", () => {
    expect(lamportsToSolString(1)).toBe("0.000000001");
    expect(lamportsToSolString(1_000_000_000)).toBe("1");
  });
});
