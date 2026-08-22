# Actual Launch Cost Accounting Design

## Outcome

Show the operator the confirmed total SOL paid to launch each locally journaled position and whether the launch created its deterministic Meteora pool or reused an existing compatible pool.

## Accounting definition

`Total launch cost` is the local wallet's net SOL decrease across the unique confirmed transactions belonging to the launch:

- pool creation, when applicable;
- position creation;
- every liquidity-deposit transaction;
- transaction fees, account rent, priority fees, and Jito tips included in those transactions.

The value is calculated from the wallet entry in each transaction's confirmed `preBalances` and `postBalances`. Token value is not converted to SOL and unrelated wallet activity is excluded. Duplicate signatures are counted once.

Direct Jito submissions keep the main transaction signature. Oversized atomic bundles also persist the separately signed tip-transaction signature, so the total includes that tip and its transaction fee without wallet-history discovery calls.

## Pool source

New launches persist `poolAction: "created" | "reused"` at the existing-pool decision. Historical records are projected as `created` when they contain a pool-creation signature and `reused` when they do not.

## RPC and persistence contract

Cost accounting uses one batched `getParsedTransactions` request for all cost-bearing launch signatures. A complete result is persisted in the existing mode-`0600` local launch journal and every later page refresh reads it locally without another transaction-history request.

If one or more transactions are temporarily unavailable, the journal persists an incomplete result and a retry timestamp. Position refresh may retry only after a five-minute cooldown. The UI must show `Cost incomplete` and the missing transaction count rather than presenting a partial number as exact.

## Interface

The existing technical-minimal position rail remains the single secondary workspace. Its launch facts add:

- `Total launch cost` with the confirmed SOL value, or a calculating/incomplete state;
- `Pool source` with `Created by this launch` or `Existing pool reused`.

The completed on-chain manifest shows the same facts immediately after launch. No new dashboard, modal, or decorative status card is added.

## Failure and safety behavior

- Accounting is read-only and never submits a transaction.
- Missing metadata, a missing wallet account, or RPC failure cannot block position listing or launch completion.
- No transaction bytes, private-key bytes, RPC credentials, or secret values are added to the journal or API response.
- Values use integer lamports internally and are formatted to SOL only at the API boundary.

## Verification

- Unit-test created/reused journaling and historical inference.
- Unit-test exact wallet deltas, deduplication, batching, missing metadata, and cooldown caching.
- Unit-test position and launch-manifest projections.
- Run the complete test suite, typecheck, production build, and browser QA at 320/375/414/768/1440 with console and overflow checks.
