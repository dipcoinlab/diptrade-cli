import dotenv from "dotenv";
import path from "path";
import os from "os";
import { Keypair } from "@mysten/sui/cryptography";
import { Ed25519Keypair } from "@mysten/sui/keypairs/ed25519";
import { resolveNetwork } from "../../src/config";
import { fromExportedKeypair } from "../../src/utils";

const configRoot = path.join(os.homedir(), ".config");
const primaryEnv = path.join(configRoot, "diptrade", "env");
const legacyEnv = path.join(configRoot, "dipcoin", "env");
const localEnv = path.resolve(process.cwd(), ".env");

// An explicitly blank network must never silently become the mainnet default.
let blankNetwork = false;

/**
 * Copy each legacy DIPCOIN_* variable to its DIPTRADE_* name unless that is already set.
 * Blank values count as unset. Remove them so they don't block the next source in dotenv.
 */
function adoptLegacyNames(): void {
  for (const name of ["PRIVATE_KEY", "MNEMONIC", "NETWORK", "RPC_URL"]) {
    for (const key of [`DIPTRADE_${name}`, `DIPCOIN_${name}`]) {
      if (process.env[key]?.trim()) continue;
      if (name === "NETWORK" && process.env[key] !== undefined) blankNetwork = true;
      delete process.env[key];
    }
    const legacy = process.env[`DIPCOIN_${name}`];
    if (legacy !== undefined) process.env[`DIPTRADE_${name}`] ??= legacy;
  }
}

// Precedence is shell > global file > cwd .env (dotenv never overrides). Adopt legacy names after
// each source, so a legacy name still beats a new name from a lower-precedence source. Otherwise
// DIPCOIN_NETWORK=testnet in a script would silently lose to a config file that says mainnet.
adoptLegacyNames();

function loadEnv(file: string): NodeJS.ErrnoException | undefined {
  return dotenv.config({ path: file }).error;
}

// Only a missing file (ENOENT) counts as absent. Any other error, such as a directory we may not
// enter, must not fall through to a different wallet in the legacy file or ./.env.
let globalEnv = primaryEnv;
let error = loadEnv(globalEnv);
if (error?.code === "ENOENT") {
  globalEnv = legacyEnv;
  error = loadEnv(globalEnv);
}
// Reported by getSDK() rather than here, so `setup` can still replace a broken file.
const globalEnvError = error?.code === "ENOENT" ? undefined : error;
if (!globalEnvError) {
  adoptLegacyNames();
  loadEnv(localEnv);
  adoptLegacyNames();
}

import { initDipTradePerpSDK, DipTradePerpSDK } from "../../src/sdk";

// Cache SDK instance
let cachedSDK: DipTradePerpSDK | null = null;

/**
 * Resolve a keypair from DIPTRADE_PRIVATE_KEY or DIPTRADE_MNEMONIC.
 * - DIPTRADE_PRIVATE_KEY: Sui private key string (suiprivkey1...), supports ED25519/Secp256k1/Secp256r1
 * - DIPTRADE_MNEMONIC: BIP39 mnemonic (12-24 words), derives keypair at m/44'/784'/0'/0'/0'
 * A private key always wins over a mnemonic, even if the key came from a legacy DIPCOIN_* name.
 */
function getKeypair(): Keypair {
  const privateKey = process.env.DIPTRADE_PRIVATE_KEY;
  const mnemonic = process.env.DIPTRADE_MNEMONIC;

  if (privateKey) {
    return fromExportedKeypair(privateKey);
  }

  if (mnemonic) {
    return Ed25519Keypair.deriveKeypair(mnemonic, `m/44'/784'/0'/0'/0'`);
  }

  console.error(`Error: DIPTRADE_PRIVATE_KEY or DIPTRADE_MNEMONIC not set.\n`);
  console.error(`Import an existing wallet:\n  diptrade-cli setup import\n`);
  console.error(`Generate a new wallet:\n  diptrade-cli setup generate\n`);
  console.error(`Credentials are saved to ~/.config/diptrade/env.`);
  process.exit(1);
}

/**
 * Get or create the SDK instance (singleton).
 */
export function getSDK(): DipTradePerpSDK {
  if (cachedSDK) return cachedSDK;
  if (globalEnvError) {
    throw new Error(`Cannot read config file ${globalEnv}: ${globalEnvError.message}`);
  }

  const network = resolveNetwork(process.env.DIPTRADE_NETWORK ?? (blankNetwork ? "" : "mainnet"));
  const keypair = getKeypair();
  const customRpc = process.env.DIPTRADE_RPC_URL || process.env.SUI_RPC_URL;
  cachedSDK = initDipTradePerpSDK(keypair, { network, customRpc });
  return cachedSDK;
}

export async function ensureAuth(sdk: DipTradePerpSDK): Promise<void> {
  const auth = await sdk.authenticate();
  if (!auth.status) {
    console.error("Authentication failed:", auth.error);
    process.exit(1);
  }
}
