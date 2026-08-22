import { createRequire } from "node:module";

import {
  ACCOUNT_SIZE,
  NATIVE_MINT,
  getAccountLenForMint,
  getAssociatedTokenAddressSync,
  unpackAccount,
  unpackMint
} from "@solana/spl-token";
import {
  Connection,
  Keypair,
  PublicKey,
  SYSVAR_CLOCK_PUBKEY,
  type Signer,
  type Transaction
} from "@solana/web3.js";
import BN from "bn.js";
import { Decimal } from "decimal.js";

import type { LaunchPlan, Network } from "../domain/launch-plan.js";
import type {
  DepositLiquidityInput,
  LaunchAccelerationBudget,
  LaunchClient,
  LaunchSubmission
} from "./launch-runner.js";
import {
  sendAndConfirmLegacyTransaction,
  simulateLegacyTransaction,
  type SimulationSummary
} from "./transactions.js";
import {
  buildExistingPoolCost,
  buildFreshPoolCost,
  type LaunchCostEstimate
} from "./launch-cost.js";
import type { PositionProjection } from "./position-types.js";
import { formatRawTokenAmount } from "./solana.js";

type DlmmModule = typeof import("@meteora-ag/dlmm");
type DlmmRuntime = DlmmModule["default"] & Omit<DlmmModule, "default">;
type SdkPositionMap = Awaited<ReturnType<DlmmRuntime["getAllLbPairPositionsByUser"]>>;

let sdk: DlmmRuntime | undefined;

export function loadMeteoraSdk(): DlmmRuntime {
  if (!sdk) {
    const require = createRequire(import.meta.url);
    sdk = require("@meteora-ag/dlmm") as DlmmRuntime;
  }
  return sdk;
}

export class MainnetDisabledError extends Error {
  readonly code = "MAINNET_DISABLED";

  constructor() {
    super("Mainnet submission is disabled. Set INSTADLMM_ENABLE_MAINNET=true and restart.");
    this.name = "MainnetDisabledError";
  }
}

export function assertSubmissionAllowed(network: Network, mainnetEnabled: boolean): void {
  if (network === "mainnet-beta" && !mainnetEnabled) {
    throw new MainnetDisabledError();
  }
}

export type AcceleratedSender = (
  transaction: Transaction,
  signers: Signer[],
  accelerationBudget: LaunchAccelerationBudget
) => Promise<{ signature: string; costSignatures?: string[] }>;

export class MainnetAccelerationRequiredError extends Error {
  readonly code = "MAINNET_ACCELERATION_REQUIRED";

  constructor() {
    super("Mainnet submission requires the configured priority-fee and Jito sender.");
    this.name = "MainnetAccelerationRequiredError";
  }
}

export class PoolConfigurationMismatchError extends Error {
  readonly code = "POOL_CONFIGURATION_MISMATCH";
  readonly statusCode = 409;

  constructor(detail: string) {
    super(`Existing Meteora pool is incompatible with this launch: ${detail}`);
    this.name = "PoolConfigurationMismatchError";
  }
}

export function assertAccelerationAvailable(
  network: Network,
  acceleratedSender: AcceleratedSender | undefined
): void {
  if (network === "mainnet-beta" && !acceleratedSender) {
    throw new MainnetAccelerationRequiredError();
  }
}

export function assertImmutablePoolBinConfiguration(
  state: { binStep: number; activeId: number },
  plan: LaunchPlan
): void {
  if (state.binStep !== plan.binStep) {
    throw new Error("Existing customizable pool bin step does not match this launch.");
  }
}

export function assertReusablePoolState(
  state: {
    pairType: number;
    status: number;
    activationType: number;
    activationPoint: { gt(value: BN): boolean };
    creatorPoolOnOffControl: number;
  },
  currentUnixTimestamp = Math.floor(Date.now() / 1_000)
): void {
  const dlmm = loadMeteoraSdk();
  if (state.pairType !== dlmm.PairType.CustomizablePermissionless) {
    throw new Error("Existing pool is not a customizable permissionless pool.");
  }
  if (state.status !== dlmm.PairStatus.Enabled) {
    throw new Error("Existing customizable pool is disabled.");
  }
  if (state.activationType !== dlmm.ActivationType.Timestamp) {
    throw new Error("Existing customizable pool has an unexpected activation type.");
  }
  if (state.activationPoint.gt(new BN(currentUnixTimestamp))) {
    throw new Error("Existing customizable pool is not active yet.");
  }
  if (state.creatorPoolOnOffControl !== 0) {
    throw new Error("Existing customizable pool has creator control enabled.");
  }
}

export function classifySubmissionStatus(
  status: { err: unknown; confirmationStatus?: string | null } | null,
  currentBlockHeight: number,
  lastValidBlockHeight: number
): "confirmed" | "failed" | "expired" | "pending" {
  if (status?.err) return "failed";
  if (status?.confirmationStatus === "confirmed" || status?.confirmationStatus === "finalized") {
    return "confirmed";
  }
  if (status) return "pending";
  return currentBlockHeight > lastValidBlockHeight ? "expired" : "pending";
}

export function deriveCustomPoolAddress(network: Network, tokenMint: PublicKey): PublicKey {
  const dlmm = loadMeteoraSdk();
  const programId = new PublicKey(dlmm.LBCLMM_PROGRAM_IDS[network]);
  return dlmm.deriveCustomizablePermissionlessLbPair(tokenMint, NATIVE_MINT, programId)[0];
}

export function quoteSolToLamports(value: number): number {
  const lamports = new Decimal(value).mul(1_000_000_000).ceil();
  if (!lamports.isFinite() || lamports.lt(0)) {
    throw new Error("Meteora cost quote must be a non-negative SOL value.");
  }
  const result = lamports.toNumber();
  if (!Number.isSafeInteger(result)) {
    throw new Error("Meteora cost quote is outside the safe integer range.");
  }
  return result;
}

export function projectSupportedPositions(
  positions: SdkPositionMap,
  wallet: PublicKey
): PositionProjection[] {
  const result: PositionProjection[] = [];
  for (const info of positions.values()) {
    if (!info.lbPair.tokenYMint.equals(NATIVE_MINT)) continue;
    const tokenDecimals = info.tokenX.mint.decimals;
    const solDecimals = info.tokenY.mint.decimals;
    for (const position of info.lbPairPositionsData) {
      const data = position.positionData;
      if (!data.owner.equals(wallet)) continue;
      result.push({
        positionPublicKey: position.publicKey.toBase58(),
        poolAddress: info.publicKey.toBase58(),
        tokenMint: info.lbPair.tokenXMint.toBase58(),
        tokenDecimals,
        owner: data.owner.toBase58(),
        feeOwner: data.feeOwner.toBase58(),
        activeBinId: info.lbPair.activeId,
        lowerBinId: data.lowerBinId,
        upperBinId: data.upperBinId,
        amounts: {
          tokenRaw: data.totalXAmount,
          tokenUi: formatRawTokenAmount(BigInt(data.totalXAmount), tokenDecimals),
          solRaw: data.totalYAmount,
          solUi: formatRawTokenAmount(BigInt(data.totalYAmount), solDecimals)
        },
        fees: {
          tokenRaw: data.feeX.toString(),
          tokenUi: formatRawTokenAmount(BigInt(data.feeX.toString()), tokenDecimals),
          solRaw: data.feeY.toString(),
          solUi: formatRawTokenAmount(BigInt(data.feeY.toString()), solDecimals)
        },
        rewards: [
          {
            mint: info.lbPair.rewardInfos[0].mint.equals(PublicKey.default)
              ? null
              : info.lbPair.rewardInfos[0].mint.toBase58(),
            amountRaw: data.rewardOne.toString()
          },
          {
            mint: info.lbPair.rewardInfos[1].mint.equals(PublicKey.default)
              ? null
              : info.lbPair.rewardInfos[1].mint.toBase58(),
            amountRaw: data.rewardTwo.toString()
          }
        ],
        lastUpdatedAt: data.lastUpdatedAt.toString()
      });
    }
  }
  return result.sort((a, b) => b.lastUpdatedAt.localeCompare(a.lastUpdatedAt));
}

export function assertExitPositionAuthority(input: {
  owner: PublicKey;
  feeOwner: PublicKey;
  wallet: PublicKey;
}): void {
  if (!input.owner.equals(input.wallet)) {
    throw new Error("Selected position is not owned by the configured wallet.");
  }
  if (!input.feeOwner.equals(PublicKey.default) && !input.feeOwner.equals(input.wallet)) {
    throw new Error("Selected position sends fees to a different wallet.");
  }
}

export interface OnchainExitPreview {
  position: PositionProjection;
  preBalanceRaw: string;
  transactionCount: number;
  estimatedFeeLamports: number;
  locked: false;
}

// Customizable pools initialize the dynamic oracle with 100 observation slots.
// The SDK exposes only the 32-byte metadata coder size, while the created account is 3,232 bytes.
export const CUSTOMIZABLE_POOL_ORACLE_SIZE = 3_232;

export interface FreshPoolLayout {
  poolAddress: string;
  binArrays: number;
  liquidityTransactions: number;
  totalTransactions: number;
  signatures: number;
  needsBitmapExtension: boolean;
}

export function deriveFreshPoolLayout(plan: LaunchPlan): FreshPoolLayout {
  const dlmm = loadMeteoraSdk();
  const programId = new PublicKey(dlmm.LBCLMM_PROGRAM_IDS[plan.network]);
  const poolAddress = deriveCustomPoolAddress(plan.network, new PublicKey(plan.tokenMint));
  const requiredBinArrays = dlmm.getBinArraysRequiredByPositionRange2(
    poolAddress,
    new BN(plan.minBinId),
    new BN(plan.maxBinId),
    programId
  );
  const lowerIndex = dlmm.binIdToBinArrayIndex(new BN(plan.minBinId));
  const upperIndex = dlmm.binIdToBinArrayIndex(new BN(plan.maxBinId));
  const liquidityTransactions = Math.ceil(
    plan.binCount / dlmm.DEFAULT_BIN_PER_POSITION.toNumber()
  );

  return {
    poolAddress: poolAddress.toBase58(),
    binArrays: requiredBinArrays.length,
    liquidityTransactions,
    totalTransactions: 2 + liquidityTransactions,
    signatures: 3 + liquidityTransactions,
    needsBitmapExtension:
      dlmm.isOverflowDefaultBinArrayBitmap(lowerIndex) ||
      dlmm.isOverflowDefaultBinArrayBitmap(upperIndex)
  };
}

export function createPoolConfiguration(plan: LaunchPlan, creator: PublicKey) {
  const dlmm = loadMeteoraSdk();
  return {
    binStep: new BN(plan.binStep),
    tokenX: new PublicKey(plan.tokenMint),
    tokenY: NATIVE_MINT,
    activeId: new BN(plan.activeBinId),
    feeBps: new BN(plan.feeBps),
    activationType: dlmm.ActivationType.Timestamp,
    hasAlphaVault: false,
    creator,
    activationPoint: undefined,
    creatorPoolOnOffControl: false,
    concreteFunctionType: dlmm.ConcreteFunctionType.LiquidityMining,
    concreteFunctionTypeName: "LiquidityMining" as const,
    collectFeeMode: dlmm.CollectFeeMode.InputOnly,
    collectFeeModeName: "InputOnly" as const,
    opt: { cluster: plan.network }
  };
}

export interface PoolCreatePreview {
  poolAddress: string;
  poolAlreadyExists: boolean;
  simulation?: SimulationSummary;
}

export class MeteoraOnchainClient implements LaunchClient {
  constructor(
    private readonly connection: Connection,
    private readonly network: Network,
    private readonly mainnetEnabled: boolean,
    private readonly acceleratedSender?: AcceleratedSender
  ) {}

  poolAddress(plan: LaunchPlan): string {
    this.assertNetwork(plan);
    return deriveCustomPoolAddress(this.network, new PublicKey(plan.tokenMint)).toBase58();
  }

  async listPositions(wallet: PublicKey): Promise<PositionProjection[]> {
    const dlmm = loadMeteoraSdk();
    const positions = await dlmm.getAllLbPairPositionsByUser(
      this.connection,
      wallet,
      { cluster: this.network }
    );
    const addresses = [...positions.values()].flatMap((info) => [
      info.publicKey,
      ...info.lbPairPositionsData.map((position) => position.publicKey)
    ]);
    if (addresses.length > 0) {
      const accounts = await this.connection.getMultipleAccountsInfo(addresses, "confirmed");
      const expectedProgram = new PublicKey(dlmm.LBCLMM_PROGRAM_IDS[this.network]);
      if (
        accounts.length !== addresses.length ||
        accounts.some((account) => !account || !account.owner.equals(expectedProgram))
      ) {
        throw new Error("Position discovery returned a missing or non-Meteora account.");
      }
    }
    return projectSupportedPositions(positions, wallet);
  }

  async resolvePosition(
    positionPublicKey: string,
    walletPublicKey: string
  ): Promise<{ poolAddress: string; tokenMint: string } | undefined> {
    const position = (await this.listPositions(new PublicKey(walletPublicKey))).find(
      (candidate) => candidate.positionPublicKey === positionPublicKey
    );
    return position
      ? { poolAddress: position.poolAddress, tokenMint: position.tokenMint }
      : undefined;
  }

  async positionExists(positionPublicKey: string): Promise<boolean> {
    const account = await this.connection.getAccountInfo(new PublicKey(positionPublicKey), "confirmed");
    if (!account) return false;
    const expectedProgram = new PublicKey(loadMeteoraSdk().LBCLMM_PROGRAM_IDS[this.network]);
    if (!account.owner.equals(expectedProgram)) {
      throw new Error("Selected position account is not owned by the Meteora DLMM program.");
    }
    return true;
  }

  async tokenBalanceRaw(tokenMint: string, walletPublicKey: string): Promise<string> {
    const mint = new PublicKey(tokenMint);
    const wallet = new PublicKey(walletPublicKey);
    const mintAccount = await this.connection.getAccountInfo(mint, "confirmed");
    if (!mintAccount) throw new Error("Selected token mint no longer exists.");
    const tokenAccount = getAssociatedTokenAddressSync(mint, wallet, false, mintAccount.owner);
    const account = await this.connection.getAccountInfo(tokenAccount, "confirmed");
    return account ? unpackAccount(tokenAccount, account, mintAccount.owner).amount.toString() : "0";
  }

  async previewPositionExit(
    positionPublicKey: string,
    wallet: Keypair
  ): Promise<OnchainExitPreview> {
    const context = await this.exitContext(positionPublicKey, wallet.publicKey);
    const transactions = await this.buildExitTransactions(context.pool, context.position, wallet.publicKey);
    let estimatedFeeLamports = 0;
    for (const transaction of transactions) {
      const simulation = await simulateLegacyTransaction(this.connection, transaction, [wallet]);
      estimatedFeeLamports += simulation.feeLamports ?? 0;
    }
    return {
      position: context.projection,
      preBalanceRaw: await this.tokenBalanceRaw(
        context.projection.tokenMint,
        wallet.publicKey.toBase58()
      ),
      transactionCount: transactions.length,
      estimatedFeeLamports,
      locked: false
    };
  }

  async withdrawPosition(input: {
    positionPublicKey: string;
    wallet: Keypair;
    onConfirmed(signature: string): Promise<void>;
  }): Promise<void> {
    assertSubmissionAllowed(this.network, this.mainnetEnabled);
    const context = await this.exitContext(input.positionPublicKey, input.wallet.publicKey);
    const transactions = await this.buildExitTransactions(
      context.pool,
      context.position,
      input.wallet.publicKey
    );
    for (const transaction of transactions) {
      await simulateLegacyTransaction(this.connection, transaction, [input.wallet]);
      const signature = await sendAndConfirmLegacyTransaction(
        this.connection,
        transaction,
        [input.wallet]
      );
      await input.onConfirmed(signature);
    }
  }

  async poolExists(poolAddress: string): Promise<boolean> {
    const account = await this.connection.getAccountInfo(new PublicKey(poolAddress), "confirmed");
    if (!account) return false;
    const expectedProgram = new PublicKey(loadMeteoraSdk().LBCLMM_PROGRAM_IDS[this.network]);
    if (!account.owner.equals(expectedProgram)) {
      throw new Error("Deterministic pool address exists but is not owned by the Meteora DLMM program.");
    }
    return true;
  }

  async assertPoolCompatible(plan: LaunchPlan, poolAddress: string): Promise<void> {
    await this.hydrateCompatiblePool(plan, poolAddress);
  }

  async previewCreate(plan: LaunchPlan, wallet: Keypair): Promise<PoolCreatePreview> {
    this.assertNetwork(plan);
    const poolAddress = this.poolAddress(plan);
    if (await this.poolExists(poolAddress)) {
      const pool = await this.hydrate(poolAddress);
      this.assertPoolMatchesPlan(pool, plan);
      return { poolAddress, poolAlreadyExists: true };
    }
    const transaction = await this.buildCreatePoolTransaction(plan, wallet.publicKey);
    const simulation = await simulateLegacyTransaction(this.connection, transaction, [wallet]);
    return { poolAddress, poolAlreadyExists: false, simulation };
  }

  async estimateLaunchCost(
    plan: LaunchPlan,
    wallet: Keypair,
    maxAccelerationLamports: number
  ): Promise<LaunchCostEstimate> {
    this.assertNetwork(plan);
    const layout = deriveFreshPoolLayout(plan);
    const walletBalanceLamports = await this.connection.getBalance(wallet.publicKey, "confirmed");
    if (await this.poolExists(layout.poolAddress)) {
      const dlmm = loadMeteoraSdk();
      const pool = await this.hydrateCompatiblePool(plan, layout.poolAddress);
      const wrappedSolAccount = getAssociatedTokenAddressSync(NATIVE_MINT, wallet.publicKey);
      const [wrappedSolInfo, wrappedSolRentLamports] = await Promise.all([
        this.connection.getAccountInfo(wrappedSolAccount, "confirmed"),
        this.connection.getMinimumBalanceForRentExemption(ACCOUNT_SIZE)
      ]);
      const quote = await pool.quoteCreatePosition({
        strategy: {
          minBinId: plan.minBinId,
          maxBinId: plan.maxBinId,
          strategyType: dlmm.StrategyType.BidAsk,
          singleSidedX: true
        }
      });
      const latest = await this.connection.getLatestBlockhash("confirmed");
      const positionTransaction = await pool.createExtendedEmptyPosition(
        plan.minBinId,
        plan.maxBinId,
        Keypair.generate().publicKey,
        wallet.publicKey
      );
      positionTransaction.feePayer = wallet.publicKey;
      positionTransaction.recentBlockhash = latest.blockhash;
      positionTransaction.lastValidBlockHeight = latest.lastValidBlockHeight;
      const positionMessage = positionTransaction.compileMessage();
      const positionFee = await this.connection.getFeeForMessage(positionMessage, "confirmed");
      if (positionFee.value === null) throw new Error("RPC did not return a current transaction fee quote.");
      const signatures = 2 + quote.transactionCount;
      const baseTransactionFeesLamports = Math.ceil(
        positionFee.value * signatures / positionMessage.header.numRequiredSignatures
      );

      return buildExistingPoolCost({
        poolAddress: layout.poolAddress,
        walletBalanceLamports,
        maxAccelerationLamports,
        capturedPriceSolPerToken: plan.initialPriceSol,
        components: {
          poolAccountRentLamports: 0,
          oracleAccountRentLamports: 0,
          reserveTokenAccountsRentLamports: 0,
          positionAccountRentLamports: quoteSolToLamports(
            quote.positionCost + quote.positionReallocCost
          ),
          binArrayAccountsRentLamports: quoteSolToLamports(quote.binArrayCost),
          bitmapExtensionRentLamports: quoteSolToLamports(quote.bitmapExtensionCost),
          baseTransactionFeesLamports,
          temporaryWrappedSolRentLamports: wrappedSolInfo ? 0 : wrappedSolRentLamports
        },
        counts: {
          binArrays: quote.binArraysCount,
          liquidityTransactions: quote.transactionCount,
          totalTransactions: 1 + quote.transactionCount,
          signatures
        }
      });
    }

    const dlmm = loadMeteoraSdk();
    const program = dlmm.createProgram(this.connection, { cluster: this.network });
    const tokenMint = new PublicKey(plan.tokenMint);
    const tokenMintInfo = await this.connection.getAccountInfo(tokenMint, "confirmed");
    if (!tokenMintInfo) throw new Error("Token mint account was not found while estimating cost.");
    const tokenAccountSize = getAccountLenForMint(
      unpackMint(tokenMint, tokenMintInfo, tokenMintInfo.owner)
    );
    const wrappedSolAccount = getAssociatedTokenAddressSync(NATIVE_MINT, wallet.publicKey);
    const wrappedSolExists = Boolean(
      await this.connection.getAccountInfo(wrappedSolAccount, "confirmed")
    );

    const [
      poolAccountRentLamports,
      oracleAccountRentLamports,
      tokenReserveRentLamports,
      nativeReserveRentLamports,
      positionAccountRentLamports,
      binArrayAccountRentLamports,
      bitmapExtensionRentLamports,
      latest
    ] = await Promise.all([
      this.connection.getMinimumBalanceForRentExemption(program.account.lbPair.size),
      this.connection.getMinimumBalanceForRentExemption(CUSTOMIZABLE_POOL_ORACLE_SIZE),
      this.connection.getMinimumBalanceForRentExemption(tokenAccountSize),
      this.connection.getMinimumBalanceForRentExemption(ACCOUNT_SIZE),
      dlmm.getPositionRentExemption(this.connection, new BN(plan.binCount)),
      this.connection.getMinimumBalanceForRentExemption(program.account.binArray.size),
      layout.needsBitmapExtension
        ? this.connection.getMinimumBalanceForRentExemption(program.account.binArrayBitmapExtension.size)
        : Promise.resolve(0),
      this.connection.getLatestBlockhash("confirmed")
    ]);

    const poolTransaction = await this.buildCreatePoolTransaction(plan, wallet.publicKey);
    poolTransaction.feePayer = wallet.publicKey;
    poolTransaction.recentBlockhash = latest.blockhash;
    poolTransaction.lastValidBlockHeight = latest.lastValidBlockHeight;
    const poolMessage = poolTransaction.compileMessage();
    const poolFee = await this.connection.getFeeForMessage(poolMessage, "confirmed");
    if (poolFee.value === null) throw new Error("RPC did not return a current transaction fee quote.");
    const poolSignatures = poolMessage.header.numRequiredSignatures;
    const baseTransactionFeesLamports = Math.ceil(
      poolFee.value * layout.signatures / poolSignatures
    );

    return buildFreshPoolCost({
      poolAddress: layout.poolAddress,
      walletBalanceLamports,
      maxAccelerationLamports,
      capturedPriceSolPerToken: plan.initialPriceSol,
      components: {
        poolAccountRentLamports,
        oracleAccountRentLamports,
        reserveTokenAccountsRentLamports: tokenReserveRentLamports + nativeReserveRentLamports,
        positionAccountRentLamports,
        binArrayAccountsRentLamports: binArrayAccountRentLamports * layout.binArrays,
        bitmapExtensionRentLamports,
        baseTransactionFeesLamports,
        temporaryWrappedSolRentLamports: wrappedSolExists ? 0 : nativeReserveRentLamports
      },
      counts: {
        binArrays: layout.binArrays,
        liquidityTransactions: layout.liquidityTransactions,
        totalTransactions: layout.totalTransactions,
        signatures: layout.signatures
      }
    });
  }

  async createPool(
    plan: LaunchPlan,
    wallet: Keypair,
    accelerationBudget?: LaunchAccelerationBudget
  ): Promise<LaunchSubmission> {
    assertSubmissionAllowed(this.network, this.mainnetEnabled);
    this.assertNetwork(plan);
    const transaction = await this.buildCreatePoolTransaction(plan, wallet.publicKey);
    return this.submit(transaction, [wallet], accelerationBudget);
  }

  async ensurePosition(input: {
    plan: LaunchPlan;
    wallet: Keypair;
    poolAddress: string;
    existingPositionPublicKey?: string;
    onPrepared?: (positionPublicKey: string) => Promise<void>;
    accelerationBudget?: LaunchAccelerationBudget;
  }): Promise<{ positionPublicKey: string; signature?: string; costSignatures?: string[] }> {
    assertSubmissionAllowed(this.network, this.mainnetEnabled);
    this.assertNetwork(input.plan);
    const pool = await this.hydrate(input.poolAddress);
    this.assertPoolMatchesPlan(pool, input.plan);

    if (input.existingPositionPublicKey) {
      const existing = new PublicKey(input.existingPositionPublicKey);
      if (await this.connection.getAccountInfo(existing, "confirmed")) {
        return { positionPublicKey: existing.toBase58() };
      }
    }

    const position = Keypair.generate();
    await input.onPrepared?.(position.publicKey.toBase58());
    const transaction = await pool.createExtendedEmptyPosition(
      input.plan.minBinId,
      input.plan.maxBinId,
      position.publicKey,
      input.wallet.publicKey
    );
    const submission = await this.submit(
      transaction,
      [input.wallet, position],
      input.accelerationBudget
    );
    return {
      positionPublicKey: position.publicKey.toBase58(),
      signature: submission.signature,
      costSignatures: submission.costSignatures
    };
  }

  async depositLiquidity(input: DepositLiquidityInput): Promise<void> {
    assertSubmissionAllowed(this.network, this.mainnetEnabled);
    this.assertNetwork(input.plan);
    const pool = await this.hydrate(input.poolAddress);
    this.assertPoolMatchesPlan(pool, input.plan);
    const dlmm = loadMeteoraSdk();
    const transactions = await pool.addLiquidityByStrategyChunkable({
      positionPubKey: new PublicKey(input.positionPublicKey),
      totalXAmount: new BN(input.plan.amountRaw),
      totalYAmount: new BN(0),
      strategy: {
        minBinId: input.plan.minBinId,
        maxBinId: input.plan.maxBinId,
        strategyType: dlmm.StrategyType.BidAsk,
        singleSidedX: true
      },
      user: input.wallet.publicKey,
      slippage: 1
    });

    for (let index = input.skipConfirmed; index < transactions.length; index += 1) {
      const transaction = transactions[index];
      let submission: LaunchSubmission;
      try {
        submission = await this.submit(
          transaction,
          [input.wallet],
          input.accelerationBudget
        );
      } catch (error) {
        if (error instanceof Error) {
          Object.assign(error, {
            liquidityIndex: index,
            totalLiquidityTransactions: transactions.length
          });
        }
        throw error;
      }
      await input.onConfirmed(
        index,
        submission.signature,
        transactions.length,
        submission.costSignatures
      );
    }
  }

  async reconcileSubmission(
    signature: string,
    lastValidBlockHeight: number
  ): Promise<"confirmed" | "failed" | "expired" | "pending"> {
    const statuses = await this.connection.getSignatureStatuses([signature], {
      searchTransactionHistory: true
    });
    const status = statuses.value[0];
    if (status) return classifySubmissionStatus(status, 0, lastValidBlockHeight);
    const currentBlockHeight = await this.connection.getBlockHeight("confirmed");
    return classifySubmissionStatus(null, currentBlockHeight, lastValidBlockHeight);
  }

  async currentBlockHeight(): Promise<number> {
    return this.connection.getBlockHeight("confirmed");
  }

  async verifyLaunch(input: {
    plan: LaunchPlan;
    wallet: Keypair;
    poolAddress: string;
    positionPublicKey: string;
  }): Promise<void> {
    const pool = await this.hydrate(input.poolAddress);
    await pool.refetchStates();
    this.assertPoolMatchesPlan(pool, input.plan);
    const position = await pool.getPosition(new PublicKey(input.positionPublicKey));
    const data = position.positionData;
    if (!data.owner.equals(input.wallet.publicKey)) throw new Error("Position owner verification failed.");
    if (data.lowerBinId !== input.plan.minBinId || data.upperBinId !== input.plan.maxBinId) {
      throw new Error("Position bin range verification failed.");
    }
    if (new BN(data.totalXAmount).isZero()) throw new Error("Position has no token X liquidity.");
    if (!new BN(data.totalYAmount).isZero()) throw new Error("Position unexpectedly contains token Y.");
  }

  private async buildCreatePoolTransaction(plan: LaunchPlan, creator: PublicKey) {
    const dlmm = loadMeteoraSdk();
    const config = createPoolConfiguration(plan, creator);
    return dlmm.createCustomizablePermissionlessLbPair2(
      this.connection,
      config.binStep,
      config.tokenX,
      config.tokenY,
      config.activeId,
      config.feeBps,
      config.activationType,
      config.hasAlphaVault,
      config.creator,
      config.activationPoint,
      config.creatorPoolOnOffControl,
      config.concreteFunctionType,
      config.collectFeeMode,
      config.opt
    );
  }

  private async hydrate(poolAddress: string) {
    return loadMeteoraSdk().create(this.connection, new PublicKey(poolAddress), {
      cluster: this.network
    });
  }

  private async exitContext(positionPublicKey: string, wallet: PublicKey) {
    const projection = (await this.listPositions(wallet)).find(
      (candidate) => candidate.positionPublicKey === positionPublicKey
    );
    if (!projection) throw new Error("Selected Meteora position was not found for this wallet.");
    const pool = await this.hydrate(projection.poolAddress);
    await pool.refetchStates();
    if (
      !pool.lbPair.tokenXMint.equals(new PublicKey(projection.tokenMint)) ||
      !pool.lbPair.tokenYMint.equals(NATIVE_MINT)
    ) {
      throw new Error("Selected position pool is not a supported token-X / SOL pool.");
    }
    const positionKey = new PublicKey(positionPublicKey);
    const account = await this.connection.getAccountInfo(positionKey, "confirmed");
    if (!account) throw new Error("Selected position account no longer exists.");
    const dlmm = loadMeteoraSdk();
    const expectedProgram = new PublicKey(dlmm.LBCLMM_PROGRAM_IDS[this.network]);
    if (!account.owner.equals(expectedProgram)) {
      throw new Error("Selected position account is not owned by the Meteora DLMM program.");
    }
    const program = dlmm.createProgram(this.connection, { cluster: this.network });
    const wrapped = dlmm.wrapPosition(program, positionKey, account);
    if (!wrapped.lbPair().equals(new PublicKey(projection.poolAddress))) {
      throw new Error("Selected position belongs to a different pool.");
    }
    assertExitPositionAuthority({
      owner: wrapped.owner(),
      feeOwner: wrapped.feeOwner(),
      wallet
    });
    const clockAccount = await this.connection.getAccountInfo(SYSVAR_CLOCK_PUBKEY, "confirmed");
    if (!clockAccount) throw new Error("Solana clock sysvar is unavailable.");
    const clock = dlmm.ClockLayout.decode(clockAccount.data) as { slot: BN; unixTimestamp: BN };
    const currentPoint = pool.lbPair.activationType === 0 ? clock.slot : clock.unixTimestamp;
    if (wrapped.lockReleasePoint().gt(currentPoint)) {
      throw new Error("Selected position is still locked and cannot be withdrawn.");
    }
    const position = await pool.getPosition(positionKey);
    assertExitPositionAuthority({
      owner: position.positionData.owner,
      feeOwner: position.positionData.feeOwner,
      wallet
    });
    return { pool, position, projection };
  }

  private async buildExitTransactions(
    pool: Awaited<ReturnType<MeteoraOnchainClient["hydrate"]>>,
    position: Awaited<ReturnType<Awaited<ReturnType<MeteoraOnchainClient["hydrate"]>>["getPosition"]>>,
    wallet: PublicKey
  ): Promise<Transaction[]> {
    const dlmm = loadMeteoraSdk();
    const range = dlmm.getPositionLowerUpperBinIdWithLiquidity(position.positionData);
    if (!range) {
      return [await pool.closePositionIfEmpty({ owner: wallet, position })];
    }
    return pool.removeLiquidity({
      user: wallet,
      position: position.publicKey,
      fromBinId: range.lowerBinId.toNumber(),
      toBinId: range.upperBinId.toNumber(),
      bps: new BN(dlmm.BASIS_POINT_MAX),
      shouldClaimAndClose: true,
      skipUnwrapSOL: false
    });
  }

  private async hydrateCompatiblePool(plan: LaunchPlan, poolAddress: string) {
    this.assertNetwork(plan);
    const pool = await this.hydrate(poolAddress);
    try {
      this.assertPoolMatchesPlan(pool, plan);
      return pool;
    } catch (error) {
      throw new PoolConfigurationMismatchError(
        error instanceof Error ? error.message : "immutable configuration does not match."
      );
    }
  }

  private async submit(
    transaction: Transaction,
    signers: Signer[],
    accelerationBudget?: LaunchAccelerationBudget
  ): Promise<LaunchSubmission> {
    assertAccelerationAvailable(this.network, this.acceleratedSender);
    if (this.network === "mainnet-beta") {
      if (!accelerationBudget) throw new MainnetAccelerationRequiredError();
      const result = await this.acceleratedSender!(transaction, signers, accelerationBudget);
      return {
        signature: result.signature,
        costSignatures: result.costSignatures ?? [result.signature]
      };
    }
    await simulateLegacyTransaction(this.connection, transaction, signers);
    const signature = await sendAndConfirmLegacyTransaction(this.connection, transaction, signers);
    return { signature, costSignatures: [signature] };
  }

  private assertPoolMatchesPlan(
    pool: Awaited<ReturnType<DlmmRuntime["create"]>>,
    plan: LaunchPlan
  ): void {
    const dlmm = loadMeteoraSdk();
    const [expectedBaseFactor, expectedPower] = dlmm.computeBaseFactorFromFeeBps(
      new BN(plan.binStep),
      new BN(plan.feeBps)
    );
    const state = pool.lbPair;
    if (!state.tokenXMint.equals(new PublicKey(plan.tokenMint)) || !state.tokenYMint.equals(NATIVE_MINT)) {
      throw new Error("Existing customizable pool has unexpected token ordering.");
    }
    assertImmutablePoolBinConfiguration(state, plan);
    assertReusablePoolState(state);
    if (
      state.parameters.baseFactor !== expectedBaseFactor.toNumber() ||
      state.parameters.baseFeePowerFactor !== expectedPower.toNumber()
    ) {
      throw new Error("Existing customizable pool fee does not match this preview.");
    }
    if (
      state.parameters.functionType !== dlmm.ConcreteFunctionType.LiquidityMining ||
      state.parameters.collectFeeMode !== dlmm.CollectFeeMode.InputOnly
    ) {
      throw new Error("Existing customizable pool function/fee mode does not match this tool.");
    }
  }

  private assertNetwork(plan: LaunchPlan): void {
    if (plan.network !== this.network) throw new Error("Launch plan network does not match RPC network.");
  }
}
