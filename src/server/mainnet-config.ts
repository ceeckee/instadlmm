import { solToLamports } from "./acceleration.js";
import { MAX_TOTAL_ACCELERATION_LAMPORTS } from "./launch-runner.js";

export interface InstantMainnetConfig {
  rpcUrl: string;
  jupiterApiKey?: string;
  jitoUrl: string;
  totalAccelerationBudgetLamports: number;
}

export class MainnetConfigurationError extends Error {
  readonly code = "MAINNET_CONFIGURATION_REQUIRED";

  constructor(variable: string, detail: string) {
    super(`${variable}: ${detail}`);
    this.name = "MainnetConfigurationError";
  }
}

export function readInstantMainnetConfig(
  env: Record<string, string | undefined>
): InstantMainnetConfig {
  if (env.INSTADLMM_ENABLE_MAINNET !== "true") {
    throw new MainnetConfigurationError("INSTADLMM_ENABLE_MAINNET", "must be true for instant launch.");
  }

  const rpcUrl = required(env, "INSTADLMM_MAINNET_RPC_URL");
  const rpc = httpsUrl(rpcUrl, "INSTADLMM_MAINNET_RPC_URL");
  if (rpc.hostname === "api.mainnet-beta.solana.com") {
    throw new MainnetConfigurationError(
      "INSTADLMM_MAINNET_RPC_URL",
      "must use a dedicated RPC; the public endpoint is not suitable for fast launch."
    );
  }

  const jupiterApiKey = optional(env, "JUPITER_API_KEY");
  const jitoUrl = required(env, "INSTADLMM_JITO_URL");
  httpsUrl(jitoUrl, "INSTADLMM_JITO_URL");

  const totalAccelerationBudgetLamports = budget(
    env.INSTADLMM_TOTAL_ACCELERATION_SOL ?? "0.1",
    "INSTADLMM_TOTAL_ACCELERATION_SOL"
  );
  if (totalAccelerationBudgetLamports <= 0) {
    throw new MainnetConfigurationError(
      "INSTADLMM_TOTAL_ACCELERATION_SOL",
      "must be a positive SOL amount."
    );
  }
  if (totalAccelerationBudgetLamports > MAX_TOTAL_ACCELERATION_LAMPORTS) {
    throw new MainnetConfigurationError(
      "INSTADLMM_TOTAL_ACCELERATION_SOL",
      "cannot exceed the approved 0.1 SOL total launch ceiling."
    );
  }

  return {
    rpcUrl,
    jupiterApiKey,
    jitoUrl,
    totalAccelerationBudgetLamports
  };
}

function optional(env: Record<string, string | undefined>, name: string): string | undefined {
  return env[name]?.trim() || undefined;
}

function required(env: Record<string, string | undefined>, name: string): string {
  const value = env[name]?.trim();
  if (!value) throw new MainnetConfigurationError(name, "is required.");
  return value;
}

function httpsUrl(value: string, name: string): URL {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:") throw new Error("not HTTPS");
    return url;
  } catch {
    throw new MainnetConfigurationError(name, "must be a valid HTTPS URL.");
  }
}

function budget(value: string, name: string): number {
  try {
    return solToLamports(value.trim());
  } catch {
    throw new MainnetConfigurationError(name, "must be a non-negative SOL amount with lamport precision.");
  }
}
