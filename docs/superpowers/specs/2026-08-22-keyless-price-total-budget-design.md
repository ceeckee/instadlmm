# Keyless price and total acceleration budget design

## Outcome

`npm start` must bind to `127.0.0.1:7580` when the dedicated mainnet RPC, Jito URL, and wallet are configured even if `JUPITER_API_KEY` is blank. One instant launch may reserve at most 0.3 SOL total for priority fees plus Jito tips across pool creation, position creation, and every liquidity transaction.

## Price source

Keep Jupiter Price API V3 as the only price source. When `JUPITER_API_KEY` is present, call `https://api.jup.ag/price/v3` with `x-api-key`. When it is absent, call the keyless `https://lite-api.jup.ag/price/v3` endpoint and omit the header. Both paths retain the same three-second timeout, response validation, block IDs, and `PRICE_UNAVAILABLE` failure; there is no guessed price fallback.

## Budget semantics

Replace the per-transaction 0.1/0.5 configuration with `INSTADLMM_TOTAL_ACCELERATION_SOL=0.3`. This ceiling covers only priority fees and Jito tips, not Solana base fees, account rent, Meteora account creation costs, or deposited liquidity.

Create one budget context per journaled launch. Before any simulated transaction bytes are submitted, atomically reserve that transaction's planned priority fee plus Jito tip in the launch journal. The next transaction receives only the remaining budget as its maximum. Reservations are conservative and are not refunded after a submission attempt, because the transaction may have landed or consumed fees even when acknowledgement is unclear. Resumed launches restore the reserved total from the journal.

If the live fee plan exceeds the remaining launch budget, fail with `ACCELERATION_LIMIT_EXCEEDED` before submission. This guarantees that the launcher never intentionally submits acceleration instructions whose cumulative reserved cost exceeds 0.3 SOL for one launch.

## Interface and configuration

The action note reads `0.3 SOL total acceleration budget`. `JUPITER_API_KEY` remains optional for operators who want the keyed Jupiter endpoint. The old normal/max acceleration variables are removed from active configuration and documentation so they cannot imply a per-transaction allowance.

## Verification

Regression tests must prove blank Jupiter configuration starts, the Lite request has no API-key header, the keyed path retains its header, reservations reduce the next transaction's maximum, the journal persists reservations across resume, and the cumulative reserved amount cannot exceed 0.3 SOL. Run the full tests, typecheck, production build, startup smoke with the actual `.env`, and relevant browser smoke.
