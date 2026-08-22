import type {
  CostEstimateResponse,
  ExistingPoolCostView,
  FreshPoolCostView
} from "../api.js";

export function LaunchCost({ result }: { result: CostEstimateResponse }) {
  const { estimate } = result;
  return <CostSummary estimate={estimate} usesNominalTokenAmount={result.usesNominalTokenAmount} />;
}

function CostSummary({
  estimate,
  usesNominalTokenAmount
}: {
  estimate: FreshPoolCostView | ExistingPoolCostView;
  usesNominalTokenAmount?: boolean;
}) {
  const hasShortfall = estimate.shortfallLamports > 0;
  const reusesPool = estimate.poolStatus === "existing-compatible";
  return (
    <div className="cost-ledger">
      <div className="cost-inline-summary">
        <span className="cost-icon" aria-hidden="true">▦</span>
        <div>
          <span>{reusesPool ? "Estimated add-liquidity setup" : "Estimated setup cost"}</span>
          <strong>{estimate.estimatedSetupSol} SOL</strong>
        </div>
        <div className="cost-inline-meta">
          <span className="semantic-positive">{reusesPool ? "REUSE POOL" : "NEW POOL"}</span>
          <small>{hasShortfall ? `${estimate.shortfallSol} SOL short` : "Wallet funded"}</small>
        </div>
      </div>

      <details className="cost-disclosure">
        <summary>Calculate cost breakdown</summary>
        <div className="cost-detail-body">
          <p>{reusesPool
            ? estimate.message
            : "Current account rent + base transaction fees. Token value is not included."}</p>
          <dl className="cost-breakdown">
            {estimate.components.poolAccountRentLamports > 0 && <CostRow label="Pool account" value={`${estimate.components.poolAccountRentSol} SOL`} />}
            {estimate.components.oracleAccountRentLamports > 0 && <CostRow label="Oracle account" value={`${estimate.components.oracleAccountRentSol} SOL`} />}
            {estimate.components.reserveTokenAccountsRentLamports > 0 && <CostRow label="Reserve accounts" value={`${estimate.components.reserveTokenAccountsRentSol} SOL`} />}
            <CostRow label="Position account" value={`${estimate.components.positionAccountRentSol} SOL`} />
            <CostRow label={`Bin arrays × ${estimate.counts.binArrays}`} value={`${estimate.components.binArrayAccountsRentSol} SOL`} />
            {estimate.components.bitmapExtensionRentLamports > 0 && <CostRow label="Bitmap extension" value={`${estimate.components.bitmapExtensionRentSol} SOL`} />}
            <CostRow label="Base transaction fees" value={`${estimate.components.baseTransactionFeesSol} SOL`} />
            {estimate.components.temporaryWrappedSolRentLamports > 0 && <CostRow label="Refundable WSOL working rent" value={`${estimate.components.temporaryWrappedSolRentSol} SOL`} />}
            <CostRow label="Acceleration allowance" value={`up to ${estimate.maxAccelerationSol} SOL`} />
            <CostRow label="Safe wallet target" value={`${estimate.safeWalletSol} SOL`} strong />
            <CostRow label="Wallet balance" value={`${estimate.walletBalanceSol} SOL`} />
          </dl>
          <p className={`cost-balance ${hasShortfall ? "cost-shortfall" : "cost-funded"}`}>
            {hasShortfall ? "Wallet is below the safe target" : "Wallet covers the safe target"}
          </p>
          {usesNominalTokenAmount && <p className="cost-nominal">Cost-only quote · this wallet currently holds zero of the token.</p>}
          <p className="cost-provenance">
            {estimate.counts.binArrays} bin arrays · {estimate.counts.totalTransactions} transactions · price {estimate.capturedPriceSolPerToken} SOL/token
          </p>
          <div className="cost-address"><span>Deterministic pool</span><code title={estimate.poolAddress}>{estimate.poolAddress}</code></div>
        </div>
      </details>
    </div>
  );
}

function CostRow({ label, value, strong = false }: { label: string; value: string; strong?: boolean }) {
  return <div><dt>{label}</dt><dd className={strong ? "cost-row-strong" : undefined}>{value}</dd></div>;
}
