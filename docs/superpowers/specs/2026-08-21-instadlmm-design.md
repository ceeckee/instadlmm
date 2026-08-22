# InstaDLMM design

## Decision

Build a loopback-only web app with a React/Vite client and a Node server. The browser never receives key material; the server loads a chmod-600 Solana keypair file, talks to RPC, builds official Meteora SDK transactions, simulates each transaction, submits only when explicitly armed, and persists receipts.

Alternatives considered:

1. CLI wizard: smallest attack surface, but worse for comparing range/fee/bin presets and reading partial-launch state.
2. Electron/Tauri desktop app: stronger packaging, but adds a second runtime and signing IPC without improving this single-machine workflow.
3. Loopback web app (chosen): simple to run, easy to inspect, and keeps custody server-side with local-origin enforcement.

The user's unattended instruction is treated as approval to implement this bounded design without an additional review pause.

## Exact launch semantics

- Network: devnet or mainnet-beta; mainnet submission requires `INSTADLMM_ENABLE_MAINNET=true`.
- Pair: specified token mint as token X, native SOL as token Y.
- Liquidity: token X only (`totalYAmount = 0`) with `StrategyType.BidAsk` and `singleSidedX: true`.
- Price: a required human SOL-per-token value. A mint address alone cannot define an active DLMM bin.
- Amount: defaults to the wallet's full associated-token balance; operator can enter less.
- Range presets: 500%, 1000%, 2000%, 5000% mean upper ask prices of 6x, 11x, 21x, and 51x the starting price.
- Fee presets: 100 or 200 bps (1% or 2%).
- Bin step presets: 125 or 200 are launchable. The requested 500 remains visible but is blocked because the current Meteora DLMM program constant `MAX_BIN_STEP` is 400.
- Pool type: customizable permissionless V2 via `createCustomizablePermissionlessLbPair2`, with immediate timestamp activation, no alpha vault, no creator on/off control, liquidity-mining concrete function, and input-token fee collection.
- Pool uniqueness: customizable permissionless pool PDA is unique for token X/token Y; an existing pool is detected and never recreated.

## Flow

1. Server generates a local test wallet if no wallet file exists and reports only the public key.
2. Operator enters CA, network, initial price, amount, range, fee, and bin step.
3. Server inspects mint ownership/program, decimals, wallet token balance, SOL balance, and existing customizable pool.
4. Pure planner converts UI price to per-lamport price, derives the active/upper bin IDs, validates u64 amounts and fee/bin constraints, and returns a manifest.
5. Preview builds and simulates the pool-creation transaction. A new pool's liquidity transactions cannot be simulated against nonexistent state, so they are built and simulated after creation and immediately before each submission.
6. Launch revalidates balances and config, sends pool creation if needed, confirms it, then builds and sends multi-position one-sided liquidity transactions. Every confirmed signature is written to a local launch journal.
7. If any liquidity transaction fails, the journal remains resumable; retry detects the existing pool and continues without recreating it.

## Custody and safety

- Key file defaults to `.local/wallet.json`; directory mode 700 and file mode 600. It is gitignored.
- No UI private-key input. A later real wallet is imported from a filesystem path using a local CLI command, avoiding shell-history and browser exposure.
- Server binds only to `127.0.0.1`, validates `Host`, `Origin`, JSON content type, and a same-origin session token.
- API errors and journals redact secret values and serialize only public keys, configuration, signatures, and program logs.
- Standard SPL and Token-2022 mints are inspected. Unsupported Token-2022 behavior must fail during simulation before submission; dangerous mint/account states are surfaced in the manifest.
- No automatic price oracle: launch price is an explicit operator decision.

## Verification

- Unit tests: input validation, exact decimal-to-base-unit conversion, price/bin math, range multipliers, 500 bin-step rejection, wallet permissions, redaction, and launch-resume state transitions.
- Integration tests: local server host/origin/session enforcement and RPC adapter behavior with dependency injection.
- SDK smoke: official package API and mainnet/devnet read-only calls; devnet end-to-end only if faucet and current Meteora program accept the generated test token.
- UI: typecheck/build plus real-browser QA at 320, 375, 414, 768, and 1440 widths, including invalid, ready, and unsupported-500 states.
