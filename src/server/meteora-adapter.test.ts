import { Keypair, PublicKey } from "@solana/web3.js";
import BN from "bn.js";
import { describe, expect, it } from "vitest";

import { buildLaunchPlan } from "../domain/launch-plan.js";
import {
  MainnetDisabledError,
  MainnetAccelerationRequiredError,
  assertAccelerationAvailable,
  assertExitPositionAuthority,
  assertImmutablePoolBinConfiguration,
  assertReusablePoolState,
  classifySubmissionStatus,
  assertSubmissionAllowed,
  createPoolConfiguration,
  deriveFreshPoolLayout,
  deriveCustomPoolAddress,
  loadMeteoraSdk,
  projectSupportedPositions,
  quoteSolToLamports
} from "./meteora-adapter.js";

const plan = buildLaunchPlan({
  network: "devnet",
  tokenMint: Keypair.generate().publicKey.toBase58(),
  tokenDecimals: 6,
  walletTokenBalanceRaw: "1000000000",
  amountUi: "100",
  initialPriceSol: "0.000001",
  rangePercent: 500,
  feeBps: 100,
  binStep: 125
});

describe("Meteora adapter contract", () => {
  it("loads the CommonJS SDK entry under Node ESM", () => {
    const sdk = loadMeteoraSdk();
    expect(typeof sdk.createCustomizablePermissionlessLbPair2).toBe("function");
    expect(sdk.ConcreteFunctionType.LiquidityMining).toBe(1);
  });

  it("keeps token CA as X, native SOL as quote Y, and uses liquidity mining", () => {
    const wallet = Keypair.generate().publicKey;
    const config = createPoolConfiguration(plan, wallet);

    expect(config.tokenX.toBase58()).toBe(plan.tokenMint);
    expect(config.tokenY.toBase58()).toBe(plan.tokenYMint);
    expect(config.concreteFunctionTypeName).toBe("LiquidityMining");
    expect(config.collectFeeModeName).toBe("InputOnly");
    expect(config.hasAlphaVault).toBe(false);
    expect(config.creatorPoolOnOffControl).toBe(false);
  });

  it("derives one deterministic customizable pool for the mint pair", () => {
    const first = deriveCustomPoolAddress(plan.network, new PublicKey(plan.tokenMint));
    const second = deriveCustomPoolAddress(plan.network, new PublicKey(plan.tokenMint));
    expect(first.toBase58()).toBe(second.toBase58());
  });

  it("derives fresh-pool bin arrays and transaction counts from Meteora SDK geometry", () => {
    const layout = deriveFreshPoolLayout(plan);

    expect(layout.poolAddress).toBe(deriveCustomPoolAddress(plan.network, new PublicKey(plan.tokenMint)).toBase58());
    expect(layout.binArrays).toBeGreaterThan(0);
    expect(layout.liquidityTransactions).toBe(Math.ceil(plan.binCount / 70));
    expect(layout.totalTransactions).toBe(2 + layout.liquidityTransactions);
    expect(layout.signatures).toBe(3 + layout.liquidityTransactions);
    expect(layout.needsBitmapExtension).toBe(false);
  });

  it("blocks mainnet submission unless explicitly enabled", () => {
    expect(() => assertSubmissionAllowed("mainnet-beta", false)).toThrowError(MainnetDisabledError);
    expect(() => assertSubmissionAllowed("mainnet-beta", true)).not.toThrow();
    expect(() => assertSubmissionAllowed("devnet", false)).not.toThrow();
  });

  it("requires the accelerated Jito sender for every mainnet submission", () => {
    expect(() => assertAccelerationAvailable("mainnet-beta", undefined)).toThrowError(
      MainnetAccelerationRequiredError
    );
    expect(() => assertAccelerationAvailable("mainnet-beta", async () => ({ signature: "sig" }))).not.toThrow();
    expect(() => assertAccelerationAvailable("devnet", undefined)).not.toThrow();
  });

  it("does not treat the pool's mutable active bin as creation-configuration drift", () => {
    expect(() => assertImmutablePoolBinConfiguration({
      binStep: plan.binStep,
      activeId: plan.activeBinId + 50
    }, plan)).not.toThrow();
    expect(() => assertImmutablePoolBinConfiguration({
      binStep: 200,
      activeId: plan.activeBinId
    }, plan)).toThrow(/bin step/i);
  });

  it("reuses only an enabled, active, non-controllable customizable pool", () => {
    const sdk = loadMeteoraSdk();
    const compatible = {
      pairType: sdk.PairType.CustomizablePermissionless,
      status: sdk.PairStatus.Enabled,
      activationType: sdk.ActivationType.Timestamp,
      activationPoint: { gt: (value: BN) => value.toNumber() < 1_700_000_000 },
      creatorPoolOnOffControl: 0
    };

    expect(() => assertReusablePoolState(compatible, 1_800_000_000)).not.toThrow();
    expect(() => assertReusablePoolState({ ...compatible, status: sdk.PairStatus.Disabled }, 1_800_000_000)).toThrow(/disabled/i);
    expect(() => assertReusablePoolState({ ...compatible, creatorPoolOnOffControl: 1 }, 1_800_000_000)).toThrow(/creator control/i);
    expect(() => assertReusablePoolState({
      ...compatible,
      activationPoint: { gt: () => true }
    }, 1_800_000_000)).toThrow(/not active/i);
  });

  it("never resends a processed signature merely because its blockhash expired", () => {
    expect(classifySubmissionStatus({ err: null, confirmationStatus: "processed" }, 200, 100)).toBe("pending");
    expect(classifySubmissionStatus(null, 200, 100)).toBe("expired");
    expect(classifySubmissionStatus({ err: null, confirmationStatus: "confirmed" }, 50, 100)).toBe("confirmed");
    expect(classifySubmissionStatus({ err: "failed", confirmationStatus: "processed" }, 50, 100)).toBe("failed");
  });

  it("converts SDK SOL cost quotes to integer lamports without underestimating", () => {
    expect(quoteSolToLamports(0.05740608)).toBe(57_406_080);
    expect(quoteSolToLamports(0.0000000011)).toBe(2);
  });

  it("projects only wallet-owned token-X and native-SOL positions", () => {
    const wallet = Keypair.generate().publicKey;
    const other = Keypair.generate().publicKey;
    const tokenMint = Keypair.generate().publicKey;
    const pool = Keypair.generate().publicKey;
    const matching = Keypair.generate().publicKey;
    const wrongOwner = Keypair.generate().publicKey;
    const positionData = (owner: PublicKey) => ({
      totalXAmount: "538517208346",
      totalYAmount: "0",
      lowerBinId: -605,
      upperBinId: -460,
      feeX: new BN(7_148_988),
      feeY: new BN(4_799),
      rewardOne: new BN(0),
      rewardTwo: new BN(0),
      owner,
      feeOwner: wallet,
      lastUpdatedAt: new BN(123)
    });
    const positions = new Map([[pool.toBase58(), {
      publicKey: pool,
      lbPair: {
        tokenXMint: tokenMint,
        tokenYMint: new PublicKey("So11111111111111111111111111111111111111112"),
        activeId: -600,
        rewardInfos: [{ mint: PublicKey.default }, { mint: PublicKey.default }]
      },
      tokenX: { mint: { decimals: 6 } },
      tokenY: { mint: { decimals: 9 } },
      lbPairPositionsData: [
        { publicKey: matching, positionData: positionData(wallet) },
        { publicKey: wrongOwner, positionData: positionData(other) }
      ]
    }]]);

    expect(projectSupportedPositions(positions as never, wallet)).toEqual([
      expect.objectContaining({
        positionPublicKey: matching.toBase58(),
        poolAddress: pool.toBase58(),
        tokenMint: tokenMint.toBase58(),
        owner: wallet.toBase58(),
        activeBinId: -600,
        amounts: {
          tokenRaw: "538517208346",
          tokenUi: "538517.208346",
          solRaw: "0",
          solUi: "0"
        },
        fees: {
          tokenRaw: "7148988",
          tokenUi: "7.148988",
          solRaw: "4799",
          solUi: "0.000004799"
        }
      })
    ]);
  });

  it("permits exit only for the local owner and its default or local fee owner", () => {
    const wallet = Keypair.generate().publicKey;
    expect(() => assertExitPositionAuthority({
      owner: wallet,
      feeOwner: PublicKey.default,
      wallet
    })).not.toThrow();
    expect(() => assertExitPositionAuthority({
      owner: wallet,
      feeOwner: wallet,
      wallet
    })).not.toThrow();
    expect(() => assertExitPositionAuthority({
      owner: Keypair.generate().publicKey,
      feeOwner: wallet,
      wallet
    })).toThrow(/not owned/i);
    expect(() => assertExitPositionAuthority({
      owner: wallet,
      feeOwner: Keypair.generate().publicKey,
      wallet
    })).toThrow(/fees to a different wallet/i);
  });
});
