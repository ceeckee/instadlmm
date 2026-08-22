import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  LaunchJournal,
  createLaunchId,
  redactSecrets
} from "./launch-journal.js";

const manifest = {
  network: "devnet",
  tokenMint: "Mint111111111111111111111111111111111111111",
  activeBinId: -100,
  maxBinId: 45,
  feeBps: 100,
  binStep: 125,
  amountRaw: "1000000"
};

describe("launch journal", () => {
  it("creates a stable ID from manifest values regardless of key order", () => {
    const reversed = Object.fromEntries(Object.entries(manifest).reverse());
    expect(createLaunchId(manifest)).toBe(createLaunchId(reversed));
  });

  it("persists confirmed phases and resumes a partial launch", async () => {
    const root = await mkdtemp(join(tmpdir(), "instadlmm-journal-"));
    const journal = new LaunchJournal(root);
    const id = createLaunchId(manifest);

    await journal.create(id, manifest);
    await journal.transition(id, "pool-created", {
      poolAddress: "Pool111111111111111111111111111111111111111",
      poolCreateSignature: "sig-create"
    });
    await journal.fail(id, "position-created", new Error("deposit simulation failed"));
    const resumed = await journal.resume(id);

    expect(resumed.phase).toBe("position-created");
    expect(resumed.poolCreateSignature).toBe("sig-create");
    expect(resumed.lastError).toBeUndefined();
  });

  it("persists acceleration reservations without advancing the launch phase", async () => {
    const root = await mkdtemp(join(tmpdir(), "instadlmm-journal-"));
    const journal = new LaunchJournal(root);
    const id = createLaunchId(manifest);

    await journal.create(id, manifest);
    const reserved = await journal.transition(id, "planned", {
      accelerationReservedLamports: 75_000_000
    });

    expect(reserved).toMatchObject({
      phase: "planned",
      accelerationReservedLamports: 75_000_000
    });
    await expect(journal.read(id)).resolves.toMatchObject({
      accelerationReservedLamports: 75_000_000
    });
  });

  it("persists launch accounting without changing the confirmed launch state", async () => {
    const root = await mkdtemp(join(tmpdir(), "instadlmm-journal-"));
    const journal = new LaunchJournal(root);
    const id = createLaunchId(manifest);

    await journal.create(id, manifest);
    await journal.transition(id, "pool-created", {
      poolAddress: "Pool111111111111111111111111111111111111111",
      poolAction: "created"
    });
    await journal.transition(id, "position-created", {
      positionPublicKey: "Position11111111111111111111111111111111111"
    });
    await journal.transition(id, "depositing");
    await journal.transition(id, "complete");

    const accounted = await journal.recordAccounting(id, {
      status: "complete",
      totalLamports: "12345",
      transactionCount: 3,
      missingTransactionCount: 0,
      calculatedAt: "2026-08-22T12:00:00.000Z"
    }, "created");

    expect(accounted).toMatchObject({
      id,
      phase: "complete",
      manifest,
      poolAction: "created",
      launchCost: {
        status: "complete",
        totalLamports: "12345",
        transactionCount: 3,
        missingTransactionCount: 0
      }
    });
  });

  it("never writes secret-key fields or 64-byte key arrays", async () => {
    const root = await mkdtemp(join(tmpdir(), "instadlmm-journal-"));
    const journal = new LaunchJournal(root);
    const id = createLaunchId(manifest);
    const secret = Array.from({ length: 64 }, (_, index) => index);

    await journal.create(id, manifest);
    await journal.fail(id, "planned", { secretKey: secret, message: "bad" });
    const onDisk = await readFile(join(root, `${id}.json`), "utf8");

    expect(onDisk).not.toContain(secret.join(","));
    expect(onDisk).toContain("[REDACTED]");
    expect(redactSecrets({ privateKey: "abc", safe: "yes" })).toEqual({
      privateKey: "[REDACTED]",
      safe: "yes"
    });
  });

  it("finds the latest resumable manifest for a token without returning complete launches", async () => {
    const root = await mkdtemp(join(tmpdir(), "instadlmm-journal-"));
    const journal = new LaunchJournal(root);
    const completeManifest = { ...manifest, network: "mainnet-beta", activeBinId: -101 };
    const partialManifest = { ...manifest, network: "mainnet-beta", activeBinId: -102, marketPrice: { priceSolPerToken: "0.1" } };
    const completeId = createLaunchId(completeManifest);
    const partialId = createLaunchId(partialManifest);
    await journal.create(completeId, completeManifest);
    await journal.transition(completeId, "pool-created");
    await journal.transition(completeId, "position-created");
    await journal.transition(completeId, "depositing");
    await journal.transition(completeId, "complete");
    await journal.create(partialId, partialManifest);
    await journal.transition(partialId, "pool-created", { poolCreateSignature: "sig" });
    await journal.fail(partialId, "pool-created", Object.assign(new Error("confirmation unknown"), {
      code: "CONFIRMATION_UNKNOWN",
      signature: "submitted-signature"
    }));

    await expect(journal.findResumableByTokenMint(manifest.tokenMint)).resolves.toMatchObject({
      id: partialId,
      phase: "failed",
      manifest: partialManifest,
      lastError: { code: "CONFIRMATION_UNKNOWN", signature: "submitted-signature" }
    });
  });

  it("lists launch records newest-first for safe position enrichment", async () => {
    const root = await mkdtemp(join(tmpdir(), "instadlmm-journal-"));
    const journal = new LaunchJournal(root);
    const older = { ...manifest, activeBinId: -200 };
    const newer = { ...manifest, activeBinId: -201 };
    const olderId = createLaunchId(older);
    const newerId = createLaunchId(newer);

    await journal.create(olderId, older);
    await new Promise((resolve) => setTimeout(resolve, 2));
    await journal.create(newerId, newer);

    const records = await journal.list();
    expect(records.map((record) => record.id)).toEqual([newerId, olderId]);
    expect(JSON.stringify(records)).not.toContain("privateKey");
  });
});
