import { Keypair } from '@solana/web3.js';

export type LendToken = 'USDS' | 'JupUSD' | 'USDC' | 'USDT' | 'SOL' | 'EURC';

export interface TokenConfig {
  symbol: LendToken;
  name: string;
  mint: string;
  jlMint: string;
  decimals: number;
  apy: number;
  icon: string;
  requiresSwap: boolean;
  swapFrom?: 'SOL' | 'USDC';
  requiresWrapping: boolean;
  tested: boolean;
  minAmount: number;
}

export type LendPositionStatus =
  | 'pending'
  | 'withdrawing'
  | 'swapping'
  | 'depositing'
  | 'deposited'
  | 'withdrawing_position'
  | 'completed'
  | 'failed'
  | 'recovery_needed';

export interface LendPosition {
  id: string;
  nonce: string;
  token: LendToken;
  assetMint: string;
  jlTokenMint: string;
  action: 'deposit' | 'withdraw';
  status: LendPositionStatus;
  inputAmount: number;
  sharesReceived?: number;
  sharesWithdrawn?: number;
  outputAmount?: number;
  ephemeralPubkey: string;
  apy: number;
  txSignatures: {
    withdraw?: string;
    swap?: string;
    wrapSol?: string;
    deposit?: string;
    withdrawLend?: string;
    reshield?: string;
    reshieldSol?: string;
  };
  fees: {
    privacyCashFee: number;
    estimatedTxFee: number;
    totalFee: number;
  };
  createdAt: number;
  updatedAt: number;
  depositedAt?: number;
  completedAt?: number;
  error?: string;
}

export interface DepositParams {
  token: LendToken;
  amount: number;
  slippageBps?: number;
}

export interface WithdrawParams {
  positionId: string;
  amount: number;
  withdrawAll?: boolean;
}

export type ProgressCallback = (
  status: LendPositionStatus,
  message: string,
  progress: number,
  txSignature?: string
) => void;

export interface GhostClientInterface {
  initialize(): Promise<void>;
  getBalance(): Promise<number>;
  getBalanceSPL(mint: string): Promise<number>;
  withdrawSPLRaw(mint: string, amount: number, recipient: string): Promise<string>;
  withdrawLamports(amount: number, recipient: string): Promise<string>;
  depositFromKeypair(
    keypair: Keypair,
    amountLamports: number,
    onProgress?: (status: { phase: string; message: string }) => void
  ): Promise<string>;
  depositSPLFromKeypair(
    keypair: Keypair,
    mintAddress: string,
    amountBaseUnits: number,
    onProgress?: (status: { phase: string; message: string }) => void
  ): Promise<string>;
}

export interface JupiterLendDepositResponse {
  transaction: string;
}

export interface JupiterLendWithdrawResponse {
  transaction: string;
}

export interface JupiterLendToken {
  id: string;
  token: string;
  symbol: string;
  name: string;
  decimals: number;
  underlyingAsset: string;
  jlTokenToUnderlyingRatio: string;
  underlyingToJlTokenRatio: string;
  rewardsRate: string;
  supplyRate: string;
  totalRate: string;
  totalAssets: string;
  totalSupply: string;
  price: number;
}

export interface JupiterLendPosition {
  token: JupiterLendToken;
  owner: string;
  shares: string;
  underlyingAssets: string;
  underlyingBalance: string;
  tokenAllowance: string;
}
