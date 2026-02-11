import {
  Keypair,
  PublicKey,
  Transaction,
  VersionedTransaction,
  LAMPORTS_PER_SOL,
  SystemProgram,
} from '@solana/web3.js';
import {
  getAssociatedTokenAddress,
  createAssociatedTokenAccountInstruction,
  createTransferInstruction,
  TOKEN_PROGRAM_ID,
} from '@solana/spl-token';
import { SOL_MINT } from './tokens';

const RESHIELD_RESERVE_SOL = 0.01;
const MAX_RETRIES = 3;
const RETRY_DELAY_MS = 2000;
const BALANCE_CHECK_INTERVAL_MS = 3000;
const BALANCE_TIMEOUT_MS = 120000;
const JUPITER_SLIPPAGE_BPS = 100;
const JUPITER_PRIORITY_LEVEL = 'high';
const STORAGE_KEY = 'ghost_swap_operations';
const RESHIELD_RETRY_DELAY_MS = 5000;
const RESHIELD_TIMEOUT_MS = 90000;
const PRIVACY_CASH_API = 'https://api3.privacycash.org';

export const SWAP_SUPPORTED_TOKENS = {
  SOL: {
    symbol: 'SOL',
    name: 'Solana',
    mint: 'So11111111111111111111111111111111111111112',
    decimals: 9,
    isNative: true,
    icon: '◎',
  },
  USDC: {
    symbol: 'USDC',
    name: 'USD Coin',
    mint: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
    decimals: 6,
    isNative: false,
    icon: '$',
  },
  USDT: {
    symbol: 'USDT',
    name: 'Tether USD',
    mint: 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB',
    decimals: 6,
    isNative: false,
    icon: '₮',
  },
  ZEC: {
    symbol: 'ZEC',
    name: 'Zcash',
    mint: 'ZECKn4WsbdPVy4S3mDgjanp8DV2GjqMAGjcSZEqvXJf',
    decimals: 8,
    isNative: false,
    icon: 'Ⓩ',
  },
  ORE: {
    symbol: 'ORE',
    name: 'Ore',
    mint: 'oreoU2P8bN6jkk3jbaiVxYnG1dCXcYxwhycK8yMQQTR',
    decimals: 11,
    isNative: false,
    icon: '⛏',
  },
  STORE: {
    symbol: 'stORE',
    name: 'Staked Ore',
    mint: 'storeJruQVNMJPV1rs4SLQKLSQ5YQdWjCZoQDvKrizz',
    decimals: 11,
    isNative: false,
    icon: '/tokens/store.svg',
  },
} as const;

export type SwapToken = keyof typeof SWAP_SUPPORTED_TOKENS;

export interface SwapOperation {
  id: string;
  nonce: string;
  inputToken: SwapToken;
  outputToken: SwapToken;
  inputAmount: number;
  expectedOutputAmount: number;
  status: SwapStatus;
  ephemeralPubkey: string;
  createdAt: number;
  updatedAt: number;
  error?: string;
  txSignatures: {
    withdraw?: string;
    swap?: string;
    reshield?: string;
  };
}

export type SwapStatus =
  | 'pending'
  | 'withdrawing'
  | 'withdrawn'
  | 'swapping'
  | 'swapped'
  | 'reshielding'
  | 'completed'
  | 'failed'
  | 'recovered';

interface JupiterQuote {
  inputMint: string;
  outputMint: string;
  inAmount: string;
  outAmount: string;
  priceImpactPct: string;
  slippageBps: number;
  routePlan: Array<{
    swapInfo: {
      label: string;
      inputMint: string;
      outputMint: string;
    };
    percent: number;
  }>;
}

interface JupiterSwapResponse {
  swapTransaction: string;
  lastValidBlockHeight: number;
  prioritizationFeeLamports?: number;
  dynamicSlippageReport?: {
    slippageBps: number;
    otherAmount: number;
    simulatedIncurredSlippageBps: number;
  };
}

export interface SwapQuote {
  inputToken: SwapToken;
  outputToken: SwapToken;
  inputAmount: number;
  outputAmount: number;
  priceImpact: number;
  route: string[];
  exchangeRate: number;
  minimumReceived: number;
  jupiterQuote: JupiterQuote;
  fees: {
    privacyCashFee: number;
    estimatedTxFee: number;
    actualSwapAmount: number;
    totalSolNeeded: number;
  };
}

interface PreparedSwap {
  quote: SwapQuote;
  swapTransaction: VersionedTransaction;
  lastValidBlockHeight: number;
}

interface GhostClient {
  initialize(): Promise<void>;
  getBalance(): Promise<number>;
  getBalanceSPL(mint: string): Promise<number>;
  withdrawLamports(lamports: number, recipient: string): Promise<string>;
  withdrawSPLRaw(mint: string, amount: number, recipient: string): Promise<string>;
  depositFromKeypair(
    keypair: Keypair,
    lamports: number,
    onStatus?: (status: { phase: string; message: string }) => void
  ): Promise<string>;
  depositSPLFromKeypair(
    keypair: Keypair,
    mint: string,
    amount: number,
    onStatus?: (status: { phase: string; message: string }) => void
  ): Promise<string>;
}

interface FeeCalculation {
  privacyCashWithdrawFee: number;
  swapTxFee: number;
  reshieldTxFee: number;
  totalFees: number;
  actualSwapAmount: number;
}

type RecoveryOption = 'retry' | 'reshield-input' | 'reshield-output' | 'withdraw';

interface PendingOperation extends SwapOperation {
  balances: {
    input: number;
    output: number;
    sol: number;
  };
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

interface PrivacyCashFeeConfig {
  withdraw_fee_rate: number;
  rent_fees: Record<string, number>;
}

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

function getJupiterQuoteUrl(): string {
  if (typeof window !== 'undefined') {
    return '/api/jupiter/quote';
  }
  return 'https://lite-api.jup.ag/swap/v1/quote';
}

function getJupiterSwapUrl(): string {
  if (typeof window !== 'undefined') {
    return '/api/jupiter/swap';
  }
  return 'https://lite-api.jup.ag/swap/v1/swap';
}

export class PrivateSwapService {
  constructor(_rpcUrl?: string) {}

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

  private async confirmTransactionViaProxy(
    signature: string,
    timeout = 60000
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
      await new Promise((r) => setTimeout(r, RETRY_DELAY_MS));
    }
    throw new Error('Transaction confirmation timeout');
  }

  async deriveSwapEphemeralKeypair(
    signMessage: (msg: Uint8Array) => Promise<Uint8Array>,
    inputToken: SwapToken,
    outputToken: SwapToken,
    amount: number,
    nonce: string
  ): Promise<Keypair> {
    const message = `Ghost:swap:${inputToken}:${outputToken}:${amount}:${nonce}`;
    const messageBytes = new TextEncoder().encode(message);
    const signature = await signMessage(messageBytes);
    const signatureBuffer = new Uint8Array(signature).buffer;
    const hashBuffer = await crypto.subtle.digest('SHA-256', signatureBuffer);
    const seed = new Uint8Array(hashBuffer).slice(0, 32);
    return Keypair.fromSeed(seed);
  }

  async calculateTotalFees(
    inputToken: SwapToken,
    outputToken: SwapToken,
    amount: number
  ): Promise<FeeCalculation> {
    const inputInfo = SWAP_SUPPORTED_TOKENS[inputToken];
    const outputInfo = SWAP_SUPPORTED_TOKENS[outputToken];
    const config = await getPrivacyCashFeeConfig();
    const feeRate = config.withdraw_fee_rate;
    const rentFee = config.rent_fees['sol'] || 0.006;

    const privacyCashWithdrawFee = amount * feeRate;
    const swapTxFee = 0.002;
    const reshieldTxFee = rentFee + (outputInfo.isNative ? 0 : 0.002);

    let actualSwapAmount: number;
    if (inputInfo.isNative) {
      const afterPCFee = amount - privacyCashWithdrawFee;
      actualSwapAmount = afterPCFee - RESHIELD_RESERVE_SOL;
    } else {
      actualSwapAmount = amount - privacyCashWithdrawFee;
    }

    const totalFees = privacyCashWithdrawFee + (inputInfo.isNative ? RESHIELD_RESERVE_SOL : 0);

    return {
      privacyCashWithdrawFee,
      swapTxFee,
      reshieldTxFee,
      totalFees,
      actualSwapAmount: Math.max(0, actualSwapAmount),
    };
  }

  getMinimumSwapAmount(inputToken: SwapToken): number {
    const inputInfo = SWAP_SUPPORTED_TOKENS[inputToken];
    if (inputInfo.isNative) {
      return 0.02 + RESHIELD_RESERVE_SOL;
    }
    return 0.5;
  }

  async getQuote(
    inputToken: SwapToken,
    outputToken: SwapToken,
    amount: number,
    slippageBps: number = JUPITER_SLIPPAGE_BPS
  ): Promise<SwapQuote> {
    const inputInfo = SWAP_SUPPORTED_TOKENS[inputToken];
    const outputInfo = SWAP_SUPPORTED_TOKENS[outputToken];
    const fees = await this.calculateTotalFees(inputToken, outputToken, amount);

    if (fees.actualSwapAmount <= 0) {
      throw new Error(
        `Amount too small. Minimum ${this.getMinimumSwapAmount(inputToken).toFixed(4)} ${inputToken} required`
      );
    }

    const inputAmountRaw = Math.floor(fees.actualSwapAmount * Math.pow(10, inputInfo.decimals));
    const quoteUrl = getJupiterQuoteUrl();

    const response = await fetch(
      `${quoteUrl}?inputMint=${inputInfo.mint}&outputMint=${outputInfo.mint}&amount=${inputAmountRaw}&slippageBps=${slippageBps}&restrictIntermediateTokens=true`
    );

    if (!response.ok) {
      const errorText = await response.text();
      throw new Error(`Quote request failed: ${errorText}`);
    }

    const quote: JupiterQuote = await response.json();
    const outputAmount = Number(quote.outAmount) / Math.pow(10, outputInfo.decimals);
    const priceImpact = parseFloat(quote.priceImpactPct);
    const route = quote.routePlan?.map((r) => r.swapInfo.label) || ['Direct'];
    const exchangeRate = outputAmount / fees.actualSwapAmount;
    const minimumReceived = outputAmount * (1 - slippageBps / 10000);

    return {
      inputToken,
      outputToken,
      inputAmount: amount,
      outputAmount,
      priceImpact,
      route,
      exchangeRate,
      minimumReceived,
      jupiterQuote: quote,
      fees: {
        privacyCashFee: fees.privacyCashWithdrawFee,
        estimatedTxFee: fees.swapTxFee + fees.reshieldTxFee,
        actualSwapAmount: fees.actualSwapAmount,
        totalSolNeeded: inputInfo.isNative ? 0 : fees.swapTxFee + fees.reshieldTxFee,
      },
    };
  }

  private async getQuoteForActualAmount(
    inputToken: SwapToken,
    outputToken: SwapToken,
    exactAmount: number,
    slippageBps: number = JUPITER_SLIPPAGE_BPS
  ): Promise<SwapQuote> {
    const inputInfo = SWAP_SUPPORTED_TOKENS[inputToken];
    const outputInfo = SWAP_SUPPORTED_TOKENS[outputToken];
    const inputAmountRaw = Math.floor(exactAmount * Math.pow(10, inputInfo.decimals));
    const quoteUrl = getJupiterQuoteUrl();

    const response = await fetch(
      `${quoteUrl}?inputMint=${inputInfo.mint}&outputMint=${outputInfo.mint}&amount=${inputAmountRaw}&slippageBps=${slippageBps}&restrictIntermediateTokens=true`
    );

    if (!response.ok) {
      const errorText = await response.text();
      throw new Error(`Quote request failed: ${errorText}`);
    }

    const quote: JupiterQuote = await response.json();
    const outputAmount = Number(quote.outAmount) / Math.pow(10, outputInfo.decimals);
    const priceImpact = parseFloat(quote.priceImpactPct);
    const route = quote.routePlan?.map((r) => r.swapInfo.label) || ['Direct'];
    const exchangeRate = outputAmount / exactAmount;
    const minimumReceived = outputAmount * (1 - slippageBps / 10000);

    return {
      inputToken,
      outputToken,
      inputAmount: exactAmount,
      outputAmount,
      priceImpact,
      route,
      exchangeRate,
      minimumReceived,
      jupiterQuote: quote,
      fees: {
        privacyCashFee: 0,
        estimatedTxFee: 0,
        actualSwapAmount: exactAmount,
        totalSolNeeded: 0,
      },
    };
  }

  private async prepareSwapTransaction(
    ephemeralPubkey: PublicKey,
    jupiterQuote: JupiterQuote,
    slippageBps: number = JUPITER_SLIPPAGE_BPS
  ): Promise<{ transaction: VersionedTransaction; lastValidBlockHeight: number }> {
    const swapUrl = getJupiterSwapUrl();

    const response = await fetch(swapUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        quoteResponse: jupiterQuote,
        userPublicKey: ephemeralPubkey.toBase58(),
        wrapAndUnwrapSol: true,
        dynamicComputeUnitLimit: true,
        dynamicSlippage: {
          minBps: Math.floor(slippageBps * 0.5),
          maxBps: slippageBps * 2,
        },
        prioritizationFeeLamports: {
          priorityLevelWithMaxLamports: {
            maxLamports: 1000000,
            priorityLevel: JUPITER_PRIORITY_LEVEL,
          },
        },
        restrictIntermediateTokens: true,
      }),
    });

    if (!response.ok) {
      const errorText = await response.text();
      throw new Error(`Swap transaction build failed: ${errorText}`);
    }

    const data: JupiterSwapResponse = await response.json();
    const txBuffer = Buffer.from(data.swapTransaction, 'base64');
    const transaction = VersionedTransaction.deserialize(txBuffer);

    return {
      transaction,
      lastValidBlockHeight: data.lastValidBlockHeight,
    };
  }

  async executeSwap(
    signMessage: (msg: Uint8Array) => Promise<Uint8Array>,
    ghostClient: GhostClient,
    inputToken: SwapToken,
    outputToken: SwapToken,
    amount: number,
    slippageBps: number = JUPITER_SLIPPAGE_BPS,
    onProgress?: (status: SwapStatus, message: string, progress: number) => void
  ): Promise<SwapOperation> {
    const inputInfo = SWAP_SUPPORTED_TOKENS[inputToken];
    const outputInfo = SWAP_SUPPORTED_TOKENS[outputToken];

    onProgress?.('pending', 'Running pre-flight checks...', 5);

    const fees = await this.calculateTotalFees(inputToken, outputToken, amount);

    if (fees.actualSwapAmount <= 0) {
      throw new Error(
        `Amount too small. Minimum ${this.getMinimumSwapAmount(inputToken).toFixed(4)} ${inputToken} required`
      );
    }

    await ghostClient.initialize();

    const shieldedBalance = inputInfo.isNative
      ? await ghostClient.getBalance()
      : await ghostClient.getBalanceSPL(inputInfo.mint);

    if (shieldedBalance < amount) {
      throw new Error(
        `Insufficient shielded ${inputToken}. Required: ${amount.toFixed(6)}, available: ${shieldedBalance.toFixed(6)}`
      );
    }

    if (!inputInfo.isNative) {
      const solBalance = await ghostClient.getBalance();
      const solNeededPrecheck = 0.008;
      if (solBalance < solNeededPrecheck) {
        throw new Error(
          `Insufficient shielded SOL for transaction fees. Required: ${solNeededPrecheck.toFixed(4)}, available: ${solBalance.toFixed(6)}`
        );
      }
    }

    onProgress?.('pending', 'Generating ephemeral wallet...', 10);

    const nonce = crypto.randomUUID();
    const id = `swap_${Date.now()}_${nonce.slice(0, 8)}`;

    const ephemeralKeypair = await this.deriveSwapEphemeralKeypair(
      signMessage,
      inputToken,
      outputToken,
      amount,
      nonce
    );

    const operation: SwapOperation = {
      id,
      nonce,
      inputToken,
      outputToken,
      inputAmount: amount,
      expectedOutputAmount: 0,
      status: 'pending',
      ephemeralPubkey: ephemeralKeypair.publicKey.toBase58(),
      createdAt: Date.now(),
      updatedAt: Date.now(),
      txSignatures: {},
    };
    this.saveOperation(operation);

    try {
      onProgress?.('pending', 'Getting best swap rate...', 15);

      const quote = await this.getQuote(inputToken, outputToken, amount, slippageBps);
      operation.expectedOutputAmount = quote.outputAmount;
      this.saveOperation(operation);

      onProgress?.('withdrawing', 'Withdrawing to ephemeral wallet...', 20);
      operation.status = 'withdrawing';
      this.saveOperation(operation);

      if (inputInfo.isNative) {
        const sig = await ghostClient.withdrawLamports(
          Math.floor(amount * LAMPORTS_PER_SOL),
          ephemeralKeypair.publicKey.toBase58()
        );
        operation.txSignatures.withdraw = sig;
      } else {
        const solForFees = 0.01;

        await ghostClient.withdrawLamports(
          Math.floor(solForFees * LAMPORTS_PER_SOL),
          ephemeralKeypair.publicKey.toBase58()
        );

        await this.waitForBalance(ephemeralKeypair.publicKey, 'SOL', solForFees * 0.8);

        const sig = await ghostClient.withdrawSPLRaw(
          inputInfo.mint,
          Math.floor(amount * Math.pow(10, inputInfo.decimals)),
          ephemeralKeypair.publicKey.toBase58()
        );
        operation.txSignatures.withdraw = sig;
      }

      onProgress?.('withdrawn', 'Waiting for funds...', 35);
      operation.status = 'withdrawn';
      this.saveOperation(operation);

      const expectedBalance = inputInfo.isNative
        ? amount * 0.8
        : fees.actualSwapAmount * 0.8;

      await this.waitForBalance(ephemeralKeypair.publicKey, inputToken, expectedBalance);

      const actualBalance = await this.getTokenBalance(ephemeralKeypair.publicKey, inputToken);

      onProgress?.('swapping', 'Executing swap...', 50);
      operation.status = 'swapping';
      this.saveOperation(operation);

      let swapAmount: number;
      if (inputInfo.isNative) {
        swapAmount = Math.max(0, actualBalance - RESHIELD_RESERVE_SOL);
      } else {
        swapAmount = actualBalance;
      }

      if (swapAmount <= 0) {
        throw new Error(
          `Insufficient balance for swap after fees. Available: ${actualBalance.toFixed(6)} ${inputToken}`
        );
      }

      const freshQuote = await this.getQuoteForActualAmount(inputToken, outputToken, swapAmount, slippageBps);

      const { transaction, lastValidBlockHeight } = await this.prepareSwapTransaction(
        ephemeralKeypair.publicKey,
        freshQuote.jupiterQuote,
        slippageBps
      );

      transaction.sign([ephemeralKeypair]);

      let swapSig: string;
      try {
        swapSig = await this.sendTransactionWithRetry(transaction, lastValidBlockHeight, ephemeralKeypair);
      } catch {
        const retryQuote = await this.getQuoteForActualAmount(inputToken, outputToken, swapAmount, slippageBps);
        const { transaction: retryTx, lastValidBlockHeight: retryHeight } = await this.prepareSwapTransaction(
          ephemeralKeypair.publicKey,
          retryQuote.jupiterQuote,
          slippageBps
        );
        retryTx.sign([ephemeralKeypair]);
        swapSig = await this.sendTransactionWithRetry(retryTx, retryHeight, ephemeralKeypair);
      }

      operation.txSignatures.swap = swapSig;
      operation.status = 'swapped';
      this.saveOperation(operation);

      onProgress?.('swapped', 'Confirming swap...', 70);

      await this.waitForBalance(
        ephemeralKeypair.publicKey,
        outputToken,
        quote.minimumReceived * 0.9
      );

      try {
        await this.closeWrappedSolAccount(ephemeralKeypair);
      } catch (_) {
        // Wrapped SOL close is non-fatal; reshield proceeds regardless
      }

      const actualOutput = await this.getTokenBalance(ephemeralKeypair.publicKey, outputToken);

      onProgress?.('reshielding', 'Reshielding to Privacy Cash...', 85);
      operation.status = 'reshielding';
      this.saveOperation(operation);

      try {
        const reshieldSig = await this.reshieldFromEphemeral(
          ephemeralKeypair,
          ghostClient,
          outputToken,
          actualOutput
        );
        operation.txSignatures.reshield = reshieldSig;
      } catch (reshieldError) {
        const errorMsg = reshieldError instanceof Error ? reshieldError.message : String(reshieldError);
        operation.status = 'swapped';
        operation.error = `Swap succeeded but reshield failed: ${errorMsg}. Use recovery options to retrieve your ${actualOutput.toFixed(4)} ${outputToken}.`;
        operation.updatedAt = Date.now();
        this.saveOperation(operation);

        throw new Error(
          `Swap completed but reshield failed. Your ${actualOutput.toFixed(4)} ${outputToken} is safe in the ephemeral wallet. Use "Recover Swap" to reshield or withdraw to your wallet.`
        );
      }

      operation.status = 'completed';
      operation.updatedAt = Date.now();
      this.saveOperation(operation);

      onProgress?.('completed', `Swap complete! Received ${actualOutput.toFixed(4)} ${outputToken}`, 100);

      setTimeout(() => this.removeOperation(id), 300000);

      return operation;
    } catch (error) {
      operation.status = 'failed';
      operation.error = error instanceof Error ? error.message : String(error);
      operation.updatedAt = Date.now();
      this.saveOperation(operation);

      onProgress?.('failed', `Swap failed: ${operation.error}`, 0);
      throw error;
    }
  }

  private async sendTransactionWithRetry(
    transaction: VersionedTransaction,
    lastValidBlockHeight: number,
    ephemeralKeypair?: Keypair
  ): Promise<string> {
    let lastError: Error | null = null;

    for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
      try {
        const signature = await this.sendTransactionViaProxy(transaction.serialize());
        await this.confirmTransactionViaProxy(signature);
        return signature;
      } catch (error) {
        lastError = error instanceof Error ? error : new Error(String(error));

        if (attempt < MAX_RETRIES) {
          await new Promise((r) => setTimeout(r, RETRY_DELAY_MS));
        }
      }
    }

    throw lastError || new Error('Transaction failed after maximum retries');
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
        await new Promise((r) => setTimeout(r, RETRY_DELAY_MS));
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

  private async reshieldFromEphemeral(
    ephemeralKeypair: Keypair,
    ghostClient: GhostClient,
    token: SwapToken,
    amount: number
  ): Promise<string> {
    const tokenInfo = SWAP_SUPPORTED_TOKENS[token];
    const solBalance = await this.getBalanceViaProxy(ephemeralKeypair.publicKey);
    const solBalanceSOL = solBalance / LAMPORTS_PER_SOL;

    if (tokenInfo.isNative) {
      const minFeeReserve = 0.003;
      const maxFeeReserve = 0.006;

      let feeReserveLamports = Math.floor(minFeeReserve * LAMPORTS_PER_SOL);
      let reshieldLamports = Math.max(0, solBalance - feeReserveLamports);
      let reshieldAmount = reshieldLamports / LAMPORTS_PER_SOL;

      if (solBalanceSOL < maxFeeReserve + 0.001) {
        feeReserveLamports = Math.floor(maxFeeReserve * LAMPORTS_PER_SOL);
        reshieldLamports = Math.max(0, solBalance - feeReserveLamports);
        reshieldAmount = reshieldLamports / LAMPORTS_PER_SOL;
      }

      if (reshieldAmount <= 0) {
        throw new Error(
          `Insufficient SOL for reshield. Available: ${solBalanceSOL.toFixed(6)} SOL, required for fees: ${minFeeReserve.toFixed(6)}`
        );
      }

      let lastError: Error | null = null;
      for (let attempt = 1; attempt <= 3; attempt++) {
        try {
          const sig = await ghostClient.depositFromKeypair(ephemeralKeypair, reshieldLamports);
          await this.confirmTransactionViaProxy(sig, RESHIELD_TIMEOUT_MS);
          return sig;
        } catch (e) {
          lastError = e instanceof Error ? e : new Error(String(e));
          const errMsg = lastError.message;
          const lamportsMatch = errMsg.match(/insufficient lamports (\d+), need (\d+)/);
          if (lamportsMatch) {
            const have = parseInt(lamportsMatch[1]) / LAMPORTS_PER_SOL;
            const need = parseInt(lamportsMatch[2]) / LAMPORTS_PER_SOL;
            throw new Error(
              `Insufficient SOL for reshield. Available: ${have.toFixed(6)} SOL, required: ${need.toFixed(6)} SOL. Use "Withdraw to Wallet" recovery option.`
            );
          }
          if (attempt < 3) {
            await new Promise((r) => setTimeout(r, RESHIELD_RETRY_DELAY_MS));
          }
        }
      }
      throw lastError || new Error('Reshield failed after 3 attempts');
    }

    const minSolForFees = 0.003;

    if (solBalanceSOL < minSolForFees) {
      throw new Error(
        `Insufficient SOL for reshield fees. Available: ${solBalanceSOL.toFixed(6)} SOL, required: ${minSolForFees.toFixed(6)} SOL. Use "Withdraw to Wallet" recovery option to retrieve your ${amount.toFixed(4)} ${token}.`
      );
    }

    let lastSplError: Error | null = null;
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        const tokenReshieldSig = await ghostClient.depositSPLFromKeypair(
          ephemeralKeypair,
          tokenInfo.mint,
          Math.floor(amount * Math.pow(10, tokenInfo.decimals))
        );
        await this.confirmTransactionViaProxy(tokenReshieldSig, RESHIELD_TIMEOUT_MS);

        const finalSolBalance = await this.getBalanceViaProxy(ephemeralKeypair.publicKey);
        if (finalSolBalance > 5_000_000) {
          try {
            await ghostClient.depositFromKeypair(ephemeralKeypair, finalSolBalance - 50_000);
          } catch (_) {
            // Leftover SOL sweep is non-fatal; funds remain in ephemeral wallet
          }
        }

        return tokenReshieldSig;
      } catch (e) {
        lastSplError = e instanceof Error ? e : new Error(String(e));
        const errMsg = lastSplError.message;
        const lamportsMatch = errMsg.match(/insufficient lamports (\d+), need (\d+)/);
        if (lamportsMatch) {
          const have = parseInt(lamportsMatch[1]) / LAMPORTS_PER_SOL;
          const need = parseInt(lamportsMatch[2]) / LAMPORTS_PER_SOL;
          throw new Error(
            `Insufficient SOL for reshield fees. Available: ${have.toFixed(6)} SOL, required: ${need.toFixed(6)} SOL. Use "Withdraw to Wallet" recovery option to retrieve your ${amount.toFixed(4)} ${token}.`
          );
        }
        if (attempt < 3) {
          await new Promise((r) => setTimeout(r, RESHIELD_RETRY_DELAY_MS));
        }
      }
    }
    throw lastSplError || new Error('Reshield failed after 3 attempts');
  }

  private async waitForBalance(
    pubkey: PublicKey,
    token: SwapToken,
    minAmount: number
  ): Promise<void> {
    const startTime = Date.now();

    await new Promise((r) => setTimeout(r, 5000));

    while (Date.now() - startTime < BALANCE_TIMEOUT_MS) {
      try {
        const balance = await this.getTokenBalance(pubkey, token);

        if (balance >= minAmount) {
          return;
        }

        if (balance > 0 && balance >= minAmount * 0.9) {
          return;
        }
      } catch (_) {
        // Balance check failure during polling is non-fatal; retry on next interval
      }

      await new Promise((r) => setTimeout(r, BALANCE_CHECK_INTERVAL_MS));
    }

    const finalBalance = await this.getTokenBalance(pubkey, token);
    if (finalBalance > 0) {
      return;
    }

    throw new Error(`Timeout waiting for ${token} balance`);
  }

  private async getTokenBalance(pubkey: PublicKey, token: SwapToken): Promise<number> {
    const tokenInfo = SWAP_SUPPORTED_TOKENS[token];

    if (tokenInfo.isNative) {
      const balance = await this.getBalanceViaProxy(pubkey);
      return balance / LAMPORTS_PER_SOL;
    }

    try {
      return await this.getTokenBalanceViaProxy(pubkey, tokenInfo.mint);
    } catch {
      return 0;
    }
  }

  async recoverSwap(
    signMessage: (msg: Uint8Array) => Promise<Uint8Array>,
    operationId: string,
    ghostClient: GhostClient,
    option: RecoveryOption,
    withdrawAddress?: string,
    onProgress?: (message: string) => void
  ): Promise<string> {
    const operation = this.getOperation(operationId);
    if (!operation) {
      throw new Error('Operation not found');
    }

    onProgress?.('Regenerating ephemeral wallet...');

    const ephemeralKeypair = await this.deriveSwapEphemeralKeypair(
      signMessage,
      operation.inputToken,
      operation.outputToken,
      operation.inputAmount,
      operation.nonce
    );

    const inputBalance = await this.getTokenBalance(ephemeralKeypair.publicKey, operation.inputToken);
    const outputBalance = await this.getTokenBalance(ephemeralKeypair.publicKey, operation.outputToken);
    const solBalance = await this.getTokenBalance(ephemeralKeypair.publicKey, 'SOL');

    onProgress?.(
      `Found: ${inputBalance.toFixed(4)} ${operation.inputToken}, ${outputBalance.toFixed(4)} ${operation.outputToken}, ${solBalance.toFixed(4)} SOL`
    );

    if (inputBalance === 0 && outputBalance === 0 && solBalance < 0.001) {
      this.removeOperation(operationId);
      throw new Error('No funds available to recover');
    }

    let signature: string;

    switch (option) {
      case 'retry':
        if (inputBalance > 0) {
          onProgress?.('Retrying swap...');
          const quote = await this.getQuote(operation.inputToken, operation.outputToken, inputBalance);
          const { transaction, lastValidBlockHeight } = await this.prepareSwapTransaction(
            ephemeralKeypair.publicKey,
            quote.jupiterQuote
          );
          transaction.sign([ephemeralKeypair]);
          signature = await this.sendTransactionWithRetry(transaction, lastValidBlockHeight, ephemeralKeypair);

          await this.waitForBalance(ephemeralKeypair.publicKey, operation.outputToken, quote.outputAmount * 0.9);

          try {
            await this.closeWrappedSolAccount(ephemeralKeypair);
          } catch (_) {
            // Wrapped SOL close is non-fatal; reshield proceeds regardless
          }

          const newOutput = await this.getTokenBalance(ephemeralKeypair.publicKey, operation.outputToken);

          onProgress?.(`Reshielding ${newOutput.toFixed(4)} ${operation.outputToken}...`);
          await this.reshieldFromEphemeral(ephemeralKeypair, ghostClient, operation.outputToken, newOutput);
        } else if (outputBalance > 0) {
          onProgress?.('Reshielding output...');
          signature = await this.reshieldFromEphemeral(
            ephemeralKeypair,
            ghostClient,
            operation.outputToken,
            outputBalance
          );
        } else {
          throw new Error('No funds available to retry');
        }
        break;

      case 'reshield-input':
        if (inputBalance === 0) {
          throw new Error('No input token available to reshield');
        }
        onProgress?.(`Reshielding ${inputBalance.toFixed(4)} ${operation.inputToken}...`);
        signature = await this.reshieldFromEphemeral(
          ephemeralKeypair,
          ghostClient,
          operation.inputToken,
          inputBalance
        );
        break;

      case 'reshield-output':
        if (outputBalance === 0) {
          throw new Error('No output token available to reshield');
        }
        onProgress?.(`Reshielding ${outputBalance.toFixed(4)} ${operation.outputToken}...`);
        signature = await this.reshieldFromEphemeral(
          ephemeralKeypair,
          ghostClient,
          operation.outputToken,
          outputBalance
        );
        break;

      case 'withdraw':
        if (!withdrawAddress) {
          throw new Error('Withdraw address is required');
        }

        if (solBalance > 0.001) {
          onProgress?.(`Withdrawing ${solBalance.toFixed(6)} SOL...`);
          signature = await this.transferFromEphemeral(ephemeralKeypair, withdrawAddress, 'SOL', solBalance);
        } else if (outputBalance > 0) {
          onProgress?.(`Withdrawing ${outputBalance.toFixed(4)} ${operation.outputToken}...`);
          signature = await this.transferFromEphemeral(
            ephemeralKeypair,
            withdrawAddress,
            operation.outputToken,
            outputBalance
          );
        } else if (inputBalance > 0) {
          onProgress?.(`Withdrawing ${inputBalance.toFixed(4)} ${operation.inputToken}...`);
          signature = await this.transferFromEphemeral(
            ephemeralKeypair,
            withdrawAddress,
            operation.inputToken,
            inputBalance
          );
        } else {
          throw new Error('No funds available to withdraw');
        }
        break;

      default:
        throw new Error(`Invalid recovery option: ${option}`);
    }

    operation.status = 'recovered';
    operation.updatedAt = Date.now();
    this.saveOperation(operation);

    setTimeout(() => this.removeOperation(operationId), 60000);

    onProgress?.('Recovery complete!');
    return signature;
  }

  private async transferFromEphemeral(
    ephemeralKeypair: Keypair,
    recipient: string,
    token: SwapToken,
    amount: number
  ): Promise<string> {
    const tokenInfo = SWAP_SUPPORTED_TOKENS[token];
    const recipientPubkey = new PublicKey(recipient);

    if (tokenInfo.isNative) {
      const balance = await this.getBalanceViaProxy(ephemeralKeypair.publicKey);
      const fee = 5000;
      const sendAmount = Math.max(0, balance - fee);

      if (sendAmount <= 0) {
        throw new Error('Insufficient balance for transfer after fees');
      }

      const { blockhash } = await this.getLatestBlockhashViaProxy();
      const finalTx = new Transaction({
        recentBlockhash: blockhash,
        feePayer: ephemeralKeypair.publicKey,
      }).add(
        SystemProgram.transfer({
          fromPubkey: ephemeralKeypair.publicKey,
          toPubkey: recipientPubkey,
          lamports: sendAmount,
        })
      );
      finalTx.sign(ephemeralKeypair);

      return await this.sendTransactionViaProxy(finalTx.serialize());
    }

    const mintPubkey = new PublicKey(tokenInfo.mint);
    const fromATA = await getAssociatedTokenAddress(mintPubkey, ephemeralKeypair.publicKey);
    const toATA = await getAssociatedTokenAddress(mintPubkey, recipientPubkey);

    const tx = new Transaction();

    const toATAInfo = await this.rpcCall<{ value: unknown } | null>('getAccountInfo', [
      toATA.toBase58(),
      { encoding: 'base64' },
    ]);
    if (!toATAInfo?.value) {
      tx.add(
        createAssociatedTokenAccountInstruction(
          ephemeralKeypair.publicKey,
          toATA,
          recipientPubkey,
          mintPubkey
        )
      );
    }

    tx.add(
      createTransferInstruction(
        fromATA,
        toATA,
        ephemeralKeypair.publicKey,
        Math.floor(amount * Math.pow(10, tokenInfo.decimals))
      )
    );

    const { blockhash } = await this.getLatestBlockhashViaProxy();
    tx.recentBlockhash = blockhash;
    tx.feePayer = ephemeralKeypair.publicKey;
    tx.sign(ephemeralKeypair);

    return await this.sendTransactionViaProxy(tx.serialize());
  }

  async getPendingOperations(
    signMessage: (msg: Uint8Array) => Promise<Uint8Array>
  ): Promise<PendingOperation[]> {
    const operations = this.getAllOperations();
    const pending: PendingOperation[] = [];

    for (const op of operations) {
      if (['completed', 'recovered'].includes(op.status)) {
        continue;
      }

      try {
        const ephemeralKeypair = await this.deriveSwapEphemeralKeypair(
          signMessage,
          op.inputToken,
          op.outputToken,
          op.inputAmount,
          op.nonce
        );

        const inputBalance = await this.getTokenBalance(ephemeralKeypair.publicKey, op.inputToken);
        const outputBalance = await this.getTokenBalance(ephemeralKeypair.publicKey, op.outputToken);
        const solBalance = await this.getTokenBalance(ephemeralKeypair.publicKey, 'SOL');

        if (inputBalance > 0 || outputBalance > 0 || solBalance > 0.001) {
          pending.push({
            ...op,
            balances: { input: inputBalance, output: outputBalance, sol: solBalance },
          });
        } else {
          this.removeOperation(op.id);
        }
      } catch (_) {
        // Skip operations that fail to derive; they may have stale nonces
      }
    }

    return pending;
  }

  private saveOperation(op: SwapOperation): void {
    if (typeof window === 'undefined') {
      return;
    }
    const ops = this.getAllOperations();
    const index = ops.findIndex((o) => o.id === op.id);
    if (index >= 0) {
      ops[index] = op;
    } else {
      ops.push(op);
    }
    localStorage.setItem(STORAGE_KEY, JSON.stringify(ops));
  }

  getOperation(id: string): SwapOperation | null {
    const ops = this.getAllOperations();
    return ops.find((o) => o.id === id) || null;
  }

  getAllOperations(): SwapOperation[] {
    if (typeof window === 'undefined') {
      return [];
    }
    const data = localStorage.getItem(STORAGE_KEY);
    return data ? JSON.parse(data) : [];
  }

  private removeOperation(id: string): void {
    if (typeof window === 'undefined') {
      return;
    }
    const ops = this.getAllOperations().filter((o) => o.id !== id);
    localStorage.setItem(STORAGE_KEY, JSON.stringify(ops));
  }
}
