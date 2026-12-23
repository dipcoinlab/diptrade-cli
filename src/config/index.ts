// Copyright (c) 2025 Dipcoin LLC
// SPDX-License-Identifier: Apache-2.0

import { DipTradePerpSDKOptions } from "../types";

/**
 * Default API base URLs
 */
export const DEFAULT_API_URLS = {
  mainnet: "https://api.diptrade.com",
  testnet: "https://demoapi.dipcoin.io/exchange",
};

export function resolveNetwork(input: unknown): DipTradePerpSDKOptions["network"] {
  if (input === "mainnet" || input === "testnet") return input;
  throw new Error("Invalid network. Expected exactly 'mainnet' or 'testnet'.");
}

/**
 * Initialize SDK options with defaults
 */
export function initSDKOptions(
  options: Partial<DipTradePerpSDKOptions> & { network: "mainnet" | "testnet" }
): DipTradePerpSDKOptions {
  const network = resolveNetwork(options.network);
  return {
    apiBaseUrl: options.apiBaseUrl || DEFAULT_API_URLS[network],
    network,
    customRpc: options.customRpc,
    subAccountKey: options.subAccountKey,
  };
}
