export interface JitoTransport {
  sendTransaction(serialized: Uint8Array): Promise<string>;
  sendBundle(serialized: Uint8Array[]): Promise<string>;
  tipAccount(): Promise<string>;
  tipFloorSol(): Promise<string>;
}

export class JitoSubmissionError extends Error {
  readonly code = "JITO_SUBMISSION_FAILED";

  constructor(message = "Jito transaction submission failed.") {
    super(message);
    this.name = "JitoSubmissionError";
  }
}

interface JsonRpcResponse<T> {
  result?: T;
  error?: { code?: number; message?: string };
}

export class JitoClient implements JitoTransport {
  private readonly origin: string;

  constructor(
    private readonly transactionUrl: string,
    private readonly fetcher: typeof fetch = fetch,
    private readonly random: () => number = Math.random
  ) {
    this.origin = new URL(transactionUrl).origin;
  }

  sendTransaction(serialized: Uint8Array): Promise<string> {
    return this.rpc<string>(this.transactionUrl, "sendTransaction", [
      Buffer.from(serialized).toString("base64"),
      { encoding: "base64" }
    ]);
  }

  sendBundle(serialized: Uint8Array[]): Promise<string> {
    return this.rpc<string>(`${this.origin}/api/v1/bundles`, "sendBundle", [
      serialized.map((item) => Buffer.from(item).toString("base64")),
      { encoding: "base64" }
    ]);
  }

  async tipAccount(): Promise<string> {
    const accounts = await this.rpc<string[]>(
      `${this.origin}/api/v1/getTipAccounts`,
      "getTipAccounts",
      []
    );
    if (!Array.isArray(accounts) || accounts.length === 0 || accounts.some((item) => typeof item !== "string")) {
      throw new JitoSubmissionError("Jito returned no usable tip account.");
    }
    const index = Math.min(accounts.length - 1, Math.floor(this.random() * accounts.length));
    return accounts[index];
  }

  async tipFloorSol(): Promise<string> {
    try {
      const response = await this.fetcher("https://bundles.jito.wtf/api/v1/bundles/tip_floor", {
        cache: "no-store",
        signal: AbortSignal.timeout(3_000)
      });
      if (!response.ok) throw new JitoSubmissionError();
      const body = await response.json() as Array<{ landed_tips_95th_percentile?: unknown }>;
      const value = body[0]?.landed_tips_95th_percentile;
      if ((typeof value !== "number" && typeof value !== "string") || !Number.isFinite(Number(value)) || Number(value) < 0) {
        throw new JitoSubmissionError("Jito returned an invalid tip floor.");
      }
      return String(value);
    } catch (error) {
      if (error instanceof JitoSubmissionError) throw error;
      throw new JitoSubmissionError();
    }
  }

  private async rpc<T>(url: string, method: string, params: unknown[]): Promise<T> {
    try {
      const response = await this.fetcher(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
        signal: AbortSignal.timeout(5_000)
      });
      if (!response.ok) throw new JitoSubmissionError();
      const body = await response.json() as JsonRpcResponse<T>;
      if (body.error || body.result === undefined) throw new JitoSubmissionError();
      return body.result;
    } catch (error) {
      if (error instanceof JitoSubmissionError) throw error;
      throw new JitoSubmissionError();
    }
  }
}
