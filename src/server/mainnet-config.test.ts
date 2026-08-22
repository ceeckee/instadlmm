import { describe, expect, it } from "vitest";

import { MainnetConfigurationError, readInstantMainnetConfig } from "./mainnet-config.js";

const valid = {
  INSTADLMM_ENABLE_MAINNET: "true",
  INSTADLMM_MAINNET_RPC_URL: "https://private-rpc.example.test",
  JUPITER_API_KEY: "jupiter-test-key",
  INSTADLMM_JITO_URL: "https://mainnet.block-engine.jito.wtf/api/v1/transactions",
  INSTADLMM_TOTAL_ACCELERATION_SOL: "0.1"
};

describe("instant mainnet configuration", () => {
  it("loads the approved 0.1 SOL total launch budget", () => {
    expect(readInstantMainnetConfig(valid)).toEqual({
      rpcUrl: "https://private-rpc.example.test",
      jupiterApiKey: "jupiter-test-key",
      jitoUrl: "https://mainnet.block-engine.jito.wtf/api/v1/transactions",
      totalAccelerationBudgetLamports: 100_000_000
    });
  });

  it("allows startup without a Jupiter API key", () => {
    expect(readInstantMainnetConfig({ ...valid, JUPITER_API_KEY: "" })).toMatchObject({
      jupiterApiKey: undefined,
      totalAccelerationBudgetLamports: 100_000_000
    });
  });

  it.each([
    ["mainnet flag", { ...valid, INSTADLMM_ENABLE_MAINNET: "false" }],
    ["RPC", { ...valid, INSTADLMM_MAINNET_RPC_URL: "" }],
    ["public RPC", { ...valid, INSTADLMM_MAINNET_RPC_URL: "https://api.mainnet-beta.solana.com" }],
    ["Jito HTTPS", { ...valid, INSTADLMM_JITO_URL: "http://localhost/jito" }],
    ["maximum", { ...valid, INSTADLMM_TOTAL_ACCELERATION_SOL: "0.100000001" }]
  ])("rejects incomplete or unsafe %s configuration", (_label, env) => {
    expect(() => readInstantMainnetConfig(env)).toThrowError(MainnetConfigurationError);
  });

  it("never includes configured secret values in errors", () => {
    const secret = "do-not-expose-jupiter-key";
    expect(() => readInstantMainnetConfig({
      ...valid,
      JUPITER_API_KEY: secret,
      INSTADLMM_MAINNET_RPC_URL: "bad-url"
    })).toThrowError(expect.not.stringContaining(secret));
  });
});
