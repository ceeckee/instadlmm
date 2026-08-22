import type { PlanView } from "../api.js";

export function BinLadder({ plan }: { plan: PlanView }) {
  return (
    <section className="ladder" aria-labelledby="ladder-title">
      <div className="section-heading">
        <h2 id="ladder-title">Ask ladder</h2>
        <span className="mono">{plan.binCount} bins</span>
      </div>
      <div className="ladder-track" aria-hidden="true">
        <span className="ladder-fill" />
        <span className="ladder-mark ladder-mark-start" />
        <span className="ladder-mark ladder-mark-end" />
      </div>
      <div className="ladder-values">
        <div>
          <span>Active bin {plan.activeBinId}</span>
          <strong className="mono">{plan.actualInitialPriceSol} SOL</strong>
        </div>
        <div className="align-end">
          <span>Upper bin {plan.maxBinId}</span>
          <strong className="mono">{plan.actualUpperPriceSol} SOL</strong>
        </div>
      </div>
    </section>
  );
}
