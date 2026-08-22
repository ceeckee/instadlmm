# InstaDLMM project rules

- This is a local custody tool. Never print, serialize to API responses, or commit secret key bytes.
- Bind the app to `127.0.0.1` only and reject non-local origins/hosts.
- Mainnet submission is disabled unless `INSTADLMM_ENABLE_MAINNET=true`.
- Every transaction is simulated immediately before submission. Persist partial launch state so a failed liquidity step can resume without creating another pool.
- Use the official `@meteora-ag/dlmm` SDK and Solana libraries; do not reimplement on-chain instruction layouts.
- The token is token X and native SOL is quote token Y. Token-only liquidity is ask-side liquidity, not a two-sided market.
- Meteora DLMM currently caps bin step at 400. Keep the requested 500 option visible but disabled with an exact explanation.
- Read `/Users/petriky/SOUL.md`, `/Users/petriky/DESIGN.md`, and `DESIGN_SYSTEM.md` before UI edits.
- Required QA: unit tests, typecheck, production build, console check, and browser screenshots at 320/375/414/768/1440 widths.
