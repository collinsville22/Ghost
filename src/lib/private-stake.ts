import {
  Keypair,
  PublicKey,
  LAMPORTS_PER_SOL,
  Transaction,
  VersionedTransaction,
} from '@solana/web3.js';
import { TOKEN_PROGRAM_ID } from '@solana/spl-token';
import type {
  LSTToken,
  StakePosition,
  StakePositionStatus,
  StakeParams,
  UnstakeParams,
  StakeProgressCallback,
  GhostClientInterface,
} from '@/types/staking';
import { SOL_MINT } from './tokens';

const STORAGE_KEY = 'ghost_private_stake_positions';
const PRIVACY_CASH_API = 'https://api3.privacycash.org';
const MIN_SOL_FOR_FEES = 5_000_000;
const LEFTOVER_THRESHOLD = 10_000_000;
const MAX_RETRIES = 5;
const RETRY_DELAY_MS = 2000;
const RESHIELD_RETRY_DELAY_MS = 5000;
const TRANSACTION_TIMEOUT_MS = 60000;
const RESHIELD_TIMEOUT_MS = 90000;

interface LSTTokenConfig {
  symbol: LSTToken;
  name: string;
  mint: string;
  decimals: number;
  icon: string;
  description: string;
  website: string;
  features: string[];
}

interface PrivacyCashFeeConfig {
  withdraw_fee_rate: number;
  rent_fees: Record<string, number>;
}

interface SwapResult {
  signature: string;
  outputAmount: number;
}

interface LeftoverFundsResult {
  solBalance: number;
  lstBalance: number;
  hasLeftover: boolean;
}

interface PositionScanResult {
  position: StakePosition;
  solBalance: number;
  lstBalance: number;
}

interface RpcResponse<T> {
  result?: T;
  error?: { message: string };
}

interface BlockhashResult {
  value: {
    blockhash: string;
    lastValidBlockHeight: number;
  };
}

interface BalanceResult {
  value: number;
}

interface TokenAccountsResult {
  value: Array<{
    pubkey: string;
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

interface SignatureStatusResult {
  value: Array<{
    err: unknown;
    confirmationStatus: string;
  } | null>;
}

interface JupiterQuote {
  outAmount: string;
}

interface JupiterSwapResponse {
  swapTransaction: string;
}

export const LST_TOKENS: Record<LSTToken, LSTTokenConfig> = {
  jitoSOL: {
    symbol: 'jitoSOL',
    name: 'Jito Staked SOL',
    mint: 'J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn',
    decimals: 9,
    icon: '/tokens/jitosol.png',
    description: 'Liquid staking with MEV rewards',
    website: 'https://jito.network',
    features: ['MEV Rewards', 'Highest APY', 'Most Popular'],
  },
  mSOL: {
    symbol: 'mSOL',
    name: 'Marinade Staked SOL',
    mint: 'mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So',
    decimals: 9,
    icon: '/tokens/msol.png',
    description: 'Decentralized stake delegation',
    website: 'https://marinade.finance',
    features: ['Decentralized', 'DeFi Integrated', 'Established'],
  },
  bSOL: {
    symbol: 'bSOL',
    name: 'BlazeStake Staked SOL',
    mint: 'bSo13r4TkiE4KumL71LsHTPpL2euBYLFx6h9HP3piy1',
    decimals: 9,
    icon: '/tokens/bsol.png',
    description: 'Community-driven liquid staking',
    website: 'https://stake.solblaze.org',
    features: ['Low Fees', 'Community Driven', 'Airdrops'],
  },
  jupSOL: {
    symbol: 'jupSOL',
    name: 'Jupiter Staked SOL',
    mint: 'jupSoLaHXQiZZTSfEWMTRRgpnyFm8f6sZdosWBjx93v',
    decimals: 9,
    icon: '/tokens/jupsol.png',
    description: 'Jupiter ecosystem LST',
    website: 'https://jup.ag',
    features: ['Jupiter Ecosystem', 'High Yield', 'New'],
  },
  INF: {
    symbol: 'INF',
    name: 'Sanctum Infinity',
    mint: '5oVNBeEEQvYi1cX3ir8Dx5n1P7pdxydbGF2X4TxVusJm',
    decimals: 9,
    icon: '/tokens/inf.png',
    description: 'Multi-LST index token',
    website: 'https://sanctum.so',
    features: ['Diversified', 'Auto-Rebalancing', 'Index'],
  },
};

let cachedFeeConfig: PrivacyCashFeeConfig | null = null;

async function getPrivacyCashFeeConfig(): Promise<PrivacyCashFeeConfig> {
  if (cachedFeeConfig) {
    return cachedFeeConfig;
  }

  try {
    const response = await fetch(`${PRIVACY_CASH_API}/config`);
    const config = await response.json();
    cachedFeeConfig = {
      withdraw_fee_rate: config.withdraw_fee_rate || 0.0035,
      rent_fees: config.rent_fees || { sol: 0.006 },
    };
    return cachedFeeConfig;
  } catch {
    cachedFeeConfig = {
      withdraw_fee_rate: 0.0035,
      rent_fees: { sol: 0.006 },
    };
    return cachedFeeConfig;
  }
}

async function calculateGrossAmountForNet(
  targetNetAmount: number
): Promise<{ grossAmount: number; feeAmount: number }> {
  const config = await getPrivacyCashFeeConfig();
  const rentFee = config.rent_fees['sol'] || 0.006;
  const feeRate = config.withdraw_fee_rate || 0.0035;

  const grossAmount = (targetNetAmount + rentFee) / (1 - feeRate);
  const feeAmount = grossAmount - targetNetAmount;

  return { grossAmount, feeAmount };
}

export class PrivateStakeService {
  async deriveEphemeralKeypair(
    signMessage: (msg: Uint8Array) => Promise<Uint8Array>,
    action: 'stake' | 'unstake',
    lstToken: LSTToken,
    amount: number,
    nonce: string
  ): Promise<Keypair> {
    const message = `Ghost:stake:${action}:${lstToken}:${amount}:${nonce}`;
    const messageBytes = new TextEncoder().encode(message);
    const signature = await signMessage(messageBytes);
    const signatureBuffer = new Uint8Array(signature).buffer;
    const hashBuffer = await crypto.subtle.digest('SHA-256', signatureBuffer);
    const seed = new Uint8Array(hashBuffer).slice(0, 32);
    return Keypair.fromSeed(seed);
  }

  private async rpcCall<T>(method: string, params: unknown[]): Promise<T> {
    const response = await fetch('/api/rpc', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method,
        params,
      }),
    });
    const data: RpcResponse<T> = await response.json();
    if (data.error) {
      throw new Error(data.error.message);
    }
    return data.result as T;
  }

  private async getLatestBlockhashViaProxy(): Promise<{
    blockhash: string;
    lastValidBlockHeight: number;
  }> {
    const result = await this.rpcCall<BlockhashResult>('getLatestBlockhash', [
      { commitment: 'confirmed' },
    ]);
    return result.value;
  }

  private async getBalanceViaProxy(pubkey: PublicKey): Promise<number> {
    const result = await this.rpcCall<BalanceResult>('getBalance', [
      pubkey.toBase58(),
    ]);
    return result?.value || 0;
  }

  private async getTokenBalanceViaProxy(
    owner: PublicKey,
    mint: string
  ): Promise<number> {
    const result = await this.rpcCall<TokenAccountsResult>(
      'getTokenAccountsByOwner',
      [owner.toBase58(), { mint }, { encoding: 'jsonParsed' }]
    );
    if (result?.value?.length > 0) {
      const tokenAmount =
        result.value[0]?.account?.data?.parsed?.info?.tokenAmount;
      return parseFloat(tokenAmount?.uiAmountString || '0');
    }
    return 0;
  }

  private async sendTransactionViaProxy(
    serializedTx: Uint8Array
  ): Promise<string> {
    const result = await this.rpcCall<string>('sendTransaction', [
      Buffer.from(serializedTx).toString('base64'),
      { encoding: 'base64', skipPreflight: true, maxRetries: 3 },
    ]);
    return result;
  }

  private async closeWrappedSolAccount(
    ephemeralKeypair: Keypair
  ): Promise<string | null> {
    let accounts: TokenAccountsResult['value'] = [];

    for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
      const result = await this.rpcCall<TokenAccountsResult>(
        'getTokenAccountsByOwner',
        [
          ephemeralKeypair.publicKey.toBase58(),
          { mint: SOL_MINT },
          { encoding: 'jsonParsed', commitment: 'confirmed' },
        ]
      );
      accounts = result?.value || [];

      if (accounts.length > 0) {
        break;
      }

      if (attempt < MAX_RETRIES) {
        await this.delay(RETRY_DELAY_MS);
      }
    }

    if (accounts.length === 0) {
      return null;
    }

    const tokenAccountAddress = accounts[0].pubkey;

    const closeInstruction = {
      programId: TOKEN_PROGRAM_ID,
      keys: [
        {
          pubkey: new PublicKey(tokenAccountAddress),
          isSigner: false,
          isWritable: true,
        },
        {
          pubkey: ephemeralKeypair.publicKey,
          isSigner: false,
          isWritable: true,
        },
        {
          pubkey: ephemeralKeypair.publicKey,
          isSigner: true,
          isWritable: false,
        },
      ],
      data: Buffer.from([9]),
    };

    const { blockhash } = await this.getLatestBlockhashViaProxy();

    const tx = new Transaction({
      recentBlockhash: blockhash,
      feePayer: ephemeralKeypair.publicKey,
    }).add(closeInstruction);

    tx.sign(ephemeralKeypair);

    const signature = await this.sendTransactionViaProxy(tx.serialize());
    await this.confirmTransactionViaProxy(signature);

    return signature;
  }

  private async confirmTransactionViaProxy(
    signature: string,
    timeout = TRANSACTION_TIMEOUT_MS
  ): Promise<void> {
    const startTime = Date.now();

    while (Date.now() - startTime < timeout) {
      const result = await this.rpcCall<SignatureStatusResult>(
        'getSignatureStatuses',
        [[signature], { searchTransactionHistory: true }]
      );
      const status = result?.value?.[0];

      if (status) {
        if (status.err) {
          throw new Error(`Transaction failed: ${JSON.stringify(status.err)}`);
        }
        if (
          status.confirmationStatus === 'confirmed' ||
          status.confirmationStatus === 'finalized'
        ) {
          return;
        }
      }
      await this.delay(RETRY_DELAY_MS);
    }

    throw new Error('Transaction confirmation timeout');
  }

  private delay(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  private getStoredPositions(): StakePosition[] {
    if (typeof window === 'undefined') {
      return [];
    }
    const stored = localStorage.getItem(STORAGE_KEY);
    return stored ? JSON.parse(stored) : [];
  }

  private savePosition(position: StakePosition): void {
    if (typeof window === 'undefined') {
      return;
    }
    const positions = this.getStoredPositions();
    const existingIndex = positions.findIndex((p) => p.id === position.id);
    if (existingIndex >= 0) {
      positions[existingIndex] = position;
    } else {
      positions.push(position);
    }
    localStorage.setItem(STORAGE_KEY, JSON.stringify(positions));
  }

  getActivePositions(): StakePosition[] {
    return this.getStoredPositions().filter(
      (p) =>
        p.id.startsWith('stake_') &&
        p.ephemeralPubkey &&
        p.ephemeralPubkey.length > 0 &&
        p.status === 'staked'
    );
  }

  getAllPositions(): StakePosition[] {
    return this.getStoredPositions();
  }

  getPosition(positionId: string): StakePosition | null {
    return this.getStoredPositions().find((p) => p.id === positionId) || null;
  }

  getStuckPositions(): StakePosition[] {
    return this.getStoredPositions().filter(
      (p) =>
        p.ephemeralPubkey &&
        p.ephemeralPubkey.length > 0 &&
        (p.status === 'failed' ||
          p.status === 'recovery_needed' ||
          p.status === 'withdrawing' ||
          p.status === 'staking' ||
          p.status === 'unstaking' ||
          p.status === 'reshielding')
    );
  }

  getPositionsWithEphemeralWallets(): StakePosition[] {
    return this.getStoredPositions().filter(
      (p) => p.ephemeralPubkey && p.ephemeralPubkey.length > 0
    );
  }

  markForRecovery(positionId: string): void {
    const positions = this.getStoredPositions().map((p) => {
      if (p.id === positionId) {
        return {
          ...p,
          status: 'recovery_needed' as StakePositionStatus,
          updatedAt: Date.now(),
        };
      }
      return p;
    });
    localStorage.setItem(STORAGE_KEY, JSON.stringify(positions));
  }

  async scanPositionForLeftoverFunds(
    positionId: string
  ): Promise<LeftoverFundsResult> {
    const position = this.getPosition(positionId);
    if (!position || !position.ephemeralPubkey) {
      return { solBalance: 0, lstBalance: 0, hasLeftover: false };
    }

    const lstConfig = LST_TOKENS[position.lstToken];
    const ephemeralPubkey = new PublicKey(position.ephemeralPubkey);

    const solBalance = await this.getBalanceViaProxy(ephemeralPubkey);
    const lstBalance = await this.getTokenBalanceViaProxy(
      ephemeralPubkey,
      lstConfig.mint
    );

    const hasLeftover = solBalance > LEFTOVER_THRESHOLD || lstBalance > 0;

    return {
      solBalance: solBalance / LAMPORTS_PER_SOL,
      lstBalance,
      hasLeftover,
    };
  }

  async scanAllForLeftoverFunds(): Promise<PositionScanResult[]> {
    const positionsWithWallets = this.getPositionsWithEphemeralWallets();
    const results: PositionScanResult[] = [];

    for (const position of positionsWithWallets) {
      try {
        const scan = await this.scanPositionForLeftoverFunds(position.id);
        if (scan.hasLeftover) {
          results.push({
            position,
            solBalance: scan.solBalance,
            lstBalance: scan.lstBalance,
          });
        }
      } catch {
        continue;
      }
    }

    for (const result of results) {
      if (
        result.position.status === 'completed' ||
        result.position.status === 'staked'
      ) {
        this.markForRecovery(result.position.id);
      }
    }

    return results;
  }

  clearAllStuckPositions(): void {
    const stuckIds = new Set(this.getStuckPositions().map((s) => s.id));
    const positions = this.getStoredPositions().map((p) => {
      if (stuckIds.has(p.id)) {
        return {
          ...p,
          status: 'failed' as StakePositionStatus,
          ephemeralPubkey: '',
          error: 'Cleared by user',
          updatedAt: Date.now(),
        };
      }
      return p;
    });
    localStorage.setItem(STORAGE_KEY, JSON.stringify(positions));
  }

  async retryPosition(
    signMessage: (msg: Uint8Array) => Promise<Uint8Array>,
    ghostClient: GhostClientInterface,
    positionId: string,
    onProgress?: StakeProgressCallback
  ): Promise<StakePosition> {
    const position = this.getPosition(positionId);
    if (!position) {
      throw new Error('Position not found');
    }

    if (!position.ephemeralPubkey) {
      throw new Error('No ephemeral wallet found for this position');
    }

    const lstConfig = LST_TOKENS[position.lstToken];

    try {
      onProgress?.('pending', 'Recovering ephemeral wallet...', 5);

      let solAmountForDerivation = position.solAmount;

      if (position.id.startsWith('unstake_')) {
        const originalStake = this.getStoredPositions().find(
          (p) => p.id.startsWith('stake_') && p.nonce === position.nonce
        );
        if (originalStake) {
          solAmountForDerivation = originalStake.solAmount;
        }
      }

      const ephemeralKeypair = await this.deriveEphemeralKeypair(
        signMessage,
        'stake',
        position.lstToken,
        solAmountForDerivation,
        position.nonce
      );

      if (ephemeralKeypair.publicKey.toBase58() !== position.ephemeralPubkey) {
        throw new Error('Ephemeral wallet mismatch - cannot recover');
      }

      onProgress?.('pending', 'Checking ephemeral wallet balances...', 10);

      const solBalance = await this.getBalanceViaProxy(
        ephemeralKeypair.publicKey
      );
      const lstBalance = await this.getTokenBalanceViaProxy(
        ephemeralKeypair.publicKey,
        lstConfig.mint
      );

      await ghostClient.initialize();

      if (lstBalance > 0) {
        onProgress?.('staked', 'LST found in ephemeral wallet', 50);

        position.lstAmount = lstBalance;
        position.status = 'staked';
        position.error = undefined;
        position.updatedAt = Date.now();
        this.savePosition(position);

        onProgress?.('staked', 'Position recovered - LST is staked', 100);
        return position;
      }

      if (solBalance > LEFTOVER_THRESHOLD) {
        const solAmount = solBalance / LAMPORTS_PER_SOL;

        if (
          position.id.startsWith('stake_') &&
          position.status !== 'unstaking'
        ) {
          onProgress?.(
            'staking',
            `Attempting to stake ${solAmount.toFixed(4)} SOL...`,
            30
          );

          const swapAmount = solBalance - MIN_SOL_FOR_FEES;

          if (swapAmount > 0) {
            try {
              const swapResult = await this.executeSwap(
                ephemeralKeypair,
                SOL_MINT,
                lstConfig.mint,
                swapAmount,
                100,
                onProgress
              );

              position.txSignatures.stake = swapResult.signature;
              position.lstAmount =
                swapResult.outputAmount / Math.pow(10, lstConfig.decimals);
              position.status = 'staked';
              position.error = undefined;
              position.updatedAt = Date.now();
              this.savePosition(position);

              onProgress?.('staked', 'Stake completed!', 100);
              return position;
            } catch (_) {
              // Swap retry failed; fall through to reshield SOL instead
            }
          }
        }

        onProgress?.('reshielding', 'Reshielding SOL to Privacy Cash...', 60);

        const reshieldAmount = solBalance - MIN_SOL_FOR_FEES;
        if (reshieldAmount > 0) {
          const reshieldSig = await this.attemptReshield(
            ghostClient,
            ephemeralKeypair,
            reshieldAmount,
            onProgress
          );

          if (!reshieldSig) {
            throw new Error(
              'Reshield failed after 3 attempts. SOL is safe in ephemeral wallet.'
            );
          }

          position.txSignatures.reshield = reshieldSig;
        }

        position.status = 'completed';
        position.ephemeralPubkey = '';
        position.error = 'Recovered - SOL reshielded';
        position.updatedAt = Date.now();
        this.savePosition(position);

        onProgress?.('completed', 'SOL recovered to Privacy Cash', 100);
        return position;
      }

      onProgress?.('failed', 'No funds found in ephemeral wallet', 100);

      position.status = 'failed';
      position.ephemeralPubkey = '';
      position.error = 'No funds in ephemeral wallet';
      position.updatedAt = Date.now();
      this.savePosition(position);

      return position;
    } catch (error) {
      const errorMessage =
        error instanceof Error ? error.message : 'Unknown error';
      position.error = errorMessage;
      position.updatedAt = Date.now();
      this.savePosition(position);
      throw error;
    }
  }

  private async attemptReshield(
    ghostClient: GhostClientInterface,
    ephemeralKeypair: Keypair,
    amount: number,
    onProgress?: StakeProgressCallback
  ): Promise<string | null> {
    let lastError: Error | null = null;

    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        onProgress?.(
          'reshielding',
          `Reshielding SOL (attempt ${attempt}/3)...`,
          60 + attempt * 10
        );

        const signature = await ghostClient.depositFromKeypair(
          ephemeralKeypair,
          amount,
          (status) => {
            onProgress?.('reshielding', `Reshielding: ${status.message}`, 80);
          }
        );

        return signature;
      } catch (e) {
        lastError = e instanceof Error ? e : new Error('Unknown error');
        if (attempt < 3) {
          await this.delay(RESHIELD_RETRY_DELAY_MS);
        }
      }
    }

    if (lastError) {
      throw lastError;
    }
    return null;
  }

  private async executeSwap(
    ephemeralKeypair: Keypair,
    inputMint: string,
    outputMint: string,
    amount: number,
    slippageBps: number,
    _onProgress?: StakeProgressCallback
  ): Promise<SwapResult> {
    const quoteResponse = await fetch(
      `/api/jupiter/quote?inputMint=${inputMint}&outputMint=${outputMint}&amount=${amount}&slippageBps=${slippageBps}`
    );

    if (!quoteResponse.ok) {
      throw new Error(
        `Failed to get swap quote: ${await quoteResponse.text()}`
      );
    }

    const quote: JupiterQuote = await quoteResponse.json();

    const swapResponse = await fetch('/api/jupiter/swap', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        quoteResponse: quote,
        userPublicKey: ephemeralKeypair.publicKey.toBase58(),
        wrapAndUnwrapSol: true,
        dynamicComputeUnitLimit: true,
        prioritizationFeeLamports: 100000,
      }),
    });

    if (!swapResponse.ok) {
      throw new Error(
        `Failed to get swap transaction: ${await swapResponse.text()}`
      );
    }

    const swapData: JupiterSwapResponse = await swapResponse.json();

    const txBuf = Buffer.from(swapData.swapTransaction, 'base64');
    const tx = VersionedTransaction.deserialize(txBuf);
    tx.sign([ephemeralKeypair]);

    const signature = await this.sendTransactionViaProxy(tx.serialize());
    await this.confirmTransactionViaProxy(signature);

    return {
      signature,
      outputAmount: parseInt(quote.outAmount),
    };
  }

  async stake(
    signMessage: (msg: Uint8Array) => Promise<Uint8Array>,
    ghostClient: GhostClientInterface,
    params: StakeParams,
    onProgress?: StakeProgressCallback
  ): Promise<StakePosition> {
    const lstConfig = LST_TOKENS[params.lstToken];
    const nonce = crypto.randomUUID();

    const position: StakePosition = {
      id: `stake_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      nonce,
      lstToken: params.lstToken,
      lstMint: lstConfig.mint,
      solAmount: params.amount,
      lstAmount: 0,
      lstValue: 0,
      apy: 0,
      ephemeralPubkey: '',
      status: 'pending',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      txSignatures: {},
    };

    this.savePosition(position);

    try {
      onProgress?.('pending', 'Initializing...', 5);

      await ghostClient.initialize();

      const solBalance = await ghostClient.getBalance();
      const { grossAmount } = await calculateGrossAmountForNet(
        params.amount + 0.01
      );

      if (solBalance < grossAmount) {
        throw new Error(
          `Insufficient SOL. Have ${solBalance.toFixed(4)}, need ${grossAmount.toFixed(4)} (including fees)`
        );
      }

      this.savePosition(position);

      onProgress?.('pending', 'Generating ephemeral wallet...', 10);

      const ephemeralKeypair = await this.deriveEphemeralKeypair(
        signMessage,
        'stake',
        params.lstToken,
        params.amount,
        nonce
      );

      position.ephemeralPubkey = ephemeralKeypair.publicKey.toBase58();
      position.updatedAt = Date.now();
      this.savePosition(position);

      onProgress?.('withdrawing', 'Withdrawing SOL from Privacy Cash...', 20);
      position.status = 'withdrawing';
      this.savePosition(position);

      const withdrawSig = await ghostClient.withdrawLamports(
        Math.floor(grossAmount * LAMPORTS_PER_SOL),
        ephemeralKeypair.publicKey.toBase58()
      );

      position.txSignatures.withdraw = withdrawSig;
      position.updatedAt = Date.now();
      this.savePosition(position);

      onProgress?.('withdrawing', 'Waiting for confirmation...', 35);

      let actualBalance = 0;
      for (let i = 1; i <= 10; i++) {
        await this.delay(RETRY_DELAY_MS);
        actualBalance = await this.getBalanceViaProxy(
          ephemeralKeypair.publicKey
        );
        if (actualBalance > 0) break;
      }

      onProgress?.(
        'staking',
        `Swapping SOL to ${params.lstToken}...`,
        50
      );
      position.status = 'staking';
      this.savePosition(position);

      const swapAmount = Math.floor(actualBalance - MIN_SOL_FOR_FEES);

      if (swapAmount <= 0) {
        throw new Error(
          `Insufficient balance in ephemeral wallet. Have ${actualBalance / LAMPORTS_PER_SOL} SOL, need at least 0.005 SOL for fees.`
        );
      }

      const swapResult = await this.executeSwap(
        ephemeralKeypair,
        SOL_MINT,
        lstConfig.mint,
        swapAmount,
        params.slippageBps || 100,
        onProgress
      );

      position.txSignatures.stake = swapResult.signature;
      position.lstAmount =
        swapResult.outputAmount / Math.pow(10, lstConfig.decimals);
      position.updatedAt = Date.now();
      this.savePosition(position);

      onProgress?.('staking', 'Swap confirmed!', 75, swapResult.signature);

      await this.delay(RETRY_DELAY_MS);

      onProgress?.('staked', 'Verifying stake...', 90);

      const lstBalance = await this.getTokenBalanceViaProxy(
        ephemeralKeypair.publicKey,
        lstConfig.mint
      );

      position.lstAmount = lstBalance;
      position.status = 'staked';
      position.updatedAt = Date.now();
      this.savePosition(position);

      onProgress?.('staked', 'Stake complete!', 100);

      return position;
    } catch (error) {
      const errorMessage =
        error instanceof Error ? error.message : 'Unknown error';
      position.status = 'failed';
      position.error = errorMessage;
      position.updatedAt = Date.now();
      this.savePosition(position);
      throw error;
    }
  }

  async unstake(
    signMessage: (msg: Uint8Array) => Promise<Uint8Array>,
    ghostClient: GhostClientInterface,
    params: UnstakeParams,
    onProgress?: StakeProgressCallback
  ): Promise<StakePosition> {
    const originalPosition = this.getPosition(params.positionId);
    if (!originalPosition) {
      throw new Error('Position not found');
    }

    const lstConfig = LST_TOKENS[originalPosition.lstToken];

    const position: StakePosition = {
      id: `unstake_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      nonce: originalPosition.nonce,
      lstToken: originalPosition.lstToken,
      lstMint: lstConfig.mint,
      solAmount: 0,
      lstAmount: params.amount || originalPosition.lstAmount,
      lstValue: 0,
      apy: 0,
      ephemeralPubkey: originalPosition.ephemeralPubkey,
      status: 'pending',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      txSignatures: {},
    };

    this.savePosition(position);

    try {
      onProgress?.('pending', 'Initializing...', 5);

      await ghostClient.initialize();

      onProgress?.('pending', 'Recovering ephemeral wallet...', 10);

      const ephemeralKeypair = await this.deriveEphemeralKeypair(
        signMessage,
        'stake',
        originalPosition.lstToken,
        originalPosition.solAmount,
        originalPosition.nonce
      );

      if (
        ephemeralKeypair.publicKey.toBase58() !== originalPosition.ephemeralPubkey
      ) {
        throw new Error('Ephemeral wallet mismatch - cannot recover position');
      }

      const lstBalance = await this.getTokenBalanceViaProxy(
        ephemeralKeypair.publicKey,
        lstConfig.mint
      );

      if (lstBalance === 0) {
        throw new Error('No LST found in ephemeral wallet');
      }

      const amountToUnstake = params.unstakeAll
        ? lstBalance
        : params.amount || lstBalance;

      const currentSol = await this.getBalanceViaProxy(
        ephemeralKeypair.publicKey
      );
      const needSolForFees = currentSol < MIN_SOL_FOR_FEES;

      if (needSolForFees) {
        onProgress?.('withdrawing', 'Withdrawing SOL for fees...', 15);
        position.status = 'withdrawing';
        this.savePosition(position);

        const solWithdrawSig = await ghostClient.withdrawLamports(
          10_000_000,
          ephemeralKeypair.publicKey.toBase58()
        );

        position.txSignatures.withdraw = solWithdrawSig;

        for (let i = 1; i <= 5; i++) {
          await this.delay(RETRY_DELAY_MS);
          const balance = await this.getBalanceViaProxy(
            ephemeralKeypair.publicKey
          );
          if (balance >= MIN_SOL_FOR_FEES) break;
        }
      }

      onProgress?.(
        'unstaking',
        `Swapping ${originalPosition.lstToken} to SOL...`,
        40
      );
      position.status = 'unstaking';
      this.savePosition(position);

      const swapAmount = Math.floor(
        amountToUnstake * Math.pow(10, lstConfig.decimals)
      );

      const swapResult = await this.executeSwap(
        ephemeralKeypair,
        lstConfig.mint,
        SOL_MINT,
        swapAmount,
        params.slippageBps || 100,
        onProgress
      );

      position.txSignatures.unstake = swapResult.signature;
      position.solAmount = swapResult.outputAmount / LAMPORTS_PER_SOL;
      position.updatedAt = Date.now();
      this.savePosition(position);

      onProgress?.('unstaking', 'Swap confirmed!', 60, swapResult.signature);

      await this.delay(RETRY_DELAY_MS);

      onProgress?.('reshielding', 'Checking for wrapped SOL...', 65);

      try {
        await this.closeWrappedSolAccount(ephemeralKeypair);
      } catch (_) {
        // Wrapped SOL close is non-fatal; proceed with reshield
      }

      onProgress?.('reshielding', 'Checking balance before reshield...', 75);
      position.status = 'reshielding';
      this.savePosition(position);

      let solBalance = 0;
      for (let i = 1; i <= 5; i++) {
        await this.delay(RETRY_DELAY_MS);
        solBalance = await this.getBalanceViaProxy(ephemeralKeypair.publicKey);
        if (solBalance > LEFTOVER_THRESHOLD) break;
      }

      const reshieldAmount = solBalance - MIN_SOL_FOR_FEES;

      if (reshieldAmount > 0) {
        const reshieldSig = await this.attemptReshieldWithConfirmation(
          ghostClient,
          ephemeralKeypair,
          reshieldAmount,
          position,
          onProgress
        );

        if (reshieldSig) {
          position.txSignatures.reshield = reshieldSig;
          position.updatedAt = Date.now();
          this.savePosition(position);

          onProgress?.('reshielding', 'Reshield confirmed!', 95, reshieldSig);
        }
      }

      position.status = 'completed';
      position.completedAt = Date.now();
      position.updatedAt = Date.now();
      this.savePosition(position);

      if (params.unstakeAll || amountToUnstake >= lstBalance * 0.99) {
        originalPosition.status = 'completed';
        originalPosition.ephemeralPubkey = '';
        originalPosition.updatedAt = Date.now();
        this.savePosition(originalPosition);
      }

      onProgress?.('completed', 'Unstake complete!', 100);

      return position;
    } catch (error) {
      const errorMessage =
        error instanceof Error ? error.message : 'Unknown error';
      position.status = 'failed';
      position.error = errorMessage;
      position.updatedAt = Date.now();
      this.savePosition(position);
      throw error;
    }
  }

  private async attemptReshieldWithConfirmation(
    ghostClient: GhostClientInterface,
    ephemeralKeypair: Keypair,
    amount: number,
    position: StakePosition,
    onProgress?: StakeProgressCallback
  ): Promise<string | null> {
    let lastError: Error | null = null;

    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        onProgress?.(
          'reshielding',
          `Reshielding SOL (attempt ${attempt}/3)...`,
          80 + attempt * 3
        );

        const reshieldSig = await ghostClient.depositFromKeypair(
          ephemeralKeypair,
          amount,
          (status) => {
            onProgress?.('reshielding', `Reshielding: ${status.message}`, 85);
          }
        );

        onProgress?.('reshielding', 'Waiting for confirmation...', 90);
        await this.confirmTransactionViaProxy(reshieldSig, RESHIELD_TIMEOUT_MS);

        return reshieldSig;
      } catch (e) {
        lastError = e instanceof Error ? e : new Error('Unknown error');
        if (attempt < 3) {
          await this.delay(RESHIELD_RETRY_DELAY_MS);
        }
      }
    }

    position.status = 'recovery_needed';
    position.updatedAt = Date.now();
    this.savePosition(position);

    throw new Error(
      `Reshield failed after 3 attempts. SOL is safe in ephemeral wallet - use Scan for Lost Funds to recover. Last error: ${lastError?.message}`
    );
  }

  async getPositionValue(
    signMessage: (msg: Uint8Array) => Promise<Uint8Array>,
    position: StakePosition
  ): Promise<{ lstBalance: number; solValue: number }> {
    const lstConfig = LST_TOKENS[position.lstToken];

    const ephemeralKeypair = await this.deriveEphemeralKeypair(
      signMessage,
      'stake',
      position.lstToken,
      position.solAmount,
      position.nonce
    );

    const lstBalance = await this.getTokenBalanceViaProxy(
      ephemeralKeypair.publicKey,
      lstConfig.mint
    );

    let solValue = lstBalance;
    try {
      const quoteResponse = await fetch(
        `/api/jupiter/quote?inputMint=${lstConfig.mint}&outputMint=${SOL_MINT}&amount=${Math.floor(lstBalance * Math.pow(10, lstConfig.decimals))}&slippageBps=50`
      );
      if (quoteResponse.ok) {
        const quote: JupiterQuote = await quoteResponse.json();
        solValue = parseInt(quote.outAmount) / LAMPORTS_PER_SOL;
      }
    } catch (_) {
      // Quote failure is non-fatal; fall back to 1:1 LST:SOL estimate
    }

    return { lstBalance, solValue };
  }
}

export const stakeService = new PrivateStakeService();
