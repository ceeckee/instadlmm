import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Keypair } from "@solana/web3.js";
import { describe, expect, it, vi } from "vitest";

import { ExitJournal } from "./exit-journal.js";
import { ExitRunner, type ExitMeteoraClient } from "./exit-runner.js";
import {
  JupiterExecutionAmbiguousError,
  JupiterNoRouteError,
  type JupiterExecutionResult,
  type JupiterPreparedOrder
} from "./jupiter-swap.js";

const pool = Keypair.generate().publicKey.toBase58();
const position = Keypair.generate().publicKey.toBase58();
const tokenMint = Keypair.generate().publicKey.toBase58();

async function fixture(options: {
  pre?: string;
  post?: string;
  orderError?: Error;
  executeError?: Error;
  executeResult?: JupiterExecutionResult;
  withdrawErrorOnce?: Error;
  withdrawBeforeConfirmationErrorOnce?: Error;
  reconciliation?: "confirmed" | "failed" | "expired" | "pending";
  postSwap?: string;
  orderExpiresAt?: string;
  currentBlockHeight?: number;
  blockHeightError?: Error;
} = {}) {
  const wallet = Keypair.generate();
  let exists = true;
  let balance = options.pre ?? "10";
  let withdrawalAttempts = 0;
  const meteora: ExitMeteoraClient = {
    resolvePosition: vi.fn().mockResolvedValue({ poolAddress: pool, tokenMint }),
    positionExists: vi.fn().mockImplementation(async () => exists),
    tokenBalanceRaw: vi.fn().mockImplementation(async () => balance),
    reconcileSubmission: vi.fn().mockImplementation(async () => {
      const result = options.reconciliation ?? "pending";
      if (result === "confirmed") {
        exists = false;
        balance = options.post ?? "50";
      }
      return result;
    }),
    currentBlockHeight: options.blockHeightError
      ? vi.fn().mockRejectedValue(options.blockHeightError)
      : vi.fn().mockResolvedValue(options.currentBlockHeight ?? 0),
    withdrawPosition: vi.fn().mockImplementation(async ({ onConfirmed }) => {
      withdrawalAttempts += 1;
      if (withdrawalAttempts === 1 && options.withdrawBeforeConfirmationErrorOnce) {
        throw options.withdrawBeforeConfirmationErrorOnce;
      }
      await onConfirmed("remove-1");
      if (withdrawalAttempts === 1 && options.withdrawErrorOnce) {
        throw options.withdrawErrorOnce;
      }
      await onConfirmed("remove-2");
      exists = false;
      balance = options.post ?? "50";
    })
  };
  const prepared: JupiterPreparedOrder = {
    requestId: "request-1",
    signedTransaction: "signed-transaction",
    inputAmountRaw: "40",
    expectedOutputRaw: "900",
    minimumOutputRaw: "850",
    router: "iris",
    lastValidBlockHeight: 999,
    ...(options.orderExpiresAt ? { expiresAt: options.orderExpiresAt } : {})
  };
  const jupiter = {
    prepareOrder: options.orderError
      ? vi.fn().mockRejectedValue(options.orderError)
      : vi.fn().mockResolvedValue(prepared),
    execute: options.executeError
      ? vi.fn().mockRejectedValue(options.executeError)
      : vi.fn().mockImplementation(async () => {
          const result = options.executeResult ?? {
            status: "success" as const,
            signature: "swap-signature",
            inputAmountRaw: "40",
            outputAmountRaw: "901"
          };
          if (result.status === "success") balance = options.postSwap ?? (options.pre ?? "10");
          return result;
        })
  };
  const root = await mkdtemp(join(tmpdir(), "instadlmm-exit-runner-"));
  const journal = new ExitJournal(root);
  const runner = new ExitRunner(meteora, jupiter, journal);
  return { wallet, meteora, jupiter, journal, runner, setBalance: (value: string) => { balance = value; } };
}

describe("exit runner", () => {
  it("withdraws sequentially, preserves existing inventory, and sells only the positive delta", async () => {
    const state = await fixture();

    const result = await state.runner.run(position, state.wallet);

    expect(result).toMatchObject({
      phase: "complete",
      preBalanceRaw: "10",
      postBalanceRaw: "50",
      sellAmountRaw: "40",
      withdrawalSignatures: ["remove-1", "remove-2"],
      swapSignature: "swap-signature",
      outputAmountRaw: "901"
    });
    expect(state.jupiter.prepareOrder).toHaveBeenCalledWith({
      inputMint: tokenMint,
      amountRaw: "40",
      wallet: state.wallet
    });
  });

  it("finishes without Jupiter when withdrawal adds no selected-token balance", async () => {
    const state = await fixture({ pre: "10", post: "10" });

    await expect(state.runner.run(position, state.wallet)).resolves.toMatchObject({
      phase: "complete",
      sellAmountRaw: "0"
    });
    expect(state.jupiter.prepareOrder).not.toHaveBeenCalled();
  });

  it("keeps withdrawn tokens safe and retryable when Jupiter has no route", async () => {
    const state = await fixture({ orderError: new JupiterNoRouteError() });

    const result = await state.runner.run(position, state.wallet);

    expect(result.phase).toBe("withdrawn-awaiting-route");
    expect(result.sellAmountRaw).toBe("40");
    expect(state.meteora.withdrawPosition).toHaveBeenCalledOnce();
  });

  it("retries the exact persisted order after ambiguous execution without withdrawing twice", async () => {
    const state = await fixture({ executeError: new JupiterExecutionAmbiguousError() });
    const failed = await state.runner.run(position, state.wallet);
    expect(failed).toMatchObject({ phase: "failed", resumeFrom: "swap-executing" });

    vi.mocked(state.jupiter.execute).mockResolvedValueOnce({
      status: "success",
      signature: "swap-signature",
      inputAmountRaw: "40",
      outputAmountRaw: "901"
    });
    state.setBalance("10");
    const completed = await state.runner.retrySale(failed.id, state.wallet);

    expect(completed.phase).toBe("complete");
    expect(state.meteora.withdrawPosition).toHaveBeenCalledOnce();
    expect(state.jupiter.prepareOrder).toHaveBeenCalledOnce();
    expect(state.jupiter.execute).toHaveBeenLastCalledWith({
      requestId: "request-1",
      signedTransaction: "signed-transaction",
      lastValidBlockHeight: 999
    });
  });

  it("deduplicates concurrent requests for the same selected position", async () => {
    const state = await fixture();

    const [first, second] = await Promise.all([
      state.runner.run(position, state.wallet),
      state.runner.run(position, state.wallet)
    ]);

    expect(first.id).toBe(second.id);
    expect(state.meteora.withdrawPosition).toHaveBeenCalledOnce();
  });

  it("resumes a failed withdrawal after rechecking the position on chain", async () => {
    const state = await fixture({ withdrawErrorOnce: new Error("RPC confirmation unavailable") });

    const failed = await state.runner.run(position, state.wallet);
    expect(failed).toMatchObject({ phase: "failed", resumeFrom: "withdrawing" });

    const completed = await state.runner.run(position, state.wallet);

    expect(completed).toMatchObject({
      phase: "complete",
      withdrawalSignatures: ["remove-1", "remove-2"]
    });
    expect(state.meteora.withdrawPosition).toHaveBeenCalledTimes(2);
  });

  it("does not resubmit while an ambiguous withdrawal signature is still pending", async () => {
    const unknown = Object.assign(new Error("RPC confirmation unavailable"), {
      code: "CONFIRMATION_UNKNOWN",
      signature: "pending-signature",
      lastValidBlockHeight: 777
    });
    const state = await fixture({ withdrawErrorOnce: unknown, reconciliation: "pending" });

    await state.runner.run(position, state.wallet);
    const stillPending = await state.runner.run(position, state.wallet);

    expect(stillPending).toMatchObject({ phase: "failed", resumeFrom: "withdrawing" });
    expect(state.meteora.reconcileSubmission).toHaveBeenCalledWith("pending-signature", 777);
    expect(state.meteora.withdrawPosition).toHaveBeenCalledOnce();
  });

  it("reconciles a confirmed ambiguous withdrawal before continuing to the sale", async () => {
    const unknown = Object.assign(new Error("RPC confirmation unavailable"), {
      code: "CONFIRMATION_UNKNOWN",
      signature: "confirmed-signature",
      lastValidBlockHeight: 778
    });
    const state = await fixture({ withdrawErrorOnce: unknown, reconciliation: "confirmed" });

    await state.runner.run(position, state.wallet);
    const completed = await state.runner.run(position, state.wallet);

    expect(completed).toMatchObject({
      phase: "complete",
      withdrawalSignatures: ["remove-1", "confirmed-signature"]
    });
    expect(state.meteora.withdrawPosition).toHaveBeenCalledOnce();
  });

  it("does not report complete while selected-position proceeds remain in the wallet", async () => {
    const state = await fixture({ postSwap: "20" });

    const result = await state.runner.run(position, state.wallet);

    expect(result).toMatchObject({ phase: "failed", resumeFrom: "withdrawn" });
    expect(result.lastError).toMatchObject({ code: "JUPITER_BALANCE_REMAINS" });
  });

  it("stops when a swap reduces the balance below the preserved baseline", async () => {
    const state = await fixture({ postSwap: "5" });

    const result = await state.runner.run(position, state.wallet);

    expect(result).toMatchObject({ phase: "failed", resumeFrom: "withdrawn" });
    expect(result.lastError).toMatchObject({ code: "PRESERVED_BALANCE_DECREASED" });
  });

  it("refreshes a stale planned baseline immediately before withdrawal", async () => {
    const state = await fixture({ post: "70", postSwap: "30" });
    await state.journal.createOrRead({
      walletPublicKey: state.wallet.publicKey.toBase58(),
      positionPublicKey: position,
      poolAddress: pool,
      tokenMint,
      preBalanceRaw: "10"
    });
    state.setBalance("30");

    const result = await state.runner.run(position, state.wallet);

    expect(result).toMatchObject({ phase: "complete", preBalanceRaw: "30", sellAmountRaw: "40" });
    expect(state.jupiter.prepareOrder).toHaveBeenCalledWith({
      inputMint: tokenMint,
      amountRaw: "40",
      wallet: state.wallet
    });
  });

  it("returns to planned and refreshes the baseline after a pre-submission failure", async () => {
    const state = await fixture({
      post: "70",
      postSwap: "30",
      withdrawBeforeConfirmationErrorOnce: new Error("simulation failed")
    });

    const failed = await state.runner.run(position, state.wallet);
    expect(failed).toMatchObject({ phase: "failed", resumeFrom: "planned" });
    state.setBalance("30");

    const completed = await state.runner.run(position, state.wallet);
    expect(completed).toMatchObject({ phase: "complete", preBalanceRaw: "30", sellAmountRaw: "40" });
  });

  it("replaces a known-expired ambiguous Jupiter order after rereading the wallet", async () => {
    const state = await fixture({
      executeError: new JupiterExecutionAmbiguousError(),
      orderExpiresAt: "2020-01-01T00:00:00.000Z"
    });
    const failed = await state.runner.run(position, state.wallet);
    expect(failed).toMatchObject({ phase: "failed", resumeFrom: "swap-executing" });
    vi.mocked(state.jupiter.execute).mockImplementationOnce(async () => {
      state.setBalance("10");
      return {
        status: "success",
        signature: "replacement-swap",
        inputAmountRaw: "40",
        outputAmountRaw: "902"
      };
    });

    const completed = await state.runner.retrySale(failed.id, state.wallet);

    expect(completed.phase).toBe("complete");
    expect(state.jupiter.prepareOrder).toHaveBeenCalledTimes(2);
    expect(state.jupiter.execute).toHaveBeenCalledTimes(2);
  });

  it("replaces an aggregator order after its Solana block-height expiry", async () => {
    const state = await fixture({
      executeError: new JupiterExecutionAmbiguousError(),
      currentBlockHeight: 1_000
    });
    const failed = await state.runner.run(position, state.wallet);
    vi.mocked(state.jupiter.execute).mockImplementationOnce(async () => {
      state.setBalance("10");
      return {
        status: "success",
        signature: "replacement-swap",
        inputAmountRaw: "40",
        outputAmountRaw: "903"
      };
    });

    const completed = await state.runner.retrySale(failed.id, state.wallet);

    expect(completed.phase).toBe("complete");
    expect(state.meteora.currentBlockHeight).toHaveBeenCalled();
    expect(state.jupiter.prepareOrder).toHaveBeenCalledTimes(2);
  });

  it("keeps an ambiguous swap retryable when block-height lookup fails", async () => {
    const state = await fixture({
      executeError: new JupiterExecutionAmbiguousError(),
      blockHeightError: new Error("RPC height unavailable")
    });
    const failed = await state.runner.run(position, state.wallet);

    const retryable = await state.runner.retrySale(failed.id, state.wallet);

    expect(retryable).toMatchObject({ phase: "failed", resumeFrom: "swap-executing" });
    expect(state.jupiter.execute).toHaveBeenCalledOnce();
  });
});
