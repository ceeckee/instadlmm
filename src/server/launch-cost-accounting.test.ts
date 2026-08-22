import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Keypair } from "@solana/web3.js";
import { describe, expect, it, vi } from "vitest";

import { LaunchCostAccountingService } from "./launch-cost-accounting.js";
import { LaunchJournal, type LaunchJournalRecord } from "./launch-journal.js";

const wallet = Keypair.generate().publicKey;

describe("LaunchCostAccountingService", () => {
  it("sums unique confirmed wallet balance deltas from one batch", async () => {
    const journal = new LaunchJournal(await mkdtemp(join(tmpdir(), "instadlmm-accounting-")));
    const record = await completedLaunch(journal, {
      poolCreateSignature: "sig-pool",
      positionCreateSignature: "sig-position",
      liquiditySignatures: ["sig-position", "sig-liquidity"]
    });
    const reader = {
      getParsedTransactions: vi.fn().mockResolvedValue([
        parsedTransaction(wallet.toBase58(), 1_000, 2),
        parsedTransaction(wallet.toBase58(), 2_000, 0),
        parsedTransaction(wallet.toBase58(), 3_000, 1)
      ])
    };
    const service = new LaunchCostAccountingService(reader, journal, {
      now: () => Date.parse("2026-08-22T12:00:00.000Z")
    });

    const [accounted] = await service.hydrateMany([record], wallet);

    expect(reader.getParsedTransactions).toHaveBeenCalledOnce();
    expect(reader.getParsedTransactions).toHaveBeenCalledWith(
      ["sig-pool", "sig-position", "sig-liquidity"],
      { commitment: "confirmed", maxSupportedTransactionVersion: 0 }
    );
    expect(accounted.launchCost).toEqual({
      status: "complete",
      totalLamports: "6000",
      transactionCount: 3,
      missingTransactionCount: 0,
      calculatedAt: "2026-08-22T12:00:00.000Z"
    });
  });

  it("infers historical created and reused pool actions", async () => {
    const journal = new LaunchJournal(await mkdtemp(join(tmpdir(), "instadlmm-accounting-")));
    const created = await completedLaunch(journal, {
      poolCreateSignature: "sig-created-pool",
      positionCreateSignature: "sig-created-position"
    });
    const reused = await completedLaunch(journal, {
      positionCreateSignature: "sig-reused-position",
      liquiditySignatures: ["sig-reused-liquidity"]
    });
    const reader = {
      getParsedTransactions: vi.fn().mockResolvedValue([
        parsedTransaction(wallet.toBase58(), 100, 0),
        parsedTransaction(wallet.toBase58(), 200, 0),
        parsedTransaction(wallet.toBase58(), 300, 0),
        parsedTransaction(wallet.toBase58(), 400, 0)
      ])
    };
    const service = new LaunchCostAccountingService(reader, journal);

    const [accountedCreated, accountedReused] = await service.hydrateMany([created, reused], wallet);

    expect(accountedCreated.poolAction).toBe("created");
    expect(accountedReused.poolAction).toBe("reused");
  });

  it("persists an incomplete result when transaction metadata is missing", async () => {
    const journal = new LaunchJournal(await mkdtemp(join(tmpdir(), "instadlmm-accounting-")));
    const record = await completedLaunch(journal, {
      positionCreateSignature: "sig-position",
      liquiditySignatures: ["sig-missing"]
    });
    const reader = {
      getParsedTransactions: vi.fn().mockResolvedValue([
        parsedTransaction(wallet.toBase58(), 500, 0),
        null
      ])
    };
    const now = Date.parse("2026-08-22T12:00:00.000Z");
    const service = new LaunchCostAccountingService(reader, journal, { now: () => now });

    const [accounted] = await service.hydrateMany([record], wallet);

    expect(accounted.launchCost).toEqual({
      status: "incomplete",
      transactionCount: 2,
      missingTransactionCount: 1,
      calculatedAt: "2026-08-22T12:00:00.000Z",
      retryAfter: "2026-08-22T12:05:00.000Z"
    });
  });

  it("does not call RPC again before an incomplete-result cooldown", async () => {
    const journal = new LaunchJournal(await mkdtemp(join(tmpdir(), "instadlmm-accounting-")));
    const record = await completedLaunch(journal, { liquiditySignatures: ["sig-missing"] });
    const reader = { getParsedTransactions: vi.fn().mockResolvedValue([null]) };
    const now = Date.parse("2026-08-22T12:00:00.000Z");
    const service = new LaunchCostAccountingService(reader, journal, { now: () => now });

    const [first] = await service.hydrateMany([record], wallet);
    const [second] = await service.hydrateMany([first], wallet);

    expect(reader.getParsedTransactions).toHaveBeenCalledOnce();
    expect(second.launchCost).toEqual(first.launchCost);
  });

  it("returns a cached complete result without an RPC call", async () => {
    const journal = new LaunchJournal(await mkdtemp(join(tmpdir(), "instadlmm-accounting-")));
    const record = await completedLaunch(journal, { liquiditySignatures: ["sig-liquidity"] });
    const cached = await journal.recordAccounting(record.id, {
      status: "complete",
      totalLamports: "900",
      transactionCount: 1,
      missingTransactionCount: 0,
      calculatedAt: "2026-08-22T11:00:00.000Z"
    }, "reused");
    const reader = { getParsedTransactions: vi.fn() };
    const service = new LaunchCostAccountingService(reader, journal);

    const [result] = await service.hydrateMany([cached], wallet);

    expect(result).toEqual(cached);
    expect(reader.getParsedTransactions).not.toHaveBeenCalled();
  });
});

async function completedLaunch(
  journal: LaunchJournal,
  signatures: Pick<
    LaunchJournalRecord,
    "poolCreateSignature" | "positionCreateSignature" | "liquiditySignatures"
  >
) {
  const manifest = {
    network: "mainnet-beta",
    tokenMint: Keypair.generate().publicKey.toBase58(),
    activeBinId: -100,
    amountRaw: "1000"
  };
  const id = `${Math.random().toString(16).slice(2).padEnd(24, "0")}`.slice(0, 24);
  await journal.create(id, manifest);
  await journal.transition(id, "pool-created", {
    poolAddress: Keypair.generate().publicKey.toBase58(),
    poolCreateSignature: signatures.poolCreateSignature
  });
  await journal.transition(id, "position-created", {
    positionPublicKey: Keypair.generate().publicKey.toBase58(),
    positionCreateSignature: signatures.positionCreateSignature
  });
  await journal.transition(id, "depositing", {
    liquiditySignatures: signatures.liquiditySignatures ?? []
  });
  return journal.transition(id, "complete");
}

function parsedTransaction(walletAddress: string, deltaLamports: number, walletIndex: number) {
  const accountKeys = Array.from({ length: walletIndex + 1 }, () => ({
    pubkey: Keypair.generate().publicKey,
    signer: false,
    writable: false,
    source: "transaction" as const
  }));
  accountKeys[walletIndex] = {
    pubkey: { toBase58: () => walletAddress } as never,
    signer: true,
    writable: true,
    source: "transaction" as const
  };
  const preBalances = accountKeys.map(() => 10_000);
  const postBalances = [...preBalances];
  postBalances[walletIndex] -= deltaLamports;
  return {
    meta: { preBalances, postBalances },
    transaction: { message: { accountKeys } }
  };
}
