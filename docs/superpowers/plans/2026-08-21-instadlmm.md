# InstaDLMM Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build a local custody app that creates a customizable Meteora DLMM token/SOL pool and seeds token-only BidAsk liquidity from one compact launch screen.

**Architecture:** Pure planning and validation modules feed an injected Meteora adapter. A loopback Fastify server owns the wallet and RPC; a React/Vite client owns only public launch configuration and status. A JSON journal makes the create-then-seed workflow resumable.

**Tech Stack:** TypeScript, Node 22, React 19, Vite, Fastify, Vitest, Zod, `@meteora-ag/dlmm@1.9.14`, `@solana/web3.js`, `@solana/spl-token`, Decimal.js.

---

### Task 1: Project and pure launch contract

**Files:** `package.json`, `tsconfig*.json`, `vite.config.ts`, `src/shared/launch-schema.ts`, `src/domain/launch-plan.ts`, `src/domain/launch-plan.test.ts`

- [ ] Add scripts for dev, build, start, typecheck, test, wallet generation/import, and browser serving.
- [ ] Write failing tests for preset validation, 500 rejection, decimal amount conversion, range multipliers, active/upper bins, and one-sided X manifest.
- [ ] Run `npm test -- src/domain/launch-plan.test.ts` and confirm failures are missing implementations.
- [ ] Implement the minimal pure planner and make the tests pass.

### Task 2: Local wallet and launch journal

**Files:** `src/server/wallet-store.ts`, `src/server/wallet-store.test.ts`, `src/server/launch-journal.ts`, `src/server/launch-journal.test.ts`, `scripts/wallet.ts`

- [ ] Write failing tests for generation, mode 600, JSON validation, safe import, redaction, and resumable journal transitions.
- [ ] Implement atomic local writes with secret-free API shapes and pass the tests.

### Task 3: Solana and Meteora adapter

**Files:** `src/server/solana.ts`, `src/server/meteora-adapter.ts`, `src/server/meteora-adapter.test.ts`, `src/server/transactions.ts`

- [ ] Write failing adapter tests around injected connection/SDK seams for mint inspection, deterministic pool lookup, transaction simulation failure, confirmation, and resume.
- [ ] Implement official V2 pool creation with token X/native SOL Y, explicit human-price conversion, and BidAsk `singleSidedX` liquidity.
- [ ] Assemble multi-position instruction groups into sequential signed transactions and journal every confirmed signature.
- [ ] Block mainnet submission unless the environment gate is true.

### Task 4: Loopback API

**Files:** `src/server/app.ts`, `src/server/index.ts`, `src/server/app.test.ts`

- [ ] Write failing HTTP tests for wallet status, token inspection, planning, simulation, launch/resume, host/origin rejection, session token enforcement, and structured errors.
- [ ] Implement the minimum Fastify routes and serve the built client on `127.0.0.1` only.

### Task 5: Operator UI

**Files:** `src/client/main.tsx`, `src/client/App.tsx`, `src/client/api.ts`, `src/client/components/*`, `src/client/styles.css`, `index.html`

- [ ] Write failing component tests for validation, unsupported 500 state, manifest rendering, and the simulate-to-arm transition.
- [ ] Implement the single-workspace screen using only `DESIGN_SYSTEM.md` tokens.
- [ ] Add semantic loading/error/partial-success states, keyboard order, copy buttons, pressed states, and reduced motion.

### Task 6: Verification and handoff

**Files:** `README.md`, `output/playwright/*`

- [ ] Run `npm test`, `npm run typecheck`, and `npm run build` with zero failures.
- [ ] Run read-only SDK/RPC smoke tests and a devnet end-to-end launch when faucet/program availability permits; report any external blocker exactly.
- [ ] Open the production app in a real browser, inspect console and flows, and capture 320/375/414/768/1440 screenshots.
- [ ] Audit raw colors, spacing/radii drift, overflow, focus order, 44px controls, and animation rules; patch and rerun affected gates.
- [ ] Document exact wallet replacement and launch commands without printing a secret.
