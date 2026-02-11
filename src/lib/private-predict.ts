import { Connection, Keypair, PublicKey, Transaction, VersionedTransaction } from '@solana/web3.js';
import { getJupiterPredictClient } from './jupiter-predict';
import { SOL_MINT, USDC_MINT } from './tokens';
import type {
  CreateOrderRequest,
  PrivatePredictOperation,
  PrivatePredictOperationStatus,
} from '@/types/prediction';

const STORAGE_KEY = 'ghost_private_predict_operations';
const PRIVACY_CASH_FEE_RATE = 0.0035;
const FEE_BUFFER_MULTIPLIER = 1.8;
const MIN_SOL_FOR_TX = 0.01;
const ORDER_POLL_INTERVAL_MS = 2000;
const ORDER_POLL_MAX_ATTEMPTS = 60;
const MIN_SOL_FOR_RESHIELD = 5_000_000;
const RESHIELD_TX_RESERVE = 50_000;

export type ProgressCallback = (
  status: PrivatePredictOperationStatus,
  message: string,
  progress: number
) => void;

export interface TradeParams {
  marketId: string;
  eventId: string;
  isYes: boolean;
  isBuy: boolean;
  usdAmount: number;
  contracts: number;
  maxPriceUsd: number;
  slippageBps: number;
}

export interface GhostClientInterface {
  getBalance(): Promise<number>;
  getBalanceSPL(mint: string): Promise<number>;
  withdrawSPLRaw(mint: string, destination: PublicKey, amount: number): Promise<string>;
  withdrawLamports(destination: PublicKey, amount: number): Promise<string>;
  depositFromKeypair(
    keypair: Keypair,
    mint: string,
    amount: number,
    userPubkey: PublicKey,
    signatureHex: string
  ): Promise<string>;
}

interface FeeCalculation {
  privacyCashFee: number;
  estimatedTxFee: number;
  totalFee: number;
  actualTradeAmount: number;
  minSolRequired: number;
}

export class PrivatePredictService {
  private readonly connection: Connection;
  private readonly client = getJupiterPredictClient();

  constructor(connection: Connection) {
    this.connection = connection;
  }

  async deriveEphemeralKeypair(
    signMessage: (msg: Uint8Array) => Promise<Uint8Array>,
    marketId: string,
    isYes: boolean,
    amount: number,
    nonce: string
  ): Promise<Keypair> {
    const side = isYes ? 'yes' : 'no';
    const message = `Ghost:predict:${marketId}:${side}:${amount}:${nonce}`;
    const messageBytes = new TextEncoder().encode(message);
    const signature = await signMessage(messageBytes);
    const signatureBuffer = new Uint8Array(signature).buffer;
    const hashBuffer = await crypto.subtle.digest('SHA-256', signatureBuffer);
    const seed = new Uint8Array(hashBuffer).slice(0, 32);
    return Keypair.fromSeed(seed);
  }

  calculateFees(usdAmount: number): FeeCalculation {
    const privacyCashFee = usdAmount * PRIVACY_CASH_FEE_RATE;
    const baseTxFee = 0.005;
    const estimatedTxFee = baseTxFee * 2 * FEE_BUFFER_MULTIPLIER;
    const totalFee = privacyCashFee;
    const actualTradeAmount = usdAmount - privacyCashFee;
    const minSolRequired = estimatedTxFee + MIN_SOL_FOR_TX;

    return {
      privacyCashFee,
      estimatedTxFee,
      totalFee,
      actualTradeAmount,
      minSolRequired,
    };
  }

  private getStoredOperations(): PrivatePredictOperation[] {
    if (typeof window === 'undefined') return [];
    const stored = localStorage.getItem(STORAGE_KEY);
    if (!stored) return [];
    try {
      return JSON.parse(stored) as PrivatePredictOperation[];
    } catch {
      return [];
    }
  }

  private saveOperation(operation: PrivatePredictOperation): void {
    if (typeof window === 'undefined') return;
    const operations = this.getStoredOperations();
    const existingIndex = operations.findIndex(op => op.id === operation.id);
    if (existingIndex >= 0) {
      operations[existingIndex] = operation;
    } else {
      operations.push(operation);
    }
    localStorage.setItem(STORAGE_KEY, JSON.stringify(operations));
  }

  private removeOperation(operationId: string): void {
    if (typeof window === 'undefined') return;
    const operations = this.getStoredOperations().filter(op => op.id !== operationId);
    localStorage.setItem(STORAGE_KEY, JSON.stringify(operations));
  }

  getOperation(operationId: string): PrivatePredictOperation | null {
    return this.getStoredOperations().find(op => op.id === operationId) ?? null;
  }

  getPendingOperations(): PrivatePredictOperation[] {
    return this.getStoredOperations().filter(
      op => op.status !== 'completed' && op.status !== 'failed'
    );
  }

  async executeTrade(
    signMessage: (msg: Uint8Array) => Promise<Uint8Array>,
    ghostClient: GhostClientInterface,
    params: TradeParams,
    onProgress?: ProgressCallback
  ): Promise<PrivatePredictOperation> {
    const operationId = `predict_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const nonce = crypto.randomUUID();

    const operation: PrivatePredictOperation = {
      id: operationId,
      nonce,
      status: 'pending',
      marketId: params.marketId,
      eventId: params.eventId,
      isYes: params.isYes,
      isBuy: params.isBuy,
      inputAmount: params.usdAmount,
      contracts: params.contracts,
      maxPriceUsd: params.maxPriceUsd,
      slippageBps: params.slippageBps,
      ephemeralPubkey: '',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      txSignatures: {},
      fees: {
        privacyCashFee: 0,
        protocolFee: 0,
        venueFee: 0,
        totalFee: 0,
      },
    };

    try {
      onProgress?.('pending', 'Checking balances...', 5);

      const fees = this.calculateFees(params.usdAmount);
      operation.fees.privacyCashFee = fees.privacyCashFee;
      operation.fees.totalFee = fees.totalFee;

      const usdcBalance = await ghostClient.getBalanceSPL(USDC_MINT);
      if (usdcBalance < params.usdAmount) {
        throw new Error(
          `Insufficient shielded USDC: ${usdcBalance.toFixed(2)} available, ${params.usdAmount.toFixed(2)} required`
        );
      }

      const solBalance = await ghostClient.getBalance();
      if (solBalance < fees.minSolRequired) {
        throw new Error(
          `Insufficient SOL for fees: ${solBalance.toFixed(4)} available, ${fees.minSolRequired.toFixed(4)} required`
        );
      }

      this.saveOperation(operation);

      onProgress?.('pending', 'Generating ephemeral wallet...', 10);

      const ephemeralKeypair = await this.deriveEphemeralKeypair(
        signMessage,
        params.marketId,
        params.isYes,
        params.usdAmount,
        nonce
      );

      operation.ephemeralPubkey = ephemeralKeypair.publicKey.toBase58();
      operation.updatedAt = Date.now();
      this.saveOperation(operation);

      onProgress?.('withdrawing', 'Withdrawing USDC to ephemeral wallet...', 20);
      operation.status = 'withdrawing';
      operation.updatedAt = Date.now();
      this.saveOperation(operation);

      const withdrawSig = await ghostClient.withdrawSPLRaw(
        USDC_MINT,
        ephemeralKeypair.publicKey,
        params.usdAmount
      );

      operation.txSignatures.withdraw = withdrawSig;
      operation.updatedAt = Date.now();
      this.saveOperation(operation);

      onProgress?.('withdrawing', 'Waiting for USDC confirmation...', 30);
      await this.waitForBalance(
        ephemeralKeypair.publicKey,
        USDC_MINT,
        fees.actualTradeAmount * 0.9,
        60000
      );

      onProgress?.('withdrawing', 'Withdrawing SOL for fees...', 35);
      await ghostClient.withdrawLamports(ephemeralKeypair.publicKey, fees.minSolRequired);

      await this.waitForSolBalance(ephemeralKeypair.publicKey, MIN_SOL_FOR_TX, 30000);

      onProgress?.('trading', 'Creating order...', 45);
      operation.status = 'trading';
      operation.updatedAt = Date.now();
      this.saveOperation(operation);

      const orderRequest: CreateOrderRequest = {
        ownerPubkey: ephemeralKeypair.publicKey.toBase58(),
        marketId: params.marketId,
        isYes: params.isYes,
        isBuy: params.isBuy,
        contracts: params.contracts,
        maxBuyPriceUsd: params.isBuy ? params.maxPriceUsd : undefined,
        minSellPriceUsd: !params.isBuy ? Math.floor(params.maxPriceUsd * 0.98) : undefined,
      };

      const orderResponse = await this.client.createOrder(orderRequest);

      if (!orderResponse.transaction) {
        throw new Error('No transaction returned from prediction API');
      }

      operation.fees.protocolFee = parseFloat(orderResponse.order.estimatedProtocolFeeUsd) / 1_000_000;
      operation.fees.venueFee = parseFloat(orderResponse.order.estimatedVenueFeeUsd) / 1_000_000;
      operation.fees.totalFee = operation.fees.privacyCashFee + operation.fees.protocolFee + operation.fees.venueFee;
      operation.orderPubkey = orderResponse.order.orderPubkey ?? undefined;
      operation.positionPubkey = orderResponse.order.positionPubkey;
      operation.updatedAt = Date.now();
      this.saveOperation(operation);

      onProgress?.('trading', 'Signing transaction...', 55);

      const signedTx = this.signTransaction(
        Buffer.from(orderResponse.transaction, 'base64'),
        ephemeralKeypair
      );

      onProgress?.('trading', 'Submitting transaction...', 65);

      const tradeSig = await this.connection.sendRawTransaction(signedTx.serialize(), {
        skipPreflight: true,
        maxRetries: 3,
      });

      operation.txSignatures.trade = tradeSig;
      operation.updatedAt = Date.now();
      this.saveOperation(operation);

      onProgress?.('trading', 'Confirming transaction...', 75);

      const confirmation = await this.connection.confirmTransaction({
        signature: tradeSig,
        blockhash: orderResponse.txMeta?.blockhash ?? '',
        lastValidBlockHeight: orderResponse.txMeta?.lastValidBlockHeight ?? 0,
      });

      if (confirmation.value.err) {
        throw new Error(`Transaction failed: ${JSON.stringify(confirmation.value.err)}`);
      }

      onProgress?.('monitoring', 'Monitoring order status...', 85);
      operation.status = 'monitoring';
      operation.updatedAt = Date.now();
      this.saveOperation(operation);

      if (operation.orderPubkey) {
        const finalOrder = await this.client.pollOrderStatus(
          operation.orderPubkey,
          ORDER_POLL_MAX_ATTEMPTS,
          ORDER_POLL_INTERVAL_MS,
          (order) => {
            onProgress?.(
              'monitoring',
              `Order ${order.status}: ${order.filledContracts}/${order.contracts} contracts filled`,
              85
            );
          }
        );

        operation.filledContracts = parseInt(finalOrder.filledContracts, 10);
        operation.avgFillPriceUsd = parseFloat(finalOrder.avgFillPriceUsd);

        if (finalOrder.status === 'failed') {
          throw new Error('Order failed to fill');
        }
      }

      onProgress?.('completed', 'Trade completed successfully!', 100);
      operation.status = 'completed';
      operation.updatedAt = Date.now();
      this.saveOperation(operation);

      setTimeout(() => this.removeOperation(operationId), 5 * 60 * 1000);

      return operation;
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Unknown error occurred';
      operation.status = 'failed';
      operation.error = errorMessage;
      operation.updatedAt = Date.now();
      this.saveOperation(operation);

      if (operation.txSignatures.withdraw && !operation.txSignatures.trade) {
        operation.status = 'recovery_needed';
        this.saveOperation(operation);
      }

      throw error;
    }
  }

  async closePosition(
    signMessage: (msg: Uint8Array) => Promise<Uint8Array>,
    ghostClient: GhostClientInterface,
    userPubkey: PublicKey,
    signatureHex: string,
    positionPubkey: string,
    minSellPriceUsd: number,
    onProgress?: ProgressCallback
  ): Promise<PrivatePredictOperation> {
    onProgress?.('pending', 'Getting position details...', 10);

    const storedOp = this.getStoredOperations().find(op => op.positionPubkey === positionPubkey);

    if (!storedOp) {
      throw new Error('Original operation not found for this position');
    }

    onProgress?.('pending', 'Regenerating ephemeral wallet...', 20);

    const ephemeralKeypair = await this.deriveEphemeralKeypair(
      signMessage,
      storedOp.marketId,
      storedOp.isYes,
      storedOp.inputAmount,
      storedOp.nonce
    );

    const position = await this.client.getPosition(positionPubkey);
    const ephemeralPubkey = new PublicKey(position.ownerPubkey);

    if (!ephemeralKeypair.publicKey.equals(ephemeralPubkey)) {
      throw new Error('Ephemeral keypair mismatch');
    }

    onProgress?.('trading', 'Closing position...', 40);

    const closeResponse = await this.client.closePosition(
      positionPubkey,
      ephemeralKeypair.publicKey.toBase58(),
      minSellPriceUsd
    );

    if (!closeResponse.transaction) {
      throw new Error('No transaction returned for position close');
    }

    const signedTx = this.signTransaction(
      Buffer.from(closeResponse.transaction, 'base64'),
      ephemeralKeypair
    );

    onProgress?.('trading', 'Submitting close transaction...', 60);

    const closeSig = await this.connection.sendRawTransaction(signedTx.serialize(), {
      skipPreflight: true,
      maxRetries: 3,
    });

    await this.connection.confirmTransaction({
      signature: closeSig,
      blockhash: closeResponse.txMeta?.blockhash ?? '',
      lastValidBlockHeight: closeResponse.txMeta?.lastValidBlockHeight ?? 0,
    });

    onProgress?.('monitoring', 'Waiting for proceeds...', 75);

    const usdcBalance = await this.waitForBalance(
      ephemeralKeypair.publicKey,
      USDC_MINT,
      0.01,
      60000
    );

    onProgress?.('completed', 'Reshielding proceeds...', 90);

    const reshieldSig = await ghostClient.depositFromKeypair(
      ephemeralKeypair,
      USDC_MINT,
      usdcBalance,
      userPubkey,
      signatureHex
    );

    await this.reshieldRemainingSol(ghostClient, ephemeralKeypair, userPubkey, signatureHex, onProgress);

    onProgress?.('completed', 'Position closed and reshielded!', 100);

    storedOp.status = 'completed';
    storedOp.txSignatures.reshield = reshieldSig;
    storedOp.updatedAt = Date.now();
    this.saveOperation(storedOp);

    return storedOp;
  }

  async claimWinnings(
    signMessage: (msg: Uint8Array) => Promise<Uint8Array>,
    ghostClient: GhostClientInterface,
    userPubkey: PublicKey,
    signatureHex: string,
    positionPubkey: string,
    onProgress?: ProgressCallback
  ): Promise<{ signature: string; payoutUsd: number }> {
    onProgress?.('pending', 'Getting position details...', 10);

    const position = await this.client.getPosition(positionPubkey);

    if (!position.claimable) {
      throw new Error('Position is not claimable');
    }

    const storedOp = this.getStoredOperations().find(op => op.positionPubkey === positionPubkey);

    if (!storedOp) {
      throw new Error('Original operation not found for this position');
    }

    onProgress?.('pending', 'Regenerating ephemeral wallet...', 20);

    const ephemeralKeypair = await this.deriveEphemeralKeypair(
      signMessage,
      storedOp.marketId,
      storedOp.isYes,
      storedOp.inputAmount,
      storedOp.nonce
    );

    onProgress?.('trading', 'Claiming winnings...', 40);

    const claimResponse = await this.client.claimPosition(
      positionPubkey,
      ephemeralKeypair.publicKey.toBase58()
    );

    const signedTx = this.signTransaction(
      Buffer.from(claimResponse.transaction, 'base64'),
      ephemeralKeypair
    );

    onProgress?.('trading', 'Submitting claim transaction...', 60);

    const claimSig = await this.connection.sendRawTransaction(signedTx.serialize(), {
      skipPreflight: true,
      maxRetries: 3,
    });

    await this.connection.confirmTransaction({
      signature: claimSig,
      blockhash: claimResponse.txMeta.blockhash,
      lastValidBlockHeight: claimResponse.txMeta.lastValidBlockHeight,
    });

    onProgress?.('monitoring', 'Waiting for payout...', 75);

    const payoutAmount = parseFloat(claimResponse.position.payoutAmountUsd) / 1_000_000;

    const usdcBalance = await this.waitForBalance(
      ephemeralKeypair.publicKey,
      USDC_MINT,
      payoutAmount * 0.9,
      60000
    );

    onProgress?.('completed', 'Reshielding winnings...', 90);

    const reshieldSig = await ghostClient.depositFromKeypair(
      ephemeralKeypair,
      USDC_MINT,
      usdcBalance,
      userPubkey,
      signatureHex
    );

    await this.reshieldRemainingSol(ghostClient, ephemeralKeypair, userPubkey, signatureHex, onProgress);

    onProgress?.('completed', 'Winnings claimed and reshielded!', 100);

    storedOp.status = 'completed';
    storedOp.txSignatures.reshield = reshieldSig;
    storedOp.updatedAt = Date.now();
    this.saveOperation(storedOp);

    return {
      signature: claimSig,
      payoutUsd: usdcBalance,
    };
  }

  async recoverFunds(
    signMessage: (msg: Uint8Array) => Promise<Uint8Array>,
    ghostClient: GhostClientInterface,
    userPubkey: PublicKey,
    signatureHex: string,
    operationId: string,
    onProgress?: ProgressCallback
  ): Promise<string> {
    const operation = this.getOperation(operationId);
    if (!operation) {
      throw new Error('Operation not found');
    }

    onProgress?.('pending', 'Regenerating ephemeral wallet...', 20);

    const ephemeralKeypair = await this.deriveEphemeralKeypair(
      signMessage,
      operation.marketId,
      operation.isYes,
      operation.inputAmount,
      operation.nonce
    );

    onProgress?.('pending', 'Checking ephemeral wallet balances...', 40);

    const usdcBalance = await this.getTokenBalance(ephemeralKeypair.publicKey, USDC_MINT);

    if (usdcBalance < 0.01) {
      throw new Error('No USDC found in ephemeral wallet');
    }

    onProgress?.('completed', `Reshielding ${usdcBalance.toFixed(2)} USDC...`, 70);

    const reshieldSig = await ghostClient.depositFromKeypair(
      ephemeralKeypair,
      USDC_MINT,
      usdcBalance,
      userPubkey,
      signatureHex
    );

    await this.reshieldRemainingSol(ghostClient, ephemeralKeypair, userPubkey, signatureHex, onProgress);

    operation.status = 'completed';
    operation.txSignatures.reshield = reshieldSig;
    operation.updatedAt = Date.now();
    this.saveOperation(operation);

    onProgress?.('completed', 'Recovery complete!', 100);

    return reshieldSig;
  }

  private signTransaction(
    txBuffer: Buffer,
    keypair: Keypair
  ): Transaction | VersionedTransaction {
    try {
      const versionedTx = VersionedTransaction.deserialize(txBuffer);
      versionedTx.sign([keypair]);
      return versionedTx;
    } catch {
      const legacyTx = Transaction.from(txBuffer);
      legacyTx.partialSign(keypair);
      return legacyTx;
    }
  }

  private async reshieldRemainingSol(
    ghostClient: GhostClientInterface,
    ephemeralKeypair: Keypair,
    userPubkey: PublicKey,
    signatureHex: string,
    onProgress?: ProgressCallback
  ): Promise<void> {
    const finalSolBalance = await this.connection.getBalance(ephemeralKeypair.publicKey);

    if (finalSolBalance > MIN_SOL_FOR_RESHIELD) {
      onProgress?.('completed', 'Reshielding remaining SOL...', 95);
      await ghostClient.depositFromKeypair(
        ephemeralKeypair,
        SOL_MINT,
        finalSolBalance - RESHIELD_TX_RESERVE,
        userPubkey,
        signatureHex
      );
    }
  }

  private async getTokenBalance(owner: PublicKey, mint: string): Promise<number> {
    const { TOKEN_PROGRAM_ID } = await import('@solana/spl-token');
    const accounts = await this.connection.getParsedTokenAccountsByOwner(owner, {
      mint: new PublicKey(mint),
    });

    if (accounts.value.length === 0) return 0;

    const tokenAmount = accounts.value[0].account.data.parsed.info.tokenAmount;
    return tokenAmount.uiAmount ?? 0;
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

  private async waitForSolBalance(
    owner: PublicKey,
    minAmount: number,
    timeoutMs: number
  ): Promise<number> {
    const startTime = Date.now();

    while (Date.now() - startTime < timeoutMs) {
      const balance = await this.connection.getBalance(owner);
      const solBalance = balance / 1e9;
      if (solBalance >= minAmount) {
        return solBalance;
      }
      await new Promise(resolve => setTimeout(resolve, 2000));
    }

    throw new Error('Timeout waiting for SOL balance');
  }
}

let serviceInstance: PrivatePredictService | null = null;

export function getPrivatePredictService(connection: Connection): PrivatePredictService {
  if (!serviceInstance) {
    serviceInstance = new PrivatePredictService(connection);
  }
  return serviceInstance;
}
