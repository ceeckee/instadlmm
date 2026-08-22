import { randomBytes } from "node:crypto";
import { access, chmod, mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Keypair } from "@solana/web3.js";
import bs58 from "bs58";
import { describe, expect, it } from "vitest";

import { WalletStore, WalletStoreError } from "./wallet-store.js";

describe("WalletStore", () => {
  it("uses a JSON private key from the environment instead of the wallet file", async () => {
    const root = await mkdtemp(join(tmpdir(), "instadlmm-wallet-"));
    const path = join(root, ".local", "wallet.json");
    const fileStore = new WalletStore(path);
    const fileWallet = await fileStore.ensure();
    const environmentWallet = Keypair.generate();
    const environmentValue = JSON.stringify(Array.from(environmentWallet.secretKey));

    const configuredStore = new WalletStore(path, { privateKey: environmentValue });
    const loaded = await configuredStore.ensure();
    const fileAfterLoad = JSON.parse(await readFile(path, "utf8")) as number[];

    expect(loaded.publicKey.toBase58()).toBe(environmentWallet.publicKey.toBase58());
    expect(Keypair.fromSecretKey(Uint8Array.from(fileAfterLoad)).publicKey.toBase58()).toBe(
      fileWallet.publicKey.toBase58()
    );
    expect(configuredStore.toPublicInfo(loaded)).toEqual({
      publicKey: environmentWallet.publicKey.toBase58(),
      source: "environment"
    });
  });

  it("accepts common base58 64-byte private keys and 32-byte seeds", async () => {
    const root = await mkdtemp(join(tmpdir(), "instadlmm-wallet-"));
    const fullKeypair = Keypair.generate();
    const seed = randomBytes(32);
    const cases = [
      { value: bs58.encode(fullKeypair.secretKey), expected: fullKeypair.publicKey.toBase58() },
      { value: bs58.encode(seed), expected: Keypair.fromSeed(seed).publicKey.toBase58() }
    ];

    for (const [index, candidate] of cases.entries()) {
      const path = join(root, String(index), "wallet.json");
      const loaded = await new WalletStore(path, { privateKey: candidate.value }).ensure();
      expect(loaded.publicKey.toBase58()).toBe(candidate.expected);
      await expect(access(path)).rejects.toThrow();
    }
  });

  it("rejects an invalid environment private key without echoing it", async () => {
    const root = await mkdtemp(join(tmpdir(), "instadlmm-wallet-"));
    const path = join(root, "wallet.json");
    const invalidSecret = "not-a-valid-private-key-value";
    const store = new WalletStore(path, { privateKey: invalidSecret });

    await expect(store.ensure()).rejects.toMatchObject({ code: "INVALID_WALLET" });
    await expect(store.ensure()).rejects.not.toThrow(invalidSecret);
    await expect(access(path)).rejects.toThrow();
  });

  it("reports malformed JSON as an environment-key error", async () => {
    const root = await mkdtemp(join(tmpdir(), "instadlmm-wallet-"));
    const store = new WalletStore(join(root, "wallet.json"), { privateKey: "[1,2,3]" });

    await expect(store.ensure()).rejects.toMatchObject({
      code: "INVALID_WALLET",
      message: expect.stringContaining("INSTADLMM_PRIVATE_KEY")
    });
  });

  it("generates one chmod-600 wallet and never returns secret bytes", async () => {
    const root = await mkdtemp(join(tmpdir(), "instadlmm-wallet-"));
    const path = join(root, ".local", "wallet.json");
    const store = new WalletStore(path);

    const first = await store.ensure();
    const second = await store.ensure();
    const file = JSON.parse(await readFile(path, "utf8")) as number[];
    const fileMode = (await stat(path)).mode & 0o777;
    const directoryMode = (await stat(join(root, ".local"))).mode & 0o777;

    expect(first.publicKey.toBase58()).toBe(second.publicKey.toBase58());
    expect(file).toHaveLength(64);
    expect(fileMode).toBe(0o600);
    expect(directoryMode).toBe(0o700);
    expect(JSON.stringify(store.toPublicInfo(first))).not.toContain(file.join(","));
    expect(store.toPublicInfo(first)).toEqual({
      publicKey: first.publicKey.toBase58(),
      source: "file"
    });
  });

  it("refuses to load a wallet file with group or world permissions", async () => {
    const root = await mkdtemp(join(tmpdir(), "instadlmm-wallet-"));
    const path = join(root, "wallet.json");
    await writeFile(path, JSON.stringify(Array.from(Keypair.generate().secretKey)));
    await chmod(path, 0o644);

    await expect(new WalletStore(path).load()).rejects.toEqual(
      expect.objectContaining({ code: "WALLET_PERMISSIONS" })
    );
  });

  it("imports a valid keypair from a path with secure destination permissions", async () => {
    const root = await mkdtemp(join(tmpdir(), "instadlmm-wallet-"));
    const source = join(root, "source.json");
    const destination = join(root, ".local", "wallet.json");
    const sourceKeypair = Keypair.generate();
    await writeFile(source, JSON.stringify(Array.from(sourceKeypair.secretKey)));

    const imported = await new WalletStore(destination).importFrom(source, false);

    expect(imported.publicKey.toBase58()).toBe(sourceKeypair.publicKey.toBase58());
    expect((await stat(destination)).mode & 0o777).toBe(0o600);
  });

  it("requires an explicit replace flag before overwriting a wallet", async () => {
    const root = await mkdtemp(join(tmpdir(), "instadlmm-wallet-"));
    const destination = join(root, "wallet.json");
    const store = new WalletStore(destination);
    await store.ensure();
    const source = join(root, "source.json");
    await writeFile(source, JSON.stringify(Array.from(Keypair.generate().secretKey)));

    await expect(store.importFrom(source, false)).rejects.toBeInstanceOf(WalletStoreError);
    await expect(store.importFrom(source, false)).rejects.toEqual(
      expect.objectContaining({ code: "WALLET_EXISTS" })
    );
  });
});
