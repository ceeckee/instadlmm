# Launch Cost Preflight Design

## Outcome

Before a mainnet launch, the operator can calculate the SOL required to create a brand-new Meteora DLMM pool for the entered token and selected range, fee, and bin step. The page clearly separates non-refundable setup cost, refundable temporary working balance, the configured acceleration ceiling, wallet balance, and shortfall.

## Product boundary

- The estimate is read-only. It must never sign, send, create a journal, or mutate a launch.
- It uses the same live Jupiter price, mint inspection, and launch-plan builder as `Launch now` so the bin range cannot drift between the estimate and the launch inputs.
- It is specifically a fresh-pool estimate. If the deterministic customizable pool already exists, the response says so and does not present a fresh-pool total as applicable.
- The estimate is denominated in SOL and lamports. It does not value the user's token deposit or claim that the acceleration ceiling will be spent.

## Cost model

For a fresh pool, the server calculates:

1. Pool account rent from the RPC for Meteora's pool account size.
2. Oracle account rent from the RPC for Meteora's customizable-pool oracle allocation.
3. Two reserve token-account rents from the RPC.
4. The extended position account rent with Meteora's `getPositionRentExemption` helper for the selected bin count.
5. Required bin-array count with Meteora's `getBinArraysRequiredByPositionRange2` helper, multiplied by live RPC rent for Meteora's bin-array size.
6. Bitmap-extension rent when the selected range overflows the default bitmap.
7. Base signature fees using the freshly built pool transaction's current fee quote and the SDK-derived transaction count.
8. One temporary wrapped-SOL token account as refundable working balance when the wallet does not already have that account.

`Estimated setup cost` is the non-refundable account rent plus base transaction fees. `Minimum wallet needed` adds refundable working balance. `Safe wallet target` additionally adds the configured total acceleration ceiling. `Shortfall` compares the wallet's SOL balance with the safe target. Acceleration is labelled a maximum allowance, not expected spend.

## Interface

The existing graphite/amber launch workspace remains unchanged structurally. A secondary `Calculate cost` action sits beside the primary launch action. The right-side empty state becomes a compact cost ledger after calculation:

- Primary number: estimated setup cost.
- Status: fresh pool or existing pool.
- Rows: pool + oracle, reserves, position, bin arrays, bitmap if applicable, base transaction fees.
- Separate rows: refundable working balance, max acceleration allowance, safe wallet target, wallet balance, shortfall.
- Captured market price and transaction/bin-array counts are shown as provenance.

Changing token, range, fee, bin step, or amount marks the estimate stale and removes it. Cost-estimate errors are shown without affecting the launch journal.

## Reliability

- Validate the request with the same strict schema as instant launch.
- Use integers for every lamport calculation; format SOL only at the API/UI boundary.
- Round live Jito decimal tips up to the next lamport, while keeping environment budget values strict to whole-lamport precision.
- Unit-test aggregation, existing-pool behavior, API validation, UI rendering/staleness, and fractional-lamport Jito rounding.
- Verify with tests, typecheck, production build, and browser checks at 320, 375, 414, 768, and 1440 pixels without submitting a mainnet transaction.
