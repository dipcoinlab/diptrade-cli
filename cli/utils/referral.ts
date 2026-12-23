import { Command } from "commander";
import fs from "fs";
import os from "os";
import path from "path";
import { createInterface } from "readline/promises";
import type { DipTradePerpSDK } from "../../src/sdk";
import { isJson } from "./output";
import { getSDK } from "./sdk-factory";

const DEFAULT_REFERRAL_CODE = "BTCLFG";

function choicePath(sdk: DipTradePerpSDK, configDir = "diptrade"): string {
  return path.join(
    os.homedir(),
    ".config",
    configDir,
    "referrals",
    `${sdk.optionsField.network}-${sdk.address}`
  );
}

export function rememberReferralChoice(sdk: DipTradePerpSDK, choice: "bound" | "skipped"): void {
  const file = choicePath(sdk);
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    fs.writeFileSync(file, choice, { mode: 0o600 });
  } catch {
    console.error("Could not save your referral preference. You may be asked again.");
  }
}

async function askReferralCode(sdk: DipTradePerpSDK): Promise<string | null> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const abort = new AbortController();
  rl.once("SIGINT", () => rl.close());
  rl.once("close", () => abort.abort());
  const ask = (question: string) => rl.question(question, { signal: abort.signal });
  try {
    console.log(`Optional referral for ${sdk.address} on ${sdk.optionsField.network}.`);
    console.log(
      "The referrer may earn a share of your fees. You cannot change the referrer later."
    );
    const input = await ask(
      `Enter a referral code, press Enter for ${DEFAULT_REFERRAL_CODE}, or type "skip": `
    );
    const code = input.trim() || DEFAULT_REFERRAL_CODE;
    if (code.toLowerCase() === "skip") return null;
    console.log("Confirming authorizes a signed login if needed and accepts DipTrade's terms.");
    console.log("https://docs.diptrade.com/others/terms-of-service");
    const confirm = await ask(`Bind referral code "${code}" to this wallet? [y/N] `);
    return /^y(es)?$/i.test(confirm.trim()) ? code : null;
  } finally {
    rl.close();
  }
}

// Setup must use the wallet just saved, even if the environment still contains an older key.
export async function offerReferral(program: Command, resolveSDK = getSDK): Promise<void> {
  if (isJson(program) || !process.stdin.isTTY || !process.stdout.isTTY) return;
  const sdk = resolveSDK();
  // Also honor choices saved under the legacy config directory.
  if ([choicePath(sdk), choicePath(sdk, "dipcoin")].some((file) => fs.existsSync(file))) return;

  const code = await askReferralCode(sdk);
  if (!code) {
    rememberReferralChoice(sdk, "skipped");
    console.log("Referral skipped. You can bind later with diptrade-cli referral bind <code>.");
    return;
  }

  const result = await sdk.joinTeam(code);
  if (!result.status) {
    console.error(`Could not bind referral code: ${result.error}`);
    return;
  }
  rememberReferralChoice(sdk, "bound");
  console.log(`Referral code "${code}" bound successfully.`);
}
