import type { InstantLaunchResponse } from "../api.js";
import { BinLadder } from "./BinLadder.js";

export function LaunchManifest({ result }: { result: InstantLaunchResponse }) {
  const { inspection, marketPrice, plan, record } = result;
  const complete = record.phase === "complete";
  return (
    <div className="manifest">
      <div className="section-heading manifest-title">
        <div>
          <p className="context-label">{complete ? "Launch complete" : `Launch phase · ${record.phase}`}</p>
          <h2>On-chain manifest</h2>
        </div>
        <span className={complete ? "semantic-positive" : "semantic-warning"}>{complete ? "Confirmed" : "Pending"}</span>
      </div>

      <BinLadder plan={plan} />

      <dl className="manifest-grid">
        <ManifestValue term="Captured price" value={`${marketPrice.priceSolPerToken} SOL`} />
        <ManifestValue term="Price source" value={`Block ${marketPrice.tokenBlockId}`} />
        <ManifestValue term="Rounded pool price" value={`${plan.actualInitialPriceSol} SOL`} />
        <ManifestValue term="Strategy" value={`${plan.strategy.type} · token X only`} />
        <ManifestValue term="Range" value={`+${(plan.upperMultiplier - 1) * 100}% · ${plan.upperMultiplier}x`} />
        <ManifestValue term="Fee / bin step" value={`${plan.feeBps / 100}% · ${plan.binStep}`} />
        <ManifestValue term="Token balance" value={inspection.walletTokenBalanceUi} />
        <ManifestValue term="SOL balance" value={inspection.walletSol} />
        {record.poolAction && (
          <ManifestValue term="Pool source" value={poolSourceLabel(record.poolAction)} />
        )}
        {record.launchCost && (
          <ManifestValue term="Total launch cost" value={launchCostLabel(record.launchCost)} />
        )}
      </dl>

      {record.poolAddress && <AddressLine label="Pool PDA" value={record.poolAddress} />}
      {record.poolCreateSignature && <AddressLine label="Pool transaction" value={record.poolCreateSignature} />}
      {record.positionCreateSignature && <AddressLine label="Position transaction" value={record.positionCreateSignature} />}
      {record.liquiditySignatures?.map((signature, index) => (
        <AddressLine key={signature} label={`Liquidity transaction ${index + 1}`} value={signature} />
      ))}
      {inspection.warnings.map((warning) => (
        <p className="notice notice-warning" key={warning}>{warning}</p>
      ))}
      <p className="notice">
        Token-only liquidity is the ask side. There is no initial SOL inventory for token sellers.
      </p>
    </div>
  );
}

function poolSourceLabel(action: "created" | "reused") {
  return action === "created" ? "Created by this launch" : "Existing pool reused";
}

function launchCostLabel(cost: InstantLaunchResponse["record"]["launchCost"]) {
  if (cost?.status === "complete" && cost.totalLamports !== undefined) {
    return `${formatLamports(cost.totalLamports)} SOL`;
  }
  return incompleteCostLabel(cost?.missingTransactionCount ?? 0);
}

function incompleteCostLabel(missing: number) {
  if (missing === 1) return "Cost incomplete · 1 transaction unavailable";
  if (missing > 1) return `Cost incomplete · ${missing} transactions unavailable`;
  return "Cost incomplete · transaction history unavailable";
}

function formatLamports(raw: string) {
  const padded = raw.padStart(10, "0");
  const whole = padded.slice(0, -9);
  const fraction = padded.slice(-9).replace(/0+$/, "");
  return fraction ? `${whole}.${fraction}` : whole;
}

function ManifestValue({ term, value }: { term: string; value: string }) {
  return <div><dt>{term}</dt><dd>{value}</dd></div>;
}

function AddressLine({ label, value }: { label: string; value: string }) {
  return (
    <div className="address-line">
      <div><span>{label}</span><code>{value}</code></div>
      <button type="button" className="text-button" onClick={() => void navigator.clipboard?.writeText(value)}>Copy</button>
    </div>
  );
}
