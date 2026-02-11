<p align="center">
  <img src="public/ghost-logo.jpg" alt="Ghost" width="120" height="120" style="border-radius: 16px;" />
</p>

<h1 align="center">Ghost</h1>

<p align="center">
  <strong>Privacy Layer for Solana DeFi</strong>
</p>

<p align="center">
  Zero-knowledge proof transactions across deposits, swaps, staking, lending, prediction markets, and cross-chain payments — all shielded.
</p>

<p align="center">
  <a href="#architecture">Architecture</a> &middot;
  <a href="#features">Features</a> &middot;
  <a href="#getting-started">Getting Started</a> &middot;
  <a href="#project-structure">Project Structure</a> &middot;
  <a href="#api-reference">API Reference</a>
</p>

---

## Demo

<p align="center">
  <a href="https://youtu.be/XT_Aa-KDeDU?si=VB8xCa_4IxKpgBfw">
    <img src="https://img.youtube.com/vi/XT_Aa-KDeDU/maxresdefault.jpg" alt="Ghost Demo Video" width="720" />
  </a>
</p>

<p align="center"><em>Click the thumbnail to watch the full walkthrough</em></p>

---

## Architecture

Ghost is a Next.js 16 application that wraps the [Privacy Cash](https://privacycash.org) zero-knowledge proof protocol into a full-featured DeFi privacy layer on Solana. Every user operation follows a consistent **Ephemeral Wallet Pattern** that breaks the on-chain link between the user's main wallet and DeFi interactions.

### System Overview

```
┌──────────────────────────────────────────────────────────────────────┐
│                          CLIENT (Browser)                            │
│                                                                      │
│  ┌─────────────┐  ┌──────────────┐  ┌──────────────┐  ┌──────────┐ │
│  │  Dashboard   │  │   Swap Page  │  │  Stake Page  │  │ Earn Page│ │
│  │  (Deposit/   │  │  (Private    │  │  (Private    │  │ (Private │ │
│  │   Withdraw)  │  │   Swap)      │  │   Stake)     │  │  Lend)   │ │
│  └──────┬───────┘  └──────┬───────┘  └──────┬───────┘  └────┬─────┘ │
│         │                 │                 │                │       │
│  ┌──────┴─────────────────┴─────────────────┴────────────────┴─────┐ │
│  │                      GhostClient (SDK Bridge)                   │ │
│  │  - iframe-based SDK communication (sdk-worker.html)             │ │
│  │  - ZK proof generation (Groth16 via snarkjs + WASM)             │ │
│  │  - Wallet signature-based encryption key derivation             │ │
│  └──────────────────────────┬──────────────────────────────────────┘ │
│                             │                                        │
│  ┌──────────────────────────┴──────────────────────────────────────┐ │
│  │              Ephemeral Wallet Derivation Layer                   │ │
│  │  signMessage(context) → SHA-256 → Keypair.fromSeed(32 bytes)   │ │
│  └─────────────────────────────────────────────────────────────────┘ │
└──────────────────────────────┬───────────────────────────────────────┘
                               │
                    ┌──────────┴──────────┐
                    │  Next.js API Routes  │
                    │  (Server-Side Proxy) │
                    └──────────┬──────────┘
                               │
          ┌────────────────────┼────────────────────┐
          │                    │                    │
┌─────────┴────────┐ ┌────────┴────────┐ ┌────────┴────────┐
│  Solana RPC       │ │ Privacy Cash    │ │ Jupiter         │
│  (via /api/rpc)   │ │ Relayer         │ │ Aggregator      │
│                   │ │ (ZK Verify +    │ │ (Swap/Lend/     │
│                   │ │  UTXO Mgmt)     │ │  Predict APIs)  │
└───────────────────┘ └─────────────────┘ └─────────────────┘
```

### Ephemeral Wallet Pattern

Every privacy-preserving DeFi operation (swap, stake, lend, predict) follows this pattern:

```
1. DERIVE      User signs a context-specific message with their wallet
                → SHA-256 hash of signature → deterministic Keypair
                → Ephemeral wallet is unique per operation type + parameters

2. WITHDRAW    ZK proof withdraws funds from the privacy pool
                → Funds arrive at the ephemeral wallet address
                → On-chain: indistinguishable from any other withdrawal

3. EXECUTE     Ephemeral wallet performs the DeFi operation
                → Swap via Jupiter, Stake via Sanctum, Lend via Jupiter Lend
                → No link to the user's main wallet

4. RESHIELD    Results are deposited back into the privacy pool
                → ZK proof shields the output tokens
                → Ephemeral wallet is abandoned (deterministic = recoverable)
```

### Privacy Model

| Component | Privacy Guarantee |
|---|---|
| **UTXO Pool** | Funds are stored as encrypted UTXOs in a shared Merkle tree on Solana (Light Protocol compressed accounts) |
| **ZK Proofs** | Groth16 proofs (snarkjs) verify withdrawal validity without revealing sender, amount, or UTXO links |
| **Nullifiers** | Each UTXO can only be spent once; nullifiers prevent double-spending without revealing which UTXO was consumed |
| **Encryption** | UTXO data is encrypted using a key derived from the wallet's signature — only the owner can decrypt and view balances |
| **Ephemeral Wallets** | DeFi operations use one-time deterministic wallets — no persistent on-chain identity |
| **RPC Proxy** | All Solana RPC calls route through `/api/rpc` server-side — client IP never touches the RPC node directly |

### ZK Circuit Pipeline

```
┌────────────────────────────────────────────────────────┐
│                   Browser (Client-Side)                 │
│                                                        │
│  1. Load WASM hasher (Light Protocol)                  │
│     └─ hasher_wasm_simd_bg.wasm                        │
│     └─ light_wasm_hasher_bg.wasm                       │
│                                                        │
│  2. Load ZK circuit artifacts                          │
│     └─ transaction2.wasm  (witness generator)          │
│     └─ transaction2.zkey  (proving key, Groth16)       │
│                                                        │
│  3. SDK Worker (sdk-worker.html + ghost-sdk.iife.js)   │
│     └─ iframe sandbox for proof generation             │
│     └─ postMessage API for cross-origin isolation      │
│                                                        │
│  4. Proof Generation Flow:                             │
│     ├─ Fetch encrypted UTXOs from Solana               │
│     ├─ Decrypt with wallet-derived key                 │
│     ├─ Select UTXOs for spending                       │
│     ├─ Compute Merkle path witnesses                   │
│     ├─ Generate Groth16 proof (~2s)                    │
│     └─ Submit to Privacy Cash relayer for verification │
└────────────────────────────────────────────────────────┘
```

---

## Features

### 1. Shielded Dashboard (Deposit & Withdraw)

**Path:** `/dashboard`
**Files:** `src/app/dashboard/page.tsx`, `src/lib/ghost-client.ts`

The core interface for moving funds in and out of the privacy pool.

**Deposit Flow:**
1. User selects a token (SOL, USDC, USDT, ZEC, ORE, STORE) and amount
2. `GhostClient.deposit()` sends a request to the SDK iframe
3. SDK generates a ZK proof that commits the deposit to the UTXO Merkle tree
4. User signs the deposit transaction with their wallet
5. Transaction is submitted to Solana; funds enter the privacy pool

**Withdraw Flow:**
1. User specifies amount and recipient (own wallet or external address)
2. `GhostClient.withdraw()` generates a ZK proof proving ownership of sufficient UTXOs
3. Privacy Cash relayer verifies the proof and releases funds to the recipient
4. Nullifiers are published to prevent double-spending
5. Blockhash expiry errors trigger automatic retry (up to 3 attempts)

**Supported Tokens:**

| Token | Decimals | Min Deposit | Min Withdraw | Withdraw Fee |
|-------|----------|-------------|--------------|-------------|
| SOL | 9 | 0.01 | 0.01 | 0.35% + 0.006 rent |
| USDC | 6 | 2.00 | 2.00 | 0.35% + 0.78 rent |
| USDT | 6 | 2.00 | 2.00 | 0.35% + 0.78 rent |
| ZEC | 8 | 0.01 | 0.01 | 0.35% + 0.0022 rent |
| ORE | 11 | 0.02 | 0.02 | 0.35% + 0.0078 rent |
| STORE | 11 | 0.02 | 0.02 | 0.35% + 0.0077 rent |

### 2. Private Swap

**Path:** `/swap`
**Files:** `src/app/swap/page.tsx`, `src/lib/private-swap.ts`

Token swaps routed through Jupiter aggregator with full privacy.

**Flow:**
1. User selects input/output tokens and amount
2. Quote is fetched from Jupiter Lite API with dynamic slippage
3. SOL is withdrawn from the privacy pool to an ephemeral wallet
4. Ephemeral wallet executes the swap via Jupiter
5. Wrapped SOL accounts are cleaned up (closed)
6. Output tokens are reshielded back into the privacy pool (3 retry attempts, 5s delay)
7. Leftover SOL is swept back to the privacy pool

**Key Implementation Details:**
- Fees are fetched dynamically from the Privacy Cash API (`/config` endpoint) with local caching
- `calculateGrossAmountForNet()` computes the exact withdrawal amount needed to receive a target net amount after fees
- Balance polling with 10% tolerance and 2-minute timeout (`waitForBalance`)
- 4 recovery options for interrupted operations: retry swap, reshield input token, reshield output token, withdraw to wallet
- Jupiter retry with fresh quote on swap failure

### 3. Private Stake

**Path:** `/stake`
**Files:** `src/app/stake/page.tsx`, `src/lib/private-stake.ts`

Liquid staking through Sanctum (jitoSOL, mSOL, bSOL, jupSOL, INF) with privacy.

**Stake Flow:**
1. SOL is withdrawn from the privacy pool to an ephemeral wallet
2. Ephemeral wallet stakes SOL through Sanctum via Jupiter swap (SOL → LST)
3. LST tokens are reshielded back into the privacy pool

**Unstake Flow:**
1. LST tokens are withdrawn from the privacy pool to the ephemeral wallet
2. Ephemeral wallet unstakes through Sanctum via Jupiter swap (LST → SOL)
3. SOL is reshielded back into the privacy pool
4. Wrapped SOL accounts are cleaned up

**Available LSTs:**

| Token | Provider | Key Features |
|-------|----------|-------------|
| jitoSOL | Jito | MEV rewards, highest APY |
| mSOL | Marinade | Largest validator set |
| bSOL | BlazeStake | Community governance |
| jupSOL | Jupiter | Jupiter ecosystem integration |
| INF | Sanctum | Multi-LST basket |

**Resilience Features:**
- RPC proxy for all Solana interactions (no direct `Connection` usage)
- Reshield retries (3 attempts, 5s delay between attempts)
- Transaction confirmation polling with configurable timeout
- Automatic leftover fund detection and recovery
- Position persistence in localStorage with full state machine

### 4. Private Earn (Lending)

**Path:** `/earn`
**Files:** `src/app/earn/page.tsx`, `src/lib/private-lend.ts`

Privacy-preserving lending through Jupiter Lend vaults.

**Deposit Flow:**
1. Calculate required withdrawal including Privacy Cash fees using `calculateGrossAmountForNet()`
2. Withdraw funds from privacy pool to ephemeral wallet
3. If the target token requires a swap (e.g., SOL → USDS), execute via Jupiter
4. If the token requires wrapping (e.g., SOL → wSOL), wrap it
5. Deposit into Jupiter Lend vault; receive jlTokens (shares)
6. Reshield jlTokens back into the privacy pool

**Withdraw Flow:**
1. Withdraw jlTokens from privacy pool to ephemeral wallet
2. Ensure ephemeral wallet has sufficient SOL for transaction fees (skip top-up if >= 0.01 SOL)
3. Redeem jlTokens from Jupiter Lend vault
4. If output requires a swap back (e.g., USDS → SOL), execute via Jupiter
5. Reshield output tokens back into the privacy pool

**Lend Tokens:** USDS, JupUSD, USDC, USDT, SOL, EURC

### 5. Private Prediction Markets

**Path:** `/markets`, `/markets/[eventId]`
**Files:** `src/app/markets/page.tsx`, `src/app/markets/[eventId]/page.tsx`, `src/lib/private-predict.ts`, `src/lib/jupiter-predict.ts`

Privacy-preserving prediction market trading through Jupiter's prediction market protocol.

**Trading Flow:**
1. Browse events and markets with real-time pricing, orderbook depth, and recent trades
2. Select a market position (Yes/No) and specify USD amount
3. USDC is withdrawn from the privacy pool to an ephemeral wallet
4. Ephemeral wallet submits a limit order to the Jupiter prediction market
5. Order is polled for fill status (2s intervals, up to 60 attempts)
6. Any remaining USDC is reshielded back into the privacy pool

**Market Page Features:**
- Event browsing with category filters (Crypto, Sports, Politics, Culture, etc.)
- Real-time orderbook visualization with bid/ask depth
- Recent trades feed
- Position management with claim functionality for resolved markets
- Trade history tracking
- Clear All button for pending orders

### 6. Private Pay (Send & Receive)

**Path:** `/pay`, `/pay/request`, `/receive`
**Files:** `src/app/pay/page.tsx`, `src/app/pay/request/page.tsx`, `src/app/receive/page.tsx`, `src/lib/private-receive.ts`

**Send (Solana):**
Withdraw from the privacy pool directly to any Solana address. The recipient sees funds from the Privacy Cash relayer, not from the sender.

**Send (Cross-Chain):**
Cross-chain transfers powered by NEAR Intents (Defuse Protocol):
1. Withdraw from the privacy pool to an ephemeral wallet
2. Get a quote from the Defuse 1-click API
3. Transfer SOL/USDC/USDT to the Defuse deposit address
4. Defuse routes the cross-chain swap
5. Recipient receives funds on the destination chain (Ethereum, Arbitrum, Base, Bitcoin, etc.)

**Supported Destination Chains:** Ethereum, Arbitrum, Base, Optimism, Polygon, BNB Chain, Avalanche, Bitcoin, NEAR, Sui, TON, TRON, Dogecoin, XRP, Zcash, Stellar, Cardano, Aptos, Litecoin, Bitcoin Cash, and more.

**Receive:**
- Generate deterministic receive wallets derived from wallet signature
- Share the receive wallet address publicly
- Monitor incoming deposits
- One-click reshield of received funds back into the privacy pool

---

## Technology Stack

| Layer | Technology |
|-------|-----------|
| **Framework** | Next.js 16 (App Router, Server Components) |
| **Language** | TypeScript (strict mode) |
| **Styling** | Tailwind CSS v4 |
| **State Management** | Zustand (persisted store) |
| **Wallet** | Solana Wallet Adapter (Phantom, Solflare, etc.) |
| **ZK Proofs** | Groth16 (snarkjs) + WASM witness generation |
| **Privacy Protocol** | Privacy Cash (Light Protocol compressed accounts) |
| **DEX Aggregator** | Jupiter (Lite API) |
| **Liquid Staking** | Sanctum (via Jupiter routing) |
| **Lending** | Jupiter Lend |
| **Prediction Markets** | Jupiter Prediction Markets |
| **Cross-Chain** | NEAR Intents / Defuse Protocol |
| **Animations** | Framer Motion |
| **Charts** | Recharts |

---

## Getting Started

### Prerequisites

- Node.js 18+
- npm, yarn, or pnpm
- A Solana wallet (Phantom recommended)

### Environment Variables

Create a `.env.local` file in the project root:

```env
NEXT_PUBLIC_SOLANA_RPC_URL=https://your-rpc-endpoint.com
RELAYER_API_URL=https://api3.privacycash.org
```

If no RPC URL is provided, the app defaults to `https://api.mainnet-beta.solana.com`.

### Installation

```bash
git clone https://github.com/collinsville22/Ghost.git
cd Ghost
npm install
```

The `postinstall` script automatically copies required WASM hasher files to the correct location.

### Development

```bash
npm run dev
```

Open [http://localhost:3000](http://localhost:3000) in your browser.

### Production Build

```bash
npm run build
npm start
```

### Deployment

Deploy to Vercel with zero configuration:

```bash
npx vercel
```

The `next.config.ts` includes WASM support, server-external packages for the privacy SDK, and image optimization for token icons.

---

## Project Structure

```
ghost/
├── public/
│   ├── ghost-logo.jpg              # Application logo
│   ├── sdk-worker.html             # SDK iframe worker for ZK proof generation
│   ├── ghost-sdk.iife.js           # Bundled Privacy Cash SDK (browser build)
│   ├── sdk-bundle.js               # SDK bundle entry
│   ├── snarkjs.min.js              # snarkjs library for Groth16 proofs
│   ├── recovery.html               # Standalone fund recovery page
│   ├── circuit2/
│   │   ├── transaction2.wasm       # ZK circuit witness generator
│   │   └── transaction2.zkey       # ZK proving key (Groth16)
│   └── wasm/
│       ├── hasher_wasm_simd_bg.wasm    # Light Protocol Poseidon hasher (SIMD)
│       ├── light_wasm_hasher_bg.wasm   # Light Protocol hasher (fallback)
│       ├── hasher.js                   # WASM loader
│       ├── transaction2.wasm           # Circuit copy for WASM loader
│       └── transaction2.zkey           # Proving key copy
│
├── src/
│   ├── app/
│   │   ├── layout.tsx               # Root layout with Providers wrapper
│   │   ├── page.tsx                 # Landing page (marketing)
│   │   ├── globals.css              # Global styles + Tailwind
│   │   │
│   │   ├── dashboard/
│   │   │   ├── layout.tsx           # Dashboard layout
│   │   │   └── page.tsx             # Deposit/Withdraw interface
│   │   │
│   │   ├── swap/
│   │   │   └── page.tsx             # Private swap interface
│   │   │
│   │   ├── stake/
│   │   │   └── page.tsx             # Private liquid staking
│   │   │
│   │   ├── earn/
│   │   │   └── page.tsx             # Private lending interface
│   │   │
│   │   ├── markets/
│   │   │   ├── page.tsx             # Prediction market browser
│   │   │   └── [eventId]/
│   │   │       └── page.tsx         # Market detail + trading
│   │   │
│   │   ├── pay/
│   │   │   ├── page.tsx             # Send (Solana + cross-chain)
│   │   │   └── request/
│   │   │       └── page.tsx         # Payment request generator
│   │   │
│   │   ├── receive/
│   │   │   └── page.tsx             # Receive wallet management
│   │   │
│   │   └── api/
│   │       ├── rpc/
│   │       │   └── route.ts         # Solana RPC proxy (all JSON-RPC methods)
│   │       ├── privacy/
│   │       │   └── [...path]/
│   │       │       └── route.ts     # Privacy Cash API proxy (GET + POST)
│   │       ├── balances/
│   │       │   └── route.ts         # Server-side balance fetch
│   │       ├── config/
│   │       │   └── route.ts         # App configuration endpoint
│   │       ├── deposit/
│   │       │   └── prepare/
│   │       │       └── route.ts     # Server-side deposit preparation
│   │       ├── withdraw/
│   │       │   └── route.ts         # Server-side withdrawal
│   │       ├── transaction/
│   │       │   └── route.ts         # Transaction submission
│   │       ├── jupiter/
│   │       │   ├── quote/
│   │       │   │   └── route.ts     # Jupiter quote proxy
│   │       │   └── swap/
│   │       │       └── route.ts     # Jupiter swap proxy
│   │       ├── jupiter-lend/
│   │       │   ├── deposit/
│   │       │   │   └── route.ts     # Jupiter Lend deposit proxy
│   │       │   └── withdraw/
│   │       │       └── route.ts     # Jupiter Lend withdraw proxy
│   │       ├── sanctum/
│   │       │   └── lsts/
│   │       │       └── route.ts     # Sanctum LST data proxy
│   │       └── predict/
│   │           ├── events/
│   │           │   ├── route.ts     # Events listing
│   │           │   └── [eventId]/
│   │           │       └── route.ts # Single event detail
│   │           ├── orderbook/
│   │           │   └── [marketId]/
│   │           │       └── route.ts # Orderbook data
│   │           ├── orders/
│   │           │   ├── route.ts     # Order creation + listing
│   │           │   └── status/
│   │           │       └── [orderId]/
│   │           │           └── route.ts  # Order status polling
│   │           ├── positions/
│   │           │   ├── route.ts     # Positions listing
│   │           │   └── [positionId]/
│   │           │       ├── route.ts         # Position detail
│   │           │       └── claim/
│   │           │           └── route.ts     # Claim resolved position
│   │           ├── trades/
│   │           │   └── route.ts     # Recent trades
│   │           └── trading-status/
│   │               └── route.ts     # Market trading status
│   │
│   ├── lib/
│   │   ├── ghost-client.ts          # Core SDK bridge (iframe messaging, ZK ops)
│   │   ├── intermediary-client.ts   # Alternative client (direct SDK, no iframe)
│   │   ├── private-swap.ts          # Private swap service (Jupiter integration)
│   │   ├── private-stake.ts         # Private staking service (Sanctum integration)
│   │   ├── private-lend.ts          # Private lending service (Jupiter Lend)
│   │   ├── private-predict.ts       # Private prediction market service
│   │   ├── private-receive.ts       # Receive wallet derivation + reshield
│   │   ├── jupiter-predict.ts       # Jupiter prediction market API client
│   │   ├── near-intents.ts          # Cross-chain via NEAR/Defuse Protocol
│   │   ├── privacy-service.ts       # Server-side privacy operations (balance, withdraw, deposit)
│   │   ├── tokens.ts                # Token registry + utility functions
│   │   ├── config.ts                # Server-side configuration
│   │   ├── api.ts                   # Client-side API helpers
│   │   ├── api-response.ts          # Standardized API response builder
│   │   ├── logger.ts                # Structured logging utility
│   │   ├── shared-storage.ts        # UTXO cache storage (server-side)
│   │   ├── utils.ts                 # Address validation, explorer URLs
│   │   └── validation.ts            # Input validation helpers
│   │
│   ├── store/
│   │   ├── useGhostStore.ts         # Global state (Zustand, persisted)
│   │   └── usePredictionStore.ts    # Prediction market state
│   │
│   ├── types/
│   │   ├── index.ts                 # Core types (Token, PrivateBalance, TransactionResult)
│   │   ├── lending.ts               # Lending types (LendPosition, TokenConfig)
│   │   ├── staking.ts               # Staking types (StakePosition, LSTConfig)
│   │   └── prediction.ts            # Prediction types (Event, Market, Order, Position)
│   │
│   └── components/
│       └── providers/
│           ├── Providers.tsx         # App provider composition
│           └── WalletProvider.tsx    # Solana wallet adapter setup
│
├── next.config.ts                   # WASM support, server externals, image config
├── package.json                     # Dependencies and scripts
├── tsconfig.json                    # TypeScript configuration
└── .gitignore                       # Git ignore rules
```

---

## API Reference

All API routes are server-side Next.js route handlers that proxy requests to external services, keeping API keys and RPC endpoints server-side.

### Core Proxies

| Route | Method | Description |
|-------|--------|-------------|
| `/api/rpc` | POST | Solana JSON-RPC proxy — forwards any valid JSON-RPC request to the configured RPC endpoint |
| `/api/privacy/[...path]` | GET, POST | Privacy Cash API proxy — forwards to `api3.privacycash.org` |

### Privacy Operations (Server-Side)

| Route | Method | Description |
|-------|--------|-------------|
| `/api/balances` | POST | Fetch private UTXO balances for a wallet |
| `/api/config` | GET | Return app configuration and fee schedule |
| `/api/deposit/prepare` | POST | Prepare an unsigned deposit transaction (ZK proof) |
| `/api/withdraw` | POST | Execute a privacy withdrawal with ZK proof |
| `/api/transaction` | POST | Submit a signed transaction to Solana |

### Jupiter Integration

| Route | Method | Description |
|-------|--------|-------------|
| `/api/jupiter/quote` | GET | Fetch swap quote from Jupiter Lite API |
| `/api/jupiter/swap` | POST | Execute swap transaction via Jupiter |
| `/api/jupiter-lend/deposit` | POST | Deposit into Jupiter Lend vault |
| `/api/jupiter-lend/withdraw` | POST | Withdraw from Jupiter Lend vault |
| `/api/sanctum/lsts` | GET | Fetch Sanctum LST data (APY, TVL, exchange rates) |

### Prediction Markets

| Route | Method | Description |
|-------|--------|-------------|
| `/api/predict/events` | GET | List prediction events with filters |
| `/api/predict/events/[eventId]` | GET | Get single event with markets |
| `/api/predict/orderbook/[marketId]` | GET | Get orderbook for a market |
| `/api/predict/orders` | POST | Create a new order |
| `/api/predict/orders/status/[orderId]` | GET | Poll order fill status |
| `/api/predict/positions` | GET | List user positions |
| `/api/predict/positions/[positionId]` | GET | Get position detail |
| `/api/predict/positions/[positionId]/claim` | POST | Claim resolved position payout |
| `/api/predict/trades` | GET | Recent trades feed |
| `/api/predict/trading-status` | GET | Check if trading is active |

---

## Service Architecture

### GhostClient (`src/lib/ghost-client.ts`)

The core bridge between the UI and the Privacy Cash SDK. Uses an iframe-based architecture for security isolation:

- **SDK Worker:** An invisible iframe (`sdk-worker.html`) loads the Privacy Cash SDK bundle
- **Message Protocol:** Parent window communicates via `postMessage` with request IDs for multiplexing
- **Initialization:** User signs a deterministic message ("Privacy Money account sign in") to derive an encryption key
- **Operations:** Deposit, withdraw, balance queries all go through the iframe with ZK proof generation happening inside the worker

### Ephemeral Wallet Services

Each service (`private-swap.ts`, `private-stake.ts`, `private-lend.ts`, `private-predict.ts`) follows the same pattern:

```typescript
// Derivation: deterministic from wallet signature
const message = `Ghost:${service}:${params}:${nonce}`;
const signature = await signMessage(encode(message));
const seed = SHA-256(signature).slice(0, 32);
const ephemeralKeypair = Keypair.fromSeed(seed);
```

**Shared patterns across all services:**
- Fee calculation via Privacy Cash API with caching and fallback defaults
- RPC proxy usage (no direct Solana Connection objects in client code)
- Reshield retry logic (3 attempts, 5s delay)
- Transaction confirmation polling
- Wrapped SOL account cleanup
- Position persistence in localStorage
- Recovery workflows for interrupted operations

### State Management

**Zustand Store (`useGhostStore`):**
- Selected token, private balances, loading states
- Transaction state machine (idle → preparing → signing → confirming → success/error)
- Balance visibility toggle (persisted to localStorage)

**localStorage Persistence:**
- `ghost_swap_operations` — Active swap operations
- `ghost_private_stake_positions` — Stake positions
- `ghost_private_lend_positions` — Lend positions
- `ghost_predict_*` — Prediction market orders
- `ghost_receive_wallets` — Receive wallet derivations
- `ghost-storage` — Zustand persisted state

---

## Security Model

1. **Client-Side ZK Proofs:** All proof generation happens in the browser. Private key material and UTXO data never leave the client.

2. **Iframe Isolation:** The SDK runs in a sandboxed iframe to prevent XSS attacks from accessing proof generation internals.

3. **Deterministic Wallets:** Ephemeral wallets are derived from wallet signatures, so they can always be recovered by re-signing the same message with the same nonce.

4. **Server-Side Proxy:** RPC endpoints and API keys are never exposed to the client. All external API calls route through Next.js API routes.

5. **No Persistent State Server-Side:** The server is stateless. All user data (positions, operations) is stored client-side in localStorage, encrypted where applicable.

---

## License

MIT
