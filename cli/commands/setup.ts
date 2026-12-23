import { Command } from "commander";
import { Ed25519Keypair } from "@mysten/sui/keypairs/ed25519";
import type { Keypair } from "@mysten/sui/cryptography";
import { validateMnemonic } from "@scure/bip39";
import { wordlist as englishWordlist } from "@scure/bip39/wordlists/english.js";
import path from "path";
import os from "os";
import fs from "fs";
import { randomUUID } from "crypto";
import readline from "readline";
import { resolveNetwork } from "../../src/config";
import { initDipTradePerpSDK } from "../../src/sdk";
import { fromExportedKeypair } from "../../src/utils";
import { offerReferral } from "../utils/referral";

const CONFIG_DIR = path.join(os.homedir(), ".config", "diptrade");
const ENV_PATH = path.join(CONFIG_DIR, "env");
const LEGACY_ENV_PATH = path.join(os.homedir(), ".config", "dipcoin", "env");

function ask(question: string): Promise<string> {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((resolve) =>
    rl.question(question, (answer) => {
      rl.close();
      resolve(answer);
    })
  );
}

async function confirmOverwrite(): Promise<boolean> {
  let question: string;
  if (fs.existsSync(ENV_PATH)) {
    question = `${ENV_PATH} already exists. Overwrite? [y/N]: `;
  } else if (fs.existsSync(LEGACY_ENV_PATH)) {
    question =
      `Your active wallet is configured in ${LEGACY_ENV_PATH}. ` +
      `Creating ${ENV_PATH} will take precedence over it (the old file is kept). Continue? [y/N]: `;
  } else {
    return true;
  }
  const answer = await ask(question);
  return /^y(es)?$/i.test(answer.trim());
}

function readHiddenInput(prompt: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const stdin = process.stdin;
    if (!stdin.isTTY) {
      let buffer = "";
      stdin.setEncoding("utf8");
      stdin.on("data", (chunk: string) => {
        buffer += chunk;
      });
      stdin.on("end", () => {
        resolve(buffer.split(/\r?\n/)[0] || "");
      });
      return;
    }

    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding("utf8");

    let input = "";
    const onData = (chunk: string) => {
      for (const ch of chunk) {
        const code = ch.charCodeAt(0);
        if (ch === "\n" || ch === "\r") {
          stdin.setRawMode(false);
          stdin.pause();
          stdin.removeListener("data", onData);
          process.stdout.write("\n");
          resolve(input);
          return;
        }
        if (code === 3) {
          stdin.setRawMode(false);
          stdin.pause();
          process.stdout.write("\n");
          reject(new Error("Aborted"));
          return;
        }
        if (code === 127 || code === 8) {
          input = input.slice(0, -1);
          continue;
        }
        input += ch;
      }
    };
    stdin.on("data", onData);
    // Immediate input must already be hidden when the prompt becomes visible.
    process.stdout.write(prompt);
  });
}

type Credential = { kind: "privateKey"; value: string } | { kind: "mnemonic"; value: string };

function writeEnvFile(cred: Credential, network: "mainnet" | "testnet") {
  fs.mkdirSync(CONFIG_DIR, { recursive: true, mode: 0o700 });
  const line =
    cred.kind === "privateKey"
      ? `DIPTRADE_PRIVATE_KEY=${cred.value}`
      : `DIPTRADE_MNEMONIC=${cred.value}`;
  const content = `${line}\nDIPTRADE_NETWORK=${network}\n`;
  // Replace atomically so the credentials never land in a file with looser permissions.
  const temp = `${ENV_PATH}.${randomUUID()}`;
  try {
    fs.writeFileSync(temp, content, { mode: 0o600, flag: "wx" });
    fs.renameSync(temp, ENV_PATH);
  } finally {
    fs.rmSync(temp, { force: true });
  }
  if (fs.existsSync(LEGACY_ENV_PATH)) {
    console.log(`Note: ${LEGACY_ENV_PATH} was kept, but ${ENV_PATH} is now used instead.`);
  }
}

const VALID_MNEMONIC_WORD_COUNTS = new Set([12, 15, 18, 21, 24]);

function looksLikeMnemonic(input: string): boolean {
  const words = input.split(/\s+/).filter(Boolean);
  return VALID_MNEMONIC_WORD_COUNTS.has(words.length);
}

export function registerSetupCommands(program: Command) {
  const setup = program
    .command("setup")
    .description("Configure credentials (~/.config/diptrade/env)");

  setup
    .command("import")
    .description("Import an existing Sui private key or mnemonic (interactive, hidden input)")
    .option("--network <network>", "mainnet | testnet", "mainnet")
    .action(async (opts) => {
      try {
        const network = resolveNetwork(opts.network);
        if (!(await confirmOverwrite())) {
          console.error("Aborted.");
          process.exit(1);
        }
        const raw = (
          await readHiddenInput(
            "Paste your Sui private key (suiprivkey1...) or 12/15/18/21/24-word mnemonic: "
          )
        ).trim();
        if (!raw) {
          console.error("No input provided.");
          process.exit(1);
        }

        let cred: Credential;
        let keypair: Keypair;

        if (raw.startsWith("suiprivkey1")) {
          try {
            keypair = fromExportedKeypair(raw);
          } catch (e) {
            const msg = e instanceof Error ? e.message : String(e);
            console.error(`Failed to decode private key: ${msg}`);
            process.exit(1);
          }
          cred = { kind: "privateKey", value: raw };
        } else if (looksLikeMnemonic(raw)) {
          const normalized = raw.split(/\s+/).filter(Boolean).join(" ").toLowerCase();
          if (!validateMnemonic(normalized, englishWordlist)) {
            console.error(
              "Invalid mnemonic: words must be from the BIP39 English wordlist and the checksum must match."
            );
            process.exit(1);
          }
          try {
            keypair = Ed25519Keypair.deriveKeypair(normalized, `m/44'/784'/0'/0'/0'`);
          } catch (e) {
            const msg = e instanceof Error ? e.message : String(e);
            console.error(`Failed to derive keypair from mnemonic: ${msg}`);
            process.exit(1);
          }
          cred = { kind: "mnemonic", value: normalized };
        } else {
          console.error(
            "Unrecognized format. Expected a Sui private key (starts with 'suiprivkey1') or a 12/15/18/21/24-word mnemonic."
          );
          process.exit(1);
        }

        writeEnvFile(cred, network);
        console.log(`Saved to ${ENV_PATH} (chmod 600).`);
        console.log(`Type: ${cred.kind === "privateKey" ? "private key" : "mnemonic"}`);
        console.log(`Network: ${network}`);
        console.log(`Address: ${keypair.toSuiAddress()}`);
        await offerReferral(program, () => initDipTradePerpSDK(keypair, { network }));
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        console.error("Error:", msg);
        process.exit(1);
      }
    });

  setup
    .command("generate")
    .description("Generate a new Sui keypair and save it as your credentials")
    .option("--network <network>", "mainnet | testnet", "mainnet")
    .action(async (opts) => {
      try {
        const network = resolveNetwork(opts.network);
        if (!(await confirmOverwrite())) {
          console.error("Aborted.");
          process.exit(1);
        }
        const kp = new Ed25519Keypair();
        const privateKey = kp.getSecretKey();
        const address = kp.toSuiAddress();
        writeEnvFile({ kind: "privateKey", value: privateKey }, network);
        console.log(`Generated new keypair and saved to ${ENV_PATH} (chmod 600).`);
        console.log(`Network: ${network}`);
        console.log(`Address: ${address}`);
        await offerReferral(program, () => initDipTradePerpSDK(kp, { network }));
        console.log("");
        console.log(
          "Next: transfer USDC on Sui to the address above, then run: diptrade-cli account deposit <amount>"
        );
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        console.error("Error:", msg);
        process.exit(1);
      }
    });
}
