import { Decimal } from "decimal.js";
import type { Connection, PublicKey } from "@solana/web3.js";

import type { JitoTransport } from "./jito-client.js";

export const LAMPORTS_PER_SOL = 1_000_000_000;
export const MIN_JITO_TIP_LAMPORTS = 1_000;
export const MAX_COMPUTE_UNIT_LIMIT = 1_400_000;

export interface AccelerationPlan {
  computeUnitLimit: number;
  computeUnitPriceMicroLamports: number;
  priorityFeeLamports: number;
  jitoTipLamports: number;
  totalAccelerationLamports: number;
  usesEmergencyBudget: boolean;
}

export interface AccelerationSelectionInput {
  unitsConsumed: number;
  recentMicroLamports: number[];
  jitoTipSol: string;
  normalBudgetLamports: number;
  maxBudgetLamports: number;
}

export interface AccelerationBudgets {
  normalBudgetLamports: number;
  maxBudgetLamports: number;
}

export class LiveAccelerationService {
  constructor(
    private readonly connection: Connection,
    private readonly jito: Pick<JitoTransport, "tipFloorSol">,
    private readonly budgets: AccelerationBudgets
  ) {}

  async planFor(
    unitsConsumed: number,
    lockedWritableAccounts: PublicKey[] = [],
    remainingBudgetLamports: number = this.budgets.maxBudgetLamports
  ): Promise<AccelerationPlan> {
    if (!Number.isSafeInteger(remainingBudgetLamports) || remainingBudgetLamports <= 0) {
      throw new AccelerationLimitError();
    }
    const [recent, jitoTipSol] = await Promise.all([
      this.connection.getRecentPrioritizationFees({
        lockedWritableAccounts: lockedWritableAccounts.slice(0, 128)
      }),
      this.jito.tipFloorSol()
    ]);
    const maxBudgetLamports = Math.min(
      this.budgets.maxBudgetLamports,
      remainingBudgetLamports
    );
    return selectAccelerationPlan({
      unitsConsumed,
      recentMicroLamports: recent.map((sample) => sample.prioritizationFee),
      jitoTipSol,
      normalBudgetLamports: Math.min(this.budgets.normalBudgetLamports, maxBudgetLamports),
      maxBudgetLamports
    });
  }
}

export class AccelerationLimitError extends Error {
  readonly code = "ACCELERATION_LIMIT_EXCEEDED";

  constructor() {
    super("Live priority fee and Jito tip exceed the remaining total launch acceleration budget.");
    this.name = "AccelerationLimitError";
  }
}

export function selectAccelerationPlan(input: AccelerationSelectionInput): AccelerationPlan {
  requireSafeInteger(input.unitsConsumed, "units consumed", 1);
  requireSafeInteger(input.normalBudgetLamports, "normal acceleration budget", 1);
  requireSafeInteger(input.maxBudgetLamports, "maximum acceleration budget", input.normalBudgetLamports);

  const computeUnitLimit = Math.min(
    MAX_COMPUTE_UNIT_LIMIT,
    Math.ceil(input.unitsConsumed * 110 / 100)
  );
  const samples = input.recentMicroLamports
    .filter((value) => Number.isSafeInteger(value) && value >= 0)
    .sort((a, b) => a - b);
  const computeUnitPriceMicroLamports = percentile(samples, 0.9) ?? 0;
  const priorityFeeLamports = Math.ceil(
    computeUnitPriceMicroLamports * computeUnitLimit / 1_000_000
  );
  const jitoTipLamports = Math.max(
    MIN_JITO_TIP_LAMPORTS,
    liveTipSolToLamports(input.jitoTipSol)
  );
  const totalAccelerationLamports = priorityFeeLamports + jitoTipLamports;
  if (!Number.isSafeInteger(totalAccelerationLamports) || totalAccelerationLamports > input.maxBudgetLamports) {
    throw new AccelerationLimitError();
  }

  return {
    computeUnitLimit,
    computeUnitPriceMicroLamports,
    priorityFeeLamports,
    jitoTipLamports,
    totalAccelerationLamports,
    usesEmergencyBudget: totalAccelerationLamports > input.normalBudgetLamports
  };
}

export function solToLamports(value: string): number {
  const lamports = new Decimal(value).mul(LAMPORTS_PER_SOL);
  if (!lamports.isFinite() || lamports.lt(0) || !lamports.isInteger()) {
    throw new Error("SOL acceleration values must resolve to whole lamports.");
  }
  const result = lamports.toNumber();
  if (!Number.isSafeInteger(result)) {
    throw new Error("SOL acceleration value is outside the safe integer range.");
  }
  return result;
}

export function liveTipSolToLamports(value: string): number {
  const lamports = new Decimal(value).mul(LAMPORTS_PER_SOL);
  if (!lamports.isFinite() || lamports.lt(0)) {
    throw new Error("Live Jito tip must be a non-negative SOL value.");
  }
  const result = lamports.ceil().toNumber();
  if (!Number.isSafeInteger(result)) {
    throw new Error("Live Jito tip is outside the safe integer range.");
  }
  return result;
}

function percentile(values: number[], percentileValue: number): number | undefined {
  if (values.length === 0) return undefined;
  return values[Math.ceil((values.length - 1) * percentileValue)];
}

function requireSafeInteger(value: number, label: string, minimum: number): void {
  if (!Number.isSafeInteger(value) || value < minimum) {
    throw new Error(`${label} must be a safe integer of at least ${minimum}.`);
  }
}
