# InstaDLMM instant mainnet launch design

> Superseded for price-key and fee-budget behavior by `2026-08-22-keyless-price-total-budget-design.md`.

## Outcome

The operator pastes a token mint, optionally enters an amount, selects range, fee, and bin step, then presses one button. The server obtains a live token/SOL price, derives the Meteora active bin, simulates, signs, and submits the complete one-sided launch from the locally configured wallet. There is no price, FDV, or network input.

## Accepted constraints

- Mainnet only.
- Token X only, SOL quote token Y, `BidAsk`, `singleSidedX: true`.
- The fetched market price is a starting coordinate, not an execution constraint. Meteora does not reject pool creation because an external market moved after signing.
- Price movement of 30-50% after capture must not block submission. The pool may be created at the captured bin and can be arbitraged immediately if the market has moved.
- A price must still come from a live supported market source. The tool never invents a price and refuses when Jupiter returns no usable price.
- Normal acceleration budget is 0.1 SOL per transaction. Live fee data may raise it to an absolute ceiling of 0.5 SOL per transaction. The tool never exceeds 0.5 SOL for priority fee plus Jito tip on one transaction.
- The complete launch is multiple dependent transactions. No implementation can guarantee that every transaction lands, so confirmed phases remain journaled and resumable.

## Chosen approach

Use Jupiter Price API V3 for the token and wrapped SOL, compute `token USD / SOL USD`, and fetch with cache disabled immediately inside the launch request. Build the active bin from that captured price and do not apply a post-quote drift rejection.

Each Solana transaction is prepared once with a fresh blockhash, dynamic compute budget, dynamic priority fee, and a Jito tip. The exact signed transaction is simulated before its bytes are sent. Mainnet submission uses Jito's low-latency transaction endpoint and confirmation uses the configured mainnet RPC.

This is preferred over:

1. Standard RPC only: simpler, but gives up Jito's low-latency validator path.
2. One atomic bundle for the entire launch: impossible as a general solution because pool creation, pool hydration, position creation, and chunked deposits are dependent and can exceed Jito's bundle transaction limit.

## Price service

Create a server-only `MarketPriceService` with one public operation:

```ts
priceSolPerToken(tokenMint: string): Promise<MarketPrice>
```

It requests the token mint and wrapped SOL together from Jupiter V3 using `JUPITER_API_KEY`, validates positive finite decimal prices, then returns their ratio using `decimal.js`. It records the source block IDs for the launch manifest. Network failures use a short timeout and return a stable `PRICE_UNAVAILABLE` error. There is no manual or guessed fallback.

The launch endpoint always requests a new price. Background inspection may show an indicative price later, but it is not used for signing.

## Transaction acceleration

Create a server-only acceleration policy:

- obtain recent prioritization fee samples from the configured mainnet RPC;
- obtain the current Jito tip floor;
- choose high-percentile live values;
- keep total priority fee plus Jito tip at or below 0.1 SOL when live estimates fit;
- allow estimates above the normal budget, capped at 0.5 SOL;
- add an explicit compute-unit limit based on simulation with headroom;
- simulate the final signed bytes, including acceleration instructions;
- submit those same bytes to Jito;
- confirm through the configured RPC.

If a Jito tip instruction would make a legacy transaction exceed Solana's transaction-size limit, submit the main transaction and a separate tip transaction as a two-transaction Jito bundle. Never silently drop both the tip and the priority fee.

The receipt records the chosen compute limit, priority fee, Jito tip, submission route, and signatures without exposing key material.

## API and data flow

Add `POST /api/instant-launch` with:

```ts
{
  tokenMint: string;
  amountUi?: string;
  rangePercent: 500 | 1000 | 2000 | 5000;
  feeBps: 100 | 200;
  binStep: 125 | 200 | 400;
}
```

Flow:

1. Assert mainnet is enabled and required RPC/Jupiter configuration exists.
2. Load the local wallet and inspect mint, balances, token program, and extensions.
3. Fetch a fresh Jupiter market price.
4. Build the launch plan using `mainnet-beta` and the captured price.
5. Derive the deterministic pool address and inspect existing state.
6. Create, simulate, accelerate, send, and confirm the pool transaction.
7. Hydrate the pool, create the position, and submit chunked liquidity transactions sequentially.
8. Verify pool configuration, position range, token-X deposit, and zero token-Y deposit.
9. Return the journal record and captured price metadata.

The existing journal remains the recovery source of truth. Ambiguous confirmation never triggers a blind new transaction with a different blockhash; the server first checks signature/account state.

## Interface

Keep the existing compact launch console and remove:

- network control;
- initial-price input;
- separate simulation and launch buttons.

The one primary action is `Launch now`. Helper copy states that the server captures the live price at click time and that the pool still launches at that bin if the market moves. The mainnet wallet and `0.5 SOL max acceleration / tx` remain visible near the action. During execution, show the current confirmed phase. The final manifest shows captured price, actual rounded pool price, block ID, pool address, and transaction receipts.

## Configuration

```dotenv
INSTADLMM_ENABLE_MAINNET=true
INSTADLMM_MAINNET_RPC_URL=
JUPITER_API_KEY=
INSTADLMM_JITO_URL=https://mainnet.block-engine.jito.wtf/api/v1/transactions
INSTADLMM_NORMAL_ACCELERATION_SOL=0.1
INSTADLMM_MAX_ACCELERATION_SOL=0.5
```

The private key remains server-only in `INSTADLMM_PRIVATE_KEY`. A dedicated private RPC and Jupiter API key are required for the intended fast path. Startup must fail with a clear message if mainnet instant-launch configuration is incomplete.

## Failure behavior

- `PRICE_UNAVAILABLE`: no positive Jupiter token/SOL price; nothing is sent.
- `MAINNET_CONFIGURATION_REQUIRED`: RPC/API key/mainnet flag missing; nothing is sent.
- `SIMULATION_FAILED`: final signed transaction failed simulation; nothing is sent.
- `ACCELERATION_LIMIT_EXCEEDED`: live recommendation is above 0.5 SOL; nothing is sent rather than silently overspending.
- `CONFIRMATION_UNKNOWN`: transaction was submitted but final state is not known; journal preserves the signature and recovery checks state before any replacement.
- Existing pool mismatch: refuse rather than seed a pool with different bin/fee configuration.

## Tests and verification

- Unit tests for Jupiter ratio calculation, missing/invalid price responses, and no-cache request behavior.
- Unit tests for live fee selection, 0.1 normal budget, 0.5 hard ceiling, transaction-size fallback, and stable errors.
- Red-green tests proving price drift is not revalidated after capture and the endpoint has no price/network fields.
- Transaction tests proving the exact simulated bytes are the bytes submitted.
- API tests for mainnet configuration gates, instant-launch request, journaling, and recovery.
- UI tests proving there is no price/FDV/network field and only one launch action.
- Full unit suite, typecheck, production build, console check, and browser screenshots at 320/375/414/768/1440.

## Definition of done

The app at `127.0.0.1:7580` accepts only CA, optional amount, and the three launch presets; captures a live Jupiter token/SOL price at click time; launches on mainnet through the accelerated Jito path; never blocks merely because the market subsequently moved; never spends more than 0.5 SOL of acceleration on one transaction; and preserves resumable evidence for every confirmed or ambiguous phase.
