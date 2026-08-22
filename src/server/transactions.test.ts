import { ComputeBudgetProgram, Keypair, SystemProgram, Transaction, TransactionInstruction } from "@solana/web3.js";
import bs58 from "bs58";
import { describe, expect, it, vi } from "vitest";

import {
  TransactionConfirmationError,
  TransactionConfirmationUnknownError,
  TransactionSubmissionUnknownError,
  TransactionSimulationError,
  sendAcceleratedLegacyTransaction,
  sendAndConfirmLegacyTransaction,
  simulateLegacyTransaction
} from "./transactions.js";

function transferTransaction(wallet: Keypair) {
  return new Transaction().add(
    SystemProgram.transfer({
      fromPubkey: wallet.publicKey,
      toPubkey: Keypair.generate().publicKey,
      lamports: 1
    })
  );
}

describe("legacy transaction helpers", () => {
  it("signs and simulates with a fresh blockhash before reporting fee/logs", async () => {
    const wallet = Keypair.generate();
    const blockhash = Keypair.generate().publicKey.toBase58();
    const connection = {
      getLatestBlockhash: vi.fn().mockResolvedValue({ blockhash, lastValidBlockHeight: 10 }),
      simulateTransaction: vi.fn().mockResolvedValue({
        value: { err: null, logs: ["Program log: ok"], unitsConsumed: 42 }
      }),
      getFeeForMessage: vi.fn().mockResolvedValue({ value: 5000 })
    };

    const result = await simulateLegacyTransaction(
      connection as never,
      transferTransaction(wallet),
      [wallet]
    );

    expect(result).toEqual({ feeLamports: 5000, logs: ["Program log: ok"], unitsConsumed: 42 });
    expect(connection.simulateTransaction).toHaveBeenCalledOnce();
  });

  it("throws structured simulation errors with program logs", async () => {
    const wallet = Keypair.generate();
    const connection = {
      getLatestBlockhash: vi.fn().mockResolvedValue({
        blockhash: Keypair.generate().publicKey.toBase58(),
        lastValidBlockHeight: 10
      }),
      simulateTransaction: vi.fn().mockResolvedValue({
        value: { err: { InstructionError: [0, "Custom"] }, logs: ["Program log: rejected"] }
      }),
      getFeeForMessage: vi.fn()
    };

    await expect(
      simulateLegacyTransaction(connection as never, transferTransaction(wallet), [wallet])
    ).rejects.toEqual(
      expect.objectContaining({
        code: "SIMULATION_FAILED",
        logs: ["Program log: rejected"]
      })
    );
    await expect(
      simulateLegacyTransaction(connection as never, transferTransaction(wallet), [wallet])
    ).rejects.toBeInstanceOf(TransactionSimulationError);
  });

  it("submits raw bytes and confirms the exact fresh blockhash strategy", async () => {
    const wallet = Keypair.generate();
    const latest = {
      blockhash: Keypair.generate().publicKey.toBase58(),
      lastValidBlockHeight: 123
    };
    const connection = {
      getLatestBlockhash: vi.fn().mockResolvedValue(latest),
      sendRawTransaction: vi.fn().mockResolvedValue("test-signature"),
      confirmTransaction: vi.fn().mockResolvedValue({ value: { err: null } })
    };

    const signature = await sendAndConfirmLegacyTransaction(
      connection as never,
      transferTransaction(wallet),
      [wallet]
    );

    expect(signature).toBe("test-signature");
    expect(connection.confirmTransaction).toHaveBeenCalledWith(
      { ...latest, signature: "test-signature" },
      "confirmed"
    );
  });

  it("does not report success when confirmation contains an on-chain error", async () => {
    const wallet = Keypair.generate();
    const connection = {
      getLatestBlockhash: vi.fn().mockResolvedValue({
        blockhash: Keypair.generate().publicKey.toBase58(),
        lastValidBlockHeight: 123
      }),
      sendRawTransaction: vi.fn().mockResolvedValue("failed-signature"),
      confirmTransaction: vi.fn().mockResolvedValue({ value: { err: "failed" } })
    };

    await expect(
      sendAndConfirmLegacyTransaction(connection as never, transferTransaction(wallet), [wallet])
    ).rejects.toBeInstanceOf(TransactionConfirmationError);
  });

  it("preserves the submitted signature when RPC confirmation is unavailable", async () => {
    const wallet = Keypair.generate();
    const connection = {
      getLatestBlockhash: vi.fn().mockResolvedValue({
        blockhash: Keypair.generate().publicKey.toBase58(),
        lastValidBlockHeight: 321
      }),
      sendRawTransaction: vi.fn().mockResolvedValue("unknown-signature"),
      confirmTransaction: vi.fn().mockRejectedValue(new Error("RPC timed out"))
    };

    await expect(
      sendAndConfirmLegacyTransaction(connection as never, transferTransaction(wallet), [wallet])
    ).rejects.toMatchObject({
      code: "CONFIRMATION_UNKNOWN",
      signature: "unknown-signature",
      lastValidBlockHeight: 321
    });
  });

  it("preserves the deterministic signature when RPC submission acknowledgement is lost", async () => {
    const wallet = Keypair.generate();
    const connection = {
      getLatestBlockhash: vi.fn().mockResolvedValue({
        blockhash: Keypair.generate().publicKey.toBase58(),
        lastValidBlockHeight: 654
      }),
      sendRawTransaction: vi.fn().mockRejectedValue(new Error("RPC response lost")),
      confirmTransaction: vi.fn()
    };

    await expect(
      sendAndConfirmLegacyTransaction(connection as never, transferTransaction(wallet), [wallet])
    ).rejects.toMatchObject({
      code: "SUBMISSION_UNKNOWN",
      signature: expect.any(String),
      lastValidBlockHeight: 654
    });
    expect(connection.confirmTransaction).not.toHaveBeenCalled();
  });

  it("simulates the final accelerated transaction bytes before sending those exact bytes", async () => {
    const wallet = Keypair.generate();
    const latest = {
      blockhash: Keypair.generate().publicKey.toBase58(),
      lastValidBlockHeight: 123
    };
    let finalSimulated = new Uint8Array();
    const firstPrograms: string[] = [];
    const events: string[] = [];
    const connection = {
      getLatestBlockhash: vi.fn().mockResolvedValue(latest),
      simulateTransaction: vi.fn().mockImplementation(async (transaction: Transaction) => {
        events.push("simulate");
        if (firstPrograms.length === 0) {
          firstPrograms.push(...transaction.instructions.map((instruction) => instruction.programId.toBase58()));
        }
        finalSimulated = transaction.serialize();
        return { value: { err: null, logs: ["ok"], unitsConsumed: 100_000 } };
      }),
      confirmTransaction: vi.fn().mockResolvedValue({ value: { err: null } })
    };
    const sent: Uint8Array[] = [];
    const jito = {
      tipAccount: vi.fn().mockResolvedValue(Keypair.generate().publicKey.toBase58()),
      tipFloorSol: vi.fn(),
      sendBundle: vi.fn(),
      sendTransaction: vi.fn().mockImplementation(async (bytes: Uint8Array) => {
        events.push("send");
        sent.push(bytes);
        const transaction = Transaction.from(bytes);
        return bs58.encode(transaction.signature!);
      })
    };

    const accelerationFor = vi.fn().mockResolvedValue({
      computeUnitLimit: 110_000,
      computeUnitPriceMicroLamports: 50_000,
      priorityFeeLamports: 5_500,
      jitoTipLamports: 2_000_000,
      totalAccelerationLamports: 2_005_500,
      usesEmergencyBudget: false
    });
    const reserveAcceleration = vi.fn().mockImplementation(async () => {
      events.push("reserve");
    });
    const result = await sendAcceleratedLegacyTransaction(
      connection as never,
      transferTransaction(wallet),
      [wallet],
      {
        jito,
        accelerationFor,
        remainingAccelerationLamports: () => 300_000_000,
        reserveAcceleration
      }
    );

    expect(connection.simulateTransaction).toHaveBeenCalledTimes(2);
    expect(firstPrograms[0]).toBe(ComputeBudgetProgram.programId.toBase58());
    expect(sent).toHaveLength(1);
    expect(Buffer.from(sent[0]).equals(Buffer.from(finalSimulated))).toBe(true);
    expect(accelerationFor).toHaveBeenCalledWith(100_000, expect.any(Array), 300_000_000);
    expect(reserveAcceleration).toHaveBeenCalledWith(2_005_500);
    expect(events).toEqual(["simulate", "simulate", "reserve", "send"]);
    expect(result).toMatchObject({ submissionRoute: "jito-transaction", acceleration: { jitoTipLamports: 2_000_000 } });
    expect(result.costSignatures).toEqual([result.signature]);
    expect(connection.confirmTransaction).toHaveBeenCalledWith(
      { ...latest, signature: result.signature },
      "confirmed"
    );
  });

  it("uses a separate atomic Jito tip transaction when an embedded tip exceeds packet size", async () => {
    const wallet = Keypair.generate();
    const latest = { blockhash: Keypair.generate().publicKey.toBase58(), lastValidBlockHeight: 123 };
    const oversizedWithTip = new Transaction();
    for (let index = 0; index < 12; index += 1) {
      oversizedWithTip.add(new TransactionInstruction({
        programId: SystemProgram.programId,
        keys: [],
        data: Buffer.alloc(80, index)
      }));
    }
    const connection = {
      getLatestBlockhash: vi.fn().mockResolvedValue(latest),
      simulateTransaction: vi.fn().mockResolvedValue({ value: { err: null, logs: [], unitsConsumed: 100_000 } }),
      confirmTransaction: vi.fn().mockResolvedValue({ value: { err: null } })
    };
    const events: string[] = [];
    const jito = {
      tipAccount: vi.fn().mockResolvedValue(Keypair.generate().publicKey.toBase58()),
      tipFloorSol: vi.fn(),
      sendTransaction: vi.fn(),
      sendBundle: vi.fn().mockImplementation(async () => {
        events.push("bundle");
        return "bundle-id";
      })
    };

    const result = await sendAcceleratedLegacyTransaction(
      connection as never,
      oversizedWithTip,
      [wallet],
      {
        jito,
        accelerationFor: vi.fn().mockResolvedValue({
          computeUnitLimit: 110_000,
          computeUnitPriceMicroLamports: 50_000,
          priorityFeeLamports: 5_500,
          jitoTipLamports: 2_000_000,
          totalAccelerationLamports: 2_005_500,
          usesEmergencyBudget: false
        }),
        remainingAccelerationLamports: () => 300_000_000,
        reserveAcceleration: vi.fn().mockImplementation(async () => {
          events.push("reserve");
        })
      }
    );

    expect(result.submissionRoute).toBe("jito-bundle");
    expect(result.costSignatures).toHaveLength(2);
    expect(result.costSignatures[0]).toBe(result.signature);
    expect(result.costSignatures[1]).not.toBe(result.signature);
    expect(jito.sendTransaction).not.toHaveBeenCalled();
    expect(jito.sendBundle).toHaveBeenCalledWith([
      expect.any(Uint8Array),
      expect.any(Uint8Array)
    ]);
    expect(connection.simulateTransaction).toHaveBeenCalledTimes(3);
    expect(events).toEqual(["reserve", "bundle"]);
  });

  it("preserves the submitted signature when RPC confirmation is unavailable", async () => {
    const wallet = Keypair.generate();
    const connection = {
      getLatestBlockhash: vi.fn().mockResolvedValue({
        blockhash: Keypair.generate().publicKey.toBase58(),
        lastValidBlockHeight: 123
      }),
      simulateTransaction: vi.fn().mockResolvedValue({ value: { err: null, logs: [], unitsConsumed: 10 } }),
      confirmTransaction: vi.fn().mockRejectedValue(new Error("RPC timeout"))
    };
    const jito = {
      tipAccount: vi.fn().mockResolvedValue(Keypair.generate().publicKey.toBase58()),
      tipFloorSol: vi.fn(),
      sendBundle: vi.fn(),
      sendTransaction: vi.fn().mockImplementation(async (bytes: Uint8Array) =>
        bs58.encode(Transaction.from(bytes).signature!))
    };

    const promise = sendAcceleratedLegacyTransaction(
      connection as never,
      transferTransaction(wallet),
      [wallet],
      {
        jito,
        accelerationFor: vi.fn().mockResolvedValue({
          computeUnitLimit: 100,
          computeUnitPriceMicroLamports: 0,
          priorityFeeLamports: 0,
          jitoTipLamports: 1_000,
          totalAccelerationLamports: 1_000,
          usesEmergencyBudget: false
        }),
        remainingAccelerationLamports: () => 300_000_000,
        reserveAcceleration: vi.fn()
      }
    );

    await expect(promise).rejects.toBeInstanceOf(TransactionConfirmationUnknownError);
    await expect(promise).rejects.toMatchObject({
      code: "CONFIRMATION_UNKNOWN",
      signature: expect.any(String),
      lastValidBlockHeight: 123
    });
  });

  it("preserves the signed signature when Jito submission acknowledgement is unavailable", async () => {
    const wallet = Keypair.generate();
    const connection = {
      getLatestBlockhash: vi.fn().mockResolvedValue({
        blockhash: Keypair.generate().publicKey.toBase58(),
        lastValidBlockHeight: 456
      }),
      simulateTransaction: vi.fn().mockResolvedValue({ value: { err: null, logs: [], unitsConsumed: 10 } }),
      confirmTransaction: vi.fn()
    };
    const jito = {
      tipAccount: vi.fn().mockResolvedValue(Keypair.generate().publicKey.toBase58()),
      tipFloorSol: vi.fn(),
      sendBundle: vi.fn(),
      sendTransaction: vi.fn().mockRejectedValue(new Error("Jito timeout"))
    };

    await expect(sendAcceleratedLegacyTransaction(
      connection as never,
      transferTransaction(wallet),
      [wallet],
      {
        jito,
        accelerationFor: vi.fn().mockResolvedValue({
          computeUnitLimit: 100,
          computeUnitPriceMicroLamports: 0,
          priorityFeeLamports: 0,
          jitoTipLamports: 1_000,
          totalAccelerationLamports: 1_000,
          usesEmergencyBudget: false
        }),
        remainingAccelerationLamports: () => 300_000_000,
        reserveAcceleration: vi.fn()
      }
    )).rejects.toMatchObject({
      code: "SUBMISSION_UNKNOWN",
      signature: expect.any(String),
      lastValidBlockHeight: 456
    });
    expect(TransactionSubmissionUnknownError).toBeTypeOf("function");
  });
});
