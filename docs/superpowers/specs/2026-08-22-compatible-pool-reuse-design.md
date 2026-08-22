# Compatible Pool Reuse and 0.1 SOL Cap Design

## Outcome

The launcher may spend at most 0.1 SOL of cumulative priority fees plus Jito tips per launch. When the deterministic token/SOL customizable pool already exists with the requested immutable configuration, the launcher reuses it and creates a new one-sided position instead of failing or attempting another pool creation. The cost panel estimates either a fresh pool launch or a new position in the compatible existing pool.

## Existing-pool compatibility

Reuse requires an on-chain check of all immutable settings used by this tool:

- token X is the entered mint and token Y is wrapped SOL;
- bin step equals the selected bin step;
- swap-fee parameters resolve to the selected fee;
- function type is liquidity mining;
- collect-fee mode is input only.

The pool's active bin is mutable and is not a compatibility condition. The selected range and amount belong to the position, not the pool. An incompatible deterministic pool fails closed with a stable conflict error before position creation or deposit.

## Journal behavior

- Identical inputs for an incomplete launch resume the same journal, captured market price, and prepared position.
- If amount or range changes and the deterministic pool is compatible, the launcher captures a new price and starts a new journal and position. The previous journal and position remain untouched.
- If fee or bin step changes, compatibility verification rejects reuse because those values are immutable pool configuration.
- A compatible existing pool is recorded as `pool-created` without a pool-creation signature, then follows the normal position and chunked-deposit path.

## Cost behavior

Fresh-pool estimates remain unchanged except for the 0.1 SOL acceleration ceiling. For a compatible existing pool, the SDK's live `quoteCreatePosition` result supplies position, realloc, bitmap-extension, missing-bin-array, and transaction counts. The estimate excludes already-funded pool, oracle, and reserve accounts and excludes wrapped-SOL working rent because pool creation is skipped.

The existing-pool UI uses `REUSE POOL`, labels the total `Estimated add-liquidity setup`, and shows the same wallet, shortfall, transaction, price, and deterministic address details. The acceleration row says `up to 0.1 SOL` and remains a maximum allowance rather than expected spend.

## Safety and verification

- Change the configuration default, hard ceiling, active `.env`, `.env.example`, README, UI note, and error text from 0.3 to 0.1 SOL without reading or modifying the private-key value.
- Maintain integer lamport accounting persisted in each launch journal.
- Add red/green tests for configuration rejection above 0.1, runner pool reuse, incompatible pool rejection, changed-amount API behavior, exact-input resume, existing-pool cost aggregation, and UI rendering.
- Run the full tests, typecheck, production build, read-only mainnet compatibility/cost probes, and responsive browser QA. Do not submit a mainnet transaction during verification.
