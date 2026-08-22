import { PublicKey } from "@solana/web3.js";
import { TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { describe, expect, it } from "vitest";

import {
  classifyTokenProgram,
  formatRawTokenAmount,
  rpcUrlForNetwork
} from "./solana.js";

describe("Solana helpers", () => {
  it("classifies legacy and Token-2022 mint owners", () => {
    expect(classifyTokenProgram(TOKEN_PROGRAM_ID)).toBe("spl-token");
    expect(classifyTokenProgram(TOKEN_2022_PROGRAM_ID)).toBe("token-2022");
  });

  it("rejects accounts not owned by a token program", () => {
    expect(() => classifyTokenProgram(PublicKey.default)).toThrowError(
      expect.objectContaining({ code: "UNSUPPORTED_MINT_OWNER" })
    );
  });

  it("formats raw amounts without floating point", () => {
    expect(formatRawTokenAmount(125_500_001n, 6)).toBe("125.500001");
    expect(formatRawTokenAmount(100_000_000n, 6)).toBe("100");
  });

  it("prefers explicit per-network RPC URLs", () => {
    expect(rpcUrlForNetwork("devnet", { INSTADLMM_DEVNET_RPC_URL: "https://rpc.test" })).toBe(
      "https://rpc.test"
    );
  });
});
