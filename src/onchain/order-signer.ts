// Copyright (c) 2025 Dipcoin LLC
// SPDX-License-Identifier: Apache-2.0

import { normalizeSuiAddress } from "@mysten/sui/utils";
import BigNumber from "bignumber.js";

/**
 * The only order payload version this CLI signs. v4 carries `action` and `marketEpoch` and is
 * scoped to the `diptrade.com` domain. The signed bytes must match the API's `OrderData.toString()`
 * (and `@dipcoinlab/perp-ts-library`'s `OrderSigner`) exactly.
 */
export const ORDER_PAYLOAD_VERSION = 4;

export interface Order {
  market: string;
  /** Current epoch of `market`, read from market info. It has no default: a rebase changes it. */
  marketEpoch: number;
  /** Sui address, or a unified display string such as `Sui:0x…`. */
  creator: string;
  isLong: boolean;
  reduceOnly: boolean;
  postOnly: boolean;
  orderbookOnly: boolean;
  ioc: boolean;
  quantity: BigNumber;
  price: BigNumber;
  leverage: BigNumber;
  expiration: BigNumber;
  salt: BigNumber;
}

/**
 * Validate a market epoch from an API response or caller. Never substitutes a default, because
 * an order signed with the wrong epoch is rejected.
 */
export function parseMarketEpoch(value: unknown): number {
  const epoch = typeof value === "string" && /^\d+$/.test(value) ? Number(value) : value;
  if (typeof epoch !== "number" || !Number.isSafeInteger(epoch) || epoch < 0) {
    throw new Error(
      `Missing or invalid marketEpoch (got ${JSON.stringify(value) ?? "nothing"}); order not signed`
    );
  }
  return epoch;
}

function computeOrderFlag(order: Order): number {
  let flag = 0;
  if (order.ioc) flag += 1;
  if (order.postOnly) flag += 2;
  if (order.reduceOnly) flag += 4;
  if (order.isLong) flag += 8;
  if (order.orderbookOnly) flag += 16;
  return flag;
}

/** `0x…` becomes `Sui:0x…`; a value that already names its chain is kept. */
function creatorDisplay(creator: string): string {
  return creator.includes(":") ? creator : `Sui:0x${creator.replace(/^0x/i, "").toLowerCase()}`;
}

function packPayload(fields: [string, string][]): string {
  let result = "{\n";
  for (const [key, value] of fields) {
    result += `"${key}":"${value}",\n`;
  }
  result += '"domain":"diptrade.com"\n';
  result += "}";
  return result;
}

export function getOrderMessageForUIWallet(order: Order): string {
  const flag = computeOrderFlag(order);
  const fields: [string, string][] = [
    ["action", "PlaceOrder"],
    ["market", normalizeSuiAddress(order.market)],
    ["marketEpoch", `${parseMarketEpoch(order.marketEpoch)}`],
    ["creator", creatorDisplay(order.creator)],
    ["isLong", `${order.isLong}`],
    ["reduceOnly", `${order.reduceOnly}`],
    ["postOnly", `${order.postOnly}`],
    ["orderbookOnly", `${order.orderbookOnly}`],
    ["ioc", `${order.ioc || false}`],
    ["quantity", `${order.quantity.toFixed(0)}`],
    ["price", `${order.price.toFixed(0)}`],
    ["leverage", `${order.leverage.toFixed(0)}`],
    ["expiration", `${order.expiration.toFixed(0)}`],
    ["salt", `${order.salt.toFixed(0)}`],
    ["orderFlag", `${flag}`],
  ];
  return packPayload(fields);
}
