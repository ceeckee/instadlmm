import type { Keypair } from "@solana/web3.js";

import type { LaunchPlan } from "../domain/launch-plan.js";
import {
  LaunchJournal,
  createLaunchId,
  type ActiveLaunchPhase,
  type LaunchJournalRecord
} from "./launch-journal.js";

export interface DepositLiquidityInput {
  plan: LaunchPlan;
  wallet: Keypair;
  poolAddress: string;
  positionPublicKey: string;
  skipConfirmed: number;
  onConfirmed: (
    index: number,
    signature: string,
    total: number,
    costSignatures?: string[]
  ) => Promise<void>;
  accelerationBudget?: LaunchAccelerationBudget;
}

export interface LaunchAccelerationBudget {
  remainingLamports(): number;
  reserveLamports(lamports: number): Promise<void>;
}

export interface LaunchClient {
  poolAddress(plan: LaunchPlan): string;
  poolExists(poolAddress: string): Promise<boolean>;
  assertPoolCompatible(plan: LaunchPlan, poolAddress: string): Promise<void>;
  createPool(
    plan: LaunchPlan,
    wallet: Keypair,
    accelerationBudget?: LaunchAccelerationBudget
  ): Promise<string | LaunchSubmission>;
  ensurePosition(input: {
    plan: LaunchPlan;
    wallet: Keypair;
    poolAddress: string;
    existingPositionPublicKey?: string;
    onPrepared?: (positionPublicKey: string) => Promise<void>;
    accelerationBudget?: LaunchAccelerationBudget;
  }): Promise<{ positionPublicKey: string; signature?: string; costSignatures?: string[] }>;
  depositLiquidity(input: DepositLiquidityInput): Promise<void>;
  verifyLaunch(input: {
    plan: LaunchPlan;
    wallet: Keypair;
    poolAddress: string;
    positionPublicKey: string;
  }): Promise<void>;
  reconcileSubmission(
    signature: string,
    lastValidBlockHeight: number
  ): Promise<"confirmed" | "failed" | "expired" | "pending">;
}

export interface LaunchSubmission {
  signature: string;
  costSignatures: string[];
}

export class SubmissionPendingError extends Error {
  readonly code = "SUBMISSION_PENDING";

  constructor(public readonly signature: string) {
    super(`Transaction ${signature} may still land. The launcher will not resend it yet.`);
    this.name = "SubmissionPendingError";
  }
}

export class LaunchAccelerationLimitError extends Error {
  readonly code = "ACCELERATION_LIMIT_EXCEEDED";

  constructor() {
    super("The next transaction would exceed the remaining 0.1 SOL total launch acceleration budget.");
    this.name = "LaunchAccelerationLimitError";
  }
}

export const MAX_TOTAL_ACCELERATION_LAMPORTS = 100_000_000;

const activeLaunches = new Map<string, Promise<LaunchJournalRecord>>();

export async function runLaunch(
  plan: LaunchPlan,
  wallet: Keypair,
  client: LaunchClient,
  journal: LaunchJournal,
  totalAccelerationBudgetLamports?: number
): Promise<LaunchJournalRecord> {
  const manifest = plan as unknown as Record<string, unknown>;
  const id = createLaunchId(manifest);
  const active = activeLaunches.get(id);
  if (active) return active;
  const execution = runLaunchUnlocked(
    id,
    manifest,
    plan,
    wallet,
    client,
    journal,
    totalAccelerationBudgetLamports
  );
  activeLaunches.set(id, execution);
  try {
    return await execution;
  } finally {
    if (activeLaunches.get(id) === execution) activeLaunches.delete(id);
  }
}

async function runLaunchUnlocked(
  id: string,
  manifest: Record<string, unknown>,
  plan: LaunchPlan,
  wallet: Keypair,
  client: LaunchClient,
  journal: LaunchJournal,
  totalAccelerationBudgetLamports?: number
): Promise<LaunchJournalRecord> {
  let record = await journal.create(id, manifest);
  const accelerationBudget = totalAccelerationBudgetLamports === undefined
    ? undefined
    : createAccelerationBudget(
        totalAccelerationBudgetLamports,
        () => record,
        async (next) => {
          record = await journal.transition(id, activePhase(record), {
            accelerationReservedLamports: next
          });
        }
      );
  let reconciledSignature: string | undefined;
  if (record.phase === "failed") {
    const ambiguous = ambiguousSubmission(record.lastError);
    if (ambiguous) {
      const reconciliation = await client.reconcileSubmission(
        ambiguous.signature,
        ambiguous.lastValidBlockHeight
      );
      if (reconciliation === "pending") throw new SubmissionPendingError(ambiguous.signature);
      if (reconciliation === "confirmed") reconciledSignature = ambiguous.signature;
      record = await journal.resume(id);
      if (reconciliation === "confirmed") {
        record = await journal.transition(id, activePhase(record), {
          costSignatures: mergeSignatures(
            record.costSignatures,
            ambiguous.costSignatures ?? [ambiguous.signature]
          )
        });
      }
      if (
        reconciliation === "confirmed" &&
        record.phase === "depositing" &&
        ambiguous.liquidityIndex !== undefined
      ) {
        const signatures = [...(record.liquiditySignatures ?? [])];
        if (!signatures.includes(ambiguous.signature)) signatures.push(ambiguous.signature);
        record = await journal.transition(id, "depositing", {
          liquiditySignatures: signatures,
          completedLiquidityTransactions: Math.max(
            record.completedLiquidityTransactions ?? 0,
            ambiguous.liquidityIndex + 1
          ),
          totalLiquidityTransactions: ambiguous.totalLiquidityTransactions
        });
      }
    } else {
      record = await journal.resume(id);
    }
  }
  if (record.phase === "complete") return record;

  const poolAddress = client.poolAddress(plan);
  if (record.phase === "planned") {
    try {
      const poolAlreadyExists = await client.poolExists(poolAddress);
      if (poolAlreadyExists) await client.assertPoolCompatible(plan, poolAddress);
      const submission = poolAlreadyExists
        ? undefined
        : await client.createPool(plan, wallet, accelerationBudget);
      const receipt = launchReceipt(submission);
      record = await journal.transition(id, "pool-created", {
        poolAddress,
        poolAction: poolAlreadyExists ? "reused" : "created",
        poolCreateSignature: receipt?.signature ?? reconciledSignature,
        costSignatures: mergeSignatures(
          record.costSignatures,
          receipt?.costSignatures ?? (reconciledSignature ? [reconciledSignature] : [])
        )
      });
    } catch (error) {
      await journal.fail(id, "planned", error);
      throw error;
    }
  }

  if (record.phase === "pool-created") {
    try {
      const position = await client.ensurePosition({
        plan,
        wallet,
        poolAddress,
        existingPositionPublicKey: record.positionPublicKey,
        onPrepared: async (positionPublicKey) => {
          record = await journal.transition(id, "pool-created", { positionPublicKey });
        },
        accelerationBudget
      });
      record = await journal.transition(id, "position-created", {
        positionPublicKey: position.positionPublicKey,
        positionCreateSignature: position.signature,
        costSignatures: mergeSignatures(
          record.costSignatures,
          position.costSignatures ?? (position.signature ? [position.signature] : [])
        )
      });
    } catch (error) {
      await journal.fail(id, "pool-created", error);
      throw error;
    }
  }

  if (record.phase === "position-created") {
    record = await journal.transition(id, "depositing");
  }

  if (record.phase === "depositing") {
    try {
      await client.depositLiquidity({
        plan,
        wallet,
        poolAddress,
        positionPublicKey: required(record.positionPublicKey, "position public key"),
        skipConfirmed: record.completedLiquidityTransactions ?? 0,
        onConfirmed: async (index, signature, total, costSignatures) => {
          const current = await journal.read(id);
          const signatures = [...(current.liquiditySignatures ?? [])];
          if (!signatures.includes(signature)) signatures.push(signature);
          record = await journal.transition(id, "depositing", {
            liquiditySignatures: signatures,
            costSignatures: mergeSignatures(
              current.costSignatures,
              costSignatures ?? [signature]
            ),
            completedLiquidityTransactions: Math.max(
              current.completedLiquidityTransactions ?? 0,
              index + 1
            ),
            totalLiquidityTransactions: total
          });
        },
        accelerationBudget
      });
      await client.verifyLaunch({
        plan,
        wallet,
        poolAddress,
        positionPublicKey: required(record.positionPublicKey, "position public key")
      });
      record = await journal.transition(id, "complete");
    } catch (error) {
      await journal.fail(id, "depositing", error);
      throw error;
    }
  }

  return record;
}

function createAccelerationBudget(
  totalLamports: number,
  currentRecord: () => LaunchJournalRecord,
  persist: (nextReservedLamports: number) => Promise<void>
): LaunchAccelerationBudget {
  if (
    !Number.isSafeInteger(totalLamports) ||
    totalLamports <= 0 ||
    totalLamports > MAX_TOTAL_ACCELERATION_LAMPORTS
  ) {
    throw new LaunchAccelerationLimitError();
  }
  return {
    remainingLamports: () => Math.max(
      0,
      totalLamports - (currentRecord().accelerationReservedLamports ?? 0)
    ),
    reserveLamports: async (lamports) => {
      if (!Number.isSafeInteger(lamports) || lamports <= 0) {
        throw new LaunchAccelerationLimitError();
      }
      const reserved = currentRecord().accelerationReservedLamports ?? 0;
      const next = reserved + lamports;
      if (!Number.isSafeInteger(next) || next > totalLamports) {
        throw new LaunchAccelerationLimitError();
      }
      await persist(next);
    }
  };
}

function activePhase(record: LaunchJournalRecord): ActiveLaunchPhase {
  if (record.phase === "failed") {
    throw new Error("Cannot reserve acceleration while the launch journal is failed.");
  }
  return record.phase;
}

function required<T>(value: T | undefined, label: string): T {
  if (value === undefined) throw new Error(`Launch journal is missing ${label}.`);
  return value;
}

function ambiguousSubmission(value: unknown): {
  signature: string;
  lastValidBlockHeight: number;
  liquidityIndex?: number;
  totalLiquidityTransactions?: number;
  costSignatures?: string[];
} | undefined {
  const error = value as {
    code?: unknown;
    signature?: unknown;
    lastValidBlockHeight?: unknown;
    liquidityIndex?: unknown;
    totalLiquidityTransactions?: unknown;
    costSignatures?: unknown;
  } | undefined;
  if (
    !error ||
    (error.code !== "SUBMISSION_UNKNOWN" && error.code !== "CONFIRMATION_UNKNOWN") ||
    typeof error.signature !== "string" ||
    !Number.isSafeInteger(error.lastValidBlockHeight)
  ) {
    return undefined;
  }
  return {
    signature: error.signature,
    lastValidBlockHeight: Number(error.lastValidBlockHeight),
    ...(Number.isSafeInteger(error.liquidityIndex) ? { liquidityIndex: Number(error.liquidityIndex) } : {}),
    ...(Number.isSafeInteger(error.totalLiquidityTransactions)
      ? { totalLiquidityTransactions: Number(error.totalLiquidityTransactions) }
      : {}),
    ...(Array.isArray(error.costSignatures) && error.costSignatures.every((item) => typeof item === "string")
      ? { costSignatures: error.costSignatures }
      : {})
  };
}

function launchReceipt(value: string | LaunchSubmission | undefined): LaunchSubmission | undefined {
  if (typeof value === "string") return { signature: value, costSignatures: [value] };
  return value;
}

function mergeSignatures(current: string[] | undefined, next: string[]): string[] {
  return [...new Set([...(current ?? []), ...next])];
}
