import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { resolve } from "node:path";

import fastifyStatic from "@fastify/static";
import Fastify, { type FastifyInstance } from "fastify";
import type { PublicKey } from "@solana/web3.js";
import { z } from "zod";

import {
  FEE_PRESETS,
  RANGE_PRESETS,
  REQUESTED_UNSUPPORTED_BIN_STEP,
  SUPPORTED_BIN_STEPS,
  LaunchPlanError,
  buildLaunchPlan,
  parseUiAmount,
  type LaunchPlan,
  type Network
} from "../domain/launch-plan.js";
import { createLaunchId, type LaunchJournal, type LaunchJournalRecord } from "./launch-journal.js";
import type { LaunchCostAccountingContract } from "./launch-cost-accounting.js";
import { runLaunch, type LaunchClient } from "./launch-runner.js";
import type { MarketPrice, MarketPriceService } from "./market-price.js";
import type { LaunchCostEstimate } from "./launch-cost.js";
import type { PoolCreatePreview } from "./meteora-adapter.js";
import type { PositionServiceContract } from "./position-service.js";
import type { MintInspection } from "./solana.js";
import type { WalletStore } from "./wallet-store.js";

const networkSchema = z.enum(["devnet", "mainnet-beta"]);
const inspectSchema = z.object({
  network: networkSchema,
  tokenMint: z.string().trim().min(32).max(64)
});
const planSchema = inspectSchema.extend({
  amountUi: z.string().trim().optional(),
  initialPriceSol: z.string().trim().min(1).max(80),
  rangePercent: z.union([z.literal(500), z.literal(1000), z.literal(2000), z.literal(5000)]),
  feeBps: z.union([z.literal(100), z.literal(200)]),
  binStep: z.union([z.literal(125), z.literal(200), z.literal(400), z.literal(500)])
});
const launchSchema = planSchema.extend({ launchId: z.string().regex(/^[a-f0-9]{24}$/) });
const instantLaunchSchema = z.object({
  tokenMint: z.string().trim().min(32).max(64),
  amountUi: z.string().trim().optional(),
  rangePercent: z.union([z.literal(500), z.literal(1000), z.literal(2000), z.literal(5000)]),
  feeBps: z.union([z.literal(100), z.literal(200)]),
  binStep: z.union([z.literal(125), z.literal(200), z.literal(400)])
}).strict();
const publicKeyParamSchema = z.object({
  position: z.string().regex(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/)
});
const exitIdParamSchema = z.object({ id: z.string().regex(/^[a-f0-9]{24}$/) });
const executeExitSchema = z.object({
  previewId: z.string().regex(/^[a-f0-9]{24}$/),
  confirmation: z.literal("WITHDRAW_AND_SELL")
}).strict();

interface AppLaunchClient extends LaunchClient {
  previewCreate(plan: LaunchPlan, wallet: Awaited<ReturnType<WalletStore["ensure"]>>): Promise<PoolCreatePreview>;
  estimateLaunchCost(
    plan: LaunchPlan,
    wallet: Awaited<ReturnType<WalletStore["ensure"]>>,
    maxAccelerationLamports: number
  ): Promise<LaunchCostEstimate>;
}

export interface AppDependencies {
  walletStore: WalletStore;
  journal: LaunchJournal;
  inspectMint: (network: Network, mint: string, walletPublicKey: string) => Promise<MintInspection>;
  clientForNetwork: (network: Network) => AppLaunchClient;
  mainnetEnabled: boolean;
  marketPrice?: MarketPriceService;
  totalAccelerationBudgetLamports?: number;
  sessionToken?: string;
  staticRoot?: string;
  allowedOriginPorts?: number[];
  positionService?: PositionServiceContract;
  launchAccounting?: LaunchCostAccountingContract;
}

export function buildApp(dependencies: AppDependencies): FastifyInstance {
  const app = Fastify({ logger: false, bodyLimit: 32_768 });
  const sessionToken = dependencies.sessionToken ?? randomBytes(32).toString("hex");

  app.addHook("onRequest", async (request, reply) => {
    if (!isLocalHost(request.headers.host)) {
      return reply.code(403).send({ error: { code: "LOCAL_HOST_REQUIRED", message: "Remote Host rejected." } });
    }
    if (!isAllowedOrigin(request.headers.origin, dependencies.allowedOriginPorts ?? [5173, 7580])) {
      return reply.code(403).send({ error: { code: "LOCAL_ORIGIN_REQUIRED", message: "Remote Origin rejected." } });
    }
    if (
      request.url.startsWith("/api/") &&
      request.url !== "/api/session" &&
      request.headers["x-instadlmm-session"] !== sessionToken
    ) {
      return reply.code(401).send({ error: { code: "SESSION_REQUIRED", message: "Local session header missing." } });
    }
  });

  app.get("/api/session", async () => {
    const wallet = await dependencies.walletStore.ensure();
    return {
      sessionToken,
      wallet: dependencies.walletStore.toPublicInfo(wallet),
      mainnetEnabled: dependencies.mainnetEnabled,
      supportedBinSteps: SUPPORTED_BIN_STEPS,
      requestedUnsupportedBinStep: REQUESTED_UNSUPPORTED_BIN_STEP,
      rangePresets: RANGE_PRESETS,
      feePresets: FEE_PRESETS,
      quoteMint: "So11111111111111111111111111111111111111112"
    };
  });

  app.post("/api/inspect", async (request) => {
    const input = inspectSchema.parse(request.body);
    const wallet = await dependencies.walletStore.ensure();
    return {
      inspection: await dependencies.inspectMint(
        input.network,
        input.tokenMint,
        wallet.publicKey.toBase58()
      )
    };
  });

  app.post("/api/plan", async (request) => {
    const input = planSchema.parse(request.body);
    const { inspection, plan } = await inspectAndPlan(dependencies, input);
    return { inspection, plan, launchId: createLaunchId(plan as unknown as Record<string, unknown>) };
  });

  app.post("/api/preview", async (request) => {
    const input = planSchema.parse(request.body);
    const wallet = await dependencies.walletStore.ensure();
    const { inspection, plan } = await inspectAndPlan(dependencies, input, wallet.publicKey.toBase58());
    const launchId = createLaunchId(plan as unknown as Record<string, unknown>);
    await dependencies.journal.create(launchId, plan as unknown as Record<string, unknown>);
    const preview = await dependencies.clientForNetwork(input.network).previewCreate(plan, wallet);
    return { inspection, plan, launchId, preview };
  });

  app.post("/api/launch", async (request) => {
    const input = launchSchema.parse(request.body);
    const wallet = await dependencies.walletStore.ensure();
    const { plan } = await inspectAndPlan(dependencies, input, wallet.publicKey.toBase58());
    const launchId = createLaunchId(plan as unknown as Record<string, unknown>);
    if (launchId !== input.launchId) {
      throw new ApiError("PREVIEW_STALE", "Launch inputs changed after preview. Simulate again.", 409);
    }
    const client = dependencies.clientForNetwork(input.network);
    const launched = await runLaunch(
      plan,
      wallet,
      client,
      dependencies.journal,
      input.network === "mainnet-beta"
        ? dependencies.totalAccelerationBudgetLamports
        : undefined
    );
    const record = await accountCompletedLaunch(dependencies, launched, wallet.publicKey);
    return { record };
  });

  app.post("/api/instant-launch", async (request) => {
    const input = instantLaunchSchema.parse(request.body);
    if (!dependencies.mainnetEnabled) {
      throw new ApiError(
        "MAINNET_DISABLED",
        "Mainnet submission is disabled. Set INSTADLMM_ENABLE_MAINNET=true and restart.",
        503
      );
    }
    if (!dependencies.marketPrice) {
      throw new ApiError("MAINNET_CONFIGURATION_REQUIRED", "Jupiter market pricing is not configured.", 503);
    }
    if (!dependencies.totalAccelerationBudgetLamports) {
      throw new ApiError("MAINNET_CONFIGURATION_REQUIRED", "Total acceleration budget is not configured.", 503);
    }
    const wallet = await dependencies.walletStore.ensure();
    const inspection = await dependencies.inspectMint(
      "mainnet-beta",
      input.tokenMint,
      wallet.publicKey.toBase58()
    );
    const resumable = await dependencies.journal.findResumableByTokenMint(inspection.mint);
    if (resumable && hasCapturedMarketPrice(resumable.manifest)) {
      if (resumableMatchesInput(resumable, input, inspection)) {
        const resumedPlan = resumable.manifest as unknown as LaunchPlan & { marketPrice: MarketPrice };
        await assertLaunchFunding(dependencies, resumedPlan, wallet);
        const launched = await runLaunch(
          resumedPlan,
          wallet,
          dependencies.clientForNetwork("mainnet-beta"),
          dependencies.journal,
          dependencies.totalAccelerationBudgetLamports
        );
        const record = await accountCompletedLaunch(dependencies, launched, wallet.publicKey);
        return {
          inspection,
          marketPrice: resumedPlan.marketPrice,
          plan: resumedPlan,
          record,
          resumed: true
        };
      }
    }
    const marketPrice = await dependencies.marketPrice.priceSolPerToken(inspection.mint);
    const amountUi = input.amountUi && input.amountUi.length > 0
      ? input.amountUi
      : inspection.walletTokenBalanceUi;
    const plan = Object.assign(buildLaunchPlan({
      network: "mainnet-beta",
      tokenMint: inspection.mint,
      tokenDecimals: inspection.decimals,
      walletTokenBalanceRaw: inspection.walletTokenBalanceRaw,
      amountUi,
      initialPriceSol: marketPrice.priceSolPerToken,
      rangePercent: input.rangePercent,
      feeBps: input.feeBps,
      binStep: input.binStep
    }), {
      marketPrice,
      launchRequest: {
        amountMode: input.amountUi && input.amountUi.length > 0 ? "exact" as const : "max" as const,
        amountRaw: input.amountUi && input.amountUi.length > 0
          ? parseUiAmount(input.amountUi, inspection.decimals).toString()
          : inspection.walletTokenBalanceRaw
      }
    });
    if (resumable && hasCapturedMarketPrice(resumable.manifest)) {
      const client = dependencies.clientForNetwork("mainnet-beta");
      const poolAddress = client.poolAddress(plan);
      if (!await client.poolExists(poolAddress)) {
        throw new ApiError(
          "RESUMABLE_LAUNCH_CONFLICT",
          `Launch ${resumable.id} is incomplete with a different amount or preset, and no compatible pool can be reused.`,
          409
        );
      }
      await client.assertPoolCompatible(plan, poolAddress);
    }
    await assertLaunchFunding(dependencies, plan, wallet);
    const launched = await runLaunch(
      plan,
      wallet,
      dependencies.clientForNetwork("mainnet-beta"),
      dependencies.journal,
      dependencies.totalAccelerationBudgetLamports
    );
    const record = await accountCompletedLaunch(dependencies, launched, wallet.publicKey);
    return { inspection, marketPrice, plan, record, resumed: false };
  });

  app.post("/api/cost-estimate", async (request) => {
    const input = instantLaunchSchema.parse(request.body);
    if (!dependencies.marketPrice) {
      throw new ApiError("MAINNET_CONFIGURATION_REQUIRED", "Jupiter market pricing is not configured.", 503);
    }
    if (!dependencies.totalAccelerationBudgetLamports) {
      throw new ApiError("MAINNET_CONFIGURATION_REQUIRED", "Total acceleration budget is not configured.", 503);
    }
    const wallet = await dependencies.walletStore.ensure();
    const inspection = await dependencies.inspectMint(
      "mainnet-beta",
      input.tokenMint,
      wallet.publicKey.toBase58()
    );
    const marketPrice = await dependencies.marketPrice.priceSolPerToken(inspection.mint);
    const usesNominalTokenAmount =
      (!input.amountUi || input.amountUi.length === 0) && inspection.walletTokenBalanceRaw === "0";
    const amountUi = input.amountUi && input.amountUi.length > 0
      ? input.amountUi
      : usesNominalTokenAmount
        ? oneBaseUnitUi(inspection.decimals)
        : inspection.walletTokenBalanceUi;
    const plan = buildLaunchPlan({
      network: "mainnet-beta",
      tokenMint: inspection.mint,
      tokenDecimals: inspection.decimals,
      walletTokenBalanceRaw: usesNominalTokenAmount ? "1" : inspection.walletTokenBalanceRaw,
      amountUi,
      initialPriceSol: marketPrice.priceSolPerToken,
      rangePercent: input.rangePercent,
      feeBps: input.feeBps,
      binStep: input.binStep
    });
    const estimate = await dependencies.clientForNetwork("mainnet-beta").estimateLaunchCost(
      plan,
      wallet,
      dependencies.totalAccelerationBudgetLamports
    );
    return { inspection, marketPrice, plan, estimate, usesNominalTokenAmount };
  });

  app.get<{ Params: { id: string } }>("/api/launch/:id", async (request) => ({
    record: await dependencies.journal.read(request.params.id)
  }));

  app.get("/api/positions", async () => {
    const service = requirePositionService(dependencies);
    const wallet = await dependencies.walletStore.ensure();
    return service.list(wallet);
  });

  app.post<{ Params: { position: string } }>(
    "/api/positions/:position/exit-preview",
    async (request) => {
      const { position } = publicKeyParamSchema.parse(request.params);
      const service = requirePositionService(dependencies);
      const wallet = await dependencies.walletStore.ensure();
      return { preview: await service.preview(position, wallet) };
    }
  );

  app.post<{ Params: { position: string } }>(
    "/api/positions/:position/exit",
    async (request) => {
      const { position } = publicKeyParamSchema.parse(request.params);
      const input = executeExitSchema.parse(request.body);
      const service = requirePositionService(dependencies);
      const wallet = await dependencies.walletStore.ensure();
      return { exit: await service.execute(position, input.previewId, wallet) };
    }
  );

  app.get<{ Params: { id: string } }>("/api/exits/:id", async (request) => {
    const { id } = exitIdParamSchema.parse(request.params);
    return { exit: await requirePositionService(dependencies).status(id) };
  });

  app.post<{ Params: { id: string } }>("/api/exits/:id/retry-sale", async (request) => {
    const { id } = exitIdParamSchema.parse(request.params);
    const wallet = await dependencies.walletStore.ensure();
    return { exit: await requirePositionService(dependencies).retrySale(id, wallet) };
  });

  app.post<{ Params: { id: string } }>("/api/exits/:id/resume", async (request) => {
    const { id } = exitIdParamSchema.parse(request.params);
    const wallet = await dependencies.walletStore.ensure();
    return { exit: await requirePositionService(dependencies).resume(id, wallet) };
  });

  if (dependencies.staticRoot && existsSync(dependencies.staticRoot)) {
    void app.register(fastifyStatic, {
      root: resolve(dependencies.staticRoot),
      prefix: "/"
    });
  }

  app.setErrorHandler((error, _request, reply) => {
    const normalized = normalizeError(error);
    void reply.code(normalized.statusCode).send({
      error: { code: normalized.code, message: normalized.message }
    });
  });

  return app;
}

function requirePositionService(dependencies: AppDependencies): PositionServiceContract {
  if (!dependencies.positionService) {
    throw new ApiError("POSITION_SERVICE_UNAVAILABLE", "Position management is not configured.", 503);
  }
  return dependencies.positionService;
}

async function accountCompletedLaunch(
  dependencies: AppDependencies,
  record: LaunchJournalRecord,
  walletPublicKey: PublicKey
): Promise<LaunchJournalRecord> {
  if (
    record.phase !== "complete" ||
    record.manifest.network !== "mainnet-beta" ||
    !dependencies.launchAccounting
  ) return record;
  try {
    return (await dependencies.launchAccounting.hydrateMany([record], walletPublicKey))[0] ?? record;
  } catch {
    return record;
  }
}

async function assertLaunchFunding(
  dependencies: AppDependencies,
  plan: LaunchPlan,
  wallet: Awaited<ReturnType<WalletStore["ensure"]>>
): Promise<void> {
  const accelerationLamports = dependencies.totalAccelerationBudgetLamports;
  if (!accelerationLamports) {
    throw new ApiError("MAINNET_CONFIGURATION_REQUIRED", "Total acceleration budget is not configured.", 503);
  }
  const estimate = await dependencies.clientForNetwork("mainnet-beta").estimateLaunchCost(
    plan,
    wallet,
    accelerationLamports
  );
  if (estimate.shortfallLamports > 0) {
    throw new ApiError(
      "INSUFFICIENT_SOL_FOR_LAUNCH",
      `Wallet is ${estimate.shortfallSol} SOL short of the ${estimate.safeWalletSol} SOL safe launch target, including up to ${estimate.maxAccelerationSol} SOL acceleration. No transaction was submitted.`,
      409
    );
  }
}

async function inspectAndPlan(
  dependencies: AppDependencies,
  input: z.infer<typeof planSchema>,
  walletPublicKey?: string
) {
  const wallet = walletPublicKey
    ? walletPublicKey
    : (await dependencies.walletStore.ensure()).publicKey.toBase58();
  const inspection = await dependencies.inspectMint(input.network, input.tokenMint, wallet);
  const amountUi = input.amountUi && input.amountUi.length > 0
    ? input.amountUi
    : inspection.walletTokenBalanceUi;
  const plan = buildLaunchPlan({
    network: input.network,
    tokenMint: inspection.mint,
    tokenDecimals: inspection.decimals,
    walletTokenBalanceRaw: inspection.walletTokenBalanceRaw,
    amountUi,
    initialPriceSol: input.initialPriceSol,
    rangePercent: input.rangePercent,
    feeBps: input.feeBps,
    binStep: input.binStep
  });
  return { inspection, plan };
}

class ApiError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly statusCode: number
  ) {
    super(message);
  }
}

function normalizeError(error: unknown) {
  if (error instanceof z.ZodError) {
    return { code: "INVALID_REQUEST", message: error.issues[0]?.message ?? "Invalid request.", statusCode: 400 };
  }
  if (error instanceof LaunchPlanError) {
    return { code: error.code, message: error.message, statusCode: 400 };
  }
  if (error instanceof ApiError) {
    return { code: error.code, message: error.message, statusCode: error.statusCode };
  }
  const baseError = error instanceof Error ? error : new Error("Unexpected server error.");
  const candidate = baseError as Error & { code?: string; statusCode?: number };
  return {
    code: candidate.code ?? "INTERNAL_ERROR",
    message: candidate.message || "Unexpected server error.",
    statusCode: candidate.statusCode && candidate.statusCode >= 400 ? candidate.statusCode : 500
  };
}

function isLocalHost(host: string | undefined): boolean {
  if (!host) return false;
  return /^(?:localhost|127\.0\.0\.1)(?::\d+)?$/.test(host);
}

function isAllowedOrigin(origin: string | undefined, ports: number[]): boolean {
  if (!origin) return true;
  try {
    const url = new URL(origin);
    return (
      url.protocol === "http:" &&
      (url.hostname === "localhost" || url.hostname === "127.0.0.1") &&
      ports.includes(Number(url.port))
    );
  } catch {
    return false;
  }
}

function hasCapturedMarketPrice(
  manifest: Record<string, unknown>
): manifest is Record<string, unknown> & { marketPrice: MarketPrice } {
  const value = manifest.marketPrice as Partial<MarketPrice> | undefined;
  return Boolean(
    value &&
    value.source === "jupiter-v3" &&
    typeof value.priceSolPerToken === "string" &&
    typeof value.tokenBlockId === "number"
  );
}

function oneBaseUnitUi(decimals: number): string {
  return decimals === 0 ? "1" : `0.${"0".repeat(decimals - 1)}1`;
}

function resumableMatchesInput(
  record: LaunchJournalRecord,
  input: z.infer<typeof instantLaunchSchema>,
  inspection: MintInspection
): boolean {
  const manifest = record.manifest;
  const launchRequest = manifest.launchRequest as {
    amountMode?: unknown;
    amountRaw?: unknown;
  } | undefined;
  const amountMatches = launchRequest?.amountMode === "max"
    ? (!input.amountUi || input.amountUi.length === 0) && (
        (record.completedLiquidityTransactions ?? 0) > 0 ||
        launchRequest.amountRaw === inspection.walletTokenBalanceRaw
      )
    : launchRequest?.amountMode === "exact" && typeof launchRequest.amountRaw === "string"
      ? Boolean(input.amountUi) && parseUiAmount(input.amountUi!, inspection.decimals).toString() === launchRequest.amountRaw
      : false;
  return (
    amountMatches &&
    manifest.feeBps === input.feeBps &&
    manifest.binStep === input.binStep &&
    manifest.upperMultiplier === input.rangePercent / 100 + 1
  );
}
