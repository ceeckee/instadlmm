export interface PositionAmounts {
  tokenRaw: string;
  tokenUi: string;
  solRaw: string;
  solUi: string;
}

export interface PositionFeeProjection {
  tokenRaw: string;
  tokenUi: string;
  solRaw: string;
  solUi: string;
}

export interface PositionLaunchSummary {
  launchId: string;
  phase: string;
  rangePercent?: number;
  feeBps?: number;
  binStep?: number;
  capturedPriceSolPerToken?: string;
  poolAction?: "created" | "reused";
  launchCostStatus?: "complete" | "incomplete";
  totalLaunchCostLamports?: string;
  totalLaunchCostSol?: string;
  missingLaunchTransactions?: number;
  updatedAt: string;
}

export interface PositionProjection {
  positionPublicKey: string;
  poolAddress: string;
  tokenMint: string;
  tokenDecimals: number;
  owner: string;
  feeOwner: string;
  activeBinId: number;
  lowerBinId: number;
  upperBinId: number;
  amounts: PositionAmounts;
  fees: PositionFeeProjection;
  rewards: Array<{ mint: string | null; amountRaw: string }>;
  lastUpdatedAt: string;
  launch?: PositionLaunchSummary;
}

export interface PositionExitPreview {
  previewId: string;
  positionPublicKey: string;
  poolAddress: string;
  tokenMint: string;
  preBalanceRaw: string;
  preBalanceUi: string;
  amounts: PositionAmounts;
  fees: PositionFeeProjection;
  rewards: Array<{ mint: string | null; amountRaw: string }>;
  transactionCount: number;
  estimatedFeeLamports: number;
  estimatedFeeSol: string;
  feeOwner: string;
  locked: boolean;
  expiresAt: string;
}

export interface ExitStatusProjection {
  id: string;
  phase: string;
  positionPublicKey: string;
  poolAddress: string;
  tokenMint: string;
  preBalanceRaw: string;
  postBalanceRaw?: string;
  sellAmountRaw?: string;
  withdrawalSignatures: string[];
  swapSignature?: string;
  expectedOutputRaw?: string;
  minimumOutputRaw?: string;
  outputAmountRaw?: string;
  router?: string;
  canRetrySale?: boolean;
  canResumeExit?: boolean;
  message?: string;
  updatedAt: string;
}
