import { Keypair } from "@solana/web3.js";

import {
  ExitJournal,
  type ExitActivePhase,
  type ExitJournalRecord
} from "./exit-journal.js";
import {
  JupiterExecutionAmbiguousError,
  JupiterNoRouteError,
  type JupiterExecutionResult,
  type JupiterPreparedOrder
} from "./jupiter-swap.js";

export interface ExitPositionScope {
  poolAddress: string;
  tokenMint: string;
}

export interface ExitMeteoraClient {
  resolvePosition(positionPublicKey: string, walletPublicKey: string): Promise<ExitPositionScope | undefined>;
  positionExists(positionPublicKey: string): Promise<boolean>;
  tokenBalanceRaw(tokenMint: string, walletPublicKey: string): Promise<string>;
  reconcileSubmission(
    signature: string,
    lastValidBlockHeight: number
  ): Promise<"confirmed" | "failed" | "expired" | "pending">;
  currentBlockHeight(): Promise<number>;
  withdrawPosition(input: {
    positionPublicKey: string;
    wallet: Keypair;
    onConfirmed(signature: string): Promise<void>;
  }): Promise<void>;
}

export interface ExitJupiterClient {
  prepareOrder(input: {
    inputMint: string;
    amountRaw: string;
    wallet: Keypair;
  }): Promise<JupiterPreparedOrder>;
  execute(input: {
    requestId: string;
    signedTransaction: string;
    lastValidBlockHeight?: number;
  }): Promise<JupiterExecutionResult>;
}

export class ExitRunner {
  private readonly active = new Map<string, Promise<ExitJournalRecord>>();

  constructor(
    private readonly meteora: ExitMeteoraClient,
    private readonly jupiter: ExitJupiterClient,
    private readonly journal: ExitJournal
  ) {}

  async run(positionPublicKey: string, wallet: Keypair): Promise<ExitJournalRecord> {
    return this.exclusive(positionPublicKey, async () => {
      let record = await this.journal.findActiveByPosition(positionPublicKey);
      if (!record) {
        const scope = await this.meteora.resolvePosition(
          positionPublicKey,
          wallet.publicKey.toBase58()
        );
        if (!scope) throw new Error("Selected Meteora position was not found on chain.");
        const preBalanceRaw = await this.meteora.tokenBalanceRaw(
          scope.tokenMint,
          wallet.publicKey.toBase58()
        );
        record = await this.journal.createOrRead({
          walletPublicKey: wallet.publicKey.toBase58(),
          positionPublicKey,
          poolAddress: scope.poolAddress,
          tokenMint: scope.tokenMint,
          preBalanceRaw
        });
      }
      this.assertWallet(record, wallet);
      if (
        record.phase === "failed" &&
        (record.resumeFrom === "planned" || record.resumeFrom === "withdrawing")
      ) {
        const ambiguous = record.resumeFrom === "withdrawing"
          ? ambiguousWithdrawal(record.lastError)
          : undefined;
        if (ambiguous) {
          const status = await this.meteora.reconcileSubmission(
            ambiguous.signature,
            ambiguous.lastValidBlockHeight
          );
          if (status === "pending") return record;
          record = await this.journal.resume(record.id);
          if (status === "confirmed") {
            record = await this.journal.transition(record.id, "withdrawing", {
              withdrawalSignatures: [
                ...new Set([...record.withdrawalSignatures, ambiguous.signature])
              ]
            });
          }
        } else {
          record = await this.journal.resume(record.id);
        }
      }
      if (record.phase === "complete" || record.phase === "withdrawn-awaiting-route" || record.phase === "failed") {
        return record;
      }
      return this.continueRun(record, wallet);
    });
  }

  async retrySale(id: string, wallet: Keypair): Promise<ExitJournalRecord> {
    const initial = await this.journal.read(id);
    return this.exclusive(initial.positionPublicKey, async () => {
      let record = await this.journal.read(id);
      this.assertWallet(record, wallet);
      if (record.phase === "complete") return record;
      if (record.phase === "failed") {
        record = await this.journal.resume(id);
      }
      if (record.phase === "swap-executing" && record.swap) {
        let currentBlockHeight: number | undefined;
        try {
          currentBlockHeight = record.swap.lastValidBlockHeight === undefined
            ? undefined
            : await this.meteora.currentBlockHeight();
        } catch (error) {
          return this.journal.fail(record.id, "swap-executing", error);
        }
        if (!orderExpired(record.swap.expiresAt, record.swap.lastValidBlockHeight, currentBlockHeight)) {
          return this.executePrepared(record, wallet);
        }
        const expired = await this.journal.fail(record.id, "withdrawn", Object.assign(
          new Error("Persisted Jupiter order expired before its execution could be reconciled."),
          { code: "JUPITER_ORDER_EXPIRED" }
        ));
        record = await this.journal.resume(expired.id);
      }
      if (![
        "withdrawn",
        "withdrawn-awaiting-route",
        "swap-prepared"
      ].includes(record.phase)) {
        throw new Error(`Exit ${id} is not ready for a sale retry.`);
      }
      let currentBalanceRaw: string;
      let remaining: string;
      try {
        currentBalanceRaw = await this.meteora.tokenBalanceRaw(
          record.tokenMint,
          wallet.publicKey.toBase58()
        );
        remaining = positiveDelta(currentBalanceRaw, record.preBalanceRaw);
      } catch (error) {
        return this.journal.fail(record.id, asResumePhase(record.phase, "withdrawn"), error);
      }
      if (remaining === "0") {
        return this.journal.transition(record.id, "complete", {
          postBalanceRaw: currentBalanceRaw,
          sellAmountRaw: "0"
        });
      }
      record = await this.updateWithdrawnBalance(record, currentBalanceRaw, remaining);
      return this.prepareAndExecute(record, wallet);
    });
  }

  private async continueRun(record: ExitJournalRecord, wallet: Keypair): Promise<ExitJournalRecord> {
    if (record.phase === "planned") {
      const preBalanceRaw = await this.meteora.tokenBalanceRaw(
        record.tokenMint,
        wallet.publicKey.toBase58()
      );
      record = await this.journal.refreshPlannedBaseline(record.id, preBalanceRaw);
      record = await this.journal.transition(record.id, "withdrawing");
    }
    if (record.phase === "withdrawing") {
      try {
        if (await this.meteora.positionExists(record.positionPublicKey)) {
          await this.meteora.withdrawPosition({
            positionPublicKey: record.positionPublicKey,
            wallet,
            onConfirmed: async (signature) => {
              const current = await this.journal.read(record.id);
              const signatures = [...new Set([...current.withdrawalSignatures, signature])];
              record = await this.journal.transition(record.id, "withdrawing", {
                withdrawalSignatures: signatures
              });
            }
          });
        }
        if (await this.meteora.positionExists(record.positionPublicKey)) {
          throw new Error("Selected position still exists after the withdrawal transactions.");
        }
        const postBalanceRaw = await this.meteora.tokenBalanceRaw(
          record.tokenMint,
          wallet.publicKey.toBase58()
        );
        record = await this.journal.transition(record.id, "withdrawn", {
          postBalanceRaw,
          sellAmountRaw: positiveDelta(postBalanceRaw, record.preBalanceRaw)
        });
      } catch (error) {
        const resumeFrom: ExitActivePhase = record.withdrawalSignatures.length === 0 &&
          !isAmbiguousSubmissionError(error)
          ? "planned"
          : "withdrawing";
        return this.journal.fail(record.id, resumeFrom, error);
      }
    }
    if (record.phase !== "withdrawn") return record;
    if (record.sellAmountRaw === "0") return this.journal.transition(record.id, "complete");
    return this.prepareAndExecute(record, wallet);
  }

  private async prepareAndExecute(
    record: ExitJournalRecord,
    wallet: Keypair
  ): Promise<ExitJournalRecord> {
    if (!record.sellAmountRaw || record.sellAmountRaw === "0") {
      return this.journal.transition(record.id, "complete");
    }
    try {
      const order = await this.jupiter.prepareOrder({
        inputMint: record.tokenMint,
        amountRaw: record.sellAmountRaw,
        wallet
      });
      record = await this.journal.transition(record.id, "swap-prepared", { swap: order });
    } catch (error) {
      if (error instanceof JupiterNoRouteError) {
        return this.journal.transition(record.id, "withdrawn-awaiting-route");
      }
      return this.journal.fail(record.id, asResumePhase(record.phase, "withdrawn"), error);
    }
    return this.executePrepared(record, wallet);
  }

  private async executePrepared(
    record: ExitJournalRecord,
    wallet: Keypair
  ): Promise<ExitJournalRecord> {
    if (!record.swap) throw new Error("Prepared exit is missing its persisted Jupiter order.");
    const swap = record.swap;
    record = await this.journal.transition(record.id, "swap-executing");
    try {
      const result = await this.jupiter.execute({
        requestId: swap.requestId,
        signedTransaction: swap.signedTransaction,
        ...(swap.lastValidBlockHeight === undefined
          ? {}
          : { lastValidBlockHeight: swap.lastValidBlockHeight })
      });
      if (result.status === "success") {
        const currentBalanceRaw = await this.meteora.tokenBalanceRaw(
          record.tokenMint,
          wallet.publicKey.toBase58()
        );
        const remaining = positiveDelta(currentBalanceRaw, record.preBalanceRaw);
        if (result.inputAmountRaw !== record.sellAmountRaw || remaining !== "0") {
          record = await this.journal.transition(record.id, "swap-executing", {
            swapSignature: result.signature,
            outputAmountRaw: result.outputAmountRaw,
            sellAmountRaw: remaining
          });
          return this.journal.fail(record.id, "withdrawn", Object.assign(
            new Error("Jupiter returned success, but selected-position token proceeds remain in the wallet."),
            { code: "JUPITER_BALANCE_REMAINS", signature: result.signature }
          ));
        }
        return this.journal.transition(record.id, "complete", {
          swapSignature: result.signature,
          outputAmountRaw: result.outputAmountRaw
        });
      }
      return this.journal.fail(record.id, "withdrawn", Object.assign(
        new Error(result.error),
        { code: `JUPITER_${result.code}`, signature: result.signature }
      ));
    } catch (error) {
      const resumeFrom: ExitActivePhase = error instanceof JupiterExecutionAmbiguousError
        ? "swap-executing"
        : "withdrawn";
      return this.journal.fail(record.id, resumeFrom, error);
    }
  }

  private async updateWithdrawnBalance(
    record: ExitJournalRecord,
    postBalanceRaw: string,
    sellAmountRaw: string
  ): Promise<ExitJournalRecord> {
    if (record.phase === "swap-prepared") {
      const failed = await this.journal.fail(
        record.id,
        "withdrawn",
        new Error("Prepared Jupiter order was replaced after balance reconciliation.")
      );
      record = await this.journal.resume(failed.id);
    }
    return this.journal.transition(record.id, record.phase, {
      postBalanceRaw,
      sellAmountRaw,
      swap: undefined
    });
  }

  private assertWallet(record: ExitJournalRecord, wallet: Keypair): void {
    if (record.walletPublicKey !== wallet.publicKey.toBase58()) {
      throw new Error("Exit journal belongs to a different wallet.");
    }
  }

  private async exclusive(
    positionPublicKey: string,
    operation: () => Promise<ExitJournalRecord>
  ): Promise<ExitJournalRecord> {
    const existing = this.active.get(positionPublicKey);
    if (existing) return existing;
    const promise = operation().finally(() => {
      if (this.active.get(positionPublicKey) === promise) this.active.delete(positionPublicKey);
    });
    this.active.set(positionPublicKey, promise);
    return promise;
  }
}

function positiveDelta(postBalanceRaw: string, preBalanceRaw: string): string {
  const post = parseRaw(postBalanceRaw);
  const pre = parseRaw(preBalanceRaw);
  if (post < pre) {
    throw Object.assign(
      new Error("Wallet token balance fell below the preserved pre-exit baseline."),
      { code: "PRESERVED_BALANCE_DECREASED" }
    );
  }
  return (post - pre).toString();
}

function parseRaw(value: string): bigint {
  if (!/^\d+$/.test(value)) throw new Error("Token balance must be a non-negative integer string.");
  return BigInt(value);
}

function asResumePhase(phase: string, fallback: ExitActivePhase): ExitActivePhase {
  return phase === "planned" ||
    phase === "withdrawing" ||
    phase === "withdrawn" ||
    phase === "swap-prepared" ||
    phase === "swap-executing" ||
    phase === "withdrawn-awaiting-route"
    ? phase
    : fallback;
}

function ambiguousWithdrawal(value: unknown): {
  signature: string;
  lastValidBlockHeight: number;
} | undefined {
  if (!value || typeof value !== "object") return undefined;
  const error = value as Record<string, unknown>;
  return (error.code === "CONFIRMATION_UNKNOWN" || error.code === "SUBMISSION_UNKNOWN") &&
    typeof error.signature === "string" &&
    Number.isSafeInteger(error.lastValidBlockHeight)
    ? {
        signature: error.signature,
        lastValidBlockHeight: error.lastValidBlockHeight as number
      }
    : undefined;
}

function isAmbiguousSubmissionError(value: unknown): boolean {
  if (!value || typeof value !== "object") return false;
  const code = (value as { code?: unknown }).code;
  return code === "CONFIRMATION_UNKNOWN" || code === "SUBMISSION_UNKNOWN";
}

function orderExpired(
  expiresAt?: string,
  lastValidBlockHeight?: number,
  currentBlockHeight?: number
): boolean {
  return (expiresAt !== undefined && Date.parse(expiresAt) <= Date.now()) ||
    (lastValidBlockHeight !== undefined &&
      currentBlockHeight !== undefined &&
      currentBlockHeight > lastValidBlockHeight);
}
