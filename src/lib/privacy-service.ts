import { Connection, PublicKey, VersionedTransaction } from '@solana/web3.js';
import { WasmFactory, LightWasm } from '@lightprotocol/hasher.rs';
import { SharedStorage } from './shared-storage';
import { privacyConfig } from './config';
import { createLogger } from './logger';

const logger = createLogger('PrivacyService');

let wasmInstance: LightWasm | null = null;

async function getWasmInstance(): Promise<LightWasm> {
  if (!wasmInstance) {
    wasmInstance = await WasmFactory.getInstance();
  }
  return wasmInstance;
}

async function createEncryptionService(signatureHex: string): Promise<unknown> {
  const { EncryptionService } = await import('privacycash/utils');
  const service = new EncryptionService();
  const signatureBuffer = Buffer.from(signatureHex, 'hex');
  service.deriveEncryptionKeyFromSignature(signatureBuffer);
  return service;
}

export interface BalanceResult {
  lamports: number;
  utxoCount: number;
}

export async function getPrivateBalance(
  walletAddress: string,
  signatureHex: string
): Promise<BalanceResult> {
  logger.debug('Fetching private balance', { wallet: walletAddress.slice(0, 8) });

  const publicKey = new PublicKey(walletAddress);
  const connection = new Connection(privacyConfig.rpcUrl, 'confirmed');
  const encryptionService = await createEncryptionService(signatureHex);
  const storage = new SharedStorage(walletAddress);

  const { getUtxos, getBalanceFromUtxos } = await import('privacycash/utils');

  const utxos = await getUtxos({
    publicKey,
    connection,
    encryptionService: encryptionService as Parameters<typeof getUtxos>[0]['encryptionService'],
    storage: storage as unknown as Storage,
  });

  const balanceData = getBalanceFromUtxos(utxos);

  logger.debug('Balance fetched', {
    utxoCount: utxos.length,
    lamports: balanceData.lamports,
  });

  return {
    lamports: balanceData.lamports || 0,
    utxoCount: utxos.length,
  };
}

export interface WithdrawResult {
  signature: string;
  amount: number;
  fee: number;
  isPartial: boolean;
}

export async function executeWithdraw(
  walletAddress: string,
  signatureHex: string,
  amountLamports: number,
  recipientAddress: string
): Promise<WithdrawResult> {
  logger.info('Starting withdrawal', {
    wallet: walletAddress.slice(0, 8),
    amount: amountLamports,
    recipient: recipientAddress.slice(0, 8),
  });

  const publicKey = new PublicKey(walletAddress);
  const recipientKey = new PublicKey(recipientAddress);
  const connection = new Connection(privacyConfig.rpcUrl, 'confirmed');
  const encryptionService = await createEncryptionService(signatureHex);
  const lightWasm = await getWasmInstance();
  const storage = new SharedStorage(walletAddress);

  const { withdraw } = await import('privacycash/utils');

  let lastError: Error | null = null;

  for (let attempt = 1; attempt <= privacyConfig.maxWithdrawRetries; attempt++) {
    logger.debug('Withdrawal attempt', { attempt, maxRetries: privacyConfig.maxWithdrawRetries });

    try {
      const result = await withdraw({
        lightWasm,
        storage: storage as unknown as Storage,
        keyBasePath: privacyConfig.circuitBasePath,
        publicKey,
        connection,
        encryptionService: encryptionService as Parameters<typeof withdraw>[0]['encryptionService'],
        amount_in_lamports: amountLamports,
        recipient: recipientKey,
      });

      logger.info('Withdrawal successful', { signature: result.tx, attempt });

      return {
        signature: result.tx,
        amount: result.amount_in_lamports,
        fee: result.fee_in_lamports,
        isPartial: result.isPartial,
      };
    } catch (error) {
      lastError = error instanceof Error ? error : new Error(String(error));
      const errorMessage = lastError.message;

      const isRetriableError =
        errorMessage.includes('ForceEqualIfEnabled') ||
        errorMessage.includes('Assert Failed') ||
        errorMessage.includes('Error in template');

      if (isRetriableError && attempt < privacyConfig.maxWithdrawRetries) {
        logger.warn('Retriable error, will retry', { attempt, error: errorMessage });
        await new Promise((resolve) => setTimeout(resolve, privacyConfig.retryDelayMs));
        continue;
      }

      logger.error('Withdrawal failed', lastError, { attempt });
      break;
    }
  }

  throw lastError || new Error('Withdrawal failed after all retries');
}

class TransactionCaptureError extends Error {
  transaction: VersionedTransaction;

  constructor(tx: VersionedTransaction) {
    super('TRANSACTION_CAPTURED');
    this.transaction = tx;
    this.name = 'TransactionCaptureError';
  }
}

export interface PrepareDepositResult {
  transaction: string;
}

export async function prepareDeposit(
  walletAddress: string,
  signatureHex: string,
  amountLamports: number,
  mintAddress?: string | null
): Promise<PrepareDepositResult> {
  logger.info('Preparing deposit', {
    wallet: walletAddress.slice(0, 8),
    amount: amountLamports,
    mint: mintAddress || 'SOL',
  });

  const publicKey = new PublicKey(walletAddress);
  const connection = new Connection(privacyConfig.rpcUrl, 'confirmed');
  const encryptionService = await createEncryptionService(signatureHex);
  const lightWasm = await getWasmInstance();
  const storage = new SharedStorage(walletAddress);

  const transactionSigner = async (tx: VersionedTransaction): Promise<VersionedTransaction> => {
    throw new TransactionCaptureError(tx);
  };

  let unsignedTransaction: VersionedTransaction;

  try {
    if (!mintAddress) {
      const { deposit } = await import('privacycash/utils');

      await deposit({
        lightWasm,
        storage: storage as unknown as Storage,
        keyBasePath: privacyConfig.circuitBasePath,
        publicKey,
        connection,
        amount_in_lamports: amountLamports,
        encryptionService: encryptionService as Parameters<typeof deposit>[0]['encryptionService'],
        transactionSigner,
      });
    } else {
      const { depositSPL } = await import('privacycash/utils');

      await depositSPL({
        lightWasm,
        storage: storage as unknown as Storage,
        keyBasePath: privacyConfig.circuitBasePath,
        publicKey,
        connection,
        base_units: amountLamports,
        mintAddress: new PublicKey(mintAddress),
        encryptionService: encryptionService as Parameters<typeof depositSPL>[0]['encryptionService'],
        transactionSigner,
      });
    }

    throw new Error('Transaction preparation failed unexpectedly');
  } catch (error) {
    if (error instanceof TransactionCaptureError) {
      unsignedTransaction = error.transaction;
    } else {
      throw error;
    }
  }

  const serializedTx = Buffer.from(unsignedTransaction.serialize()).toString('base64');

  logger.info('Deposit prepared successfully');

  return { transaction: serializedTx };
}

export function clearWalletCache(walletAddress: string): void {
  SharedStorage.clearWallet(walletAddress);
  logger.debug('Wallet cache cleared', { wallet: walletAddress.slice(0, 8) });
}
