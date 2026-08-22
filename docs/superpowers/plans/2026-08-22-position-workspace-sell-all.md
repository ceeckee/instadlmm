# Persistent Position Workspace and Safe Sell All Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Restore the local wallet's supported Meteora positions after refresh and provide a resumable selected-position withdrawal and Jupiter sale workflow inside the reference-led launch console.

**Architecture:** Extend the existing `MeteoraOnchainClient` with a narrowly typed position/exit boundary, keep exit orchestration in a separate state machine and atomic 0600 journal, and keep Jupiter order/execute behind its own validated client. The Fastify API exposes only redacted projections; React hydrates positions on bootstrap and renders one launch form plus a selected-position rail and explicit exit review. All mutation tests inject fakes, so verification cannot reach a mainnet submit boundary.

**Tech Stack:** TypeScript 6, React 19, Fastify 5, Vitest, `@meteora-ag/dlmm` 1.9.14, `@solana/web3.js` 1.98, SPL Token, Jupiter Swap API V2.

**Repository note:** `/Users/petriky/Documents/instadlmm` is not a Git repository. The normal per-task commit steps are replaced by test/build checkpoints; no unrelated files may be moved, reset, or deleted.

---

## File map

- Create `src/server/position-types.ts`: UI-safe live position and exit-preview contracts.
- Create `src/server/exit-journal.ts` and `src/server/exit-journal.test.ts`: atomic resumable exit persistence and legal transitions.
- Create `src/server/jupiter-swap.ts` and `src/server/jupiter-swap.test.ts`: `/order` validation, v0 signing, and `/execute` result handling.
- Create `src/server/exit-runner.ts` and `src/server/exit-runner.test.ts`: selected-position withdrawal, balance-delta sale, no-route, and retry orchestration.
- Modify `src/server/launch-journal.ts` and `.test.ts`: safe newest-first launch summaries for position enrichment.
- Modify `src/server/meteora-adapter.ts` and `.test.ts`: live position enumeration, preview validation, ordinary preflighted withdrawal, empty-position close, ATA balances, and final reconciliation.
- Modify `src/server/app.ts`, `src/server/app.test.ts`, and `src/server/index.ts`: dependency wiring and safe position/exit endpoints.
- Modify `src/client/api.ts`: position, preview, exit, and retry types/methods.
- Create `src/client/components/PositionRail.tsx`: persistent selection, summaries, progress, review, and no-route retry UI.
- Modify `src/client/App.tsx`, `src/client/App.test.tsx`, `src/client/components/LaunchCost.tsx`, `src/client/styles.css`, and `DESIGN_SYSTEM.md`: reference-led layout and integrated position lifecycle.
- Modify `.env.example` and `README.md`: optional Jupiter key and Sell all/no-route behavior without changing the active private key.

### Task 1: Atomic exit journal

**Files:**
- Create: `src/server/exit-journal.ts`
- Create: `src/server/exit-journal.test.ts`

- [ ] **Step 1: Write failing journal tests**

Cover stable position-scoped creation, legal phase transitions, duplicate `createOrRead`, exact signed-order persistence, secret redaction, newest active exit lookup, and rejection of illegal backwards transitions. Use a temporary directory and assert the on-disk file mode is `0600`.

```ts
const created = await journal.createOrRead({
  positionPublicKey: position,
  poolAddress: pool,
  tokenMint: mint,
  walletPublicKey: wallet,
  preBalanceRaw: "10"
});
await journal.transition(created.id, "withdrawing", { withdrawalSignatures: [] });
await expect(journal.transition(created.id, "complete")).rejects.toThrow(/transition/i);
```

- [ ] **Step 2: Run the focused test and confirm RED**

Run: `npm test -- src/server/exit-journal.test.ts`

Expected: FAIL because `./exit-journal.js` does not exist.

- [ ] **Step 3: Implement the journal**

Define `ExitPhase` exactly as `planned | withdrawing | withdrawn | swap-prepared | swap-executing | complete | withdrawn-awaiting-route | failed`. Persist an `ExitJournalRecord` with addresses, raw pre/post/sell balances, confirmed withdrawal signatures, the exact Jupiter request/order fields, result signature/output, timestamps, resume phase, and redacted last error. Use SHA-256 of wallet/pool/position plus a nonce for IDs, atomic temp-write/rename, root mode `0700`, file mode `0600`, and explicit allowed transitions.

- [ ] **Step 4: Run the focused test and confirm GREEN**

Run: `npm test -- src/server/exit-journal.test.ts`

Expected: all exit-journal tests pass.

### Task 2: Live position projection and safe launch enrichment

**Files:**
- Create: `src/server/position-types.ts`
- Modify: `src/server/launch-journal.ts`
- Modify: `src/server/launch-journal.test.ts`
- Modify: `src/server/meteora-adapter.ts`
- Modify: `src/server/meteora-adapter.test.ts`

- [ ] **Step 1: Write failing projection tests**

Test that launch journals list newest-first without secrets and that the Meteora adapter returns only wallet-owned token-X/WSOL positions. Include a matching journal, an orphan on-chain position, a wrong-owner position, and a wrong-pair position. Assert amounts and fees are decimal strings and the selected token mint/pool/position addresses are preserved.

```ts
expect(await journal.list()).toEqual([
  expect.objectContaining({ id: newerId }),
  expect.objectContaining({ id: olderId })
]);
expect(await client.listPositions(wallet.publicKey)).toEqual([
  expect.objectContaining({ positionPublicKey: position, tokenMint: mint })
]);
```

- [ ] **Step 2: Run focused tests and confirm RED**

Run: `npm test -- src/server/launch-journal.test.ts src/server/meteora-adapter.test.ts`

Expected: FAIL because `list()` and `listPositions()` are missing.

- [ ] **Step 3: Implement safe types and discovery**

Add `PositionProjection`, `PositionAmounts`, `PositionFeeProjection`, and `PositionExitPreview` with string raw/UI amounts and explicit status fields. Add `LaunchJournal.list()` with filename filtering and newest-first sorting. In `MeteoraOnchainClient.listPositions(wallet)`, call `getAllLbPairPositionsByUser`, revalidate owner and pool account program ownership, filter token Y to `NATIVE_MINT`, and project active/lower/upper bins plus total X/Y and fee X/Y. Do not return SDK accounts or key material.

- [ ] **Step 4: Implement read-only exit preview**

Add `previewExit(positionPublicKey, wallet)` that re-resolves the position and pool, checks owner, pool token ordering, program ownership, fee owner, and lock release point, snapshots the canonical token ATA balance, builds removal/close transactions without signing, simulates them only, and returns transaction count plus summed fee estimates. Empty positions must use `closePositionIfEmpty`.

- [ ] **Step 5: Run focused tests and confirm GREEN**

Run: `npm test -- src/server/launch-journal.test.ts src/server/meteora-adapter.test.ts`

Expected: all focused tests pass and no sender fake is called by discovery/preview.

### Task 3: Jupiter managed swap boundary

**Files:**
- Create: `src/server/jupiter-swap.ts`
- Create: `src/server/jupiter-swap.test.ts`

- [ ] **Step 1: Write failing Jupiter client tests**

Test query construction with no manual slippage, optional `x-api-key`, strict response mint/amount/taker validation, base64 v0 signing, exact signed bytes passed to execute, `Success`, `Failed`, no-route order responses, and transport ambiguity. Inspect request URLs/bodies without contacting Jupiter.

```ts
const order = await client.order({ inputMint: mint, outputMint: NATIVE_MINT.toBase58(), amountRaw: "123", taker: wallet.publicKey.toBase58() });
expect(fetcher.mock.calls[0][0]).not.toContain("slippageBps");
expect(order.inputAmountRaw).toBe("123");
```

- [ ] **Step 2: Run the focused test and confirm RED**

Run: `npm test -- src/server/jupiter-swap.test.ts`

Expected: FAIL because `./jupiter-swap.js` does not exist.

- [ ] **Step 3: Implement `JupiterSwapClient`**

Use `GET https://api.jup.ag/swap/v2/order` with input mint, native SOL output, amount, and taker only. Validate all response addresses and numeric strings, require a transaction and request ID for an executable order, deserialize `VersionedTransaction`, verify the required wallet signer appears in the message, sign with the local `Keypair`, and return the exact signed base64 plus safe quote fields. `execute()` posts the exact bytes/request ID/optional block height and maps the response into `success`, `failed`, or `ambiguous` without generating another order.

- [ ] **Step 4: Run the focused test and confirm GREEN**

Run: `npm test -- src/server/jupiter-swap.test.ts`

Expected: all Jupiter boundary tests pass.

### Task 4: Resumable selected-position exit runner

**Files:**
- Create: `src/server/exit-runner.ts`
- Create: `src/server/exit-runner.test.ts`
- Modify: `src/server/meteora-adapter.ts`
- Modify: `src/server/meteora-adapter.test.ts`

- [ ] **Step 1: Write failing runner tests**

Cover: sequential multi-transaction removal; empty-position close; preservation of the pre-existing balance by selling only `post - pre`; zero delta; no Jupiter route -> `withdrawn-awaiting-route`; exact order retry after ambiguous execute; expired order -> re-read balance then reorder; position already absent on resume; and concurrent duplicate calls returning the same active journal.

```ts
expect(jupiter.order).toHaveBeenCalledWith(expect.objectContaining({ amountRaw: "40" }));
expect(record).toMatchObject({ preBalanceRaw: "10", postBalanceRaw: "50", sellAmountRaw: "40" });
expect(meteora.withdrawPosition).toHaveBeenCalledTimes(1);
```

- [ ] **Step 2: Run the focused test and confirm RED**

Run: `npm test -- src/server/exit-runner.test.ts`

Expected: FAIL because the runner does not exist.

- [ ] **Step 3: Add ordinary withdrawal submission**

Implement adapter `withdrawPosition()` so it revalidates the selected position, generates 100-percent remove/claim/close transactions or an empty close, simulates and sends each sequentially through `sendAndConfirmLegacyTransaction`, records each confirmation through a callback, and never calls the launch accelerated sender. Add `tokenBalanceRaw()` and `positionExists()` reconciliation helpers.

- [ ] **Step 4: Implement the exit state machine**

`runExit()` creates/resumes by selected position, persists before/after balances, reconciles on-chain position absence after each ambiguous boundary, computes a non-negative delta, creates a post-withdraw Jupiter order, persists exact signed bytes before execute, and completes only from verified results. `retrySale()` is allowed only after withdrawal and can never invoke Meteora.

- [ ] **Step 5: Run the focused tests and confirm GREEN**

Run: `npm test -- src/server/exit-runner.test.ts src/server/meteora-adapter.test.ts`

Expected: all exit and adapter tests pass with ordered sender calls.

### Task 5: Safe Fastify endpoints and runtime wiring

**Files:**
- Modify: `src/server/app.ts`
- Modify: `src/server/app.test.ts`
- Modify: `src/server/index.ts`

- [ ] **Step 1: Write failing API tests**

Test `GET /api/positions`, read-only `POST /api/positions/:position/exit-preview`, confirmed `POST /api/positions/:position/exit`, `GET /api/exits/:id`, and `POST /api/exits/:id/retry-sale`. Assert session enforcement, strict address/body schemas, preview never submits, duplicate exit does not duplicate withdrawal, projections contain no signed transaction/private key, and missing Jupiter configuration affects sale readiness rather than startup/session/launch.

- [ ] **Step 2: Run API tests and confirm RED**

Run: `npm test -- src/server/app.test.ts`

Expected: new endpoint tests return 404 or fail dependency typing.

- [ ] **Step 3: Implement endpoints and projections**

Extend `AppDependencies` with a mainnet position/exit service. Use strict `PublicKey`-shaped route schemas and a preview confirmation token that binds wallet, position, pre-balance, and timestamp. GET routes and preview call no mutation methods. Exit responses use a redacted projection helper that omits signed Jupiter bytes and internal errors.

- [ ] **Step 4: Wire production dependencies**

Create `.local/exits`, instantiate `ExitJournal`, `JupiterSwapClient`, and `ExitRunner` in `index.ts`, and use the existing mainnet connection/wallet store. Keep `JUPITER_API_KEY` optional at startup. Do not read, print, or rewrite `INSTADLMM_PRIVATE_KEY`.

- [ ] **Step 5: Run API tests and confirm GREEN**

Run: `npm test -- src/server/app.test.ts`

Expected: all API tests pass and existing instant-launch/cost tests remain green.

### Task 6: Persistent position rail and reference-led launcher UI

**Files:**
- Modify: `src/client/api.ts`
- Create: `src/client/components/PositionRail.tsx`
- Modify: `src/client/App.tsx`
- Modify: `src/client/App.test.tsx`
- Modify: `src/client/components/LaunchCost.tsx`
- Modify: `src/client/styles.css`
- Modify: `DESIGN_SYSTEM.md`

- [ ] **Step 1: Write failing UI tests**

Test bootstrap calls `positions()`, a restored position is visible after render without launching, local selection does not override an absent on-chain position, successful launch refreshes/selects the new position, cost appears inline with expandable details, Sell all opens review, pre-existing wallet inventory preservation copy is shown, confirmation calls `exitPosition`, progress/no-route/retry states render, and refreshing alone calls no mutating API.

- [ ] **Step 2: Run UI tests and confirm RED**

Run: `npm test -- src/client/App.test.tsx`

Expected: FAIL because position API methods and rail controls do not exist.

- [ ] **Step 3: Extend the client API**

Add typed `positions`, `exitPreview`, `exitPosition`, `exitStatus`, and `retrySale` methods using the existing session header/error handling. Keep raw signed transaction fields absent from client types.

- [ ] **Step 4: Build the position rail behavior**

Render live list/selection, accessible full addresses, X/Y/fee/range facts, read errors without clearing prior data, exit review and explicit confirmation, phase progress, `Withdrawn and sold`, `Withdrawn; awaiting route`, and retry-sale. Remember only a selected address in local storage and intersect it with the latest on-chain results.

- [ ] **Step 5: Reshape the launcher and cost surface**

Apply the approved 70/30 desktop console, compact header, joined segments, token/amount presentation, inline cost summary with disclosure, full-width amber launch CTA, brick exit action, and mobile stacking. Preserve the real presets, 500 unsupported state, 0.1 SOL note, captured-price behavior, and current mainnet launch action.

- [ ] **Step 6: Run UI tests and confirm GREEN**

Run: `npm test -- src/client/App.test.tsx`

Expected: all UI tests pass with no act warnings or inaccessible controls.

### Task 7: Documentation and full verification

**Files:**
- Modify: `.env.example`
- Modify: `README.md`

- [ ] **Step 1: Update operator documentation**

Document port 7580, optional `JUPITER_API_KEY`, selected-position-only balance-delta behavior, ordinary withdrawal fees versus the launch-only 0.1 SOL acceleration cap, post-withdraw routing, no-route recovery, and the fact that UI refresh is read-only. Never copy the active `.env` or private key into docs or output.

- [ ] **Step 2: Run the complete automated gates**

Run: `npm test`

Expected: all Vitest files pass with zero failures.

Run: `npm run typecheck`

Expected: all three TypeScript projects exit 0.

Run: `npm run build`

Expected: Vite and server TypeScript builds exit 0.

- [ ] **Step 3: Verify the production server safely on port 7580**

Stop only the existing InstaDLMM process bound to 7580 after resolving its PID and command, start `npm start`, then verify `/api/session`, `/api/positions`, and static assets. Do not call `/api/instant-launch`, `/api/positions/:position/exit`, `/api/exits/:id/retry-sale`, Jupiter execute, or any other submission endpoint.

- [ ] **Step 4: Run browser QA**

Use the real local server and inspect 320, 375, 414, 768, and 1440px. Verify no horizontal overflow, keyboard-visible focus, readable addresses/status, launcher settings, inline cost disclosure, restored position rail, and disabled/preview-only destructive state. Capture screenshots and inspect browser console errors. No mainnet submission is authorized.

- [ ] **Step 5: Perform the requirement audit**

Re-read `docs/superpowers/specs/2026-08-22-position-workspace-sell-all-design.md`, map every section to source/tests/browser evidence, and report any gap as incomplete. Only mark the active goal complete if the launcher regression gates, persistence behavior, exit state machine, Jupiter boundary, responsive UI, and no-submit verification are all proven.
