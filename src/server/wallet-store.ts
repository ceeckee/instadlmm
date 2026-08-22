import { randomUUID } from "node:crypto";
import {
  access,
  chmod,
  mkdir,
  readFile,
  rename,
  stat,
  writeFile
} from "node:fs/promises";
import { dirname } from "node:path";

import { Keypair } from "@solana/web3.js";
import bs58 from "bs58";

export type WalletStoreErrorCode =
  | "INVALID_WALLET"
  | "WALLET_EXISTS"
  | "WALLET_MISSING"
  | "WALLET_PERMISSIONS";

export class WalletStoreError extends Error {
  constructor(
    public readonly code: WalletStoreErrorCode,
    message: string
  ) {
    super(message);
    this.name = "WalletStoreError";
  }
}

export interface PublicWalletInfo {
  publicKey: string;
  source: "environment" | "file";
}

export interface WalletStoreOptions {
  privateKey?: string;
}

export class WalletStore {
  private readonly environmentPrivateKey?: string;

  constructor(
    public readonly path: string,
    options: WalletStoreOptions = {}
  ) {
    this.environmentPrivateKey = options.privateKey?.trim() || undefined;
  }

  async ensure(): Promise<Keypair> {
    if (this.environmentPrivateKey) {
      return parseEnvironmentPrivateKey(this.environmentPrivateKey);
    }
    if (await exists(this.path)) {
      return this.load();
    }
    const keypair = Keypair.generate();
    await this.writeKeypair(keypair, false);
    return keypair;
  }

  async load(): Promise<Keypair> {
    if (this.environmentPrivateKey) {
      return parseEnvironmentPrivateKey(this.environmentPrivateKey);
    }
    if (!(await exists(this.path))) {
      throw new WalletStoreError("WALLET_MISSING", `Wallet file does not exist: ${this.path}`);
    }
    const metadata = await stat(this.path);
    if ((metadata.mode & 0o077) !== 0) {
      throw new WalletStoreError(
        "WALLET_PERMISSIONS",
        `Wallet file must be chmod 600: ${this.path}`
      );
    }
    return parseKeypair(await readFile(this.path, "utf8"));
  }

  async importFrom(sourcePath: string, replaceExisting: boolean): Promise<Keypair> {
    const keypair = parseKeypair(await readFile(sourcePath, "utf8"));
    await this.writeKeypair(keypair, replaceExisting);
    return keypair;
  }

  toPublicInfo(keypair: Keypair): PublicWalletInfo {
    return {
      publicKey: keypair.publicKey.toBase58(),
      source: this.environmentPrivateKey ? "environment" : "file"
    };
  }

  private async writeKeypair(keypair: Keypair, replaceExisting: boolean): Promise<void> {
    const directory = dirname(this.path);
    await mkdir(directory, { recursive: true, mode: 0o700 });
    await chmod(directory, 0o700);

    if (!replaceExisting && (await exists(this.path))) {
      throw new WalletStoreError(
        "WALLET_EXISTS",
        `Wallet already exists. Re-run with an explicit replace flag: ${this.path}`
      );
    }

    const temporaryPath = `${this.path}.${process.pid}.${randomUUID()}.tmp`;
    await writeFile(temporaryPath, JSON.stringify(Array.from(keypair.secretKey)), {
      encoding: "utf8",
      flag: "wx",
      mode: 0o600
    });
    await chmod(temporaryPath, 0o600);
    await rename(temporaryPath, this.path);
    await chmod(this.path, 0o600);
  }
}

function parseKeypair(value: string): Keypair {
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    throw new WalletStoreError("INVALID_WALLET", "Wallet file is not valid JSON.");
  }

  if (
    !Array.isArray(parsed) ||
    parsed.length !== 64 ||
    !parsed.every((byte) => Number.isInteger(byte) && byte >= 0 && byte <= 255)
  ) {
    throw new WalletStoreError(
      "INVALID_WALLET",
      "Wallet file must be a Solana CLI 64-byte JSON keypair array."
    );
  }

  try {
    return Keypair.fromSecretKey(Uint8Array.from(parsed as number[]));
  } catch {
    throw new WalletStoreError("INVALID_WALLET", "Wallet secret and public key do not match.");
  }
}

function parseEnvironmentPrivateKey(value: string): Keypair {
  if (value.startsWith("[")) {
    try {
      return parseKeypair(value);
    } catch {
      throw invalidEnvironmentPrivateKey();
    }
  }

  let decoded: Uint8Array;
  try {
    decoded = bs58.decode(value);
  } catch {
    throw invalidEnvironmentPrivateKey();
  }

  try {
    if (decoded.length === 64) return Keypair.fromSecretKey(decoded);
    if (decoded.length === 32) return Keypair.fromSeed(decoded);
  } catch {
    throw invalidEnvironmentPrivateKey();
  }
  throw invalidEnvironmentPrivateKey();
}

function invalidEnvironmentPrivateKey(): WalletStoreError {
  return new WalletStoreError(
    "INVALID_WALLET",
    "INSTADLMM_PRIVATE_KEY must be a base58 32-byte seed, base58 64-byte private key, or Solana CLI 64-byte JSON array."
  );
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}
