import { mkdtemp, readFile, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { ExitJournal } from "./exit-journal.js";

const scope = {
  walletPublicKey: "Wallet11111111111111111111111111111111111111",
  poolAddress: "Pool111111111111111111111111111111111111111",
  positionPublicKey: "Position11111111111111111111111111111111111",
  tokenMint: "Mint111111111111111111111111111111111111111",
  preBalanceRaw: "10"
};

describe("exit journal", () => {
  it("creates one active record per position and persists with private permissions", async () => {
    const root = await mkdtemp(join(tmpdir(), "instadlmm-exits-"));
    const journal = new ExitJournal(root);

    const first = await journal.createOrRead(scope);
    const duplicate = await journal.createOrRead(scope);
    const file = join(root, `${first.id}.json`);

    expect(duplicate.id).toBe(first.id);
    expect(first).toMatchObject({ phase: "planned", ...scope });
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    expect((await stat(root)).mode & 0o777).toBe(0o700);
  });

  it("persists legal progress and rejects an illegal jump to complete", async () => {
    const root = await mkdtemp(join(tmpdir(), "instadlmm-exits-"));
    const journal = new ExitJournal(root);
    const created = await journal.createOrRead(scope);

    await journal.transition(created.id, "withdrawing", {
      withdrawalSignatures: ["sig-remove"]
    });
    await expect(journal.transition(created.id, "complete")).rejects.toThrow(/transition/i);
    await journal.transition(created.id, "withdrawn", {
      postBalanceRaw: "50",
      sellAmountRaw: "40"
    });
    const prepared = await journal.transition(created.id, "swap-prepared", {
      swap: {
        requestId: "request-1",
        signedTransaction: "signed-secret-shaped-bytes",
        inputAmountRaw: "40",
        expectedOutputRaw: "900",
        minimumOutputRaw: "850",
        router: "iris",
        lastValidBlockHeight: 123
      }
    });

    expect(prepared.swap?.signedTransaction).toBe("signed-secret-shaped-bytes");
    await expect(journal.read(created.id)).resolves.toMatchObject({
      phase: "swap-prepared",
      sellAmountRaw: "40",
      swap: { requestId: "request-1" }
    });
  });

  it("finds the newest active exit and permits retryable no-route recovery", async () => {
    const root = await mkdtemp(join(tmpdir(), "instadlmm-exits-"));
    const journal = new ExitJournal(root);
    const created = await journal.createOrRead(scope);
    await journal.transition(created.id, "withdrawing");
    await journal.transition(created.id, "withdrawn", {
      postBalanceRaw: "50",
      sellAmountRaw: "40"
    });
    await journal.transition(created.id, "withdrawn-awaiting-route");

    await expect(journal.findActiveByPosition(scope.positionPublicKey)).resolves.toMatchObject({
      id: created.id,
      phase: "withdrawn-awaiting-route"
    });
    await expect(journal.transition(created.id, "swap-prepared", {
      swap: {
        requestId: "request-2",
        signedTransaction: "signed",
        inputAmountRaw: "40",
        expectedOutputRaw: "800",
        minimumOutputRaw: "750",
        router: "iris"
      }
    })).resolves.toMatchObject({ phase: "swap-prepared" });
  });

  it("redacts secret fields and 64-byte arrays from failures", async () => {
    const root = await mkdtemp(join(tmpdir(), "instadlmm-exits-"));
    const journal = new ExitJournal(root);
    const created = await journal.createOrRead(scope);
    const bytes = Array.from({ length: 64 }, (_, index) => index);

    await journal.fail(created.id, "planned", {
      privateKey: "never-write-this",
      secretKey: bytes,
      message: "failure"
    });
    const disk = await readFile(join(root, `${created.id}.json`), "utf8");

    expect(disk).not.toContain("never-write-this");
    expect(disk).not.toContain(bytes.join(","));
    expect(disk).toContain("[REDACTED]");
  });

  it("persists ambiguous withdrawal reconciliation coordinates", async () => {
    const root = await mkdtemp(join(tmpdir(), "instadlmm-exits-"));
    const journal = new ExitJournal(root);
    const created = await journal.createOrRead(scope);
    const error = Object.assign(new Error("confirmation unavailable"), {
      code: "CONFIRMATION_UNKNOWN",
      signature: "submitted-signature",
      lastValidBlockHeight: 456
    });

    await journal.fail(created.id, "withdrawing", error);

    await expect(journal.read(created.id)).resolves.toMatchObject({
      lastError: {
        code: "CONFIRMATION_UNKNOWN",
        signature: "submitted-signature",
        lastValidBlockHeight: 456
      }
    });
  });

  it("refreshes a planned balance baseline but freezes it once withdrawal starts", async () => {
    const root = await mkdtemp(join(tmpdir(), "instadlmm-exits-"));
    const journal = new ExitJournal(root);
    const created = await journal.createOrRead(scope);

    await expect(journal.refreshPlannedBaseline(created.id, "30")).resolves.toMatchObject({
      phase: "planned",
      preBalanceRaw: "30"
    });
    await journal.transition(created.id, "withdrawing");
    await expect(journal.refreshPlannedBaseline(created.id, "40")).rejects.toThrow(/planned/i);
  });
});
