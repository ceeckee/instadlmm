# InstaDLMM

Local-only Meteora DLMM launcher for a token/SOL pool with token-X-only liquidity.

It creates a customizable permissionless pool, creates one extended position, and deposits the selected token amount with Meteora's `BidAsk` strategy and `singleSidedX: true`. SOL is the quote token; no SOL is deposited as liquidity.

## Run

Requires Node.js 22.22.2 or newer.

```bash
npm install
npm run dev
```

Fill the required mainnet variables in `.env`, then open `http://127.0.0.1:5173`. The UI is mainnet-only.

For the production build:

```bash
npm run build
npm start
```

Open `http://127.0.0.1:7580`.

## One-click flow

Paste the CA, optionally set the amount, choose range/fee/bin step, and press `Launch now`. Inside that one request the local server:

1. inspects the mint and wallet balances;
2. fetches the latest token and SOL USD prices from Jupiter V3 and derives SOL per token;
3. converts that price to the Meteora active bin;
4. checks the full wallet requirement before submitting anything;
5. reuses the deterministic pool only when its on-chain token order, bin step, fee, function, fee mode, activation, control, and status are compatible;
6. builds and simulates the exact signed transaction;
7. applies live Solana priority fees and a Jito tip;
8. submits through Jito, confirms through your RPC, then creates the position and deposits each liquidity chunk.

There is no manual price, FDV, or network field.

## Positions and Sell all

The right-hand panel is rebuilt from the wallet's current Meteora positions on chain, so refreshing the page does not lose an open position. The last selection is remembered locally only when that position still exists on chain.

`Sell all` is deliberately limited to the selected token-X/SOL position:

1. the review is read-only and simulates the withdrawal transactions;
2. after explicit confirmation, the server withdraws 100%, claims fees/rewards, and closes that position;
3. it measures the wallet token balance before and after withdrawal;
4. only the positive difference is sent to Jupiter for token-to-SOL execution, preserving tokens that were already in the wallet.

The withdrawal and swap are separate transactions and cannot be atomic. Exit progress is persisted under `.local/exits`, ambiguous acknowledgements keep their signed transaction/signature, and a retry rechecks on-chain state before continuing. `Resume exit` handles a paused withdrawal even when the position already closed; `Retry sale` never touches Meteora liquidity again. Withdrawals use normal RPC submission with preflight; the launch-only Jito/priority ceiling is not reused for exits. Jupiter chooses the swap route and real-time slippage after the withdrawal. If removing the position also removes the only executable route, the app stops at `Withdrawn; awaiting route`; the tokens remain in the wallet and `Retry sale` requests a fresh post-withdrawal route.

Liquidity-mining rewards in a mint other than the selected token are claimed to the wallet but are not automatically swapped.

## Inputs that matter

- Token CA: the SPL Token or Token-2022 mint used as token X.
- Amount: blank means the wallet's entire associated-token balance.
- Ask range: `+500%`, `+1000%`, `+2000%`, or `+5000%` means an upper price of 6x, 11x, 21x, or 51x the initial price.
- Fee: 1% or 2%.
- Bin step: 125, 200, or 400. The requested 500 control remains visible but is blocked because the current Meteora program caps bin step at 400.

Token-only liquidity is ask-side inventory at launch. Despite the requested `BidAsk` distribution, there is no initial SOL bid inventory.

The Jupiter price is captured immediately after the click. Meteora does not compare that bin with an external market while creating the pool, so a 30-50% move after capture does not cancel the transaction. It creates at the captured/rounded bin. That can expose the deposited tokens to immediate arbitrage if the captured price is below the new market price. If Jupiter has no usable price for the CA, the tool refuses instead of guessing.

Meteora derives one customizable pool address per token-X/token-Y pair. If a token/SOL customizable pool already exists, a second pool with different fee or bin-step settings cannot be created at another address; the tool verifies the existing pool and refuses a mismatch.

`Calculate cost` is read-only and works even when the wallet holds none of the token; that case is labeled as a cost-only nominal quote. For a new pool it shows pool, oracle, reserve, position, bin-array, base-fee, and temporary WSOL-account costs. For an on-chain compatible pool it shows only the new-position, missing-bin-array, base-fee, and temporary WSOL-account costs. Both views show the wallet balance, the 0.1 SOL acceleration allowance, the safe target, and any shortfall. `Launch now` repeats this check and stops before the first transaction if the safe target is not funded.

## Wallet custody

On first run the server generates `.local/wallet.json`. The directory is mode `0700`, the key file is mode `0600`, both are gitignored, and the browser receives only the public key. Never paste a private key into the UI.

The ready-to-edit `.env` file is gitignored and mode `0600`. Fill these values:

```dotenv
INSTADLMM_ENABLE_MAINNET=true
INSTADLMM_MAINNET_RPC_URL=https://YOUR_DEDICATED_MAINNET_RPC
# Optional; blank uses keyless Jupiter endpoints with their lower rate limit.
JUPITER_API_KEY=
INSTADLMM_PRIVATE_KEY=PASTE_BASE58_PRIVATE_KEY_HERE
INSTADLMM_JITO_URL=https://mainnet.block-engine.jito.wtf/api/v1/transactions
INSTADLMM_TOTAL_ACCELERATION_SOL=0.1
```

Accepted formats are a base58 64-byte private key exported by common Solana wallets, a base58 32-byte seed, or a Solana CLI 64-byte JSON array. `INSTADLMM_PRIVATE_KEY` takes precedence over `.local/wallet.json` and `INSTADLMM_KEYPAIR_PATH`. Invalid values stop server startup; the tool never silently generates or falls back to another wallet when this variable is populated.

Protect the file, start the app, and confirm the public address shown in the top-right corner before funding or launching:

```bash
chmod 600 .env
npm run dev
```

To replace the test wallet later, first save a Solana keypair JSON array outside the project, then run:

```bash
npm run wallet:import -- /absolute/path/to/keypair.json --replace
```

Replacement overwrites `.local/wallet.json`; back it up first if it holds funds. You can point at a different key without replacing the test file by setting `INSTADLMM_KEYPAIR_PATH` to an absolute path.

Use a dedicated low-balance wallet and a dedicated RPC. The Jupiter key is optional: when blank, the server uses keyless Jupiter price and swap endpoints with their lower rate limit. Startup still fails when the dedicated mainnet RPC is missing; the public Solana RPC is intentionally rejected for this fast path.

The launcher reserves at most 0.1 SOL total for Solana priority fees plus Jito tips across pool creation, position creation, and every liquidity transaction. Each transaction is limited by what remains, and reservations are persisted before submission so a retry or resume cannot reset the allowance. This ceiling does not include Solana base transaction fees, account rent, Meteora account-creation costs, or deposited liquidity. Jito and high fees improve landing probability; they do not guarantee inclusion or make the complete multi-transaction launch atomic.

This code is not audited. It simulates each final transaction before submission, confirms submitted signatures, writes launch state under `.local/launches`, writes exit state under `.local/exits`, and verifies the resulting pool/position. Those checks do not remove key-custody, RPC, token-authority, external-price, dependency, routing, or MEV risk.

## Devnet fixture

The helper below requests devnet SOL when needed, creates a fresh six-decimal test mint, and mints 1,000,000 test tokens to the local wallet:

```bash
npm run devnet:fixture
```

It never prints the secret key.

## Verification

```bash
npm test
npm run typecheck
npm run build
npm audit --omit=dev
```

The current official Meteora SDK is pinned to `1.9.14`. Its Solana v1 dependency chain has unresolved npm advisories, so treat this as a local operator tool, not an audited custody product.
