# Actual Launch Cost Accounting Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Persist and display the confirmed total SOL outflow for each launch and whether its pool was created or reused, using no recurring RPC history calls after accounting succeeds.

**Architecture:** A focused `LaunchCostAccountingService` batches all uncached signature lookups through `getParsedTransactions`, derives wallet lamport deltas locally, and persists the result in the existing protected launch journal. The launch runner records the pool action at decision time; the position service performs a one-time historical backfill with a five-minute failure cooldown. API projections format integer lamports to SOL and the existing manifest/position rail render two compact facts.

**Tech Stack:** TypeScript, Solana `@solana/web3.js`, Fastify, React, Vitest, local JSON launch journal.

---

### Task 1: Persist pool source and accounting metadata

**Files:**
- Modify: `src/server/launch-journal.ts`
- Modify: `src/server/launch-journal.test.ts`
- Modify: `src/server/launch-runner.ts`
- Modify: `src/server/launch-runner.test.ts`

- [ ] **Step 1: Write failing journal and runner tests**

Add expectations that new-pool launches persist `poolAction: "created"`, compatible-pool launches persist `poolAction: "reused"`, and `recordAccounting()` preserves the manifest/phase while storing only validated accounting fields.

- [ ] **Step 2: Run the focused tests and verify RED**

Run: `npm test -- src/server/launch-journal.test.ts src/server/launch-runner.test.ts`

Expected: FAIL because `poolAction`, `launchCost`, and `recordAccounting()` do not exist.

- [ ] **Step 3: Add the minimal journal types and transitions**

Add:

```ts
export type PoolAction = "created" | "reused";

export interface LaunchCostAccounting {
  status: "complete" | "incomplete";
  totalLamports?: string;
  transactionCount: number;
  missingTransactionCount: number;
  calculatedAt: string;
  retryAfter?: string;
}
```

Extend `LaunchJournalRecord` with `poolAction?` and `launchCost?`. Add a journal method that reads the current record, preserves its identity/manifest/phase, atomically writes the accounting patch, and retains mode `0600`.

At the planned → pool-created transition, persist `poolAction: poolAlreadyExists ? "reused" : "created"`.

- [ ] **Step 4: Run focused tests and verify GREEN**

Run: `npm test -- src/server/launch-journal.test.ts src/server/launch-runner.test.ts`

Expected: both files pass.

### Task 2: Calculate exact launch outflow with one batched RPC lookup

**Files:**
- Create: `src/server/launch-cost-accounting.ts`
- Create: `src/server/launch-cost-accounting.test.ts`

- [ ] **Step 1: Write failing accounting tests**

Cover:

```ts
it("sums unique confirmed wallet balance deltas from one batch", ...)
it("infers historical created and reused pool actions", ...)
it("persists an incomplete result when transaction metadata is missing", ...)
it("does not call RPC again before the incomplete-result cooldown", ...)
it("returns a cached complete result without an RPC call", ...)
```

Use parsed transaction fixtures whose `message.accountKeys`, `meta.preBalances`, and `meta.postBalances` place the wallet at different indexes. Assert duplicate signatures are fetched and counted once.

- [ ] **Step 2: Run the new test and verify RED**

Run: `npm test -- src/server/launch-cost-accounting.test.ts`

Expected: FAIL because the module does not exist.

- [ ] **Step 3: Implement the accounting service**

Implement a reader boundary:

```ts
export interface LaunchTransactionReader {
  getParsedTransactions(
    signatures: string[],
    config: { commitment: "confirmed"; maxSupportedTransactionVersion: 0 }
  ): Promise<Array<ParsedTransactionWithMeta | null>>;
}
```

`hydrateMany(records, walletPublicKey)` must:

1. skip cached complete records and incomplete records whose `retryAfter` is still in the future;
2. collect and deduplicate pool, position, and liquidity signatures across eligible complete launches;
3. make one `getParsedTransactions` call;
4. locate the wallet key in each transaction and sum `BigInt(preBalances[index]) - BigInt(postBalances[index])` locally;
5. persist complete results only when every signature has usable metadata;
6. persist incomplete status and a five-minute retry timestamp otherwise;
7. catch RPC lookup failure and persist the same retryable incomplete state without blocking the caller.

The accelerated transaction sender must return every cost-bearing signature. Direct submissions return the main signature; oversized Jito bundles return both the main and separate tip-transaction signatures. Persist those signatures through successful and ambiguous-confirmation recovery paths so accounting never needs a broad wallet-history scan.

- [ ] **Step 4: Run the accounting tests and verify GREEN**

Run: `npm test -- src/server/launch-cost-accounting.test.ts`

Expected: all accounting tests pass with one reader call per uncached batch.

### Task 3: Backfill historical launches and enrich API projections

**Files:**
- Create: `src/server/position-service.test.ts`
- Modify: `src/server/position-service.ts`
- Modify: `src/server/position-types.ts`
- Modify: `src/server/app.ts`
- Modify: `src/server/index.ts`
- Modify: `src/client/api.ts`

- [ ] **Step 1: Write failing service/API tests**

Create a position-service test where an on-chain position maps to a complete historical launch without cached accounting. Assert `hydrateMany` is called once and the returned launch summary contains:

```ts
{
  poolAction: "created",
  launchCostStatus: "complete",
  totalLaunchCostLamports: "12345",
  totalLaunchCostSol: "0.000012345",
  missingLaunchTransactions: 0
}
```

Extend the instant-launch API test to require the freshly completed record to be hydrated before it is returned.

- [ ] **Step 2: Run focused tests and verify RED**

Run: `npm test -- src/server/position-service.test.ts src/server/app.test.ts`

Expected: FAIL because the accounting dependency and projection fields are absent.

- [ ] **Step 3: Wire the shared accounting service**

Construct one `LaunchCostAccountingService` in `src/server/index.ts` from the existing mainnet connection and launch journal. Inject it into both the app launch path and `PositionService`.

After `runLaunch` confirms completion, hydrate that launch once before returning `InstantLaunchResponse`. In `PositionService.list`, hydrate only the journal records mapped to currently returned positions, then project cached fields. Format lamports with `formatRawTokenAmount(BigInt(value), 9)`.

- [ ] **Step 4: Run focused tests and verify GREEN**

Run: `npm test -- src/server/position-service.test.ts src/server/app.test.ts`

Expected: both files pass and list/launch failures remain non-transactional.

### Task 4: Render the two launch facts without adding a competing surface

**Files:**
- Modify: `DESIGN_SYSTEM.md`
- Modify: `src/client/components/LaunchManifest.tsx`
- Modify: `src/client/components/PositionRail.tsx`
- Modify: `src/client/App.test.tsx`

- [ ] **Step 1: Write failing UI tests**

Add result and restored-position fixtures that assert these exact labels/states:

```txt
Total launch cost
0.000012345 SOL
Pool source
Created by this launch
Existing pool reused
Cost incomplete · 1 transaction unavailable
```

- [ ] **Step 2: Run the UI test and verify RED**

Run: `npm test -- src/client/App.test.tsx`

Expected: FAIL because the facts are not rendered.

- [ ] **Step 3: Amend the design contract and render minimal facts**

Document actual-cost and pool-source facts in `DESIGN_SYSTEM.md`. Add them to the existing manifest grid and position facts. Do not add a new card, modal, badge, polling loop, or manual refresh control.

- [ ] **Step 4: Run the UI test and verify GREEN**

Run: `npm test -- src/client/App.test.tsx`

Expected: all UI assertions pass.

### Task 5: Full verification, browser QA, commit, and private push

**Files:**
- Verify all modified files

- [ ] **Step 1: Run automated gates**

Run: `npm test && npm run typecheck && npm run build && git diff --check`

Expected: 0 failures, 0 type errors, successful Vite/server build, and no whitespace errors.

- [ ] **Step 2: Run local browser QA**

Open `http://127.0.0.1:7580`, restore the real position, and inspect 320/375/414/768/1440 widths. Confirm no console errors, no horizontal overflow, correct cost/source text, and unchanged Sell all behavior. Do not submit a transaction.

- [ ] **Step 3: Re-run the repository secret scan**

Confirm `.env`, `.local/`, wallet files, build outputs, and browser artifacts remain untracked and the committed/staged source contains no local secret values.

- [ ] **Step 4: Commit and push**

```bash
git add DESIGN_SYSTEM.md src docs/superpowers/plans/2026-08-22-actual-launch-cost-accounting.md
git commit -m "feat: show confirmed launch cost and pool source"
git push origin main
```

- [ ] **Step 5: Verify the private remote**

Require `gh repo view Qisatz/instadlmm --json isPrivate` to report `true` and `git ls-remote origin refs/heads/main` to equal local `HEAD`.
