import { randomBytes } from "node:crypto";

import type { Keypair, PublicKey } from "@solana/web3.js";

import type { ExitJournal, ExitJournalRecord } from "./exit-journal.js";
import type { ExitRunner } from "./exit-runner.js";
import type { LaunchCostAccountingContract } from "./launch-cost-accounting.js";
import type { LaunchJournal } from "./launch-journal.js";
import type { OnchainExitPreview } from "./meteora-adapter.js";
import type {
  ExitStatusProjection,
  PositionExitPreview,
  PositionProjection
} from "./position-types.js";
import { formatRawTokenAmount } from "./solana.js";

interface PositionMeteoraClient {
  listPositions(wallet: PublicKey): Promise<PositionProjection[]>;
  previewPositionExit(positionPublicKey: string, wallet: Keypair): Promise<OnchainExitPreview>;
}

export interface PositionServiceContract {
  list(wallet: Keypair): Promise<{
    positions: PositionProjection[];
    exits: ExitStatusProjection[];
  }>;
  preview(positionPublicKey: string, wallet: Keypair): Promise<PositionExitPreview>;
  execute(positionPublicKey: string, previewId: string, wallet: Keypair): Promise<ExitStatusProjection>;
  status(id: string): Promise<ExitStatusProjection>;
  resume(id: string, wallet: Keypair): Promise<ExitStatusProjection>;
  retrySale(id: string, wallet: Keypair): Promise<ExitStatusProjection>;
}

interface PreviewGrant {
  positionPublicKey: string;
  walletPublicKey: string;
  expiresAtMs: number;
}

export class PositionService implements PositionServiceContract {
  private readonly previews = new Map<string, PreviewGrant>();

  constructor(
    private readonly meteora: PositionMeteoraClient,
    private readonly launchJournal: LaunchJournal,
    private readonly exitJournal: ExitJournal,
    private readonly exitRunner: ExitRunner,
    private readonly launchAccounting: LaunchCostAccountingContract,
    private readonly previewTtlMs = 5 * 60_000
  ) {}

  async list(wallet: Keypair) {
    const [positions, launches, exits] = await Promise.all([
      this.meteora.listPositions(wallet.publicKey),
      this.launchJournal.list(),
      this.exitJournal.list()
    ]);
    const positionKeys = new Set(positions.map((position) => position.positionPublicKey));
    const relevantLaunches = launches.filter(
      (record) =>
        record.manifest.network === "mainnet-beta" &&
        record.positionPublicKey &&
        positionKeys.has(record.positionPublicKey)
    );
    let accountedLaunches = relevantLaunches;
    try {
      accountedLaunches = await this.launchAccounting.hydrateMany(relevantLaunches, wallet.publicKey);
    } catch {
      // Accounting is read-only metadata and must never hide a live position.
    }
    const launchByPosition = new Map(
      accountedLaunches
        .filter((record) => record.positionPublicKey)
        .map((record) => [record.positionPublicKey!, record])
    );
    return {
      positions: positions.map((position) => {
        const launch = launchByPosition.get(position.positionPublicKey);
        if (!launch) return position;
        const marketPrice = launch.manifest.marketPrice as { priceSolPerToken?: unknown } | undefined;
        const multiplier = numeric(launch.manifest.upperMultiplier);
        return {
          ...position,
          launch: {
            launchId: launch.id,
            phase: launch.phase,
            ...(multiplier === undefined ? {} : { rangePercent: Math.round((multiplier - 1) * 100) }),
            ...(numeric(launch.manifest.feeBps) === undefined
              ? {}
              : { feeBps: numeric(launch.manifest.feeBps) }),
            ...(numeric(launch.manifest.binStep) === undefined
              ? {}
              : { binStep: numeric(launch.manifest.binStep) }),
            ...(typeof marketPrice?.priceSolPerToken === "string"
              ? { capturedPriceSolPerToken: marketPrice.priceSolPerToken }
              : {}),
            ...(launch.poolAction ? { poolAction: launch.poolAction } : {}),
            ...(launch.launchCost
              ? {
                  launchCostStatus: launch.launchCost.status,
                  ...(launch.launchCost.totalLamports === undefined
                    ? {}
                    : {
                        totalLaunchCostLamports: launch.launchCost.totalLamports,
                        totalLaunchCostSol: formatRawTokenAmount(BigInt(launch.launchCost.totalLamports), 9)
                      }),
                  missingLaunchTransactions: launch.launchCost.missingTransactionCount
                }
              : {}),
            updatedAt: launch.updatedAt
          }
        };
      }),
      exits: exits.map(projectExit)
    };
  }

  async preview(positionPublicKey: string, wallet: Keypair): Promise<PositionExitPreview> {
    const live = await this.meteora.previewPositionExit(positionPublicKey, wallet);
    const previewId = randomBytes(12).toString("hex");
    const expiresAtMs = Date.now() + this.previewTtlMs;
    this.previews.set(previewId, {
      positionPublicKey,
      walletPublicKey: wallet.publicKey.toBase58(),
      expiresAtMs
    });
    return {
      previewId,
      positionPublicKey,
      poolAddress: live.position.poolAddress,
      tokenMint: live.position.tokenMint,
      preBalanceRaw: live.preBalanceRaw,
      preBalanceUi: formatRawTokenAmount(BigInt(live.preBalanceRaw), live.position.tokenDecimals),
      amounts: live.position.amounts,
      fees: live.position.fees,
      rewards: live.position.rewards,
      transactionCount: live.transactionCount,
      estimatedFeeLamports: live.estimatedFeeLamports,
      estimatedFeeSol: formatRawTokenAmount(BigInt(live.estimatedFeeLamports), 9),
      feeOwner: live.position.feeOwner,
      locked: live.locked,
      expiresAt: new Date(expiresAtMs).toISOString()
    };
  }

  async execute(
    positionPublicKey: string,
    previewId: string,
    wallet: Keypair
  ): Promise<ExitStatusProjection> {
    const grant = this.previews.get(previewId);
    if (
      !grant ||
      grant.positionPublicKey !== positionPublicKey ||
      grant.walletPublicKey !== wallet.publicKey.toBase58() ||
      grant.expiresAtMs < Date.now()
    ) {
      this.previews.delete(previewId);
      throw Object.assign(new Error("Exit preview is missing, stale, or belongs to a different position."), {
        code: "EXIT_PREVIEW_STALE",
        statusCode: 409
      });
    }
    this.previews.delete(previewId);
    return projectExit(await this.exitRunner.run(positionPublicKey, wallet));
  }

  async status(id: string): Promise<ExitStatusProjection> {
    return projectExit(await this.exitJournal.read(id));
  }

  async resume(id: string, wallet: Keypair): Promise<ExitStatusProjection> {
    const record = await this.exitJournal.read(id);
    if (
      record.walletPublicKey !== wallet.publicKey.toBase58() ||
      record.phase !== "failed" ||
      !["planned", "withdrawing"].includes(record.resumeFrom ?? "")
    ) {
      throw Object.assign(new Error("Exit is not ready for withdrawal recovery."), {
        code: "EXIT_NOT_RESUMABLE",
        statusCode: 409
      });
    }
    return projectExit(await this.exitRunner.run(record.positionPublicKey, wallet));
  }

  async retrySale(id: string, wallet: Keypair): Promise<ExitStatusProjection> {
    return projectExit(await this.exitRunner.retrySale(id, wallet));
  }
}

export function projectExit(record: ExitJournalRecord): ExitStatusProjection {
  return {
    id: record.id,
    phase: record.phase,
    positionPublicKey: record.positionPublicKey,
    poolAddress: record.poolAddress,
    tokenMint: record.tokenMint,
    preBalanceRaw: record.preBalanceRaw,
    ...(record.postBalanceRaw === undefined ? {} : { postBalanceRaw: record.postBalanceRaw }),
    ...(record.sellAmountRaw === undefined ? {} : { sellAmountRaw: record.sellAmountRaw }),
    withdrawalSignatures: record.withdrawalSignatures,
    ...(record.swapSignature === undefined ? {} : { swapSignature: record.swapSignature }),
    ...(record.swap?.expectedOutputRaw === undefined
      ? {}
      : { expectedOutputRaw: record.swap.expectedOutputRaw }),
    ...(record.swap?.minimumOutputRaw === undefined
      ? {}
      : { minimumOutputRaw: record.swap.minimumOutputRaw }),
    ...(record.outputAmountRaw === undefined ? {} : { outputAmountRaw: record.outputAmountRaw }),
    ...(record.swap?.router === undefined ? {} : { router: record.swap.router }),
    ...(canRetrySale(record) ? { canRetrySale: true } : {}),
    ...(canResumeExit(record) ? { canResumeExit: true } : {}),
    ...(messageFor(record) === undefined ? {} : { message: messageFor(record) }),
    updatedAt: record.updatedAt
  };
}

function canResumeExit(record: ExitJournalRecord): boolean {
  return record.phase === "failed" && ["planned", "withdrawing"].includes(record.resumeFrom ?? "");
}

function canRetrySale(record: ExitJournalRecord): boolean {
  if (errorCode(record) === "PRESERVED_BALANCE_DECREASED") return false;
  if (record.phase === "withdrawn-awaiting-route") return true;
  return record.phase === "failed" && [
    "withdrawn",
    "swap-prepared",
    "swap-executing",
    "withdrawn-awaiting-route"
  ].includes(record.resumeFrom ?? "");
}

function errorCode(record: ExitJournalRecord): string | undefined {
  return record.lastError && typeof record.lastError === "object" &&
    typeof (record.lastError as { code?: unknown }).code === "string"
    ? (record.lastError as { code: string }).code
    : undefined;
}

function messageFor(record: ExitJournalRecord): string | undefined {
  if (record.phase === "complete") return "Liquidity withdrawn and routable token proceeds sold to SOL.";
  if (record.phase === "withdrawn-awaiting-route") {
    return "Liquidity withdrawn; tokens are safe in wallet; no executable SOL route exists.";
  }
  if (
    record.phase === "failed" &&
    errorCode(record) === "JUPITER_REQUEST_FAILED" &&
    /authentication|api key/i.test(errorMessage(record) ?? "")
  ) {
    return "Liquidity is withdrawn and tokens are safe. Add a valid JUPITER_API_KEY, restart, then Retry sale.";
  }
  if (record.phase === "failed") return "Exit paused. Review the error and resume from verified on-chain state.";
  return undefined;
}

function errorMessage(record: ExitJournalRecord): string | undefined {
  return record.lastError && typeof record.lastError === "object" &&
    typeof (record.lastError as { message?: unknown }).message === "string"
    ? (record.lastError as { message: string }).message
    : undefined;
}

function numeric(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}
