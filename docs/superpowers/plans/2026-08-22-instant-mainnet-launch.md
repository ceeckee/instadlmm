# Instant Mainnet Launch Implementation Plan

> Superseded for price-key and fee-budget behavior by `2026-08-22-keyless-price-total-budget.md`.

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace manual starting-price/network setup with a one-click mainnet launch that captures a live Jupiter price and submits simulated transactions through a dynamically accelerated Jito path.

**Architecture:** Add focused server modules for market pricing and acceleration, then inject them into the existing Fastify/Meteora adapter boundaries. Keep launch planning deterministic after price capture, preserve the journal, and reduce the React UI to one mainnet action.

**Tech Stack:** TypeScript 6, Fastify 5, React 19, Solana web3.js v1, Meteora DLMM SDK 1.9.14, decimal.js, Vitest, JSDOM, Playwright CLI.

**Repository note:** `/Users/petriky/Documents/instadlmm` has no `.git` directory. Do not initialize one or invent commit history; skip commit steps.

---

### Task 1: Jupiter token/SOL market price

**Files:**
- Create: `src/server/market-price.ts`
- Create: `src/server/market-price.test.ts`

- [ ] **Step 1: Write failing ratio and error tests**

Test a response containing token `usdPrice=0.0025` and SOL `usdPrice=250` and require `priceSolPerToken === "0.00001"`. Test omitted token data, invalid decimals, non-2xx responses, timeout propagation as `PRICE_UNAVAILABLE`, `cache: "no-store"`, both IDs in one request, and `x-api-key` without logging it.

- [ ] **Step 2: Verify RED**

Run: `npm test -- src/server/market-price.test.ts`

Expected: FAIL because `./market-price.js` does not exist.

- [ ] **Step 3: Implement the focused service**

Expose:

```ts
export interface MarketPrice {
  priceSolPerToken: string;
  tokenUsdPrice: string;
  solUsdPrice: string;
  tokenBlockId: number;
  solBlockId: number;
  source: "jupiter-v3";
}

export class MarketPriceError extends Error {
  readonly code = "PRICE_UNAVAILABLE";
}

export class JupiterMarketPriceService {
  constructor(private readonly apiKey: string, private readonly fetcher = fetch) {}
  priceSolPerToken(tokenMint: string): Promise<MarketPrice>;
}
```

Use `Decimal(tokenUsdPrice).div(solUsdPrice)`, `AbortSignal.timeout(3000)`, and the wrapped-SOL mint. Reject missing, non-finite, or non-positive values.

- [ ] **Step 4: Verify GREEN**

Run: `npm test -- src/server/market-price.test.ts`

Expected: all market-price tests pass.

### Task 2: Instant launch request and captured-price plan

**Files:**
- Modify: `src/server/app.ts`
- Modify: `src/server/app.test.ts`
- Modify: `src/domain/launch-plan.ts`
- Modify: `src/domain/launch-plan.test.ts`

- [ ] **Step 1: Write failing API tests**

Add a test that posts only:

```ts
{
  tokenMint: TEST_MINT,
  amountUi: "1",
  rangePercent: 1000,
  feeBps: 100,
  binStep: 125
}
```

Require the price dependency to run inside the request, require `network: "mainnet-beta"` and the captured price in the plan, and prove no second price lookup/drift comparison occurs after capture. Reject request keys `network`, `initialPriceSol`, and `startingFdv` with strict Zod validation.

- [ ] **Step 2: Verify RED**

Run: `npm test -- src/server/app.test.ts src/domain/launch-plan.test.ts`

Expected: FAIL because the endpoint and dependency are missing.

- [ ] **Step 3: Implement the endpoint**

Add a strict `instantLaunchSchema`, inject `marketPrice`, and add `POST /api/instant-launch`. Reuse `buildLaunchPlan` with the captured price and `mainnet-beta`; call `runLaunch`; return `{ marketPrice, plan, record }`. Keep existing endpoints during migration so journal/recovery tests remain valid.

- [ ] **Step 4: Keep bin selection deterministic**

Retain price-to-bin rounding and add market metadata to the launch manifest without any post-capture tolerance check. The pool plan must remain valid even if an external price subsequently changes.

- [ ] **Step 5: Verify GREEN**

Run: `npm test -- src/server/app.test.ts src/domain/launch-plan.test.ts`

Expected: endpoint and plan tests pass.

### Task 3: Dynamic acceleration policy

**Files:**
- Create: `src/server/acceleration.ts`
- Create: `src/server/acceleration.test.ts`

- [ ] **Step 1: Write failing policy tests**

Cover percentile selection from recent priority-fee samples, Jito tip-floor parsing, lamport/micro-lamport conversions, a result below 0.1 SOL, permission to exceed 0.1 when live inputs require it, and `ACCELERATION_LIMIT_EXCEEDED` above 0.5 SOL.

- [ ] **Step 2: Verify RED**

Run: `npm test -- src/server/acceleration.test.ts`

Expected: FAIL because `./acceleration.js` does not exist.

- [ ] **Step 3: Implement policy types and arithmetic**

Expose:

```ts
export interface AccelerationPlan {
  computeUnitLimit: number;
  computeUnitPriceMicroLamports: number;
  priorityFeeLamports: number;
  jitoTipLamports: number;
  totalAccelerationLamports: number;
}

export interface AccelerationConfig {
  normalBudgetLamports: number;
  maxBudgetLamports: number;
  jitoUrl: string;
}
```

Use integer arithmetic, high-percentile samples, a 10% compute-unit headroom bounded by Solana's maximum, and fail closed when the calculated total exceeds the configured maximum. Never print live API payloads containing credentials.

- [ ] **Step 4: Verify GREEN**

Run: `npm test -- src/server/acceleration.test.ts`

Expected: all acceleration tests pass.

### Task 4: Simulate and submit the exact signed transaction

**Files:**
- Modify: `src/server/transactions.ts`
- Modify: `src/server/transactions.test.ts`
- Create: `src/server/jito-client.ts`
- Create: `src/server/jito-client.test.ts`

- [ ] **Step 1: Write failing byte-identity tests**

Capture serialized bytes passed to the simulation/send seam and assert they are identical. Test compute-budget instructions, tip transfer, Jito JSON-RPC request shape, non-2xx/error payloads, RPC confirmation, and the size-limit branch.

- [ ] **Step 2: Verify RED**

Run: `npm test -- src/server/transactions.test.ts src/server/jito-client.test.ts`

Expected: FAIL because accelerated/Jito submission does not exist.

- [ ] **Step 3: Implement one prepare/simulate/send pipeline**

Create `sendAcceleratedLegacyTransaction` that:

1. fetches one fresh blockhash;
2. strips/replaces compute-budget instructions;
3. signs a probe and simulates for units;
4. obtains an acceleration plan;
5. adds final compute-budget and Jito-tip instructions;
6. signs and simulates the final transaction;
7. serializes once;
8. submits that serialization to Jito;
9. confirms the returned signature using the same blockhash context.

If the final legacy serialization exceeds 1232 bytes, use a separately signed tip transaction and `sendBundle([main, tip])`, then confirm the main signature. Preserve stable `SIMULATION_FAILED`, `JITO_SUBMISSION_FAILED`, and `CONFIRMATION_UNKNOWN` errors.

- [ ] **Step 4: Verify GREEN**

Run: `npm test -- src/server/transactions.test.ts src/server/jito-client.test.ts`

Expected: all transaction/Jito tests pass.

### Task 5: Wire acceleration through every Meteora phase

**Files:**
- Modify: `src/server/meteora-adapter.ts`
- Modify: `src/server/meteora-adapter.test.ts`
- Modify: `src/server/index.ts`
- Modify: `src/server/launch-runner.ts`
- Modify: `src/server/launch-runner.test.ts`

- [ ] **Step 1: Write failing adapter and recovery tests**

Require pool creation, position creation, and every liquidity chunk to use the accelerated sender. Require submitted signatures to be journaled before an ambiguous confirmation can lead to a replacement attempt. Require pool/account reconciliation before rebuilding an expired transaction.

- [ ] **Step 2: Verify RED**

Run: `npm test -- src/server/meteora-adapter.test.ts src/server/launch-runner.test.ts`

Expected: FAIL because the adapter still uses standard RPC submission.

- [ ] **Step 3: Inject services and replace submission calls**

Construct `JupiterMarketPriceService`, acceleration policy, and `JitoClient` in `src/server/index.ts`. Pass the accelerated sender into `MeteoraOnchainClient`; keep immediate simulation for every phase and journal each returned signature.

- [ ] **Step 4: Verify GREEN**

Run: `npm test -- src/server/meteora-adapter.test.ts src/server/launch-runner.test.ts`

Expected: adapter and recovery tests pass.

### Task 6: One-action mainnet interface

**Files:**
- Modify: `DESIGN_SYSTEM.md`
- Modify: `src/client/api.ts`
- Modify: `src/client/App.tsx`
- Modify: `src/client/App.test.tsx`
- Modify: `src/client/components/LaunchManifest.tsx`
- Modify: `src/client/styles.css`

- [ ] **Step 1: Amend the design contract**

Change the state model to idle, launching, resumable error, and complete. Define one `Launch now` action, captured-price receipt rows, and the persistent mainnet/0.5-SOL-ceiling warning.

- [ ] **Step 2: Write failing UI tests**

Assert no price, FDV, or network control is rendered; CA alone enables the action when configuration is ready; `Launch now` calls `instantLaunch`; loading copy communicates capture/simulation/submission; and the captured/rounded prices render on completion.

- [ ] **Step 3: Verify RED**

Run: `npm test -- src/client/App.test.tsx`

Expected: FAIL against the current two-action UI.

- [ ] **Step 4: Implement the smallest coherent UI change**

Hardcode mainnet in the API boundary, remove `initialPriceSol` and network from `LaunchInput`, replace preview/launch state with one instant response, and preserve existing range/fee/bin-step controls. Keep 44px controls, visible keyboard focus, compact density, and no new visual decoration.

- [ ] **Step 5: Verify GREEN**

Run: `npm test -- src/client/App.test.tsx`

Expected: all UI tests pass.

### Task 7: Mainnet environment and operator documentation

**Files:**
- Modify: `.env.example`
- Modify: `.env` without printing or changing `INSTADLMM_PRIVATE_KEY`
- Modify: `README.md`
- Modify: `src/server/index.ts`

- [ ] **Step 1: Add configuration validation tests at the policy boundary**

Require mainnet enabled, a non-public dedicated mainnet RPC URL, Jupiter key, normal budget `0.1`, maximum `0.5`, and HTTPS Jito URL. Errors must name only missing variable names, never values.

- [ ] **Step 2: Update configuration safely**

Set `INSTADLMM_ENABLE_MAINNET=true`, add empty RPC/Jupiter placeholders, Jito URL, and the two acceleration limits. Preserve the current private-key line byte-for-byte and keep `.env` mode `0600`.

- [ ] **Step 3: Update README**

Document the single-click flow, price-source limitation, captured-bin drift behavior, per-transaction acceleration ceiling, private RPC requirement, Jito non-guarantee, deterministic pool uniqueness, and resumable phases.

- [ ] **Step 4: Verify startup errors**

Run production startup once with deliberately missing non-secret configuration and assert the error is actionable and contains no secret material. Then run with test configuration and assert binding remains `127.0.0.1:7580`.

### Task 8: Full verification and Luna review

**Files:**
- Review all changed files
- Store screenshots under `output/playwright/`

- [ ] **Step 1: Run automated gates**

Run:

```bash
npm test
npm run typecheck
npm run build
```

Expected: zero test failures, zero type errors, and build exit code 0.

- [ ] **Step 2: Run the local production server**

Use non-secret test configuration, bind to `127.0.0.1:7580`, request `/api/session`, and verify local host/origin/session protections remain active. Do not submit a mainnet transaction during automated QA.

- [ ] **Step 3: Browser QA**

Use Playwright CLI at 320, 375, 414, 768, and 1440 widths. Inspect idle, launching, configuration-error, and result states; require no horizontal overflow or console errors and save screenshots in `output/playwright/`.

- [ ] **Step 4: One Luna review pass**

Ask the already-created Luna agent to inspect the final diff/files for transaction correctness, key isolation, unsafe retry behavior, and unmet design requirements. Independently reproduce or reject every finding before editing.

- [ ] **Step 5: Final fresh verification**

After review fixes, rerun the full tests, typecheck, build, and relevant browser smoke. Report that mainnet transaction execution remains unverified until the operator supplies a funded wallet, dedicated RPC, Jupiter key, and intentionally launches a real pool.
