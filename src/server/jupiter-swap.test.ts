import {
  Keypair,
  TransactionMessage,
  VersionedTransaction
} from "@solana/web3.js";
import { describe, expect, it, vi } from "vitest";

import {
  JupiterExecutionAmbiguousError,
  JupiterNoRouteError,
  JupiterSwapClient
} from "./jupiter-swap.js";

const nativeMint = "So11111111111111111111111111111111111111112";

function unsignedTransaction(wallet: Keypair): string {
  const message = new TransactionMessage({
    payerKey: wallet.publicKey,
    recentBlockhash: Keypair.generate().publicKey.toBase58(),
    instructions: []
  }).compileToV0Message();
  return Buffer.from(new VersionedTransaction(message).serialize()).toString("base64");
}

function response(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" }
  });
}

describe("Jupiter Swap V2 client", () => {
  it("gets an RTSE order without manual slippage and signs the returned v0 transaction", async () => {
    const wallet = Keypair.generate();
    const inputMint = Keypair.generate().publicKey.toBase58();
    const fetcher = vi.fn().mockResolvedValue(response({
      inputMint,
      outputMint: nativeMint,
      taker: wallet.publicKey.toBase58(),
      inAmount: "123",
      outAmount: "900",
      otherAmountThreshold: "850",
      slippageBps: 55,
      router: "iris",
      requestId: "request-1",
      transaction: unsignedTransaction(wallet),
      lastValidBlockHeight: 999,
      expireAt: "2026-08-22T12:00:00.000Z"
    }));
    const client = new JupiterSwapClient("api-key", fetcher);

    const order = await client.prepareOrder({ inputMint, amountRaw: "123", wallet });
    const requested = new URL(String(fetcher.mock.calls[0][0]));
    const signed = VersionedTransaction.deserialize(Buffer.from(order.signedTransaction, "base64"));

    expect(requested.pathname).toBe("/swap/v2/order");
    expect(requested.searchParams.get("inputMint")).toBe(inputMint);
    expect(requested.searchParams.get("outputMint")).toBe(nativeMint);
    expect(requested.searchParams.get("amount")).toBe("123");
    expect(requested.searchParams.get("taker")).toBe(wallet.publicKey.toBase58());
    expect(requested.searchParams.has("slippageBps")).toBe(false);
    expect(fetcher.mock.calls[0][1]?.headers).toMatchObject({ "x-api-key": "api-key" });
    expect(order).toMatchObject({
      requestId: "request-1",
      inputAmountRaw: "123",
      expectedOutputRaw: "900",
      minimumOutputRaw: "850",
      router: "iris",
      lastValidBlockHeight: 999,
      expiresAt: "2026-08-22T12:00:00.000Z"
    });
    expect(Buffer.from(signed.signatures[0]).some((byte) => byte !== 0)).toBe(true);
  });

  it("keeps the API key optional and rejects a mismatched response", async () => {
    const wallet = Keypair.generate();
    const inputMint = Keypair.generate().publicKey.toBase58();
    const fetcher = vi.fn().mockResolvedValue(response({
      inputMint,
      outputMint: nativeMint,
      taker: wallet.publicKey.toBase58(),
      inAmount: "124",
      outAmount: "900",
      otherAmountThreshold: "850",
      router: "iris",
      requestId: "request-1",
      transaction: unsignedTransaction(wallet)
    }));
    const client = new JupiterSwapClient(undefined, fetcher);

    await expect(client.prepareOrder({ inputMint, amountRaw: "123", wallet })).rejects.toThrow(/input amount/i);
    expect(fetcher.mock.calls[0][1]?.headers).not.toHaveProperty("x-api-key");
  });

  it("classifies an unavailable route separately from configuration failures", async () => {
    const wallet = Keypair.generate();
    const inputMint = Keypair.generate().publicKey.toBase58();
    const noRoute = new JupiterSwapClient(undefined, vi.fn().mockResolvedValue(
      response({ error: "Could not find any route" }, 400)
    ));
    const unauthorized = new JupiterSwapClient(undefined, vi.fn().mockResolvedValue(
      response({ error: "Unauthorized" }, 401)
    ));

    await expect(noRoute.prepareOrder({ inputMint, amountRaw: "123", wallet })).rejects.toThrow(JupiterNoRouteError);
    await expect(unauthorized.prepareOrder({ inputMint, amountRaw: "123", wallet })).rejects.toMatchObject({
      code: "JUPITER_REQUEST_FAILED"
    });
  });

  it("executes the exact persisted signed bytes and returns a confirmed result", async () => {
    const fetcher = vi.fn().mockResolvedValue(response({
      status: "Success",
      signature: "swap-signature",
      code: 0,
      totalInputAmount: "125",
      totalOutputAmount: "899",
      inputAmountResult: "123",
      outputAmountResult: "901"
    }));
    const client = new JupiterSwapClient("api-key", fetcher);

    const result = await client.execute({
      requestId: "request-1",
      signedTransaction: "persisted-signed-bytes",
      lastValidBlockHeight: 999
    });

    expect(result).toEqual({
      status: "success",
      signature: "swap-signature",
      inputAmountRaw: "125",
      outputAmountRaw: "899"
    });
    expect(JSON.parse(String(fetcher.mock.calls[0][1]?.body))).toEqual({
      signedTransaction: "persisted-signed-bytes",
      requestId: "request-1",
      lastValidBlockHeight: "999"
    });
  });

  it("returns an explicit failed execution and treats transport loss as ambiguous", async () => {
    const failed = new JupiterSwapClient(undefined, vi.fn().mockResolvedValue(response({
      status: "Failed",
      signature: "failed-signature",
      code: -1000,
      error: "failed to land",
      inputAmountResult: "0",
      outputAmountResult: "0"
    })));
    const ambiguous = new JupiterSwapClient(undefined, vi.fn().mockRejectedValue(new Error("network lost")));

    await expect(failed.execute({ requestId: "request", signedTransaction: "bytes" })).resolves.toMatchObject({
      status: "failed",
      signature: "failed-signature",
      code: -1000
    });
    await expect(ambiguous.execute({ requestId: "request", signedTransaction: "bytes" })).rejects.toThrow(
      JupiterExecutionAmbiguousError
    );
  });
});
