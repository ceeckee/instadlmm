import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Keypair } from "@solana/web3.js";
import { describe, expect, it, vi } from "vitest";

import { LaunchJournal } from "./launch-journal.js";
import { PositionService } from "./position-service.js";

describe("PositionService launch accounting", () => {
  it("backfills and projects cached actual launch cost for the current position", async () => {
    const wallet = Keypair.generate();
    const positionPublicKey = Keypair.generate().publicKey.toBase58();
    const poolAddress = Keypair.generate().publicKey.toBase58();
    const tokenMint = Keypair.generate().publicKey.toBase58();
    const journal = new LaunchJournal(await mkdtemp(join(tmpdir(), "instadlmm-position-service-")));
    const manifest = {
      network: "mainnet-beta",
      tokenMint,
      feeBps: 100,
      binStep: 125,
      upperMultiplier: 11,
      marketPrice: { priceSolPerToken: "0.000001" }
    };
    const id = "abcdefabcdefabcdefabcdef";
    await journal.create(id, manifest);
    await journal.transition(id, "pool-created", { poolAddress, poolCreateSignature: "sig-pool" });
    await journal.transition(id, "position-created", { positionPublicKey, positionCreateSignature: "sig-position" });
    await journal.transition(id, "depositing", { liquiditySignatures: ["sig-liquidity"] });
    await journal.transition(id, "complete");
    const position = {
      positionPublicKey,
      poolAddress,
      tokenMint,
      tokenDecimals: 6,
      owner: wallet.publicKey.toBase58(),
      feeOwner: wallet.publicKey.toBase58(),
      activeBinId: -600,
      lowerBinId: -605,
      upperBinId: -460,
      amounts: { tokenRaw: "40", tokenUi: "0.00004", solRaw: "0", solUi: "0" },
      fees: { tokenRaw: "1", tokenUi: "0.000001", solRaw: "2", solUi: "0.000000002" },
      rewards: [],
      lastUpdatedAt: "123"
    };
    const accounting = {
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
    const service = new PositionService(
      { listPositions: vi.fn().mockResolvedValue([position]) } as never,
      journal,
      { list: vi.fn().mockResolvedValue([]) } as never,
      {} as never,
      accounting
    );

    const result = await service.list(wallet);

    expect(accounting.hydrateMany).toHaveBeenCalledOnce();
    expect(accounting.hydrateMany).toHaveBeenCalledWith(expect.any(Array), wallet.publicKey);
    expect(result.positions[0].launch).toMatchObject({
      poolAction: "created",
      launchCostStatus: "complete",
      totalLaunchCostLamports: "12345",
      totalLaunchCostSol: "0.000012345",
      missingLaunchTransactions: 0
    });
  });
});
