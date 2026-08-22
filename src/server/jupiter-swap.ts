import { Keypair, PublicKey, VersionedTransaction } from "@solana/web3.js";

export const JUPITER_SWAP_BASE_URL = "https://api.jup.ag/swap/v2";
export const NATIVE_SOL_MINT = "So11111111111111111111111111111111111111112";

type FetchLike = (input: string | URL, init?: RequestInit) => Promise<Response>;

export interface JupiterPreparedOrder {
  requestId: string;
  signedTransaction: string;
  inputAmountRaw: string;
  expectedOutputRaw: string;
  minimumOutputRaw: string;
  router: string;
  lastValidBlockHeight?: number;
  expiresAt?: string;
}

export type JupiterExecutionResult =
  | {
      status: "success";
      signature: string;
      inputAmountRaw: string;
      outputAmountRaw: string;
    }
  | {
      status: "failed";
      signature?: string;
      code: number;
      error: string;
    };

export class JupiterNoRouteError extends Error {
  readonly code = "JUPITER_NO_ROUTE";

  constructor(message = "Jupiter has no executable token-to-SOL route after withdrawal.") {
    super(message);
    this.name = "JupiterNoRouteError";
  }
}

export class JupiterRequestError extends Error {
  readonly code = "JUPITER_REQUEST_FAILED";

  constructor(message: string, public readonly status?: number) {
    super(message);
    this.name = "JupiterRequestError";
  }
}

export class JupiterExecutionAmbiguousError extends Error {
  readonly code = "JUPITER_EXECUTION_AMBIGUOUS";

  constructor(message = "Jupiter execution acknowledgement is unavailable; retry the exact signed order.") {
    super(message);
    this.name = "JupiterExecutionAmbiguousError";
  }
}

export class JupiterSwapClient {
  constructor(
    private readonly apiKey?: string,
    private readonly fetcher: FetchLike = fetch
  ) {}

  async prepareOrder(input: {
    inputMint: string;
    amountRaw: string;
    wallet: Keypair;
  }): Promise<JupiterPreparedOrder> {
    assertPublicKey(input.inputMint, "Jupiter input mint");
    assertRawAmount(input.amountRaw, "Jupiter input amount");
    const url = new URL(`${JUPITER_SWAP_BASE_URL}/order`);
    url.searchParams.set("inputMint", input.inputMint);
    url.searchParams.set("outputMint", NATIVE_SOL_MINT);
    url.searchParams.set("amount", input.amountRaw);
    url.searchParams.set("taker", input.wallet.publicKey.toBase58());

    let response: Response;
    try {
      response = await this.fetcher(url, { headers: this.headers() });
    } catch (error) {
      throw new JupiterRequestError(readableMessage(error, "Jupiter order request failed."));
    }
    const body = await jsonBody(response);
    if (!response.ok) {
      const message = responseMessage(body, `Jupiter order failed with HTTP ${response.status}.`);
      if (response.status === 400 && /route|market|liquidity/i.test(message)) {
        throw new JupiterNoRouteError(message);
      }
      if (response.status === 401 || response.status === 403) {
        throw new JupiterRequestError(
          "Jupiter rejected authentication. Add a valid JUPITER_API_KEY and retry the sale.",
          response.status
        );
      }
      throw new JupiterRequestError(message, response.status);
    }

    const record = objectBody(body);
    if (record.inputMint !== input.inputMint || record.outputMint !== NATIVE_SOL_MINT) {
      throw new JupiterRequestError("Jupiter order returned an unexpected mint pair.");
    }
    if (record.taker !== input.wallet.publicKey.toBase58()) {
      throw new JupiterRequestError("Jupiter order returned an unexpected taker wallet.");
    }
    const inAmount = numericString(record.inAmount, "Jupiter order input amount");
    if (inAmount !== input.amountRaw) {
      throw new JupiterRequestError("Jupiter order input amount does not match the requested amount.");
    }
    const outAmount = positiveNumericString(record.outAmount, "Jupiter order output amount");
    const threshold = positiveNumericString(record.otherAmountThreshold, "Jupiter minimum output amount");
    const requestId = nonEmptyString(record.requestId, "Jupiter request ID");
    const transactionBase64 = nonEmptyString(record.transaction, "Jupiter order transaction");
    const router = nonEmptyString(record.router, "Jupiter router");
    if (!new Set(["iris", "metis", "jupiterz", "dflow", "okx"]).has(router)) {
      throw new JupiterRequestError("Jupiter order returned an unsupported router.");
    }
    const lastValidBlockHeight = optionalSafeInteger(record.lastValidBlockHeight, "Jupiter last valid block height");
    const expiresAt = optionalTimestamp(record.expireAt, "Jupiter order expiry");

    let transaction: VersionedTransaction;
    try {
      transaction = VersionedTransaction.deserialize(Buffer.from(transactionBase64, "base64"));
    } catch {
      throw new JupiterRequestError("Jupiter returned an invalid versioned transaction.");
    }
    const signerKeys = transaction.message.staticAccountKeys.slice(
      0,
      transaction.message.header.numRequiredSignatures
    );
    if (!signerKeys.some((key) => key.equals(input.wallet.publicKey))) {
      throw new JupiterRequestError("Jupiter transaction does not require the configured wallet signature.");
    }
    transaction.sign([input.wallet]);

    return {
      requestId,
      signedTransaction: Buffer.from(transaction.serialize()).toString("base64"),
      inputAmountRaw: inAmount,
      expectedOutputRaw: outAmount,
      minimumOutputRaw: threshold,
      router,
      ...(lastValidBlockHeight === undefined ? {} : { lastValidBlockHeight }),
      ...(expiresAt === undefined ? {} : { expiresAt })
    };
  }

  async execute(input: {
    requestId: string;
    signedTransaction: string;
    lastValidBlockHeight?: number;
  }): Promise<JupiterExecutionResult> {
    const payload = {
      signedTransaction: nonEmptyString(input.signedTransaction, "Signed Jupiter transaction"),
      requestId: nonEmptyString(input.requestId, "Jupiter request ID"),
      ...(input.lastValidBlockHeight === undefined
        ? {}
        : { lastValidBlockHeight: String(input.lastValidBlockHeight) })
    };
    let response: Response;
    try {
      response = await this.fetcher(`${JUPITER_SWAP_BASE_URL}/execute`, {
        method: "POST",
        headers: { "content-type": "application/json", ...this.headers() },
        body: JSON.stringify(payload)
      });
    } catch {
      throw new JupiterExecutionAmbiguousError();
    }
    if (response.status >= 500) throw new JupiterExecutionAmbiguousError();
    const body = objectBody(await jsonBody(response));
    if (!response.ok) {
      return {
        status: "failed",
        ...(typeof body.signature === "string" ? { signature: body.signature } : {}),
        code: typeof body.code === "number" ? body.code : response.status,
        error: responseMessage(body, `Jupiter execute failed with HTTP ${response.status}.`)
      };
    }
    if (body.status === "Success") {
      return {
        status: "success",
        signature: nonEmptyString(body.signature, "Jupiter swap signature"),
        inputAmountRaw: numericString(
          body.totalInputAmount ?? body.inputAmountResult,
          "Jupiter total input amount"
        ),
        outputAmountRaw: numericString(
          body.totalOutputAmount ?? body.outputAmountResult,
          "Jupiter total output amount"
        )
      };
    }
    if (body.status === "Failed") {
      return {
        status: "failed",
        ...(typeof body.signature === "string" ? { signature: body.signature } : {}),
        code: typeof body.code === "number" ? body.code : -1,
        error: responseMessage(body, "Jupiter reported a failed swap.")
      };
    }
    throw new JupiterExecutionAmbiguousError("Jupiter returned an unrecognized execute response.");
  }

  private headers(): Record<string, string> {
    return this.apiKey ? { "x-api-key": this.apiKey } : {};
  }
}

function assertPublicKey(value: string, label: string): void {
  try {
    new PublicKey(value);
  } catch {
    throw new JupiterRequestError(`${label} is not a valid Solana public key.`);
  }
}

function assertRawAmount(value: string, label: string): void {
  if (!/^[1-9]\d*$/.test(value)) throw new JupiterRequestError(`${label} must be a positive integer.`);
}

function objectBody(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new JupiterRequestError("Jupiter returned an invalid JSON response.");
  }
  return value as Record<string, unknown>;
}

async function jsonBody(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    throw new JupiterRequestError("Jupiter returned a non-JSON response.", response.status);
  }
}

function nonEmptyString(value: unknown, label: string): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new JupiterRequestError(`${label} is missing.`);
  }
  return value;
}

function numericString(value: unknown, label: string): string {
  const result = nonEmptyString(value, label);
  if (!/^\d+$/.test(result)) throw new JupiterRequestError(`${label} is invalid.`);
  return result;
}

function positiveNumericString(value: unknown, label: string): string {
  const result = numericString(value, label);
  if (BigInt(result) === 0n) throw new JupiterRequestError(`${label} must be positive.`);
  return result;
}

function optionalSafeInteger(value: unknown, label: string): number | undefined {
  if (value === undefined || value === null) return undefined;
  const number = typeof value === "number" ? value : Number(value);
  if (!Number.isSafeInteger(number) || number < 0) throw new JupiterRequestError(`${label} is invalid.`);
  return number;
}

function optionalTimestamp(value: unknown, label: string): string | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  const result = nonEmptyString(value, label);
  if (!Number.isFinite(Date.parse(result))) throw new JupiterRequestError(`${label} is invalid.`);
  return result;
}

function responseMessage(body: unknown, fallback: string): string {
  if (body && typeof body === "object") {
    const record = body as Record<string, unknown>;
    for (const key of ["errorMessage", "error", "message"]) {
      if (typeof record[key] === "string" && record[key].length > 0) return record[key];
    }
  }
  return fallback;
}

function readableMessage(error: unknown, fallback: string): string {
  return error instanceof Error ? `${fallback} ${error.message}` : fallback;
}
