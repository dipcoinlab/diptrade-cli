// Copyright (c) 2025 Dipcoin LLC
// SPDX-License-Identifier: Apache-2.0

import { bcs } from "@mysten/sui/bcs";
import { Keypair, parseSerializedSignature } from "@mysten/sui/cryptography";
import { Transaction } from "@mysten/sui/transactions";
import { initSDKOptions } from "../config";
import BigNumber from "bignumber.js";
import { SuiPriceServiceConnection, SuiPythClient } from "@pythnetwork/pyth-sui-js";
import { API_ENDPOINTS, DECIMALS, TESTNET_ONBOARDING_MESSAGE, PYTH_CONFIG } from "../constants";
import { HttpClient } from "../services/httpClient";
import {
  getOrderMessageForUIWallet,
  parseMarketEpoch,
  ORDER_PAYLOAD_VERSION,
  executeTxBlock,
  signAndExecuteTransactionWithFreshGas,
  getOraclePrice as getOnChainOraclePrice,
  depositToBank as onChainDepositToBank,
  withdrawFromBank as onChainWithdrawFromBank,
  setSubAccount as onChainSetSubAccount,
  buildAddMarginTx,
  buildRemoveMarginTx,
  buildSetOraclePriceTx,
  createSuiClient,
  formatExecutionError,
  getObjectJson,
  getObjectsJson,
  getDynamicFieldJson,
} from "../onchain";
import type { SuiClient, TxExecutionResult } from "../onchain";
import {
  AccountInfo,
  AccountInfoParams,
  AccountInfoResponse,
  AdjustLeverageParams,
  BalanceChange,
  BalanceChangesParams,
  CancelOrderParams,
  CancelTpSlOrdersParams,
  DipTradePerpSDKOptions,
  FundingSettlement,
  FundingSettlementsParams,
  HistoryOrder,
  HistoryOrdersParams,
  MarginAdjustmentParams,
  OpenOrder,
  OpenOrdersParams,
  OpenOrdersResponse,
  OrderBook,
  OrderBookEntry,
  OrderResponse,
  OrderSide,
  OrderType,
  PageResponse,
  PlaceOrderParams,
  PlaceTpSlOrdersParams,
  PlaceTpSlOrdersResult,
  Position,
  PositionTpSlOrder,
  PositionsParams,
  PositionsResponse,
  SDKResponse,
  Ticker,
  TpSlMode,
  TpSlOrderConfig,
  TradingPair,
  TradingPairsResponse,
  UserConfig,
} from "../types";
import {
  formatError,
  formatNormalToWei,
  formatNormalToWeiBN,
  fromExportedKeypair,
  readFile,
  signMessage,
} from "../utils";
import { loadCachedJwt, saveCachedJwt, clearCachedJwt } from "../utils/jwt-cache";

/**
 * DipTrade Perpetual Trading SDK
 */
export class DipTradePerpSDK {
  private httpClient: HttpClient;
  private keypair: Keypair;
  private subKeypair?: Keypair;
  private walletAddress: string;
  private subAddress?: string;
  private readonly options: DipTradePerpSDKOptions;
  private jwtToken?: string;
  private subJwtToken?: string;
  private isAuthenticating = false;
  private isSubAuthenticating = false;
  private deploymentConfig: any;
  private suiClient: SuiClient;
  private priceServiceConnection?: SuiPriceServiceConnection;
  private pythClient?: SuiPythClient;
  private tradingPairsCache?: TradingPair[];
  private tradingPairsCacheTimestamp?: number;

  /**
   * Initialize SDK
   * @param privateKey Private key string or keypair
   * @param options SDK configuration options
   */
  constructor(privateKey: string | Keypair, config: Parameters<typeof initSDKOptions>[0]) {
    // Keep the HTTP client, cache namespace and chain on the same immutable configuration.
    const options = Object.freeze(initSDKOptions(config));
    this.options = options;
    this.httpClient = new HttpClient(options.apiBaseUrl);

    // Initialize main keypair
    if (typeof privateKey === "string") {
      this.keypair = fromExportedKeypair(privateKey);
    } else {
      this.keypair = privateKey;
    }

    // Initialize sub-account keypair if provided
    if (options.subAccountKey) {
      if (typeof options.subAccountKey === "string") {
        this.subKeypair = fromExportedKeypair(options.subAccountKey);
      } else {
        this.subKeypair = options.subAccountKey;
      }
      this.subAddress = this.subKeypair.getPublicKey().toSuiAddress();
    }

    // Get wallet address
    this.walletAddress = this.keypair.getPublicKey().toSuiAddress();
    this.httpClient.setWalletAddress(this.walletAddress);
    this.deploymentConfig = readFile(`config/deployed/${options.network}/main_contract.json`);
    this.suiClient = createSuiClient(options.network, options.customRpc);
  }

  /**
   * Get wallet address
   */
  get address(): string {
    return this.walletAddress;
  }

  /**
   * Get sub-account wallet address (if configured)
   */
  get subAccountAddress(): string | undefined {
    return this.subAddress;
  }

  /**
   * Get SDK options
   */
  get optionsField(): DipTradePerpSDKOptions {
    return { ...this.options };
  }

  private async requestAuthorization(keypair: Keypair) {
    // Mainnet verifies the exact millisecond timestamp in both the message and request.
    const timestamp = this.options.network === "mainnet" ? Date.now() : undefined;
    const message =
      timestamp === undefined
        ? TESTNET_ONBOARDING_MESSAGE
        : JSON.stringify({ onboardingUrl: "diptrade.com", timestamp });
    const signature = await signMessage(keypair, new TextEncoder().encode(message));
    return this.httpClient.post<{ token: string }>(API_ENDPOINTS.AUTHORIZE, {
      userAddress: keypair.toSuiAddress(),
      isTermAccepted: true,
      signature,
      ...(timestamp === undefined ? {} : { timestamp }),
    });
  }

  /**
   * Authenticate and get JWT token (onboarding)
   * This method signs the onboarding message and exchanges it for a JWT token
   * @returns JWT token
   */
  async authenticate(): Promise<SDKResponse<string>> {
    try {
      // If already authenticated in this process, return it
      if (this.jwtToken) {
        return { status: true, data: this.jwtToken };
      }

      // Try loading from local cache
      const cached = loadCachedJwt(this.walletAddress, this.options);
      if (cached) {
        this.jwtToken = cached;
        this.httpClient.setAuthToken(cached);
        return { status: true, data: cached };
      }

      // Prevent concurrent authentication requests
      if (this.isAuthenticating) {
        await new Promise((resolve) => setTimeout(resolve, 100));
        if (this.jwtToken) {
          return { status: true, data: this.jwtToken };
        }
      }

      this.isAuthenticating = true;

      const response = await this.requestAuthorization(this.keypair);

      if (response.code === 200 && response.data?.token) {
        this.jwtToken = response.data.token;
        this.httpClient.setAuthToken(this.jwtToken);
        saveCachedJwt(this.walletAddress, this.jwtToken, this.options);
        this.isAuthenticating = false;
        return { status: true, data: this.jwtToken };
      } else {
        this.isAuthenticating = false;
        return { status: false, error: response.message || "Failed to authenticate" };
      }
    } catch (error) {
      this.isAuthenticating = false;
      return { status: false, error: formatError(error) };
    }
  }

  /**
   * Authenticate sub-account and get JWT token
   * Used for trading operations when sub-account is configured
   */
  async authenticateSub(): Promise<SDKResponse<string>> {
    if (!this.subKeypair) {
      return { status: false, error: "Sub-account keypair not configured" };
    }

    const subAddress = this.subKeypair.getPublicKey().toSuiAddress();

    try {
      if (this.subJwtToken) {
        return { status: true, data: this.subJwtToken };
      }

      // Try loading from local cache
      const cached = loadCachedJwt(subAddress, this.options);
      if (cached) {
        this.subJwtToken = cached;
        return { status: true, data: cached };
      }

      if (this.isSubAuthenticating) {
        await new Promise((resolve) => setTimeout(resolve, 100));
        if (this.subJwtToken) {
          return { status: true, data: this.subJwtToken };
        }
      }

      this.isSubAuthenticating = true;

      const response = await this.requestAuthorization(this.subKeypair);

      if (response.code === 200 && response.data?.token) {
        this.subJwtToken = response.data.token;
        saveCachedJwt(subAddress, this.subJwtToken, this.options);
        this.isSubAuthenticating = false;
        return { status: true, data: this.subJwtToken };
      } else {
        this.isSubAuthenticating = false;
        return { status: false, error: response.message || "Failed to authenticate sub-account" };
      }
    } catch (error) {
      this.isSubAuthenticating = false;
      return { status: false, error: formatError(error) };
    }
  }

  /**
   * Authenticate for trading operations
   * Uses sub-account if configured, otherwise falls back to main account
   */
  private async authenticateForTrading(): Promise<SDKResponse<string>> {
    if (this.subKeypair) {
      const subAuth = await this.authenticateSub();
      if (subAuth.status && subAuth.data) {
        this.httpClient.setAuthToken(subAuth.data);
        if (this.subAddress) {
          this.httpClient.setWalletAddress(this.subAddress);
        }
        return subAuth;
      }
      return subAuth;
    }
    return this.authenticate();
  }

  /**
   * Restore main account auth context after trading operations
   */
  private restoreMainAuth(): void {
    this.httpClient.setWalletAddress(this.walletAddress);
    if (this.jwtToken) {
      this.httpClient.setAuthToken(this.jwtToken);
    }
  }

  /**
   * Get JWT token, authenticate if needed
   * @param forceRefresh Force refresh the token even if one exists
   * @returns JWT token
   */
  async getJWTToken(forceRefresh = false): Promise<SDKResponse<string>> {
    if (forceRefresh) {
      clearCachedJwt(this.walletAddress, this.options);
      this.jwtToken = undefined;
      this.httpClient.setAuthToken("");
    }
    return this.authenticate();
  }

  /**
   * Clear JWT token (logout)
   */
  clearAuth(): void {
    clearCachedJwt(this.walletAddress, this.options);
    if (this.subAddress) clearCachedJwt(this.subAddress, this.options);
    this.jwtToken = undefined;
    this.subJwtToken = undefined;
    this.httpClient.setAuthToken("");
  }

  /**
   * Payload fields that bind a signature to the market's current epoch. Fetched for every
   * placement, never from the trading-pair cache, because a rebase changes the epoch.
   * Spread into both the signed order and the request body so the two cannot differ.
   */
  private async getOrderMarketFields(symbol: string, market: string) {
    const pairs = await this.getTradingPairs();
    if (!pairs.status) {
      throw new Error(`Cannot sign order: failed to load market info (${pairs.error})`);
    }
    const perpId = this.normalizeSuiAddress(market);
    const pair = pairs.data?.find(
      (p) =>
        p.symbol?.toUpperCase() === symbol.toUpperCase() &&
        typeof p.perpId === "string" &&
        this.normalizeSuiAddress(p.perpId) === perpId
    );
    if (!pair) {
      throw new Error(`Cannot sign order: PerpetualID ${market} is not the ${symbol} market`);
    }
    try {
      return {
        payloadVersion: ORDER_PAYLOAD_VERSION,
        marketEpoch: parseMarketEpoch(pair.marketEpoch),
      };
    } catch (error) {
      throw new Error(`${symbol}: ${formatError(error)}`);
    }
  }

  /**
   * Place an order
   * @param params Order parameters
   * @returns Order response
   */
  async placeOrder(params: PlaceOrderParams): Promise<SDKResponse<OrderResponse>> {
    try {
      // Use sub-account auth for trading if configured
      const authResult = await this.authenticateForTrading();
      if (!authResult.status) {
        this.restoreMainAuth();
        return {
          status: false,
          error: authResult.error || "Authentication failed",
        };
      }

      // Validate required parameters
      if (
        !params.symbol ||
        !params.side ||
        !params.orderType ||
        !params.quantity ||
        !params.leverage
      ) {
        throw new Error("Missing required order parameters");
      }

      if (params.orderType === OrderType.LIMIT && !params.price) {
        throw new Error("Price is required for LIMIT orders");
      }

      const {
        symbol,
        side,
        orderType,
        quantity,
        price,
        leverage,
        market,
        reduceOnly = false,
        clientId = "",
        creator,
        tpTriggerPrice,
        tpOrderType = OrderType.MARKET,
        tpOrderPrice = "",
        slTriggerPrice,
        slOrderType = OrderType.MARKET,
        slOrderPrice = "",
      } = params;

      // Resolve creator: explicit creator (vault address), or main wallet address
      const orderCreator = creator || this.walletAddress;
      // Use sub-account keypair for signing if available, otherwise main keypair
      const signingKeypair = this.subKeypair || this.keypair;

      // Validate market parameter - it must be a PerpetualID, not a symbol
      if (!market) {
        throw new Error(
          "Market (PerpetualID) is required. Please provide the market parameter with the PerpetualID for the trading pair."
        );
      }

      // Convert to BigNumber for calculations
      // For MARKET orders, price can be empty string, which will be converted to 0
      const priceBN = price && price !== "" ? formatNormalToWeiBN(price) : new BigNumber(0);
      const quantityBN = formatNormalToWeiBN(quantity);
      const leverageBN = formatNormalToWeiBN(leverage);
      const expirationBN = new BigNumber(0);
      const saltBN = new BigNumber(+new Date());

      const marketFields = await this.getOrderMarketFields(symbol, market);

      // Build main order object
      // Note: market must be the PerpetualID (e.g., "0xc1b1cf3d774bcfcbd6d71158a4259f2d99fccbf64ffc34f32700f8a771587d99")
      const order = {
        ...marketFields,
        market: market,
        creator: orderCreator,
        isLong: side === OrderSide.BUY,
        reduceOnly,
        postOnly: false,
        orderbookOnly: true,
        ioc: false,
        quantity: quantityBN,
        price: orderType === OrderType.LIMIT ? priceBN : new BigNumber(0),
        leverage: leverageBN,
        expiration: expirationBN,
        salt: saltBN,
      };

      // Build TP order if trigger price is provided
      let tpOrder = null;
      let tpSalt = null;
      if (tpTriggerPrice) {
        tpSalt = new BigNumber(Date.now() + 1);
        tpOrder = {
          ...marketFields,
          market: order.market,
          creator: orderCreator,
          isLong: !order.isLong,
          reduceOnly: true,
          postOnly: false,
          orderbookOnly: true,
          ioc: false,
          quantity: quantityBN,
          price:
            tpOrderType === OrderType.LIMIT
              ? formatNormalToWeiBN(tpOrderPrice || tpTriggerPrice)
              : formatNormalToWeiBN(""),
          leverage: leverageBN,
          expiration: expirationBN,
          salt: tpSalt,
        };
      }

      // Build SL order if trigger price is provided
      let slOrder = null;
      let slSalt = null;
      if (slTriggerPrice) {
        slSalt = new BigNumber(Date.now() + 2);
        slOrder = {
          ...marketFields,
          market: order.market,
          creator: orderCreator,
          isLong: !order.isLong,
          reduceOnly: true,
          postOnly: false,
          orderbookOnly: true,
          ioc: false,
          quantity: quantityBN,
          price:
            slOrderType === OrderType.LIMIT
              ? formatNormalToWeiBN(slOrderPrice || slTriggerPrice)
              : formatNormalToWeiBN(""),
          leverage: leverageBN,
          expiration: expirationBN,
          salt: slSalt,
        };
      }

      // Generate order message for signing
      const orderMsg = getOrderMessageForUIWallet(order);
      const orderHashBytes = new TextEncoder().encode(orderMsg);

      // Sign main order
      const orderSignature = await signMessage(signingKeypair, orderHashBytes);

      // Sign TP order if exists
      let tpOrderSignature: string | undefined;
      if (tpOrder) {
        const tpOrderMsg = getOrderMessageForUIWallet(tpOrder);
        const tpOrderHashBytes = new TextEncoder().encode(tpOrderMsg);
        tpOrderSignature = await signMessage(signingKeypair, tpOrderHashBytes);
      }

      // Sign SL order if exists
      let slOrderSignature: string | undefined;
      if (slOrder) {
        const slOrderMsg = getOrderMessageForUIWallet(slOrder);
        const slOrderHashBytes = new TextEncoder().encode(slOrderMsg);
        slOrderSignature = await signMessage(signingKeypair, slOrderHashBytes);
      }

      // Build request parameters
      // Match ts-frontend: always use formatNormalToWei(price) regardless of order type
      // For MARKET orders, price will be empty string which converts to "0"
      const requestParams: Record<string, any> = {
        symbol,
        side,
        orderType,
        quantity: formatNormalToWei(quantity),
        price: formatNormalToWei(price || ""),
        leverage: formatNormalToWei(leverage),
        salt: saltBN.toString(),
        creator: orderCreator,
        clientId,
        reduceOnly,
        orderSignature,
        ...marketFields,
      };

      // Add TP parameters if exists
      if (tpTriggerPrice && tpOrderSignature) {
        requestParams.tpOrderSignature = tpOrderSignature;
        requestParams.tpTriggerPrice = formatNormalToWei(tpTriggerPrice);
        requestParams.tpOrderType = tpOrderType;
        requestParams.tpOrderPrice =
          tpOrderType === OrderType.LIMIT
            ? formatNormalToWei(tpOrderPrice || tpTriggerPrice)
            : formatNormalToWei("");
        requestParams.tpSalt = tpSalt?.toString();
        requestParams.triggerWay = "oracle";
      }

      // Add SL parameters if exists
      if (slTriggerPrice && slOrderSignature) {
        requestParams.slOrderSignature = slOrderSignature;
        requestParams.slTriggerPrice = formatNormalToWei(slTriggerPrice);
        requestParams.slOrderType = slOrderType;
        requestParams.slOrderPrice =
          slOrderType === OrderType.LIMIT
            ? formatNormalToWei(slOrderPrice || slTriggerPrice)
            : formatNormalToWei("");
        requestParams.slSalt = slSalt?.toString();
      }

      // Send request
      // Match ts-frontend and Java: use JSON POST request, not form-urlencoded
      // ts-frontend's postForm actually sends JSON with Content-Type: application/json
      const response = await this.httpClient.post<OrderResponse>(
        API_ENDPOINTS.PLACE_ORDER,
        requestParams
      );

      // Handle JWT expiration
      if (response.code === 1000) {
        this.clearAuth();
        const retryAuth = await this.authenticateForTrading();
        if (retryAuth.status) {
          // Retry the request
          const retryResponse = await this.httpClient.post<OrderResponse>(
            API_ENDPOINTS.PLACE_ORDER,
            requestParams
          );
          this.restoreMainAuth();
          if (retryResponse.code === 200) {
            return {
              status: true,
              data: retryResponse,
            };
          }
        }
        this.restoreMainAuth();
        return {
          status: false,
          error: "Authentication expired and refresh failed",
        };
      }

      this.restoreMainAuth();
      if (response.code === 200) {
        return {
          status: true,
          data: response,
        };
      } else {
        return {
          status: false,
          error: response.message || "Order failed",
          data: response,
        };
      }
    } catch (error) {
      this.restoreMainAuth();
      return {
        status: false,
        error: formatError(error),
      };
    }
  }

  /**
   * Cancel an order
   * @param params Cancel order parameters
   * @returns Cancel order response
   */
  async cancelOrder(params: CancelOrderParams): Promise<SDKResponse<OrderResponse>> {
    try {
      // Use sub-account auth for trading if configured
      const authResult = await this.authenticateForTrading();
      if (!authResult.status) {
        this.restoreMainAuth();
        return {
          status: false,
          error: authResult.error || "Authentication failed",
        };
      }

      const { symbol, orderHashes, parentAddress = this.walletAddress } = params;

      if (!orderHashes || orderHashes.length === 0) {
        throw new Error("Order hashes are required");
      }

      // Use sub-account keypair for signing if available
      const signingKeypair = this.subKeypair || this.keypair;

      // Build cancel order message
      const cancelOrderObj = { orderHashes };
      const orderHashBytes = new TextEncoder().encode(JSON.stringify(cancelOrderObj));

      // Sign the message
      const signature = await signMessage(signingKeypair, orderHashBytes);

      // Build request parameters
      // Match ts-frontend and Java: orderHashes should be an array, not a JSON string
      // JSON POST request will automatically serialize the array
      const requestParams = {
        symbol,
        orderHashes, // Direct array, not JSON.stringify
        signature,
        parentAddress,
      };

      // Send request
      // Match ts-frontend and Java: use JSON POST request, not form-urlencoded
      // ts-frontend's postForm actually sends JSON with Content-Type: application/json
      const response = await this.httpClient.post<OrderResponse>(
        API_ENDPOINTS.CANCEL_ORDER,
        requestParams
      );

      // Handle JWT expiration
      if (response.code === 1000) {
        this.clearAuth();
        const retryAuth = await this.authenticateForTrading();
        if (retryAuth.status) {
          // Retry the request
          const retryResponse = await this.httpClient.post<OrderResponse>(
            API_ENDPOINTS.CANCEL_ORDER,
            requestParams
          );
          this.restoreMainAuth();
          if (retryResponse.code === 200) {
            return {
              status: true,
              data: retryResponse,
            };
          }
        }
        this.restoreMainAuth();
        return {
          status: false,
          error: "Authentication expired and refresh failed",
        };
      }

      this.restoreMainAuth();
      if (response.code === 200) {
        return {
          status: true,
          data: response,
        };
      } else {
        return {
          status: false,
          error: response.message || "Cancellation Failed",
          data: response,
        };
      }
    } catch (error) {
      this.restoreMainAuth();
      return {
        status: false,
        error: formatError(error),
      };
    }
  }

  /**
   * Adjust preferred leverage for a symbol (matches ts-frontend behavior)
   * @param params Adjust leverage parameters
   */
  async adjustLeverage(params: AdjustLeverageParams): Promise<SDKResponse<OrderResponse>> {
    try {
      const authResult = await this.authenticateForTrading();
      if (!authResult.status) {
        this.restoreMainAuth();
        return {
          status: false,
          error: authResult.error || "Authentication failed",
        };
      }

      const { symbol, leverage, marginType = "ISOLATED" } = params;

      if (!symbol) {
        throw new Error("Symbol is required for adjusting leverage");
      }

      if (!this.isPositiveNumber(leverage)) {
        throw new Error("Leverage must be greater than zero");
      }

      const payload = {
        symbol,
        marginType,
        leverage: formatNormalToWei(leverage),
      };

      let response = await this.httpClient.post<OrderResponse>(
        API_ENDPOINTS.ADJUST_LEVERAGE,
        payload
      );

      if (response.code === 1000) {
        this.clearAuth();
        const retryAuth = await this.authenticateForTrading();
        if (retryAuth.status) {
          response = await this.httpClient.post<OrderResponse>(
            API_ENDPOINTS.ADJUST_LEVERAGE,
            payload
          );
        } else {
          this.restoreMainAuth();
          return {
            status: false,
            error: "Authentication expired and refresh failed",
          };
        }
      }

      this.restoreMainAuth();
      if (response.code === 200) {
        return {
          status: true,
          data: response,
        };
      }

      return {
        status: false,
        data: response,
        error: response.message || "Failed to adjust leverage",
      };
    } catch (error) {
      this.restoreMainAuth();
      return {
        status: false,
        error: formatError(error),
      };
    }
  }

  /**
   * Fetch current user config (preferred leverage & margin type) for a symbol
   * Mirrors ts-frontend behavior: GET /user-config/config + formatWeiToNormal
   * @param symbol Trading symbol, e.g. "BTC-PERP"
   */
  async getUserConfig(symbol: string): Promise<SDKResponse<UserConfig>> {
    if (!symbol) {
      return {
        status: false,
        error: "Symbol is required",
      };
    }

    try {
      const authResult = await this.authenticate();
      if (!authResult.status) {
        return {
          status: false,
          error: authResult.error || "Authentication failed",
        };
      }

      const params = { symbol };
      let response = await this.httpClient.get<UserConfig>(API_ENDPOINTS.GET_USER_CONFIG, {
        params,
      });

      if (response.code === 1000) {
        this.clearAuth();
        const retryAuth = await this.authenticate();
        if (retryAuth.status) {
          response = await this.httpClient.get<UserConfig>(API_ENDPOINTS.GET_USER_CONFIG, {
            params,
          });
        } else {
          return {
            status: false,
            error: "Authentication expired and refresh failed",
          };
        }
      }

      if (response.code === 200 && response.data) {
        const rawConfig: Record<string, any> = Array.isArray(response.data)
          ? response.data[0]
          : response.data;

        if (!rawConfig) {
          return {
            status: false,
            error: "User config not found",
          };
        }

        const leverageWei = rawConfig.leverage ?? rawConfig.leverageWei ?? "0";
        const normalizedConfig: UserConfig = {
          ...rawConfig,
          symbol: rawConfig.symbol || symbol,
          marginType: rawConfig.marginType || rawConfig.marginTypeEnum,
          leverageWei,
          leverage: this.formatWeiToNormal(leverageWei),
        };

        return {
          status: true,
          data: normalizedConfig,
        };
      }

      return {
        status: false,
        error: response.message || "Failed to fetch user config",
      };
    } catch (error) {
      return {
        status: false,
        error: formatError(error),
      };
    }
  }

  /**
   * Place or edit TP/SL orders for a position
   */
  async placePositionTpSlOrders(
    params: PlaceTpSlOrdersParams
  ): Promise<SDKResponse<PlaceTpSlOrdersResult>> {
    try {
      const authResult = await this.authenticateForTrading();
      if (!authResult.status) {
        this.restoreMainAuth();
        return {
          status: false,
          error: authResult.error || "Authentication failed",
        };
      }

      // Use sub-account keypair for signing if available
      const signingKeypair = this.subKeypair || this.keypair;

      const {
        symbol,
        market,
        creator,
        side,
        isLong,
        leverage,
        quantity,
        reduceOnly = true,
        postOnly = false,
        orderbookOnly = true,
        ioc = false,
        tp,
        sl,
      } = params;
      const orderCreator = creator || this.walletAddress;

      if (!this.isPositiveNumber(quantity)) {
        return {
          status: false,
          error: "Quantity must be greater than zero",
        };
      }

      const hasTpOrder = this.hasTpSlOrderConfig(tp, quantity);
      const hasSlOrder = this.hasTpSlOrderConfig(sl, quantity);

      if (!hasTpOrder && !hasSlOrder) {
        return {
          status: false,
          error: "At least one TP or SL configuration is required",
        };
      }

      const leverageBN = formatNormalToWeiBN(leverage);
      const leverageWei = formatNormalToWei(leverage);
      const expirationBN = new BigNumber(0);
      const saltBN = new BigNumber(+new Date());
      const slSaltBN = saltBN.plus(1);
      const marketFields = await this.getOrderMarketFields(symbol, market);
      const planPayloadBase = {
        symbol,
        side,
        leverage: leverageWei,
        creator: orderCreator,
        ...marketFields,
      };

      const sendPlanCloseRequest = async (payload: Record<string, any>) => {
        let response = await this.httpClient.post<OrderResponse>(
          API_ENDPOINTS.PLAN_CLOSE_ORDER,
          payload
        );

        if (response.code === 1000) {
          this.clearAuth();
          const retryAuth = await this.authenticateForTrading();
          if (retryAuth.status) {
            response = await this.httpClient.post<OrderResponse>(
              API_ENDPOINTS.PLAN_CLOSE_ORDER,
              payload
            );
          }
        }

        return response;
      };

      const results: PlaceTpSlOrdersResult = {};
      let tpPayload: Record<string, any> | undefined;
      let slPayload: Record<string, any> | undefined;

      if (hasTpOrder && tp) {
        if (!this.isPositiveNumber(tp.triggerPrice)) {
          return {
            status: false,
            error: "TP trigger price must be greater than zero",
          };
        }

        const tpSaltValue = tp.salt ? new BigNumber(tp.salt) : saltBN;
        const tpOrderQuantityBN = formatNormalToWeiBN(tp.quantity ?? quantity);
        const tpOrderPriceBN =
          (tp.orderType || OrderType.MARKET) === OrderType.LIMIT
            ? formatNormalToWeiBN(tp.orderPrice ?? tp.triggerPrice ?? "0")
            : new BigNumber(0);

        const tpOrder = {
          ...marketFields,
          market,
          creator: orderCreator,
          isLong: !isLong,
          reduceOnly,
          postOnly,
          orderbookOnly,
          ioc,
          quantity: tpOrderQuantityBN,
          price: tpOrderPriceBN,
          leverage: leverageBN,
          expiration: expirationBN,
          salt: tpSaltValue,
        };

        const tpOrderMsg = getOrderMessageForUIWallet(tpOrder);
        const tpOrderSignature = await signMessage(
          signingKeypair,
          new TextEncoder().encode(tpOrderMsg)
        );

        tpPayload = {
          ...planPayloadBase,
          tpOrderType: tp.orderType || OrderType.MARKET,
          tpTpslType: tp.tpslType || ("position" as TpSlMode),
          tpTriggerPrice: formatNormalToWei(tp.triggerPrice),
          tpOrderPrice:
            (tp.orderType || OrderType.MARKET) === OrderType.LIMIT
              ? formatNormalToWei(tp.orderPrice ?? tp.triggerPrice ?? "0")
              : "0",
          tpQuantity: formatNormalToWei(tp.quantity ?? quantity),
          tpTriggerWay: tp.triggerWay || "oracle",
          tpSalt: tpSaltValue.toString(),
          tpOrderSignature,
        };

        if (tp.planId !== undefined) {
          tpPayload.tpPlanId = tp.planId;
        }
      }

      if (hasSlOrder && sl) {
        if (!this.isPositiveNumber(sl.triggerPrice)) {
          return {
            status: false,
            error: "SL trigger price must be greater than zero",
          };
        }

        const slSaltValue = sl.salt ? new BigNumber(sl.salt) : slSaltBN;
        const slOrderQuantityBN = formatNormalToWeiBN(sl.quantity ?? quantity);
        const slOrderPriceBN =
          (sl.orderType || OrderType.MARKET) === OrderType.LIMIT
            ? formatNormalToWeiBN(sl.orderPrice ?? sl.triggerPrice ?? "0")
            : new BigNumber(0);

        const slOrder = {
          ...marketFields,
          market,
          creator: orderCreator,
          isLong: !isLong,
          reduceOnly,
          postOnly,
          orderbookOnly,
          ioc,
          quantity: slOrderQuantityBN,
          price: slOrderPriceBN,
          leverage: leverageBN,
          expiration: expirationBN,
          salt: slSaltValue,
        };

        const slOrderMsg = getOrderMessageForUIWallet(slOrder);
        const slOrderSignature = await signMessage(
          signingKeypair,
          new TextEncoder().encode(slOrderMsg)
        );

        slPayload = {
          ...planPayloadBase,
          slOrderType: sl.orderType || OrderType.MARKET,
          slTpslType: sl.tpslType || ("position" as TpSlMode),
          slTriggerPrice: formatNormalToWei(sl.triggerPrice),
          slOrderPrice:
            (sl.orderType || OrderType.MARKET) === OrderType.LIMIT
              ? formatNormalToWei(sl.orderPrice ?? sl.triggerPrice ?? "0")
              : "0",
          slQuantity: formatNormalToWei(sl.quantity ?? quantity),
          slTriggerWay: sl.triggerWay || "oracle",
          slSalt: slSaltValue.toString(),
          slOrderSignature,
        };

        if (sl.planId !== undefined) {
          slPayload.slPlanId = sl.planId;
        }
      }

      if (hasTpOrder && hasSlOrder && tpPayload && slPayload) {
        const payload = {
          ...tpPayload,
          ...slPayload,
        };
        const response = await sendPlanCloseRequest(payload);
        results.tpResult = response;
        results.slResult = response;
      } else if (hasTpOrder && tpPayload) {
        results.tpResult = await sendPlanCloseRequest(tpPayload);
      } else if (hasSlOrder && slPayload) {
        results.slResult = await sendPlanCloseRequest(slPayload);
      }

      const success = [results.tpResult, results.slResult].some((res) => res && res.code === 200);

      if (success) {
        this.restoreMainAuth();
        return {
          status: true,
          data: results,
        };
      }

      this.restoreMainAuth();
      return {
        status: false,
        data: results,
        error:
          results.tpResult?.message || results.slResult?.message || "Failed to place TP/SL order",
      };
    } catch (error) {
      this.restoreMainAuth();
      return {
        status: false,
        error: formatError(error),
      };
    }
  }

  /**
   * Get TP/SL orders for a position
   */
  async getPositionTpSl(
    positionId: string | number,
    tpslType: TpSlMode = "normal",
    parentAddress?: string
  ): Promise<SDKResponse<PositionTpSlOrder[]>> {
    try {
      const authResult = await this.authenticate();
      if (!authResult.status) {
        return {
          status: false,
          error: authResult.error || "Authentication failed",
        };
      }

      const params = {
        positionId,
        tpslType,
        ...(parentAddress ? { parentAddress } : {}),
      };

      let response = await this.httpClient.get<PositionTpSlOrder[]>(
        API_ENDPOINTS.GET_POSITION_TPSL,
        { params }
      );

      if (response.code === 1000) {
        this.clearAuth();
        const retryAuth = await this.authenticate();
        if (retryAuth.status) {
          response = await this.httpClient.get<PositionTpSlOrder[]>(
            API_ENDPOINTS.GET_POSITION_TPSL,
            { params }
          );
        } else {
          return {
            status: false,
            error: "Authentication expired and refresh failed",
          };
        }
      }

      if (response.code === 200) {
        const rawData = Array.isArray(response.data)
          ? response.data
          : (response.data as any)?.data || [];
        const orders = rawData.map((item: any) => this.transformPositionTpSlOrder(item));
        return {
          status: true,
          data: orders,
        };
      }

      return {
        status: false,
        error: response.message || "Failed to fetch TP/SL orders",
      };
    } catch (error) {
      return {
        status: false,
        error: formatError(error),
      };
    }
  }

  /**
   * Cancel TP/SL orders (alias of cancelOrder)
   */
  async cancelTpSlOrders(params: CancelTpSlOrdersParams): Promise<SDKResponse<OrderResponse>> {
    return this.cancelOrder(params);
  }

  /**
   * Get account information
   * @returns Account info response
   */
  async getAccountInfo(params?: AccountInfoParams): Promise<SDKResponse<AccountInfo>> {
    try {
      // Ensure authenticated before making request
      const authResult = await this.authenticate();
      if (!authResult.status) {
        return {
          status: false,
          error: authResult.error || "Authentication failed",
        };
      }

      const queryParams: Record<string, any> = {};
      if (params?.parentAddress) {
        queryParams.parentAddress = params.parentAddress;
      }

      const response = await this.httpClient.get<AccountInfoResponse>(
        API_ENDPOINTS.GET_ACCOUNT_INFO,
        { params: queryParams }
      );

      // Handle JWT expiration (code 1000)
      if (response.code === 1000) {
        // Clear token and retry authentication
        this.clearAuth();
        const retryAuth = await this.authenticate();
        if (retryAuth.status) {
          // Retry the request
          const retryResponse = await this.httpClient.get<AccountInfoResponse>(
            API_ENDPOINTS.GET_ACCOUNT_INFO,
            { params: queryParams }
          );
          if (retryResponse.code === 200 && retryResponse.data) {
            return {
              status: true,
              data: {
                walletBalance: retryResponse.data.walletBalance || "0",
                totalUnrealizedProfit: retryResponse.data.totalUnrealizedProfit || "0",
                accountValue: retryResponse.data.accountValue || "0",
                freeCollateral: retryResponse.data.freeCollateral || "0",
                totalMargin: retryResponse.data.totalMargin || "0",
              },
            };
          }
        }
        return {
          status: false,
          error: "Authentication expired and refresh failed",
        };
      }

      if (response.code === 200 && response.data) {
        return {
          status: true,
          data: {
            walletBalance: response.data.walletBalance || "0",
            totalUnrealizedProfit: response.data.totalUnrealizedProfit || "0",
            accountValue: response.data.accountValue || "0",
            freeCollateral: response.data.freeCollateral || "0",
            totalMargin: response.data.totalMargin || "0",
          },
        };
      } else {
        return {
          status: false,
          error: response.message || "Failed to get account info",
        };
      }
    } catch (error) {
      return {
        status: false,
        error: formatError(error),
      };
    }
  }

  /**
   * Get positions
   * @param symbol Optional symbol filter
   * @returns Positions response
   */
  async getPositions(paramsOrSymbol?: string | PositionsParams): Promise<SDKResponse<Position[]>> {
    try {
      // Ensure authenticated before making request
      const authResult = await this.authenticate();
      if (!authResult.status) {
        return {
          status: false,
          error: authResult.error || "Authentication failed",
        };
      }

      const params: Record<string, any> = {};
      if (typeof paramsOrSymbol === "string") {
        params.symbol = paramsOrSymbol;
      } else if (paramsOrSymbol) {
        if (paramsOrSymbol.symbol) params.symbol = paramsOrSymbol.symbol;
        if (paramsOrSymbol.parentAddress) params.parentAddress = paramsOrSymbol.parentAddress;
      }

      const response = await this.httpClient.get<PositionsResponse>(API_ENDPOINTS.GET_POSITIONS, {
        params,
      });

      // Handle JWT expiration
      if (response.code === 1000) {
        this.clearAuth();
        const retryAuth = await this.authenticate();
        if (retryAuth.status) {
          const retryResponse = await this.httpClient.get<PositionsResponse>(
            API_ENDPOINTS.GET_POSITIONS,
            { params }
          );
          if (retryResponse.code === 200) {
            const positions = Array.isArray(retryResponse.data)
              ? retryResponse.data
              : retryResponse.data?.data || [];
            return {
              status: true,
              data: positions,
            };
          }
        }
        return {
          status: false,
          error: "Authentication expired and refresh failed",
        };
      }

      if (response.code === 200) {
        const positions = Array.isArray(response.data) ? response.data : response.data?.data || [];
        return {
          status: true,
          data: positions,
        };
      } else {
        return {
          status: false,
          error: response.message || "Failed to get positions",
        };
      }
    } catch (error) {
      return {
        status: false,
        error: formatError(error),
      };
    }
  }

  /**
   * Get trading pairs list
   * This can be used to find the PerpetualID (perpId) for a given symbol
   * @returns Trading pairs response
   */
  async getTradingPairs(): Promise<SDKResponse<TradingPair[]>> {
    try {
      const response = await this.httpClient.get<TradingPairsResponse>(
        API_ENDPOINTS.GET_TRADING_PAIRS
      );

      if (response.code === 200) {
        const pairs = Array.isArray(response.data) ? response.data : response.data?.data || [];
        return {
          status: true,
          data: pairs,
        };
      } else {
        return {
          status: false,
          error: response.message || "Failed to get trading pairs",
        };
      }
    } catch (error) {
      return {
        status: false,
        error: formatError(error),
      };
    }
  }

  /**
   * Get PerpetualID for a given symbol
   * @param symbol Trading symbol (e.g., "BTC-PERP")
   * @returns PerpetualID or null if not found
   */
  async getPerpetualID(symbol: string): Promise<string | null> {
    try {
      const pairsResult = await this.getTradingPairs();
      if (pairsResult.status && pairsResult.data) {
        const pair = pairsResult.data.find((p) => p.symbol === symbol);
        return pair?.perpId || null;
      }
      return null;
    } catch (error) {
      console.error("Error getting PerpetualID:", error);
      return null;
    }
  }

  /**
   * Get open orders
   * @param symbol Optional symbol filter
   * @returns Open orders response
   */
  async getOpenOrders(
    paramsOrSymbol?: string | OpenOrdersParams
  ): Promise<SDKResponse<OpenOrder[]>> {
    try {
      // Ensure authenticated before making request
      const authResult = await this.authenticate();
      if (!authResult.status) {
        return {
          status: false,
          error: authResult.error || "Authentication failed",
        };
      }

      const params: Record<string, any> = {};
      if (typeof paramsOrSymbol === "string") {
        params.symbol = paramsOrSymbol;
      } else if (paramsOrSymbol) {
        if (paramsOrSymbol.symbol) params.symbol = paramsOrSymbol.symbol;
        if (paramsOrSymbol.page) params.page = paramsOrSymbol.page;
        if (paramsOrSymbol.pageSize) params.pageSize = paramsOrSymbol.pageSize;
        if (paramsOrSymbol.parentAddress) params.parentAddress = paramsOrSymbol.parentAddress;
      }

      const response = await this.httpClient.get<OpenOrdersResponse>(
        API_ENDPOINTS.GET_OPEN_ORDERS,
        { params }
      );

      // Handle JWT expiration
      if (response.code === 1000) {
        this.clearAuth();
        const retryAuth = await this.authenticate();
        if (retryAuth.status) {
          const retryResponse = await this.httpClient.get<OpenOrdersResponse>(
            API_ENDPOINTS.GET_OPEN_ORDERS,
            { params }
          );
          if (retryResponse.code === 200) {
            const orders = Array.isArray(retryResponse.data)
              ? retryResponse.data
              : retryResponse.data?.data || [];
            return {
              status: true,
              data: orders,
            };
          }
        }
        return {
          status: false,
          error: "Authentication expired and refresh failed",
        };
      }

      if (response.code === 200) {
        const orders = Array.isArray(response.data) ? response.data : response.data?.data || [];
        return {
          status: true,
          data: orders,
        };
      } else {
        return {
          status: false,
          error: response.message || "Failed to get open orders",
        };
      }
    } catch (error) {
      return {
        status: false,
        error: formatError(error),
      };
    }
  }

  /**
   * Get order book for a trading pair
   * @param symbol Trading symbol (e.g., "BTC-PERP")
   * @returns Order book response with bids and asks
   * @example
   * ```typescript
   * const orderBook = await sdk.getOrderBook("BTC-PERP");
   * if (orderBook.status && orderBook.data) {
   *   console.log("Bids:", orderBook.data.bids);
   *   console.log("Asks:", orderBook.data.asks);
   * }
   * ```
   */
  async getOrderBook(symbol: string): Promise<SDKResponse<OrderBook>> {
    try {
      if (!symbol) {
        return {
          status: false,
          error: "Symbol is required",
        };
      }

      const params: Record<string, any> = {
        symbol,
      };

      const response = await this.httpClient.get<any>(API_ENDPOINTS.GET_ORDER_BOOK, { params });

      if (response.code === 200 && response.data) {
        // Extract order book data from response
        // Match Java client: OrderBookResponse has bids and asks as List<List<String>>
        // Format: [[price, quantity, orderNum], ...]
        let rawData = response.data;

        // Handle nested response structure
        if ((rawData as any).data) {
          rawData = (rawData as any).data;
        }

        // Validate structure
        if (!rawData || !Array.isArray(rawData.bids) || !Array.isArray(rawData.asks)) {
          return {
            status: false,
            error: "Invalid order book data structure",
          };
        }

        // Process bids and asks from array format to OrderBookEntry format
        // Match ts-frontend: processOrderBookEntries converts [price, quantity, orderNum] to {price, quantity}
        const bids = this.processOrderBookEntries(rawData.bids, "bids");
        const asks = this.processOrderBookEntries(rawData.asks, "asks");

        const orderBook: OrderBook = {
          symbol,
          bids,
          asks,
          timestamp: Date.now(),
        };

        return {
          status: true,
          data: orderBook,
        };
      } else {
        return {
          status: false,
          error: response.message || "Failed to get order book",
        };
      }
    } catch (error) {
      return {
        status: false,
        error: formatError(error),
      };
    }
  }

  /**
   * Process order book entries from API format to OrderBookEntry format
   * Match ts-frontend: processOrderBookEntries method
   * @param entries Raw entries from API (array of [price, quantity, orderNum] or objects)
   * @param side "bids" or "asks"
   * @returns Processed OrderBookEntry array
   */
  private processOrderBookEntries(entries: any[], side: "bids" | "asks"): OrderBookEntry[] {
    if (!Array.isArray(entries)) {
      return [];
    }

    return entries
      .filter((entry) => {
        // Check if it's array format [price, quantity, orderNum]
        if (Array.isArray(entry) && entry.length >= 2) {
          const [price, quantity] = entry;
          return (
            price &&
            quantity &&
            !isNaN(parseFloat(String(price))) &&
            !isNaN(parseFloat(String(quantity))) &&
            parseFloat(String(quantity)) > 0
          );
        }
        // Check if it's object format {price, quantity}
        if (entry && entry.price && entry.quantity) {
          return (
            !isNaN(parseFloat(String(entry.price))) &&
            !isNaN(parseFloat(String(entry.quantity))) &&
            parseFloat(String(entry.quantity)) > 0
          );
        }
        return false;
      })
      .map((entry) => {
        let price: string, quantity: string;

        // Handle array format [price, quantity, orderNum]
        if (Array.isArray(entry) && entry.length >= 2) {
          [price, quantity] = entry;
        } else {
          // Handle object format {price, quantity}
          price = entry.price;
          quantity = entry.quantity;
        }

        // Keep wei format - no conversion
        return {
          price: String(price),
          quantity: String(quantity),
        };
      })
      .sort((a, b) => {
        const priceA = parseFloat(a.price);
        const priceB = parseFloat(b.price);

        // Bids: sort descending (highest price first)
        // Asks: sort ascending (lowest price first)
        // Match ts-frontend: bids descending, asks ascending
        if (side === "bids") {
          return priceB - priceA; // Descending for bids
        } else {
          return priceA - priceB; // Ascending for asks
        }
      });
  }

  /**
   * Format wei value to normal units (18 decimals)
   * Match ts-frontend: formatWeiToNormal function
   * @param value Value in wei (string or number)
   * @param decimals Number of decimals (default 18)
   * @returns Formatted string in normal units
   */
  private formatWeiToNormal(value: number | string, decimals = 18): string {
    try {
      const bn = new BigNumber(value);
      if (bn.isNaN() || bn.isZero()) {
        return "0";
      }
      return bn.dividedBy(new BigNumber(10).pow(decimals)).toString();
    } catch (error) {
      console.error("Error converting wei to normal:", error);
      return "0";
    }
  }

  /**
   * Get ticker information for a trading pair
   * @param symbol Trading symbol (e.g., "BTC-PERP")
   * @returns Ticker information response
   * @example
   * ```typescript
   * const ticker = await sdk.getTicker("BTC-PERP");
   * if (ticker.status && ticker.data) {
   *   console.log("Last Price:", ticker.data.lastPrice);
   *   console.log("24h Volume:", ticker.data.volume24h);
   *   console.log("24h Change:", ticker.data.rate24h);
   * }
   * ```
   */
  async getTicker(symbol: string): Promise<SDKResponse<Ticker>> {
    try {
      if (!symbol) {
        return {
          status: false,
          error: "Symbol is required",
        };
      }

      const params: Record<string, any> = {
        symbol,
      };

      const response = await this.httpClient.get<any>(API_ENDPOINTS.GET_TICKER, { params });

      if (response.code === 200 && response.data) {
        // Extract ticker data from response
        // Match Java client: TickerResponse structure
        let rawData = response.data;

        // Handle nested response structure
        if ((rawData as any).data) {
          rawData = (rawData as any).data;
        }

        // Validate structure
        if (!rawData || !rawData.symbol) {
          return {
            status: false,
            error: "Invalid ticker data structure",
          };
        }

        // Process ticker data: convert wei to normal units
        // Match ts-frontend: transformerTicker function
        const ticker = this.processTickerData(rawData);

        return {
          status: true,
          data: ticker,
        };
      } else {
        return {
          status: false,
          error: response.message || "Failed to get ticker",
        };
      }
    } catch (error) {
      return {
        status: false,
        error: formatError(error),
      };
    }
  }

  /**
   * Transform raw TP/SL order data into SDK-friendly format
   */
  private transformPositionTpSlOrder(raw: any): PositionTpSlOrder {
    const toNormal = (value?: string | number | null) =>
      value !== undefined && value !== null && value !== ""
        ? this.formatWeiToNormal(value)
        : undefined;

    const planOrderType = raw.planOrderType;

    return {
      ...raw,
      id: raw.id ?? raw.planId ?? raw.planBatchId,
      planBatchId: raw.planBatchId ?? raw.id,
      planOrderType,
      orderType: raw.orderType,
      symbol: raw.symbol,
      side: raw.side,
      status: raw.status,
      hash: raw.hash,
      quantity: toNormal(raw.quantity) ?? "0",
      price: toNormal(raw.price),
      triggerPrice: toNormal(raw.triggerPrice),
      tpTriggerPrice: toNormal(raw.tpTriggerPrice),
      tpOrderPrice: toNormal(raw.tpOrderPrice),
      slTriggerPrice: toNormal(raw.slTriggerPrice),
      slOrderPrice: toNormal(raw.slOrderPrice),
      tpPlanId:
        planOrderType === "takeProfit" ? raw.tpPlanId ?? raw.id ?? null : raw.tpPlanId ?? null,
      slPlanId:
        planOrderType === "stopLoss" ? raw.slPlanId ?? raw.id ?? null : raw.slPlanId ?? null,
      tpslType: raw.tpslType,
      createdAt: raw.createdAt,
      updatedAt: raw.updatedAt,
    };
  }

  /**
   * Check whether TP/SL config should be submitted
   */
  private hasTpSlOrderConfig(
    config: TpSlOrderConfig | undefined,
    fallbackQuantity: number | string
  ): boolean {
    if (!config) {
      return false;
    }

    if (!this.isPositiveNumber(config.triggerPrice)) {
      return false;
    }

    const quantityValue = config.quantity ?? fallbackQuantity;
    return this.isPositiveNumber(quantityValue);
  }

  /**
   * Determine if a numeric input is greater than zero
   */
  private isPositiveNumber(value?: number | string): boolean {
    if (value === undefined || value === null || value === "") {
      return false;
    }

    try {
      return new BigNumber(value).gt(0);
    } catch {
      return false;
    }
  }

  /**
   * Process ticker data from API format to Ticker format
   * Keep all values in wei format - no conversion
   * @param rawData Raw ticker data from API
   * @returns Processed Ticker object
   */
  private processTickerData(rawData: any): Ticker {
    // Calculate mid price from best bid and ask
    // Calculate using wei values, keep in wei format
    let midPrice: string | undefined;
    if (rawData.bestAskPrice && rawData.bestBidPrice) {
      // Both exist: calculate average in wei
      const askPriceBN = new BigNumber(rawData.bestAskPrice);
      const bidPriceBN = new BigNumber(rawData.bestBidPrice);
      const midPriceBN = askPriceBN.plus(bidPriceBN).dividedBy(2);
      midPrice = midPriceBN.toString();
    } else if (rawData.bestAskPrice) {
      midPrice = String(rawData.bestAskPrice);
    } else if (rawData.bestBidPrice) {
      midPrice = String(rawData.bestBidPrice);
    } else {
      midPrice = "0";
    }

    // Build ticker object - keep all values in wei format
    const ticker: Ticker = {
      symbol: rawData.symbol,
      lastPrice: String(rawData.lastPrice || "0"),
      high24h: String(rawData.high24h || "0"),
      low24h: String(rawData.low24h || "0"),
      amount24h: String(rawData.amount24h || "0"),
      volume24h: String(rawData.volume24h || "0"),
      midPrice,
      timestamp: rawData.timestamp || Date.now(),
    };

    // Optional fields - keep in wei format
    if (rawData.markPrice) {
      ticker.markPrice = String(rawData.markPrice);
    }
    if (rawData.bestAskPrice) {
      ticker.bestAskPrice = String(rawData.bestAskPrice);
    }
    if (rawData.bestBidPrice) {
      ticker.bestBidPrice = String(rawData.bestBidPrice);
    }
    if (rawData.bestAskAmount) {
      ticker.bestAskAmount = String(rawData.bestAskAmount);
    }
    if (rawData.bestBidAmount) {
      ticker.bestBidAmount = String(rawData.bestBidAmount);
    }
    if (rawData.open24h) {
      ticker.open24h = String(rawData.open24h);
    }
    if (rawData.change24h) {
      ticker.change24h = String(rawData.change24h);
    }
    if (rawData.rate24h) {
      ticker.rate24h = String(rawData.rate24h);
    }
    if (rawData.openPrice) {
      ticker.openPrice = String(rawData.openPrice);
    }
    if (rawData.oraclePrice) {
      ticker.oraclePrice = String(rawData.oraclePrice);
    }
    if (rawData.fundingRate) {
      ticker.fundingRate = String(rawData.fundingRate);
    }
    if (rawData.openInterest) {
      ticker.openInterest = String(rawData.openInterest);
    }

    return ticker;
  }

  /**
   * Get history orders (matches Java historyOrders)
   * @param params History orders query parameters
   */
  async getHistoryOrders(
    params?: HistoryOrdersParams
  ): Promise<SDKResponse<PageResponse<HistoryOrder>>> {
    try {
      const authResult = await this.authenticate();
      if (!authResult.status) {
        return { status: false, error: authResult.error || "Authentication failed" };
      }

      const queryParams: Record<string, any> = {};
      if (params?.symbol) queryParams.symbol = params.symbol;
      if (params?.page) queryParams.page = params.page;
      if (params?.pageSize) queryParams.pageSize = params.pageSize;
      if (params?.parentAddress) queryParams.parentAddress = params.parentAddress;
      if (params?.beginTime) queryParams.beginTime = params.beginTime;
      if (params?.endTime) queryParams.endTime = params.endTime;

      let response = await this.httpClient.get<PageResponse<HistoryOrder>>(
        API_ENDPOINTS.HISTORY_ORDERS,
        { params: queryParams }
      );

      if (response.code === 1000) {
        this.clearAuth();
        const retryAuth = await this.authenticate();
        if (retryAuth.status) {
          response = await this.httpClient.get<PageResponse<HistoryOrder>>(
            API_ENDPOINTS.HISTORY_ORDERS,
            { params: queryParams }
          );
        } else {
          return { status: false, error: "Authentication expired and refresh failed" };
        }
      }

      if (response.code === 200 && response.data) {
        return { status: true, data: response.data };
      }
      return { status: false, error: response.message || "Failed to get history orders" };
    } catch (error) {
      return { status: false, error: formatError(error) };
    }
  }

  /**
   * Get funding settlements history (matches Java fundingSettlements)
   * @param params Funding settlements query parameters
   */
  async getFundingSettlements(
    params?: FundingSettlementsParams
  ): Promise<SDKResponse<PageResponse<FundingSettlement>>> {
    try {
      const authResult = await this.authenticate();
      if (!authResult.status) {
        return { status: false, error: authResult.error || "Authentication failed" };
      }

      const queryParams: Record<string, any> = {};
      if (params?.symbol) queryParams.symbol = params.symbol;
      if (params?.page) queryParams.page = params.page;
      if (params?.pageSize) queryParams.pageSize = params.pageSize;
      if (params?.parentAddress) queryParams.parentAddress = params.parentAddress;
      if (params?.beginTime) queryParams.beginTime = params.beginTime;

      let response = await this.httpClient.get<PageResponse<FundingSettlement>>(
        API_ENDPOINTS.FUNDING_SETTLEMENTS,
        { params: queryParams }
      );

      if (response.code === 1000) {
        this.clearAuth();
        const retryAuth = await this.authenticate();
        if (retryAuth.status) {
          response = await this.httpClient.get<PageResponse<FundingSettlement>>(
            API_ENDPOINTS.FUNDING_SETTLEMENTS,
            { params: queryParams }
          );
        } else {
          return { status: false, error: "Authentication expired and refresh failed" };
        }
      }

      if (response.code === 200 && response.data) {
        return { status: true, data: response.data };
      }
      return { status: false, error: response.message || "Failed to get funding settlements" };
    } catch (error) {
      return { status: false, error: formatError(error) };
    }
  }

  /**
   * Get balance changes history (matches Java balanceChanges)
   * @param params Balance changes query parameters
   */
  async getBalanceChanges(
    params?: BalanceChangesParams
  ): Promise<SDKResponse<PageResponse<BalanceChange>>> {
    try {
      const authResult = await this.authenticate();
      if (!authResult.status) {
        return { status: false, error: authResult.error || "Authentication failed" };
      }

      const queryParams: Record<string, any> = {};
      if (params?.page) queryParams.page = params.page;
      if (params?.pageSize) queryParams.pageSize = params.pageSize;
      if (params?.parentAddress) queryParams.parentAddress = params.parentAddress;
      if (params?.beginTime) queryParams.beginTime = params.beginTime;

      let response = await this.httpClient.get<PageResponse<BalanceChange>>(
        API_ENDPOINTS.BALANCE_CHANGES,
        { params: queryParams }
      );

      if (response.code === 1000) {
        this.clearAuth();
        const retryAuth = await this.authenticate();
        if (retryAuth.status) {
          response = await this.httpClient.get<PageResponse<BalanceChange>>(
            API_ENDPOINTS.BALANCE_CHANGES,
            { params: queryParams }
          );
        } else {
          return { status: false, error: "Authentication expired and refresh failed" };
        }
      }

      if (response.code === 200 && response.data) {
        return { status: true, data: response.data };
      }
      return { status: false, error: response.message || "Failed to get balance changes" };
    } catch (error) {
      return { status: false, error: formatError(error) };
    }
  }

  /**
   * Get oracle price for a trading pair (matches Java oracle)
   * @param symbol Trading symbol (e.g., "BTC-PERP")
   * @returns Oracle price as string (in wei/base unit)
   */
  async getOraclePrice(symbol: string): Promise<SDKResponse<string>> {
    try {
      if (!symbol) {
        return { status: false, error: "Symbol is required" };
      }

      const response = await this.httpClient.get<any>(API_ENDPOINTS.ORACLE, { params: { symbol } });

      if (response.code === 200 && response.data !== undefined) {
        return { status: true, data: String(response.data) };
      }
      return { status: false, error: response.message || "Failed to get oracle price" };
    } catch (error) {
      return { status: false, error: formatError(error) };
    }
  }

  /**
   * Fetch kline (candlestick) history for a market.
   *
   * @param params.symbol    Trading pair (e.g. "BTC-PERP")
   * @param params.interval  Bar interval (e.g. "1m" / "5m" / "1h" / "1d")
   * @param params.from      Inclusive start timestamp (Unix seconds)
   * @param params.to        Exclusive end timestamp (Unix seconds)
   * @param params.countback Optional cap on returned bars (most recent first)
   */
  async getKlineHistory(params: {
    symbol: string;
    interval: string;
    from?: number;
    to?: number;
    countback?: number;
  }): Promise<
    SDKResponse<
      Array<{
        time: number;
        open: string;
        high: string;
        low: string;
        close: string;
        volume: string;
      }>
    >
  > {
    try {
      if (!params?.symbol) return { status: false, error: "symbol is required" };
      if (!params?.interval) return { status: false, error: "interval is required" };
      // Server requires both startTime and endTime in unix seconds.
      const nowSec = Math.floor(Date.now() / 1000);
      const startTime = params.from ?? nowSec - 86400;
      const endTime = params.to ?? nowSec;
      const response = await this.httpClient.get<any>(API_ENDPOINTS.KLINE_HISTORY, {
        params: {
          symbol: params.symbol,
          interval: params.interval,
          startTime,
          endTime,
          ...(params.countback !== undefined ? { countback: params.countback } : {}),
        },
      });
      if (response.code !== 200) {
        return { status: false, error: response.message || `code ${response.code}` };
      }
      const raw: any[] = Array.isArray(response.data)
        ? response.data
        : Array.isArray(response.data?.data)
        ? response.data.data
        : [];
      const weiToNormal = (v: unknown): string => {
        if (v === undefined || v === null || v === "") return "0";
        const bn = new BigNumber(String(v));
        if (!bn.isFinite() || bn.isZero()) return "0";
        return bn.dividedBy(new BigNumber(10).pow(18)).toString();
      };
      const bars = raw.map((row) => {
        if (Array.isArray(row)) {
          const [time, open, high, low, close, volume] = row;
          return {
            time: Number(time ?? 0),
            open: weiToNormal(open),
            high: weiToNormal(high),
            low: weiToNormal(low),
            close: weiToNormal(close),
            volume: weiToNormal(volume),
          };
        }
        return {
          time: Number(row.time ?? row.timestamp ?? 0),
          open: weiToNormal(row.open),
          high: weiToNormal(row.high),
          low: weiToNormal(row.low),
          close: weiToNormal(row.close),
          volume: weiToNormal(row.volume ?? row.vol),
        };
      });
      return { status: true, data: bars };
    } catch (error) {
      return { status: false, error: formatError(error) };
    }
  }

  /**
   * Add isolated margin to an existing position (on-chain)
   * @param params Margin adjustment parameters
   */
  async addMargin(params: MarginAdjustmentParams): Promise<TxExecutionResult> {
    const tx = await this.buildMarginTransaction(params, "add");
    return executeTxBlock(this.suiClient, tx, this.keypair);
  }

  /** Remove isolated margin from an existing position (on-chain). */
  async removeMargin(params: MarginAdjustmentParams): Promise<TxExecutionResult> {
    const tx = await this.buildMarginTransaction(params, "remove");
    return executeTxBlock(this.suiClient, tx, this.keypair);
  }

  // Never let a REST response alone choose the object a wallet signs for.
  private async resolveMarginPerpId(symbol: string): Promise<string> {
    const bundled = this.getDeploymentMarket(symbol)?.Objects?.Perpetual?.id;
    if (bundled) return bundled;

    const id = await this.getPerpetualID(symbol);
    if (!id || !(await this.getOnChainPerpetualIds()).includes(id)) {
      throw new Error(`No registered perpetual found for ${symbol}`);
    }
    const market = await getObjectJson<{ name: string }>(this.suiClient, id);
    if (market?.name !== symbol) {
      throw new Error(`Cannot verify on-chain market name for ${symbol}`);
    }
    return id;
  }

  private packPayload(fields: [string, string][]): string {
    let result = "{\n";
    for (const [key, value] of fields) {
      result += `"${key}":"${value}",\n`;
    }
    result += '"domain":"dipcoin.io"\n';
    result += "}";
    return result;
  }

  private normalizeSuiAddress(address: string): string {
    const hex = address.startsWith("0x") ? address.slice(2) : address;
    if (!/^[0-9a-fA-F]+$/.test(hex) || hex.length > 64) {
      throw new Error(`Invalid Sui address: ${address}`);
    }
    return `0x${hex.toLowerCase().padStart(64, "0")}`;
  }

  private toUnifiedSuiAddress(address: string): string {
    const normalized = this.normalizeSuiAddress(address);
    return `Sui:0x${normalized.slice(2)}`;
  }

  private toUnifiedSuiAddressBytes(address: string): number[] {
    const normalized = this.normalizeSuiAddress(address);
    return [0, ...Array.from(Buffer.from(normalized.slice(2), "hex"))];
  }

  private async signDipcoinActionPayload(
    fields: [string, string][],
    addressForVector: string
  ): Promise<{
    userAddress: number[];
    salt: string;
    expiration: string;
    signature: number[];
    publicKey: number[];
  }> {
    const salt = Date.now();
    const expiration = salt + 1_800_000;
    const message = this.packPayload([
      ...fields,
      ["salt", String(salt)],
      ["expiration", String(expiration)],
    ]);
    const signed = await this.keypair.signPersonalMessage(new TextEncoder().encode(message));
    const parsed = parseSerializedSignature(
      typeof signed === "string" ? signed : signed.signature
    ) as any;
    const scheme = String(parsed.signatureScheme);
    const flag = /ed25519/i.test(scheme) ? 1 : 0;
    if (!/ed25519|secp256k1|secp256r1/i.test(scheme)) {
      throw new Error(`Unsupported signature scheme for signed payload: ${scheme}`);
    }
    return {
      userAddress: this.toUnifiedSuiAddressBytes(addressForVector),
      salt: String(salt),
      expiration: String(expiration),
      signature: [...Array.from(Buffer.from(parsed.signature as any)), flag],
      publicKey: Array.from(Buffer.from(parsed.publicKey as any)),
    };
  }

  private async signUserAmountActionPayload(args: {
    action: "AddMargin" | "RemoveMargin";
    market: string;
    user: string;
    amount: string;
  }): Promise<{
    userAddress: number[];
    salt: string;
    expiration: string;
    signature: number[];
    publicKey: number[];
  }> {
    return this.signDipcoinActionPayload(
      [
        ["action", args.action],
        ["market", this.normalizeSuiAddress(args.market)],
        ["user", this.toUnifiedSuiAddress(args.user)],
        ["amount", args.amount],
      ],
      args.user
    );
  }

  private async signVaultCreatePayload(args: {
    creator: string;
    name: string;
    trader: string;
    maxCap: string;
    minDepositAmount: string;
    creatorMinimumShareRatio: string;
    creatorProfitShareRatio: string;
    initialAmount: string;
  }) {
    return this.signDipcoinActionPayload(
      [
        ["action", "VaultCreate"],
        ["creator", this.toUnifiedSuiAddress(args.creator)],
        ["name", args.name],
        ["trader", this.toUnifiedSuiAddress(args.trader)],
        ["maxCap", args.maxCap],
        ["minDepositAmount", args.minDepositAmount],
        ["creatorMinimumShareRatio", args.creatorMinimumShareRatio],
        ["creatorProfitShareRatio", args.creatorProfitShareRatio],
        ["initialAmount", args.initialAmount],
      ],
      args.creator
    );
  }

  private async signVaultUserAmountPayload(
    action: "VaultDeposit" | "VaultRequestWithdraw",
    vaultID: string,
    user: string,
    amount: string
  ) {
    return this.signDipcoinActionPayload(
      [
        ["action", action],
        ["vault", this.normalizeSuiAddress(vaultID)],
        ["user", this.toUnifiedSuiAddress(user)],
        ["amount", amount],
      ],
      user
    );
  }

  private async signVaultUserPayload(
    action: "VaultClaimClosedFunds" | "VaultClose",
    vaultID: string,
    user: string
  ) {
    return this.signDipcoinActionPayload(
      [
        ["action", action],
        ["vault", this.normalizeSuiAddress(vaultID)],
        ["user", this.toUnifiedSuiAddress(user)],
      ],
      user
    );
  }

  private async signVaultSetTraderPayload(vaultID: string, creator: string, newTrader: string) {
    return this.signDipcoinActionPayload(
      [
        ["action", "VaultSetTrader"],
        ["vault", this.normalizeSuiAddress(vaultID)],
        ["creator", this.toUnifiedSuiAddress(creator)],
        ["newTrader", this.toUnifiedSuiAddress(newTrader)],
      ],
      creator
    );
  }

  private async signVaultSetSubTraderPayload(
    vaultID: string,
    trader: string,
    subTrader: string,
    status: boolean
  ) {
    return this.signDipcoinActionPayload(
      [
        ["action", "VaultSetSubTrader"],
        ["vault", this.normalizeSuiAddress(vaultID)],
        ["trader", this.toUnifiedSuiAddress(trader)],
        ["subTrader", this.toUnifiedSuiAddress(subTrader)],
        ["status", String(status)],
      ],
      trader
    );
  }

  private async signVaultDepositStatusPayload(vaultID: string, creator: string, status: boolean) {
    return this.signDipcoinActionPayload(
      [
        ["action", "VaultSetDepositStatus"],
        ["vault", this.normalizeSuiAddress(vaultID)],
        ["creator", this.toUnifiedSuiAddress(creator)],
        ["status", String(status)],
      ],
      creator
    );
  }

  private async signVaultCreatorAmountPayload(
    action: "VaultSetMaxCap" | "VaultSetMinDepositAmount",
    vaultID: string,
    creator: string,
    amount: string
  ) {
    return this.signDipcoinActionPayload(
      [
        ["action", action],
        ["vault", this.normalizeSuiAddress(vaultID)],
        ["creator", this.toUnifiedSuiAddress(creator)],
        ["amount", amount],
      ],
      creator
    );
  }

  private async signVaultAutoClosePayload(
    vaultID: string,
    creator: string,
    autoCloseOnWithdraw: boolean
  ) {
    return this.signDipcoinActionPayload(
      [
        ["action", "VaultSetAutoCloseOnWithdraw"],
        ["vault", this.normalizeSuiAddress(vaultID)],
        ["creator", this.toUnifiedSuiAddress(creator)],
        ["autoCloseOnWithdraw", String(autoCloseOnWithdraw)],
      ],
      creator
    );
  }

  private getDeploymentProtocolConfigId(): string {
    const protocolId = this.deploymentConfig?.objects?.ProtocolConfig?.id;
    if (!protocolId) {
      throw new Error("Deployment config missing ProtocolConfig id");
    }
    return protocolId;
  }

  private async buildMarginTransaction(
    {
      amount: inputAmount,
      accountAddress,
      symbol,
      market,
      perpId,
      subAccountsMapId,
      gasBudget,
    }: MarginAdjustmentParams,
    action: "add" | "remove"
  ): Promise<Transaction> {
    if (!this.isPositiveNumber(inputAmount)) {
      throw new Error(`Amount must be greater than zero to ${action} margin`);
    }
    const requested = (market || symbol)?.toUpperCase();
    if (!requested) throw new Error("symbol/market required to refresh PriceFeed before margin op");
    const priceSymbol = this.deploymentConfig.marketAliases?.[requested] ?? requested;
    await this.checkDeploymentVersion();
    const perpID = perpId || (await this.resolveMarginPerpId(priceSymbol));
    const account = accountAddress || this.walletAddress;
    const amount = formatNormalToWei(inputAmount);
    const feeds = await this.fetchSignedPriceFeeds([priceSymbol]);
    const tx = new Transaction();
    this.appendPriceFeedUpdates(tx, Array.from(feeds.values()));
    const signedPayload = await this.signUserAmountActionPayload({
      action: action === "add" ? "AddMargin" : "RemoveMargin",
      market: perpID,
      user: account,
      amount,
    });
    const build = action === "add" ? buildAddMarginTx : buildRemoveMarginTx;
    return build(
      this.deploymentConfig,
      { account, amount, perpID, subAccountsMapID: subAccountsMapId, signedPayload },
      tx,
      gasBudget
    );
  }

  private async buildUpdatePriceTransaction(symbol: string): Promise<Transaction | undefined> {
    if (!symbol) {
      return undefined;
    }
    try {
      if (this.options.network === "mainnet") {
        return await this.buildMainnetPriceUpdateTransaction(symbol);
      }
      return await this.buildTestnetPriceUpdateTransaction(symbol);
    } catch (error) {
      console.warn(`Failed to build price update transaction for ${symbol}:`, error);
      return undefined;
    }
  }

  private async buildMainnetPriceUpdateTransaction(
    symbol: string
  ): Promise<Transaction | undefined> {
    const priceInfoObjectId = this.getPriceInfoObjectId(symbol);
    const priceFeedId = await this.resolvePriceFeedId(symbol);
    if (!priceInfoObjectId || !priceFeedId) {
      return undefined;
    }

    this.ensurePythClients();
    if (!this.priceServiceConnection || !this.pythClient) {
      return undefined;
    }

    const tx = new Transaction();
    const priceIds = [priceFeedId];
    const priceUpdateData = await this.priceServiceConnection.getPriceFeedsUpdateData(priceIds);

    const [priceInfoJson, clockJson] = await getObjectsJson(this.suiClient, [
      priceInfoObjectId,
      "0x6",
    ]);

    const oracleTime = this.extractOracleArrivalTime(priceInfoJson);
    const clockTime = this.extractClockTimeSeconds(clockJson);

    if (clockTime - oracleTime > 5) {
      await this.pythClient.updatePriceFeeds(tx, priceUpdateData, priceIds);
    }

    return tx;
  }

  private async buildTestnetPriceUpdateTransaction(
    symbol: string
  ): Promise<Transaction | undefined> {
    try {
      const oraclePrice = await getOnChainOraclePrice(
        this.suiClient,
        this.deploymentConfig,
        symbol
      );
      if (oraclePrice === undefined || oraclePrice === null) {
        return undefined;
      }
      return buildSetOraclePriceTx(this.deploymentConfig, {
        price: Number(oraclePrice),
        market: symbol,
      });
    } catch (error) {
      console.warn(`Failed to fetch oracle price for ${symbol}:`, error);
      return undefined;
    }
  }

  private getPriceInfoObjectId(symbol: string): string | undefined {
    const canonical = symbol?.toUpperCase();
    const market = this.getDeploymentMarket(canonical);
    return market?.Objects?.PriceInfoObject?.id;
  }

  private getDeploymentMarket(symbol?: string): any {
    if (!symbol) {
      return undefined;
    }
    const markets = this.deploymentConfig?.markets;
    const canonical = symbol.toUpperCase();
    return markets?.[canonical] || markets?.[symbol];
  }

  private async resolvePriceFeedId(symbol: string): Promise<string | undefined> {
    const canonical = symbol?.toUpperCase();
    const deploymentMarket = this.getDeploymentMarket(canonical);
    const configFeed =
      deploymentMarket?.Config?.priceInfoFeedId || deploymentMarket?.Config?.priceIdentifierId;
    if (configFeed) {
      return configFeed;
    }

    const pairs = await this.getCachedTradingPairs();
    const match = pairs.find(
      (pair) => pair.symbol?.toUpperCase() === canonical || pair.symbol === symbol
    );
    if (match) {
      return (match as any).priceIdentifierId || (match as any).priceInfoFeedId;
    }
    return undefined;
  }

  private async getCachedTradingPairs(): Promise<TradingPair[]> {
    const cacheAge = this.tradingPairsCacheTimestamp
      ? Date.now() - this.tradingPairsCacheTimestamp
      : Infinity;
    if (this.tradingPairsCache && cacheAge < 60_000) {
      return this.tradingPairsCache;
    }

    const result = await this.getTradingPairs();
    if (result.status && result.data) {
      this.tradingPairsCache = result.data;
      this.tradingPairsCacheTimestamp = Date.now();
      return result.data;
    }

    return this.tradingPairsCache || [];
  }

  private ensurePythClients(): void {
    const config = PYTH_CONFIG[this.options.network];
    if (!config) {
      return;
    }

    if (!this.priceServiceConnection) {
      this.priceServiceConnection = new SuiPriceServiceConnection(config.priceServiceUrl);
    }

    if (!this.pythClient) {
      this.pythClient = new SuiPythClient(
        this.suiClient,
        config.pythStateId,
        config.wormholeStateId
      );
    }
  }

  private extractOracleArrivalTime(priceInfoJson: any): number {
    const priceInfo = priceInfoJson?.price_info?.arrival_time;
    if (typeof priceInfo === "number") {
      return priceInfo;
    }
    if (typeof priceInfo === "string") {
      const parsed = Number(priceInfo);
      return Number.isFinite(parsed) ? parsed : 0;
    }
    return 0;
  }

  private extractClockTimeSeconds(clockJson: any): number {
    const timestamp = clockJson?.timestamp_ms;
    if (typeof timestamp === "number") {
      return timestamp / 1000;
    }
    if (typeof timestamp === "string") {
      const parsed = Number(timestamp);
      return Number.isFinite(parsed) ? parsed / 1000 : 0;
    }
    return 0;
  }

  /** Warn before on-chain writes. A node must never select a new signing target for us. */
  private async checkDeploymentVersion(): Promise<void> {
    const { objects, packages, vaultPackage } = this.deploymentConfig;
    const objectId = objects?.UpgradeCap?.id;
    if (!objectId) {
      console.warn("Cannot check package version. Deployment config is missing UpgradeCap.");
      return;
    }
    try {
      const { object } = await this.suiClient.core.getObject({
        objectId,
        include: { json: true },
        signal: AbortSignal.timeout(3000),
      });
      const latest = Number(object.json?.version);
      const packageId = object.json?.package;
      if (!Number.isSafeInteger(latest) || latest < 1 || typeof packageId !== "string") {
        throw new Error("Invalid UpgradeCap");
      }
      if (latest > packages.length) {
        console.warn(
          `Warning: bundled ${this.options.network} package v${packages.length} is behind v${latest}. Update diptrade-cli. Using the bundled package.`
        );
      } else if (packageId !== this.getPackageId() || vaultPackage !== packageId) {
        console.warn("Warning: deployment differs from UpgradeCap. Using the bundled package.");
      }
    } catch {
      console.warn("Could not check UpgradeCap. Using the bundled package.");
    }
  }

  /**
   * Set sub-account on-chain (authorize a sub-account address)
   * @param subAddress Sub-account address to authorize
   * @returns On-chain transaction result
   */
  async setSubAccount(subAddress: string) {
    await this.checkDeploymentVersion();
    return await onChainSetSubAccount(
      this.suiClient,
      this.deploymentConfig,
      {
        account: subAddress,
        status: true,
      },
      this.keypair
    );
  }

  /**
   * Deposit to bank (fund account)
   * Deposit USDC from wallet to exchange bank account for trading collateral
   * @param amount Deposit amount in USDC (standard units, e.g., 10 means 10 USDC)
   * @returns On-chain transaction result
   * @example
   * ```typescript
   * const result = await sdk.depositToBank(100); // Deposit 100 USDC
   * ```
   */
  async depositToBank(amount: number) {
    await this.checkDeploymentVersion();
    return await onChainDepositToBank(
      this.suiClient,
      this.deploymentConfig,
      {
        amount: formatNormalToWei(amount, DECIMALS.USDC),
        accountAddress: this.address,
      },
      this.keypair
    );
  }

  /**
   * Withdraw from bank (withdraw funds)
   * Withdraw USDC from exchange bank account back to wallet
   * @param amount Withdraw amount in USDC (standard units, e.g., 50 means 50 USDC)
   * @returns On-chain transaction result
   * @example
   * ```typescript
   * const result = await sdk.withdrawFromBank(50); // Withdraw 50 USDC
   * ```
   */
  async withdrawFromBank(amount: number) {
    await this.checkDeploymentVersion();
    return await onChainWithdrawFromBank(
      this.suiClient,
      this.deploymentConfig,
      {
        amount: formatNormalToWei(amount, DECIMALS.USDC),
        accountAddress: this.address,
      },
      this.keypair
    );
  }

  /**
   * Get all coin balances on-chain for the current wallet address
   * @returns Array of coin balances with coinType and totalBalance
   */
  async getAllBalances(
    owner?: string
  ): Promise<SDKResponse<{ coinType: string; totalBalance: string }[]>> {
    try {
      const balances: { coinType: string; totalBalance: string }[] = [];
      let cursor: string | null = null;
      do {
        const page: Awaited<ReturnType<SuiClient["core"]["listBalances"]>> =
          await this.suiClient.core.listBalances({ owner: owner || this.walletAddress, cursor });
        for (const b of page.balances) {
          // gRPC returns framework types in long form (0x00..02::sui::SUI); keep JSON-RPC's short form
          balances.push({
            coinType: b.coinType.replace(/^0x0{63}([0-9a-f])::/, "0x$1::"),
            totalBalance: b.balance,
          });
        }
        cursor = page.hasNextPage ? page.cursor : null;
      } while (cursor);
      return { status: true, data: balances };
    } catch (error) {
      return { status: false, error: formatError(error) };
    }
  }

  /**
   * Get coin metadata (symbol, decimals, name) for a given coin type
   * @param coinType Full coin type string (e.g., "0x2::sui::SUI")
   */
  async getCoinMetadata(
    coinType: string
  ): Promise<SDKResponse<{ decimals: number; symbol: string; name: string }>> {
    try {
      const { coinMetadata: metadata } = await this.suiClient.core.getCoinMetadata({ coinType });
      if (!metadata) {
        return { status: false, error: "Coin metadata not found" };
      }
      return {
        status: true,
        data: { decimals: metadata.decimals, symbol: metadata.symbol, name: metadata.name },
      };
    } catch (error) {
      return { status: false, error: formatError(error) };
    }
  }

  // =====================================================
  // Vault (on-chain contract) Operations
  // =====================================================
  //
  // Vault routing is configured separately even when it uses the same package.
  // =====================================================

  private getVaultPackageId(): string {
    const pkg = this.deploymentConfig?.vaultPackage;
    if (!pkg) throw new Error("Deployment config missing vaultPackage");
    return pkg;
  }

  private getVaultConfigId(): string {
    const id = this.deploymentConfig?.objects?.VaultConfig?.id;
    if (!id) throw new Error("Deployment config missing VaultConfig id");
    return id;
  }

  private getBankId(): string {
    const id = this.deploymentConfig?.objects?.Bank?.id;
    if (!id) throw new Error("Deployment config missing Bank id");
    return id;
  }

  private getTxIndexerId(): string {
    const id = this.deploymentConfig?.objects?.TxIndexer?.id;
    if (!id) throw new Error("Deployment config missing TxIndexer id");
    return id;
  }

  private getSubAccountsId(): string {
    const id = this.deploymentConfig?.objects?.SubAccounts?.id;
    if (!id) throw new Error("Deployment config missing SubAccounts id");
    return id;
  }

  private getCurrencyType(): string {
    const dt = this.deploymentConfig?.objects?.Currency?.dataType;
    if (!dt) throw new Error("Deployment config missing Currency dataType");
    return dt;
  }

  private getMarketSymbols(): string[] {
    return Object.keys(this.deploymentConfig?.markets || {});
  }

  private getVaultPerpetualId(symbol: string): string {
    const id = this.deploymentConfig?.markets?.[symbol]?.Objects?.Perpetual?.id;
    if (!id) throw new Error(`Deployment config missing Perpetual id for ${symbol}`);
    return id;
  }

  private getVaultPriceInfoObjectId(symbol: string): string {
    const id = this.deploymentConfig?.markets?.[symbol]?.Objects?.PriceInfoObject?.id;
    if (!id) throw new Error(`Deployment config missing PriceInfoObject id for ${symbol}`);
    return id;
  }

  private getPriceFeedId(): string {
    const id = this.deploymentConfig?.objects?.PriceFeed?.id;
    if (!id) {
      throw new Error(
        "Deployment config missing PriceFeed id. Add objects.PriceFeed to the network's main_contract.json — required for v6+ vault/margin writes."
      );
    }
    return id;
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  private getSignedPriceFeedTimestamps(payload: Uint8Array): number[] {
    let offset = 0;
    let length = 0;
    let shift = 0;

    while (offset < payload.length) {
      const byte = payload[offset++];
      length |= (byte & 0x7f) << shift;
      if ((byte & 0x80) === 0) break;
      shift += 7;
    }

    if (length <= 0) return [];

    const timestamps: number[] = [];
    for (let i = 0; i < length; i++) {
      const timestampOffset = offset + 32 + 16;
      if (timestampOffset + 8 > payload.length) return [];
      const view = new DataView(payload.buffer, payload.byteOffset + timestampOffset, 8);
      timestamps.push(Number(view.getBigUint64(0, true)));
      offset = timestampOffset + 8 + 2;
    }

    return timestamps;
  }

  private getSignedPriceFeedMaxTimestamp(payload: Uint8Array): number | undefined {
    const timestamps = this.getSignedPriceFeedTimestamps(payload);
    return timestamps.length ? Math.max(...timestamps) : undefined;
  }

  private async waitForSignedPriceFeedClock(payload: Uint8Array): Promise<void> {
    const timestamp = this.getSignedPriceFeedMaxTimestamp(payload);
    if (!timestamp) return;

    // price_feed::collect_price_updates accepts timestamps no more than 1500ms
    // ahead of Sui Clock and no more than 60000ms behind it. The DipTrade API can
    // sign with wall-clock time while Sui Clock lags, so wait for the chain clock
    // to catch up before submitting the PTB. Public RPC backends can disagree by
    // a few seconds, so target a timestamp that is already ~10s old.
    const start = Date.now();
    const deadline = start + 180_000;
    while (Date.now() <= deadline) {
      const clock = await getObjectJson(this.suiClient, "0x6");
      const clockMs = Number(clock?.timestamp_ms);
      if (!Number.isFinite(clockMs)) return;

      const waitMs = timestamp - clockMs + 10_000;
      if (waitMs <= 0) return;
      if (Date.now() + waitMs > deadline) {
        throw new Error(
          `Signed price feed is too far ahead of Sui Clock (${Math.ceil(
            waitMs / 1000
          )}s). Try again later.`
        );
      }
      await this.sleep(Math.min(waitMs, 15_000));
    }
  }

  private async waitForSignedPriceFeedEntries(entries: { payload: Uint8Array }[]): Promise<void> {
    const timestamps = entries.flatMap((entry) => this.getSignedPriceFeedTimestamps(entry.payload));
    if (!timestamps.length) return;

    const maxTimestamp = Math.max(...timestamps);
    const minTimestamp = Math.min(...timestamps);
    const start = Date.now();
    const deadline = start + 180_000;
    while (Date.now() <= deadline) {
      const clock = await getObjectJson(this.suiClient, "0x6");
      const clockMs = Number(clock?.timestamp_ms);
      if (!Number.isFinite(clockMs)) return;

      const waitMs = maxTimestamp - clockMs + 10_000;
      if (waitMs <= 0) {
        if (clockMs - minTimestamp > 55_000) {
          throw new Error("Signed price feed expired while waiting for Sui Clock");
        }
        return;
      }
      if (Date.now() + waitMs > deadline) {
        throw new Error(
          `Signed price feed is too far ahead of Sui Clock (${Math.ceil(
            waitMs / 1000
          )}s). Try again later.`
        );
      }
      await this.sleep(Math.min(waitMs, 15_000));
    }
  }

  private async requestSignedPriceFeedEntry(
    symbols: string[]
  ): Promise<{ payload: Uint8Array; signature: Uint8Array; publicKey: Uint8Array }> {
    const qs = symbols.map((s) => `symbols=${encodeURIComponent(s)}`).join("&");
    const resp = await this.httpClient.get<{
      priceList?: { symbol: string }[];
      payload?: string;
      signature?: string;
      publicKey?: string;
    }>(`${API_ENDPOINTS.SIGNED_PRICE_LATEST}?${qs}`);
    if (resp.code !== 200 || !resp.data) {
      throw new Error(
        `Failed to fetch signed price feed for [${symbols.join(",")}]: ${
          resp.message || `code ${resp.code}`
        }`
      );
    }
    const d = resp.data;
    const b64 = (s: string): Uint8Array => Uint8Array.from(Buffer.from(s, "base64"));
    if (!d.payload || !d.signature || !d.publicKey) {
      throw new Error("Signed price feed response missing payload/signature/publicKey");
    }
    const quoted = new Set(d.priceList?.map((p) => p.symbol));
    const missing = symbols.filter((symbol) => !quoted.has(symbol));
    if (missing.length) throw new Error(`Missing signed prices for ${missing.join(", ")}`);
    return { payload: b64(d.payload), signature: b64(d.signature), publicKey: b64(d.publicKey) };
  }

  /**
   * Fetch signed price update bytes for the given markets from the DipTrade pricing service.
   * Each entry's payload/signature/publicKey is consumed by
   * `<pkg>::price_feed::update_price_feed(PriceFeed, Clock, payload, signature, publicKey)`.
   *
   * The on-chain v6 contract requires the PriceFeed entry for a perp to be fresh (~60s)
   * for any margin/vault NAV write. The CLI prepends one update_price_feed call per
   * perp involved in the tx before the actual margin/vault call.
   */
  private async fetchSignedPriceFeeds(
    symbols: string[]
  ): Promise<Map<string, { payload: Uint8Array; signature: Uint8Array; publicKey: Uint8Array }>> {
    const out = new Map<
      string,
      { payload: Uint8Array; signature: Uint8Array; publicKey: Uint8Array }
    >();
    if (symbols.length === 0) return out;
    let lastClockError: unknown;
    for (let attempt = 0; attempt < 5; attempt++) {
      const entry = await this.requestSignedPriceFeedEntry(symbols);
      try {
        await this.waitForSignedPriceFeedEntries([entry]);
      } catch (error) {
        const message = String((error as Error)?.message || error);
        if (!message.includes("too far ahead") && !message.includes("expired")) {
          throw error;
        }
        lastClockError = error;
        await this.sleep(2_000 * (attempt + 1));
        continue;
      }
      // API returns a single bundle covering all requested symbols' prices in priceList,
      // but only one (payload, signature, publicKey) tuple. Map every requested symbol to it.
      for (const sym of symbols) out.set(sym, entry);
      return out;
    }
    throw lastClockError || new Error("Failed to fetch a usable signed price feed");
  }

  private async fetchSignedPriceFeedChunks(
    symbols: string[],
    chunkSize = 20
  ): Promise<{ payload: Uint8Array; signature: Uint8Array; publicKey: Uint8Array }[]> {
    if (symbols.length === 0) return [];
    let lastClockError: unknown;
    for (let attempt = 0; attempt < 5; attempt++) {
      const entries: { payload: Uint8Array; signature: Uint8Array; publicKey: Uint8Array }[] = [];
      for (let i = 0; i < symbols.length; i += chunkSize) {
        entries.push(await this.requestSignedPriceFeedEntry(symbols.slice(i, i + chunkSize)));
      }
      try {
        await this.waitForSignedPriceFeedEntries(entries);
        await this.validateSignedPriceFeedEntries(entries);
      } catch (error) {
        const message = String((error as Error)?.message || error);
        if (
          !message.includes("too far ahead") &&
          !message.includes("expired") &&
          !message.includes("price_feed")
        ) {
          throw error;
        }
        lastClockError = error;
        await this.sleep(2_000 * (attempt + 1));
        continue;
      }
      return Array.from(
        new Map(entries.map((feed) => [Buffer.from(feed.payload).toString("hex"), feed])).values()
      );
    }
    throw lastClockError || new Error("Failed to fetch usable signed price feed chunks");
  }

  private async validateSignedPriceFeedEntries(
    entries: { payload: Uint8Array; signature: Uint8Array; publicKey: Uint8Array }[]
  ): Promise<void> {
    if (!entries.length) return;
    const tx = new Transaction();
    this.appendPriceFeedUpdates(tx, entries);
    tx.setSender(this.walletAddress);
    // checksEnabled=false mirrors JSON-RPC devInspect: no real gas coin is required
    const result = await this.suiClient.core.simulateTransaction({
      transaction: tx,
      checksEnabled: false,
    });
    const simulated =
      result.$kind === "Transaction" ? result.Transaction : result.FailedTransaction;
    if (simulated.status.success) return;
    throw new Error(
      `price_feed validation failed: ${formatExecutionError(simulated.status.error)}`
    );
  }

  /**
   * Build a `price_feed::update_price_feed` PTB command for each provided signed feed
   * entry and append to the given transaction.
   */
  private appendPriceFeedUpdates(
    tx: Transaction,
    feeds: { payload: Uint8Array; signature: Uint8Array; publicKey: Uint8Array }[]
  ): void {
    const pkg = this.getPackageId();
    const pfId = this.getPriceFeedId();
    for (const f of feeds) {
      tx.moveCall({
        target: `${pkg}::price_feed::update_price_feed`,
        arguments: [
          tx.object(pfId),
          tx.object("0x6"),
          tx.pure.vector("u8", Array.from(f.payload)),
          tx.pure.vector("u8", Array.from(f.signature)),
          tx.pure.vector("u8", Array.from(f.publicKey)),
        ],
        typeArguments: [],
      });
    }
  }

  private getPackageId(): string {
    const pkgs = this.deploymentConfig?.packages;
    if (!pkgs || !pkgs.length) throw new Error("Deployment config missing packages array");
    return pkgs[pkgs.length - 1];
  }

  private async getOnChainPerpetualIds(): Promise<string[]> {
    const pcId = this.getDeploymentProtocolConfigId();
    const df = await getDynamicFieldJson<{ perpetuals?: { contents?: unknown } }>(
      this.suiClient,
      pcId,
      {
        type: "vector<u8>",
        bcs: bcs.vector(bcs.u8()).serialize(Buffer.from("perpetual_registry", "utf8")).toBytes(),
      }
    );
    const contents = df?.value?.perpetuals?.contents;
    if (!Array.isArray(contents)) {
      throw new Error("Could not read perpetual_registry from on-chain ProtocolConfig.");
    }
    return contents as string[];
  }

  private async buildVaultNavTransaction(
    vaultID: string,
    _markets?: string[],
    tx?: Transaction
  ): Promise<{ nav: any; tx: Transaction }> {
    const t = tx || new Transaction();
    const vaultPkg = this.getVaultPackageId();
    const currencyType = this.getCurrencyType();

    // NAV covers exactly the on-chain registry. The REST list can omit older markets
    // or advertise pending markets that have no signed price yet.
    const priceFeedId = this.getPriceFeedId();
    const perpetualIds = await this.getOnChainPerpetualIds();
    const byId = new Map(this.getMarketSymbols().map((s) => [this.getVaultPerpetualId(s), s]));
    if (perpetualIds.some((id) => !byId.has(id))) {
      for (const { perpId, symbol } of await this.getCachedTradingPairs()) {
        if (symbol && !byId.has(perpId)) byId.set(perpId, symbol);
      }
    }
    const symbols = perpetualIds.map((id) => {
      const symbol = byId.get(id);
      if (!symbol) throw new Error(`No price symbol for registered perpetual ${id}`);
      return symbol;
    });
    this.appendPriceFeedUpdates(t, await this.fetchSignedPriceFeedChunks(symbols, 40));

    const [nav] = t.moveCall({
      target: `${vaultPkg}::vault::new_vault_nav`,
      arguments: [
        t.object(this.getDeploymentProtocolConfigId()),
        t.object(this.getVaultConfigId()),
        t.object(vaultID),
        t.object(this.getBankId()),
      ],
      typeArguments: [currencyType],
    });

    for (const perpId of perpetualIds) {
      t.moveCall({
        target: `${vaultPkg}::vault::compute_perpetual_position_value_v2`,
        arguments: [nav, t.object("0x6"), t.object(perpId), t.object(priceFeedId)],
        typeArguments: [],
      });
    }

    return { nav, tx: t };
  }

  private async signAndExecuteVaultTx(tx: Transaction): Promise<TxExecutionResult> {
    await this.checkDeploymentVersion();
    return signAndExecuteTransactionWithFreshGas(this.suiClient, tx, this.keypair);
  }

  /**
   * Create a new on-chain vault
   */
  async createVault(args: {
    name: string;
    trader: string;
    maxCap: number;
    minDepositAmount: number;
    creatorMinimumShareRatio: string;
    creatorProfitShareRatio: string;
    initialAmount: number;
  }) {
    const tx = new Transaction();
    const vaultPkg = this.getVaultPackageId();
    const creator = this.walletAddress;
    const maxCap = formatNormalToWei(args.maxCap);
    const minDepositAmount = formatNormalToWei(args.minDepositAmount);
    const initialAmount = formatNormalToWei(args.initialAmount);
    const signed = await this.signVaultCreatePayload({
      creator,
      name: args.name,
      trader: args.trader,
      maxCap,
      minDepositAmount,
      creatorMinimumShareRatio: args.creatorMinimumShareRatio,
      creatorProfitShareRatio: args.creatorProfitShareRatio,
      initialAmount,
    });
    tx.moveCall({
      target: `${vaultPkg}::vault::create_vault_v2`,
      arguments: [
        tx.object(this.getDeploymentProtocolConfigId()),
        tx.object("0x6"),
        tx.object(this.getVaultConfigId()),
        tx.object(this.getSubAccountsId()),
        tx.object(this.getBankId()),
        tx.object(this.getTxIndexerId()),
        tx.pure.vector("u8", signed.userAddress),
        tx.pure.string(args.name),
        tx.pure.vector("u8", this.toUnifiedSuiAddressBytes(args.trader)),
        tx.pure.u128(maxCap),
        tx.pure.u128(minDepositAmount),
        tx.pure.u128(args.creatorMinimumShareRatio),
        tx.pure.u128(args.creatorProfitShareRatio),
        tx.pure.u128(initialAmount),
        tx.pure.u128(signed.salt),
        tx.pure.u64(signed.expiration),
        tx.pure.vector("u8", signed.signature),
        tx.pure.vector("u8", signed.publicKey),
      ],
      typeArguments: [this.getCurrencyType()],
    });
    return this.signAndExecuteVaultTx(tx);
  }

  /**
   * Deposit USDC into a vault
   */
  async depositToVault(args: { vaultID: string; amount: number; markets?: string[] }) {
    const { nav, tx } = await this.buildVaultNavTransaction(args.vaultID, args.markets);
    const vaultPkg = this.getVaultPackageId();
    const amount = formatNormalToWei(args.amount);
    const signed = await this.signVaultUserAmountPayload(
      "VaultDeposit",
      args.vaultID,
      this.walletAddress,
      amount
    );
    tx.moveCall({
      target: `${vaultPkg}::vault::deposit_v2`,
      arguments: [
        tx.object(this.getDeploymentProtocolConfigId()),
        tx.object(this.getVaultConfigId()),
        tx.object("0x6"),
        tx.object(this.getBankId()),
        tx.object(this.getSubAccountsId()),
        tx.object(this.getTxIndexerId()),
        tx.object(args.vaultID),
        nav,
        tx.pure.vector("u8", signed.userAddress),
        tx.pure.u128(amount),
        tx.pure.u128(signed.salt),
        tx.pure.u64(signed.expiration),
        tx.pure.vector("u8", signed.signature),
        tx.pure.vector("u8", signed.publicKey),
      ],
      typeArguments: [this.getCurrencyType()],
    });
    return this.signAndExecuteVaultTx(tx);
  }

  /**
   * Request withdrawal from a vault (by share amount)
   */
  async requestWithdrawFromVault(args: { vaultID: string; shares: number }) {
    const tx = new Transaction();
    const vaultPkg = this.getVaultPackageId();
    const shares = formatNormalToWei(args.shares);
    const signed = await this.signVaultUserAmountPayload(
      "VaultRequestWithdraw",
      args.vaultID,
      this.walletAddress,
      shares
    );
    tx.moveCall({
      target: `${vaultPkg}::vault::request_withdraw_v2`,
      arguments: [
        tx.object(this.getDeploymentProtocolConfigId()),
        tx.object(this.getVaultConfigId()),
        tx.object("0x6"),
        tx.object(this.getBankId()),
        tx.object(this.getSubAccountsId()),
        tx.object(this.getTxIndexerId()),
        tx.object(args.vaultID),
        tx.pure.vector("u8", signed.userAddress),
        tx.pure.u128(shares),
        tx.pure.u128(signed.salt),
        tx.pure.u64(signed.expiration),
        tx.pure.vector("u8", signed.signature),
        tx.pure.vector("u8", signed.publicKey),
      ],
      typeArguments: [this.getCurrencyType()],
    });
    return this.signAndExecuteVaultTx(tx);
  }

  /**
   * Fill pending withdrawal requests (creator/operator only)
   */
  async fillWithdrawalRequests(args: {
    vaultID: string;
    withdrawalRequestIDs: string[];
    markets?: string[];
  }) {
    const { nav, tx } = await this.buildVaultNavTransaction(args.vaultID, args.markets);
    const vaultPkg = this.getVaultPackageId();
    const requestVec = tx.makeMoveVec({
      elements: args.withdrawalRequestIDs.map((id) => tx.object(id)),
    });
    tx.moveCall({
      target: `${vaultPkg}::vault::fill_withdrawal_requests_v2`,
      arguments: [
        tx.object(this.getDeploymentProtocolConfigId()),
        tx.object(this.getVaultConfigId()),
        tx.object("0x6"),
        tx.object(this.getBankId()),
        tx.object(this.getTxIndexerId()),
        tx.object(args.vaultID),
        nav,
        requestVec,
      ],
      typeArguments: [this.getCurrencyType()],
    });
    return this.signAndExecuteVaultTx(tx);
  }

  /**
   * Close a vault (creator only)
   */
  async closeVault(args: { vaultID: string; markets?: string[] }) {
    const { nav, tx } = await this.buildVaultNavTransaction(args.vaultID, args.markets);
    const vaultPkg = this.getVaultPackageId();
    const signed = await this.signVaultUserPayload("VaultClose", args.vaultID, this.walletAddress);
    tx.moveCall({
      target: `${vaultPkg}::vault::close_vault_v3`,
      arguments: [
        tx.object(this.getDeploymentProtocolConfigId()),
        tx.object(this.getVaultConfigId()),
        tx.object(this.getSubAccountsId()),
        tx.object(this.getTxIndexerId()),
        tx.object(args.vaultID),
        tx.object(this.getBankId()),
        tx.object("0x6"),
        nav,
        tx.pure.vector("u8", signed.userAddress),
        tx.pure.u128(signed.salt),
        tx.pure.u64(signed.expiration),
        tx.pure.vector("u8", signed.signature),
        tx.pure.vector("u8", signed.publicKey),
      ],
      typeArguments: [this.getCurrencyType()],
    });
    return this.signAndExecuteVaultTx(tx);
  }

  /**
   * Remove a closed vault (after all funds claimed)
   */
  async removeVault(args: { vaultID: string }) {
    const tx = new Transaction();
    const vaultPkg = this.getVaultPackageId();
    tx.moveCall({
      target: `${vaultPkg}::vault::remove_vault`,
      arguments: [
        tx.object(this.getDeploymentProtocolConfigId()),
        tx.object(this.getVaultConfigId()),
        tx.object(this.getBankId()),
        tx.object(args.vaultID),
      ],
      typeArguments: [this.getCurrencyType()],
    });
    return this.signAndExecuteVaultTx(tx);
  }

  /**
   * Claim funds from a closed vault
   */
  async claimClosedVaultFunds(args: { vaultID: string }) {
    const tx = new Transaction();
    const vaultPkg = this.getVaultPackageId();
    const signed = await this.signVaultUserPayload(
      "VaultClaimClosedFunds",
      args.vaultID,
      this.walletAddress
    );
    tx.moveCall({
      target: `${vaultPkg}::vault::claim_closed_vault_funds_v2`,
      arguments: [
        tx.object(this.getDeploymentProtocolConfigId()),
        tx.object(this.getVaultConfigId()),
        tx.object(this.getBankId()),
        tx.object(this.getSubAccountsId()),
        tx.object(this.getTxIndexerId()),
        tx.object(args.vaultID),
        tx.object("0x6"),
        tx.pure.vector("u8", signed.userAddress),
        tx.pure.u128(signed.salt),
        tx.pure.u64(signed.expiration),
        tx.pure.vector("u8", signed.signature),
        tx.pure.vector("u8", signed.publicKey),
      ],
      typeArguments: [this.getCurrencyType()],
    });
    return this.signAndExecuteVaultTx(tx);
  }

  /**
   * Set the trader address for a vault (creator only)
   */
  async setVaultTrader(args: { vaultID: string; newTrader: string }) {
    const tx = new Transaction();
    const vaultPkg = this.getVaultPackageId();
    const signed = await this.signVaultSetTraderPayload(
      args.vaultID,
      this.walletAddress,
      args.newTrader
    );
    tx.moveCall({
      target: `${vaultPkg}::vault::set_trader_v2`,
      arguments: [
        tx.object(this.getDeploymentProtocolConfigId()),
        tx.object(this.getVaultConfigId()),
        tx.object(args.vaultID),
        tx.object(this.getSubAccountsId()),
        tx.object(this.getTxIndexerId()),
        tx.object(this.getBankId()),
        tx.object("0x6"),
        tx.pure.vector("u8", signed.userAddress),
        tx.pure.vector("u8", this.toUnifiedSuiAddressBytes(args.newTrader)),
        tx.pure.u128(signed.salt),
        tx.pure.u64(signed.expiration),
        tx.pure.vector("u8", signed.signature),
        tx.pure.vector("u8", signed.publicKey),
      ],
      typeArguments: [this.getCurrencyType()],
    });
    return this.signAndExecuteVaultTx(tx);
  }

  /**
   * Add or remove a sub-trader for a vault
   */
  async setVaultSubTrader(args: { vaultID: string; subTrader: string; status: boolean }) {
    const tx = new Transaction();
    const vaultPkg = this.getVaultPackageId();
    const signed = await this.signVaultSetSubTraderPayload(
      args.vaultID,
      this.walletAddress,
      args.subTrader,
      args.status
    );
    tx.moveCall({
      target: `${vaultPkg}::vault::set_sub_trader_v2`,
      arguments: [
        tx.object(this.getDeploymentProtocolConfigId()),
        tx.object(this.getVaultConfigId()),
        tx.object(args.vaultID),
        tx.object(this.getSubAccountsId()),
        tx.object(this.getTxIndexerId()),
        tx.object(this.getBankId()),
        tx.object("0x6"),
        tx.pure.vector("u8", signed.userAddress),
        tx.pure.vector("u8", this.toUnifiedSuiAddressBytes(args.subTrader)),
        tx.pure.bool(args.status),
        tx.pure.u128(signed.salt),
        tx.pure.u64(signed.expiration),
        tx.pure.vector("u8", signed.signature),
        tx.pure.vector("u8", signed.publicKey),
      ],
      typeArguments: [this.getCurrencyType()],
    });
    return this.signAndExecuteVaultTx(tx);
  }

  /**
   * Enable or disable deposits to a vault (creator only)
   */
  async setVaultDepositStatus(args: { vaultID: string; status: boolean }) {
    const tx = new Transaction();
    const vaultPkg = this.getVaultPackageId();
    const signed = await this.signVaultDepositStatusPayload(
      args.vaultID,
      this.walletAddress,
      args.status
    );
    tx.moveCall({
      target: `${vaultPkg}::vault::set_deposit_status_v2`,
      arguments: [
        tx.object(this.getDeploymentProtocolConfigId()),
        tx.object(this.getVaultConfigId()),
        tx.object(args.vaultID),
        tx.object(this.getSubAccountsId()),
        tx.object(this.getTxIndexerId()),
        tx.object(this.getBankId()),
        tx.object("0x6"),
        tx.pure.vector("u8", signed.userAddress),
        tx.pure.bool(args.status),
        tx.pure.u128(signed.salt),
        tx.pure.u64(signed.expiration),
        tx.pure.vector("u8", signed.signature),
        tx.pure.vector("u8", signed.publicKey),
      ],
      typeArguments: [this.getCurrencyType()],
    });
    return this.signAndExecuteVaultTx(tx);
  }

  /**
   * Set maximum USDC cap for a vault (creator only)
   */
  async setVaultMaxCap(args: { vaultID: string; maxCap: number }) {
    const tx = new Transaction();
    const vaultPkg = this.getVaultPackageId();
    const amount = formatNormalToWei(args.maxCap);
    const signed = await this.signVaultCreatorAmountPayload(
      "VaultSetMaxCap",
      args.vaultID,
      this.walletAddress,
      amount
    );
    tx.moveCall({
      target: `${vaultPkg}::vault::set_max_cap_v2`,
      arguments: [
        tx.object(this.getDeploymentProtocolConfigId()),
        tx.object(this.getVaultConfigId()),
        tx.object(args.vaultID),
        tx.object(this.getSubAccountsId()),
        tx.object(this.getTxIndexerId()),
        tx.object(this.getBankId()),
        tx.object("0x6"),
        tx.pure.vector("u8", signed.userAddress),
        tx.pure.u128(amount),
        tx.pure.u128(signed.salt),
        tx.pure.u64(signed.expiration),
        tx.pure.vector("u8", signed.signature),
        tx.pure.vector("u8", signed.publicKey),
      ],
      typeArguments: [this.getCurrencyType()],
    });
    return this.signAndExecuteVaultTx(tx);
  }

  /**
   * Set minimum deposit amount for a vault (creator only)
   */
  async setVaultMinDepositAmount(args: { vaultID: string; minDepositAmount: number }) {
    const tx = new Transaction();
    const vaultPkg = this.getVaultPackageId();
    const amount = formatNormalToWei(args.minDepositAmount);
    const signed = await this.signVaultCreatorAmountPayload(
      "VaultSetMinDepositAmount",
      args.vaultID,
      this.walletAddress,
      amount
    );
    tx.moveCall({
      target: `${vaultPkg}::vault::set_min_deposit_amount_v2`,
      arguments: [
        tx.object(this.getDeploymentProtocolConfigId()),
        tx.object(this.getVaultConfigId()),
        tx.object(args.vaultID),
        tx.object(this.getSubAccountsId()),
        tx.object(this.getTxIndexerId()),
        tx.object(this.getBankId()),
        tx.object("0x6"),
        tx.pure.vector("u8", signed.userAddress),
        tx.pure.u128(amount),
        tx.pure.u128(signed.salt),
        tx.pure.u64(signed.expiration),
        tx.pure.vector("u8", signed.signature),
        tx.pure.vector("u8", signed.publicKey),
      ],
      typeArguments: [this.getCurrencyType()],
    });
    return this.signAndExecuteVaultTx(tx);
  }

  /**
   * Enable or disable auto-close on withdrawal (creator only)
   */
  async setVaultAutoCloseOnWithdraw(args: { vaultID: string; autoCloseOnWithdraw: boolean }) {
    const tx = new Transaction();
    const vaultPkg = this.getVaultPackageId();
    const signed = await this.signVaultAutoClosePayload(
      args.vaultID,
      this.walletAddress,
      args.autoCloseOnWithdraw
    );
    tx.moveCall({
      target: `${vaultPkg}::vault::set_auto_close_on_withdraw_v2`,
      arguments: [
        tx.object(this.getDeploymentProtocolConfigId()),
        tx.object(this.getVaultConfigId()),
        tx.object(args.vaultID),
        tx.object(this.getSubAccountsId()),
        tx.object(this.getTxIndexerId()),
        tx.object(this.getBankId()),
        tx.object("0x6"),
        tx.pure.vector("u8", signed.userAddress),
        tx.pure.bool(args.autoCloseOnWithdraw),
        tx.pure.u128(signed.salt),
        tx.pure.u64(signed.expiration),
        tx.pure.vector("u8", signed.signature),
        tx.pure.vector("u8", signed.publicKey),
      ],
      typeArguments: [this.getCurrencyType()],
    });
    return this.signAndExecuteVaultTx(tx);
  }

  /**
   * Read vault object data from chain
   */
  /**
   * Get the vault lock period from VaultConfig (on-chain).
   */
  async getVaultLockPeriodMs(): Promise<number> {
    const configId = this.getVaultConfigId();
    const config = await getObjectJson(this.suiClient, configId);
    return Number(config?.lock_period_ms || 86400000);
  }

  async getVaultInfo(vaultID: string): Promise<SDKResponse<any>> {
    try {
      const vault = await getObjectJson(this.suiClient, vaultID);
      if (!vault || typeof vault !== "object") {
        return { status: false, error: "Vault object not found or not a Move object" };
      }
      return { status: true, data: vault };
    } catch (error) {
      return { status: false, error: formatError(error) };
    }
  }

  /**
   * Get a user's position (shares) in a vault by querying the on-chain user_positions table.
   */
  async getVaultUserPosition(vaultID: string, userAddress?: string): Promise<SDKResponse<any>> {
    try {
      const address = userAddress || this.walletAddress;
      // First get vault object to find user_positions table ID
      const vaultResult = await this.getVaultInfo(vaultID);
      if (!vaultResult.status || !vaultResult.data) {
        return { status: false, error: vaultResult.error || "Failed to get vault info" };
      }
      const tableId = vaultResult.data.user_positions?.id;
      if (!tableId) {
        return { status: false, error: "Vault has no user_positions table" };
      }
      // Query dynamic field for user's position
      const result = await getDynamicFieldJson(this.suiClient, tableId, {
        type: "address",
        bcs: bcs.Address.serialize(address).toBytes(),
      });
      if (!result) {
        return { status: false, error: "No position found for this address in the vault" };
      }
      const fields = result.value;
      if (!fields) {
        return { status: false, error: "Failed to parse position data" };
      }
      return {
        status: true,
        data: {
          shares: fields.shares,
          averagePrice: fields.average_price,
          lastDepositTimeMs: fields.last_deposit_time_ms,
          vaultTotalShares: vaultResult.data.total_shares,
          lastSharePrice: vaultResult.data.last_share_price,
        },
      };
    } catch (error) {
      return { status: false, error: formatError(error) };
    }
  }

  /**
   * List vaults created by a specific address via server API.
   */
  async listVaults(creatorAddress?: string): Promise<SDKResponse<any[]>> {
    try {
      const address = creatorAddress || this.walletAddress;
      const response = await this.httpClient.get<any[]>(API_ENDPOINTS.VAULTS_BY_CREATOR, {
        params: { address },
      });
      if (response.code === 200) {
        return { status: true, data: response.data || [] };
      }
      return { status: false, error: response.message || "Failed to list vaults" };
    } catch (error) {
      return { status: false, error: formatError(error) };
    }
  }

  /**
   * List all public vaults.
   */
  // ─── Points & Referral ────────────────────────────────────────────

  /**
   * Force re-onboard by clearing cached JWT and calling /api/authorize again.
   * The points service requires the user to be registered via authorize.
   */
  private async forceOnboard(): Promise<boolean> {
    this.clearAuth();
    const auth = await this.authenticate();
    if (!auth.status) return false;
    // Calling getAccountInfo triggers user registration in the points system
    await this.httpClient.get(API_ENDPOINTS.GET_ACCOUNT_INFO);
    return true;
  }

  /**
   * Check if an API response indicates the user is not registered in the points system.
   */
  private isUserNotFoundResponse(response: { code?: number; message?: string }): boolean {
    return (
      response.code !== 200 &&
      typeof response.message === "string" &&
      response.message.toLowerCase().includes("user address not found")
    );
  }

  /**
   * Join a team via referral code
   * @param referralCode The referral code to bind
   */
  async joinTeam(referralCode: string): Promise<SDKResponse<any>> {
    try {
      const authResult = await this.authenticate();
      if (!authResult.status) {
        return { status: false, error: authResult.error || "Authentication failed" };
      }

      let response = await this.httpClient.postForm<any>(API_ENDPOINTS.POINT_JOIN_TEAM, {
        referralCode,
      });

      if (response.code === 1000 || this.isUserNotFoundResponse(response)) {
        if (await this.forceOnboard()) {
          response = await this.httpClient.postForm<any>(API_ENDPOINTS.POINT_JOIN_TEAM, {
            referralCode,
          });
        } else {
          return { status: false, error: "Authentication failed" };
        }
      }

      if (response.code === 200) {
        return { status: true, data: response.data };
      }
      return { status: false, error: response.message || "Failed to join team" };
    } catch (error) {
      return { status: false, error: formatError(error) };
    }
  }

  /**
   * Get referral link info for the current wallet
   */
  async getReferralLink(): Promise<SDKResponse<any>> {
    try {
      const authResult = await this.authenticate();
      if (!authResult.status) {
        return { status: false, error: authResult.error || "Authentication failed" };
      }

      let response = await this.httpClient.get<any>(API_ENDPOINTS.POINT_REFERRAL_LINK);

      if (response.code === 1000 || this.isUserNotFoundResponse(response)) {
        if (await this.forceOnboard()) {
          response = await this.httpClient.get<any>(API_ENDPOINTS.POINT_REFERRAL_LINK);
        } else {
          return { status: false, error: "Authentication failed" };
        }
      }

      if (response.code === 200) {
        return { status: true, data: response.data };
      }
      return { status: false, error: response.message || "Failed to get referral link" };
    } catch (error) {
      return { status: false, error: formatError(error) };
    }
  }

  /**
   * Change referral code
   * @param referralCode New referral code
   */
  async changeReferralCode(referralCode: string): Promise<SDKResponse<any>> {
    try {
      const authResult = await this.authenticate();
      if (!authResult.status) {
        return { status: false, error: authResult.error || "Authentication failed" };
      }

      let response = await this.httpClient.postForm<any>(API_ENDPOINTS.POINT_REFERRAL_CHANGE, {
        referralCode,
      });

      if (response.code === 1000 || this.isUserNotFoundResponse(response)) {
        if (await this.forceOnboard()) {
          response = await this.httpClient.postForm<any>(API_ENDPOINTS.POINT_REFERRAL_CHANGE, {
            referralCode,
          });
        } else {
          return { status: false, error: "Authentication failed" };
        }
      }

      if (response.code === 200) {
        return { status: true, data: response.data };
      }
      return { status: false, error: response.message || "Failed to change referral code" };
    } catch (error) {
      return { status: false, error: formatError(error) };
    }
  }

  /**
   * Get list of invitees
   * @param params Pagination parameters
   */
  async getInvitees(params?: { page?: number; pageSize?: number }): Promise<SDKResponse<any>> {
    try {
      const authResult = await this.authenticate();
      if (!authResult.status) {
        return { status: false, error: authResult.error || "Authentication failed" };
      }

      const queryParams: Record<string, any> = {};
      if (params?.page) queryParams.pageNum = params.page;
      if (params?.pageSize) queryParams.pageSize = params.pageSize;

      let response = await this.httpClient.get<any>(API_ENDPOINTS.POINT_REFERRAL_INVITEES, {
        params: queryParams,
      });

      if (response.code === 1000 || this.isUserNotFoundResponse(response)) {
        if (await this.forceOnboard()) {
          response = await this.httpClient.get<any>(API_ENDPOINTS.POINT_REFERRAL_INVITEES, {
            params: queryParams,
          });
        } else {
          return { status: false, error: "Authentication failed" };
        }
      }

      if (response.code === 200) {
        return { status: true, data: response.data };
      }
      return { status: false, error: response.message || "Failed to get invitees" };
    } catch (error) {
      return { status: false, error: formatError(error) };
    }
  }

  async listPublicVaults(): Promise<SDKResponse<any[]>> {
    try {
      const response = await this.httpClient.get<any[]>(API_ENDPOINTS.VAULTS_PUBLIC);
      if (response.code === 200) {
        return { status: true, data: response.data || [] };
      }
      return { status: false, error: response.message || "Failed to list public vaults" };
    } catch (error) {
      return { status: false, error: formatError(error) };
    }
  }
}

/**
 * Initialize DipTrade Perpetual Trading SDK
 * @param privateKey Private key string or Keypair instance
 * @param options SDK configuration options
 * @returns Initialized SDK instance
 */
export function initDipTradePerpSDK(
  privateKey: string | Keypair,
  options: Partial<DipTradePerpSDKOptions> & { network: "mainnet" | "testnet" }
): DipTradePerpSDK {
  return new DipTradePerpSDK(privateKey, options);
}

// Former names, kept so existing SDK consumers don't break.
export { DipTradePerpSDK as DipCoinPerpSDK, initDipTradePerpSDK as initDipCoinPerpSDK };
