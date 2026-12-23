// Offline regression tests. Use a temporary home and never load a user's wallet.
const { test, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { spawnSync } = require("node:child_process");

const home = fs.mkdtempSync(path.join(os.tmpdir(), "diptrade-test-"));
process.env.HOME = home;
after(() => fs.rmSync(home, { recursive: true, force: true }));

const { HttpClient } = require("../src/services/httpClient");
const { loadCachedJwt, saveCachedJwt, clearCachedJwt } = require("../src/utils/jwt-cache");
const { resolveNetwork } = require("../src/config");
const { initDipTradePerpSDK } = require("../src/sdk");
const { Ed25519Keypair } = require("@mysten/sui/keypairs/ed25519");
const deployment = require("../src/config/deployed/mainnet/main_contract.json");

test("curl gets credentials and request data only over stdin", async (t) => {
  const stub = path.join(home, "curl");
  fs.writeFileSync(
    stub,
    `#!${process.execPath}
const config = require("node:fs").readFileSync(0, "utf8");
const inherited = Object.keys(process.env).some((k) => /^(DIPTRADE|DIPCOIN)_(PRIVATE_KEY|MNEMONIC)$/.test(k));
console.log(JSON.stringify({ args: process.argv.slice(2), config, inherited }));
`,
    { mode: 0o700 }
  );
  const env = process.env;
  process.env = {
    ...env,
    PATH: home,
    DIPTRADE_PRIVATE_KEY: "dummy",
    DIPTRADE_MNEMONIC: "dummy",
    DIPCOIN_PRIVATE_KEY: "dummy",
    DIPCOIN_MNEMONIC: "dummy",
  };
  t.after(() => {
    process.env = env;
  });
  const http = new HttpClient("https://example.invalid");
  http.setAuthToken("test-token");
  const data = { signature: 'dummy"\\\nurl = "other"' };
  const login = await http.post("/api/authorize", data);
  const order = await http.post("/api/perp-trade-api/trade/placeorder", data);
  const form = await http.postForm("/api/dipcoin-point/team/join", { referralCode: "A+B" });
  for (const request of [login, order, form]) {
    assert.equal(request.inherited, false);
    assert.doesNotMatch(request.args.join(" "), /Bearer|test-token|signature|dummy|referralCode/);
    assert.equal(request.args[0], "-q");
    assert.equal(request.config.match(/^url = /gm).length, 1);
  }
  assert.doesNotMatch(login.config, /Authorization/);
  assert.match(order.config, /Authorization: Bearer test-token/);
  assert.ok(order.config.includes("data-raw = " + JSON.stringify(JSON.stringify(data))));
  assert.match(form.config, /referralCode=A%2BB/);
  http.setAuthToken("bad\r\nInjected: header");
  await assert.rejects(http.get("/api/perp-trade-api/orders"), /Invalid HTTP header/);
});

test("JWTs are private and scoped by wallet, network and full API URL", () => {
  const main = { network: "mainnet", apiBaseUrl: "https://example.invalid/v1" };
  const other = { ...main, network: "testnet" };
  const dir = path.join(home, ".config", "diptrade", "jwt");
  fs.mkdirSync(dir, { recursive: true });
  fs.chmodSync(dir, 0o755);
  const token = (ttl) =>
    "a." +
    Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + ttl })).toString(
      "base64url"
    ) +
    ".b";
  const valid = token(3600);
  fs.writeFileSync(path.join(dir, "alice.json"), JSON.stringify({ token: valid, exp: Date.now() }));
  assert.equal(loadCachedJwt("alice", main), null);
  saveCachedJwt("alice", valid, main);
  assert.equal(loadCachedJwt("alice", main), valid);
  assert.equal(loadCachedJwt("alice", other), null);
  assert.equal(loadCachedJwt("bob", main), null);
  for (const apiBaseUrl of ["https://example.invalid/v2", "https://other.invalid/v1"]) {
    assert.equal(loadCachedJwt("alice", { ...main, apiBaseUrl }), null);
  }
  const file = path.join(
    dir,
    fs.readdirSync(dir).find((f) => f !== "alice.json")
  );
  assert.equal(fs.statSync(dir).mode & 0o777, 0o700);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  saveCachedJwt("alice", valid, other);
  clearCachedJwt("alice", other);
  assert.equal(loadCachedJwt("alice", other), null);
  assert.equal(loadCachedJwt("alice", main), valid);
  const entry = JSON.parse(fs.readFileSync(file, "utf8"));
  fs.writeFileSync(file, JSON.stringify({ ...entry, exp: Date.now(), token: token(30) }));
  assert.equal(loadCachedJwt("alice", main), null);
});

test("invalid networks fail before prompting, writing credentials or loading a wallet", () => {
  assert.equal(resolveNetwork("mainnet"), "mainnet");
  assert.equal(resolveNetwork("testnet"), "testnet");
  for (const value of ["testent", "TESTNET", "test-net", "", null, undefined]) {
    assert.throws(() => resolveNetwork(value), /Invalid network/);
  }
  assert.throws(
    () =>
      initDipTradePerpSDK(new Ed25519Keypair(), {
        apiBaseUrl: "https://testnet.invalid",
        network: undefined,
      }),
    /Invalid network/
  );
  const run = (...args) =>
    spawnSync(
      process.execPath,
      ["--import", require.resolve("tsx"), path.resolve("cli/index.ts"), ...args],
      {
        cwd: home,
        env: { HOME: home, PATH: process.env.PATH, DIPTRADE_NETWORK: "testent" },
        encoding: "utf8",
        timeout: 10000,
      }
    );
  for (const args of [
    ["setup", "import", "--network", "testent"],
    ["setup", "generate", "--network", "TESTNET"],
    ["market", "pairs"],
  ]) {
    const result = run(...args);
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /Invalid network/);
    assert.equal(fs.existsSync(path.join(home, ".config", "diptrade", "env")), false);
  }
});

test("main and sub-account login use the selected gateway and matching signed timestamp", async (t) => {
  const wallet = new Ed25519Keypair();
  const sub = new Ed25519Keypair();
  const signed = [];
  for (const key of [wallet, sub]) {
    const sign = key.signPersonalMessage.bind(key);
    t.mock.method(key, "signPersonalMessage", async (bytes) => {
      signed.push(new TextDecoder().decode(bytes));
      return sign(bytes);
    });
  }
  for (const [network, gateway] of [
    ["mainnet", "https://api.diptrade.com"],
    ["testnet", "https://demoapi.dipcoin.io/exchange"],
  ]) {
    const options = { network, subAccountKey: sub };
    const sdk = initDipTradePerpSDK(wallet, options);
    options.network = "testnet";
    Object.assign(sdk.optionsField, { network: "testnet", apiBaseUrl: "https://other.invalid" });
    assert.equal(sdk.optionsField.network, network);
    assert.equal(sdk.optionsField.apiBaseUrl, gateway);
    const requests = [];
    sdk.httpClient.curlRequest = async (method, url, headers, body) => {
      requests.push({ method, url: sdk.httpClient.baseURL + url, body: JSON.parse(body) });
      return { code: 200, data: { token: "dummy" } };
    };
    assert.equal((await sdk.authenticate()).status, true);
    assert.equal((await sdk.authenticateSub()).status, true);
    assert.equal(requests.length, 2);
    for (const [i, { method, url, body }] of requests.entries()) {
      assert.equal(method, "POST");
      assert.equal(url, gateway + "/api/authorize");
      assert.equal(body.userAddress, [wallet, sub][i].toSuiAddress());
      assert.equal(body.isTermAccepted, true);
      if (network === "mainnet") {
        assert.ok(Number.isSafeInteger(body.timestamp) && body.timestamp > 0);
        assert.equal(
          signed.shift(),
          `{"onboardingUrl":"diptrade.com","timestamp":${body.timestamp}}`
        );
      } else {
        assert.equal("timestamp" in body, false);
        assert.equal(signed.shift(), '{"onboardingUrl":"dipcoin.io"}');
      }
    }
  }
});

test("margin uses the verified market for the signature, price and Move call", async (t) => {
  const sdk = initDipTradePerpSDK(new Ed25519Keypair(), { network: "mainnet" });
  const pkg = deployment.packages.at(-1);
  assert.equal(deployment.vaultPackage, pkg);
  assert.equal(deployment.packages.length, 12);
  const ids = Object.values(deployment.markets).map((m) => m.Objects.Perpetual.id);
  assert.equal(new Set(ids).size, 43);
  const warnings = t.mock.method(console, "warn", () => {});
  const futureId = "0x" + "a".repeat(64);
  sdk.suiClient = {
    core: {
      getObject: async () => ({ object: { json: { version: "13", package: "0x123" } } }),
      getObjects: async () => ({ objects: [{ json: { name: "NEW-PERP" } }] }),
    },
  };
  sdk.getPerpetualID = async () => futureId;
  sdk.getOnChainPerpetualIds = async () => [futureId];
  let quoted, signed;
  const payloads = [];
  sdk.fetchSignedPriceFeeds = async ([symbol]) => {
    quoted = symbol;
    return new Map([[symbol, { payload: [1], signature: [2], publicKey: [3] }]]);
  };
  sdk.signUserAmountActionPayload = async (payload) => {
    payloads.push(payload);
    signed = payload.market;
    return { userAddress: [1], salt: 1, expiration: 0, signature: [2], publicKey: [3] };
  };
  for (const [symbol, priceSymbol, expected] of [
    ["SPACEX-PERP", "SPCX-PERP", deployment.markets["SPCX-PERP"].Objects.Perpetual.id],
    ["JP225-PERP", "JP225-PERP", deployment.markets["JP225-PERP"].Objects.Perpetual.id],
    ["NEW-PERP", "NEW-PERP", futureId],
  ]) {
    const tx = await sdk.buildMarginTransaction({ symbol, amount: 1 }, "add");
    const { commands, inputs } = tx.getData();
    assert.equal(quoted, priceSymbol);
    assert.equal(signed, expected);
    assert.equal(commands[0].MoveCall.package, pkg);
    assert.equal(commands[1].MoveCall.package, pkg);
    assert.equal(
      inputs[commands[1].MoveCall.arguments[2].Input].UnresolvedObject.objectId,
      expected
    );
  }
  assert.match(warnings.mock.calls[0].arguments[0], /v12.*v13/);
  for (const action of ["add", "remove"]) {
    const params = { symbol: "BTC-PERP", amount: 1, accountAddress: "0x111", gasBudget: 1000 };
    const pending = sdk.buildMarginTransaction(params, action);
    Object.assign(params, {
      amount: 55,
      accountAddress: "0x222",
      perpId: futureId,
      gasBudget: 2000,
    });
    const tx = await pending;
    assert.deepEqual(payloads.at(-1), {
      action: action === "add" ? "AddMargin" : "RemoveMargin",
      market: deployment.markets["BTC-PERP"].Objects.Perpetual.id,
      user: "0x111",
      amount: "1000000000000000000",
    });
    assert.equal(tx.getData().gasData.budget, "1000");
  }
  await assert.rejects(sdk.resolveMarginPerpId("WRONG-PERP"), /Cannot verify/);
  sdk.getOnChainPerpetualIds = async () => [];
  await assert.rejects(sdk.resolveMarginPerpId("NEW-PERP"), /No registered/);
  sdk.httpClient.get = async () => ({
    code: 200,
    data: { priceList: [], payload: "AQ==", signature: "Ag==", publicKey: "Aw==" },
  });
  await assert.rejects(sdk.requestSignedPriceFeedEntry(["NEW-PERP"]), /Missing signed prices/);
});

test("Vault NAV only requires prices for registered markets", async () => {
  const sdk = initDipTradePerpSDK(new Ed25519Keypair(), { network: "mainnet" });
  const listed = deployment.markets["SPCX-PERP"].Objects.Perpetual.id;
  const unlisted = deployment.markets["AXS-PERP"].Objects.Perpetual.id;
  const next = "0x" + "b".repeat(64);
  sdk.getOnChainPerpetualIds = async () => [listed, unlisted, next];
  sdk.getCachedTradingPairs = async () => [
    { perpId: listed, symbol: "SPACEX-PERP" },
    { perpId: next, symbol: "NEW-PERP" },
    { perpId: "0x5678", symbol: "PENDING-PERP" },
  ];
  let requested;
  sdk.fetchSignedPriceFeedChunks = async (symbols) => {
    requested = symbols;
    return [];
  };
  const { tx } = await sdk.buildVaultNavTransaction("0x1234");
  assert.deepEqual(requested, ["SPCX-PERP", "AXS-PERP", "NEW-PERP"]);
  assert.equal(tx.getData().commands.length, 4);
  sdk.getCachedTradingPairs = async () => [];
  await assert.rejects(sdk.buildVaultNavTransaction("0x1234"), /No price symbol/);
});
