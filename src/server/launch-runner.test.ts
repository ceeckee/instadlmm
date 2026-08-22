import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Keypair } from "@solana/web3.js";
import { describe, expect, it, vi } from "vitest";

import { buildLaunchPlan } from "../domain/launch-plan.js";
import { LaunchJournal, createLaunchId } from "./launch-journal.js";
import { runLaunch } from "./launch-runner.js";

const plan = buildLaunchPlan({
  network: "devnet",
  tokenMint: Keypair.generate().publicKey.toBase58(),
  tokenDecimals: 6,
  walletTokenBalanceRaw: "1000000000",
  amountUi: "100",
  initialPriceSol: "0.000001",
  rangePercent: 500,
  feeBps: 100,
  binStep: 125
});

function fakeClient(poolExists = false) {
  return {
    poolAddress: vi.fn().mockReturnValue("Pool111111111111111111111111111111111111111"),
    poolExists: vi.fn().mockResolvedValue(poolExists),
    assertPoolCompatible: vi.fn().mockResolvedValue(undefined),
    createPool: vi.fn().mockResolvedValue("sig-pool"),
    ensurePosition: vi.fn().mockResolvedValue({
      positionPublicKey: "Position11111111111111111111111111111111111",
      signature: "sig-position"
    }),
    depositLiquidity: vi.fn().mockImplementation(async ({ onConfirmed }) => {
      await onConfirmed(0, "sig-liquidity-0", 2);
      await onConfirmed(1, "sig-liquidity-1", 2);
    }),
    verifyLaunch: vi.fn().mockResolvedValue(undefined)
    ,reconcileSubmission: vi.fn().mockResolvedValue("expired" as const)
  };
}

describe("runLaunch", () => {
  it("shares and journals one acceleration budget across every launch phase", async () => {
    const root = await mkdtemp(join(tmpdir(), "instadlmm-runner-"));
    const journal = new LaunchJournal(root);
    const client = fakeClient(false);
    client.createPool.mockImplementationOnce(async (_plan, _wallet, budget) => {
      expect(budget.remainingLamports()).toBe(100_000_000);
      await budget.reserveLamports(30_000_000);
      return "sig-pool";
    });
    client.ensurePosition.mockImplementationOnce(async ({ accelerationBudget }) => {
      expect(accelerationBudget.remainingLamports()).toBe(70_000_000);
      await accelerationBudget.reserveLamports(30_000_000);
      return {
        positionPublicKey: "Position11111111111111111111111111111111111",
        signature: "sig-position"
      };
    });
    client.depositLiquidity.mockImplementationOnce(async ({ accelerationBudget, onConfirmed }) => {
      expect(accelerationBudget.remainingLamports()).toBe(40_000_000);
      await accelerationBudget.reserveLamports(40_000_000);
      await onConfirmed(0, "sig-liquidity", 1);
    });

    const result = await runLaunch(plan, Keypair.generate(), client, journal, 100_000_000);

    expect(result.accelerationReservedLamports).toBe(100_000_000);
  });

  it("restores the remaining acceleration budget from a resumable journal", async () => {
    const root = await mkdtemp(join(tmpdir(), "instadlmm-runner-"));
    const journal = new LaunchJournal(root);
    const id = createLaunchId(plan as unknown as Record<string, unknown>);
    await journal.create(id, plan as unknown as Record<string, unknown>);
    await journal.transition(id, "pool-created", {
      poolAddress: "Pool111111111111111111111111111111111111111",
      poolCreateSignature: "existing-signature",
      accelerationReservedLamports: 25_000_000
    });
    await journal.fail(id, "pool-created", new Error("position failed"));
    const client = fakeClient(true);
    client.ensurePosition.mockImplementationOnce(async ({ accelerationBudget }) => {
      expect(accelerationBudget.remainingLamports()).toBe(75_000_000);
      return {
        positionPublicKey: "Position11111111111111111111111111111111111",
        signature: "sig-position"
      };
    });

    await runLaunch(plan, Keypair.generate(), client, journal, 100_000_000);
  });

  it("rejects a reservation above the remaining launch budget", async () => {
    const root = await mkdtemp(join(tmpdir(), "instadlmm-runner-"));
    const journal = new LaunchJournal(root);
    const client = fakeClient(false);
    client.createPool.mockImplementationOnce(async (_plan, _wallet, budget) => {
      await budget.reserveLamports(100_000_001);
      return "sig-pool";
    });

    await expect(
      runLaunch(plan, Keypair.generate(), client, journal, 100_000_000)
    ).rejects.toMatchObject({
      code: "ACCELERATION_LIMIT_EXCEEDED",
      message: expect.stringContaining("0.1 SOL")
    });
  });

  it("rejects any launch-wide acceleration budget above the absolute 0.1 SOL ceiling", async () => {
    const root = await mkdtemp(join(tmpdir(), "instadlmm-runner-"));
    const journal = new LaunchJournal(root);
    const client = fakeClient(false);

    await expect(
      runLaunch(plan, Keypair.generate(), client, journal, 100_000_001)
    ).rejects.toMatchObject({ code: "ACCELERATION_LIMIT_EXCEEDED" });
    expect(client.poolExists).not.toHaveBeenCalled();
    expect(client.createPool).not.toHaveBeenCalled();
  });

  it("journals pool, position, every liquidity signature, and completion", async () => {
    const root = await mkdtemp(join(tmpdir(), "instadlmm-runner-"));
    const journal = new LaunchJournal(root);
    const client = fakeClient(false);
    const result = await runLaunch(plan, Keypair.generate(), client, journal);

    expect(result.phase).toBe("complete");
    expect(result.poolAction).toBe("created");
    expect(result.poolCreateSignature).toBe("sig-pool");
    expect(result.positionCreateSignature).toBe("sig-position");
    expect(result.liquiditySignatures).toEqual(["sig-liquidity-0", "sig-liquidity-1"]);
    expect(result.completedLiquidityTransactions).toBe(2);
    expect(client.verifyLaunch).toHaveBeenCalledOnce();
  });

  it("journals every cost-bearing signature from direct and bundled submissions", async () => {
    const root = await mkdtemp(join(tmpdir(), "instadlmm-runner-"));
    const journal = new LaunchJournal(root);
    const client = fakeClient(false);
    client.createPool.mockResolvedValueOnce({
      signature: "sig-pool",
      costSignatures: ["sig-pool", "sig-pool-tip"]
    });
    client.ensurePosition.mockResolvedValueOnce({
      positionPublicKey: "Position11111111111111111111111111111111111",
      signature: "sig-position",
      costSignatures: ["sig-position"]
    });
    client.depositLiquidity.mockImplementationOnce(async ({ onConfirmed }) => {
      await onConfirmed(0, "sig-liquidity", 1, ["sig-liquidity", "sig-liquidity-tip"]);
    });

    const result = await runLaunch(plan, Keypair.generate(), client, journal);

    expect(result.costSignatures).toEqual([
      "sig-pool",
      "sig-pool-tip",
      "sig-position",
      "sig-liquidity",
      "sig-liquidity-tip"
    ]);
  });

  it("reuses a compatible existing pool and continues with a new position", async () => {
    const root = await mkdtemp(join(tmpdir(), "instadlmm-runner-"));
    const journal = new LaunchJournal(root);
    const client = fakeClient(true);

    const result = await runLaunch(plan, Keypair.generate(), client, journal);

    expect(result.phase).toBe("complete");
    expect(result.poolAction).toBe("reused");
    expect(client.assertPoolCompatible).toHaveBeenCalledWith(
      plan,
      "Pool111111111111111111111111111111111111111"
    );
    expect(client.createPool).not.toHaveBeenCalled();
    expect(client.ensurePosition).toHaveBeenCalledOnce();
  });

  it("stops before position creation when the existing pool is incompatible", async () => {
    const root = await mkdtemp(join(tmpdir(), "instadlmm-runner-"));
    const journal = new LaunchJournal(root);
    const client = fakeClient(true);
    client.assertPoolCompatible.mockRejectedValueOnce(Object.assign(
      new Error("Existing pool fee does not match."),
      { code: "POOL_CONFIGURATION_MISMATCH", statusCode: 409 }
    ));

    await expect(runLaunch(plan, Keypair.generate(), client, journal)).rejects.toMatchObject({
      code: "POOL_CONFIGURATION_MISMATCH"
    });
    expect(client.createPool).not.toHaveBeenCalled();
    expect(client.ensurePosition).not.toHaveBeenCalled();
  });

  it("resumes after pool creation without trying to create the deterministic pool again", async () => {
    const root = await mkdtemp(join(tmpdir(), "instadlmm-runner-"));
    const journal = new LaunchJournal(root);
    const id = createLaunchId(plan as unknown as Record<string, unknown>);
    await journal.create(id, plan as unknown as Record<string, unknown>);
    await journal.transition(id, "pool-created", {
      poolAddress: "Pool111111111111111111111111111111111111111",
      poolCreateSignature: "existing-signature"
    });
    await journal.fail(id, "pool-created", new Error("position failed"));
    const client = fakeClient(true);

    const result = await runLaunch(plan, Keypair.generate(), client, journal);

    expect(result.phase).toBe("complete");
    expect(client.createPool).not.toHaveBeenCalled();
    expect(client.ensurePosition).toHaveBeenCalled();
  });

  it("records the exact resumable phase when an on-chain step fails", async () => {
    const root = await mkdtemp(join(tmpdir(), "instadlmm-runner-"));
    const journal = new LaunchJournal(root);
    const client = fakeClient(false);
    client.ensurePosition.mockRejectedValueOnce(new Error("position simulation failed"));

    await expect(runLaunch(plan, Keypair.generate(), client, journal)).rejects.toThrow(
      "position simulation failed"
    );
    const id = createLaunchId(plan as unknown as Record<string, unknown>);
    const record = await journal.read(id);
    expect(record).toMatchObject({ phase: "failed", resumeFrom: "pool-created" });
  });

  it("reconciles a confirmed ambiguous liquidity signature before sending the next chunk", async () => {
    const root = await mkdtemp(join(tmpdir(), "instadlmm-runner-"));
    const journal = new LaunchJournal(root);
    const id = createLaunchId(plan as unknown as Record<string, unknown>);
    await journal.create(id, plan as unknown as Record<string, unknown>);
    await journal.transition(id, "pool-created", { poolAddress: "Pool111111111111111111111111111111111111111" });
    await journal.transition(id, "position-created", { positionPublicKey: "Position11111111111111111111111111111111111" });
    await journal.transition(id, "depositing", { completedLiquidityTransactions: 0, totalLiquidityTransactions: 2 });
    await journal.fail(id, "depositing", Object.assign(new Error("unknown"), {
      code: "SUBMISSION_UNKNOWN",
      signature: "ambiguous-liquidity-signature",
      lastValidBlockHeight: 123,
      liquidityIndex: 0,
      totalLiquidityTransactions: 2
    }));
    const client = fakeClient(true);
    client.reconcileSubmission.mockResolvedValue("confirmed");

    const result = await runLaunch(plan, Keypair.generate(), client, journal);

    expect(client.depositLiquidity).toHaveBeenCalledWith(expect.objectContaining({ skipConfirmed: 1 }));
    expect(result.liquiditySignatures).toContain("ambiguous-liquidity-signature");
  });

  it("does not resend while an ambiguous signed transaction can still land", async () => {
    const root = await mkdtemp(join(tmpdir(), "instadlmm-runner-"));
    const journal = new LaunchJournal(root);
    const id = createLaunchId(plan as unknown as Record<string, unknown>);
    await journal.create(id, plan as unknown as Record<string, unknown>);
    await journal.fail(id, "planned", Object.assign(new Error("unknown"), {
      code: "SUBMISSION_UNKNOWN",
      signature: "pending-signature",
      lastValidBlockHeight: 999
    }));
    const client = fakeClient(false);
    client.reconcileSubmission.mockResolvedValue("pending");

    await expect(runLaunch(plan, Keypair.generate(), client, journal)).rejects.toMatchObject({
      code: "SUBMISSION_PENDING"
    });
    expect(client.createPool).not.toHaveBeenCalled();
  });

  it("journals the generated position address before an ambiguous position submission", async () => {
    const root = await mkdtemp(join(tmpdir(), "instadlmm-runner-"));
    const journal = new LaunchJournal(root);
    const client = fakeClient(false);
    const preparedPosition = "PositionPrepared1111111111111111111111111111111";
    client.ensurePosition.mockImplementationOnce(async ({ onPrepared }) => {
      await onPrepared?.(preparedPosition);
      throw Object.assign(new Error("unknown"), {
        code: "SUBMISSION_UNKNOWN",
        signature: "position-signature",
        lastValidBlockHeight: 123
      });
    });

    await expect(runLaunch(plan, Keypair.generate(), client, journal)).rejects.toThrow("unknown");
    const id = createLaunchId(plan as unknown as Record<string, unknown>);
    await expect(journal.read(id)).resolves.toMatchObject({
      phase: "failed",
      resumeFrom: "pool-created",
      positionPublicKey: preparedPosition,
      lastError: { signature: "position-signature" }
    });
  });
});
