# Launch Cost Preflight Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a live, read-only DLMM fresh-pool cost estimate to the launch page and prevent fractional live Jito tips from breaking transaction acceleration.

**Architecture:** A focused server cost module owns integer cost aggregation and formatting. `MeteoraOnchainClient` collects current RPC rent, SDK-derived account counts, and current base fees; Fastify composes the same inspection/price/plan path used by instant launch. The React client renders one compact ledger and invalidates it whenever launch inputs change.

**Tech Stack:** TypeScript, Fastify, React, Meteora DLMM SDK 1.9.14, Solana web3.js, Vitest, Testing Library.

---

### Task 1: Pure launch-cost model

**Files:**
- Create: `src/server/launch-cost.ts`
- Create: `src/server/launch-cost.test.ts`

- [ ] Write failing tests for fresh-pool integer aggregation, safe-wallet shortfall, optional bitmap rent, and existing-pool output.
- [ ] Run `npx vitest run src/server/launch-cost.test.ts` and confirm the module is missing.
- [ ] Implement typed lamport aggregation, SOL formatting, and fresh/existing discriminated response types.
- [ ] Re-run the focused test and confirm all launch-cost tests pass.

### Task 2: Meteora/RPC quote collection

**Files:**
- Modify: `src/server/meteora-adapter.ts`
- Modify: `src/server/meteora-adapter.test.ts`

- [ ] Write failing tests for exposed cost-estimate behavior and deterministic fresh-pool sizing helpers.
- [ ] Run the focused adapter tests and confirm the new assertions fail.
- [ ] Add `estimateLaunchCost`: check the deterministic pool address, query current account rents, use Meteora helpers for position/bin-array/bitmap sizing, quote the built pool message fee, and return integer inputs to the pure model.
- [ ] Re-run adapter and launch-cost tests.

### Task 3: Read-only API endpoint

**Files:**
- Modify: `src/server/app.ts`
- Modify: `src/server/app.test.ts`
- Modify: `src/client/api.ts`

- [ ] Write failing API tests proving `/api/cost-estimate` uses mainnet inspection + market price, returns a fresh-pool ledger, rejects invalid presets, and never creates a journal or calls launch submission.
- [ ] Run the focused app tests and confirm failure.
- [ ] Add the strict endpoint, dependency types, response types, and client method.
- [ ] Re-run app tests.

### Task 4: Cost ledger UI

**Files:**
- Create: `src/client/components/LaunchCost.tsx`
- Modify: `src/client/App.tsx`
- Modify: `src/client/styles.css`
- Modify: `src/client/App.test.tsx`

- [ ] Write failing component tests for calculate, cost rows, shortfall warning, existing-pool message, and stale invalidation after a preset change.
- [ ] Run the focused UI test and confirm failure.
- [ ] Add the secondary calculate action and compact right-side ledger without restructuring the launch workspace.
- [ ] Re-run the focused UI test.

### Task 5: Fractional live Jito tip regression

**Files:**
- Modify: `src/server/acceleration.ts`
- Modify: `src/server/acceleration.test.ts`

- [ ] Write a failing test showing a live decimal tip such as `0.0000589435 SOL` is rounded up to `58,944` lamports.
- [ ] Run the focused acceleration test and confirm the precision error.
- [ ] Add a dedicated ceil converter for live network quotes while retaining strict whole-lamport validation for configured budgets.
- [ ] Re-run the focused acceleration test.

### Task 6: Verification

**Files:**
- Modify only if a test exposes a scoped defect.

- [ ] Run `npm test` and require zero failures.
- [ ] Run `npm run typecheck` and require exit code 0.
- [ ] Run `npm run build` and require exit code 0.
- [ ] Start the built app on `127.0.0.1:7580`, calculate a cost for a mint without submitting a launch, and confirm no server error.
- [ ] Inspect the implemented view at 320, 375, 414, 768, and 1440 pixels; confirm no horizontal overflow, clipped controls, or browser console errors.
- [ ] Re-read the design spec and confirm every stated boundary and cost label is represented.
