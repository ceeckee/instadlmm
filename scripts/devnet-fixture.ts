import {
  createAssociatedTokenAccount,
  createMint,
  mintTo
} from "@solana/spl-token";
import { LAMPORTS_PER_SOL } from "@solana/web3.js";
import { fileURLToPath } from "node:url";

import { connectionForNetwork } from "../src/server/solana.js";
import { WalletStore } from "../src/server/wallet-store.js";

const store = new WalletStore(
  fileURLToPath(new URL("../.local/wallet.json", import.meta.url)),
  { privateKey: process.env.INSTADLMM_PRIVATE_KEY }
);
const wallet = await store.ensure();
const connection = connectionForNetwork("devnet");

let balance = await connection.getBalance(wallet.publicKey, "confirmed");
if (balance < LAMPORTS_PER_SOL) {
  process.stdout.write("Requesting devnet SOL for the local test wallet…\n");
  await fundFromPublicFaucet();
  balance = await connection.getBalance(wallet.publicKey, "confirmed");
}

const decimals = 6;
const mint = await createMint(connection, wallet, wallet.publicKey, null, decimals);
const tokenAccount = await createAssociatedTokenAccount(connection, wallet, mint, wallet.publicKey);
await mintTo(connection, wallet, mint, tokenAccount, wallet, 1_000_000n * 10n ** BigInt(decimals));

process.stdout.write(`Wallet: ${wallet.publicKey.toBase58()}\n`);
process.stdout.write(`SOL: ${(balance / LAMPORTS_PER_SOL).toFixed(4)}\n`);
process.stdout.write(`Test mint: ${mint.toBase58()}\n`);
process.stdout.write("Minted: 1000000 test tokens\n");

async function fundFromPublicFaucet(): Promise<void> {
  let lastError: unknown;
  for (const sol of [1, 0.5] as const) {
    try {
      const signature = await connection.requestAirdrop(wallet.publicKey, sol * LAMPORTS_PER_SOL);
      const blockhash = await connection.getLatestBlockhash("confirmed");
      await connection.confirmTransaction({ signature, ...blockhash }, "confirmed");
      return;
    } catch (error) {
      lastError = error;
      process.stdout.write(`Public faucet rejected ${sol} SOL; trying a smaller request.\n`);
    }
  }
  const detail = lastError instanceof Error ? lastError.message : "unknown faucet error";
  throw new Error(
    `Devnet faucet did not fund ${wallet.publicKey.toBase58()}: ${detail}. ` +
      "Fund this public key from faucet.solana.com, then rerun the command."
  );
}
