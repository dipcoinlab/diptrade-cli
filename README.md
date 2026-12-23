# DipTrade Perpetual Trading CLI

TypeScript CLI for perpetual futures trading on the Sui blockchain.

## Usage For AI Agent

Send the following skill link to your AI Agent, and it will guide you through the rest — including installation, configuration, and trading:

```
https://raw.githubusercontent.com/dipcoinlab/diptrade-cli/main/SKILL.md
```

## Usage For Human

### Prerequisites

- **Node.js 24** is recommended (satisfies all dependency engine requirements); the CLI also runs on Node.js 20.19+ (within 20.x) and Node.js 22.12+. On Node 20/22, npm may print harmless `EBADENGINE` warnings during install.
- **curl** on your `PATH`. The CLI uses the system `curl` for all API requests.

### Installation

```bash
npm install -g diptrade-cli
```

> This package was previously published as `dipcoin-cli`. To migrate, run `npm uninstall -g dipcoin-cli` and install `diptrade-cli` instead. Existing credentials keep working: if `~/.config/diptrade/env` does not exist, the CLI reads the legacy `~/.config/dipcoin/env`, and it still accepts the legacy `DIPCOIN_*` variable names.

### Configuration

Credentials live in `~/.config/diptrade/env`. Set them up with one of the two built-in commands — both write the file with `chmod 600` and never echo your private key to the terminal.

> **Back up first.** If `~/.config/diptrade/env` already exists, `setup` asks once (`[y/N]`) and then overwrites it without keeping a backup. Losing the only copy of a key means losing the funds. A legacy `~/.config/dipcoin/env` is left in place but is no longer used once the new file exists.

**Import an existing Sui wallet:**

```bash
diptrade-cli setup import                  # mainnet (default)
diptrade-cli setup import --network testnet
```

Paste either your `suiprivkey1...` private key **or** a 12-word (or 15/18/21/24) BIP39 mnemonic at the hidden prompt. The input is auto-detected; mnemonics are validated against the BIP39 wordlist and checksum.

**Or generate a new wallet:**

```bash
diptrade-cli setup generate                  # mainnet (default)
diptrade-cli setup generate --network testnet
```

A new Ed25519 keypair is created and saved; the command prints the public Sui address. Back up `~/.config/diptrade/env`, then transfer USDC and a small amount of SUI (for gas) to that address on the Sui network. Check that both arrived with `diptrade-cli balance`, then run `diptrade-cli account deposit <amount>` to fund the DEX.

#### Optional referral

Interactive setup asks for a referral code after saving your wallet. Enter your own code, press Enter to select the default `BTCLFG`, or type `skip`. Check the wallet, network, and code before confirming with `y`. Confirmation authorizes a signed login if needed and accepts [DipTrade's terms](https://docs.diptrade.com/others/terms-of-service). Pressing Enter at confirmation skips binding. The referrer may earn a share of your fees, and you cannot change the referrer later.

The CLI remembers your choice per wallet and network on this device. If you configured a wallet outside interactive setup, the prompt appears before your first interactive account deposit, personal buy or sell (except `--reduce-only`), vault creation, or vault deposit. Read-only commands, `--json`, and non-interactive runs skip this prompt.

#### Config file format

`~/.config/diptrade/env` supports the variables below. `setup` writes only the credential and `DIPTRADE_NETWORK`, and it replaces the whole file, so re-running it drops a manually added `DIPTRADE_RPC_URL`.

| Variable | Required | Description |
|----------|----------|-------------|
| `DIPTRADE_PRIVATE_KEY` | One of these | Sui private key (`suiprivkey1...`), supports ED25519/Secp256k1/Secp256r1 |
| `DIPTRADE_MNEMONIC` | is required | 12/15/18/21/24-word BIP39 mnemonic |
| `DIPTRADE_NETWORK` | No | `mainnet` or `testnet` (default: `mainnet`) |
| `DIPTRADE_RPC_URL` | No | Sui gRPC-Web endpoint (default: public fullnode `https://fullnode.<network>.sui.io:443`, rate-limited). JSON-RPC URLs are not supported |

If `DIPTRADE_RPC_URL` is not set, the CLI falls back to `SUI_RPC_URL`. A value set for other Sui tools is picked up too, and on-chain requests fail if it is a JSON-RPC endpoint.

Manual editing is supported but discouraged — prefer the `setup` commands so format and permissions stay correct. If you do create the file by hand, run `umask 077` first and `chmod 600 ~/.config/diptrade/env` afterwards so only you can read it.

Each variable is resolved separately: shell first, then the global config file, then `.env` in the current directory. Within one source, `DIPTRADE_*` overrides the legacy `DIPCOIN_*` name. After that, a private key from **any** source beats a mnemonic from **any** source, so a private key in a local `.env` is used even if the global file holds a mnemonic. Check the `Wallet` line of `diptrade-cli account info` before trading. Once `~/.config/diptrade/env` exists, `~/.config/dipcoin/env` is ignored.

Keep a secure backup of the file you use: `~/.config/diptrade/env`, or the legacy `~/.config/dipcoin/env` if you have not created the new one.

Use exactly `mainnet` or `testnet` for `--network` and `DIPTRADE_NETWORK`. Omitting the network defaults to mainnet. An invalid `--network` stops setup before the CLI writes credentials.

Mainnet uses `https://api.diptrade.com` and timestamped login signatures. Keep the system clock synchronized. Testnet uses `https://demoapi.dipcoin.io/exchange` and its existing login format.

The CLI caches session tokens under `~/.config/diptrade/jwt/` by wallet, network, and API base URL. It ignores older address-only cache files. Tokens are stored unencrypted with owner-only permissions. Keep this directory out of shared backups.

Before on-chain writes the CLI checks the Sui UpgradeCap. If the deployed package differs or the check fails, the CLI warns on stderr and continues with the bundled package. Update the CLI to use a newer package.

### Quick Start

Complete [Configuration](#configuration) first: every command below needs a configured wallet, including market data. For step-by-step guides, see:

- [How to trade with diptrade-cli](docs/how-to-trade-with-diptrade-cli.md)
- [How to vibe trade with an AI agent](docs/how-to-vibe-trading-on-diptrade.md)

```bash
# Check available pairs
diptrade-cli market pairs

# Get current price
diptrade-cli market ticker BTC

# Check wallet coins: you need USDC to deposit and SUI for gas
diptrade-cli balance

# Deposit USDC to the exchange (on-chain, costs SUI gas)
diptrade-cli account deposit 100

# Check account balance
diptrade-cli account info

# Open a long position: buy BTC with 100 USDC at 10x leverage
diptrade-cli trade buy BTC 100USDC 10x --tp 105000 --sl 90000

# Monitor position
diptrade-cli position list

# Close the full position
diptrade-cli position close BTC

# Review history
diptrade-cli history orders --symbol BTC-PERP
```

### Commands

#### Global Options

| Option | Description |
|--------|-------------|
| `--json` | Output in JSON format (machine-readable) |
| `-V, --version` | Show version |

When scripting with `--json`:

- Errors are plain text on stderr (`Error: ...`) with exit code 1, not JSON.
- `account deposit/withdraw` and `vault` writes exit 0 even if the on-chain transaction failed. Check for `"status": "failure"`.
- `position close-all` exits 0 even if some or all closes fail. Check `results[].ok`.
- `position margin add/remove` always reports success, with or without `--json`. Confirm with `position list`.
- `vault create/deposit/withdraw/fill-withdrawals/close/remove/claim` print progress text before the JSON.
- `setup` ignores `--json`.
- Units differ by command. Most trading values use 18 decimals, `balance` uses the coin's own decimals (USDC 6, SUI 9), `vault info` and `vault position` use 9, and `market kline` is already human-readable. See [SKILL.md](SKILL.md#units-in---json-output).

#### setup

```bash
diptrade-cli setup import                    # Import existing key (hidden prompt)
diptrade-cli setup generate                  # Generate new keypair
diptrade-cli setup import --network testnet  # Same, on testnet
```

#### market

No signed login is needed, but a wallet must be configured. The same applies to `vault list-all` and `vault info`.

```bash
diptrade-cli market pairs                    # List all trading pairs
diptrade-cli market ticker <symbol>          # Ticker (price, volume, funding)
diptrade-cli market orderbook <symbol>       # Order book
diptrade-cli market oracle <symbol>          # Oracle price
diptrade-cli market kline <symbol>           # Candlestick history (default 1h, last 24h)
diptrade-cli market kline BTC --interval 5m --count 20
diptrade-cli market kline BTC --interval 1d --from <unix-sec> --to <unix-sec>
```

Symbols auto-normalize: `BTC` becomes `BTC-PERP`. `kline` intervals: `1m / 5m / 15m / 30m / 1h / 4h / 1d / 1w`.

#### account

```bash
diptrade-cli account info                    # Balance, margin, PnL
diptrade-cli account info --vault <vaultId>  # Info for a specific vault
diptrade-cli account deposit <amount>        # Deposit USDC to exchange
diptrade-cli account withdraw <amount>       # Withdraw USDC from exchange
```

Deposits, withdrawals, margin changes, and vault writes are on-chain transactions that your wallet pays for in SUI. Keep some SUI in the wallet as well as USDC. `account info --json` does not include the wallet address; run it without `--json` to see the `Wallet` line.

#### balance

```bash
diptrade-cli balance                         # On-chain coin balances
```

#### trade

```bash
# Buy/Sell with USDC margin amount (auto-converts to quantity)
diptrade-cli trade buy <symbol> <amount> <leverage>
diptrade-cli trade sell <symbol> <amount> <leverage>

# Limit order (auto-detected from --price)
diptrade-cli trade buy BTC 100USDC 10x --price 95000

# With TP/SL
diptrade-cli trade buy BTC 100USDC 10x --tp 105000 --sl 90000

# Explicit quantity instead of USDC margin
diptrade-cli trade buy BTC 0 10x --qty 0.01

# Reduce-only (for closing)
diptrade-cli trade sell BTC 0 10x --qty 0.01 --reduce-only

# List open orders
diptrade-cli trade orders
diptrade-cli trade orders --symbol BTC-PERP
diptrade-cli trade orders --vault <vaultId>

# Cancel orders
diptrade-cli trade cancel <symbol> <hash1> [hash2...] [--vault <vaultId>]

# Adjust default (ISOLATED) leverage for a market (REST update, no on-chain tx)
diptrade-cli trade leverage BTC 10
diptrade-cli trade leverage ETH 5
```

DipTrade perp currently only supports ISOLATED margin; CROSS is not exposed by the backend.

**Trade Options:**

| Option | Description |
|--------|-------------|
| `--qty <quantity>` | Specify order quantity directly (amount arg ignored) |
| `--price <p>` | Limit order price (auto-enables limit order type) |
| `--reduce-only` | Reduce-only order |
| `--tp <price>` | Take profit trigger price |
| `--sl <price>` | Stop loss trigger price |
| `--vault <vaultId>` | Vault object ID (for trading vault positions) |

#### position

```bash
diptrade-cli position list                   # List open positions
diptrade-cli position list --symbol BTC-PERP # Filter by symbol
diptrade-cli position list --vault <vaultId>  # A vault's positions

# Set TP/SL on existing position
diptrade-cli position tpsl <symbol> --side <buy|sell> --quantity <q> --leverage <n> \
  --tp-trigger <price> --sl-trigger <price>

# TP/SL with limit type
diptrade-cli position tpsl <symbol> --side sell --quantity 0.01 --leverage 10 \
  --tp-trigger 105000 --tp-type limit --tp-price 105000 \
  --sl-trigger 90000 --sl-type limit --sl-price 89900

# Set or edit TP/SL on a vault position. Existing plan IDs are discovered automatically.
diptrade-cli position tpsl BTC --side sell --quantity 0.01 --leverage 10 \
  --vault <vaultId> --tp-trigger 105000 --sl-trigger 90000

# Close positions — CLI figures out side & qty
diptrade-cli position close BTC                  # close 100% of BTC position
diptrade-cli position close BTC --percent 50     # close half
diptrade-cli position close-all                  # close every open position
diptrade-cli position close-all --percent 50     # halve every open position
diptrade-cli position close BTC --vault <vaultId>       # close a vault's position (also on close-all)

# Manual form is still supported (specify exact qty yourself):
diptrade-cli trade sell BTC 0 10x --qty 0.01 --reduce-only   # close 0.01 of a long
diptrade-cli trade buy ETH 0 5x  --qty 1     --reduce-only   # close 1 of a short

# Margin operations (on-chain) — auto-prepends a fresh signed price update
diptrade-cli position margin add <symbol> <amount>
diptrade-cli position margin remove <symbol> <amount>

# Same, but target a vault's position
diptrade-cli position margin add <symbol> <amount> --vault <vaultId>
diptrade-cli position margin remove <symbol> <amount> --vault <vaultId>
```

The `--side` is the **closing side**: use `sell` for long positions, `buy` for short. `position tpsl` needs an open position; `--leverage` must equal the position's leverage, and `--quantity` cannot exceed its size. If several TP or SL plans exist, choose the one to edit with `--tp-plan-id <id>` or `--sl-plan-id <id>`.

> `position margin add/remove` and `vault deposit/close/fill-withdrawals` fetch a fresh signed price from `/api/perp-market-api/price/latest` and bundle a `price_feed::update_price_feed` PTB step before the actual call.

#### vault

On-chain vault operations (DipTrade vault contracts):

```bash
diptrade-cli vault create --name <name> --trader <address> --max-cap <usdc> \
  --min-deposit <usdc> --creator-share <pct> --profit-share <pct> --initial <usdc>

diptrade-cli vault list                      # List vaults created by wallet
diptrade-cli vault list-all                  # List all public vaults (page 1, 10 per page)
diptrade-cli vault list-all --page 2 --page-size 20
diptrade-cli vault list-all --filter Leading # Filter: All, Leading, Newest, HotDeposit
diptrade-cli vault info <vaultId>            # Vault details
diptrade-cli vault position <vaultId>       # Your shares & estimated value
diptrade-cli vault position <vaultId> --address <addr>  # Query another address
diptrade-cli vault deposit <vaultId> <amount>
diptrade-cli vault withdraw <vaultId> <shares>   # Request a withdrawal (human-readable shares)
diptrade-cli vault withdraw <vaultId> --all # Withdraw all shares
diptrade-cli vault fill-withdrawals <vaultId> <requestIDs...>   # creator/operator only
diptrade-cli vault close <vaultId>
diptrade-cli vault remove <vaultId>                              # operator-only (normal creators get "unauthorized")
diptrade-cli vault claim <vaultId>
diptrade-cli vault set-trader <vaultId> <address>
diptrade-cli vault set-sub-trader <vaultId> <address> [--disable]
diptrade-cli vault set-deposit-status <vaultId> [--disable]
diptrade-cli vault set-max-cap <vaultId> <amount>
diptrade-cli vault set-min-deposit <vaultId> <amount>
diptrade-cli vault set-auto-close <vaultId> [--disable]
```

Withdrawing takes two steps: `vault withdraw` submits a request, and the vault's creator or operator then completes it with `vault fill-withdrawals`. Withdrawals are locked for a period after your most recent deposit (24 hours by default).

`--filter Leading` only keeps vaults with TVL above 0; it does not rank them by return. Use a larger `--page-size` to compare all vaults. Past APR does not guarantee future returns, and you can lose money.

To let another wallet trade for a vault, its creator authorizes that address with `set-trader` or `set-sub-trader`.

#### referral

If you skipped the prompt, `referral bind <code>` binds the specified code immediately. `referral change-code` changes the code you share with others and leaves your referrer unchanged.

```bash
diptrade-cli referral bind <code>               # Bind a referral code
diptrade-cli referral link                      # Get your referral link and invite code
diptrade-cli referral change-code <code>        # Change your referral code
diptrade-cli referral invitees                  # List your invitees
diptrade-cli referral invitees --page 2 --page-size 20
```

#### history

```bash
diptrade-cli history orders [--symbol <s>] [--page <n>] [--size <n>] [--end-time <ms>]
diptrade-cli history funding [--symbol <s>] [--page <n>] [--size <n>]
diptrade-cli history balance [--page <n>] [--size <n>]
```

All history commands support `--vault <vaultId>` and `--begin-time <ms>`.

## Development

```bash
npm run cli -- <command> # Run CLI in dev mode (tsx)
npm test                 # Run offline tests
npm run build            # Build for distribution
npm run lint             # Run ESLint
```

## License

Apache License 2.0
