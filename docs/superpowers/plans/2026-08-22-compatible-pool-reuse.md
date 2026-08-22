# Compatible Pool Reuse and 0.1 SOL Cap Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Enforce a 0.1 SOL cumulative acceleration ceiling and safely add a new one-sided position when the exact immutable Meteora pool configuration already exists.

**Architecture:** The on-chain adapter exposes one compatibility gate used by the runner, instant-launch conflict path, and estimator. The runner remains journal-driven and skips only pool creation; existing-pool costs use Meteora's live position quote and the shared integer cost model. Configuration and UI expose the same 0.1 SOL ceiling.

**Tech Stack:** TypeScript, Fastify, React, Meteora DLMM SDK 1.9.14, Solana web3.js, Vitest, Testing Library, Playwright CLI.

---

### Task 1: Enforce the 0.1 SOL launch ceiling

**Files:**
- Modify: `src/server/mainnet-config.test.ts`
- Modify: `src/server/mainnet-config.ts`
- Modify: `src/server/launch-runner.test.ts`
- Modify: `src/server/launch-runner.ts`
- Modify: `.env`
- Modify: `.env.example`
- Modify: `README.md`

- [ ] Write failing tests requiring a 100,000,000-lamport default/maximum and a budget error that says 0.1 SOL.
- [ ] Run focused tests and confirm the old 0.3 behavior fails them.
- [ ] Change the default, hard ceiling, active non-secret budget line, example, README, and error text to 0.1.
- [ ] Re-run focused tests and confirm they pass.

### Task 2: Reuse only compatible existing pools

**Files:**
- Modify: `src/server/launch-runner.test.ts`
- Modify: `src/server/launch-runner.ts`
- Modify: `src/server/meteora-adapter.test.ts`
- Modify: `src/server/meteora-adapter.ts`

- [ ] Write failing runner tests proving a compatible existing pool skips `createPool`, calls the compatibility gate, and continues through position/deposit; an incompatible pool must stop first.
- [ ] Run focused tests and confirm the current `POOL_ALREADY_EXISTS` behavior fails.
- [ ] Add `assertPoolCompatible(plan, poolAddress)` to the launch-client contract and Meteora adapter, with a stable 409 conflict error from the existing immutable checks.
- [ ] Replace the runner's blanket existing-pool rejection with compatibility verification and pool-creation skip.
- [ ] Re-run runner and adapter tests.

### Task 3: Permit a smaller new launch in a compatible pool

**Files:**
- Modify: `src/server/app.test.ts`
- Modify: `src/server/app.ts`

- [ ] Write a failing API test where an older failed launch has a different amount, the deterministic pool is compatible, and `/api/instant-launch` starts a new journal/position instead of returning `RESUMABLE_LAUNCH_CONFLICT`.
- [ ] Retain the existing test proving identical inputs resume at the captured price, and add a test proving incompatible fee/bin settings still fail.
- [ ] Run focused API tests and confirm the changed-amount case fails.
- [ ] Build the current live-price plan on a resumable mismatch, require pool existence and compatibility, then execute it as a new launch.
- [ ] Re-run API tests.

### Task 4: Estimate add-liquidity cost for a compatible pool

**Files:**
- Modify: `src/server/launch-cost.test.ts`
- Modify: `src/server/launch-cost.ts`
- Modify: `src/server/meteora-adapter.ts`
- Modify: `src/client/api.ts`

- [ ] Write failing cost-model tests for an existing compatible pool with zero pool/oracle/reserve/WSOL rent and position/bin-array/base-fee totals.
- [ ] Run focused cost tests and confirm the existing message-only result fails.
- [ ] Add an `existing-compatible` estimate mode using the shared integer aggregator.
- [ ] In the adapter, hydrate and verify the pool, call Meteora `quoteCreatePosition`, convert quote values to lamports, and calculate current base fees for position plus liquidity transactions.
- [ ] Re-run cost and adapter tests.

### Task 5: Render reuse cost and 0.1 SOL labels

**Files:**
- Modify: `src/client/App.test.tsx`
- Modify: `src/client/App.tsx`
- Modify: `src/client/components/LaunchCost.tsx`

- [ ] Write failing UI tests for `0.1 SOL total acceleration budget`, `REUSE POOL`, add-liquidity setup total, and absence of pool/oracle cost rows in reuse mode.
- [ ] Run the focused UI tests and confirm old labels/state fail.
- [ ] Update the action note, typed response, and cost component with the reuse mode while preserving the existing layout.
- [ ] Re-run the focused UI tests.

### Task 6: Verify without submission

**Files:**
- Modify only when a scoped verification failure identifies a defect.

- [ ] Run `npm test`, `npm run typecheck`, and `npm run build` with zero failures.
- [ ] Restart the built app on `127.0.0.1:7580` and confirm the configured public session reports mainnet enabled.
- [ ] Call the read-only cost endpoint for the already-created pool and confirm it returns reuse costs with a 0.1 SOL allowance.
- [ ] Probe the on-chain compatibility gate directly for the existing pool; do not call launch submission.
- [ ] Browser-check the reuse ledger at 320, 375, 414, 768, and 1440 pixels with no horizontal overflow or console errors.
