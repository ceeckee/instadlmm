export interface LaunchInput {
  tokenMint: string;
  amountUi?: string;
  rangePercent: 500 | 1000 | 2000 | 5000;
  feeBps: 100 | 200;
  binStep: 125 | 200 | 400 | 500;
}

export interface SessionResponse {
  sessionToken: string;
  wallet: { publicKey: string; source: "environment" | "file" };
  mainnetEnabled: boolean;
  supportedBinSteps: number[];
  requestedUnsupportedBinStep: number;
  rangePresets: number[];
  feePresets: number[];
  quoteMint: string;
}

export interface InspectionView {
  mint: string;
  tokenProgram: string;
  decimals: number;
  walletTokenBalanceUi: string;
  walletTokenBalanceRaw: string;
  walletSol: string;
  warnings: string[];
}

export interface PlanView {
  tokenMint: string;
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
  positionCount: number;
  feeBps: number;
  binStep: number;
  strategy: { type: string; singleSidedX: boolean; totalYAmount: string };
}

export interface MarketPriceView {
  priceSolPerToken: string;
  tokenUsdPrice: string;
  solUsdPrice: string;
  tokenBlockId: number;
  solBlockId: number;
  source: "jupiter-v3";
}

export interface PreviewResponse {
  inspection: InspectionView;
  plan: PlanView;
  launchId: string;
  preview: {
    poolAddress: string;
    poolAlreadyExists: boolean;
    simulation?: { feeLamports: number | null; logs: string[]; unitsConsumed: number | null };
  };
}

export interface LaunchRecordView {
  id: string;
  phase: string;
  poolAddress?: string;
  positionPublicKey?: string;
  poolCreateSignature?: string;
  positionCreateSignature?: string;
  liquiditySignatures?: string[];
  completedLiquidityTransactions?: number;
  totalLiquidityTransactions?: number;
  poolAction?: "created" | "reused";
  launchCost?: {
    status: "complete" | "incomplete";
    totalLamports?: string;
    transactionCount: number;
    missingTransactionCount: number;
    calculatedAt: string;
    retryAfter?: string;
  };
  lastError?: unknown;
}

export interface InstantLaunchResponse {
  inspection: InspectionView;
  marketPrice: MarketPriceView;
  plan: PlanView;
  record: LaunchRecordView;
}

export interface FreshPoolCostView {
  poolStatus: "new";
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
  components: {
    poolAccountRentLamports: number;
    poolAccountRentSol: string;
    oracleAccountRentLamports: number;
    oracleAccountRentSol: string;
    reserveTokenAccountsRentLamports: number;
    reserveTokenAccountsRentSol: string;
    positionAccountRentLamports: number;
    positionAccountRentSol: string;
    binArrayAccountsRentLamports: number;
    binArrayAccountsRentSol: string;
    bitmapExtensionRentLamports: number;
    bitmapExtensionRentSol: string;
    baseTransactionFeesLamports: number;
    baseTransactionFeesSol: string;
    temporaryWrappedSolRentLamports: number;
    temporaryWrappedSolRentSol: string;
  };
  counts: {
    binArrays: number;
    liquidityTransactions: number;
    totalTransactions: number;
    signatures: number;
  };
}

export interface ExistingPoolCostView extends Omit<FreshPoolCostView, "poolStatus"> {
  poolStatus: "existing-compatible";
  message: string;
}

export type LaunchCostView = FreshPoolCostView | ExistingPoolCostView;

export interface CostEstimateResponse {
  inspection: InspectionView;
  marketPrice: MarketPriceView;
  plan: PlanView;
  estimate: LaunchCostView;
  usesNominalTokenAmount?: boolean;
}

export interface PositionAmountsView {
  tokenRaw: string;
  tokenUi: string;
  solRaw: string;
  solUi: string;
}

export interface PositionView {
  positionPublicKey: string;
  poolAddress: string;
  tokenMint: string;
  tokenDecimals: number;
  owner: string;
  feeOwner: string;
  activeBinId: number;
  lowerBinId: number;
  upperBinId: number;
  amounts: PositionAmountsView;
  fees: PositionAmountsView;
  rewards: Array<{ mint: string | null; amountRaw: string }>;
  lastUpdatedAt: string;
  launch?: {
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
  };
}

export interface PositionExitPreviewView {
  previewId: string;
  positionPublicKey: string;
  poolAddress: string;
  tokenMint: string;
  preBalanceRaw: string;
  preBalanceUi: string;
  amounts: PositionAmountsView;
  fees: PositionAmountsView;
  rewards?: Array<{ mint: string | null; amountRaw: string }>;
  transactionCount: number;
  estimatedFeeLamports: number;
  estimatedFeeSol: string;
  feeOwner: string;
  locked: boolean;
  expiresAt: string;
}

export interface ExitStatusView {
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

export interface PositionsResponse {
  positions: PositionView[];
  exits: ExitStatusView[];
}

export interface ApiClient {
  session(): Promise<SessionResponse>;
  costEstimate(input: LaunchInput): Promise<CostEstimateResponse>;
  instantLaunch(input: LaunchInput): Promise<InstantLaunchResponse>;
  launchStatus(id: string): Promise<{ record: LaunchRecordView }>;
  positions(): Promise<PositionsResponse>;
  exitPreview(positionPublicKey: string): Promise<PositionExitPreviewView>;
  exitPosition(positionPublicKey: string, previewId: string): Promise<ExitStatusView>;
  exitStatus(id: string): Promise<ExitStatusView>;
  resumeExit(id: string): Promise<ExitStatusView>;
  retrySale(id: string): Promise<ExitStatusView>;
}

export function createApiClient(fetcher: typeof fetch = fetch): ApiClient {
  let sessionToken = "";

  async function request<T>(path: string, init?: RequestInit): Promise<T> {
    const response = await fetcher(path, {
      ...init,
      headers: {
        ...(init?.body ? { "content-type": "application/json" } : {}),
        ...(sessionToken ? { "x-instadlmm-session": sessionToken } : {}),
        ...init?.headers
      }
    });
    const body = await response.json() as T & { error?: { code: string; message: string } };
    if (!response.ok) {
      const error = new Error(body.error?.message ?? `Request failed (${response.status})`);
      Object.assign(error, { code: body.error?.code ?? "REQUEST_FAILED" });
      throw error;
    }
    return body;
  }

  const post = <T>(path: string, payload: unknown) =>
    request<T>(path, { method: "POST", body: JSON.stringify(payload) });

  return {
    async session() {
      const response = await request<SessionResponse>("/api/session");
      sessionToken = response.sessionToken;
      return response;
    },
    costEstimate: (input) => post("/api/cost-estimate", input),
    instantLaunch: (input) => post("/api/instant-launch", input),
    launchStatus: (id) => request(`/api/launch/${id}`),
    positions: () => request("/api/positions"),
    async exitPreview(positionPublicKey) {
      const response = await post<{ preview: PositionExitPreviewView }>(
        `/api/positions/${positionPublicKey}/exit-preview`,
        {}
      );
      return response.preview;
    },
    async exitPosition(positionPublicKey, previewId) {
      const response = await post<{ exit: ExitStatusView }>(
        `/api/positions/${positionPublicKey}/exit`,
        { previewId, confirmation: "WITHDRAW_AND_SELL" }
      );
      return response.exit;
    },
    async exitStatus(id) {
      const response = await request<{ exit: ExitStatusView }>(`/api/exits/${id}`);
      return response.exit;
    },
    async retrySale(id) {
      const response = await post<{ exit: ExitStatusView }>(`/api/exits/${id}/retry-sale`, {});
      return response.exit;
    },
    async resumeExit(id) {
      const response = await post<{ exit: ExitStatusView }>(`/api/exits/${id}/resume`, {});
      return response.exit;
    }
  };
}

export const apiClient = createApiClient();
