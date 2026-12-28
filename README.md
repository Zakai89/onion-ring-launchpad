# ONION RING — Token Launchpad (GIWA Sepolia)

A testnet token launchpad built on the Ammora TypeScript SDK, pinned exactly:

```bash
npm install --save-exact @ammora-protocol/sdk@0.4.4
```

Chain: **GIWA Sepolia (91342)** · Deployment: the SDK's pinned
`giwaSepoliaAutoRouteDeployment` catalog (V4 launch). Docs followed:
https://docs.ammora.org/#launchpad-builder (note: the docs pages still say
SDK 0.4.3; this project uses the requested exact 0.4.4 and verifies its
exports/catalog at runtime).

Project preferences: `{"name":"ONION RING","preferredOwnerFeePercent":1.5}`

## Local setup

Requirements: Node 24, a browser wallet (MetaMask) with GIWA Sepolia test ETH
(faucet: https://faucet.giwa.io).

```bash
cd onion-ring-launchpad
npm ci            # or: npm install
cp .env.example .env   # optional; set VITE_AMMORA_CONFIG_ID after registering
npm run verify:deployment   # read-only: catalog, template Config, fee presets
npm run dev       # http://localhost:5173
npm run build     # typecheck + production build into dist/
```

## How fees work here (read this)

- The operator registers **their own** launch Config. The app clones the
  economics of on-chain template Config #21 (6.5 WETH graduation target,
  concentrated-liquidity migration) but replaces every recipient
  (partner / leftover / LP partner) with the connected operator wallet.
  No example Config is silently adopted, and the template owner earns
  nothing from your Config.
- Owner fee is chosen only from supported presets — **0.5%, 1%, 1.25%,
  1.5%, 2.5%** (cliff fee bps). Each preset was validated with the SDK's
  `assertAmmoraV4Config` plus a `planCreateAmmoraV4Config` simulation
  against GIWA Sepolia (`npm run verify:deployment` re-checks this).
  The preferred **1.5% is supported** and preselected; if a future
  preferred fee is not in the preset list, the UI says so and the operator
  picks a supported preset. There is no free-form fee input.
- Creator share of the non-protocol fee comes from the template (70%);
  the preview shows the full protocol / creator / partner split for a
  sample 1 WETH trade before any signature.

## Testnet walkthrough

1. **Connect wallet** (top right). If prompted, switch/add GIWA Sepolia
   (91342). Fund the wallet with test ETH for gas; curve buys spend **WETH**
   (`0x4200000000000000000000000000000000000006`), so wrap some ETH first.
2. **Operator panel:** confirm the owner-fee preset (1.5% preselected),
   press **Preview Config registration**, review the plan (recipients, fee
   split, graduation target, simulated Config ID), tick the confirmation
   box, then **Sign & send**. The confirmed Config ID is read from the
   receipt and selected automatically; save it as `VITE_AMMORA_CONFIG_ID`
   in `.env` for future sessions. (Or load an existing Config ID instead.)
3. **Creator panel:** set token name/symbol/metadata URI, **Preview token
   creation**, review supply/decimals/fees/native value, confirm, sign.
   Token + curve addresses are parsed from the receipt.
4. **Trade panel:** the curve address is filled in after creation (or paste
   any V4 curve). Load state, choose Buy/Sell + amount + slippage, press
   **Quote & preview**. You see expected output, minimum after slippage,
   the curve fee, fill classification (full / graduation-boundary /
   terminal-dust is rejected), and whether an exact-amount approval
   signature is needed first. Confirm, then sign each transaction.
5. **Graduation panel:** progress is quote reserve vs the Config's WETH
   target. At target the curve is only *ReadyToMigrate*; press
   **Preview migration**, confirm, sign the separate migration
   transaction, then reload to read the canonical pool. Only then is the
   token graduated.

Every transaction stays in **preview** until the operator/user explicitly
ticks the confirmation box and presses Sign & send. Approvals are
exact-amount only, never unlimited. Receipts are reconciled before the UI
claims success; a submitted hash alone is never shown as completion.

## Scope / honesty notes

- Testnet only. No mainnet deployment is configured or implied.
- Verified locally: `npm run build` (typecheck + Vite build) and
  `npm run verify:deployment` (live read-only checks + fee-preset
  simulations). No on-chain transaction was sent while building this —
  Config registration, token creation, trades and migration happen only
  when you sign them in the app.
- WalletConnect QR / mobile deep-link is not configured; use an injected
  wallet (MetaMask extension or in-wallet browser).
