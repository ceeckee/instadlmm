# Keyless Price and Total Budget Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Remove the Jupiter-key startup blocker and cap one complete launch at 0.3 SOL of cumulative priority fees plus Jito tips.

**Architecture:** Keep the existing Jupiter V3 parser but select the keyed or Lite base URL from optional configuration. Thread a launch-scoped, journal-backed reservation context through `runLaunch`, the Meteora adapter, and the accelerated transaction sender so every new fee plan is bounded by the remaining total.

**Tech Stack:** TypeScript, Fastify, Solana web3.js, Meteora DLMM SDK, Decimal.js, Vitest.

**Repository note:** This directory is not a Git repository, so commit steps are intentionally omitted.

---

### Task 1: Optional Jupiter key

**Files:** `src/server/mainnet-config.test.ts`, `src/server/mainnet-config.ts`, `src/server/market-price.test.ts`, `src/server/market-price.ts`, `src/server/index.ts`

- [ ] Add a failing config test requiring `jupiterApiKey` to be `undefined` when blank and `totalAccelerationBudgetLamports` to equal `300_000_000`.
- [ ] Add failing request tests requiring `https://lite-api.jup.ag/price/v3` with no `x-api-key` header when blank, and the keyed URL/header when present.
- [ ] Run `npm test -- src/server/mainnet-config.test.ts src/server/market-price.test.ts` and confirm the expected failures.
- [ ] Make `JUPITER_API_KEY` optional, select the two Jupiter URLs, and construct the price service with the optional value.
- [ ] Rerun the focused tests and require zero failures.

### Task 2: Journal-backed launch total

**Files:** `src/server/launch-journal.ts`, `src/server/launch-journal.test.ts`, `src/server/launch-runner.ts`, `src/server/launch-runner.test.ts`

- [ ] Add failing tests for `accelerationReservedLamports`, same-phase reservation persistence, remaining-budget reduction, resume restoration, and rejection above the remaining amount.
- [ ] Run the focused tests and confirm they fail because no launch budget context exists.
- [ ] Add `LaunchAccelerationBudget` with `remainingLamports()` and `reserveLamports()`. Build it in `runLaunch` from the journal record and pass it to every mainnet phase.
- [ ] Persist the increment before submission and never refund a reservation after a submission attempt.
- [ ] Rerun the focused tests and require zero failures.

### Task 3: Enforce remaining budget at submission

**Files:** `src/server/acceleration.test.ts`, `src/server/acceleration.ts`, `src/server/transactions.test.ts`, `src/server/transactions.ts`, `src/server/meteora-adapter.test.ts`, `src/server/meteora-adapter.ts`, `src/server/index.ts`

- [ ] Add failing tests proving the fee selector receives the remaining budget and reservation happens after final simulation but before Jito submission for direct and bundle routes.
- [ ] Run the focused tests and confirm the expected failures.
- [ ] Extend the accelerated sender dependency with `remainingAccelerationLamports` and `reserveAcceleration`; use remaining as the transaction maximum and reserve exactly `plan.totalAccelerationLamports` before the network call.
- [ ] Thread the budget context through pool, position, and every liquidity submission.
- [ ] Rerun all focused server tests and require zero failures.

### Task 4: Configuration and operator copy

**Files:** `.env`, `.env.example`, `README.md`, `src/client/App.test.tsx`, `src/client/App.tsx`

- [ ] Add a failing UI test for `0.3 SOL total acceleration budget` and removal of per-transaction wording.
- [ ] Set `INSTADLMM_TOTAL_ACCELERATION_SOL=0.3`, remove the active normal/max variables, keep `JUPITER_API_KEY` optional, and preserve the private-key line without printing it.
- [ ] Explain that the 0.3 ceiling excludes rent, base fees, account creation, and liquidity.
- [ ] Run the UI test and require zero failures.

### Task 5: Final verification

- [ ] Run `npm test`, `npm run typecheck`, and `npm run build` with zero failures.
- [ ] Run `npm start` using the actual `.env`; require `127.0.0.1:7580` without a Jupiter key and do not submit a transaction.
- [ ] Check `/api/session`, browser console, action copy, and horizontal overflow at the required widths.
- [ ] Stop the server and confirm no listener remains on port 7580.
