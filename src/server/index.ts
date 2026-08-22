import { fileURLToPath } from "node:url";
import { dirname, isAbsolute, join, resolve } from "node:path";

import { buildApp } from "./app.js";
import { LiveAccelerationService } from "./acceleration.js";
import { JitoClient } from "./jito-client.js";
import { ExitJournal } from "./exit-journal.js";
import { ExitRunner } from "./exit-runner.js";
import { JupiterSwapClient } from "./jupiter-swap.js";
import { LaunchJournal } from "./launch-journal.js";
import { LaunchCostAccountingService } from "./launch-cost-accounting.js";
import { JupiterMarketPriceService } from "./market-price.js";
import { readInstantMainnetConfig } from "./mainnet-config.js";
import { MeteoraOnchainClient } from "./meteora-adapter.js";
import { PositionService } from "./position-service.js";
import { connectionForNetwork, inspectMint } from "./solana.js";
import { sendAcceleratedLegacyTransaction } from "./transactions.js";
import { WalletStore } from "./wallet-store.js";
import type { Network } from "../domain/launch-plan.js";

const compiledDirectory = dirname(fileURLToPath(import.meta.url));
const projectRoot = resolve(compiledDirectory, "../..");
const localRoot = join(projectRoot, ".local");
const walletPath = resolveConfiguredPath(
  process.env.INSTADLMM_KEYPAIR_PATH,
  join(localRoot, "wallet.json")
);
const walletStore = new WalletStore(walletPath, {
  privateKey: process.env.INSTADLMM_PRIVATE_KEY
});
const journal = new LaunchJournal(join(localRoot, "launches"));
const exitJournal = new ExitJournal(join(localRoot, "exits"));
const mainnetConfig = readInstantMainnetConfig(process.env);
const mainnetEnabled = true;
const port = readPort(process.env.INSTADLMM_PORT);
const connections = new Map<Network, ReturnType<typeof connectionForNetwork>>();
const clients = new Map<Network, MeteoraOnchainClient>();
const jito = new JitoClient(mainnetConfig.jitoUrl);
const marketPrice = new JupiterMarketPriceService(mainnetConfig.jupiterApiKey);
const acceleration = new LiveAccelerationService(
  connectionForNetwork("mainnet-beta", {
    ...process.env,
    INSTADLMM_MAINNET_RPC_URL: mainnetConfig.rpcUrl
  }),
  jito,
  {
    normalBudgetLamports: Math.min(100_000_000, mainnetConfig.totalAccelerationBudgetLamports),
    maxBudgetLamports: mainnetConfig.totalAccelerationBudgetLamports
  }
);

const getConnection = (network: Network) => {
  const existing = connections.get(network);
  if (existing) return existing;
  const connection = connectionForNetwork(network, {
    ...process.env,
    INSTADLMM_MAINNET_RPC_URL: mainnetConfig.rpcUrl
  });
  connections.set(network, connection);
  return connection;
};

const clientForNetwork = (network: Network) => {
  const existing = clients.get(network);
  if (existing) return existing;
  const connection = getConnection(network);
  const acceleratedSender = network === "mainnet-beta"
    ? async (
        transaction: Parameters<typeof sendAcceleratedLegacyTransaction>[1],
        signers: Parameters<typeof sendAcceleratedLegacyTransaction>[2],
        accelerationBudget: import("./launch-runner.js").LaunchAccelerationBudget
      ) => {
        return sendAcceleratedLegacyTransaction(connection, transaction, signers, {
          jito,
          accelerationFor: (unitsConsumed, lockedWritableAccounts, remainingBudgetLamports) =>
            acceleration.planFor(unitsConsumed, lockedWritableAccounts, remainingBudgetLamports),
          remainingAccelerationLamports: () => accelerationBudget.remainingLamports(),
          reserveAcceleration: (lamports) => accelerationBudget.reserveLamports(lamports)
        });
      }
    : undefined;
  const client = new MeteoraOnchainClient(connection, network, mainnetEnabled, acceleratedSender);
  clients.set(network, client);
  return client;
};

const mainnetClient = clientForNetwork("mainnet-beta");
const launchAccounting = new LaunchCostAccountingService(
  getConnection("mainnet-beta"),
  journal
);
const exitRunner = new ExitRunner(
  mainnetClient,
  new JupiterSwapClient(mainnetConfig.jupiterApiKey),
  exitJournal
);
const positionService = new PositionService(
  mainnetClient,
  journal,
  exitJournal,
  exitRunner,
  launchAccounting
);

const app = buildApp({
  walletStore,
  journal,
  mainnetEnabled,
  marketPrice,
  totalAccelerationBudgetLamports: mainnetConfig.totalAccelerationBudgetLamports,
  allowedOriginPorts: [5173, port],
  staticRoot: join(projectRoot, "dist"),
  positionService,
  launchAccounting,
  inspectMint: async (network, mint, walletPublicKey) =>
    inspectMint(getConnection(network), network, mint, new (await import("@solana/web3.js")).PublicKey(walletPublicKey)),
  clientForNetwork
});

const wallet = await walletStore.ensure();
await app.listen({ host: "127.0.0.1", port });

process.stdout.write(`InstaDLMM: http://127.0.0.1:${port}\n`);
process.stdout.write(`Wallet: ${wallet.publicKey.toBase58()}\n`);
process.stdout.write(`Mainnet submission: ${mainnetEnabled ? "enabled" : "disabled"}\n`);

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, async () => {
    await app.close();
    process.exit(0);
  });
}

function readPort(value: string | undefined): number {
  if (!value) return 7580;
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1024 || port > 65_535) {
    throw new Error("INSTADLMM_PORT must be an integer from 1024 to 65535.");
  }
  return port;
}

function resolveConfiguredPath(value: string | undefined, fallback: string): string {
  if (!value) return fallback;
  if (!isAbsolute(value)) throw new Error("INSTADLMM_KEYPAIR_PATH must be an absolute path.");
  return value;
}
