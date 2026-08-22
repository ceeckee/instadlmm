import {
  ComputeBudgetProgram,
  PublicKey,
  SystemProgram,
  Transaction,
  type Connection,
  type Signer,
  type TransactionInstruction
} from "@solana/web3.js";
import bs58 from "bs58";

import { MAX_COMPUTE_UNIT_LIMIT, type AccelerationPlan } from "./acceleration.js";
import type { JitoTransport } from "./jito-client.js";

export interface SimulationSummary {
  feeLamports: number | null;
  logs: string[];
  unitsConsumed: number | null;
}

export class TransactionSimulationError extends Error {
  readonly code = "SIMULATION_FAILED";

  constructor(
    public readonly simulationError: unknown,
    public readonly logs: string[]
  ) {
    super("Transaction simulation failed. No transaction was submitted.");
    this.name = "TransactionSimulationError";
  }
}

export class TransactionConfirmationError extends Error {
  readonly code = "CONFIRMATION_FAILED";

  constructor(
    public readonly signature: string,
    public readonly confirmationError: unknown
  ) {
    super(`Transaction ${signature} was submitted but confirmation reported an error.`);
    this.name = "TransactionConfirmationError";
  }
}

export class TransactionConfirmationUnknownError extends Error {
  readonly code = "CONFIRMATION_UNKNOWN";

  constructor(
    public readonly signature: string,
    public readonly lastValidBlockHeight: number,
    public readonly costSignatures: string[] = [signature]
  ) {
    super(`Transaction ${signature} was submitted, but RPC confirmation is currently unavailable.`);
    this.name = "TransactionConfirmationUnknownError";
  }
}

export class TransactionSubmissionUnknownError extends Error {
  readonly code = "SUBMISSION_UNKNOWN";

  constructor(
    public readonly signature: string,
    public readonly lastValidBlockHeight: number,
    public readonly costSignatures: string[] = [signature]
  ) {
    super(`Transaction ${signature} was signed, but submission acknowledgement is unavailable.`);
    this.name = "TransactionSubmissionUnknownError";
  }
}

export interface AcceleratedTransactionDependencies {
  jito: JitoTransport;
  accelerationFor(
    unitsConsumed: number,
    lockedWritableAccounts: PublicKey[],
    remainingBudgetLamports: number
  ): Promise<AccelerationPlan>;
  remainingAccelerationLamports(): number;
  reserveAcceleration(lamports: number): Promise<void>;
}

export interface AcceleratedTransactionResult {
  signature: string;
  costSignatures: string[];
  submissionRoute: "jito-transaction" | "jito-bundle";
  acceleration: AccelerationPlan;
}

export async function simulateLegacyTransaction(
  connection: Connection,
  transaction: Transaction,
  signers: Signer[]
): Promise<SimulationSummary> {
  const latest = await prepareLegacyTransaction(connection, transaction, signers);
  const simulation = await connection.simulateTransaction(transaction);
  const logs = sanitizeLogs(simulation.value.logs ?? []);
  if (simulation.value.err) {
    throw new TransactionSimulationError(simulation.value.err, logs);
  }
  const fee = await connection.getFeeForMessage(transaction.compileMessage(), "confirmed");
  void latest;
  return {
    feeLamports: fee.value,
    logs,
    unitsConsumed: simulation.value.unitsConsumed ?? null
  };
}

export async function sendAndConfirmLegacyTransaction(
  connection: Connection,
  transaction: Transaction,
  signers: Signer[]
): Promise<string> {
  const latest = await prepareLegacyTransaction(connection, transaction, signers);
  const expectedSignature = transactionSignature(transaction);
  let signature: string;
  try {
    signature = await connection.sendRawTransaction(transaction.serialize(), {
      maxRetries: 3,
      preflightCommitment: "confirmed",
      skipPreflight: false
    });
  } catch {
    throw new TransactionSubmissionUnknownError(expectedSignature, latest.lastValidBlockHeight);
  }
  let confirmation;
  try {
    confirmation = await connection.confirmTransaction(
      { ...latest, signature },
      "confirmed"
    );
  } catch {
    throw new TransactionConfirmationUnknownError(signature, latest.lastValidBlockHeight);
  }
  if (confirmation.value.err) {
    throw new TransactionConfirmationError(signature, confirmation.value.err);
  }
  return signature;
}

export async function sendAcceleratedLegacyTransaction(
  connection: Connection,
  transaction: Transaction,
  signers: Signer[],
  dependencies: AcceleratedTransactionDependencies
): Promise<AcceleratedTransactionResult> {
  const latest = await prepareLegacyTransaction(connection, transaction, signers);
  const originalInstructions = withoutComputeBudget(transaction.instructions);
  transaction.instructions = [
    ComputeBudgetProgram.setComputeUnitLimit({ units: MAX_COMPUTE_UNIT_LIMIT }),
    ...originalInstructions
  ];
  transaction.sign(...signers);
  const probe = await simulatePreparedTransaction(connection, transaction);
  const acceleration = await dependencies.accelerationFor(
    probe.unitsConsumed ?? 1,
    writableAccounts(transaction, originalInstructions),
    dependencies.remainingAccelerationLamports()
  );
  const tipAccount = new PublicKey(await dependencies.jito.tipAccount());
  const priorityInstructions = computeBudgetInstructions(acceleration);
  const tipInstruction = SystemProgram.transfer({
    fromPubkey: signers[0].publicKey,
    toPubkey: tipAccount,
    lamports: acceleration.jitoTipLamports
  });

  transaction.instructions = [...priorityInstructions, ...originalInstructions, tipInstruction];
  transaction.sign(...signers);

  let directBytes: Uint8Array | undefined;
  try {
    directBytes = transaction.serialize();
  } catch (error) {
    if (!isTransactionTooLarge(error)) throw error;
  }

  if (directBytes) {
    await simulatePreparedTransaction(connection, transaction);
    await dependencies.reserveAcceleration(acceleration.totalAccelerationLamports);
    const expectedSignature = transactionSignature(transaction);
    let returnedSignature: string;
    try {
      returnedSignature = await dependencies.jito.sendTransaction(directBytes);
    } catch {
      throw new TransactionSubmissionUnknownError(expectedSignature, latest.lastValidBlockHeight, [expectedSignature]);
    }
    if (returnedSignature !== expectedSignature) {
      throw new TransactionSubmissionUnknownError(expectedSignature, latest.lastValidBlockHeight);
    }
    await confirmSubmittedTransaction(connection, latest, expectedSignature, [expectedSignature]);
    return {
      signature: expectedSignature,
      costSignatures: [expectedSignature],
      submissionRoute: "jito-transaction",
      acceleration
    };
  }

  transaction.instructions = [...priorityInstructions, ...originalInstructions];
  transaction.sign(...signers);
  const mainBytes = transaction.serialize();
  await simulatePreparedTransaction(connection, transaction);

  const tipTransaction = new Transaction({
    feePayer: signers[0].publicKey,
    blockhash: latest.blockhash,
    lastValidBlockHeight: latest.lastValidBlockHeight
  }).add(tipInstruction);
  tipTransaction.sign(signers[0]);
  const tipBytes = tipTransaction.serialize();
  const tipSignature = transactionSignature(tipTransaction);
  await simulatePreparedTransaction(connection, tipTransaction);
  await dependencies.reserveAcceleration(acceleration.totalAccelerationLamports);

  const signature = transactionSignature(transaction);
  try {
    await dependencies.jito.sendBundle([mainBytes, tipBytes]);
  } catch {
    throw new TransactionSubmissionUnknownError(
      signature,
      latest.lastValidBlockHeight,
      [signature, tipSignature]
    );
  }
  await confirmSubmittedTransaction(connection, latest, signature, [signature, tipSignature]);
  return {
    signature,
    costSignatures: [signature, tipSignature],
    submissionRoute: "jito-bundle",
    acceleration
  };
}

async function prepareLegacyTransaction(
  connection: Connection,
  transaction: Transaction,
  signers: Signer[]
) {
  if (signers.length === 0) throw new Error("At least one signer is required.");
  const latest = await connection.getLatestBlockhash("confirmed");
  transaction.feePayer = signers[0].publicKey;
  transaction.recentBlockhash = latest.blockhash;
  transaction.lastValidBlockHeight = latest.lastValidBlockHeight;
  transaction.sign(...signers);
  return latest;
}

async function simulatePreparedTransaction(
  connection: Connection,
  transaction: Transaction
): Promise<{ unitsConsumed: number | null }> {
  const simulation = await connection.simulateTransaction(transaction);
  const logs = sanitizeLogs(simulation.value.logs ?? []);
  if (simulation.value.err) {
    throw new TransactionSimulationError(simulation.value.err, logs);
  }
  return { unitsConsumed: simulation.value.unitsConsumed ?? null };
}

async function confirmSubmittedTransaction(
  connection: Connection,
  latest: { blockhash: string; lastValidBlockHeight: number },
  signature: string,
  costSignatures: string[]
): Promise<void> {
  let confirmation;
  try {
    confirmation = await connection.confirmTransaction({ ...latest, signature }, "confirmed");
  } catch {
    throw new TransactionConfirmationUnknownError(signature, latest.lastValidBlockHeight, costSignatures);
  }
  if (confirmation.value.err) {
    throw new TransactionConfirmationError(signature, confirmation.value.err);
  }
}

function withoutComputeBudget(instructions: TransactionInstruction[]): TransactionInstruction[] {
  return instructions.filter((instruction) => !instruction.programId.equals(ComputeBudgetProgram.programId));
}

function computeBudgetInstructions(acceleration: AccelerationPlan): TransactionInstruction[] {
  return [
    ComputeBudgetProgram.setComputeUnitLimit({ units: acceleration.computeUnitLimit }),
    ComputeBudgetProgram.setComputeUnitPrice({ microLamports: acceleration.computeUnitPriceMicroLamports })
  ];
}

function writableAccounts(
  transaction: Transaction,
  instructions: TransactionInstruction[]
): PublicKey[] {
  const values = [
    ...(transaction.feePayer ? [transaction.feePayer] : []),
    ...instructions.flatMap((instruction) =>
      instruction.keys.filter((key) => key.isWritable).map((key) => key.pubkey)
    )
  ];
  return [...new Map(values.map((value) => [value.toBase58(), value])).values()];
}

function transactionSignature(transaction: Transaction): string {
  if (!transaction.signature) throw new Error("Signed transaction is missing its fee-payer signature.");
  return bs58.encode(transaction.signature);
}

function isTransactionTooLarge(error: unknown): boolean {
  return error instanceof Error && /transaction too large/i.test(error.message);
}

function sanitizeLogs(logs: string[]): string[] {
  return logs.slice(-80).map((line) => line.slice(0, 500));
}
