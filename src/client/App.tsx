import { useEffect, useMemo, useState } from "react";

import {
  apiClient,
  type ApiClient,
  type CostEstimateResponse,
  type ExitStatusView,
  type InstantLaunchResponse,
  type LaunchInput,
  type PositionExitPreviewView,
  type PositionsResponse,
  type SessionResponse
} from "./api.js";
import { LaunchCost } from "./components/LaunchCost.js";
import { LaunchManifest } from "./components/LaunchManifest.js";
import { PositionRail } from "./components/PositionRail.js";
import { SegmentedControl } from "./components/SegmentedControl.js";

const initialForm: LaunchInput = {
  tokenMint: "",
  amountUi: "",
  rangePercent: 1000,
  feeBps: 100,
  binStep: 125
};

const emptyPortfolio: PositionsResponse = { positions: [], exits: [] };

export function App({ client = apiClient }: { client?: ApiClient }) {
  const [session, setSession] = useState<SessionResponse>();
  const [form, setForm] = useState(initialForm);
  const [result, setResult] = useState<InstantLaunchResponse>();
  const [cost, setCost] = useState<CostEstimateResponse>();
  const [portfolio, setPortfolio] = useState<PositionsResponse>(emptyPortfolio);
  const [selectedAddress, setSelectedAddress] = useState(rememberedPosition);
  const [exitPreview, setExitPreview] = useState<PositionExitPreviewView>();
  const [calculating, setCalculating] = useState(false);
  const [launching, setLaunching] = useState(false);
  const [positionsLoading, setPositionsLoading] = useState(true);
  const [exitBusy, setExitBusy] = useState(false);
  const [error, setError] = useState("");
  const [positionError, setPositionError] = useState("");

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const value = await client.session();
        if (!active) return;
        setSession(value);
        try {
          const positions = await client.positions();
          if (!active) return;
          applyPortfolio(positions);
        } catch (cause) {
          if (active) setPositionError(errorMessage(cause));
        }
      } catch (cause) {
        if (active) setError(errorMessage(cause));
      } finally {
        if (active) setPositionsLoading(false);
      }
    })();
    return () => { active = false; };
  }, [client]);

  useEffect(() => {
    const polling = portfolio.exits.some((exit) =>
      ["planned", "withdrawing", "withdrawn", "swap-prepared", "swap-executing"].includes(exit.phase)
    );
    if (!polling) return;
    const timer = window.setInterval(() => void refreshPositions(), 2500);
    return () => window.clearInterval(timer);
  }, [portfolio.exits, client]);

  const blockedStep = form.binStep === 500;
  const canLaunch = Boolean(
    form.tokenMint && !blockedStep && session?.mainnetEnabled && !launching && !calculating
  );
  const canCalculate = Boolean(
    form.tokenMint && !blockedStep && session && !launching && !calculating
  );
  const launchPayload = useMemo(() => cleanPayload(form), [form]);
  const tokenInfo = result?.inspection ?? cost?.inspection;
  const selectedPosition = portfolio.positions.find(
    (position) => position.positionPublicKey === selectedAddress
  ) ?? (portfolio.positions.length === 1 ? portfolio.positions[0] : undefined);

  function applyPortfolio(next: PositionsResponse, preferredAddress?: string) {
    setPortfolio(next);
    setPositionError("");
    const candidate = preferredAddress ?? selectedAddress ?? rememberedPosition();
    const selected = next.positions.find((position) => position.positionPublicKey === candidate)
      ?? next.positions[0];
    if (selected) rememberSelection(selected.positionPublicKey);
    else if (candidate && !next.positions.some((position) => position.positionPublicKey === candidate)) {
      setSelectedAddress(undefined);
    }
  }

  async function refreshPositions(preferredAddress?: string) {
    try {
      applyPortfolio(await client.positions(), preferredAddress);
    } catch (cause) {
      setPositionError(errorMessage(cause));
    }
  }

  function rememberSelection(positionPublicKey: string) {
    setSelectedAddress(positionPublicKey);
    try {
      window.localStorage.setItem("instadlmm:selected-position", positionPublicKey);
    } catch {
      // Selection persistence is optional; on-chain state remains authoritative.
    }
  }

  function update<K extends keyof LaunchInput>(key: K, value: LaunchInput[K]) {
    setForm((current) => ({ ...current, [key]: value }));
    setResult(undefined);
    setCost(undefined);
    setError("");
  }

  async function launch() {
    setLaunching(true);
    setError("");
    try {
      const launched = await client.instantLaunch(launchPayload);
      setResult(launched);
      await refreshPositions(launched.record.positionPublicKey);
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setLaunching(false);
    }
  }

  async function calculateCost() {
    setCalculating(true);
    setResult(undefined);
    setError("");
    try {
      setCost(await client.costEstimate(launchPayload));
    } catch (cause) {
      setCost(undefined);
      setError(errorMessage(cause));
    } finally {
      setCalculating(false);
    }
  }

  async function previewExit(positionPublicKey: string) {
    setExitBusy(true);
    setPositionError("");
    try {
      setExitPreview(await client.exitPreview(positionPublicKey));
    } catch (cause) {
      setPositionError(errorMessage(cause));
    } finally {
      setExitBusy(false);
    }
  }

  async function confirmExit() {
    if (!exitPreview) return;
    setExitBusy(true);
    setPositionError("");
    try {
      const exit = await client.exitPosition(exitPreview.positionPublicKey, exitPreview.previewId);
      setExitPreview(undefined);
      await refreshPositions(exitPreview.positionPublicKey);
      mergeExit(exit);
    } catch (cause) {
      setPositionError(errorMessage(cause));
    } finally {
      setExitBusy(false);
    }
  }

  async function retrySale(id: string) {
    setExitBusy(true);
    setPositionError("");
    try {
      const exit = await client.retrySale(id);
      await refreshPositions();
      mergeExit(exit);
    } catch (cause) {
      setPositionError(errorMessage(cause));
    } finally {
      setExitBusy(false);
    }
  }

  async function resumeExit(id: string) {
    setExitBusy(true);
    setPositionError("");
    try {
      const exit = await client.resumeExit(id);
      await refreshPositions();
      mergeExit(exit);
    } catch (cause) {
      setPositionError(errorMessage(cause));
    } finally {
      setExitBusy(false);
    }
  }

  function mergeExit(exit: ExitStatusView) {
    setPortfolio((current) => ({
      ...current,
      exits: [exit, ...current.exits.filter((candidate) => candidate.id !== exit.id)]
    }));
  }

  return (
    <main className="app-shell">
      <header className="topbar">
        <div className="brand-lockup"><span className="wordmark-mark" aria-hidden="true">ID</span><strong>InstaDLMM</strong></div>
        <div className="wallet-line">
          <span className="network-label"><i aria-hidden="true" /> MAINNET</span>
          <code title={session?.wallet.publicKey}>{shortAddress(session?.wallet.publicKey ?? "Loading wallet")}</code>
        </div>
      </header>

      <div className="workspace">
        <section className="configuration" aria-labelledby="configure-title">
          <div className="intro">
            <p className="context-label">Meteora DLMM · instant mainnet</p>
            <h1 id="configure-title">Launch ask liquidity</h1>
            <p>Paste the token CA, choose the ladder, and launch from the live market price.</p>
          </div>

          <label className="field token-ca-field">
            <span>Token CA</span>
            <input value={form.tokenMint} onChange={(event) => update("tokenMint", event.target.value.trim())} placeholder="Solana mint address" autoComplete="off" />
          </label>

          {tokenInfo && <TokenSummary inspection={tokenInfo} />}

          <div className="field amount-field">
            <label htmlFor="token-amount">Token amount</label>
            <div className="amount-control">
              <input id="token-amount" inputMode="decimal" value={form.amountUi} onChange={(event) => update("amountUi", event.target.value)} placeholder="Use full balance" autoComplete="off" />
              <button type="button" onClick={() => update("amountUi", tokenInfo?.walletTokenBalanceUi ?? "")}>MAX</button>
            </div>
          </div>

          <SegmentedControl label="Ask range" value={form.rangePercent} options={[500, 1000, 2000, 5000] as const} format={(value) => `+${value}%`} onChange={(value) => update("rangePercent", value)} />
          <SegmentedControl label="Swap fee" value={form.feeBps} options={[100, 200] as const} format={(value) => `${value / 100}%`} onChange={(value) => update("feeBps", value)} />
          <SegmentedControl label="Bin step" value={form.binStep} options={[125, 200, 400, 500] as const} onChange={(value) => update("binStep", value)} />

          {blockedStep && <p className="notice notice-error">Meteora caps bin step at 400. The requested 500 cannot be submitted on-chain.</p>}
          {!session?.mainnetEnabled && session && <p className="notice notice-warning">Mainnet instant launch is not configured.</p>}
          {error && <p className="notice notice-error" role="alert">{error}</p>}

          <button className="cost-action" type="button" disabled={!canCalculate} onClick={() => void calculateCost()}>
            {calculating ? "Calculating launch cost…" : "Calculate cost"}
          </button>
          {cost && <LaunchCost result={cost} />}

          <button className="primary-action launch-primary" aria-label="Launch now" type="button" disabled={!canLaunch} onClick={() => void launch()}>
            {launching ? "Capturing price · simulating · submitting…" : "Launch ask ladder"}
          </button>
          <div className="launch-guardrails">
            <span>0.1 SOL total acceleration budget</span>
            <span>The pool still launches at the captured bin if the market moves</span>
          </div>

          {result && <div className="launch-output"><LaunchManifest result={result} /></div>}
        </section>

        <PositionRail
          positions={portfolio.positions}
          exits={portfolio.exits}
          selectedPosition={selectedPosition}
          preview={exitPreview}
          busy={exitBusy}
          loading={positionsLoading}
          error={positionError}
          onSelect={rememberSelection}
          onPreview={(positionPublicKey) => void previewExit(positionPublicKey)}
          onCancelPreview={() => setExitPreview(undefined)}
          onConfirmExit={() => void confirmExit()}
          onResumeExit={(id) => void resumeExit(id)}
          onRetrySale={(id) => void retrySale(id)}
        />
      </div>
    </main>
  );
}

function TokenSummary({ inspection }: { inspection: InstantLaunchResponse["inspection"] }) {
  return (
    <div className="token-summary">
      <div className="token-ident">
        <span className="token-avatar" aria-hidden="true">◎</span>
        <div><strong>Verified mint</strong><code title={inspection.mint}>{shortAddress(inspection.mint)}</code></div>
      </div>
      <Fact label="Wallet token" value={inspection.walletTokenBalanceUi} />
      <Fact label="SOL balance" value={inspection.walletSol} />
      <Fact label="Decimals" value={String(inspection.decimals)} />
    </div>
  );
}

function Fact({ label, value }: { label: string; value: string }) {
  return <div className="token-fact"><span>{label}</span><strong>{value}</strong></div>;
}

function cleanPayload(form: LaunchInput): LaunchInput {
  const payload = { ...form };
  if (!payload.amountUi) delete payload.amountUi;
  return payload;
}

function shortAddress(value: string) {
  return value.length > 18 ? `${value.slice(0, 10)}…${value.slice(-6)}` : value;
}

function errorMessage(cause: unknown) {
  return cause instanceof Error ? cause.message : "Unexpected request error.";
}

function rememberedPosition(): string | undefined {
  try {
    return window.localStorage.getItem("instadlmm:selected-position") ?? undefined;
  } catch {
    return undefined;
  }
}
