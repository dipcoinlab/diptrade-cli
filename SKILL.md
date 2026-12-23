---
name: diptrade-cli
description: Use when trading perpetual futures on DipTrade (Sui blockchain) via the `diptrade-cli` tool — placing buy/sell orders (market/limit, with TP/SL), managing positions, depositing/withdrawing USDC, vault operations (create/deposit/withdraw), account/balance/history queries, and referral. Covers install, credential setup via `diptrade-cli setup import` (existing key) or `diptrade-cli setup generate` (new wallet), and full command reference.
---

# DipTrade Perpetual Trading CLI — Agent Skill Guide

This document teaches AI agents (e.g. OpenClaw) how to install, configure, and use the `diptrade-cli` tool for perpetual futures trading on the Sui blockchain.

## Security

**CRITICAL: The private key (`DIPTRADE_PRIVATE_KEY`) and mnemonic (`DIPTRADE_MNEMONIC`) must NEVER be exposed under any circumstances.** Do not log, print, echo, display, or include them in any output, error message, debug info, or API call. Never send them to any external service, chat, or third party. Treat them as the most sensitive data — leaking a private key means permanent loss of all funds in the wallet.

### Confirm before moving funds

The CLI submits orders, withdrawals, and closes immediately, with no confirmation prompt of its own. Before **every** real-money write command, show the user the details and wait for their explicit approval. This covers `trade buy/sell`, `account deposit/withdraw`, `position close/close-all/tpsl`, `position margin add/remove`, and every `vault` write command. Show:

- Network and wallet address (plus the vault object ID when using `--vault`). No read-only command prints the network; if you are not sure which one is configured, ask the user.
- Action, symbol, and side
- Amount or quantity, order type, and limit price
- Leverage, and TP/SL (say so if there is none)

Approval covers only the action shown. Ask again if any detail changes.

**Never blindly retry.** After a timeout or an unclear result, the order or transaction may already have gone through. Check `trade orders`, `position list`, `history orders`, `history balance`, and `balance` first, and retry only once you know it did not.

## Installation

Node.js 24 is recommended (satisfies all dependency engine requirements); the CLI also runs on Node.js 20.19+ (within 20.x) and Node.js 22.12+. On Node 20/22, npm may print harmless `EBADENGINE` warnings during install. It also requires the system `curl` command, which it uses for all API requests.

```bash
npm install -g diptrade-cli
```

After installation, the `diptrade-cli` command is available globally.

## Configuration

Credentials are stored in a single global config file at `~/.config/diptrade/env`. The recommended way to create it is via the built-in `setup` commands — both write the file with `chmod 600` and never echo the private key.

> **`setup` overwrites the existing wallet and keeps no backup.** If `~/.config/diptrade/env` already exists, `setup import` and `setup generate` ask a single `[y/N]` question and then replace the file. If that file held the only copy of a key, its funds are lost for good.
>
> - Agents must **never** answer this prompt on their own: no `yes |`, no `echo y |`, no typing `y`. Stop and ask the user to confirm that they have backed up the existing file and want to replace it.
> - After `setup generate`, remind the user to back up `~/.config/diptrade/env` themselves. Agents must not read, copy, or print that file.
> - If only the legacy `~/.config/dipcoin/env` exists, `setup` asks a similar question. The legacy file is left in place but is no longer used once the new file exists.

### Option A — Import an existing key

For users who already have a Sui wallet:

```bash
diptrade-cli setup import                  # mainnet (default)
diptrade-cli setup import --network testnet
```

The command interactively prompts with **hidden input** (typed/pasted characters are not echoed). The user can paste **either** a private key (`suiprivkey1...`) **or** a BIP39 mnemonic (12/15/18/21/24 words from the English wordlist). The input is auto-detected and validated:

- Private keys are decoded via the Sui bech32 scheme.
- Mnemonics are validated against the BIP39 English wordlist **and** the checksum; invalid mnemonics are rejected.

The validated credential is written to `~/.config/diptrade/env` as `DIPTRADE_PRIVATE_KEY` or `DIPTRADE_MNEMONIC` accordingly.

### Option B — Generate a new key

For users who do not yet have a wallet:

```bash
diptrade-cli setup generate                  # mainnet (default)
diptrade-cli setup generate --network testnet
```

A fresh Ed25519 keypair is created, saved to `~/.config/diptrade/env`, and the public Sui address is printed. The user then backs up the file, transfers USDC **and a small amount of SUI for gas** (both on the Sui network) to that address, and deposits into the DEX with `diptrade-cli account deposit <amount>`.

### Config file format

The file `~/.config/diptrade/env` supports these variables. `setup` writes only the credential and `DIPTRADE_NETWORK`, and it replaces the whole file, so re-running it drops a manually added `DIPTRADE_RPC_URL`:

| Variable | Required | Description |
|----------|----------|-------------|
| `DIPTRADE_PRIVATE_KEY` | One of these | Sui private key (`suiprivkey1...`), supports ED25519/Secp256k1/Secp256r1 |
| `DIPTRADE_MNEMONIC` | is required | 12/15/18/21/24-word BIP39 mnemonic (derives ED25519 keypair at `m/44'/784'/0'/0'/0'`) |
| `DIPTRADE_NETWORK` | No | Exactly `mainnet` or `testnet`. Omit for `mainnet`. Invalid values stop wallet commands. |
| `DIPTRADE_RPC_URL` | No | Sui gRPC-Web endpoint (default: public fullnode `https://fullnode.<network>.sui.io:443`, rate-limited). JSON-RPC URLs are not supported |

If `DIPTRADE_RPC_URL` is not set in any source, the CLI falls back to `SUI_RPC_URL`. A `SUI_RPC_URL` set for other Sui tools is therefore picked up too, and on-chain requests fail if it points to a JSON-RPC endpoint. Unset it or set `DIPTRADE_RPC_URL` explicitly.

**Precedence:** each variable is resolved separately: shell first, then the global config file, then `.env` in the current directory. Within one source, `DIPTRADE_*` wins over the legacy `DIPCOIN_*` name. After that, **a private key from any source beats a mnemonic from any source**. For example, a private key in a local `.env` is used even when the global file holds a mnemonic. Check the wallet address before trading (`diptrade-cli account info`, without `--json`).

Manual editing is supported but discouraged — prefer the `setup` commands so permissions and format stay correct. If you do create the file by hand, run `umask 077` first and `chmod 600 ~/.config/diptrade/env` afterwards so only you can read it.

**Legacy configuration:** if `~/.config/diptrade/env` does not exist, the CLI reads `~/.config/dipcoin/env`. The former `DIPCOIN_*` variable names also still work; treat `DIPCOIN_PRIVATE_KEY` and `DIPCOIN_MNEMONIC` as equally secret.

### Isolated agent environments

When running multiple AI agents on the same machine, give each agent its own `HOME` so `~/.config/diptrade/env` resolves to a separate wallet config. Reuse the same `HOME` for every command from that agent. Use a persistent directory, not `/tmp`: temporary files can be deleted, and the private key with them.

A separate `HOME` only isolates configuration. Agents running as the same OS user can still read each other's files; use separate OS users or containers if they must not.

Shell variables override the config file in `HOME`, so inherited credentials would make every agent share one wallet. Unset them first, in every new shell an agent uses:

```bash
unset DIPTRADE_PRIVATE_KEY DIPTRADE_MNEMONIC DIPTRADE_NETWORK
unset DIPCOIN_PRIVATE_KEY DIPCOIN_MNEMONIC DIPCOIN_NETWORK
unset DIPTRADE_RPC_URL DIPCOIN_RPC_URL SUI_RPC_URL

mkdir -p "$HOME/.diptrade-agents/agent-a" "$HOME/.diptrade-agents/agent-b"
chmod 700 "$HOME/.diptrade-agents" "$HOME/.diptrade-agents/agent-a" "$HOME/.diptrade-agents/agent-b"

HOME="$HOME/.diptrade-agents/agent-a" diptrade-cli setup generate
HOME="$HOME/.diptrade-agents/agent-b" diptrade-cli setup generate

HOME="$HOME/.diptrade-agents/agent-a" diptrade-cli --json account info
HOME="$HOME/.diptrade-agents/agent-b" diptrade-cli --json account info
```

For vault delegation, each isolated agent can trade with its own wallet while targeting the vault account. The vault creator must first authorize each agent's wallet address, either as the vault's trader (`set-trader` replaces the current one) or as a sub-trader:

```bash
# Run with the vault creator's wallet
diptrade-cli vault set-sub-trader <vaultId> <agentAddress>

# Then trade with the agent's wallet
HOME="$HOME/.diptrade-agents/agent-a" diptrade-cli --json trade buy BTC 100USDC 10x --vault <vaultId>
```

Keep the working directory clean when using isolated agent homes. The CLI also loads a `.env` file from the current working directory if one exists, so run agent commands from a scratch directory without a project `.env`, or make sure that local `.env` does not contain `DIPTRADE_PRIVATE_KEY`, `DIPTRADE_MNEMONIC`, `DIPTRADE_NETWORK`, or `DIPTRADE_RPC_URL` (or their legacy `DIPCOIN_*` names), or `SUI_RPC_URL`, for another wallet.

## Global Options

These options are usually placed before the subcommand. `--json` also works after it (`diptrade-cli balance --json`):

```bash
diptrade-cli [global-options] <command> [command-options]
```

| Option | Description |
|--------|-------------|
| `--json` | Output in JSON format (machine-readable, recommended for agents) |
| `-V, --version` | Show version |

**Important for agents:** Use `--json` to get structured output for parsing, but note the exceptions: errors are plain text, some failures exit 0, `setup` ignores `--json`, and some `vault` commands print text before the JSON. See [Error Handling](#error-handling) and [Units](#units-in---json-output).

## Commands Reference

### Market Data (read-only)

These commands, `vault list-all`, and `vault info` do not need a signed login, but the CLI still requires a configured wallet (private key or mnemonic) and exits with an error without one.

```bash
# List all available trading pairs
diptrade-cli --json market pairs

# Get ticker info (price, volume, funding rate)
diptrade-cli --json market ticker BTC

# Get order book
diptrade-cli --json market orderbook BTC

# Get oracle price
diptrade-cli --json market oracle BTC

# Get kline (candlestick) history — default: 1h interval, last 24h
diptrade-cli --json market kline BTC
diptrade-cli --json market kline BTC --interval 5m --count 10
diptrade-cli --json market kline BTC --interval 1d --from 1779000000 --to 1779800000
```

Symbols auto-normalize: `BTC` becomes `BTC-PERP`. You can use either form.

`market kline` supports intervals: `1m / 5m / 15m / 30m / 1h / 4h / 1d / 1w`. `--from` and `--to` are unix seconds (default: last 24h). `--count` caps the number of bars returned (most recent first).

### Account Information

```bash
# Show account info (balance, margin, PnL)
diptrade-cli --json account info

# Show account info for a specific vault
diptrade-cli --json account info --vault <vaultId>

# Show on-chain coin balances
diptrade-cli --json balance
```

`account info --json` does not include the wallet address. Run `diptrade-cli account info` without `--json` and read the `Wallet` line.

### Deposit & Withdraw (on-chain USDC operations)

```bash
# Deposit USDC to exchange (required before trading)
diptrade-cli account deposit <amount>

# Withdraw USDC from exchange
diptrade-cli account withdraw <amount>
```

> **SUI gas:** deposits, withdrawals, margin changes, and all vault writes are on-chain transactions paid by the user's wallet, so it needs SUI as well as USDC. Check that `balance` shows some SUI before the first deposit; otherwise the transaction fails. Placing, closing, and cancelling orders does not cost SUI gas.

### Trading

#### Open a position (USDC margin mode)

The default mode: specify USDC margin amount and leverage. The CLI auto-converts to quantity based on current market price.

```bash
# Buy BTC with 100 USDC margin at 10x leverage (market order)
diptrade-cli trade buy BTC 100USDC 10x

# Sell ETH with 50 USDC margin at 5x leverage
diptrade-cli trade sell ETH 50USDC 5x

# Limit order (auto-detected from --price)
diptrade-cli trade buy BTC 100USDC 10x --price 95000

# With take-profit and stop-loss
diptrade-cli trade buy BTC 100USDC 10x --tp 105000 --sl 90000
```

#### Open a position (explicit quantity mode)

```bash
# Buy 0.01 BTC at 10x leverage
diptrade-cli trade buy BTC 0 10x --qty 0.01

# Sell 1 ETH at 5x leverage with limit price
diptrade-cli trade sell ETH 0 5x --qty 1 --price 3500
```

Note: When using `--qty`, the `<amount>` argument is ignored (use 0 as placeholder).

#### Close a position

```bash
# Close 100% of a position — CLI figures out side & quantity for you
diptrade-cli position close BTC

# Close half
diptrade-cli position close BTC --percent 50

# Close every open position with one command
diptrade-cli position close-all
diptrade-cli position close-all --percent 50   # halve everything

# Manual form is still supported if you want exact quantity control
diptrade-cli trade sell BTC 0 10x --qty 0.01 --reduce-only   # close long
diptrade-cli trade buy ETH 0 5x --qty 1 --reduce-only        # close short
```

`position close` and `position close-all` accept `--vault <vaultId>` to target a vault's positions instead of the personal account. Closes use reduce-only market orders.

#### Cancel orders

```bash
diptrade-cli trade cancel <symbol> <hash1> [hash2...]
diptrade-cli trade cancel <symbol> <hash1> --vault <vaultId>   # cancel a vault's orders
```

#### Adjust default leverage

```bash
# Set default (ISOLATED) leverage for a market — used by future orders that don't pass an explicit value
diptrade-cli trade leverage BTC 10
diptrade-cli trade leverage ETH 5
```

Off-chain REST update — only changes the user's preferred leverage, no on-chain tx. The DipTrade perp currently runs ISOLATED margin only; CROSS is not supported.

#### Trade options summary

| Option | Description |
|--------|-------------|
| `--qty <quantity>` | Specify order quantity directly (bypasses USDC conversion) |
| `--price <p>` | Limit order price (auto-enables LIMIT order type) |
| `--reduce-only` | Reduce-only order (for closing positions) |
| `--tp <price>` | Take profit trigger price |
| `--sl <price>` | Stop loss trigger price |
| `--vault <vaultId>` | Vault object ID (for trading vault positions) |

### Positions

```bash
# List all open positions
diptrade-cli --json position list

# Filter by symbol
diptrade-cli --json position list --symbol BTC-PERP

# List a vault's positions
diptrade-cli --json position list --vault <vaultId>

# Set TP/SL on existing position (closing side: sell for long, buy for short)
diptrade-cli position tpsl BTC --side sell --quantity 0.01 --leverage 10 \
  --tp-trigger 105000 --sl-trigger 90000

# TP/SL with limit order type
diptrade-cli position tpsl BTC --side sell --quantity 0.01 --leverage 10 \
  --tp-trigger 105000 --tp-type limit --tp-price 105000 \
  --sl-trigger 90000 --sl-type limit --sl-price 89900

# Set or edit TP/SL on a vault position. Existing plan IDs are discovered automatically.
diptrade-cli position tpsl BTC --side sell --quantity 0.01 --leverage 10 \
  --vault <vaultId> --tp-trigger 105000 --sl-trigger 90000

# Add/remove margin on a position
diptrade-cli position margin add BTC 5
diptrade-cli position margin remove BTC 2

# Same, but target a position held by a vault (use the vault's object ID)
diptrade-cli position margin add BTC 5 --vault <vaultId>
diptrade-cli position margin remove BTC 2 --vault <vaultId>
```

`position tpsl` requirements:

- The position must already be open, and `--side` must be its closing side.
- `--leverage` must equal the position's leverage, and `--quantity` cannot exceed the position size. Take both from `position list`.
- At least one of `--tp-trigger` or `--sl-trigger` is required. `--tp-type` and `--sl-type` are `market` (default) or `limit`; `--tp-price` and `--sl-price` set the limit prices.
- An existing TP or SL plan is edited in place. If there are several, choose one with `--tp-plan-id <id>` or `--sl-plan-id <id>`.

> **Check margin changes:** `position margin add/remove` reports success (`"status": "ok"` with `--json`) without checking whether the on-chain transaction succeeded. Always confirm the new margin with `position list`.

> **On-chain note:** `position margin add/remove` and `vault deposit/close/fill-withdrawals` need a freshly-signed price feed. The SDK automatically fetches one from the public `/api/perp-market-api/price/latest` endpoint and prepends a `price_feed::update_price_feed` PTB step before the real call — no extra setup needed from the user.

### Open Orders

```bash
# List all open orders
diptrade-cli --json trade orders

# Filter by symbol
diptrade-cli --json trade orders --symbol BTC-PERP

# List a vault's open orders
diptrade-cli --json trade orders --vault <vaultId>
```

### History

```bash
# Order history
diptrade-cli --json history orders --symbol BTC-PERP --page 1 --size 20

# Funding settlements
diptrade-cli --json history funding --symbol BTC-PERP

# Balance changes
diptrade-cli --json history balance
```

All history commands support `--vault <vaultId>` and `--begin-time <ms>` (epoch milliseconds). `history orders` also supports `--end-time <ms>`.

### Vault Operations (on-chain fund management)

```bash
# Create a vault
diptrade-cli vault create --name "My Vault" --trader <address> --max-cap 10000 \
  --min-deposit 100 --creator-share 10 --profit-share 20 --initial 1000

# List your vaults
diptrade-cli --json vault list

# List all public vaults (with pagination and filter)
diptrade-cli --json vault list-all                             # page 1, 10 per page
diptrade-cli --json vault list-all --page 2 --page-size 20    # page 2, 20 per page
diptrade-cli --json vault list-all --filter Leading            # Filter: All, Leading, Newest, HotDeposit

# Vault details
diptrade-cli --json vault info <vaultId>

# Check your position in a vault (shares, estimated USDC value)
diptrade-cli --json vault position <vaultId>
diptrade-cli --json vault position <vaultId> --address <addr>  # query another address

# Deposit/withdraw from vault (<shares> is human-readable, e.g. 12.5, not the raw 9-decimal value)
diptrade-cli vault deposit <vaultId> <amount>
diptrade-cli vault withdraw <vaultId> <shares>
diptrade-cli vault withdraw <vaultId> --all   # withdraw all shares

# Fill pending withdrawal requests (creator/operator only)
diptrade-cli vault fill-withdrawals <vaultId> <requestID1> [requestID2...]

# Manage vault
diptrade-cli vault set-trader <vaultId> <address>
diptrade-cli vault set-sub-trader <vaultId> <address>            # authorize a sub-trader
diptrade-cli vault set-sub-trader <vaultId> <address> --disable  # remove it
diptrade-cli vault set-deposit-status <vaultId>          # enable
diptrade-cli vault set-deposit-status <vaultId> --disable # disable
diptrade-cli vault set-max-cap <vaultId> <amount>
diptrade-cli vault set-min-deposit <vaultId> <amount>
diptrade-cli vault set-auto-close <vaultId>              # enable auto-close on withdrawal
diptrade-cli vault set-auto-close <vaultId> --disable    # disable
diptrade-cli vault close <vaultId>
diptrade-cli vault remove <vaultId>     # operator-only; normal creators get "unauthorized"
diptrade-cli vault claim <vaultId>
```

**Withdrawing takes two steps.** `vault withdraw` only submits a request; the USDC is paid out once the vault's creator or operator runs `vault fill-withdrawals` with the request's object ID. The CLI prints the transaction digest but not the request ID, so look up the transaction in a Sui explorer to find it. Withdrawals are locked for a period after the user's **most recent** deposit (24 hours by default, set on-chain), so depositing again restarts the lock.

**`--filter Leading` is not a ranking.** It only keeps vaults with TVL above 0; it does not sort by APR or return. Results are also limited to 10 per page by default. To compare vaults, fetch them all (e.g. `--page-size 1000`, and check that `totalPages` is 1), then look at `apr`, `tvl`, `age`, `depositStatus`, and `closedAt`.

### Referral

Binding is optional and permanent. The referrer may earn a share of the wallet's fees. Interactive setup offers `BTCLFG` as the default and asks for confirmation. Users can enter another code or type `skip`. For wallets without a saved choice, the CLI also asks on an interactive account deposit, personal buy or sell (excluding reduce-only), vault creation, or vault deposit.

Read-only commands, `--json`, and non-interactive runs skip the prompt. Only run `referral bind <code>` when the user has explicitly approved that code. The command binds immediately. Changing your own invite code does not change your referrer.

```bash
# Bind the code approved by the user
diptrade-cli referral bind <code>

# Get your referral link and invite code
diptrade-cli --json referral link

# Change your referral code
diptrade-cli referral change-code mycode

# List your invitees (with pagination)
diptrade-cli --json referral invitees
diptrade-cli --json referral invitees --page 2 --page-size 20
```

## First-Time Setup (Agent Onboarding Flow)

When a user first interacts with you, follow these steps in order to ensure everything is ready:

### Step 1: Check CLI installation

```bash
diptrade-cli --version
```

- If the command is not found, guide the user to install: `npm install -g diptrade-cli`
- If installed, check if it's the latest version: `npm view diptrade-cli version` and compare. If outdated, suggest: `npm install -g diptrade-cli@latest`

### Step 2: Check configuration

Check whether the shell environment, the config file, or a local `.env` contains a real-looking credential. Placeholders such as `suiprivkey1...` do not count. Like the CLI, this uses the legacy file only when the new one does not exist. It never prints the credential:

```bash
f=~/.config/diptrade/env; [ -e "$f" ] || f=~/.config/dipcoin/env; { env; cat "$f" 2>/dev/null || :; printf '\n'; cat .env 2>/dev/null || :; } | grep -qE '^[[:space:]]*(export[[:space:]]+)?(DIPTRADE|DIPCOIN)_(PRIVATE_KEY[[:space:]]*=[^[:alnum:]]*suiprivkey1[a-z0-9]{50}|MNEMONIC[[:space:]]*=[^[:alnum:]]*([[:alpha:]]+[[:space:]]+){11}[[:alpha:]])' && echo OK || echo MISSING
```

For an isolated agent environment, run the same check with the agent's `HOME` and without inherited credentials, and use that same `HOME` for every later command:

```bash
HOME="$HOME/.diptrade-agents/agent-a" sh -c 'unset DIPTRADE_PRIVATE_KEY DIPTRADE_MNEMONIC DIPTRADE_NETWORK DIPCOIN_PRIVATE_KEY DIPCOIN_MNEMONIC DIPCOIN_NETWORK DIPTRADE_RPC_URL DIPCOIN_RPC_URL SUI_RPC_URL; f=~/.config/diptrade/env; [ -e "$f" ] || f=~/.config/dipcoin/env; { env; cat "$f" 2>/dev/null || :; printf "\n"; cat .env 2>/dev/null || :; } | grep -qE "^[[:space:]]*(export[[:space:]]+)?(DIPTRADE|DIPCOIN)_(PRIVATE_KEY[[:space:]]*=[^[:alnum:]]*suiprivkey1[a-z0-9]{50}|MNEMONIC[[:space:]]*=[^[:alnum:]]*([[:alpha:]]+[[:space:]]+){11}[[:alpha:]])" && echo OK || echo MISSING'
```

`OK` only means a credential was found, not that it is valid; Step 3 confirms that it works.

If it prints `MISSING`, no usable credentials were found. **Ask the user to pick one of the two setup paths** — do not pick for them, and do not skip this choice:

> "You don't have credentials set up yet. Which would you like to do?
> 1. **Import an existing wallet** — if you already have a Sui private key or mnemonic.
> 2. **Generate a new wallet** — if you don't have one yet (you will need to fund it with USDC and a little SUI for gas before trading)."

Then, based on the user's answer:

- **If they choose Import** — instruct them to run **in their own terminal** (not in chat):
  ```bash
  diptrade-cli setup import
  ```
  The command will prompt for their private key or mnemonic with hidden input. **Never** ask them to paste either into the chat — the `setup import` command is the only sanctioned input path.
- **If they choose Generate** — they can run it themselves, or you can run it for them:
  ```bash
  diptrade-cli setup generate
  ```
  After it prints the new Sui address, remind the user to back up `~/.config/diptrade/env` themselves (do not read or print it), then guide them to transfer USDC and a small amount of SUI on the Sui network to that address (continued in Step 3).

If `setup` asks whether to overwrite or replace an existing wallet, do not answer for the user. Follow the backup rule in [Configuration](#configuration).

For both paths, add `--network testnet` if the user wants testnet instead of mainnet.

If the CLI skipped the referral prompt during setup, ask whether the user has a referral code, wants the default `BTCLFG`, or prefers to skip. Explain that the choice is permanent and the referrer may earn a share of fees. Binding authorizes a signed login if needed and accepts [DipTrade's terms](https://docs.diptrade.com/others/terms-of-service). Wait for explicit approval before binding. The user can continue without a referral.

**Security rule:** under no circumstance should the user paste their private key or mnemonic into the chat with you. Always route them through `diptrade-cli setup import`.

### Step 3: Ensure the user has funds to trade

The user needs USDC **in the DEX** to trade. There are two layers of balance:

- **On-chain balance** (`balance`) — USDC, and SUI for gas, held in the user's Sui wallet
- **DEX balance** (`account info`) — USDC deposited into the DipTrade DEX, available for trading

First, check the DEX balance:

```bash
diptrade-cli --json account info
```

- If `walletBalance` > 0, the user is ready to trade. Skip to Step 4.

If the DEX balance is 0, check on-chain balance:

```bash
diptrade-cli --json balance
```

- **Check SUI first** (`0x2::sui::SUI`, 9 decimals). The deposit needs SUI for gas; if there is none, ask the user to send a small amount (about 1 SUI is usually enough to start).
- If the user has **on-chain USDC**, guide them to deposit into the DEX:
  ```bash
  diptrade-cli account deposit <amount>
  ```
- If the user has **no on-chain USDC either**, show them their wallet address (the `Wallet` line of `diptrade-cli account info`, run **without** `--json`) and guide them to transfer USDC and a little SUI (on Sui network) to that address first, then deposit into the DEX.

### Step 4: Ready to trade

Once everything is set up, inform the user that they're ready and suggest what they can do:

- **"Check market prices"** — "Ask me about any trading pair, e.g. 'What's the BTC price?'"
- **"Open a trade"** — "Tell me something like 'Buy BTC with 50 USDC at 10x leverage'"
- **"Check positions"** — "Ask me 'What are my open positions?'"
- **"Manage risk"** — "Ask me to set TP/SL, add margin, or close a position"
- **"Explore vaults"** — "Ask me 'Show me the public vaults' to compare them and their risks"

## Typical Agent Workflow

Here is a recommended step-by-step workflow for an agent:

### 1. Check market conditions

```bash
diptrade-cli --json market pairs        # see available pairs
diptrade-cli --json market ticker BTC   # check current price
diptrade-cli --json market orderbook BTC # check liquidity
```

### 2. Check account status

```bash
diptrade-cli --json account info        # check balance & margin
diptrade-cli --json position list       # check existing positions
diptrade-cli --json trade orders              # check open orders
```

### 3. Place a trade

```bash
# Only after the user approves the details (see "Confirm before moving funds")
# Open long BTC with 100 USDC at 10x with risk management
diptrade-cli --json trade buy BTC 100USDC 10x --tp 105000 --sl 90000
```

### 4. Monitor and manage

```bash
diptrade-cli --json position list       # monitor positions
diptrade-cli --json trade orders              # monitor orders

# Adjust TP/SL if needed
diptrade-cli position tpsl BTC --side sell --quantity 0.01 --leverage 10 \
  --tp-trigger 110000 --sl-trigger 92000

# Add margin if position is at risk
diptrade-cli position margin add BTC 10
```

### 5. Close position

```bash
# Close the full position; side and quantity are worked out for you
diptrade-cli --json position close BTC

# Confirm nothing is left
diptrade-cli --json position list --symbol BTC
```

### 6. Vaults (only when the user asks)

Do not promote vaults or suggest deposits unprompted. When the user asks about them, fetch the full list and compare:

```bash
diptrade-cli --json vault list-all --page-size 1000
```

Along with any figures, always explain the risks:

- Past APR does not guarantee future returns, and the user can lose money.
- Deposits are locked for a period after the most recent deposit (24 hours by default), and withdrawals must then be filled by the vault's creator or operator.
- The vault creator may take a share of profits (see `vault info`).

If the user chooses a vault and approves the vault ID and amount:

```bash
diptrade-cli vault deposit <vaultId> <amount>
```

## Error Handling

- A non-zero exit code means failure. Errors go to **stderr as plain text** (`Error: ...`) with exit code 1, even with `--json`. There is no JSON error object on stdout.
- **Exit code 0 does not always mean success:**

  | Command | What to check |
  |---------|---------------|
  | `account deposit/withdraw` and `vault` writes with `--json` | A failed on-chain transaction still exits 0. Check for `"status": "failure"`; the reason is in `error`. |
  | `position close-all` | Exits 0 even if some or all closes fail. Check `ok` for each entry in `results[]`. |
  | `position margin add/remove` | Always reports success without checking the chain. Re-check with `position list`. |

- **Stdout is not always pure JSON with `--json`:** `vault create/deposit/withdraw/fill-withdrawals/close/remove/claim` print progress text first. Parse from the first line that is just `{`. `setup` ignores `--json`.
- Common errors: `DIPTRADE_PRIVATE_KEY or DIPTRADE_MNEMONIC not set`, `PerpetualID not found`, `Authentication failed`
- The CLI logs in again automatically only when the API reports an expired token (code 1000). It does not retry a failed first login; check the credentials, network, and system clock.

## Notes

- Command inputs (USDC amounts, prices, quantities, vault shares) are always human-readable. Never pass raw values from `--json` output back in without converting them.
- The CLI uses system `curl` for HTTP requests (not Node.js fetch/axios)
- Run `diptrade-cli market pairs` for the current list of trading pairs

### Units in `--json` output

`--json` returns raw values, and the scale depends on the command:

| Command | Unit |
|---------|------|
| `market ticker/orderbook/oracle`, `account info`, `position list`, `trade orders`, `history` | 18 decimals for prices, quantities, USDC amounts, leverage, and rates (divide by 10^18). Timestamps are plain numbers. |
| `market pairs` | 18 decimals, except leverage fields such as `maxLeverage`, which are plain numbers |
| `market kline` | Already human-readable |
| `balance` | The coin's own decimals: USDC 6, SUI 9 |
| `vault info`, `vault position` | 9 decimals for shares, share prices, and USDC amounts; for ratios, 10^9 = 100% |
| `vault list-all` | 18 decimals for `tvl`, share, and amount fields, and for `currentDepositors`. `age` is in days. For `apr`, see below. |

**Vault APR:** in `--json` output, `apr` is an 18-decimal ratio (10^18 = 100%); divide the raw `apr` by 10^16 to get the percentage. The CLI table already displays `apr` as the correct percentage. CLI versions <= 1.4.1 displayed it 100 times too high in the table.
