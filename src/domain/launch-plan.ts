import { Decimal } from "decimal.js";

export const RANGE_PRESETS = [500, 1000, 2000, 5000] as const;
export const FEE_PRESETS = [100, 200] as const;
export const SUPPORTED_BIN_STEPS = [125, 200, 400] as const;
export const REQUESTED_UNSUPPORTED_BIN_STEP = 500;
export const MAX_METEORA_BIN_STEP = 400;
export const MAX_BIN_ID_AT_ONE_BPS = 351_639;

export type Network = "devnet" | "mainnet-beta";
export type RangePercent = (typeof RANGE_PRESETS)[number];
export type FeeBps = (typeof FEE_PRESETS)[number];
export type SupportedBinStep = (typeof SUPPORTED_BIN_STEPS)[number];
export type RequestedBinStep = SupportedBinStep | 500;

export type LaunchPlanErrorCode =
  | "AMOUNT_PRECISION"
  | "AMOUNT_EXCEEDS_BALANCE"
  | "BIN_ID_OUT_OF_RANGE"
  | "BIN_STEP_UNSUPPORTED"
  | "INVALID_AMOUNT"
  | "INVALID_DECIMALS"
  | "INVALID_FEE"
  | "INVALID_PRICE"
  | "INVALID_RANGE";

export class LaunchPlanError extends Error {
  constructor(
    public readonly code: LaunchPlanErrorCode,
    message: string
  ) {
    super(message);
    this.name = "LaunchPlanError";
  }
}

export interface LaunchPlanInput {
  network: Network;
  tokenMint: string;
  tokenDecimals: number;
  walletTokenBalanceRaw: string;
  amountUi: string;
  initialPriceSol: string;
  rangePercent: RangePercent;
  feeBps: FeeBps;
  binStep: RequestedBinStep;
}

export interface LaunchPlan {
  network: Network;
  tokenMint: string;
  tokenYMint: "So11111111111111111111111111111111111111112";
  amountRaw: string;
  initialPriceSol: string;
  actualInitialPriceSol: string;
  upperPriceSol: string;
  actualUpperPriceSol: string;
  upperMultiplier: number;
  activeBinId: number;
  minBinId: number;
  maxBinId: number;
  binCount: number;
  positionCount: 1;
  feeBps: FeeBps;
  binStep: SupportedBinStep;
  strategy: {
    type: "BidAsk";
    singleSidedX: true;
    totalYAmount: "0";
  };
}

export function parseUiAmount(value: string, decimals: number): bigint {
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 30) {
    throw new LaunchPlanError("INVALID_DECIMALS", "Token decimals must be an integer from 0 to 30.");
  }

  const normalized = value.trim();
  if (!/^(?:0|[1-9]\d*)(?:\.\d+)?$/.test(normalized)) {
    throw new LaunchPlanError("INVALID_AMOUNT", "Amount must be a positive decimal number.");
  }

  const [whole, fraction = ""] = normalized.split(".");
  if (fraction.length > decimals) {
    throw new LaunchPlanError(
      "AMOUNT_PRECISION",
      `Amount has more than ${decimals} fractional digits.`
    );
  }

  const scale = 10n ** BigInt(decimals);
  const fractionRaw = fraction.padEnd(decimals, "0") || "0";
  const amount = BigInt(whole) * scale + BigInt(fractionRaw);
  if (amount <= 0n) {
    throw new LaunchPlanError("INVALID_AMOUNT", "Amount must be greater than zero.");
  }
  return amount;
}

export function buildLaunchPlan(input: LaunchPlanInput): LaunchPlan {
  if (input.binStep === REQUESTED_UNSUPPORTED_BIN_STEP) {
    throw new LaunchPlanError(
      "BIN_STEP_UNSUPPORTED",
      "Meteora DLMM caps bin step at 400; the requested 500 cannot be submitted on-chain."
    );
  }
  if (!SUPPORTED_BIN_STEPS.includes(input.binStep as SupportedBinStep)) {
    throw new LaunchPlanError("BIN_STEP_UNSUPPORTED", "Bin step must be 125, 200, or 400.");
  }
  if (!FEE_PRESETS.includes(input.feeBps)) {
    throw new LaunchPlanError("INVALID_FEE", "Fee must be 1% or 2%.");
  }
  if (!RANGE_PRESETS.includes(input.rangePercent)) {
    throw new LaunchPlanError("INVALID_RANGE", "Range must use a supported preset.");
  }

  const amountRaw = parseUiAmount(input.amountUi, input.tokenDecimals);
  const walletBalance = parseRawBalance(input.walletTokenBalanceRaw);
  if (amountRaw > walletBalance) {
    throw new LaunchPlanError(
      "AMOUNT_EXCEEDS_BALANCE",
      "Token amount exceeds this wallet's associated-token balance."
    );
  }

  const initialPrice = parsePositivePrice(input.initialPriceSol);
  const upperMultiplier = input.rangePercent / 100 + 1;
  const upperPrice = initialPrice.mul(upperMultiplier);
  const decimalAdjustment = new Decimal(10).pow(9 - input.tokenDecimals);
  const initialPerLamport = initialPrice.mul(decimalAdjustment);
  const upperPerLamport = upperPrice.mul(decimalAdjustment);
  const binStep = input.binStep as SupportedBinStep;
  const activeBinId = binIdFromPrice(initialPerLamport, binStep, true);
  const maxBinId = binIdFromPrice(upperPerLamport, binStep, false);
  const maxAllowedBinId = Math.floor(MAX_BIN_ID_AT_ONE_BPS / binStep);

  if (
    !Number.isSafeInteger(activeBinId) ||
    !Number.isSafeInteger(maxBinId) ||
    Math.abs(activeBinId) > maxAllowedBinId ||
    Math.abs(maxBinId) > maxAllowedBinId
  ) {
    throw new LaunchPlanError(
      "BIN_ID_OUT_OF_RANGE",
      `Price range exceeds Meteora's bin bounds for bin step ${binStep}.`
    );
  }

  const minBinId = activeBinId;
  const binCount = maxBinId - minBinId + 1;
  if (binCount <= 0 || binCount > 1400) {
    throw new LaunchPlanError(
      "BIN_ID_OUT_OF_RANGE",
      "Computed range does not fit one extended Meteora position."
    );
  }

  return {
    network: input.network,
    tokenMint: input.tokenMint,
    tokenYMint: "So11111111111111111111111111111111111111112",
    amountRaw: amountRaw.toString(),
    initialPriceSol: initialPrice.toString(),
    actualInitialPriceSol: uiPriceAtBin(activeBinId, binStep, input.tokenDecimals),
    upperPriceSol: upperPrice.toString(),
    actualUpperPriceSol: uiPriceAtBin(maxBinId, binStep, input.tokenDecimals),
    upperMultiplier,
    activeBinId,
    minBinId,
    maxBinId,
    binCount,
    positionCount: 1,
    feeBps: input.feeBps,
    binStep,
    strategy: {
      type: "BidAsk",
      singleSidedX: true,
      totalYAmount: "0"
    }
  };
}

function parseRawBalance(value: string): bigint {
  if (!/^\d+$/.test(value)) {
    throw new LaunchPlanError("INVALID_AMOUNT", "Wallet token balance is invalid.");
  }
  return BigInt(value);
}

function parsePositivePrice(value: string): Decimal {
  try {
    const price = new Decimal(value.trim());
    if (!price.isFinite() || price.lte(0)) {
      throw new Error("not positive");
    }
    return price;
  } catch {
    throw new LaunchPlanError("INVALID_PRICE", "Initial price must be a positive SOL amount.");
  }
}

function uiPriceAtBin(binId: number, binStep: number, tokenDecimals: number): string {
  const pricePerLamport = new Decimal(1).add(new Decimal(binStep).div(10_000)).pow(binId);
  return pricePerLamport.div(new Decimal(10).pow(9 - tokenDecimals)).toSignificantDigits(18).toString();
}

function binIdFromPrice(pricePerLamport: Decimal, binStep: number, roundDown: boolean): number {
  const base = new Decimal(1).add(new Decimal(binStep).div(10_000));
  const binId = pricePerLamport.ln().div(base.ln());
  return (roundDown ? binId.floor() : binId.ceil()).toNumber();
}
