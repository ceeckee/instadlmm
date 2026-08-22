# Persistent Position Workspace and Safe Sell All Design

## Outcome

InstaDLMM keeps the proven one-click mainnet launcher, but the page becomes a compact operator console that restores the local wallet's matching Meteora positions after refresh. From a selected position, the operator can explicitly withdraw all liquidity, collect fees and rewards, close the position, and then sell the token proceeds that the exit added to the wallet for native SOL through Jupiter.

Verification must never submit a real mainnet transaction. Mainnet launch behavior is preserved unless a test proves a deliberate change is required.

## Product boundary

- The dashboard source of truth is current Solana account state. Launch journals enrich positions with the captured launch settings and receipts; they do not decide whether a position exists.
- Position discovery is limited to positions owned by the configured local wallet in token-X / wrapped-SOL DLMM pools. The page does not become a general-purpose Meteora portfolio manager.
- `Sell all` applies to one selected position. It does not close other positions and it does not sell token inventory that was already in the wallet before the exit began.
- The sell amount is the positive change in the selected token's canonical associated-token-account balance after the position is withdrawn and claimed. This includes selected-token liquidity and selected-token fees returned by that exit.
- Native SOL returned by the position and position-account rent remains native SOL. Other LM reward-token mints remain in the wallet and are reported rather than silently swapped.
- A Sell all operation is explicitly reviewed and confirmed. Loading or refreshing the page is always read-only and can never resume submissions by itself.
- Jupiter configuration must not become an application startup requirement. If the swap service is unavailable or unconfigured, launching and withdrawing remain understandable and existing positions remain visible.

## Reference-led interface

The reference image is treated as a dark operator console, not as a literal template.

### Layout

- A 64-70px header contains the square `ID` mark and wordmark on the left, with a compact MAINNET badge and shortened local-wallet address on the right.
- Desktop uses an asymmetric workspace: the launch configuration occupies roughly 70 percent and a quiet position rail roughly 30 percent.
- The launch form is one precise bordered surface. Controls use 44-52px heights, compact labels, joined segmented choices, thin neutral borders, and amber only for selection and action.
- Token CA is first. Once inspected, it expands into a compact verified-token row with mint identity, wallet token balance, SOL balance, and decimals. Unsourced name, symbol, or artwork is never invented.
- Token amount includes an in-field `MAX` action. Ask range and fee remain segmented controls. Bin step remains the actual supported contract; 500 stays visible only as unsupported when required by the existing product contract.
- Launch cost becomes an inline summary immediately above the primary action. Its existing full breakdown moves behind a disclosure.
- The primary launch action spans the form width. Existing warnings about the 0.1 SOL launch-acceleration ceiling and captured-bin behavior remain visible but compact.

### Position rail

- With no position selected, the rail shows a restrained readiness checklist and launch status.
- With positions present, it shows a compact newest-first list. Each row includes selected-token mint, pool/position short addresses, live token and SOL amounts, unclaimed fees, range relative to the active bin, and a clear on-chain status.
- The last selected position may be remembered locally, but every render is hydrated from on-chain state. A remembered address cannot manufacture a position.
- A selected position expands into its operational summary and the destructive `Sell all` action. The action is brick/red, visually separate from amber launch actions.
- After launch completion, the new position is selected automatically. After refresh, the same on-chain position is restored if it still exists.

### Responsive behavior

- At 768px and below, the position rail becomes a full-width section below the launcher.
- At 320, 375, and 414px, segmented controls wrap without horizontal scrolling; cost and position facts use stacked rows; all interactive targets remain at least 44px.
- Address text truncates visually while preserving the full value in accessible names or titles.
- Status is conveyed by text as well as color. Focus order follows header, launcher, cost disclosure, position list, and exit controls.

## Position discovery and projection

Add a read-only server capability that:

1. Ensures the configured wallet without exposing private-key material.
2. Enumerates the wallet's DLMM positions from chain using the installed Meteora SDK.
3. Revalidates position owner and pool membership before projecting a safe response.
4. Filters to token-X / wrapped-SOL pools supported by this launcher.
5. Enriches results with matching launch-journal summaries when available.
6. Returns only UI-safe fields: addresses, mint, bin/range data, token/SOL amounts, fees/rewards, phase, timestamps, and explorer receipts.

The client requests positions after session bootstrap, after a successful launch, and after any completed exit phase. It polls only while an operation is visibly in progress. Failed reads preserve the last rendered data with a stale/error label rather than clearing the rail.

## Exit preparation

`POST /api/positions/:position/exit-preview` is read-only. It must:

- resolve the position on chain and reject missing or mismatched positions;
- verify the position owner is the local wallet;
- verify its pool uses the selected token as token X and wrapped SOL as token Y;
- verify raw accounts belong to the expected Meteora program;
- reject currently locked positions;
- surface a non-wallet fee owner before any transaction can be signed;
- snapshot the canonical selected-token ATA raw balance;
- estimate the Meteora withdrawal transaction count and ordinary Solana fees without using the launch Jito budget;
- explain that a Jupiter quote is necessarily unavailable until after withdrawal because removing the position can change or eliminate the route.

The confirmation dialog states: `Withdraw all, then sell any routable token proceeds to SOL.` It names the selected position and pool, shows current token/SOL/fee amounts, estimated withdrawal cost, and the pre-existing wallet token amount that will be preserved.

## Resumable Sell all execution

The operation is not atomic. It uses a separate 0600-permission, atomic-write exit journal with these phases:

```text
planned
withdrawing
withdrawn
swap-prepared
swap-executing
complete
withdrawn-awaiting-route
failed
```

### Withdrawal

1. Re-read the position and all ownership, pool, mint, fee-owner, and lock invariants.
2. Re-read and record the selected-token ATA balance immediately before the first signed transaction.
3. For a non-empty position, use the installed SDK's `removeLiquidity` with 10,000 bps, `shouldClaimAndClose: true`, and native SOL unwrapping enabled.
4. For a completely empty position, use `closePositionIfEmpty`; the installed SDK's removal path is unsafe for a zero-active-bin position.
5. Submit generated transactions sequentially with simulation/preflight and ordinary RPC fee handling. Do not reuse the launch workflow's Jito acceleration ceiling.
6. After each confirmed or ambiguous result, query the signature and re-enumerate the position on chain. Never resume only from a generated transaction-array index.
7. When the selected position no longer exists, persist the post-withdraw token balance and compute `sellAmountRaw = max(0, postBalanceRaw - preBalanceRaw)`.

### Jupiter sale

1. If `sellAmountRaw` is zero, complete without a swap.
2. Obtain a fresh Jupiter Swap API V2 `/order` only after withdrawal, using the selected token as input, native SOL as output, the exact delta amount, and the wallet as taker.
3. Omit a manual slippage value so Jupiter's managed route can apply its current real-time slippage estimation. Validate mint, input amount, output amount, minimum-output threshold, router, request ID, and returned versioned transaction before signing.
4. Persist the exact request ID, signed transaction bytes, input amount, threshold, router, and expiry before `/execute`.
5. Submit the returned transaction unmodified through Jupiter `/execute`. Do not inject a Jito tip; Jupiter manages swap priority and landing.
6. On an ambiguous execute response, retry only the same signed transaction and request ID while valid. Generate a new order only after the old one is known failed or expired and the ATA balance has been re-read.
7. Complete only after the selected position is absent and the recorded sell delta is spent or explicitly reduced to reportable dust.

## No-route behavior

Withdrawing the position may remove the only route from the token to SOL. Jupiter cannot create an external counterparty. Therefore:

- never quote before withdrawal and present that quote as executable afterward;
- if no post-withdraw route exists, keep the tokens safely in the wallet;
- persist `withdrawn-awaiting-route`, not a generic failure;
- show `Liquidity withdrawn; tokens are safe in wallet; no executable SOL route exists.`;
- provide an explicit `Retry sale` action that re-reads the remaining sell delta and obtains a new order without touching liquidity again.

Success states distinguish `Withdrawn and sold` from `Withdrawn; awaiting route`.

## API and configuration behavior

- `GET /api/positions` returns the safe live dashboard projection and in-progress exit summaries.
- `POST /api/positions/:position/exit-preview` performs validation and creates no transaction or journal.
- `POST /api/positions/:position/exit` requires the preview identifier and explicit confirmation token, then creates or resumes the matching exit journal.
- `POST /api/exits/:id/retry-sale` can only operate from `withdrawn`, `swap-prepared`, `swap-executing`, or `withdrawn-awaiting-route` and cannot call Meteora removal again.
- `GET /api/exits/:id` returns a redacted status projection.
- `JUPITER_API_KEY` remains optional at process startup. When the current Jupiter endpoint requires a key, Sell all reports a configuration requirement without disabling position discovery or launch.
- Private keys, signed secret material, environment contents, and raw journal internals are never returned to the client or logged.

## Error handling

- Validation and simulation failures submit nothing and identify the failed invariant.
- Confirmed partial withdrawal is shown as partial progress and remains resumable.
- A failed or unavailable Jupiter route never reverses or disguises a successful withdrawal.
- Position disappearance outside the app triggers a fresh on-chain reconciliation rather than a misleading local error.
- Concurrent exit requests for the same position return the existing exit operation and cannot create duplicate submissions.
- Refreshing or reopening the UI never signs or submits. Resume always requires an explicit operator action unless the server is only reconciling already-submitted signatures.

## Verification contract

- Unit-test position projection, journal listing/enrichment, owner/pool filtering, empty-position handling, balance-delta preservation, and state-machine transitions.
- Mock SDK-generated multi-transaction withdrawal, partial confirmation, ambiguous signature recovery, close-empty, no-route, expired Jupiter order, retry of the exact signed transaction, and final dust reporting.
- API tests must prove that preview and all GET routes cannot submit, duplicate exit calls do not double-send, and missing Jupiter configuration does not break startup or launch.
- UI tests cover restored positions after bootstrap, automatic selection after launch, stale read handling, review confirmation, progress phases, withdrawn-awaiting-route, retry sale, and pre-existing balance preservation copy.
- Run the full test suite, typecheck, production build, and browser QA at 320, 375, 414, 768, and 1440 pixels.
- Browser and integration verification use mocked submission boundaries or read-only mainnet RPC. No real mainnet transaction is submitted.
