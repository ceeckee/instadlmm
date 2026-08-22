const LAMPORTS_PER_SOL = 1_000_000_000n;

export interface LaunchCostComponentsLamports {
  poolAccountRentLamports: number;
  oracleAccountRentLamports: number;
  reserveTokenAccountsRentLamports: number;
  positionAccountRentLamports: number;
  binArrayAccountsRentLamports: number;
  bitmapExtensionRentLamports: number;
  baseTransactionFeesLamports: number;
  temporaryWrappedSolRentLamports: number;
}

export interface LaunchCostCounts {
  binArrays: number;
  liquidityTransactions: number;
  totalTransactions: number;
  signatures: number;
}

export interface FreshPoolCostInput {
  poolAddress: string;
  walletBalanceLamports: number;
  maxAccelerationLamports: number;
  capturedPriceSolPerToken: string;
  components: LaunchCostComponentsLamports;
  counts: LaunchCostCounts;
}

export interface DetailedLaunchCostEstimate {
  poolAddress: string;
  capturedPriceSolPerToken: string;
  walletBalanceLamports: number;
  walletBalanceSol: string;
  estimatedSetupLamports: number;
  estimatedSetupSol: string;
  minimumWalletLamports: number;
  minimumWalletSol: string;
  maxAccelerationLamports: number;
  maxAccelerationSol: string;
  safeWalletLamports: number;
  safeWalletSol: string;
  shortfallLamports: number;
  shortfallSol: string;
  components: LaunchCostComponentsLamports & {
    poolAccountRentSol: string;
    oracleAccountRentSol: string;
    reserveTokenAccountsRentSol: string;
    positionAccountRentSol: string;
    binArrayAccountsRentSol: string;
    bitmapExtensionRentSol: string;
    baseTransactionFeesSol: string;
    temporaryWrappedSolRentSol: string;
  };
  counts: LaunchCostCounts;
}

export interface FreshPoolCostEstimate extends DetailedLaunchCostEstimate {
  poolStatus: "new";
}

export interface ExistingPoolCostEstimate extends DetailedLaunchCostEstimate {
  poolStatus: "existing-compatible";
  message: string;
}

export type LaunchCostEstimate = FreshPoolCostEstimate | ExistingPoolCostEstimate;

export function buildFreshPoolCost(input: FreshPoolCostInput): FreshPoolCostEstimate {
  return { poolStatus: "new", ...buildDetailedCost(input) };
}

export function buildExistingPoolCost(input: FreshPoolCostInput): ExistingPoolCostEstimate {
  return {
    poolStatus: "existing-compatible",
    ...buildDetailedCost(input),
    message: "This compatible Meteora pool will be reused; only a new position and missing bin arrays are included."
  };
}

function buildDetailedCost(input: FreshPoolCostInput): DetailedLaunchCostEstimate {
  assertLamports(input.walletBalanceLamports, "walletBalanceLamports");
  assertLamports(input.maxAccelerationLamports, "maxAccelerationLamports");
  for (const [name, value] of Object.entries(input.components)) assertLamports(value, name);

  const estimatedSetupLamports =
    input.components.poolAccountRentLamports +
    input.components.oracleAccountRentLamports +
    input.components.reserveTokenAccountsRentLamports +
    input.components.positionAccountRentLamports +
    input.components.binArrayAccountsRentLamports +
    input.components.bitmapExtensionRentLamports +
    input.components.baseTransactionFeesLamports;
  const minimumWalletLamports = estimatedSetupLamports + input.components.temporaryWrappedSolRentLamports;
  const safeWalletLamports = minimumWalletLamports + input.maxAccelerationLamports;
  const shortfallLamports = Math.max(0, safeWalletLamports - input.walletBalanceLamports);

  return {
    poolAddress: input.poolAddress,
    capturedPriceSolPerToken: input.capturedPriceSolPerToken,
    walletBalanceLamports: input.walletBalanceLamports,
    walletBalanceSol: lamportsToSolString(input.walletBalanceLamports),
    estimatedSetupLamports,
    estimatedSetupSol: lamportsToSolString(estimatedSetupLamports),
    minimumWalletLamports,
    minimumWalletSol: lamportsToSolString(minimumWalletLamports),
    maxAccelerationLamports: input.maxAccelerationLamports,
    maxAccelerationSol: lamportsToSolString(input.maxAccelerationLamports),
    safeWalletLamports,
    safeWalletSol: lamportsToSolString(safeWalletLamports),
    shortfallLamports,
    shortfallSol: lamportsToSolString(shortfallLamports),
    components: {
      ...input.components,
      poolAccountRentSol: lamportsToSolString(input.components.poolAccountRentLamports),
      oracleAccountRentSol: lamportsToSolString(input.components.oracleAccountRentLamports),
      reserveTokenAccountsRentSol: lamportsToSolString(input.components.reserveTokenAccountsRentLamports),
      positionAccountRentSol: lamportsToSolString(input.components.positionAccountRentLamports),
      binArrayAccountsRentSol: lamportsToSolString(input.components.binArrayAccountsRentLamports),
      bitmapExtensionRentSol: lamportsToSolString(input.components.bitmapExtensionRentLamports),
      baseTransactionFeesSol: lamportsToSolString(input.components.baseTransactionFeesLamports),
      temporaryWrappedSolRentSol: lamportsToSolString(input.components.temporaryWrappedSolRentLamports)
    },
    counts: input.counts
  };
}

export function lamportsToSolString(lamports: number): string {
  assertLamports(lamports, "lamports");
  const value = BigInt(lamports);
  const whole = value / LAMPORTS_PER_SOL;
  const fraction = (value % LAMPORTS_PER_SOL).toString().padStart(9, "0").replace(/0+$/, "");
  return fraction ? `${whole}.${fraction}` : whole.toString();
}

function assertLamports(value: number, name: string): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new Error(`${name} must be a non-negative safe integer.`);
  }
}
