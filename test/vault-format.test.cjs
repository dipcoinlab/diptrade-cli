// Offline rendering tests for vault percentages. Use a temporary home and a throwaway key.
const { test, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { Command } = require("commander");
const { Ed25519Keypair } = require("@mysten/sui/keypairs/ed25519");

const home = fs.mkdtempSync(path.join(os.tmpdir(), "diptrade-vault-test-"));
process.env.HOME = home;
process.env.DIPTRADE_NETWORK = "mainnet";
process.env.DIPTRADE_PRIVATE_KEY = new Ed25519Keypair().getSecretKey();
after(() => fs.rmSync(home, { recursive: true, force: true }));

const { getSDK } = require("../cli/utils/sdk-factory");
const { registerVaultCommands } = require("../cli/commands/vault");

/** Run a vault command and return its table rows as trimmed cells. */
async function run(t, ...args) {
  const lines = [];
  t.mock.method(console, "log", (line) => lines.push(String(line)));
  const program = new Command().option("--json");
  registerVaultCommands(program);
  await program.parseAsync(["vault", ...args], { from: "user" });
  const plain = lines.join("\n").replace(/\x1b\[[0-9;]*m/g, "");
  return plain.split("\n").map((line) => line.split("│").map((cell) => cell.trim()));
}

test("vault list-all shows the API's 18-decimal APR ratio as a percentage", async (t) => {
  const cases = [
    ["positive", "111836751649330174", "11.18"],
    ["one hundred", "1000000000000000000", "100.00"],
    ["small", "2871700279267217", "0.29"],
    ["negative", "-1792533402385041111", "-179.25"],
    ["zero", "0", "0.00"],
    ["missing", undefined, "0.00"],
  ];
  t.mock.method(getSDK(), "listPublicVaults", async () => ({
    status: true,
    data: cases.map(([name, apr]) => ({ name, vaultId: "0x1", tvl: "0", apr })),
  }));
  const rows = await run(t, "list-all");
  const column = rows.find((row) => row.includes("APR (%)")).indexOf("APR (%)");
  for (const [name, , expected] of cases) {
    assert.equal(rows.find((row) => row.includes(name))[column], expected, name);
  }
});

test("vault info shows on-chain 9-decimal ratios as percentages", async (t) => {
  t.mock.method(getSDK(), "getVaultInfo", async () => ({
    status: true,
    data: { creator_minimum_share_ratio: "50000000", creator_profit_share_ratio: "150000000" },
  }));
  const rows = await run(t, "info", "0x1");
  const value = (field) => rows.find((row) => row.includes(field))[2];
  assert.equal(value("Creator Min Share Ratio"), "5.00%");
  assert.equal(value("Creator Profit Share Ratio"), "15.00%");
});
