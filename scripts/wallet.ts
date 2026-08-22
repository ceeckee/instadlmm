import { resolve } from "node:path";

import { WalletStore } from "../src/server/wallet-store.js";

const args = process.argv.slice(2);
const command = args[0];
const destination = optionValue(args, "--path") ?? resolve(".local/wallet.json");
const store = new WalletStore(destination);

if (command === "generate") {
  const wallet = await store.ensure();
  process.stdout.write(`Wallet ready: ${wallet.publicKey.toBase58()}\n`);
  process.stdout.write(`Key file: ${destination}\n`);
} else if (command === "import") {
  const source = args[1];
  if (!source || source.startsWith("--")) {
    throw new Error("Usage: npm run wallet:import -- /absolute/source.json [--replace] [--path /absolute/destination.json]");
  }
  const wallet = await store.importFrom(resolve(source), args.includes("--replace"));
  process.stdout.write(`Wallet imported: ${wallet.publicKey.toBase58()}\n`);
  process.stdout.write(`Key file: ${destination}\n`);
} else {
  throw new Error("Usage: npm run wallet:generate or npm run wallet:import -- /absolute/source.json [--replace]");
}

function optionValue(values: string[], name: string): string | undefined {
  const index = values.indexOf(name);
  if (index === -1) return undefined;
  const value = values[index + 1];
  if (!value || value.startsWith("--")) throw new Error(`${name} requires a value.`);
  return resolve(value);
}
