import {
  ExtensionType,
  NATIVE_MINT,
  TOKEN_2022_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
  getAssociatedTokenAddressSync,
  getExtensionTypes,
  unpackAccount,
  unpackMint
} from "@solana/spl-token";
import { Connection, PublicKey } from "@solana/web3.js";

import type { Network } from "../domain/launch-plan.js";

export type TokenProgramKind = "spl-token" | "token-2022";

export class SolanaInspectionError extends Error {
  constructor(
    public readonly code:
      | "INVALID_MINT"
      | "MINT_NOT_FOUND"
      | "RPC_ERROR"
      | "UNSUPPORTED_MINT_OWNER",
    message: string
  ) {
    super(message);
    this.name = "SolanaInspectionError";
  }
}

export interface MintInspection {
  network: Network;
  mint: string;
  tokenProgram: TokenProgramKind;
  decimals: number;
  supplyRaw: string;
  walletTokenAccount: string;
  walletTokenBalanceRaw: string;
  walletTokenBalanceUi: string;
  walletTokenAccountFrozen: boolean;
  walletSolLamports: number;
  walletSol: string;
  mintAuthority: string | null;
  freezeAuthority: string | null;
  extensions: string[];
  warnings: string[];
}

export function connectionForNetwork(
  network: Network,
  env: Record<string, string | undefined> = process.env
): Connection {
  return new Connection(rpcUrlForNetwork(network, env), "confirmed");
}

export function rpcUrlForNetwork(
  network: Network,
  env: Record<string, string | undefined> = process.env
): string {
  if (network === "devnet") {
    return env.INSTADLMM_DEVNET_RPC_URL || "https://api.devnet.solana.com";
  }
  return env.INSTADLMM_MAINNET_RPC_URL || "https://api.mainnet-beta.solana.com";
}

export function classifyTokenProgram(owner: PublicKey): TokenProgramKind {
  if (owner.equals(TOKEN_PROGRAM_ID)) return "spl-token";
  if (owner.equals(TOKEN_2022_PROGRAM_ID)) return "token-2022";
  throw new SolanaInspectionError(
    "UNSUPPORTED_MINT_OWNER",
    "Address exists but is not owned by the SPL Token or Token-2022 program."
  );
}

export function formatRawTokenAmount(amount: bigint, decimals: number): string {
  const scale = 10n ** BigInt(decimals);
  const whole = amount / scale;
  const fraction = (amount % scale).toString().padStart(decimals, "0").replace(/0+$/, "");
  return fraction ? `${whole}.${fraction}` : whole.toString();
}

export async function inspectMint(
  connection: Connection,
  network: Network,
  mintValue: string,
  wallet: PublicKey
): Promise<MintInspection> {
  let mint: PublicKey;
  try {
    mint = new PublicKey(mintValue);
  } catch {
    throw new SolanaInspectionError("INVALID_MINT", "Token CA is not a valid Solana public key.");
  }

  if (mint.equals(NATIVE_MINT)) {
    throw new SolanaInspectionError("INVALID_MINT", "Token CA cannot be native SOL for a token/SOL pool.");
  }

  let mintAccount;
  try {
    mintAccount = await connection.getAccountInfo(mint, "confirmed");
  } catch (error) {
    throw new SolanaInspectionError("RPC_ERROR", readableRpcError(error));
  }
  if (!mintAccount) {
    throw new SolanaInspectionError("MINT_NOT_FOUND", `Mint does not exist on ${network}.`);
  }

  const tokenProgram = classifyTokenProgram(mintAccount.owner);
  const mintState = unpackMint(mint, mintAccount, mintAccount.owner);
  const tokenAccount = getAssociatedTokenAddressSync(mint, wallet, false, mintAccount.owner);
  const [tokenAccountInfo, solLamports] = await Promise.all([
    connection.getAccountInfo(tokenAccount, "confirmed"),
    connection.getBalance(wallet, "confirmed")
  ]);

  let walletBalance = 0n;
  let walletTokenAccountFrozen = false;
  if (tokenAccountInfo) {
    const account = unpackAccount(tokenAccount, tokenAccountInfo, mintAccount.owner);
    walletBalance = account.amount;
    walletTokenAccountFrozen = account.isFrozen;
  }

  const extensions = getExtensionTypes(mintState.tlvData).map(
    (extension) => ExtensionType[extension] ?? `Extension(${extension})`
  );
  const warnings: string[] = [];
  if (mintState.mintAuthority) warnings.push("Mint authority is still active.");
  if (mintState.freezeAuthority) warnings.push("Freeze authority is still active.");
  if (walletTokenAccountFrozen) warnings.push("This wallet's token account is frozen.");
  if (tokenProgram === "token-2022" && extensions.length > 0) {
    warnings.push("Token-2022 extensions require Meteora support and may require a TokenBadge.");
  }

  return {
    network,
    mint: mint.toBase58(),
    tokenProgram,
    decimals: mintState.decimals,
    supplyRaw: mintState.supply.toString(),
    walletTokenAccount: tokenAccount.toBase58(),
    walletTokenBalanceRaw: walletBalance.toString(),
    walletTokenBalanceUi: formatRawTokenAmount(walletBalance, mintState.decimals),
    walletTokenAccountFrozen,
    walletSolLamports: solLamports,
    walletSol: formatRawTokenAmount(BigInt(solLamports), 9),
    mintAuthority: mintState.mintAuthority?.toBase58() ?? null,
    freezeAuthority: mintState.freezeAuthority?.toBase58() ?? null,
    extensions,
    warnings
  };
}

function readableRpcError(error: unknown): string {
  const message = error instanceof Error ? error.message : "Unknown RPC error";
  return `Solana RPC request failed: ${message.slice(0, 240)}`;
}
