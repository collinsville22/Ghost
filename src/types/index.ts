export interface Token {
  symbol: string;
  name: string;
  decimals: number;
  mintAddress: string;
  iconUrl: string;
  minDeposit: number;
  minWithdraw: number;
  depositFeeRate: number;
  withdrawFeeRate: number;
  rentFee: number;
}

export interface PrivateBalance {
  token: Token;
  balance: number;
  baseUnits: number;
  usdValue: number;
}

export interface TransactionResult {
  success: boolean;
  signature?: string;
  error?: string;
  amount?: number;
  fee?: number;
}

export interface DepositParams {
  token: Token;
  amount: number;
}

export interface WithdrawParams {
  token: Token;
  amount: number;
  recipientAddress?: string;
}

export interface GhostConfig {
  withdrawFeeRate: number;
  depositFeeRate: number;
  rentFees: Record<string, number>;
  minWithdraw: Record<string, number>;
  tokenPrices: Record<string, number>;
}

export type TransactionStatus = 'idle' | 'preparing' | 'signing' | 'confirming' | 'success' | 'error';

export interface TransactionState {
  status: TransactionStatus;
  message: string;
  signature?: string;
  error?: string;
}
