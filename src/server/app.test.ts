import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Keypair } from "@solana/web3.js";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { MintInspection } from "./solana.js";
import { buildApp } from "./app.js";
import { LaunchJournal } from "./launch-journal.js";
import { WalletStore } from "./wallet-store.js";

const sessionToken = "test-session-token";

async function fixture(options: {
  mainnetEnabled?: boolean;
  positionService?: any;
  launchAccounting?: any;
} = {}) {
  const root = await mkdtemp(join(tmpdir(), "instadlmm-app-"));
  const walletStore = new WalletStore(join(root, ".local", "wallet.json"));
  const wallet = await walletStore.ensure();
  const inspection: MintInspection = {
    network: "devnet",
    mint: Keypair.generate().publicKey.toBase58(),
    tokenProgram: "spl-token",
    decimals: 6,
    supplyRaw: "1000000000",
    walletTokenAccount: Keypair.generate().publicKey.toBase58(),
    walletTokenBalanceRaw: "1000000000",
    walletTokenBalanceUi: "1000",
    walletTokenAccountFrozen: false,
    walletSolLamports: 5_000_000_000,
    walletSol: "5",
    mintAuthority: null,
    freezeAuthority: null,
    extensions: [],
    warnings: []
  };
  const launchCost = {
    poolStatus: "new" as const,
    poolAddress: "Pool111111111111111111111111111111111111111",
    capturedPriceSolPerToken: "0.000001",
    walletBalanceLamports: 5_000_000_000,
    walletBalanceSol: "5",
    estimatedSetupLamports: 366_418_320,
    estimatedSetupSol: "0.36641832",
    minimumWalletLamports: 368_457_600,
    minimumWalletSol: "0.3684576",
    maxAccelerationLamports: 100_000_000,
    maxAccelerationSol: "0.1",
    safeWalletLamports: 468_457_600,
    safeWalletSol: "0.4684576",
    shortfallLamports: 0,
    shortfallSol: "0",
    components: {},
    counts: { binArrays: 3, liquidityTransactions: 3, totalTransactions: 5, signatures: 6 }
  };
  const launchClient = {
    previewCreate: async () => ({
      poolAddress: "Pool111111111111111111111111111111111111111",
      poolAlreadyExists: false,
      simulation: { feeLamports: 5000, logs: ["ok"], unitsConsumed: 100 }
    }),
    estimateLaunchCost: vi.fn().mockResolvedValue(launchCost),
    poolAddress: () => "Pool111111111111111111111111111111111111111",
    poolExists: vi.fn().mockResolvedValue(false),
    assertPoolCompatible: vi.fn().mockResolvedValue(undefined),
    createPool: vi.fn().mockResolvedValue("sig-pool"),
    ensurePosition: vi.fn().mockResolvedValue({
      positionPublicKey: "Position11111111111111111111111111111111111",
      signature: "sig-position"
    }),
    depositLiquidity: async ({ onConfirmed }) => onConfirmed(0, "sig-liquidity", 1),
    verifyLaunch: async () => undefined,
    reconcileSubmission: vi.fn().mockResolvedValue("expired" as const)
  };
  const marketPrice = {
    priceSolPerToken: vi.fn().mockResolvedValue({
      priceSolPerToken: "0.000001",
      tokenUsdPrice: "0.0002",
      solUsdPrice: "200",
      tokenBlockId: 123,
      solBlockId: 124,
      source: "jupiter-v3" as const
    })
  };
  const journal = new LaunchJournal(join(root, ".local", "launches"));
  const app = buildApp({
    walletStore,
    journal,
    inspectMint: async () => inspection,
    clientForNetwork: () => launchClient,
    sessionToken,
    mainnetEnabled: options.mainnetEnabled ?? false,
    totalAccelerationBudgetLamports: 100_000_000,
    marketPrice,
    positionService: options.positionService,
    launchAccounting: options.launchAccounting
  });
  return { app, wallet, inspection, marketPrice, launchClient, journal, launchCost };
}

const openApps: Array<Awaited<ReturnType<typeof fixture>>["app"]> = [];
afterEach(async () => {
  await Promise.all(openApps.splice(0).map((app) => app.close()));
});

describe("loopback API", () => {
  it("lists restored positions and keeps the read-only preview separate from exit execution", async () => {
    const positionPublicKey = Keypair.generate().publicKey.toBase58();
    const poolAddress = Keypair.generate().publicKey.toBase58();
    const tokenMint = Keypair.generate().publicKey.toBase58();
    const position = {
      positionPublicKey,
      poolAddress,
      tokenMint,
      tokenDecimals: 6,
      owner: Keypair.generate().publicKey.toBase58(),
      feeOwner: Keypair.generate().publicKey.toBase58(),
      activeBinId: -600,
      lowerBinId: -605,
      upperBinId: -460,
      amounts: { tokenRaw: "40", tokenUi: "0.00004", solRaw: "0", solUi: "0" },
      fees: { tokenRaw: "1", tokenUi: "0.000001", solRaw: "2", solUi: "0.000000002" },
      rewards: [],
      lastUpdatedAt: "123"
    };
    const preview = {
      previewId: "abcdefabcdefabcdefabcdef",
      ...position,
      preBalanceRaw: "10",
      preBalanceUi: "0.00001",
      transactionCount: 2,
      estimatedFeeLamports: 10000,
      estimatedFeeSol: "0.00001",
      rewards: [],
      locked: false,
      expiresAt: new Date(Date.now() + 60_000).toISOString()
    };
    const exit = {
      id: "1234567890abcdef12345678",
      phase: "withdrawn-awaiting-route",
      positionPublicKey,
      poolAddress,
      tokenMint,
      preBalanceRaw: "10",
      postBalanceRaw: "50",
      sellAmountRaw: "40",
      withdrawalSignatures: ["remove-signature"],
      updatedAt: new Date().toISOString()
    };
    const positionService = {
      list: vi.fn().mockResolvedValue({ positions: [position], exits: [] }),
      preview: vi.fn().mockResolvedValue(preview),
      execute: vi.fn().mockResolvedValue(exit),
      status: vi.fn().mockResolvedValue(exit),
      resume: vi.fn().mockResolvedValue(exit),
      retrySale: vi.fn().mockResolvedValue({ ...exit, phase: "complete" })
    };
    const state = await fixture({ positionService });
    openApps.push(state.app);
    const headers = { "x-instadlmm-session": sessionToken };

    const positions = await state.app.inject({ method: "GET", url: "/api/positions", headers });
    const previewResponse = await state.app.inject({
      method: "POST",
      url: `/api/positions/${positionPublicKey}/exit-preview`,
      headers
    });

    expect(positions.statusCode).toBe(200);
    expect(positions.json().positions[0].positionPublicKey).toBe(positionPublicKey);
    expect(previewResponse.statusCode).toBe(200);
    expect(positionService.execute).not.toHaveBeenCalled();

    const executed = await state.app.inject({
      method: "POST",
      url: `/api/positions/${positionPublicKey}/exit`,
      headers,
      payload: { previewId: preview.previewId, confirmation: "WITHDRAW_AND_SELL" }
    });
    const status = await state.app.inject({
      method: "GET",
      url: `/api/exits/${exit.id}`,
      headers
    });
    const retried = await state.app.inject({
      method: "POST",
      url: `/api/exits/${exit.id}/retry-sale`,
      headers
    });
    const resumed = await state.app.inject({
      method: "POST",
      url: `/api/exits/${exit.id}/resume`,
      headers
    });

    expect(executed.statusCode).toBe(200);
    expect(positionService.execute).toHaveBeenCalledWith(
      positionPublicKey,
      preview.previewId,
      state.wallet
    );
    expect(status.statusCode).toBe(200);
    expect(retried.statusCode).toBe(200);
    expect(resumed.statusCode).toBe(200);
    expect(positionService.resume).toHaveBeenCalledWith(exit.id, state.wallet);
    expect(JSON.stringify([executed.json(), status.json(), retried.json(), resumed.json()])).not.toContain("signedTransaction");
  });

  it("returns public wallet status without exposing a secret", async () => {
    const state = await fixture();
    openApps.push(state.app);
    const response = await state.app.inject({ method: "GET", url: "/api/session" });
    const body = response.json();

    expect(response.statusCode).toBe(200);
    expect(body.wallet.publicKey).toBe(state.wallet.publicKey.toBase58());
    expect(JSON.stringify(body)).not.toContain("secretKey");
    expect(body.requestedUnsupportedBinStep).toBe(500);
  });

  it("rejects state-changing requests without the same-origin session header", async () => {
    const state = await fixture();
    openApps.push(state.app);
    const response = await state.app.inject({
      method: "POST",
      url: "/api/inspect",
      payload: { network: "devnet", tokenMint: state.inspection.mint }
    });
    expect(response.statusCode).toBe(401);
  });

  it("rejects remote Host and Origin values", async () => {
    const state = await fixture();
    openApps.push(state.app);
    const hostResponse = await state.app.inject({
      method: "GET",
      url: "/api/session",
      headers: { host: "evil.example" }
    });
    const originResponse = await state.app.inject({
      method: "GET",
      url: "/api/session",
      headers: { origin: "https://evil.example" }
    });
    expect(hostResponse.statusCode).toBe(403);
    expect(originResponse.statusCode).toBe(403);
  });

  it("allows a configured loopback production origin", async () => {
    const state = await fixture();
    openApps.push(state.app);
    const response = await state.app.inject({
      method: "GET",
      url: "/api/session",
      headers: { origin: "http://127.0.0.1:7580" }
    });
    expect(response.statusCode).toBe(200);
  });

  it("uses the full inspected token balance when amount is omitted", async () => {
    const state = await fixture();
    openApps.push(state.app);
    const response = await state.app.inject({
      method: "POST",
      url: "/api/plan",
      headers: { "x-instadlmm-session": sessionToken },
      payload: {
        network: "devnet",
        tokenMint: state.inspection.mint,
        initialPriceSol: "0.000001",
        rangePercent: 500,
        feeBps: 100,
        binStep: 125
      }
    });
    expect(response.statusCode).toBe(200);
    expect(response.json().plan.amountRaw).toBe(state.inspection.walletTokenBalanceRaw);
  });

  it("previews then launches the exact journal ID", async () => {
    const state = await fixture();
    openApps.push(state.app);
    const payload = {
      network: "devnet",
      tokenMint: state.inspection.mint,
      amountUi: "100",
      initialPriceSol: "0.000001",
      rangePercent: 500,
      feeBps: 100,
      binStep: 125
    };
    const preview = await state.app.inject({
      method: "POST",
      url: "/api/preview",
      headers: { "x-instadlmm-session": sessionToken },
      payload
    });
    const launchId = preview.json().launchId;
    const launch = await state.app.inject({
      method: "POST",
      url: "/api/launch",
      headers: { "x-instadlmm-session": sessionToken },
      payload: { ...payload, launchId }
    });

    expect(preview.statusCode).toBe(200);
    expect(launch.statusCode).toBe(200);
    expect(launch.json().record).toMatchObject({ phase: "complete", id: launchId });
  });

  it("does not query the mainnet launch accountant for a legacy devnet launch", async () => {
    const launchAccounting = { hydrateMany: vi.fn() };
    const state = await fixture({ launchAccounting });
    openApps.push(state.app);
    const payload = {
      network: "devnet",
      tokenMint: state.inspection.mint,
      amountUi: "100",
      initialPriceSol: "0.000001",
      rangePercent: 500,
      feeBps: 100,
      binStep: 125
    };
    const preview = await state.app.inject({
      method: "POST",
      url: "/api/preview",
      headers: { "x-instadlmm-session": sessionToken },
      payload
    });
    await state.app.inject({
      method: "POST",
      url: "/api/launch",
      headers: { "x-instadlmm-session": sessionToken },
      payload: { ...payload, launchId: preview.json().launchId }
    });

    expect(launchAccounting.hydrateMany).not.toHaveBeenCalled();
  });

  it("captures one live price and launches mainnet without a price or network input", async () => {
    const state = await fixture({ mainnetEnabled: true });
    openApps.push(state.app);
    const response = await state.app.inject({
      method: "POST",
      url: "/api/instant-launch",
      headers: { "x-instadlmm-session": sessionToken },
      payload: {
        tokenMint: state.inspection.mint,
        amountUi: "100",
        rangePercent: 1000,
        feeBps: 100,
        binStep: 125
      }
    });

    expect(response.statusCode).toBe(200);
    expect(state.marketPrice.priceSolPerToken).toHaveBeenCalledOnce();
    expect(state.marketPrice.priceSolPerToken).toHaveBeenCalledWith(state.inspection.mint);
    const accelerationBudget = state.launchClient.createPool.mock.calls[0]?.[2];
    expect(accelerationBudget.remainingLamports()).toBe(100_000_000);
    expect(response.json()).toMatchObject({
      marketPrice: { priceSolPerToken: "0.000001", source: "jupiter-v3" },
      plan: { network: "mainnet-beta", initialPriceSol: "0.000001" },
      record: { phase: "complete" }
    });
  });

  it("returns locally persisted actual accounting with a completed instant launch", async () => {
    const launchAccounting = {
      hydrateMany: vi.fn().mockImplementation(async (records) => records.map((record) => ({
        ...record,
        poolAction: "created",
        launchCost: {
          status: "complete",
          totalLamports: "12345",
          transactionCount: 3,
          missingTransactionCount: 0,
          calculatedAt: "2026-08-22T12:00:00.000Z"
        }
      })))
    };
    const state = await fixture({ mainnetEnabled: true, launchAccounting });
    openApps.push(state.app);

    const response = await state.app.inject({
      method: "POST",
      url: "/api/instant-launch",
      headers: { "x-instadlmm-session": sessionToken },
      payload: {
        tokenMint: state.inspection.mint,
        amountUi: "100",
        rangePercent: 1000,
        feeBps: 100,
        binStep: 125
      }
    });

    expect(response.statusCode).toBe(200);
    expect(launchAccounting.hydrateMany).toHaveBeenCalledWith(expect.any(Array), state.wallet.publicKey);
    expect(response.json().record).toMatchObject({
      phase: "complete",
      poolAction: "created",
      launchCost: { status: "complete", totalLamports: "12345" }
    });
  });

  it("rejects an underfunded instant launch before creating any on-chain account", async () => {
    const state = await fixture({ mainnetEnabled: true });
    openApps.push(state.app);
    state.launchClient.estimateLaunchCost.mockResolvedValueOnce({
      ...state.launchCost,
      walletBalanceLamports: 145_000_000,
      walletBalanceSol: "0.145",
      shortfallLamports: 323_457_600,
      shortfallSol: "0.3234576"
    });

    const response = await state.app.inject({
      method: "POST",
      url: "/api/instant-launch",
      headers: { "x-instadlmm-session": sessionToken },
      payload: {
        tokenMint: state.inspection.mint,
        amountUi: "100",
        rangePercent: 1000,
        feeBps: 100,
        binStep: 125
      }
    });

    expect(response.statusCode).toBe(409);
    expect(response.json().error).toMatchObject({ code: "INSUFFICIENT_SOL_FOR_LAUNCH" });
    expect(response.json().error.message).toMatch(/0\.3234576 SOL short/i);
    expect(state.launchClient.createPool).not.toHaveBeenCalled();
    expect(state.launchClient.ensurePosition).not.toHaveBeenCalled();
  });

  it("calculates a read-only fresh-pool cost from the live price and mainnet plan", async () => {
    const state = await fixture({ mainnetEnabled: true });
    openApps.push(state.app);
    const journalCreate = vi.spyOn(state.journal, "create");

    const response = await state.app.inject({
      method: "POST",
      url: "/api/cost-estimate",
      headers: { "x-instadlmm-session": sessionToken },
      payload: {
        tokenMint: state.inspection.mint,
        rangePercent: 1000,
        feeBps: 100,
        binStep: 125
      }
    });

    expect(response.statusCode).toBe(200);
    expect(state.marketPrice.priceSolPerToken).toHaveBeenCalledWith(state.inspection.mint);
    expect(state.launchClient.estimateLaunchCost).toHaveBeenCalledOnce();
    expect(state.launchClient.estimateLaunchCost.mock.calls[0]?.[2]).toBe(100_000_000);
    expect(state.launchClient.createPool).not.toHaveBeenCalled();
    expect(journalCreate).not.toHaveBeenCalled();
    expect(response.json()).toMatchObject({
      marketPrice: { priceSolPerToken: "0.000001" },
      plan: { network: "mainnet-beta" },
      estimate: { poolStatus: "new", estimatedSetupSol: "0.36641832" }
    });
  });

  it("calculates account costs with one nominal base unit when the wallet holds no token", async () => {
    const state = await fixture({ mainnetEnabled: true });
    openApps.push(state.app);
    state.inspection.walletTokenBalanceRaw = "0";
    state.inspection.walletTokenBalanceUi = "0";

    const response = await state.app.inject({
      method: "POST",
      url: "/api/cost-estimate",
      headers: { "x-instadlmm-session": sessionToken },
      payload: {
        tokenMint: state.inspection.mint,
        rangePercent: 1000,
        feeBps: 100,
        binStep: 125
      }
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      usesNominalTokenAmount: true,
      inspection: { walletTokenBalanceRaw: "0" },
      plan: { amountRaw: "1" }
    });
  });

  it("rejects unsupported cost-estimate presets before requesting market data", async () => {
    const state = await fixture({ mainnetEnabled: true });
    openApps.push(state.app);
    const response = await state.app.inject({
      method: "POST",
      url: "/api/cost-estimate",
      headers: { "x-instadlmm-session": sessionToken },
      payload: {
        tokenMint: state.inspection.mint,
        rangePercent: 750,
        feeBps: 100,
        binStep: 125
      }
    });

    expect(response.statusCode).toBe(400);
    expect(response.json().error.code).toBe("INVALID_REQUEST");
    expect(state.marketPrice.priceSolPerToken).not.toHaveBeenCalled();
  });

  it("rejects manual price, FDV, and network fields on instant launch", async () => {
    const state = await fixture({ mainnetEnabled: true });
    openApps.push(state.app);
    for (const extra of [
      { network: "devnet" },
      { initialPriceSol: "0.000001" },
      { startingFdv: "100000" }
    ]) {
      const response = await state.app.inject({
        method: "POST",
        url: "/api/instant-launch",
        headers: { "x-instadlmm-session": sessionToken },
        payload: {
          tokenMint: state.inspection.mint,
          rangePercent: 1000,
          feeBps: 100,
          binStep: 125,
          ...extra
        }
      });
      expect(response.statusCode).toBe(400);
      expect(response.json().error.code).toBe("INVALID_REQUEST");
    }
    expect(state.marketPrice.priceSolPerToken).not.toHaveBeenCalled();
  });

  it("resumes a partial launch at its captured price instead of fetching a moving price again", async () => {
    const state = await fixture({ mainnetEnabled: true });
    openApps.push(state.app);
    state.launchClient.ensurePosition
      .mockRejectedValueOnce(new Error("position temporarily failed"))
      .mockResolvedValue({
        positionPublicKey: "Position11111111111111111111111111111111111",
        signature: "sig-position"
      });
    const request = {
      method: "POST" as const,
      url: "/api/instant-launch",
      headers: { "x-instadlmm-session": sessionToken },
      payload: {
        tokenMint: state.inspection.mint,
        amountUi: "100",
        rangePercent: 1000,
        feeBps: 100,
        binStep: 125
      }
    };

    const first = await state.app.inject(request);
    const second = await state.app.inject(request);

    expect(first.statusCode).toBe(500);
    expect(second.statusCode).toBe(200);
    expect(second.json()).toMatchObject({ resumed: true, record: { phase: "complete" } });
    expect(state.marketPrice.priceSolPerToken).toHaveBeenCalledOnce();
  });

  it("never lets a new amount or preset silently resume when no compatible pool exists", async () => {
    const state = await fixture({ mainnetEnabled: true });
    openApps.push(state.app);
    state.launchClient.ensurePosition.mockRejectedValueOnce(new Error("position temporarily failed"));
    const base = {
      tokenMint: state.inspection.mint,
      amountUi: "100",
      rangePercent: 1000,
      feeBps: 100,
      binStep: 125
    };
    const first = await state.app.inject({
      method: "POST",
      url: "/api/instant-launch",
      headers: { "x-instadlmm-session": sessionToken },
      payload: base
    });
    const conflict = await state.app.inject({
      method: "POST",
      url: "/api/instant-launch",
      headers: { "x-instadlmm-session": sessionToken },
      payload: { ...base, amountUi: "1" }
    });

    expect(first.statusCode).toBe(500);
    expect(conflict.statusCode).toBe(409);
    expect(conflict.json().error.code).toBe("RESUMABLE_LAUNCH_CONFLICT");
    expect(state.marketPrice.priceSolPerToken).toHaveBeenCalledTimes(2);
  });

  it("starts a smaller new position when the failed launch's pool exists and is compatible", async () => {
    const state = await fixture({ mainnetEnabled: true });
    openApps.push(state.app);
    state.launchClient.ensurePosition
      .mockRejectedValueOnce(new Error("position temporarily failed"))
      .mockResolvedValue({
        positionPublicKey: "NewPosition111111111111111111111111111111111",
        signature: "sig-new-position"
      });
    const base = {
      tokenMint: state.inspection.mint,
      amountUi: "100",
      rangePercent: 1000,
      feeBps: 100,
      binStep: 125
    };
    expect((await state.app.inject({
      method: "POST",
      url: "/api/instant-launch",
      headers: { "x-instadlmm-session": sessionToken },
      payload: base
    })).statusCode).toBe(500);
    state.launchClient.poolExists.mockResolvedValue(true);

    const smaller = await state.app.inject({
      method: "POST",
      url: "/api/instant-launch",
      headers: { "x-instadlmm-session": sessionToken },
      payload: { ...base, amountUi: "1" }
    });

    expect(smaller.statusCode).toBe(200);
    expect(smaller.json()).toMatchObject({ resumed: false, record: { phase: "complete" } });
    expect(state.marketPrice.priceSolPerToken).toHaveBeenCalledTimes(2);
    expect(state.launchClient.assertPoolCompatible).toHaveBeenCalled();
    expect(state.launchClient.createPool).toHaveBeenCalledOnce();
  });

  it("rejects a changed launch when the existing pool's immutable settings are incompatible", async () => {
    const state = await fixture({ mainnetEnabled: true });
    openApps.push(state.app);
    state.launchClient.ensurePosition.mockRejectedValueOnce(new Error("position temporarily failed"));
    const base = {
      tokenMint: state.inspection.mint,
      amountUi: "100",
      rangePercent: 1000,
      feeBps: 100,
      binStep: 125
    };
    expect((await state.app.inject({
      method: "POST",
      url: "/api/instant-launch",
      headers: { "x-instadlmm-session": sessionToken },
      payload: base
    })).statusCode).toBe(500);
    state.launchClient.poolExists.mockResolvedValue(true);
    state.launchClient.assertPoolCompatible.mockRejectedValueOnce(Object.assign(
      new Error("Existing pool fee mismatch"),
      { code: "POOL_CONFIGURATION_MISMATCH", statusCode: 409 }
    ));

    const response = await state.app.inject({
      method: "POST",
      url: "/api/instant-launch",
      headers: { "x-instadlmm-session": sessionToken },
      payload: { ...base, amountUi: "1", feeBps: 200 }
    });

    expect(response.statusCode).toBe(409);
    expect(response.json().error.code).toBe("POOL_CONFIGURATION_MISMATCH");
  });

  it("starts a new blank-max launch when the wallet amount changed before any liquidity chunk", async () => {
    const state = await fixture({ mainnetEnabled: true });
    openApps.push(state.app);
    state.launchClient.ensurePosition.mockRejectedValueOnce(new Error("position temporarily failed"));
    const request = {
      method: "POST" as const,
      url: "/api/instant-launch",
      headers: { "x-instadlmm-session": sessionToken },
      payload: {
        tokenMint: state.inspection.mint,
        rangePercent: 1000,
        feeBps: 100,
        binStep: 125
      }
    };
    expect((await state.app.inject(request)).statusCode).toBe(500);
    state.inspection.walletTokenBalanceRaw = "900000000";
    state.inspection.walletTokenBalanceUi = "900";
    state.launchClient.poolExists.mockResolvedValue(true);

    const changed = await state.app.inject(request);

    expect(changed.statusCode).toBe(200);
    expect(changed.json().resumed).toBe(false);
    expect(changed.json().plan.amountRaw).toBe("900000000");
    expect(state.marketPrice.priceSolPerToken).toHaveBeenCalledTimes(2);
  });

  it("surfaces the requested 500 bin step as an exact on-chain validation error", async () => {
    const state = await fixture();
    openApps.push(state.app);
    const response = await state.app.inject({
      method: "POST",
      url: "/api/plan",
      headers: { "x-instadlmm-session": sessionToken },
      payload: {
        network: "devnet",
        tokenMint: state.inspection.mint,
        initialPriceSol: "0.000001",
        rangePercent: 500,
        feeBps: 100,
        binStep: 500
      }
    });
    expect(response.statusCode).toBe(400);
    expect(response.json().error).toMatchObject({ code: "BIN_STEP_UNSUPPORTED" });
  });
});
