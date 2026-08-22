import { randomBytes, randomUUID } from "node:crypto";
import { chmod, mkdir, readFile, readdir, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { redactSecrets } from "./launch-journal.js";

export type ExitActivePhase =
  | "planned"
  | "withdrawing"
  | "withdrawn"
  | "swap-prepared"
  | "swap-executing"
  | "withdrawn-awaiting-route";
export type ExitPhase = ExitActivePhase | "complete" | "failed";

export interface PersistedSwapOrder {
  requestId: string;
  signedTransaction: string;
  inputAmountRaw: string;
  expectedOutputRaw: string;
  minimumOutputRaw: string;
  router: string;
  lastValidBlockHeight?: number;
  expiresAt?: string;
}

export interface ExitJournalRecord {
  id: string;
  phase: ExitPhase;
  walletPublicKey: string;
  poolAddress: string;
  positionPublicKey: string;
  tokenMint: string;
  preBalanceRaw: string;
  postBalanceRaw?: string;
  sellAmountRaw?: string;
  withdrawalSignatures: string[];
  swap?: PersistedSwapOrder;
  swapSignature?: string;
  outputAmountRaw?: string;
  createdAt: string;
  updatedAt: string;
  resumeFrom?: ExitActivePhase;
  lastError?: unknown;
}

export type CreateExitRecord = Pick<
  ExitJournalRecord,
  "walletPublicKey" | "poolAddress" | "positionPublicKey" | "tokenMint" | "preBalanceRaw"
>;

const transitions: Record<ExitPhase, readonly ExitPhase[]> = {
  planned: ["planned", "withdrawing", "failed"],
  withdrawing: ["withdrawing", "withdrawn", "failed"],
  withdrawn: ["withdrawn", "swap-prepared", "withdrawn-awaiting-route", "complete", "failed"],
  "swap-prepared": ["swap-prepared", "swap-executing", "withdrawn-awaiting-route", "failed"],
  "swap-executing": ["swap-executing", "swap-prepared", "withdrawn-awaiting-route", "complete", "failed"],
  "withdrawn-awaiting-route": ["withdrawn-awaiting-route", "swap-prepared", "complete", "failed"],
  complete: ["complete"],
  failed: ["failed"]
};

export class ExitJournal {
  constructor(private readonly root: string) {}

  async createOrRead(input: CreateExitRecord): Promise<ExitJournalRecord> {
    const active = await this.findActiveByPosition(input.positionPublicKey);
    if (active) {
      if (
        active.walletPublicKey !== input.walletPublicKey ||
        active.poolAddress !== input.poolAddress ||
        active.tokenMint !== input.tokenMint
      ) {
        throw new Error("Active exit scope does not match the requested position.");
      }
      return active;
    }
    const now = new Date().toISOString();
    const record: ExitJournalRecord = {
      id: randomBytes(12).toString("hex"),
      phase: "planned",
      ...input,
      withdrawalSignatures: [],
      createdAt: now,
      updatedAt: now
    };
    await this.write(record);
    return record;
  }

  async read(id: string): Promise<ExitJournalRecord> {
    return JSON.parse(await readFile(this.pathFor(id), "utf8")) as ExitJournalRecord;
  }

  async list(): Promise<ExitJournalRecord[]> {
    let files: string[];
    try {
      files = await readdir(this.root);
    } catch {
      return [];
    }
    const records = await Promise.all(
      files
        .filter((file) => /^[a-f0-9]{24}\.json$/.test(file))
        .map(async (file) => JSON.parse(await readFile(join(this.root, file), "utf8")) as ExitJournalRecord)
    );
    return records.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  async findActiveByPosition(positionPublicKey: string): Promise<ExitJournalRecord | undefined> {
    return (await this.list()).find(
      (record) => record.positionPublicKey === positionPublicKey && record.phase !== "complete"
    );
  }

  async transition(
    id: string,
    phase: ExitPhase,
    patch: Partial<ExitJournalRecord> = {}
  ): Promise<ExitJournalRecord> {
    const current = await this.read(id);
    if (!transitions[current.phase].includes(phase)) {
      throw new Error(`Invalid exit journal transition: ${current.phase} -> ${phase}`);
    }
    const next: ExitJournalRecord = {
      ...current,
      ...patch,
      id: current.id,
      walletPublicKey: current.walletPublicKey,
      poolAddress: current.poolAddress,
      positionPublicKey: current.positionPublicKey,
      tokenMint: current.tokenMint,
      preBalanceRaw: current.preBalanceRaw,
      phase,
      resumeFrom: undefined,
      lastError: undefined,
      updatedAt: new Date().toISOString()
    };
    await this.write(next);
    return next;
  }

  async refreshPlannedBaseline(id: string, preBalanceRaw: string): Promise<ExitJournalRecord> {
    if (!/^\d+$/.test(preBalanceRaw)) throw new Error("Exit balance baseline must be a raw amount.");
    const current = await this.read(id);
    if (current.phase !== "planned" || current.withdrawalSignatures.length > 0) {
      throw new Error("Exit balance baseline can only be refreshed while the exit is planned.");
    }
    const next: ExitJournalRecord = {
      ...current,
      preBalanceRaw,
      updatedAt: new Date().toISOString()
    };
    await this.write(next);
    return next;
  }

  async fail(
    id: string,
    resumeFrom: ExitActivePhase,
    error: unknown
  ): Promise<ExitJournalRecord> {
    const current = await this.read(id);
    const next: ExitJournalRecord = {
      ...current,
      phase: "failed",
      resumeFrom,
      lastError: serializeError(error),
      updatedAt: new Date().toISOString()
    };
    await this.write(next);
    return next;
  }

  async resume(id: string): Promise<ExitJournalRecord> {
    const current = await this.read(id);
    if (current.phase !== "failed" || !current.resumeFrom) return current;
    const next: ExitJournalRecord = {
      ...current,
      phase: current.resumeFrom,
      resumeFrom: undefined,
      lastError: undefined,
      updatedAt: new Date().toISOString()
    };
    await this.write(next);
    return next;
  }

  private pathFor(id: string): string {
    if (!/^[a-f0-9]{24}$/.test(id)) throw new Error("Invalid exit journal ID.");
    return join(this.root, `${id}.json`);
  }

  private async ensureRoot(): Promise<void> {
    await mkdir(this.root, { recursive: true, mode: 0o700 });
    await chmod(this.root, 0o700);
  }

  private async write(record: ExitJournalRecord): Promise<void> {
    await this.ensureRoot();
    const path = this.pathFor(record.id);
    const temporaryPath = `${path}.${process.pid}.${randomUUID()}.tmp`;
    await writeFile(temporaryPath, `${JSON.stringify(redactSecrets(record), null, 2)}\n`, {
      encoding: "utf8",
      flag: "wx",
      mode: 0o600
    });
    await rename(temporaryPath, path);
    await chmod(path, 0o600);
  }
}

function serializeError(error: unknown): unknown {
  if (error instanceof Error) {
    const candidate = error as Error & {
      code?: unknown;
      signature?: unknown;
      lastValidBlockHeight?: unknown;
    };
    return redactSecrets({
      name: error.name,
      message: error.message,
      ...(typeof candidate.code === "string" ? { code: candidate.code } : {}),
      ...(typeof candidate.signature === "string" ? { signature: candidate.signature } : {}),
      ...(Number.isSafeInteger(candidate.lastValidBlockHeight)
        ? { lastValidBlockHeight: candidate.lastValidBlockHeight }
        : {})
    });
  }
  return redactSecrets(error);
}
