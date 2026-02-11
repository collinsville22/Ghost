import { Keypair } from '@solana/web3.js';

export type LSTToken = 'jitoSOL' | 'mSOL' | 'bSOL' | 'jupSOL' | 'INF';

export interface LSTConfig {
  symbol: LSTToken;
  name: string;
  mint: string;
  decimals: number;
  icon: string;
  description: string;
  website: string;
  features: string[];
}

export interface SanctumLSTData {
  symbol: string;
  mint: string;
  name: string;
  logo_uri: string;
  decimals: number;
  token_program: string;
  pool?: {
    program: string;
    pool: string;
    validator_list: string;
  };
  sol_value: number;
  apy: number;
  tvl: number;
}

export interface StakePosition {
  id: string;
  nonce: string;
  lstToken: LSTToken;
  lstMint: string;
  solAmount: number;
  lstAmount: number;
  lstValue: number;
  apy: number;
  ephemeralPubkey: string;
  status: StakePositionStatus;
  createdAt: number;
  updatedAt: number;
  completedAt?: number;
  error?: string;
  txSignatures: {
    withdraw?: string;
    stake?: string;
    unstake?: string;
    reshield?: string;
  };
}

export type StakePositionStatus =
  | 'pending'
  | 'withdrawing'
  | 'staking'
  | 'staked'
  | 'unstaking'
  | 'reshielding'
  | 'completed'
  | 'failed'
  | 'recovery_needed';

export interface StakeParams {
  lstToken: LSTToken;
  amount: number;
  slippageBps?: number;
}

export interface UnstakeParams {
  positionId: string;
  amount?: number;
  unstakeAll?: boolean;
  slippageBps?: number;
}

export type StakeProgressCallback = (
  status: StakePositionStatus,
  message: string,
  progress: number,
  txSignature?: string
) => void;

export interface GhostClientInterface {
  initialize: () => Promise<void>;
  getBalance: () => Promise<number>;
  withdrawLamports: (amount: number, recipient: string) => Promise<string>;
  depositFromKeypair: (
    keypair: Keypair,
    lamports: number,
    onStatus?: (status: { phase: string; message: string }) => void
  ) => Promise<string>;
}

export interface SanctumLSTsResponse {
  [mint: string]: SanctumLSTData;
}

export interface StakeQuote {
  inputMint: string;
  outputMint: string;
  inputAmount: number;
  outputAmount: number;
  exchangeRate: number;
  priceImpact: number;
  fee: number;
}
