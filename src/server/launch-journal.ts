import { createHash, randomUUID } from "node:crypto";
import { access, chmod, mkdir, readFile, readdir, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";

export type ActiveLaunchPhase =
  | "planned"
  | "pool-created"
  | "position-created"
  | "depositing"
  | "complete";
export type LaunchPhase = ActiveLaunchPhase | "failed";

export type PoolAction = "created" | "reused";

export interface LaunchCostAccounting {
  status: "complete" | "incomplete";
  totalLamports?: string;
  transactionCount: number;
  missingTransactionCount: number;
  calculatedAt: string;
  retryAfter?: string;
}

export interface LaunchJournalRecord {
  id: string;
  phase: LaunchPhase;
  manifest: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
  resumeFrom?: ActiveLaunchPhase;
  poolAddress?: string;
  positionPublicKey?: string;
  poolCreateSignature?: string;
  positionCreateSignature?: string;
  liquiditySignatures?: string[];
  completedLiquidityTransactions?: number;
  totalLiquidityTransactions?: number;
  accelerationReservedLamports?: number;
  poolAction?: PoolAction;
  launchCost?: LaunchCostAccounting;
  costSignatures?: string[];
  lastError?: unknown;
}

export class LaunchJournal {
  constructor(private readonly root: string) {}

  async create(id: string, manifest: Record<string, unknown>): Promise<LaunchJournalRecord> {
    await this.ensureRoot();
    if (await exists(this.pathFor(id))) {
      return this.read(id);
    }
    const now = new Date().toISOString();
    const record: LaunchJournalRecord = {
      id,
      phase: "planned",
      manifest: redactSecrets(manifest) as Record<string, unknown>,
      createdAt: now,
      updatedAt: now,
      liquiditySignatures: [],
      completedLiquidityTransactions: 0
    };
    await this.write(record);
    return record;
  }

  async read(id: string): Promise<LaunchJournalRecord> {
    return JSON.parse(await readFile(this.pathFor(id), "utf8")) as LaunchJournalRecord;
  }

  async list(): Promise<LaunchJournalRecord[]> {
    let files: string[];
    try {
      files = await readdir(this.root);
    } catch {
      return [];
    }
    const records = await Promise.all(
      files
        .filter((file) => /^[a-f0-9]{24}\.json$/.test(file))
        .map(async (file) => JSON.parse(await readFile(join(this.root, file), "utf8")) as LaunchJournalRecord)
    );
    return records.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  async transition(
    id: string,
    phase: ActiveLaunchPhase,
    patch: Partial<LaunchJournalRecord> = {}
  ): Promise<LaunchJournalRecord> {
    const current = await this.read(id);
    if (!canTransition(current.phase, phase)) {
      throw new Error(`Invalid launch journal transition: ${current.phase} -> ${phase}`);
    }
    const next = cleanRecord({
      ...current,
      ...patch,
      id: current.id,
      manifest: current.manifest,
      phase,
      resumeFrom: undefined,
      lastError: undefined,
      updatedAt: new Date().toISOString()
    });
    await this.write(next);
    return next;
  }

  async fail(id: string, resumeFrom: ActiveLaunchPhase, error: unknown): Promise<LaunchJournalRecord> {
    const current = await this.read(id);
    const next: LaunchJournalRecord = {
      ...current,
      phase: "failed",
      resumeFrom,
      lastError: serializeError(error),
      updatedAt: new Date().toISOString()
    };
    await this.write(next);
    return next;
  }

  async resume(id: string): Promise<LaunchJournalRecord> {
    const current = await this.read(id);
    if (current.phase !== "failed" || !current.resumeFrom) {
      return current;
    }
    const next = cleanRecord({
      ...current,
      phase: current.resumeFrom,
      resumeFrom: undefined,
      lastError: undefined,
      updatedAt: new Date().toISOString()
    });
    await this.write(next);
    return next;
  }

  async findResumableByTokenMint(tokenMint: string): Promise<LaunchJournalRecord | undefined> {
    return (await this.list())
      .filter((record) =>
        record.manifest.tokenMint === tokenMint &&
        record.manifest.network === "mainnet-beta" &&
        isResumableRecord(record)
      )
      [0];
  }

  async recordAccounting(
    id: string,
    launchCost: LaunchCostAccounting,
    poolAction?: PoolAction
  ): Promise<LaunchJournalRecord> {
    const current = await this.read(id);
    const next = cleanRecord({
      ...current,
      poolAction: poolAction ?? current.poolAction,
      launchCost: validateLaunchCost(launchCost),
      updatedAt: new Date().toISOString()
    });
    await this.write(next);
    return next;
  }

  private pathFor(id: string): string {
    if (!/^[a-f0-9]{24}$/.test(id)) {
      throw new Error("Invalid launch journal ID.");
    }
    return join(this.root, `${id}.json`);
  }

  private async ensureRoot(): Promise<void> {
    await mkdir(this.root, { recursive: true, mode: 0o700 });
    await chmod(this.root, 0o700);
  }

  private async write(record: LaunchJournalRecord): Promise<void> {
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

export function createLaunchId(manifest: Record<string, unknown>): string {
  return createHash("sha256").update(stableStringify(manifest)).digest("hex").slice(0, 24);
}

export function redactSecrets(value: unknown): unknown {
  if (Array.isArray(value)) {
    if (value.length === 64 && value.every((item) => Number.isInteger(item))) {
      return "[REDACTED]";
    }
    return value.map(redactSecrets);
  }
  if (value && typeof value === "object") {
    const result: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      result[key] = /(secret|private|seed|mnemonic)/i.test(key) ? "[REDACTED]" : redactSecrets(item);
    }
    return result;
  }
  return value;
}

function serializeError(error: unknown): unknown {
  if (error instanceof Error) {
    const candidate = error as Error & {
      code?: unknown;
      signature?: unknown;
      lastValidBlockHeight?: unknown;
      liquidityIndex?: unknown;
      totalLiquidityTransactions?: unknown;
      positionPublicKey?: unknown;
      costSignatures?: unknown;
    };
    return redactSecrets({
      name: error.name,
      message: error.message,
      ...(typeof candidate.code === "string" ? { code: candidate.code } : {}),
      ...(typeof candidate.signature === "string" ? { signature: candidate.signature } : {}),
      ...(Number.isSafeInteger(candidate.lastValidBlockHeight) ? { lastValidBlockHeight: candidate.lastValidBlockHeight } : {}),
      ...(Number.isSafeInteger(candidate.liquidityIndex) ? { liquidityIndex: candidate.liquidityIndex } : {}),
      ...(Number.isSafeInteger(candidate.totalLiquidityTransactions) ? { totalLiquidityTransactions: candidate.totalLiquidityTransactions } : {}),
      ...(typeof candidate.positionPublicKey === "string" ? { positionPublicKey: candidate.positionPublicKey } : {}),
      ...(Array.isArray(candidate.costSignatures) && candidate.costSignatures.every((item) => typeof item === "string")
        ? { costSignatures: candidate.costSignatures }
        : {})
    });
  }
  return redactSecrets(error);
}

function isResumableRecord(record: LaunchJournalRecord): boolean {
  if (record.phase === "complete" || record.phase === "planned") return false;
  if (record.phase !== "failed") return true;
  if (record.resumeFrom && record.resumeFrom !== "planned") return true;
  const lastError = record.lastError as { signature?: unknown } | undefined;
  return typeof lastError?.signature === "string";
}

function stableStringify(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(stableStringify).join(",")}]`;
  }
  if (value && typeof value === "object") {
    return `{${Object.entries(value)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, item]) => `${JSON.stringify(key)}:${stableStringify(item)}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

function cleanRecord(record: LaunchJournalRecord): LaunchJournalRecord {
  return Object.fromEntries(
    Object.entries(record).filter(([, value]) => value !== undefined)
  ) as unknown as LaunchJournalRecord;
}

function canTransition(from: LaunchPhase, to: ActiveLaunchPhase): boolean {
  const allowed: Record<LaunchPhase, ActiveLaunchPhase[]> = {
    planned: ["planned", "pool-created"],
    "pool-created": ["pool-created", "position-created"],
    "position-created": ["position-created", "depositing"],
    depositing: ["depositing", "complete"],
    complete: ["complete"],
    failed: []
  };
  return allowed[from].includes(to);
}

function validateLaunchCost(value: LaunchCostAccounting): LaunchCostAccounting {
  if (
    !["complete", "incomplete"].includes(value.status) ||
    !Number.isSafeInteger(value.transactionCount) || value.transactionCount < 0 ||
    !Number.isSafeInteger(value.missingTransactionCount) || value.missingTransactionCount < 0 ||
    !Number.isFinite(Date.parse(value.calculatedAt)) ||
    (value.retryAfter !== undefined && !Number.isFinite(Date.parse(value.retryAfter))) ||
    (value.totalLamports !== undefined && !/^\d+$/.test(value.totalLamports)) ||
    (value.status === "complete" && value.totalLamports === undefined) ||
    (value.status === "complete" && value.missingTransactionCount !== 0)
  ) {
    throw new Error("Invalid launch cost accounting record.");
  }
  return { ...value };
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}
