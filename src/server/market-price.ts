import { Decimal } from "decimal.js";

export const WRAPPED_SOL_MINT = "So11111111111111111111111111111111111111112";

export interface MarketPrice {
  priceSolPerToken: string;
  tokenUsdPrice: string;
  solUsdPrice: string;
  tokenBlockId: number;
  solBlockId: number;
  source: "jupiter-v3";
}

export interface MarketPriceService {
  priceSolPerToken(tokenMint: string): Promise<MarketPrice>;
}

export class MarketPriceError extends Error {
  readonly code = "PRICE_UNAVAILABLE";

  constructor() {
    super("Live Jupiter token/SOL price is unavailable.");
    this.name = "MarketPriceError";
  }
}

interface JupiterPriceEntry {
  usdPrice?: unknown;
  blockId?: unknown;
}

export class JupiterMarketPriceService implements MarketPriceService {
  constructor(
    private readonly apiKey: string | undefined,
    private readonly fetcher: typeof fetch = fetch
  ) {}

  async priceSolPerToken(tokenMint: string): Promise<MarketPrice> {
    try {
      const ids = `${tokenMint},${WRAPPED_SOL_MINT}`;
      const baseUrl = this.apiKey
        ? "https://api.jup.ag/price/v3"
        : "https://lite-api.jup.ag/price/v3";
      const response = await this.fetcher(
        `${baseUrl}?ids=${encodeURIComponent(ids)}`,
        {
          cache: "no-store",
          ...(this.apiKey ? { headers: { "x-api-key": this.apiKey } } : {}),
          signal: AbortSignal.timeout(3_000)
        }
      );
      if (!response.ok) throw new MarketPriceError();

      const body = await response.json() as Record<string, JupiterPriceEntry>;
      const token = parseEntry(body[tokenMint]);
      const sol = parseEntry(body[WRAPPED_SOL_MINT]);
      const ratio = token.usdPrice.div(sol.usdPrice);
      if (!ratio.isFinite() || ratio.lte(0)) throw new MarketPriceError();

      return {
        priceSolPerToken: ratio.toSignificantDigits(24).toString(),
        tokenUsdPrice: token.usdPrice.toString(),
        solUsdPrice: sol.usdPrice.toString(),
        tokenBlockId: token.blockId,
        solBlockId: sol.blockId,
        source: "jupiter-v3"
      };
    } catch (error) {
      if (error instanceof MarketPriceError) throw error;
      throw new MarketPriceError();
    }
  }
}

function parseEntry(entry: JupiterPriceEntry | undefined): {
  usdPrice: Decimal;
  blockId: number;
} {
  if (!entry || !Number.isInteger(entry.blockId) || Number(entry.blockId) < 0) {
    throw new MarketPriceError();
  }
  try {
    const usdPrice = new Decimal(entry.usdPrice as Decimal.Value);
    if (!usdPrice.isFinite() || usdPrice.lte(0)) throw new MarketPriceError();
    return { usdPrice, blockId: Number(entry.blockId) };
  } catch (error) {
    if (error instanceof MarketPriceError) throw error;
    throw new MarketPriceError();
  }
}
