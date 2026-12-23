# How to Trade on DipTrade with diptrade-cli

This guide teaches the full DipTrade CLI workflow from the terminal: install the tool, configure a wallet, fund your DipTrade DEX account, inspect markets, open a position, manage risk, close the position, and review what happened.


---

## Before You Start

You need:

- A terminal.
- **Node.js** and npm. Node.js 24 is recommended (satisfies all dependency engine requirements); the CLI also runs on Node.js 20.19+ (within 20.x) and Node.js 22.12+. On Node 20/22, npm may print harmless `EBADENGINE` warnings during install.
- The `curl` command, which the CLI uses for all API requests. macOS and most Linux systems already include it.
- A Sui wallet, or a willingness to generate a new one.
- A small amount of **SUI** for gas fees.
- Some **USDC** on the **Sui network** for trading collateral.

Keep these rules in mind:

- Never paste your private key or mnemonic into a document, chat, GitHub issue, or public place.
- Commands with placeholders like `<qty>`, `<price>`, `<vaultId>`, or `<orderHash>` must be edited before you run them.
- Command inputs such as `100USDC`, `10x`, `--qty 0.01`, `--tp 105000`, and `--sl 90000` use human-readable units.
- This guide uses the default human-readable CLI output.

---

## Step 1 - Install diptrade-cli

Install the latest version:

```bash
npm install -g diptrade-cli@latest
```

After this finishes without an error, the `diptrade-cli` command should be available globally.

Check your installed version:

```bash
diptrade-cli --version
```

You should see a version number. The exact number changes over time as the CLI is updated.

You can compare it with the latest npm release:

```bash
npm view diptrade-cli version
```

If npm shows a newer version than your local CLI, run the install command again.

---

## Step 2 - Set Up Your Wallet

`diptrade-cli` stores wallet credentials in:

```text
~/.config/diptrade/env
```

If that file does not exist, the legacy `~/.config/dipcoin/env` is still read.

You only need one of the two setup paths below. Both use mainnet unless you add `--network testnet`.

> **Already have a wallet configured?** Back up `~/.config/diptrade/env` before running either command. If the file exists, `setup` asks one `[y/N]` question and then replaces it without keeping a backup. If it held your only copy of a key, those funds are lost for good. A legacy `~/.config/dipcoin/env` is kept, but it is no longer used once the new file exists.

### Option A - Import an Existing Sui Wallet

Use this if you already have a Sui private key or mnemonic:

```bash
diptrade-cli setup import
```

The CLI opens a hidden terminal prompt. Paste your private key or mnemonic there, not in chat and not in a document.

When setup succeeds, you should see:

- Where the config file was saved.
- Whether the credential is a private key or mnemonic.
- The selected network.
- The public Sui address for the wallet.

The CLI should not print your private key or mnemonic.

### Option B - Generate a New Sui Wallet

Use this if you want the CLI to create a fresh Sui wallet:

```bash
diptrade-cli setup generate
```

When setup succeeds, you should see the config path, network, and new public Sui address. Back up `~/.config/diptrade/env` first, because it holds the only copy of the new key. Then send SUI and USDC on the Sui network to that address before you try to trade.

### Optional Referral

After either setup path, the interactive CLI asks for a referral code. Enter a code, press Enter to select `BTCLFG`, or type `skip`. The CLI only binds the displayed code if you confirm with `y`. Your referrer may earn a share of your fees and cannot be changed later.

If you skip, you can use `diptrade-cli referral bind <code>` later. That command binds the code immediately. Read-only commands never bind a referral.

---

## Step 3 - Understand Your Two Balances

DipTrade has two balance layers:

- **Sui wallet balance**: coins held directly in your Sui wallet.
- **DipTrade DEX balance**: USDC deposited into DipTrade and available as trading collateral.

### Check Your Sui Wallet

```bash
diptrade-cli balance
```

Use this command to confirm that your wallet has SUI for gas and USDC to deposit.

The output is a simple table:

- `Coin`: token symbol when metadata is available.
- `Balance`: formatted on-chain wallet balance.

If you do not see enough SUI, on-chain transactions such as deposit, withdraw, margin changes, and vault actions may fail. If you do not see USDC, you need to transfer USDC on Sui to this wallet before funding the DEX.

### Check Your DipTrade DEX Account

```bash
diptrade-cli account info
```

Use this command to understand whether you can trade right now.

Key rows in the table:

- `Wallet`: the Sui address used by the CLI.
- `Wallet Balance`: USDC available inside your DipTrade DEX account.
- `Account Value`: total DEX account value after collateral and unrealized PnL.
- `Free Collateral`: collateral available for new trades or withdrawals.
- `Total Margin`: margin currently reserved by open positions.
- `Unrealized PnL`: profit or loss from open positions that has not been realized yet.

If your Sui wallet has USDC but `Wallet Balance` is zero, the next step is to deposit USDC into the DEX.

---

## Step 4 - Deposit USDC into the DipTrade DEX

Before trading, move USDC from your Sui wallet into the DipTrade DEX.

Example:

```bash
diptrade-cli account deposit 100
```

This submits an on-chain Sui transaction. If it succeeds, the CLI prints a success message and a transaction digest after `Tx:`.

Confirm the deposit:

```bash
diptrade-cli account info
```

You are ready to trade when `Wallet Balance` and `Free Collateral` show available USDC in the DEX account.

Pattern to remember: `account deposit` and `account withdraw` move funds on-chain, so they require SUI gas and return a transaction digest.

---

## Step 5 - Inspect the Market

Before placing a trade, check which markets exist and what the current price looks like. These commands are read-only, but the CLI still needs the wallet you configured in Step 2.

### List Available Markets

```bash
diptrade-cli market pairs
```

This shows a table of tradable perpetual markets.

Columns to know:

- `Symbol`: market symbol, such as `BTC-PERP`.
- `PerpID`: shortened on-chain perpetual market ID. The CLI uses the full ID internally.
- `Max Leverage`: maximum leverage allowed for that market.

You can type `BTC` instead of `BTC-PERP`; the CLI adds `-PERP` for you. Use uppercase: `btc` will not match a market.

### Check the Current Ticker

```bash
diptrade-cli market ticker BTC
```

Use this before opening a trade. It gives you the current market snapshot.

Rows to know:

- `Last Price`: latest traded price.
- `Mark Price`: mark price when available.
- `24h Change`: price change and percentage move over the last 24 hours.
- `24h High/Low`: recent high and low.
- `24h Volume`: recent trading volume.
- `Open Interest`: total open interest.
- `Funding Rate`: current funding rate.

### Check Liquidity with the Order Book

```bash
diptrade-cli market orderbook BTC
```

The order book is split into asks and bids:

- `Asks (sell)` are prices where sellers are offering liquidity.
- `Bids (buy)` are prices where buyers are offering liquidity.
- The best ask is the lowest ask.
- The best bid is the highest bid.
- The spread is the difference between the best ask and best bid.

This helps you judge whether a market order is likely to fill near the current price.

---

## Step 6 - Open a Position

The two core trade commands are:

```bash
diptrade-cli trade buy <symbol> <margin>USDC <leverage>x
diptrade-cli trade sell <symbol> <margin>USDC <leverage>x
```

Use `buy` to open a long position. Use `sell` to open a short position.

Example long:

```bash
diptrade-cli trade buy BTC 50USDC 10x
```

Example short:

```bash
diptrade-cli trade sell BTC 50USDC 10x
```

Run only the side you actually intend to trade. The CLI submits the order as soon as you press Enter, with no confirmation prompt.

After submitting an order, the CLI shows how your USDC margin was converted into position quantity, then confirms whether the order was placed. The quantity is rounded down to the market's step size, so the margin used can be slightly less than you entered. If the order fails, read the error before trying again. Common issues include insufficient DEX balance, too-small order size, invalid symbol, or missing credentials.

### Add Take Profit and Stop Loss

You can attach risk controls when opening a position:

```bash
diptrade-cli trade buy BTC 50USDC 10x --tp <takeProfitPrice> --sl <stopLossPrice>
```

For a short:

```bash
diptrade-cli trade sell BTC 50USDC 10x --tp <takeProfitPrice> --sl <stopLossPrice>
```

Options to remember:

- `--tp` sets the take-profit trigger price.
- `--sl` sets the stop-loss trigger price.
- For a long, take profit is usually above entry and stop loss is usually below entry.
- For a short, take profit is usually below entry and stop loss is usually above entry.

### Place a Limit Order

Add `--price` if you do not want a market order:

```bash
diptrade-cli trade buy BTC 50USDC 10x --price <limitPrice>
```

Pattern to remember: no `--price` means market order; adding `--price` makes it a limit order.

The CLI still converts your USDC margin using the latest traded price, not your limit price. If the two are far apart, use `--qty` to set the exact size.

---

## Step 7 - Check Open Positions

List all open positions:

```bash
diptrade-cli position list
```

Filter to one market:

```bash
diptrade-cli position list --symbol BTC-PERP
```

Use this command after opening, adjusting, or closing a trade.

Columns to know:

- `Symbol`: market symbol.
- `Side`: position direction. `BUY` is a long and `SELL` is a short.
- `Qty`: formatted position quantity.
- `Entry`: average entry price.
- `Leverage`: selected leverage.
- `Liq Price`: estimated liquidation price.
- `uPnL`: unrealized profit or loss.
- `Margin`: margin assigned to the position.

To set TP/SL in Step 8 or close an exact quantity by hand, run `diptrade-cli position list --symbol BTC --json` (replace `BTC` with your position's symbol). Divide the raw `quantity` by 10^18 to get the exact position size. The table's `Qty` column rounds sizes of 1 or more to two decimal places, so do not copy it: a value rounded down leaves part of the position unprotected or unclosed, and a value rounded up is rejected because it exceeds the position size. For a normal close, `position close` in Step 10 works out the quantity for you.

---

## Step 8 - Manage Position Risk

Once a position is open, you can add margin, remove margin, or set TP/SL orders.

### Add Margin

```bash
diptrade-cli position margin add BTC 20
```

This adds 20 USDC of isolated margin to your BTC position. The goal is to give the position more collateral and move liquidation farther away. This is an on-chain action, so it uses SUI gas and prints a transaction digest.

### Remove Margin

```bash
diptrade-cli position margin remove BTC 10
```

This removes 10 USDC of isolated margin from your BTC position. Use it carefully: if removing margin would make the position unsafe, the transaction can fail.

After adding or removing margin, always run `diptrade-cli position list` and check the `Margin` column. The CLI can print `Added` or `Removed` even if the on-chain transaction failed.

### Set or Change TP/SL

Use `position tpsl` to set take profit and stop loss on a position that is already open. For a 0.006 BTC long at 10x:

```bash
diptrade-cli position tpsl BTC --side sell --quantity 0.006 --leverage 10 --tp-trigger <takeProfitPrice> --sl-trigger <stopLossPrice>
```

Options to remember:

- `--side` is the **closing** side: `sell` for a long, `buy` for a short.
- To protect the whole position, set `--quantity` to the exact size. Run `diptrade-cli position list --symbol BTC --json` with your position's symbol and divide the raw `quantity` by 10^18. Copying a `Qty` value rounded down can leave part of the position unprotected by TP/SL. The CLI rejects a value rounded up because it exceeds the position size.
- `--leverage` must match the position's leverage. Enter a plain number, such as `10`, not `10x`.
- You need at least one of `--tp-trigger` and `--sl-trigger`.

To move a TP or SL you set this way, run the command again with the new price. The CLI updates the existing one instead of adding a second. Pass only the trigger you want to change.

> **Did you use `--tp` or `--sl` when opening the position?** Those are separate orders, and `position tpsl` does not replace them. After setting the new TP/SL, cancel the old order as shown in Step 9. Otherwise both stay active, and the old price can still close your position.

---

## Step 9 - Check and Cancel Open Orders

List open orders:

```bash
diptrade-cli trade orders
```

Filter to one market:

```bash
diptrade-cli trade orders --symbol BTC-PERP
```

Columns to know:

- `Hash`: order hash. Use this when cancelling an order.
- `Symbol`: market symbol.
- `Side`: buy or sell.
- `Type`: order type.
- `Qty`: order quantity.
- `Price`: order price.
- `Leverage`: selected leverage.
- `Status`: order status. This column may be blank; orders in this list are still active.

Waiting TP/SL orders appear here too, but the table does not show their trigger price. To tell them apart, run `diptrade-cli trade orders --json` and look at `planOrderType` and `triggerPrice`. Raw JSON prices have 18 extra decimals, so divide them by 10^18.

Cancel an order:

```bash
diptrade-cli trade cancel BTC <orderHash>
```

After cancellation, run `diptrade-cli trade orders --symbol BTC-PERP` again. The cancelled order should no longer appear as open.

---

## Step 10 - Close a Position

The CLI knows your current position, so it can figure out the side and the quantity for you.

### Close 100% of one position

```bash
diptrade-cli position close BTC
```

### Close half of one position

```bash
diptrade-cli position close BTC --percent 50
```

`--percent` accepts any number in `(0, 100]`. The CLI rounds down to the market's step size, so very small percentages on illiquid pairs may not be allowed — the command will tell you if so.

### Close every open position at once

```bash
diptrade-cli position close-all
```

The CLI prints `OK` or `FAILED` for each position. Check every line, because one failure does not stop the others.

You can also partially close every position by combining the two: `diptrade-cli position close-all --percent 50`.

Behind the scenes the CLI just submits reduce-only market orders against each position, in the right direction. You don't need to look up `Qty` or `Side` yourself.

Confirm the result:

```bash
diptrade-cli position list
```

If a position is fully closed it will be gone from the list. If a tiny amount remains after a 100% close, run `position close` again. If you only closed part of it, the `Qty` column will be smaller.

### Manual close

If you'd rather pass the exact quantity yourself (for example to close 0.007 BTC of a 0.014 long), the old reduce-only pattern still works:

```bash
diptrade-cli trade sell BTC 0 10x --qty 0.007 --reduce-only
```

For a short, use `trade buy ... --reduce-only` instead. The `0` placeholder is there because `--qty` overrides the USDC-margin field.

---

## Step 11 - Review Trade History

History commands teach you what happened after orders were submitted.

### Order History

```bash
diptrade-cli history orders --symbol BTC-PERP --page 1 --size 20
```

Columns to know:

- `Symbol`: market symbol.
- `Side`: buy or sell.
- `Type`: order type.
- `Qty`: filled or requested quantity.
- `Price`: order or fill price.
- `Status`: order status. If it shows `-`, add `--json` and read `orderStatus`.
- `PnL`: realized PnL when available.
- `Time`: order timestamp.

Use this command to confirm fills, cancelled orders, close orders, and realized PnL.

### Funding History

```bash
diptrade-cli history funding --symbol BTC-PERP --page 1 --size 20
```

Columns to know:

- `Symbol`: market symbol.
- `Side`: long or short.
- `Size`: position size used in the funding settlement.
- `Rate`: funding rate.
- `Settlement`: funding amount paid or received.
- `Price`: oracle or settlement reference price.
- `Time`: settlement timestamp.

Use this to understand funding payments on open perpetual positions.

### Balance-Change History

```bash
diptrade-cli history balance --page 1 --size 20
```

Columns to know:

- `Type`: balance-change type, such as deposit or withdrawal.
- `Amount`: amount changed.
- `TxDigest`: shortened Sui transaction digest when available.
- `Time`: timestamp.

Use this to audit deposits, withdrawals, and other account balance movements.

---

## Step 12 - Withdraw from the DipTrade DEX

When you want to move USDC back to your Sui wallet, withdraw from the DEX:

```bash
diptrade-cli account withdraw 50
```

This submits an on-chain transaction, uses SUI gas, and prints a transaction digest if successful.

Confirm both balance layers:

```bash
diptrade-cli account info
diptrade-cli balance
```

`account info` shows your remaining DEX collateral. `balance` shows your on-chain wallet balances.

---

## Explore Vaults

Vaults are managed trading pools. You deposit USDC into a vault, and the vault trader manages positions on behalf of the vault. Vaults can lose money, and past returns do not guarantee future ones.

List public vaults:

```bash
diptrade-cli vault list-all --filter Leading --page 1 --page-size 10
```

`--filter Leading` only hides vaults with no TVL; it does not rank them by return. The other filters are `All` (default), `Newest`, and `HotDeposit` (most depositors first).

Columns to know:

- `Name`: vault name.
- `Vault ID`: vault object ID.
- `TVL (USDC)`: total value locked.
- `APR (%)`: the CLI table already displays `apr` as the correct percentage. In `--json` output, `apr` is an 18-decimal ratio (10^18 = 100%), so divide the raw `apr` by 10^16 to get the percentage. CLI versions 1.4.1 and earlier displayed APR 100 times too high in the table.
- `Depositors`: current depositor count.
- `Age (d)`: vault age in days.
- `Deposit`: whether deposits are open.
- `Status`: whether the vault is active or closed.

Inspect one vault:

```bash
diptrade-cli vault info <vaultId>
```

Important rows include `Vault ID`, `Name`, `Creator`, `Trader`, `Deposit Status`, `Total Shares`, `Max Cap`, `Min Deposit`, `Creator Min Share Ratio`, `Creator Profit Share Ratio`, and `Auto Close on Withdraw`.

Deposit into a vault:

```bash
diptrade-cli vault deposit <vaultId> 100
```

The USDC comes from your DipTrade DEX balance, not directly from your Sui wallet, so complete Step 4 first. This is an on-chain transaction that uses SUI gas. If it succeeds, the CLI prints a transaction digest.

Check your vault position:

```bash
diptrade-cli vault position <vaultId>
```

Rows to know:

- `Your Shares`: your vault share balance.
- `Total Vault Shares`: total shares in the vault.
- `Share Price`: latest share price.
- `Avg Entry Price`: your average entry share price.
- `Estimated Value (USDC)`: estimated USDC value of your shares.
- `Last Deposit`: last deposit time.

Withdraw from a vault:

```bash
diptrade-cli vault withdraw <vaultId> --all
```

To withdraw only part of your position, replace `--all` with a number of **shares** (not USDC), based on `Your Shares`.

Withdrawing takes two steps:

1. `vault withdraw` submits a withdrawal request on-chain. It is locked for a period after your **most recent** deposit, 24 hours by default, so depositing again restarts the wait. If you are too early, the CLI tells you when it unlocks.
2. The vault's creator or the platform operator fills the request. The USDC then arrives in your DipTrade DEX balance, minus any creator profit share. Check it with `diptrade-cli account info`.

To move the USDC on to your Sui wallet, use `account withdraw` as in Step 12. If the vault has been closed, use `diptrade-cli vault claim <vaultId>` instead of `vault withdraw`.

---

## Explore More Commands

You do not need to memorize every command. The CLI has built-in help, and the fastest way to discover more features is to ask the command itself.

Start with the top-level help:

```bash
diptrade-cli --help
```

This shows the main command areas, such as `setup`, `account`, `trade`, `position`, `market`, `history`, `vault`, `balance`, and `referral`.

Then inspect a command area:

```bash
diptrade-cli trade --help
diptrade-cli position --help
diptrade-cli vault --help
```

This shows the available subcommands inside that area. For example, `trade --help` shows that trading supports commands like `buy`, `sell`, `cancel`, and `orders`.

You can go one level deeper to inspect a specific command:

```bash
diptrade-cli trade buy --help
diptrade-cli trade sell --help
diptrade-cli position tpsl --help
```

This is where you learn the exact arguments and options a command accepts. For example, trade commands show arguments such as `<symbol>`, `<amount>`, and `<leverage>`, plus options like `--qty`, `--price`, `--reduce-only`, `--tp`, and `--sl`.

Most `diptrade-cli` commands follow this pattern:

```bash
diptrade-cli <area> <action> [arguments] [options]
```

Useful areas to explore:

- `balance`: check on-chain wallet coins.
- `account`: check, deposit, or withdraw DEX collateral.
- `market`: inspect pairs, tickers, order books, oracle prices, and candles.
- `trade`: place, list, and cancel orders.
- `position`: list and close positions, adjust margin, and set TP/SL.
- `history`: review orders, funding, and balance changes.
- `vault`: discover vaults and manage vault deposits or withdrawals.
- `referral`: view or manage referral information.

Patterns to remember:

- Add `--symbol BTC-PERP` when a list command is too broad.
- Use `BTC` or `BTC-PERP`, in uppercase.
- Use `--price` for limit orders.
- Use `--qty` when you want to specify exact quantity instead of USDC margin.
- Use `position close` to close a position. Add `--reduce-only` if you close it manually with `trade buy` or `trade sell`.
- On-chain actions, such as deposit, withdraw, margin changes, and vault deposits or withdrawals, require SUI gas and return transaction digests.

---

## Six Safety Rules

1. **Never expose your private key or mnemonic.** Only enter it through `diptrade-cli setup import`, which uses hidden terminal input.
2. **Start small.** Use a small deposit and a small first trade until you understand the full workflow.
3. **Read every command before pressing Enter.** Check the symbol, side, margin, leverage, quantity, take profit, and stop loss.
4. **Respect leverage.** 10x leverage can multiply profits, but it also multiplies losses. A 10% move against a 10x position can wipe out the margin.
5. **Use stop losses.** A trade without a stop loss can lose more than expected during fast markets.
6. **Back up `~/.config/diptrade/env`** (or the legacy `~/.config/dipcoin/env` if you still use it). This file controls access to your wallet. Keep it private and store a secure backup.

---

## Where to Go Next

- Full CLI reference: [SKILL.md](https://raw.githubusercontent.com/dipcoinlab/diptrade-cli/main/SKILL.md)
- DipTrade website: <https://www.diptrade.com/>
- Vibe trading guide: [how-to-vibe-trading-on-diptrade.md](how-to-vibe-trading-on-diptrade.md)

Once you can install the CLI, fund the DEX, open a small position, close it, and review history, you know the complete basic trading loop.
