// Offline regression tests for v4 order signing. Use a temporary home and a throwaway key.
const { test, after } = require("node:test");
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");

const home = fs.mkdtempSync(path.join(os.tmpdir(), "diptrade-test-"));
process.env.HOME = home;
after(() => fs.rmSync(home, { recursive: true, force: true }));

const { initDipTradePerpSDK } = require("../src/sdk");
const { getOrderMessageForUIWallet, parseMarketEpoch } = require("../src/onchain/order-signer");
const { OrderSide, OrderType } = require("../src/types");
const { API_ENDPOINTS } = require("../src/constants");
const { Ed25519Keypair, Ed25519PublicKey } = require("@mysten/sui/keypairs/ed25519");
const BigNumber = require("bignumber.js");

const sha256 = (text) => createHash("sha256").update(text).digest("hex");
const wei = (n) => new BigNumber(n).shiftedBy(18);

/** Signatures are `<64-byte hex><scheme character><44-character public key>`. */
function verifies(publicKey, message, signature) {
  const serialized = Buffer.concat([
    Buffer.from([0]), // Sui ed25519 scheme flag
    Buffer.from(signature.slice(0, 128), "hex"),
    Buffer.from(publicKey.toRawBytes()),
  ]).toString("base64");
  return publicKey.verifyPersonalMessage(new TextEncoder().encode(message), serialized);
}

// Copied from perp-trade-api src/test/resources/order-signatures/place-order-sdk.json (payload v4),
// which the server test verifies. The signatures and hashes come from the SDK, not from this repo.
const SERVER = {
  market: "0x1111111111111111111111111111111111111111111111111111111111111111",
  creator: "0xe14e74fa6e90067fa82bdf0b2fd3faab6ec649bedb02b662aed5e5c37a8a662c",
  vectors: [
    {
      kind: "normal",
      marketEpoch: 7,
      price: "80000000000000000000000",
      quantity: "50000000000000000",
      leverage: "10000000000000000000",
      salt: "1796601600000",
      signature:
        "9481c4cf8e227b92b47f8ceba664b5c4c1f85f29cea18731a9b92c185b9d8fc8d6b03ea5a2d3559140a2af9bfbc61ca90d0f7df57ade32525350c389043fa90f1lI0Rz/I0Q3tN9fJqkAcIbLEDEiQbDeo+rHhxmyqzssY=",
      orderHash: "cf3647019c6ea245a9d061c61f39df56c8ae9e682f6b2879c125fc1e04bf9fa1",
    },
    {
      kind: "tp",
      marketEpoch: 7,
      price: "0",
      quantity: "50000000000000000",
      leverage: "10000000000000000000",
      salt: "1796601600001",
      signature:
        "18497de233faa96ba57da548e3db7c46ec8ad23b60488853f6089d0f8ee8cbe1a89b2cd9b9e028fba586439976c3be913ad0c732b9eaabd9904cfe608cd5df0b1lI0Rz/I0Q3tN9fJqkAcIbLEDEiQbDeo+rHhxmyqzssY=",
      orderHash: "9549fb0aa8d0d13527c1502aad70b5baa43d8d13a3ed9bcfc492bbbd0b0c4173",
    },
    {
      kind: "sl",
      marketEpoch: 7,
      price: "0",
      quantity: "50000000000000000",
      leverage: "10000000000000000000",
      salt: "1796601600002",
      signature:
        "c03e69b3160622e7e453c73fa35c9aca394a0b626513934be36e1777d693673845000b61cafc7a30b71c5a573c0e66afbf871922add782398f4c83608ef8320a1lI0Rz/I0Q3tN9fJqkAcIbLEDEiQbDeo+rHhxmyqzssY=",
      orderHash: "f10b83afe22af3bb2675b695340ff7ab733003417530522ae33efded1f4094dc",
    },
  ],
};

for (const v of SERVER.vectors) {
  test(`v4 ${v.kind} payload matches the server's signed vector`, async () => {
    const opening = v.kind === "normal";
    const message = getOrderMessageForUIWallet({
      market: SERVER.market,
      marketEpoch: v.marketEpoch,
      creator: SERVER.creator,
      isLong: opening,
      reduceOnly: !opening,
      postOnly: false,
      orderbookOnly: true,
      ioc: false,
      quantity: new BigNumber(v.quantity),
      price: new BigNumber(v.price),
      leverage: new BigNumber(v.leverage),
      expiration: new BigNumber(0),
      salt: new BigNumber(v.salt),
    });
    assert.equal(sha256(message), v.orderHash);
    const publicKey = new Ed25519PublicKey(v.signature.slice(-44));
    assert.ok(await verifies(publicKey, message, v.signature));
  });
}

const sample = {
  market: `0x${"a".repeat(64)}`,
  creator: `0x${"B".repeat(64)}`,
  isLong: true,
  reduceOnly: false,
  postOnly: false,
  orderbookOnly: true,
  ioc: false,
  quantity: wei(1),
  price: wei(100),
  leverage: wei(5),
  expiration: new BigNumber(0),
  salt: new BigNumber(1700000000000),
};

const expected = (f) => `{
"action":"PlaceOrder",
"market":"${f.market}",
"marketEpoch":"${f.epoch}",
"creator":"Sui:${f.creator}",
"isLong":"${f.isLong}",
"reduceOnly":"${f.reduceOnly}",
"postOnly":"false",
"orderbookOnly":"true",
"ioc":"false",
"quantity":"${f.quantity}",
"price":"${f.price}",
"leverage":"${f.leverage}",
"expiration":"0",
"salt":"${f.salt}",
"orderFlag":"${(f.reduceOnly ? 4 : 0) + (f.isLong ? 8 : 0) + 16}",
"domain":"diptrade.com"
}`;

test("serializes v4 byte for byte for marketEpoch 0 and 1", () => {
  for (const marketEpoch of [0, 1]) {
    assert.equal(
      getOrderMessageForUIWallet({ ...sample, marketEpoch }),
      expected({
        market: sample.market,
        epoch: marketEpoch,
        creator: `0x${"b".repeat(64)}`,
        isLong: true,
        reduceOnly: false,
        quantity: "1000000000000000000",
        price: "100000000000000000000",
        leverage: "5000000000000000000",
        salt: "1700000000000",
      })
    );
  }
  assert.equal(
    getOrderMessageForUIWallet({ ...sample, marketEpoch: 1, creator: `Sui:0x${"b".repeat(64)}` }),
    getOrderMessageForUIWallet({ ...sample, marketEpoch: 1 })
  );
});

const INVALID_EPOCHS = [undefined, null, "", " 1", "abc", "1.5", -1, "-1", 1.5, NaN, true, 2 ** 53];

test("never defaults a missing or invalid marketEpoch", () => {
  assert.equal(parseMarketEpoch(0), 0);
  assert.equal(parseMarketEpoch("0"), 0);
  assert.equal(parseMarketEpoch("12"), 12);
  for (const marketEpoch of INVALID_EPOCHS) {
    assert.throws(() => parseMarketEpoch(marketEpoch), /Missing or invalid marketEpoch/);
    assert.throws(
      () => getOrderMessageForUIWallet({ ...sample, marketEpoch }),
      /Missing or invalid marketEpoch/
    );
  }
});

const PERP = { "BTC-PERP": `0x${"b".repeat(64)}`, "SNDK-PERP": `0x${"5".repeat(64)}` };

/** A real SDK with only the network replaced. `epochs` is what market info reports. */
function setup(t, epochs = { "BTC-PERP": 0, "SNDK-PERP": 1 }) {
  const keypair = new Ed25519Keypair();
  const sdk = initDipTradePerpSDK(keypair, { network: "testnet" });
  const posts = [];
  const state = { epochs, listCode: 200 };
  t.mock.method(sdk, "authenticateForTrading", async () => ({ status: true, data: "jwt" }));
  t.mock.method(sdk.httpClient, "get", async (url) => {
    assert.equal(url, API_ENDPOINTS.GET_TRADING_PAIRS);
    const data = Object.entries(state.epochs).map(([symbol, marketEpoch]) => ({
      symbol,
      perpId: PERP[symbol],
      marketEpoch,
    }));
    return { code: state.listCode, data, message: "market list down" };
  });
  t.mock.method(sdk.httpClient, "post", async (url, body) => {
    posts.push({ url, body });
    return { code: 200 };
  });
  return { sdk, keypair, posts, state };
}

async function assertSigned(keypair, signature, fields) {
  const message = expected(fields);
  assert.ok(await verifies(keypair.getPublicKey(), message, signature), message);
}

const openOrder = (symbol, extra) => ({
  symbol,
  market: PERP[symbol],
  side: OrderSide.BUY,
  orderType: OrderType.LIMIT,
  quantity: "2",
  price: "100",
  leverage: "5",
  ...extra,
});

const positionTpSl = (symbol, extra) => ({
  symbol,
  market: PERP[symbol],
  side: OrderSide.SELL,
  isLong: true,
  quantity: "2",
  leverage: "5",
  tp: { triggerPrice: "120" },
  sl: { triggerPrice: "80", orderType: OrderType.LIMIT, orderPrice: "79" },
  ...extra,
});

const signed = (keypair, symbol, epoch, over) => ({
  market: PERP[symbol],
  epoch,
  creator: keypair.getPublicKey().toSuiAddress(),
  isLong: false,
  reduceOnly: true,
  quantity: "2000000000000000000",
  leverage: "5000000000000000000",
  ...over,
});

for (const [symbol, epoch] of [
  ["BTC-PERP", 0],
  ["SNDK-PERP", 1],
]) {
  test(`opening order and attached TP/SL sign ${symbol} with marketEpoch ${epoch}`, async (t) => {
    const { sdk, keypair, posts } = setup(t);
    const result = await sdk.placeOrder(
      openOrder(symbol, {
        tpTriggerPrice: "120",
        slTriggerPrice: "80",
        slOrderType: OrderType.LIMIT,
        slOrderPrice: "79",
      })
    );
    assert.equal(result.status, true, result.error);
    assert.equal(posts.length, 1);
    const [{ url, body }] = posts;
    assert.equal(url, API_ENDPOINTS.PLACE_ORDER);
    assert.equal(body.payloadVersion, 4);
    assert.equal(body.marketEpoch, epoch);
    await assertSigned(
      keypair,
      body.orderSignature,
      signed(keypair, symbol, epoch, {
        isLong: true,
        reduceOnly: false,
        price: "100000000000000000000",
        salt: body.salt,
      })
    );
    await assertSigned(
      keypair,
      body.tpOrderSignature,
      signed(keypair, symbol, epoch, { price: "0", salt: body.tpSalt })
    );
    await assertSigned(
      keypair,
      body.slOrderSignature,
      signed(keypair, symbol, epoch, { price: "79000000000000000000", salt: body.slSalt })
    );
  });

  test(`position TP/SL signs ${symbol} with marketEpoch ${epoch}`, async (t) => {
    const { sdk, keypair, posts } = setup(t);
    for (const legs of [{}, { sl: undefined }, { tp: undefined }]) {
      posts.length = 0;
      const result = await sdk.placePositionTpSlOrders(positionTpSl(symbol, legs));
      assert.equal(result.status, true, result.error);
      assert.equal(posts.length, 1);
      const [{ url, body }] = posts;
      assert.equal(url, API_ENDPOINTS.PLAN_CLOSE_ORDER);
      assert.equal(body.payloadVersion, 4);
      assert.equal(body.marketEpoch, epoch);
      assert.equal("tpOrderSignature" in body, !("tp" in legs));
      assert.equal("slOrderSignature" in body, !("sl" in legs));
      if (body.tpOrderSignature) {
        await assertSigned(
          keypair,
          body.tpOrderSignature,
          signed(keypair, symbol, epoch, { price: "0", salt: body.tpSalt })
        );
      }
      if (body.slOrderSignature) {
        await assertSigned(
          keypair,
          body.slOrderSignature,
          signed(keypair, symbol, epoch, { price: "79000000000000000000", salt: body.slSalt })
        );
      }
    }
  });
}

test("reads marketEpoch again for every placement", async (t) => {
  const { sdk, posts, state } = setup(t);
  await sdk.placeOrder(openOrder("BTC-PERP"));
  state.epochs = { "BTC-PERP": 1 };
  await sdk.placeOrder(openOrder("BTC-PERP"));
  state.epochs = { "BTC-PERP": "2" };
  await sdk.placePositionTpSlOrders(positionTpSl("BTC-PERP"));
  assert.deepEqual(
    posts.map((p) => p.body.marketEpoch),
    [0, 1, 2]
  );
});

test("sends nothing when the marketEpoch cannot be established", async (t) => {
  const { sdk, keypair, posts, state } = setup(t);
  const sign = t.mock.method(keypair, "signPersonalMessage");
  const rejects = async (pattern) => {
    for (const result of [
      await sdk.placeOrder(openOrder("SNDK-PERP", { tpTriggerPrice: "120" })),
      await sdk.placePositionTpSlOrders(positionTpSl("SNDK-PERP")),
    ]) {
      assert.equal(result.status, false);
      assert.match(result.error, pattern);
    }
  };
  for (const marketEpoch of INVALID_EPOCHS) {
    state.epochs = { "SNDK-PERP": marketEpoch };
    await rejects(/SNDK-PERP: Missing or invalid marketEpoch/);
  }
  state.epochs = { "BTC-PERP": 0 };
  await rejects(/is not the SNDK-PERP market/);
  state.listCode = 500;
  await rejects(/failed to load market info \(market list down\)/);
  assert.equal(sign.mock.callCount(), 0);
  assert.equal(posts.length, 0);
});
