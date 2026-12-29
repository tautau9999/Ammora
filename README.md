# GIWA PUMP

Token launchpad for GIWA Sepolia (91342). **Not yet compiled or run against SDK 0.4.4.** The code follows Ammora's published 0.4.3 examples.

## Set up (Node 24)
    npm install            # pins @ammora-protocol/sdk 0.4.4
    cp .env.example .env.local
    npm run build          # fix any type errors before using a wallet
    npm run dev

## Operator: approve a Config
A Config fixes the fee, curve and graduation rules. Put reviewed IDs in `VITE_CONFIG_IDS`, then restart.

To register your own 1.5% Config, follow https://docs.ammora.org/guides/launchpad (author the JSON with cliffFeeBps 150, preview, then create with the review hash). Run the graduation reserve checklist first: https://docs.ammora.org/ai/launchpad-graduation-safety.md

## What "1.5% fee" means
The app matches `cliffFeeBps = 150`, the Config's starting trading fee. It is not all yours: the protocol takes a share and the rest is split between Creator and Partner. Check the fee schedule and split before approving.

## Testnet walkthrough
1. Get test ETH from https://faucet.giwa.io and connect your wallet.
2. Choose a fee preset, enter the token details, Preview launch, then Confirm and sign.
3. Wait for 13 confirmations. Enter an amount, Preview ETH → WETH, confirm.
4. Preview buy. Confirm the approval, then preview buy again and confirm the trade.
5. Preview sell the same way.
6. Check graduation. After the final buy shows Ready to migrate, Preview migration and confirm.
7. Once Graduated, note the pool address. This app does not trade on the pool.

## Limits
- Verifies the core V4 contracts, not the full runtime-pin check in Ammora's examples.
- Quotes use a confirmed (13-block) snapshot, so prices can move; minimum output protects the trade.
- Testnet only, unaudited.
