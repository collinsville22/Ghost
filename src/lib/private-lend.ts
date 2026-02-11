import {
  Connection,
  Keypair,
  PublicKey,
  Transaction,
  SystemProgram,
  LAMPORTS_PER_SOL,
  ComputeBudgetProgram,
  VersionedTransaction,
} from '@solana/web3.js';
import {
  getAssociatedTokenAddress,
  createAssociatedTokenAccountInstruction,
  createSyncNativeInstruction,
  NATIVE_MINT,
} from '@solana/spl-token';
import type {
  LendToken,
  TokenConfig,
  LendPosition,
  LendPositionStatus,
  DepositParams,
  WithdrawParams,
  ProgressCallback,
  GhostClientInterface,
  JupiterLendDepositResponse,
  JupiterLendWithdrawResponse,
} from '@/types/lending';

import { SOL_MINT, USDC_MINT } from './tokens';

export type { LendToken, LendPosition, LendPositionStatus } from '@/types/lending';

const STORAGE_KEY = 'ghost_private_lend_positions';
const JUPITER_LEND_API = 'https://lite-api.jup.ag/lend/v1';
const PRIVACY_CASH_FEE_RATE = 0.0035;
const FEE_BUFFER_MULTIPLIER = 1.8;
const MIN_SOL_FOR_TX = 0.01;
const PRIVACY_CASH_API = 'https://api3.privacycash.org';
const TX_MAX_RETRIES = 3;
const TX_RETRY_DELAY_MS = 2000;
const TX_CONFIRM_TIMEOUT_MS = 60000;
const PRIORITY_FEE_MICROLAMPORTS = 100000;

interface PrivacyCashFeeConfig {
  withdraw_fee_rate: number;
  rent_fees: Record<string, number>;
}

interface GrossAmountResult {
  grossAmount: number;
  feeAmount: number;
  rentFee: number;
}

interface RpcResponse<T> {
  jsonrpc: string;
  id: number;
  result?: T;
  error?: { message: string; code?: number };
}

interface BlockhashResult {
  value: {
    blockhash: string;
    lastValidBlockHeight: number;
  };
}

interface SignatureStatusResult {
  value: Array<{
    err: unknown;
    confirmationStatus: string;
  } | null>;
}

interface TokenAccountsResult {
  value: Array<{
    account: {
      data: {
        parsed: {
          info: {
            tokenAmount: {
              uiAmountString: string;
            };
          };
        };
      };
    };
  }>;
}

interface BalanceResult {
  value: number;
}

interface AccountInfoResult {
  value: unknown;
}

let privacyCashFeeConfig: PrivacyCashFeeConfig | null = null;

async function getPrivacyCashFeeConfig(): Promise<PrivacyCashFeeConfig> {
  if (privacyCashFeeConfig) return privacyCashFeeConfig;

  try {
    const response = await fetch(`${PRIVACY_CASH_API}/config`);
    const config = await response.json();
    privacyCashFeeConfig = {
      withdraw_fee_rate: config.withdraw_fee_rate || 0.0035,
      rent_fees: config.rent_fees || { sol: 0.006, usdc: 0.6, usdt: 0.6 },
    };
    return privacyCashFeeConfig;
  } catch {
    privacyCashFeeConfig = {
      withdraw_fee_rate: 0.0035,
      rent_fees: { sol: 0.006, usdc: 0.6, usdt: 0.6 },
    };
    return privacyCashFeeConfig;
  }
}

async function calculateGrossAmountForNet(
  targetNetAmount: number,
  tokenSymbol: string
): Promise<GrossAmountResult> {
  const config = await getPrivacyCashFeeConfig();
  const tokenKey = tokenSymbol.toLowerCase();
  const rentFee = config.rent_fees[tokenKey] || 0;
  const feeRate = config.withdraw_fee_rate || 0.0035;
  const grossAmount = (targetNetAmount + rentFee) / (1 - feeRate);
  const feeAmount = grossAmount - targetNetAmount;
  return { grossAmount, feeAmount, rentFee };
}

export const LEND_TOKENS: Record<LendToken, TokenConfig> = {
  USDS: {
    symbol: 'USDS',
    name: 'USDS',
    mint: 'USDSwr9ApdHk5bvJKMjzff41FfuX8bSxdKcR81vTwcA',
    jlMint: 'j14XLJZSVMcUYpAfajdZRpnfHUpJieZHS4aPektLWvh',
    decimals: 6,
    apy: 6.19,
    icon: '/tokens/usds.png',
    requiresSwap: true,
    swapFrom: 'USDC',
    requiresWrapping: false,
    tested: true,
    minAmount: 0.1,
  },
  JupUSD: {
    symbol: 'JupUSD',
    name: 'Jupiter USD',
    mint: 'JuprjznTrTSp2UFa3ZBUFgwdAmtZCq4MQCwysN55USD',
    jlMint: '7GxATsNMnaC88vdwd2t3mwrFuQwwGvmYPrUQ4D6FotXk',
    decimals: 6,
    apy: 6.10,
    icon: '/tokens/jupusd.png',
    requiresSwap: true,
    swapFrom: 'SOL',
    requiresWrapping: false,
    tested: true,
    minAmount: 0.1,
  },
  USDC: {
    symbol: 'USDC',
    name: 'USD Coin',
    mint: USDC_MINT,
    jlMint: '9BEcn9aPEmhSPbPQeFGjidRiEKki46fVQDyPpSQXPA2D',
    decimals: 6,
    apy: 4.94,
    icon: '/tokens/usdc.png',
    requiresSwap: false,
    requiresWrapping: false,
    tested: true,
    minAmount: 0.1,
  },
  USDT: {
    symbol: 'USDT',
    name: 'Tether USD',
    mint: 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB',
    jlMint: 'Cmn4v2wipYV41dkakDvCgFJpxhtaaKt11NyWV8pjSE8A',
    decimals: 6,
    apy: 3.76,
    icon: '/tokens/usdt.png',
    requiresSwap: false,
    requiresWrapping: false,
    tested: true,
    minAmount: 0.1,
  },
  SOL: {
    symbol: 'SOL',
    name: 'Solana',
    mint: SOL_MINT,
    jlMint: '2uQsyo1fXXQkDtcpXnLofWy88PxcvnfH2L8FPSE62FVU',
    decimals: 9,
    apy: 3.65,
    icon: '/tokens/sol.png',
    requiresSwap: false,
    requiresWrapping: true,
    tested: true,
    minAmount: 0.01,
  },
  EURC: {
    symbol: 'EURC',
    name: 'Euro Coin',
    mint: 'HzwqbKZw8HxMN6bF2yFZNrht3c2iXXzpKcFu7uBEDKtr',
    jlMint: 'GcV9tEj62VncGithz4o4N9x6HWXARxuRgEAYk9zahNA8',
    decimals: 6,
    apy: 3.16,
    icon: '/tokens/eurc.png',
    requiresSwap: true,
    swapFrom: 'SOL',
    requiresWrapping: false,
    tested: true,
    minAmount: 0.1,
  },
};

export class PrivateLendService {
  private connection: Connection;

  constructor(connection: Connection) {
    this.connection = connection;
  }

  private async getLatestBlockhashViaProxy(): Promise<{ blockhash: string; lastValidBlockHeight: number }> {
    const response = await fetch('/api/rpc', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'getLatestBlockhash',
        params: [{ commitment: 'confirmed' }],
      }),
    });
    const data: RpcResponse<BlockhashResult> = await response.json();
    if (data.error) {
      throw new Error(`Failed to get blockhash: ${data.error.message}`);
    }
    if (!data.result) {
      throw new Error('Failed to get blockhash: empty response');
    }
    return {
      blockhash: data.result.value.blockhash,
      lastValidBlockHeight: data.result.value.lastValidBlockHeight,
    };
  }

  private async sendTransactionViaProxy(serializedTx: Uint8Array): Promise<string> {
    const response = await fetch('/api/rpc', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'sendTransaction',
        params: [
          Buffer.from(serializedTx).toString('base64'),
          { encoding: 'base64', skipPreflight: false, maxRetries: 3 },
        ],
      }),
    });
    const data: RpcResponse<string> = await response.json();
    if (data.error) {
      throw new Error(`Failed to send transaction: ${data.error.message}`);
    }
    if (!data.result) {
      throw new Error('Failed to send transaction: empty response');
    }
    return data.result;
  }

  private async sendTransactionViaProxySkipPreflight(serializedTx: Uint8Array): Promise<string> {
    const txBase64 = Buffer.from(serializedTx).toString('base64');
    const response = await fetch('/api/rpc', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'sendTransaction',
        params: [
          txBase64,
          { encoding: 'base64', skipPreflight: true, maxRetries: 3 },
        ],
      }),
    });
    const data: RpcResponse<string> = await response.json();
    if (data.error) {
      throw new Error(`Failed to send transaction: ${data.error.message}`);
    }
    if (!data.result) {
      throw new Error('Failed to send transaction: empty response');
    }
    return data.result;
  }

  private async getBalanceViaProxy(pubkey: PublicKey): Promise<number> {
    const response = await fetch('/api/rpc', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'getBalance',
        params: [pubkey.toBase58()],
      }),
    });
    const data: RpcResponse<BalanceResult> = await response.json();
    if (data.error) {
      throw new Error(`Failed to get balance: ${data.error.message}`);
    }
    return data.result?.value || 0;
  }

  private async confirmTransactionViaProxy(signature: string, timeout: number = 60000): Promise<void> {
    const startTime = Date.now();
    while (Date.now() - startTime < timeout) {
      const response = await fetch('/api/rpc', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'getSignatureStatuses',
          params: [[signature], { searchTransactionHistory: true }],
        }),
      });
      const data: RpcResponse<SignatureStatusResult> = await response.json();
      const status = data.result?.value?.[0];
      if (status) {
        if (status.err) {
          throw new Error(`Transaction failed: ${JSON.stringify(status.err)}`);
        }
        if (status.confirmationStatus === 'confirmed' || status.confirmationStatus === 'finalized') {
          return;
        }
      }
      await new Promise(r => setTimeout(r, 2000));
    }
    throw new Error('Transaction confirmation timeout');
  }

  async deriveEphemeralKeypair(
    signMessage: (msg: Uint8Array) => Promise<Uint8Array>,
    action: 'deposit' | 'withdraw',
    token: LendToken,
    amount: number,
    nonce: string
  ): Promise<Keypair> {
    const message = `Ghost:lend:${action}:${token}:${amount}:${nonce}`;
    const messageBytes = new TextEncoder().encode(message);
    const signature = await signMessage(messageBytes);
    const signatureBuffer = new Uint8Array(signature).buffer;
    const hashBuffer = await crypto.subtle.digest('SHA-256', signatureBuffer);
    const seed = new Uint8Array(hashBuffer).slice(0, 32);
    return Keypair.fromSeed(seed);
  }

  async getPositionBalance(
    signMessage: (msg: Uint8Array) => Promise<Uint8Array>,
    position: LendPosition
  ): Promise<{ jlTokenBalance: number; solBalance: number; ephemeralAddress: string }> {
    const tokenConfig = LEND_TOKENS[position.token];
    const ephemeralKeypair = await this.deriveEphemeralKeypair(
      signMessage,
      'deposit',
      position.token,
      position.inputAmount,
      position.nonce
    );
    const ephemeralAddress = ephemeralKeypair.publicKey.toBase58();
    const jlTokenBalance = await this.getTokenBalance(
      ephemeralKeypair.publicKey,
      tokenConfig.jlMint
    );
    const solBalance = await this.getBalanceViaProxy(ephemeralKeypair.publicKey);
    return {
      jlTokenBalance,
      solBalance: solBalance / LAMPORTS_PER_SOL,
      ephemeralAddress,
    };
  }

  calculateFees(
    amount: number,
    requiresSwap: boolean
  ): {
    privacyCashFee: number;
    estimatedTxFee: number;
    totalFee: number;
    actualAmount: number;
    minSolRequired: number;
  } {
    const privacyCashFee = amount * PRIVACY_CASH_FEE_RATE;
    const baseTxFee = 0.005;
    const txCount = requiresSwap ? 3 : 2;
    const estimatedTxFee = baseTxFee * txCount * FEE_BUFFER_MULTIPLIER;
    const totalFee = privacyCashFee;
    const actualAmount = amount - privacyCashFee;
    const minSolRequired = estimatedTxFee + MIN_SOL_FOR_TX;
    return {
      privacyCashFee,
      estimatedTxFee,
      totalFee,
      actualAmount,
      minSolRequired,
    };
  }

  async calculateActualFees(
    amount: number,
    tokenSymbol: string
  ): Promise<{
    withdrawalFeeRate: number;
    rentFee: number;
    totalFee: number;
    grossAmountNeeded: number;
    netAmountReceived: number;
  }> {
    const { grossAmount, feeAmount, rentFee } = await calculateGrossAmountForNet(amount, tokenSymbol);
    const config = await getPrivacyCashFeeConfig();
    return {
      withdrawalFeeRate: config.withdraw_fee_rate || 0.0035,
      rentFee,
      totalFee: feeAmount,
      grossAmountNeeded: grossAmount,
      netAmountReceived: amount,
    };
  }

  private async sendAndConfirmWithRetry(
    transaction: Transaction,
    signers: Keypair[],
    skipPreflight = true
  ): Promise<string> {
    let lastError: Error | null = null;
    for (let attempt = 1; attempt <= TX_MAX_RETRIES; attempt++) {
      try {
        const { blockhash } = await this.getLatestBlockhashViaProxy();
        transaction.recentBlockhash = blockhash;
        transaction.feePayer = signers[0].publicKey;
        transaction.sign(...signers);
        const signature = skipPreflight
          ? await this.sendTransactionViaProxySkipPreflight(transaction.serialize())
          : await this.sendTransactionViaProxy(transaction.serialize());
        await this.confirmTransactionViaProxy(signature, TX_CONFIRM_TIMEOUT_MS);
        return signature;
      } catch (error) {
        lastError = error instanceof Error ? error : new Error(String(error));
        if (attempt < TX_MAX_RETRIES) {
          await new Promise((r) => setTimeout(r, TX_RETRY_DELAY_MS));
        }
      }
    }
    throw lastError || new Error('Transaction failed after retries');
  }

  private getStoredPositions(): LendPosition[] {
    if (typeof window === 'undefined') return [];
    const stored = localStorage.getItem(STORAGE_KEY);
    return stored ? JSON.parse(stored) : [];
  }

  private savePosition(position: LendPosition): void {
    if (typeof window === 'undefined') return;
    const positions = this.getStoredPositions();
    const existingIndex = positions.findIndex(p => p.id === position.id);
    if (existingIndex >= 0) {
      positions[existingIndex] = position;
    } else {
      positions.push(position);
    }
    localStorage.setItem(STORAGE_KEY, JSON.stringify(positions));
  }

  private removePosition(positionId: string): void {
    if (typeof window === 'undefined') return;
    const positions = this.getStoredPositions().filter(p => p.id !== positionId);
    localStorage.setItem(STORAGE_KEY, JSON.stringify(positions));
  }

  getPosition(positionId: string): LendPosition | null {
    return this.getStoredPositions().find(p => p.id === positionId) || null;
  }

  getActivePositions(): LendPosition[] {
    return this.getStoredPositions().filter(
      p => p.id.startsWith('lend_') &&
           p.ephemeralPubkey && p.ephemeralPubkey.length > 0 &&
           (p.status === 'deposited' || p.status === 'completed')
    );
  }

  getAllPositions(): LendPosition[] {
    return this.getStoredPositions();
  }

  getStuckPositions(): LendPosition[] {
    return this.getStoredPositions().filter(
      p => ['withdrawing', 'swapping', 'depositing', 'pending', 'recovery_needed', 'failed'].includes(p.status) &&
           p.ephemeralPubkey && p.ephemeralPubkey.length > 0
    );
  }

  clearStuckPositionsWithNoFunds(positionIdsToKeep: string[]): void {
    const positions = this.getStoredPositions();
    const stuckStatuses = ['withdrawing', 'swapping', 'depositing', 'pending', 'recovery_needed', 'failed'];
    const updatedPositions = positions.map(p => {
      if (stuckStatuses.includes(p.status) && p.ephemeralPubkey && !positionIdsToKeep.includes(p.id)) {
        return {
          ...p,
          ephemeralPubkey: '',
          error: 'Dismissed - no funds in ephemeral wallet',
          updatedAt: Date.now(),
        };
      }
      return p;
    });
    localStorage.setItem(STORAGE_KEY, JSON.stringify(updatedPositions));
  }

  clearAllStuckPositions(): void {
    const positions = this.getStoredPositions();
    const stuckStatuses = ['withdrawing', 'swapping', 'depositing', 'pending', 'recovery_needed', 'failed'];
    const updatedPositions = positions.map(p => {
      if (stuckStatuses.includes(p.status) && p.ephemeralPubkey) {
        return {
          ...p,
          ephemeralPubkey: '',
          error: 'Dismissed by user',
          updatedAt: Date.now(),
        };
      }
      return p;
    });
    localStorage.setItem(STORAGE_KEY, JSON.stringify(updatedPositions));
  }

  async retryPosition(
    signMessage: (msg: Uint8Array) => Promise<Uint8Array>,
    ghostClient: GhostClientInterface,
    positionId: string,
    onProgress?: ProgressCallback
  ): Promise<LendPosition> {
    const position = this.getPosition(positionId);
    if (!position) {
      throw new Error('Position not found');
    }
    if (!position.nonce) {
      throw new Error('Position has no nonce - cannot recreate ephemeral wallet');
    }
    const tokenConfig = LEND_TOKENS[position.token];
    onProgress?.('pending', 'Recreating ephemeral wallet...', 5);
    const ephemeralKeypair = await this.deriveEphemeralKeypair(
      signMessage,
      'deposit',
      position.token,
      position.inputAmount,
      position.nonce
    );
    if (ephemeralKeypair.publicKey.toBase58() !== position.ephemeralPubkey) {
      throw new Error('Ephemeral wallet mismatch - signature may have changed');
    }
    onProgress?.('pending', 'Checking ephemeral wallet state...', 10);
    const solBalance = await this.getBalanceViaProxy(ephemeralKeypair.publicKey);
    const solBalanceUI = solBalance / LAMPORTS_PER_SOL;
    const jlTokenBalance = await this.getTokenBalance(ephemeralKeypair.publicKey, tokenConfig.jlMint);
    let wsolBalance = 0;
    if (tokenConfig.requiresWrapping) {
      wsolBalance = await this.getTokenBalance(ephemeralKeypair.publicKey, NATIVE_MINT.toBase58());
    }
    let tokenBalance = 0;
    if (!tokenConfig.requiresWrapping && position.token !== 'SOL') {
      tokenBalance = await this.getTokenBalance(ephemeralKeypair.publicKey, tokenConfig.mint);
    }
    if (jlTokenBalance > 0) {
      onProgress?.('deposited', 'Found jlTokens - finalizing position...', 80);
      return await this.completeDeposit(ephemeralKeypair, position, ghostClient, tokenConfig, onProgress);
    } else if (wsolBalance > 0) {
      onProgress?.('depositing', 'Found WSOL - depositing to Jupiter Lend...', 60);
      return await this.continueFromDeposit(ephemeralKeypair, position, ghostClient, tokenConfig, wsolBalance, onProgress);
    } else if (tokenBalance > 0) {
      onProgress?.('depositing', 'Found tokens - depositing to Jupiter Lend...', 60);
      return await this.continueFromDeposit(ephemeralKeypair, position, ghostClient, tokenConfig, tokenBalance, onProgress);
    } else if (solBalanceUI > 0.001) {
      if (tokenConfig.requiresWrapping) {
        onProgress?.('depositing', 'Found SOL - wrapping...', 40);
        return await this.continueFromWrap(ephemeralKeypair, position, ghostClient, tokenConfig, solBalanceUI, onProgress);
      } else {
        onProgress?.('pending', 'Recovering SOL to Privacy Cash...', 50);
        return await this.recoverSolToPrivacyCash(ephemeralKeypair, position, ghostClient, solBalance, onProgress);
      }
    } else {
      throw new Error('Ephemeral wallet is empty - funds may have been recovered or position completed');
    }
  }

  private async continueFromWrap(
    ephemeralKeypair: Keypair,
    position: LendPosition,
    ghostClient: GhostClientInterface,
    tokenConfig: TokenConfig,
    solBalance: number,
    onProgress?: ProgressCallback
  ): Promise<LendPosition> {
    const wrapAmount = Math.floor((solBalance - 0.01) * LAMPORTS_PER_SOL);
    if (wrapAmount <= 0) {
      throw new Error('Not enough SOL to wrap after reserving for fees');
    }
    const wrapSig = await this.wrapSOL(ephemeralKeypair, wrapAmount, onProgress);
    position.txSignatures.wrapSol = wrapSig;
    this.savePosition(position);
    await new Promise(resolve => setTimeout(resolve, 2000));
    const wsolBalance = wrapAmount / LAMPORTS_PER_SOL;
    return await this.continueFromDeposit(ephemeralKeypair, position, ghostClient, tokenConfig, wsolBalance, onProgress);
  }

  private async continueFromDeposit(
    ephemeralKeypair: Keypair,
    position: LendPosition,
    ghostClient: GhostClientInterface,
    tokenConfig: TokenConfig,
    tokenBalance: number,
    onProgress?: ProgressCallback
  ): Promise<LendPosition> {
    const depositMint = tokenConfig.requiresWrapping ? NATIVE_MINT.toBase58() : tokenConfig.mint;
    const depositAmount = Math.floor(tokenBalance * Math.pow(10, tokenConfig.decimals));
    onProgress?.('depositing', 'Depositing to Jupiter Lend...', 65);
    position.status = 'depositing';
    this.savePosition(position);
    let lastError: Error | null = null;
    let depositSig: string | null = null;
    for (let attempt = 1; attempt <= TX_MAX_RETRIES; attempt++) {
      try {
        const depositResponse = await fetch('/api/jupiter-lend/deposit', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            asset: depositMint,
            signer: ephemeralKeypair.publicKey.toString(),
            amount: depositAmount.toString(),
          }),
        });
        if (!depositResponse.ok) {
          throw new Error(`Jupiter Lend deposit failed: ${await depositResponse.text()}`);
        }
        const depositData = await depositResponse.json();
        const jupiterTx = Transaction.from(Buffer.from(depositData.transaction, 'base64'));
        const depositTx = new Transaction();
        depositTx.add(
          ComputeBudgetProgram.setComputeUnitPrice({
            microLamports: PRIORITY_FEE_MICROLAMPORTS,
          })
        );
        for (const ix of jupiterTx.instructions) {
          depositTx.add(ix);
        }
        const { blockhash } = await this.getLatestBlockhashViaProxy();
        depositTx.recentBlockhash = blockhash;
        depositTx.feePayer = ephemeralKeypair.publicKey;
        depositTx.sign(ephemeralKeypair);
        onProgress?.('depositing', `Confirming deposit (attempt ${attempt})...`, 75);
        depositSig = await this.sendTransactionViaProxySkipPreflight(depositTx.serialize());
        await this.confirmTransactionViaProxy(depositSig, TX_CONFIRM_TIMEOUT_MS);
        break;
      } catch (error) {
        lastError = error instanceof Error ? error : new Error(String(error));
        depositSig = null;
        if (attempt < TX_MAX_RETRIES) {
          await new Promise((r) => setTimeout(r, TX_RETRY_DELAY_MS));
        }
      }
    }
    if (!depositSig) {
      throw lastError || new Error('Deposit failed after retries');
    }
    position.txSignatures.deposit = depositSig;
    position.status = 'deposited';
    position.depositedAt = Date.now();
    this.savePosition(position);
    onProgress?.('deposited', 'Deposit confirmed!', 85, depositSig);
    await new Promise(resolve => setTimeout(resolve, 2000));
    return await this.completeDeposit(ephemeralKeypair, position, ghostClient, tokenConfig, onProgress);
  }

  private async completeDeposit(
    ephemeralKeypair: Keypair,
    position: LendPosition,
    ghostClient: GhostClientInterface,
    tokenConfig: TokenConfig,
    onProgress?: ProgressCallback
  ): Promise<LendPosition> {
    const sharesBalance = await this.getTokenBalance(ephemeralKeypair.publicKey, tokenConfig.jlMint);
    if (sharesBalance > 0) {
      position.sharesReceived = sharesBalance;
      onProgress?.('deposited', `Received ${sharesBalance.toFixed(6)} jl${tokenConfig.symbol} shares`, 95);
    }
    const remainingSol = await this.getBalanceViaProxy(ephemeralKeypair.publicKey);
    if (remainingSol > 5_000_000) {
      try {
        onProgress?.('deposited', 'Reshielding leftover SOL...', 97);
        const solReshieldSig = await ghostClient.depositFromKeypair(
          ephemeralKeypair,
          remainingSol - 50_000,
          (status) => {
            onProgress?.('deposited', `Reshielding SOL: ${status.message}`, 98);
          }
        );
        position.txSignatures.reshieldSol = solReshieldSig;
      } catch (_) {
        // Leftover SOL sweep is non-fatal; funds remain in ephemeral wallet
      }
    }
    position.status = 'deposited';
    position.updatedAt = Date.now();
    this.savePosition(position);
    onProgress?.('completed', 'Position active! jlTokens held in secure wallet.', 100);
    return position;
  }

  private async recoverSolToPrivacyCash(
    ephemeralKeypair: Keypair,
    position: LendPosition,
    ghostClient: GhostClientInterface,
    solLamports: number,
    onProgress?: ProgressCallback
  ): Promise<LendPosition> {
    onProgress?.('pending', 'Recovering SOL to Privacy Cash...', 50);
    if (solLamports > 50_000) {
      const reshieldSig = await ghostClient.depositFromKeypair(
        ephemeralKeypair,
        solLamports - 50_000,
        (status) => {
          onProgress?.('pending', `Recovering: ${status.message}`, 75);
        }
      );
      position.txSignatures.reshieldSol = reshieldSig;
    }
    position.status = 'failed';
    position.error = 'Recovered SOL to Privacy Cash';
    position.updatedAt = Date.now();
    this.savePosition(position);
    onProgress?.('completed', 'SOL recovered to Privacy Cash!', 100);
    return position;
  }

  private async executeSwap(
    ephemeralKeypair: Keypair,
    inputMint: string,
    outputMint: string,
    amount: number,
    slippageBps: number,
    onProgress?: ProgressCallback
  ): Promise<{ signature: string; outputAmount: number }> {
    onProgress?.('swapping', 'Getting swap quote...', 40);
    const quoteUrl = `/api/jupiter/quote?inputMint=${inputMint}&outputMint=${outputMint}&amount=${amount}&slippageBps=${slippageBps}`;
    const quoteResponse = await fetch(quoteUrl);
    if (!quoteResponse.ok) {
      throw new Error(`Swap quote failed: ${await quoteResponse.text()}`);
    }
    const quote = await quoteResponse.json();
    onProgress?.('swapping', 'Executing swap...', 50);
    const swapResponse = await fetch('/api/jupiter/swap', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        quoteResponse: quote,
        userPublicKey: ephemeralKeypair.publicKey.toString(),
        wrapAndUnwrapSol: true,
        dynamicComputeUnitLimit: true,
        prioritizationFeeLamports: 'auto',
      }),
    });
    if (!swapResponse.ok) {
      throw new Error(`Swap transaction failed: ${await swapResponse.text()}`);
    }
    const { swapTransaction } = await swapResponse.json();
    const txBuf = Buffer.from(swapTransaction, 'base64');
    const tx = VersionedTransaction.deserialize(txBuf);
    tx.sign([ephemeralKeypair]);
    onProgress?.('swapping', 'Confirming swap...', 55);
    const signature = await this.sendTransactionViaProxySkipPreflight(tx.serialize());
    await this.confirmTransactionViaProxy(signature);
    onProgress?.('swapping', 'Swap confirmed!', 60, signature);
    return {
      signature,
      outputAmount: parseInt(quote.outAmount),
    };
  }

  private async wrapSOL(
    ephemeralKeypair: Keypair,
    amount: number,
    onProgress?: ProgressCallback
  ): Promise<string> {
    onProgress?.('depositing', 'Setting up SOL wrapping...', 45);
    const wsolAta = await getAssociatedTokenAddress(
      NATIVE_MINT,
      ephemeralKeypair.publicKey
    );
    let needsAccountCreation = true;
    try {
      const accountResponse = await fetch('/api/rpc', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'getAccountInfo',
          params: [wsolAta.toBase58(), { encoding: 'base64' }],
        }),
      });
      const accountData: RpcResponse<AccountInfoResult> = await accountResponse.json();
      needsAccountCreation = !accountData.result?.value;
    } catch (_) {
      // Account check failure is non-fatal; assume account needs creation
    }
    let lastError: Error | null = null;
    for (let attempt = 1; attempt <= TX_MAX_RETRIES; attempt++) {
      try {
        const tx = new Transaction();
        tx.add(
          ComputeBudgetProgram.setComputeUnitPrice({
            microLamports: PRIORITY_FEE_MICROLAMPORTS,
          })
        );
        if (needsAccountCreation) {
          onProgress?.('depositing', 'Creating WSOL account...', 47);
          tx.add(
            createAssociatedTokenAccountInstruction(
              ephemeralKeypair.publicKey,
              wsolAta,
              ephemeralKeypair.publicKey,
              NATIVE_MINT
            )
          );
        }
        onProgress?.('depositing', `Wrapping SOL (attempt ${attempt})...`, 50);
        tx.add(
          SystemProgram.transfer({
            fromPubkey: ephemeralKeypair.publicKey,
            toPubkey: wsolAta,
            lamports: amount,
          })
        );
        tx.add(createSyncNativeInstruction(wsolAta));
        const { blockhash } = await this.getLatestBlockhashViaProxy();
        tx.recentBlockhash = blockhash;
        tx.feePayer = ephemeralKeypair.publicKey;
        tx.sign(ephemeralKeypair);
        const signature = await this.sendTransactionViaProxySkipPreflight(tx.serialize());
        await this.confirmTransactionViaProxy(signature, 60000);
        needsAccountCreation = false;
        onProgress?.('depositing', 'SOL wrapped!', 55, signature);
        return signature;
      } catch (error) {
        lastError = error instanceof Error ? error : new Error(String(error));
        if (attempt < TX_MAX_RETRIES) {
          await new Promise((r) => setTimeout(r, TX_RETRY_DELAY_MS));
        }
      }
    }
    throw lastError || new Error('Wrap SOL failed after retries');
  }

  async deposit(
    signMessage: (msg: Uint8Array) => Promise<Uint8Array>,
    ghostClient: GhostClientInterface,
    params: DepositParams,
    onProgress?: ProgressCallback
  ): Promise<LendPosition> {
    const tokenConfig = LEND_TOKENS[params.token];
    const positionId = `lend_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const nonce = crypto.randomUUID();
    const position: LendPosition = {
      id: positionId,
      nonce,
      token: params.token,
      assetMint: tokenConfig.mint,
      jlTokenMint: tokenConfig.jlMint,
      action: 'deposit',
      status: 'pending',
      inputAmount: params.amount,
      ephemeralPubkey: '',
      apy: tokenConfig.apy,
      txSignatures: {},
      fees: {
        privacyCashFee: 0,
        estimatedTxFee: 0,
        totalFee: 0,
      },
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    try {
      onProgress?.('pending', 'Checking balances...', 5);
      const fees = this.calculateFees(params.amount, tokenConfig.requiresSwap);
      position.fees = {
        privacyCashFee: fees.privacyCashFee,
        estimatedTxFee: fees.estimatedTxFee,
        totalFee: fees.totalFee,
      };
      await ghostClient.initialize();
      if (tokenConfig.requiresSwap && tokenConfig.swapFrom === 'SOL') {
        const solBalance = await ghostClient.getBalance();
        const requiredSol = fees.minSolRequired + 0.01;
        if (solBalance < requiredSol) {
          throw new Error(
            `Insufficient SOL. Have ${solBalance.toFixed(4)}, need ${requiredSol.toFixed(4)} SOL`
          );
        }
      } else if (tokenConfig.requiresSwap && tokenConfig.swapFrom === 'USDC') {
        const usdcBalance = await ghostClient.getBalanceSPL(USDC_MINT);
        if (usdcBalance < params.amount) {
          throw new Error(
            `Insufficient USDC. Have ${usdcBalance.toFixed(2)}, need ${params.amount.toFixed(2)} USDC`
          );
        }
      } else if (params.token === 'SOL') {
        const solBalance = await ghostClient.getBalance();
        const requiredSol = params.amount + 0.015;
        if (solBalance < requiredSol) {
          throw new Error(
            `Insufficient SOL. Have ${solBalance.toFixed(4)}, need ${requiredSol.toFixed(4)} SOL`
          );
        }
      } else {
        const tokenBalance = await ghostClient.getBalanceSPL(tokenConfig.mint);
        if (tokenBalance < params.amount) {
          throw new Error(
            `Insufficient ${params.token}. Have ${tokenBalance.toFixed(2)}, need ${params.amount.toFixed(2)}`
          );
        }
      }
      this.savePosition(position);
      onProgress?.('pending', 'Generating ephemeral wallet...', 10);
      const ephemeralKeypair = await this.deriveEphemeralKeypair(
        signMessage,
        'deposit',
        params.token,
        params.amount,
        nonce
      );
      position.ephemeralPubkey = ephemeralKeypair.publicKey.toBase58();
      position.updatedAt = Date.now();
      this.savePosition(position);
      onProgress?.('withdrawing', 'Withdrawing from Privacy Cash...', 20);
      position.status = 'withdrawing';
      this.savePosition(position);
      if (tokenConfig.requiresSwap && tokenConfig.swapFrom === 'SOL') {
        const { grossAmount } = await calculateGrossAmountForNet(
          params.amount + 0.02,
          'SOL'
        );
        const withdrawSig = await ghostClient.withdrawLamports(
          Math.floor(grossAmount * LAMPORTS_PER_SOL),
          ephemeralKeypair.publicKey.toBase58()
        );
        position.txSignatures.withdraw = withdrawSig;
      } else if (tokenConfig.requiresSwap && tokenConfig.swapFrom === 'USDC') {
        const { grossAmount } = await calculateGrossAmountForNet(
          params.amount,
          'USDC'
        );
        const withdrawSig = await ghostClient.withdrawSPLRaw(
          USDC_MINT,
          Math.floor(grossAmount * 1_000_000),
          ephemeralKeypair.publicKey.toBase58()
        );
        position.txSignatures.withdraw = withdrawSig;
        await ghostClient.withdrawLamports(
          Math.floor((fees.minSolRequired + 0.01) * LAMPORTS_PER_SOL),
          ephemeralKeypair.publicKey.toBase58()
        );
      } else if (params.token === 'SOL') {
        const { grossAmount } = await calculateGrossAmountForNet(
          params.amount,
          'SOL'
        );
        const totalSol = grossAmount + 0.015;
        const withdrawSig = await ghostClient.withdrawLamports(
          Math.floor(totalSol * LAMPORTS_PER_SOL),
          ephemeralKeypair.publicKey.toBase58()
        );
        position.txSignatures.withdraw = withdrawSig;
      } else {
        const { grossAmount } = await calculateGrossAmountForNet(
          params.amount,
          params.token
        );
        const withdrawSig = await ghostClient.withdrawSPLRaw(
          tokenConfig.mint,
          Math.floor(grossAmount * Math.pow(10, tokenConfig.decimals)),
          ephemeralKeypair.publicKey.toBase58()
        );
        position.txSignatures.withdraw = withdrawSig;
        await ghostClient.withdrawLamports(
          Math.floor(fees.minSolRequired * LAMPORTS_PER_SOL),
          ephemeralKeypair.publicKey.toBase58()
        );
      }
      position.updatedAt = Date.now();
      this.savePosition(position);
      onProgress?.('withdrawing', 'Waiting for confirmation...', 30);
      await new Promise(resolve => setTimeout(resolve, 3000));
      let depositMint = tokenConfig.mint;
      const actualTokenBalance = await this.getTokenBalance(
        ephemeralKeypair.publicKey,
        tokenConfig.mint
      );
      let depositAmount = Math.floor(actualTokenBalance * Math.pow(10, tokenConfig.decimals));
      if (tokenConfig.requiresSwap) {
        position.status = 'swapping';
        this.savePosition(position);
        const inputMint = tokenConfig.swapFrom === 'SOL' ? SOL_MINT : USDC_MINT;
        const swapInputAmount =
          tokenConfig.swapFrom === 'SOL'
            ? Math.floor(0.01 * LAMPORTS_PER_SOL)
            : Math.floor(params.amount * 1_000_000);
        const swapResult = await this.executeSwap(
          ephemeralKeypair,
          inputMint,
          tokenConfig.mint,
          swapInputAmount,
          params.slippageBps || 50,
          onProgress
        );
        position.txSignatures.swap = swapResult.signature;
        depositAmount = swapResult.outputAmount;
        position.updatedAt = Date.now();
        this.savePosition(position);
        await new Promise(resolve => setTimeout(resolve, 2000));
      }
      if (tokenConfig.requiresWrapping) {
        const wrapAmount = Math.floor(params.amount * LAMPORTS_PER_SOL);
        const wrapSig = await this.wrapSOL(ephemeralKeypair, wrapAmount, onProgress);
        position.txSignatures.wrapSol = wrapSig;
        depositMint = NATIVE_MINT.toBase58();
        depositAmount = wrapAmount;
        position.updatedAt = Date.now();
        this.savePosition(position);
        await new Promise(resolve => setTimeout(resolve, 2000));
      }
      onProgress?.('depositing', 'Depositing to Jupiter Lend...', 65);
      position.status = 'depositing';
      this.savePosition(position);
      const depositResponse = await fetch('/api/jupiter-lend/deposit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          asset: depositMint,
          signer: ephemeralKeypair.publicKey.toString(),
          amount: depositAmount.toString(),
        }),
      });
      if (!depositResponse.ok) {
        throw new Error(`Jupiter Lend deposit failed: ${await depositResponse.text()}`);
      }
      const depositData: JupiterLendDepositResponse = await depositResponse.json();
      const depositTx = Transaction.from(Buffer.from(depositData.transaction, 'base64'));
      depositTx.feePayer = ephemeralKeypair.publicKey;
      const { blockhash } = await this.getLatestBlockhashViaProxy();
      depositTx.recentBlockhash = blockhash;
      depositTx.sign(ephemeralKeypair);
      onProgress?.('depositing', 'Confirming deposit...', 75);
      const depositSig = await this.sendTransactionViaProxySkipPreflight(depositTx.serialize());
      await this.confirmTransactionViaProxy(depositSig, 60000);
      position.txSignatures.deposit = depositSig;
      position.status = 'deposited';
      position.depositedAt = Date.now();
      position.updatedAt = Date.now();
      this.savePosition(position);
      onProgress?.('deposited', 'Deposit confirmed!', 85, depositSig);
      await new Promise(resolve => setTimeout(resolve, 3000));
      onProgress?.('deposited', 'Checking shares received...', 90);
      const sharesBalance = await this.getTokenBalance(
        ephemeralKeypair.publicKey,
        tokenConfig.jlMint
      );
      if (sharesBalance > 0) {
        position.sharesReceived = sharesBalance;
        position.updatedAt = Date.now();
        this.savePosition(position);
        onProgress?.('deposited', `Received ${sharesBalance.toFixed(6)} jl${tokenConfig.symbol}`, 92);
      }
      onProgress?.('completed', 'Deposit complete!', 100);
      position.status = 'completed';
      position.completedAt = Date.now();
      position.updatedAt = Date.now();
      this.savePosition(position);
      return position;
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Unknown error';
      position.status = 'failed';
      position.error = errorMessage;
      position.updatedAt = Date.now();
      this.savePosition(position);
      if (position.txSignatures.withdraw && !position.txSignatures.deposit) {
        position.status = 'recovery_needed';
        this.savePosition(position);
      }
      throw error;
    }
  }

  async withdraw(
    signMessage: (msg: Uint8Array) => Promise<Uint8Array>,
    ghostClient: GhostClientInterface,
    params: WithdrawParams,
    onProgress?: ProgressCallback
  ): Promise<LendPosition> {
    const originalPosition = this.getPosition(params.positionId);
    if (!originalPosition) {
      throw new Error('Position not found');
    }
    if (originalPosition.status !== 'deposited' && originalPosition.status !== 'completed') {
      throw new Error('Position is not in a withdrawable state');
    }
    const tokenConfig = LEND_TOKENS[originalPosition.token];
    const withdrawId = `withdraw_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const position: LendPosition = {
      ...originalPosition,
      id: withdrawId,
      action: 'withdraw',
      status: 'pending',
      outputAmount: params.amount,
      updatedAt: Date.now(),
    };
    try {
      onProgress?.('pending', 'Regenerating ephemeral wallet...', 10);
      const ephemeralKeypair = await this.deriveEphemeralKeypair(
        signMessage,
        'deposit',
        originalPosition.token,
        originalPosition.inputAmount,
        originalPosition.nonce
      );
      if (ephemeralKeypair.publicKey.toBase58() !== originalPosition.ephemeralPubkey) {
        throw new Error('Ephemeral keypair mismatch');
      }
      onProgress?.('withdrawing', 'Checking position balance...', 20);
      position.status = 'withdrawing';
      this.savePosition(position);
      await ghostClient.initialize();
      const jlBalance = await this.getTokenBalance(ephemeralKeypair.publicKey, tokenConfig.jlMint);
      if (jlBalance === 0) {
        throw new Error('No shares found in ephemeral wallet. Position may not exist.');
      }
      const isFullWithdraw = params.withdrawAll || params.amount >= jlBalance * 0.99;
      const sharesToWithdraw = isFullWithdraw ? jlBalance : params.amount;
      position.sharesWithdrawn = sharesToWithdraw;
      onProgress?.('withdrawing', 'Checking ephemeral wallet for fees...', 25);
      const fees = this.calculateFees(params.amount, false);
      let currentSolBalance = 0;
      try {
        const balanceResponse = await fetch('/api/rpc', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            method: 'getBalance',
            params: [ephemeralKeypair.publicKey.toBase58()],
          }),
        });
        const balanceData: RpcResponse<BalanceResult> = await balanceResponse.json();
        currentSolBalance = balanceData.result?.value || 0;
      } catch (_) {
        // Balance check failure is non-fatal; proceed with zero balance assumption
      }
      const PRACTICAL_MIN_SOL = 10_000_000;
      const needMoreSol = currentSolBalance < PRACTICAL_MIN_SOL;
      if (needMoreSol) {
        const TARGET_NET_SOL = 0.02;
        const { grossAmount } = await calculateGrossAmountForNet(TARGET_NET_SOL, 'SOL');
        const withdrawAmount = Math.floor(grossAmount * LAMPORTS_PER_SOL);
        onProgress?.('withdrawing', `Withdrawing ${(withdrawAmount / LAMPORTS_PER_SOL).toFixed(4)} SOL for fees...`, 28);
        try {
          const solWithdrawSig = await ghostClient.withdrawLamports(
            withdrawAmount,
            ephemeralKeypair.publicKey.toBase58()
          );
          position.txSignatures.withdraw = solWithdrawSig;
        } catch (e) {
          throw new Error(`Need SOL for transaction fees but withdrawal failed. Have ${(currentSolBalance / LAMPORTS_PER_SOL).toFixed(4)} SOL in ephemeral wallet. Error: ${e instanceof Error ? e.message : 'Unknown'}`);
        }
      }
      position.updatedAt = Date.now();
      this.savePosition(position);
      onProgress?.('withdrawing', 'Waiting for confirmation...', 35);
      await new Promise(resolve => setTimeout(resolve, 2000));
      onProgress?.('withdrawing_position', 'Withdrawing from Jupiter Lend...', 45);
      position.status = 'withdrawing_position';
      this.savePosition(position);
      const withdrawAmount = Math.floor(sharesToWithdraw * Math.pow(10, tokenConfig.decimals));
      const withdrawResponse = await fetch('/api/jupiter-lend/withdraw', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          asset: tokenConfig.requiresWrapping ? NATIVE_MINT.toBase58() : tokenConfig.mint,
          signer: ephemeralKeypair.publicKey.toString(),
          amount: withdrawAmount.toString(),
        }),
      });
      if (!withdrawResponse.ok) {
        throw new Error(`Jupiter Lend withdraw failed: ${await withdrawResponse.text()}`);
      }
      const withdrawData: JupiterLendWithdrawResponse = await withdrawResponse.json();
      const txBuf = Buffer.from(withdrawData.transaction, 'base64');
      let withdrawSig: string;
      try {
        const versionedTx = VersionedTransaction.deserialize(txBuf);
        versionedTx.sign([ephemeralKeypair]);
        onProgress?.('withdrawing_position', 'Confirming withdraw...', 60);
        withdrawSig = await this.sendTransactionViaProxySkipPreflight(versionedTx.serialize());
      } catch {
        const withdrawTx = Transaction.from(txBuf);
        withdrawTx.feePayer = ephemeralKeypair.publicKey;
        const { blockhash } = await this.getLatestBlockhashViaProxy();
        withdrawTx.recentBlockhash = blockhash;
        withdrawTx.sign(ephemeralKeypair);
        onProgress?.('withdrawing_position', 'Confirming withdraw...', 60);
        withdrawSig = await this.sendTransactionViaProxySkipPreflight(withdrawTx.serialize());
      }
      await this.confirmTransactionViaProxy(withdrawSig);
      position.txSignatures.withdrawLend = withdrawSig;
      position.updatedAt = Date.now();
      this.savePosition(position);
      onProgress?.('withdrawing_position', 'Withdraw confirmed!', 75, withdrawSig);
      await new Promise(resolve => setTimeout(resolve, 3000));
      let reshieldMint = tokenConfig.mint;
      let reshieldAmount = params.amount;
      if (tokenConfig.requiresWrapping) {
        reshieldMint = SOL_MINT;
      }
      if (tokenConfig.requiresSwap) {
        onProgress?.('withdrawing_position', 'Swapping back to original token...', 80);
        const swapInputMint = tokenConfig.mint;
        const swapOutputMint = tokenConfig.swapFrom === 'SOL' ? SOL_MINT : USDC_MINT;
        const swapAmount = Math.floor(params.amount * Math.pow(10, tokenConfig.decimals));
        const swapResult = await this.executeSwap(
          ephemeralKeypair,
          swapInputMint,
          swapOutputMint,
          swapAmount,
          50,
          onProgress
        );
        position.txSignatures.swap = swapResult.signature;
        reshieldMint = swapOutputMint;
        reshieldAmount = swapResult.outputAmount / Math.pow(10, tokenConfig.swapFrom === 'SOL' ? 9 : 6);
        position.updatedAt = Date.now();
        this.savePosition(position);
        await new Promise(resolve => setTimeout(resolve, 2000));
      }
      onProgress?.('withdrawing_position', 'Reshielding to Privacy Cash...', 90);
      if (reshieldMint === SOL_MINT) {
        await new Promise(resolve => setTimeout(resolve, 2000));
        const solBalance = await this.getBalanceViaProxy(ephemeralKeypair.publicKey);
        const FEE_BUFFER = 5_000_000;
        if (solBalance > FEE_BUFFER + 1_000_000) {
          const depositAmount = solBalance - FEE_BUFFER;
          const reshieldSig = await ghostClient.depositFromKeypair(
            ephemeralKeypair,
            depositAmount,
            (status) => {
              onProgress?.('withdrawing_position', `Reshielding: ${status.message}`, 92);
            }
          );
          position.txSignatures.reshield = reshieldSig;
        }
      } else {
        const tokenBalance = await this.getTokenBalance(ephemeralKeypair.publicKey, reshieldMint);
        if (tokenBalance > 0) {
          const decimals = reshieldMint === USDC_MINT ? 6 : tokenConfig.decimals;
          const tokenBalanceBaseUnits = Math.floor(tokenBalance * Math.pow(10, decimals));
          const reshieldSig = await ghostClient.depositSPLFromKeypair(
            ephemeralKeypair,
            reshieldMint,
            tokenBalanceBaseUnits,
            (status) => {
              onProgress?.('withdrawing_position', `Reshielding: ${status.message}`, 92);
            }
          );
          position.txSignatures.reshield = reshieldSig;
        }
        await new Promise(resolve => setTimeout(resolve, 1000));
        const remainingSol = await this.getBalanceViaProxy(ephemeralKeypair.publicKey);
        const FEE_BUFFER_SOL = 5_000_000;
        if (remainingSol > FEE_BUFFER_SOL + 1_000_000) {
          const depositAmount = remainingSol - FEE_BUFFER_SOL;
          const solReshieldSig = await ghostClient.depositFromKeypair(
            ephemeralKeypair,
            depositAmount,
            (status) => {
              onProgress?.('withdrawing_position', `Reshielding SOL: ${status.message}`, 95);
            }
          );
          position.txSignatures.reshieldSol = solReshieldSig;
        }
      }
      position.updatedAt = Date.now();
      this.savePosition(position);
      onProgress?.('completed', 'Withdraw complete!', 100);
      position.status = 'completed';
      position.completedAt = Date.now();
      position.updatedAt = Date.now();
      position.ephemeralPubkey = '';
      this.savePosition(position);
      const wasFullWithdraw = params.withdrawAll ||
        (position.sharesWithdrawn && position.sharesWithdrawn >= (originalPosition.inputAmount || 0) * 0.99);
      if (wasFullWithdraw) {
        originalPosition.status = 'completed';
        originalPosition.ephemeralPubkey = '';
        originalPosition.updatedAt = Date.now();
        this.savePosition(originalPosition);
      } else {
        const remaining = (originalPosition.inputAmount || 0) - (position.sharesWithdrawn || 0);
        originalPosition.inputAmount = remaining > 0 ? remaining : 0;
        originalPosition.updatedAt = Date.now();
        this.savePosition(originalPosition);
      }
      return position;
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Unknown error';
      position.status = 'failed';
      position.error = errorMessage;
      position.updatedAt = Date.now();
      this.savePosition(position);
      throw error;
    }
  }

  private async getTokenBalance(owner: PublicKey, mint: string): Promise<number> {
    try {
      const response = await fetch('/api/rpc', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'getTokenAccountsByOwner',
          params: [
            owner.toBase58(),
            { mint },
            { encoding: 'jsonParsed' },
          ],
        }),
      });
      const data: RpcResponse<TokenAccountsResult> = await response.json();
      if (data.result?.value && data.result.value.length > 0) {
        const tokenAmount = data.result.value[0]?.account?.data?.parsed?.info?.tokenAmount;
        if (tokenAmount) {
          return parseFloat(tokenAmount.uiAmountString || '0');
        }
      }
      return 0;
    } catch {
      return 0;
    }
  }

  private async waitForBalance(
    owner: PublicKey,
    mint: string,
    minAmount: number,
    timeoutMs: number
  ): Promise<number> {
    const startTime = Date.now();
    while (Date.now() - startTime < timeoutMs) {
      const balance = await this.getTokenBalance(owner, mint);
      if (balance >= minAmount) {
        return balance;
      }
      await new Promise(resolve => setTimeout(resolve, 2000));
    }
    throw new Error('Timeout waiting for token balance');
  }
}

let service: PrivateLendService | null = null;

export function getPrivateLendService(connection: Connection): PrivateLendService {
  if (!service) {
    service = new PrivateLendService(connection);
  }
  return service;
}
