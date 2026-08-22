import type {
  ExitStatusView,
  PositionExitPreviewView,
  PositionView
} from "../api.js";

interface PositionRailProps {
  positions: PositionView[];
  exits: ExitStatusView[];
  selectedPosition?: PositionView;
  preview?: PositionExitPreviewView;
  busy: boolean;
  loading: boolean;
  error: string;
  onSelect(positionPublicKey: string): void;
  onPreview(positionPublicKey: string): void;
  onCancelPreview(): void;
  onConfirmExit(): void;
  onResumeExit(id: string): void;
  onRetrySale(id: string): void;
}

export function PositionRail({
  positions,
  exits,
  selectedPosition,
  preview,
  busy,
  loading,
  error,
  onSelect,
  onPreview,
  onCancelPreview,
  onConfirmExit,
  onResumeExit,
  onRetrySale
}: PositionRailProps) {
  const activeExit = selectedPosition
    ? newestExit(exits, selectedPosition.positionPublicKey)
    : undefined;
  const awaiting = exits.filter((exit) =>
    (exit.canRetrySale || exit.canResumeExit || exit.phase === "withdrawn-awaiting-route") &&
    exit.id !== activeExit?.id
  );
  const claimableRewards = preview?.rewards?.filter((reward) => reward.amountRaw !== "0") ?? [];

  return (
    <aside className="position-rail" aria-labelledby="positions-title">
      <div className="rail-heading">
        <div>
          <p className="context-label">Wallet inventory</p>
          <h2 id="positions-title">Positions</h2>
        </div>
        <span className="position-count">{positions.length}</span>
      </div>

      {error && <p className="notice notice-error" role="alert">{error}</p>}
      {loading && positions.length === 0 && <p className="rail-muted">Reading positions from Solana…</p>}

      {positions.length > 1 && (
        <div className="position-list" aria-label="On-chain positions">
          {positions.map((position) => (
            <button
              type="button"
              className="position-list-item"
              data-selected={selectedPosition?.positionPublicKey === position.positionPublicKey || undefined}
              onClick={() => onSelect(position.positionPublicKey)}
              key={position.positionPublicKey}
            >
              <span>{shortAddress(position.tokenMint)}</span>
              <strong>{compactAmount(position.amounts.tokenUi)} token</strong>
            </button>
          ))}
        </div>
      )}

      {selectedPosition ? (
        <PositionDetail
          position={selectedPosition}
          activeExit={activeExit}
          busy={busy}
          onPreview={() => onPreview(selectedPosition.positionPublicKey)}
          onResumeExit={onResumeExit}
          onRetrySale={onRetrySale}
        />
      ) : (
        <EmptyRail />
      )}

      {awaiting.length > 0 && (
        <div className="awaiting-list">
          <p className="rail-kicker">Withdrawn inventory</p>
          {awaiting.map((exit) => (
            <div className="exit-status exit-status-warning" key={exit.id}>
              <strong>{exitPhaseLabel(exit.phase)}</strong>
              <p>{exit.message}</p>
              <button
                type="button"
                className="secondary-action"
                disabled={busy}
                onClick={() => exit.canResumeExit ? onResumeExit(exit.id) : onRetrySale(exit.id)}
              >
                {busy ? "Checking chain…" : exit.canResumeExit ? "Resume exit" : "Retry sale"}
              </button>
            </div>
          ))}
        </div>
      )}

      {preview && (
        <div className="dialog-backdrop">
          <section className="exit-dialog" role="dialog" aria-modal="true" aria-labelledby="exit-dialog-title">
            <p className="context-label">Irreversible on-chain action</p>
            <h2 id="exit-dialog-title">Review Sell all</h2>
            <p className="exit-dialog-lead">Withdraw all, then sell any routable token proceeds to SOL.</p>
            <dl className="exit-review-grid">
              <Fact label="Position" value={shortAddress(preview.positionPublicKey)} />
              <Fact label="Pool" value={shortAddress(preview.poolAddress)} />
              <Fact label="Position token" value={preview.amounts.tokenUi} />
              <Fact label="Position SOL" value={preview.amounts.solUi} />
              <Fact label="Token fees" value={preview.fees.tokenUi} />
              <Fact label="SOL fees" value={preview.fees.solUi} />
              <Fact label="Withdrawal transactions" value={String(preview.transactionCount)} />
              <Fact label="Estimated network fees" value={`${preview.estimatedFeeSol} SOL`} />
            </dl>
            {claimableRewards.length > 0 && (
              <div className="reward-note">
                <strong>Other claimed rewards stay in wallet</strong>
                {claimableRewards.map((reward, index) => (
                  <span key={`${reward.mint ?? "unknown"}-${index}`}>
                    {reward.mint ? shortAddress(reward.mint) : "Unconfigured reward"} · {reward.amountRaw} raw
                  </span>
                ))}
              </div>
            )}
            <p className="preservation-note">
              Pre-existing wallet balance {preview.preBalanceUi} is preserved. Only proceeds added by this selected position are sold.
            </p>
            <p className="route-note">
              Jupiter is quoted after withdrawal. If removing this position eliminates the route, tokens remain safe in the wallet for retry.
            </p>
            <div className="dialog-actions">
              <button type="button" className="secondary-action" disabled={busy} onClick={onCancelPreview}>Cancel</button>
              <button type="button" className="danger-action" disabled={busy} onClick={onConfirmExit}>
                {busy ? "Withdrawing…" : "Withdraw and sell"}
              </button>
            </div>
          </section>
        </div>
      )}
    </aside>
  );
}

function PositionDetail({
  position,
  activeExit,
  busy,
  onPreview,
  onResumeExit,
  onRetrySale
}: {
  position: PositionView;
  activeExit?: ExitStatusView;
  busy: boolean;
  onPreview(): void;
  onResumeExit(id: string): void;
  onRetrySale(id: string): void;
}) {
  const awaiting = activeExit?.phase === "withdrawn-awaiting-route";
  const retryableSale = Boolean(activeExit?.canRetrySale || awaiting);
  const resumableExit = Boolean(activeExit?.canResumeExit);
  const manualReview = activeExit?.phase === "failed" && !retryableSale && !resumableExit;
  return (
    <div className="position-detail">
      <div className="position-status-line">
        <span className="live-dot" aria-hidden="true" />
        <span>Active position</span>
      </div>
      <h3 title={position.tokenMint}>{shortAddress(position.tokenMint)}</h3>
      <p className="position-address" title={position.positionPublicKey}>{shortAddress(position.positionPublicKey)}</p>

      <div className="position-balance">
        <span>Position inventory</span>
        <strong>{compactAmount(position.amounts.tokenUi)}</strong>
        <small>token X</small>
      </div>

      <dl className="position-facts">
        <Fact label="SOL in position" value={`${position.amounts.solUi} SOL`} />
        <Fact label="Unclaimed token fees" value={position.fees.tokenUi} />
        <Fact label="Unclaimed SOL fees" value={`${position.fees.solUi} SOL`} />
        <Fact label="Active / range bins" value={`${position.activeBinId} · ${position.lowerBinId}→${position.upperBinId}`} />
        {position.launch?.feeBps && <Fact label="Fee" value={`${position.launch.feeBps / 100}%`} />}
        {position.launch?.binStep && <Fact label="Bin step" value={String(position.launch.binStep)} />}
        {position.launch?.poolAction && (
          <Fact
            label="Pool source"
            value={position.launch.poolAction === "created" ? "Created by this launch" : "Existing pool reused"}
          />
        )}
        {position.launch?.launchCostStatus && (
          <Fact label="Total launch cost" value={positionLaunchCost(position)} />
        )}
      </dl>

      <div className="rail-addresses">
        <Address label="Pool" value={position.poolAddress} />
        <Address label="Position" value={position.positionPublicKey} />
      </div>

      {activeExit && (
        <div className={`exit-status ${awaiting ? "exit-status-warning" : ""}`}>
          <strong>{exitPhaseLabel(activeExit.phase)}</strong>
          {activeExit.message && <p>{activeExit.message}</p>}
          {(retryableSale || resumableExit) && activeExit && (
            <button
              type="button"
              className="secondary-action"
              disabled={busy}
              onClick={() => resumableExit ? onResumeExit(activeExit.id) : onRetrySale(activeExit.id)}
            >
              {busy ? "Checking chain…" : resumableExit ? "Resume exit" : "Retry sale"}
            </button>
          )}
        </div>
      )}

      {!retryableSale && !resumableExit && !manualReview && (
        <button type="button" className="danger-action sell-all-action" disabled={busy} onClick={onPreview}>
          {busy ? "Preparing…" : "Sell all"}
        </button>
      )}
      {manualReview && <p className="notice notice-error">Automatic retry is blocked. Inspect the wallet and exit record before taking another action.</p>}
      <p className="rail-footnote">Selected position only · pre-existing wallet inventory stays untouched.</p>
    </div>
  );
}

function EmptyRail() {
  return (
    <div className="rail-empty">
      <div className="rail-empty-icon" aria-hidden="true">↯</div>
      <h3>No open position selected</h3>
      <p>Paste a token CA and launch, or refresh to restore positions owned by this local wallet.</p>
      <ul className="readiness-list">
        <li><span>✓</span> Local wallet loaded</li>
        <li><span>✓</span> Mainnet launcher ready</li>
        <li><span>✓</span> Refresh is read-only</li>
      </ul>
    </div>
  );
}

function Fact({ label, value }: { label: string; value: string }) {
  return <div><dt>{label}</dt><dd>{value}</dd></div>;
}

function Address({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <span>{label}</span>
      <code title={value}>{shortAddress(value)}</code>
    </div>
  );
}

function newestExit(exits: ExitStatusView[], positionPublicKey: string) {
  return exits
    .filter((exit) => exit.positionPublicKey === positionPublicKey)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
}

function exitPhaseLabel(phase: string) {
  if (phase === "complete") return "Withdrawn and sold";
  if (phase === "withdrawn-awaiting-route") return "Withdrawn; awaiting route";
  if (phase === "failed") return "Exit paused";
  return `Exit · ${phase.replaceAll("-", " ")}`;
}

function shortAddress(value: string) {
  return value.length > 18 ? `${value.slice(0, 8)}…${value.slice(-6)}` : value;
}

function compactAmount(value: string) {
  const [whole, fraction = ""] = value.split(".");
  if (whole.length > 9) return `${whole.slice(0, -6)}.${whole.slice(-6, -3)}m`;
  return fraction ? `${whole}.${fraction.slice(0, 6)}` : whole;
}

function positionLaunchCost(position: PositionView) {
  const launch = position.launch;
  if (launch?.launchCostStatus === "complete" && launch.totalLaunchCostSol !== undefined) {
    return `${launch.totalLaunchCostSol} SOL`;
  }
  const missing = launch?.missingLaunchTransactions ?? 0;
  if (missing === 1) return "Cost incomplete · 1 transaction unavailable";
  if (missing > 1) return `Cost incomplete · ${missing} transactions unavailable`;
  return "Cost incomplete · transaction history unavailable";
}
