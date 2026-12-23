// Offline tests for DipTrade config names and their legacy DipCoin fallbacks.
const { test, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { spawnSync } = require("node:child_process");
const { Ed25519Keypair } = require("@mysten/sui/keypairs/ed25519");

const root = fs.mkdtempSync(path.join(os.tmpdir(), "diptrade-config-test-"));
after(() => fs.rmSync(root, { recursive: true, force: true }));

const repo = path.resolve(__dirname, "..");
const [a, b] = [new Ed25519Keypair(), new Ed25519Keypair()];
const [keyA, keyB] = [a.getSecretKey(), b.getSecretKey()];
const [addrA, addrB] = [a.toSuiAddress(), b.toSuiAddress()];
const mnemonic = "abandon ".repeat(11) + "about";
const addrM = Ed25519Keypair.deriveKeypair(mnemonic, "m/44'/784'/0'/0'/0'").toSuiAddress();

// Fresh HOME and cwd per case. Every child gets an explicit env, never the caller's.
function sandbox({ primary, legacy, local } = {}) {
  const home = fs.mkdtempSync(path.join(root, "home-"));
  const cwd = fs.mkdtempSync(path.join(root, "cwd-"));
  const write = (file, content) => {
    if (content === undefined) return;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
  };
  write(path.join(home, ".config", "diptrade", "env"), primary);
  write(path.join(home, ".config", "dipcoin", "env"), legacy);
  write(path.join(cwd, ".env"), local);
  return { home, cwd };
}

function node({ home, cwd }, args, { env = {}, input } = {}) {
  return spawnSync(process.execPath, ["--import", require.resolve("tsx"), ...args], {
    cwd,
    env: { HOME: home, PATH: process.env.PATH, ...env },
    input,
    encoding: "utf8",
    timeout: 30000,
  });
}

function evaluate(box, code, env) {
  const file = path.join(box.cwd, "probe.cjs");
  fs.writeFileSync(file, code);
  const result = node(box, [file], { env });
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}

const probe = `
const { getSDK } = require(${JSON.stringify(path.join(repo, "cli/utils/sdk-factory.ts"))});
const sdk = getSDK();
const { network, customRpc } = sdk.optionsField;
console.log(JSON.stringify({ address: sdk.address, network, customRpc }));
`;

const key = (prefix, value) => `${prefix}_PRIVATE_KEY=${value}\n`;

for (const [name, files, env, expected] of [
  [
    "new file and names",
    {
      primary: `${key(
        "DIPTRADE",
        keyA
      )}DIPTRADE_NETWORK=testnet\nDIPTRADE_RPC_URL=https://a.invalid`,
    },
    {},
    { address: addrA, network: "testnet", customRpc: "https://a.invalid" },
  ],
  [
    "legacy file and names",
    { legacy: `${key("DIPCOIN", keyA)}DIPCOIN_NETWORK=testnet\nDIPCOIN_RPC_URL=https://a.invalid` },
    {},
    { address: addrA, network: "testnet", customRpc: "https://a.invalid" },
  ],
  ["new mnemonic", { primary: `DIPTRADE_MNEMONIC=${mnemonic}` }, {}, { address: addrM }],
  ["legacy mnemonic", { legacy: `DIPCOIN_MNEMONIC=${mnemonic}` }, {}, { address: addrM }],
  [
    "new file replaces the whole legacy file",
    {
      primary: `DIPTRADE_MNEMONIC=${mnemonic}`,
      legacy: `${key("DIPCOIN", keyB)}DIPCOIN_NETWORK=testnet`,
    },
    {},
    { address: addrM, network: "mainnet" },
  ],
  [
    "an omitted network defaults to mainnet",
    { primary: key("DIPTRADE", keyA) },
    {},
    { address: addrA, network: "mainnet" },
  ],
  [
    "a blank network in the global file falls back to the legacy name",
    { primary: `${key("DIPTRADE", keyA)}DIPTRADE_NETWORK=\nDIPCOIN_NETWORK=testnet` },
    {},
    { address: addrA, network: "testnet" },
  ],
  ["new shell names", {}, { DIPTRADE_PRIVATE_KEY: keyA }, { address: addrA }],
  ["legacy shell names", {}, { DIPCOIN_PRIVATE_KEY: keyA }, { address: addrA }],
  [
    "new name wins within one source",
    {},
    { DIPTRADE_PRIVATE_KEY: keyA, DIPCOIN_PRIVATE_KEY: keyB },
    { address: addrA },
  ],
  [
    "legacy shell variables still override the new global file",
    { primary: `${key("DIPTRADE", keyB)}DIPTRADE_NETWORK=mainnet` },
    { DIPCOIN_PRIVATE_KEY: keyA, DIPCOIN_NETWORK: "testnet" },
    { address: addrA, network: "testnet" },
  ],
  [
    "legacy global file still overrides new names in cwd .env",
    { legacy: key("DIPCOIN", keyA), local: key("DIPTRADE", keyB) },
    {},
    { address: addrA },
  ],
  ["legacy names in cwd .env", { local: key("DIPCOIN", keyA) }, {}, { address: addrA }],
  [
    "a legacy private key beats a new mnemonic",
    {},
    { DIPTRADE_MNEMONIC: mnemonic, DIPCOIN_PRIVATE_KEY: keyA },
    { address: addrA },
  ],
  [
    "blank new names fall back to legacy names",
    {},
    {
      DIPTRADE_PRIVATE_KEY: "",
      DIPTRADE_MNEMONIC: mnemonic,
      DIPTRADE_NETWORK: " ",
      DIPTRADE_RPC_URL: "",
      DIPCOIN_PRIVATE_KEY: keyA,
      DIPCOIN_NETWORK: "testnet",
      DIPCOIN_RPC_URL: "https://a.invalid",
    },
    { address: addrA, network: "testnet", customRpc: "https://a.invalid" },
  ],
  [
    "a blank new mnemonic falls back to the legacy mnemonic",
    { primary: `DIPTRADE_MNEMONIC=\nDIPCOIN_MNEMONIC=${mnemonic}` },
    {},
    { address: addrM },
  ],
  [
    "blank shell variables do not let cwd .env beat the global file",
    { primary: key("DIPTRADE", keyA), local: key("DIPCOIN", keyB) },
    { DIPTRADE_PRIVATE_KEY: "", DIPCOIN_PRIVATE_KEY: "" },
    { address: addrA },
  ],
]) {
  test(`config: ${name}`, () => {
    const actual = evaluate(sandbox(files), probe, env);
    for (const [field, value] of Object.entries(expected)) assert.equal(actual[field], value);
  });
}

for (const prefix of ["DIPTRADE", "DIPCOIN"]) {
  for (const value of ["", "  "]) {
    const name = `${prefix}_NETWORK=${JSON.stringify(value)}`;
    for (const [source, files, env] of [
      ["shell", {}, { DIPTRADE_PRIVATE_KEY: keyA, [`${prefix}_NETWORK`]: value }],
      ["global file", { primary: `${key("DIPTRADE", keyA)}${name}\n` }, {}],
    ]) {
      test(`${name} in the ${source} is rejected without a fallback`, () => {
        const args = [path.join(repo, "cli/index.ts"), "account", "info"];
        const result = node(sandbox(files), args, { env });
        assert.equal(result.status, 1);
        assert.match(result.stderr, /Invalid network/);
      });
    }
  }
}

test("missing credentials point to the new file and names", () => {
  const box = sandbox();
  const result = node(box, [path.join(repo, "cli/index.ts"), "account", "info"]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /DIPTRADE_PRIVATE_KEY or DIPTRADE_MNEMONIC not set/);
  assert.match(result.stderr, /~\/\.config\/diptrade\/env/);
  assert.match(result.stderr, /diptrade-cli setup import/);
  assert.match(result.stderr, /diptrade-cli setup generate/);
  assert.doesNotMatch(result.stderr, /cat >|mkdir/);
  assert.doesNotMatch(result.stderr, /dipcoin/i);
});

test("an unreadable global file fails instead of using cwd .env", () => {
  const box = sandbox({ local: key("DIPTRADE", keyB) });
  // A directory fails to read even when the tests run as root.
  const file = path.join(box.home, ".config", "diptrade", "env");
  fs.mkdirSync(file, { recursive: true });
  const result = node(box, [path.join(repo, "cli/index.ts"), "account", "info"]);
  assert.equal(result.status, 1);
  assert.ok(result.stderr.includes(`Cannot read config file ${file}`), result.stderr);
});

for (const [dir, files] of [
  ["diptrade", { primary: key("DIPTRADE", keyA), legacy: key("DIPCOIN", keyB) }],
  ["dipcoin", { legacy: key("DIPCOIN", keyA), local: key("DIPTRADE", keyB) }],
]) {
  // Root ignores directory permissions.
  const skip = !process.getuid?.();
  test(`an inaccessible ${dir} directory fails instead of using another wallet`, { skip }, () => {
    const box = sandbox(files);
    const parent = path.join(box.home, ".config", dir);
    fs.chmodSync(parent, 0o000);
    try {
      const result = node(box, [path.join(repo, "cli/index.ts"), "account", "info"]);
      assert.equal(result.status, 1);
      const expected = `Cannot read config file ${path.join(parent, "env")}: EACCES`;
      assert.ok(result.stderr.includes(expected), result.stderr);
    } finally {
      fs.chmodSync(parent, 0o700);
    }
  });
}

test("setup import writes a private file", () => {
  const box = sandbox();
  const result = node(box, [path.join(repo, "cli/index.ts"), "setup", "import"], {
    input: keyA + "\n",
  });
  assert.equal(result.status, 0, result.stderr);
  assert.doesNotMatch(result.stdout + result.stderr, /suiprivkey1[a-z0-9]/);
  const file = path.join(box.home, ".config", "diptrade", "env");
  assert.equal(
    fs.readFileSync(file, "utf8"),
    `DIPTRADE_PRIVATE_KEY=${keyA}\nDIPTRADE_NETWORK=mainnet\n`
  );
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.equal(fs.statSync(path.dirname(file)).mode & 0o777, 0o700);
  assert.equal(evaluate(box, probe).address, addrA);
});

test("setup overwrites a file with loose permissions privately", () => {
  const box = sandbox({ primary: key("DIPTRADE", keyB) });
  const file = path.join(box.home, ".config", "diptrade", "env");
  fs.chmodSync(file, 0o644);
  const result = node(box, [path.join(repo, "cli/index.ts"), "setup", "generate"], {
    input: "y\n",
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ["env"]);
  assert.notEqual(evaluate(box, probe).address, addrB);
});

for (const command of ["generate", "import"]) {
  test(`setup ${command} keeps the active legacy wallet when declined`, () => {
    const box = sandbox({ legacy: key("DIPCOIN", keyB) });
    const result = node(box, [path.join(repo, "cli/index.ts"), "setup", command], { input: "n\n" });
    assert.equal(result.status, 1);
    assert.match(result.stdout, /dipcoin\/env.*diptrade\/env will take precedence/);
    assert.match(result.stderr, /Aborted/);
    assert.equal(fs.existsSync(path.join(box.home, ".config", "diptrade", "env")), false);
    assert.equal(evaluate(box, probe).address, addrB);
  });
}

test("setup generate replaces the active legacy wallet when confirmed", () => {
  const legacy = key("DIPCOIN", keyB);
  const box = sandbox({ legacy });
  const result = node(box, [path.join(repo, "cli/index.ts"), "setup", "generate"], {
    input: "y\n",
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /dipcoin\/env.*diptrade\/env will take precedence/);
  assert.equal(fs.readFileSync(path.join(box.home, ".config", "dipcoin", "env"), "utf8"), legacy);
  const { address } = evaluate(box, probe);
  assert.notEqual(address, addrB);
  assert.ok(result.stdout.includes(address));
});

test("referral choices are saved in the new directory and honored from either", () => {
  const box = sandbox();
  const code = `
const fs = require("node:fs");
const { offerReferral, rememberReferralChoice } = require(${JSON.stringify(
    path.join(repo, "cli/utils/referral.ts")
  )});
const readline = require("node:readline/promises");
process.stdin.isTTY = process.stdout.isTTY = true;
const log = console.log;
console.log = () => {};
let prompts = 0;
readline.createInterface = () => ({
  once() {}, close() {}, question: async () => (prompts++, "skip"),
});
const sdk = (address) => ({ address, optionsField: { network: "mainnet" } });
const offer = async (address) => {
  prompts = 0;
  await offerReferral({ optsWithGlobals: () => ({}) }, () => sdk(address));
  return prompts;
};
(async () => {
  const dir = process.env.HOME + "/.config/";
  fs.mkdirSync(dir + "dipcoin/referrals", { recursive: true });
  fs.writeFileSync(dir + "dipcoin/referrals/mainnet-0xold", "bound");
  rememberReferralChoice(sdk("0xnew"), "bound");
  const out = { old: await offer("0xold"), new: await offer("0xnew"), unknown: await offer("0xunknown") };
  out.saved = fs.readdirSync(dir + "diptrade/referrals").sort();
  out.legacy = fs.readdirSync(dir + "dipcoin/referrals");
  log(JSON.stringify(out));
})();
`;
  assert.deepEqual(evaluate(box, code), {
    old: 0,
    new: 0,
    unknown: 1,
    saved: ["mainnet-0xnew", "mainnet-0xunknown"],
    legacy: ["mainnet-0xold"],
  });
});

test("SDK keeps the former export names as aliases", () => {
  const sdk = require("../src/sdk");
  assert.equal(sdk.DipCoinPerpSDK, sdk.DipTradePerpSDK);
  assert.equal(sdk.initDipCoinPerpSDK, sdk.initDipTradePerpSDK);
});
