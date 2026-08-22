import type {
  GetVersionedTransactionConfig,
  ParsedTransactionWithMeta,
  PublicKey
} from "@solana/web3.js";

import {
  type LaunchCostAccounting,
  type LaunchJournal,
  type LaunchJournalRecord,
  type PoolAction
} from "./launch-journal.js";

const DEFAULT_RETRY_COOLDOWN_MS = 5 * 60_000;

export interface LaunchTransactionReader {
  getParsedTransactions(
    signatures: string[],
    config?: GetVersionedTransactionConfig
  ): Promise<Array<ParsedTransactionWithMeta | null>>;
}

export interface LaunchCostAccountingContract {
  hydrateMany(
    records: LaunchJournalRecord[],
    walletPublicKey: PublicKey
  ): Promise<LaunchJournalRecord[]>;
}

interface LaunchCostAccountingOptions {
  cooldownMs?: number;
  now?: () => number;
}

export class LaunchCostAccountingService implements LaunchCostAccountingContract {
  private readonly cooldownMs: number;
  private readonly now: () => number;

  constructor(
    private readonly reader: LaunchTransactionReader,
    private readonly journal: LaunchJournal,
    options: LaunchCostAccountingOptions = {}
  ) {
    this.cooldownMs = options.cooldownMs ?? DEFAULT_RETRY_COOLDOWN_MS;
    this.now = options.now ?? Date.now;
  }

  async hydrateMany(
    records: LaunchJournalRecord[],
    walletPublicKey: PublicKey
  ): Promise<LaunchJournalRecord[]> {
    const nowMs = this.now();
    const eligible = records.filter((record) => needsAccounting(record, nowMs));
    if (eligible.length === 0) return records;

    const signatures = unique(eligible.flatMap(signaturesFor));
    let transactions: Array<ParsedTransactionWithMeta | null>;
    try {
      transactions = signatures.length === 0
        ? []
        : await this.reader.getParsedTransactions(signatures, {
            commitment: "confirmed",
            maxSupportedTransactionVersion: 0
          });
    } catch {
      transactions = signatures.map(() => null);
    }
    const transactionBySignature = new Map(
      signatures.map((signature, index) => [signature, transactions[index] ?? null])
    );
    const replacements = new Map<string, LaunchJournalRecord>();
    for (const record of eligible) {
      const recordSignatures = unique(signaturesFor(record));
      const deltas = recordSignatures.map((signature) =>
        walletLamportDelta(transactionBySignature.get(signature) ?? null, walletPublicKey.toBase58())
      );
      const missingTransactionCount = deltas.filter((delta) => delta === undefined).length;
      const total = deltas.reduce<bigint>((sum, delta) => sum + (delta ?? 0n), 0n);
      const complete = missingTransactionCount === 0 && total >= 0n;
      const calculatedAt = new Date(nowMs).toISOString();
      const launchCost: LaunchCostAccounting = complete
        ? {
            status: "complete",
            totalLamports: total.toString(),
            transactionCount: recordSignatures.length,
            missingTransactionCount: 0,
            calculatedAt
          }
        : {
            status: "incomplete",
            transactionCount: recordSignatures.length,
            missingTransactionCount: missingTransactionCount || recordSignatures.length,
            calculatedAt,
            retryAfter: new Date(nowMs + this.cooldownMs).toISOString()
          };
      replacements.set(
        record.id,
        await this.journal.recordAccounting(record.id, launchCost, poolActionFor(record))
      );
    }
    return records.map((record) => replacements.get(record.id) ?? record);
  }
}

function needsAccounting(record: LaunchJournalRecord, nowMs: number): boolean {
  if (record.phase !== "complete") return false;
  if (record.launchCost?.status === "complete") return false;
  if (record.launchCost?.retryAfter && Date.parse(record.launchCost.retryAfter) > nowMs) return false;
  return true;
}

function signaturesFor(record: LaunchJournalRecord): string[] {
  if (record.costSignatures) return record.costSignatures;
  return [
    record.poolCreateSignature,
    record.positionCreateSignature,
    ...(record.liquiditySignatures ?? [])
  ].filter((signature): signature is string => Boolean(signature));
}

function poolActionFor(record: LaunchJournalRecord): PoolAction {
  return record.poolAction ?? (record.poolCreateSignature ? "created" : "reused");
}

function walletLamportDelta(
  transaction: ParsedTransactionWithMeta | null,
  walletAddress: string
): bigint | undefined {
  if (!transaction?.meta) return undefined;
  const walletIndex = transaction.transaction.message.accountKeys.findIndex(
    (account) => account.pubkey.toBase58() === walletAddress
  );
  if (walletIndex < 0) return undefined;
  const pre = transaction.meta.preBalances[walletIndex];
  const post = transaction.meta.postBalances[walletIndex];
  if (!Number.isSafeInteger(pre) || !Number.isSafeInteger(post)) return undefined;
  return BigInt(pre) - BigInt(post);
}

function unique(values: string[]): string[] {
  return [...new Set(values)];
}
