import { describe, expect, it, vi } from "vitest";

import {
  JupiterMarketPriceService,
  MarketPriceError,
  WRAPPED_SOL_MINT
} from "./market-price.js";

const TOKEN_MINT = "Token1111111111111111111111111111111111111";

describe("JupiterMarketPriceService", () => {
  it("computes SOL per token from token and SOL USD prices", async () => {
    const fetcher = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      [TOKEN_MINT]: { usdPrice: 0.0025, blockId: 100 },
      [WRAPPED_SOL_MINT]: { usdPrice: 250, blockId: 101 }
    }), { status: 200 }));
    const service = new JupiterMarketPriceService("test-api-key", fetcher);

    await expect(service.priceSolPerToken(TOKEN_MINT)).resolves.toEqual({
      priceSolPerToken: "0.00001",
      tokenUsdPrice: "0.0025",
      solUsdPrice: "250",
      tokenBlockId: 100,
      solBlockId: 101,
      source: "jupiter-v3"
    });

    const [url, init] = fetcher.mock.calls[0] as [string, RequestInit];
    expect(url).toContain(encodeURIComponent(`${TOKEN_MINT},${WRAPPED_SOL_MINT}`));
    expect(init).toMatchObject({ cache: "no-store", headers: { "x-api-key": "test-api-key" } });
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it("uses the keyless Jupiter Lite endpoint when no API key is configured", async () => {
    const fetcher = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      [TOKEN_MINT]: { usdPrice: 0.0025, blockId: 100 },
      [WRAPPED_SOL_MINT]: { usdPrice: 250, blockId: 101 }
    }), { status: 200 }));
    const service = new JupiterMarketPriceService(undefined, fetcher);

    await service.priceSolPerToken(TOKEN_MINT);

    const [url, init] = fetcher.mock.calls[0] as [string, RequestInit];
    expect(url.startsWith("https://lite-api.jup.ag/price/v3?")).toBe(true);
    expect(init.headers).toBeUndefined();
  });

  it.each([
    [{ [WRAPPED_SOL_MINT]: { usdPrice: 250, blockId: 1 } }, "missing token"],
    [{ [TOKEN_MINT]: { usdPrice: 0, blockId: 1 }, [WRAPPED_SOL_MINT]: { usdPrice: 250, blockId: 1 } }, "zero token"],
    [{ [TOKEN_MINT]: { usdPrice: 1, blockId: 1 }, [WRAPPED_SOL_MINT]: { usdPrice: "bad", blockId: 1 } }, "invalid SOL"]
  ])("rejects unusable Jupiter data: %s", async (body) => {
    const service = new JupiterMarketPriceService(
      "test-api-key",
      vi.fn().mockResolvedValue(new Response(JSON.stringify(body), { status: 200 }))
    );
    await expect(service.priceSolPerToken(TOKEN_MINT)).rejects.toMatchObject({
      code: "PRICE_UNAVAILABLE"
    });
  });

  it("normalizes HTTP and network failures without exposing credentials", async () => {
    const http = new JupiterMarketPriceService(
      "do-not-expose",
      vi.fn().mockResolvedValue(new Response("limited", { status: 429 }))
    );
    await expect(http.priceSolPerToken(TOKEN_MINT)).rejects.toBeInstanceOf(MarketPriceError);
    await expect(http.priceSolPerToken(TOKEN_MINT)).rejects.not.toThrow(/do-not-expose/);

    const network = new JupiterMarketPriceService(
      "do-not-expose",
      vi.fn().mockRejectedValue(new Error("socket failed"))
    );
    await expect(network.priceSolPerToken(TOKEN_MINT)).rejects.toMatchObject({
      code: "PRICE_UNAVAILABLE",
      message: "Live Jupiter token/SOL price is unavailable."
    });
  });
});
