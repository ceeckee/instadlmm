# InstaDLMM design system

## Product intent

One operator has a token mint and needs to create and seed a Meteora DLMM pool without exposing a private key to browser code. The interface should feel like a precise launch console: dense enough to verify, calm enough to prevent a costly misclick.

## Domain and signature

- Domain concepts: active bin, ask ladder, fee tier, bin step, pool PDA, token custody, simulation, transaction receipt.
- Color world: graphite hardware, off-white RPC text, oxidized amber warnings, muted mint confirmation, brick-red failure.
- Signature: one dominant launch card paired with a quiet on-chain position rail; the compact bin ladder remains inside the completed launch receipt.
- Rejected defaults: no dashboard sidebar, no generic metric-card grid, no decorative status pills. Keep configuration dominant and use semantic status text.

## Tokens

```css
:root {
  --canvas: #11120f;
  --surface: #171814;
  --surface-raised: #1d1e19;
  --control: #0d0e0c;
  --ink: #f3efe5;
  --ink-secondary: #c1bcaf;
  --ink-tertiary: #8c887f;
  --ink-muted: #68665f;
  --line-soft: rgba(243, 239, 229, 0.08);
  --line: rgba(243, 239, 229, 0.14);
  --line-strong: rgba(243, 239, 229, 0.28);
  --accent: #e5a23c;
  --accent-ink: #17120a;
  --positive: #77a782;
  --warning: #d6a04b;
  --negative: #c86a58;
  --focus: #f1bd6a;
  --radius-sm: 4px;
  --radius-md: 8px;
  --space-1: 4px;
  --space-2: 8px;
  --space-3: 12px;
  --space-4: 16px;
  --space-6: 24px;
  --space-8: 32px;
  --ease-out: cubic-bezier(0.16, 1, 0.3, 1);
  --ease-in: cubic-bezier(0.7, 0, 0.84, 0);
}
```

- Typography: Inter/system sans for interface text; JetBrains Mono/system mono for addresses, amounts, bin IDs, and receipts. Tracking stays at `0`.
- Depth: borders and quiet surface shifts only; no shadows or gradients.
- Controls: 44px minimum height, 4px radius, visible labels, amber focus ring. Segmented presets use semantic selection, not decorative pills.
- Motion: 180ms transform/opacity transitions, `scale(.98)` pressed state, no bounce, and reduced-motion support.

## Layout and states

- Desktop: compact header, then a roughly 70/30 `minmax(0, 2.15fr) minmax(300px, .85fr)` workspace. Configuration is left; the current on-chain position and exit action are right.
- 900px and below: one column; positions follow configuration; launch and exit actions stay in document flow.
- 320/375/414px: presets wrap into two columns, addresses truncate with copy controls, no horizontal scroll.
- States: idle, reading positions, capturing-price, simulating-and-launching, exit review, withdrawing, swapping, withdrawn-awaiting-route, partial failure/resumable, complete.
- Primary launch action: `Launch ask ladder`. Price capture, simulation, signing, and submission happen inside that action.
- Destructive action: `Sell all` is brick red, selected-position-only, and always opens a review dialog before any transaction is sent.
- The network is fixed to mainnet. Show `MAINNET`, the local wallet, and the `0.1 SOL total acceleration budget` launch guardrail instead of rendering a network control.
- The result surface shows captured Jupiter price, actual rounded pool price, Jupiter block ID, pool address, and confirmed transaction progress. It never asks for price or FDV. The position rail is always reconstructed from Solana, while local storage remembers only the selected address.
- Completed launch and restored-position facts show the confirmed total wallet SOL outflow and whether this launch created or reused the pool. Incomplete RPC history is labeled explicitly and never presented as an exact cost.
