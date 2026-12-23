# How to Vibe Trading on DipTrade

**Vibe trading** means you do not need to click through charts, memorize CLI commands, or manage every step by hand. You describe what you want in plain English, such as "buy BTC", "show my position", or "close the trade", and your AI agent uses `diptrade-cli` to help you.

This guide walks you through the setup. It usually takes about 5 minutes.

---

## What You Need

- An **AI coding agent** installed on your computer. Any agent that can run local commands should work. We recommend one of these:
  - **OpenAI Codex**
  - **Anthropic Claude Code**
  - **OpenClaw**
- **Node.js** with npm, plus the `curl` command. Node.js 24 is recommended (satisfies all dependency engine requirements); the CLI also runs on Node.js 20.19+ (within 20.x) and Node.js 22.12+. On Node 20/22, npm may print harmless `EBADENGINE` warnings during install. Your agent needs these tools to install and run `diptrade-cli`, and can help you check them.
- A small amount of **SUI** in your wallet for on-chain gas fees. Around 1 SUI is usually enough to get started.
- Some **USDC** to trade with. Your SUI and USDC must both be on the **Sui network**.

---

## Step 1 - Ask Your AI Agent to Load the DipTrade Skill

Open your AI agent (`codex`, `claude`, OpenClaw, or whichever tool you prefer).

Paste this message into the chat:

```text
Please install and follow this DipTrade trading skill to help me trade:
https://raw.githubusercontent.com/dipcoinlab/diptrade-cli/main/SKILL.md

Before every trade, deposit, withdrawal, or other action that moves funds or changes an
order or position, show me the full details and wait for my approval.
```

Keep the last sentence. `diptrade-cli` has no confirmation prompt for these actions, so your agent needs to stop and ask you.

Your AI agent will:

1. Fetch and read the DipTrade skill.
2. Install `diptrade-cli`.
3. Walk you through the next steps.

You do not need to memorize any commands. Follow the agent's prompts, review each action carefully, and approve it only when it looks correct.

---

## Step 2 - Set Up Your Wallet

Your AI agent will ask which wallet setup you want to use.

### Option A - Import an existing Sui wallet

If you already have a Sui wallet, the agent will ask you to run a setup command in your **own terminal**, not in the chat. The command opens a hidden prompt where you can paste your private key (`suiprivkey1...`) or mnemonic. Your secret is not shown in the terminal and should never be pasted into the AI chat.

### Option B - Generate a new Sui wallet

If you do not have a Sui wallet yet, ask your AI agent to generate one for you. The agent will create a new wallet, save it locally, and show you a Sui address that you can fund. Back up the file below before you send funds to it.

> Your private key or mnemonic is stored in `~/.config/diptrade/env` (or the legacy `~/.config/dipcoin/env` if you still use it). If you lose this file and do not have a backup, you can permanently lose access to your funds. Back it up somewhere safe and never share it.
>
> If you already have a wallet configured, running setup again can replace that file, and no backup is kept. Do not let the agent answer an overwrite question for you until you have your own backup.

You may also be asked about a referral code. It is optional, so you can skip it. If you accept one, your referrer may earn a share of your fees and cannot be changed later.

No matter which option you choose, make sure your Sui wallet has both:

- **SUI** for gas fees.
- **USDC** for trading collateral.

Then ask your agent:

> **You:** What's my balance?

The agent will check both your wallet balance and your DipTrade DEX balance.

---

## Step 3 - Fund the DipTrade DEX

After your wallet has USDC on Sui, you need to deposit some USDC into the DipTrade DEX before you can trade.

> **You:** Deposit 100 USDC into the DEX.

With the instruction from Step 1, the agent should show you the deposit details before submitting the transaction. Review the amount and wallet address, then confirm if everything looks right.

---

## Step 4 - Start Vibe Trading

Now you can trade by talking to your agent. Here are some example prompts you can use.

The screenshots show the result after each action. Your agent should ask for your approval first. The prices are examples from when the screenshots were taken, so choose your own stop loss based on the current price.

### Check the market

> **You:** What's BTC trading at right now?

### Open a position

> **You:** Long BTC with 50 USDC margin at 10x leverage, stop loss 72000.

![Opening a BTC long position](5.png)

### Check your open positions

> **You:** Show me my open positions.

![Viewing open positions](6.png)

### Manage risk

> **You:** Add 20 USDC of margin to my BTC position.

![Adding margin to a BTC position](7.png)

> **You:** Move my stop loss up to 73000.

![Moving a stop loss](8.png)

As in the screenshot, make sure the agent confirms that the old stop loss was cancelled and only the new one is active.

### Close a position

> **You:** Close my BTC position.

![Closing a BTC position](9.png)

> **You:** How much did I make on this trade?

![Reviewing trade profit and loss](10.png)

That is the core workflow: ask your AI agent, review the action, confirm it, and let the agent submit the trade.

---

## Other Things You Can Ask

- *"Compare the public vaults and explain their risks."*
- *"Deposit 200 USDC into vault X."*
- *"Cancel all my open orders on ETH."*
- *"Withdraw 500 USDC from the DEX back to my wallet."*
- *"What's my profit and loss this week?"*

Vaults work like managed trading pools: you deposit USDC, and a vault manager trades on behalf of the vault. You can lose money, and past returns do not guarantee future ones. Withdrawals are locked for a period after your most recent deposit (24 hours by default), and the request must then be filled before the USDC returns to your DEX balance.

---

## Six Safety Rules

1. **Never paste your private key or mnemonic into the chat.** The setup flow uses a hidden terminal prompt. If an AI agent asks you to paste secrets into chat, refuse.
2. **Always review trade details before confirming.** AI agents can misunderstand your intent. Check the symbol, side, margin, leverage, order type, stop loss, and take profit.
3. **Start small.** Try a small trade first so you understand the workflow before committing meaningful funds.
4. **Respect leverage.** 10x leverage can multiply profits, but it also multiplies losses. A 10% move against a 10x position can wipe out the margin.
5. **Use a stop loss.** Add instructions like *"with a stop loss at X"* when opening a position.
6. **Back up `~/.config/diptrade/env`** (or the legacy `~/.config/dipcoin/env` if you still use it). This file controls access to your wallet. Keep it private and store a backup securely.

---

## Where to Go Next

- Full skill reference: [SKILL.md](https://raw.githubusercontent.com/dipcoinlab/diptrade-cli/main/SKILL.md)
- DipTrade website: <https://www.diptrade.com/>
- Command-by-command guide: [how-to-trade-with-diptrade-cli.md](how-to-trade-with-diptrade-cli.md)
- Vault discovery prompt: *"List the vaults open for deposits, with their TVL, age, and profit share."*

Vibe trading is simple, but it still uses real funds. Trade carefully and confirm every action before it is submitted.
