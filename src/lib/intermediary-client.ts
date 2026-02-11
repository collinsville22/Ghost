'use client';

import { Connection, Keypair, PublicKey, VersionedTransaction } from '@solana/web3.js';
import nacl from 'tweetnacl';
import { SUPPORTED_TOKENS, SOL_MINT, fromBaseUnits, toBaseUnits } from './tokens';
import { Token, PrivateBalance, TransactionResult } from '@/types';

const SIGN_MESSAGE = 'Privacy Money account sign in';

function getRpcUrl(): string {
  if (typeof window !== 'undefined') {
    return `${window.location.origin}/api/rpc`;
  }
  return 'http://localhost:3000/api/rpc';
}
const INIT_TIMEOUT_MS = 60000;
const READY_CHECK_INTERVAL_MS = 100;
const READY_CHECK_TIMEOUT_MS = 30000;
const RETRY_DELAY_MS = 1000;
const MAX_RETRIES = 3;

interface SDKBalanceResult {
  lamports?: number;
  amount?: number;
  base_units?: number;
}

interface SDKTransactionResult {
  tx: string;
}

interface ProgressStatus {
  phase: string;
  message: string;
}

interface PendingCallback {
  resolve: (value: unknown) => void;
  reject: (reason: Error) => void;
}

interface SDKMessageData {
  type: string;
  id?: string;
  success?: boolean;
  error?: string;
  message?: string;
  data?: unknown;
  tx?: string;
  phase?: string;
}

function isNativeSol(mintAddress: string): boolean {
  return mintAddress === SOL_MINT;
}

let intermediaryFrame: HTMLIFrameElement | null = null;
let intermediaryReady = false;
const pendingCallbacks: Map<string, PendingCallback> = new Map();
let messageHandler: ((e: MessageEvent<SDKMessageData>) => void) | null = null;

function destroyIntermediaryFrame(): void {
  if (intermediaryFrame) {
    intermediaryFrame.remove();
    intermediaryFrame = null;
  }
  intermediaryReady = false;
  pendingCallbacks.clear();
  if (messageHandler) {
    window.removeEventListener('message', messageHandler);
    messageHandler = null;
  }
}

function initIntermediaryFrame(forceRefresh = false): Promise<void> {
  return new Promise((resolve, reject) => {
    if (forceRefresh) {
      destroyIntermediaryFrame();
    }

    if (intermediaryReady && intermediaryFrame?.contentWindow) {
      resolve();
      return;
    }

    if (intermediaryFrame && !intermediaryReady) {
      if (!intermediaryFrame.contentWindow) {
        destroyIntermediaryFrame();
      } else {
        const checkReady = setInterval(() => {
          if (intermediaryReady) {
            clearInterval(checkReady);
            resolve();
          }
        }, READY_CHECK_INTERVAL_MS);
        setTimeout(() => {
          clearInterval(checkReady);
          reject(new Error('Intermediary SDK initialization timeout'));
        }, READY_CHECK_TIMEOUT_MS);
        return;
      }
    }

    intermediaryFrame = document.createElement('iframe');
    intermediaryFrame.src = `/sdk-worker.html?v=${Date.now()}&mode=intermediary`;
    intermediaryFrame.style.display = 'none';
    intermediaryFrame.id = 'intermediary-sdk-frame';
    document.body.appendChild(intermediaryFrame);

    const timeout = setTimeout(() => {
      reject(new Error('SDK initialization timeout'));
    }, INIT_TIMEOUT_MS);

    if (messageHandler) {
      window.removeEventListener('message', messageHandler);
    }

    messageHandler = (e: MessageEvent<SDKMessageData>) => {
      if (e.source !== intermediaryFrame?.contentWindow) return;

      switch (e.data.type) {
        case 'ready':
          clearTimeout(timeout);
          intermediaryReady = true;
          resolve();
          break;

        case 'error':
          clearTimeout(timeout);
          reject(new Error(e.data.message || 'SDK error'));
          break;

        case 'result':
        case 'balance-result': {
          const id = e.data.id;
          if (!id) break;
          const cb = pendingCallbacks.get(id);
          if (cb) {
            pendingCallbacks.delete(id);
            if (e.data.success === false || e.data.error) {
              cb.reject(new Error(e.data.error || 'Unknown SDK error'));
            } else {
              cb.resolve(e.data.data);
            }
          }
          break;
        }

        case 'sign':
          window.dispatchEvent(new CustomEvent('intermediary-sign-request', { detail: e.data }));
          break;

        case 'progress':
          window.dispatchEvent(new CustomEvent('intermediary-progress', { detail: e.data }));
          break;
      }
    };

    window.addEventListener('message', messageHandler);
  });
}

function sendToIntermediarySDK(type: string, params: Record<string, unknown>): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const id = (params.id as string) || Math.random().toString(36).slice(2);
    pendingCallbacks.set(id, { resolve, reject });
    intermediaryFrame?.contentWindow?.postMessage({ type, params: { ...params, id }, id }, '*');
  });
}

function sendSignedTxToIntermediary(id: string, signedTx: string): void {
  if (!intermediaryFrame?.contentWindow) {
    throw new Error('SDK frame not available');
  }
  intermediaryFrame.contentWindow.postMessage({ type: 'signed', tx: signedTx, id }, '*');
}

export class IntermediaryClient {
  private connection: Connection;
  private keypair: Keypair;
  private signatureHex: string | null = null;
  private isInitialized = false;

  constructor(connection: Connection, keypair: Keypair) {
    this.connection = connection;
    this.keypair = keypair;
  }

  get publicKey(): PublicKey {
    return this.keypair.publicKey;
  }

  async initialize(forceRefresh = false): Promise<void> {
    if (forceRefresh) {
      this.isInitialized = false;
      this.signatureHex = null;
    }

    if (this.isInitialized && this.signatureHex) {
      return;
    }

    await initIntermediaryFrame(forceRefresh);

    const messageBytes = Buffer.from(SIGN_MESSAGE);
    const signature = nacl.sign.detached(messageBytes, this.keypair.secretKey);
    this.signatureHex = Array.from(signature)
      .map(b => b.toString(16).padStart(2, '0'))
      .join('');

    this.isInitialized = true;
  }

  private async signTransaction(tx: VersionedTransaction): Promise<VersionedTransaction> {
    tx.sign([this.keypair]);
    return tx;
  }

  async getPrivateBalance(token: Token): Promise<PrivateBalance> {
    await this.initialize();

    const defaultBalance: PrivateBalance = { token, balance: 0, baseUnits: 0, usdValue: 0 };

    try {
      if (isNativeSol(token.mintAddress)) {
        const result = await sendToIntermediarySDK('balance', {
          publicKey: this.keypair.publicKey.toString(),
          signatureHex: this.signatureHex,
          rpcUrl: getRpcUrl(),
        }) as SDKBalanceResult;

        if (result?.lamports) {
          return {
            token,
            balance: fromBaseUnits(result.lamports, token.decimals),
            baseUnits: result.lamports,
            usdValue: 0,
          };
        }
      } else {
        const result = await sendToIntermediarySDK('balanceSPL', {
          publicKey: this.keypair.publicKey.toString(),
          signatureHex: this.signatureHex,
          rpcUrl: getRpcUrl(),
          mintAddress: token.mintAddress,
        }) as SDKBalanceResult;

        if (result?.base_units || result?.amount) {
          const baseUnits = result.base_units || 0;
          return {
            token,
            balance: fromBaseUnits(baseUnits, token.decimals),
            baseUnits,
            usdValue: 0,
          };
        }
      }
    } catch {
      return defaultBalance;
    }

    return defaultBalance;
  }

  async getPrivateBalances(): Promise<Record<string, PrivateBalance>> {
    const balances: Record<string, PrivateBalance> = {};

    for (const token of SUPPORTED_TOKENS) {
      balances[token.symbol] = { token, balance: 0, baseUnits: 0, usdValue: 0 };
    }

    await this.initialize();

    const results = await Promise.all(
      SUPPORTED_TOKENS.map(async token => ({
        symbol: token.symbol,
        balance: await this.getPrivateBalance(token),
      }))
    );

    for (const result of results) {
      balances[result.symbol] = result.balance;
    }

    return balances;
  }

  async deposit(
    token: Token,
    amount: number,
    onProgress?: (status: ProgressStatus) => void
  ): Promise<TransactionResult> {
    await this.initialize();

    if (amount < token.minDeposit) {
      return {
        success: false,
        error: `Minimum deposit is ${token.minDeposit} ${token.symbol}`,
      };
    }

    const requestId = Math.random().toString(36).slice(2);
    const isSPL = !isNativeSol(token.mintAddress);

    const progressMessages: Record<string, string> = {
      proving: 'Generating ZK proof...',
      signing: 'Signing transaction...',
    };

    const progressHandler = (e: Event) => {
      const customEvent = e as CustomEvent<SDKMessageData>;
      if (customEvent.detail.id === requestId) {
        const phase = customEvent.detail.phase || '';
        onProgress?.({
          phase,
          message: progressMessages[phase] || phase,
        });
      }
    };

    const signHandler = async (e: Event) => {
      const customEvent = e as CustomEvent<SDKMessageData>;
      if (customEvent.detail.id !== requestId || !customEvent.detail.tx) return;

      onProgress?.({ phase: 'signing', message: 'Refreshing blockhash...' });

      try {
        const txBytes = Uint8Array.from(atob(customEvent.detail.tx), c => c.charCodeAt(0));
        const tx = VersionedTransaction.deserialize(txBytes);

        const { blockhash } = await this.connection.getLatestBlockhash('confirmed');
        tx.message.recentBlockhash = blockhash;

        onProgress?.({ phase: 'signing', message: 'Signing transaction...' });

        const signed = await this.signTransaction(tx);
        const signedBase64 = btoa(String.fromCharCode(...signed.serialize()));
        sendSignedTxToIntermediary(requestId, signedBase64);
      } catch (err) {
        if (intermediaryFrame?.contentWindow) {
          intermediaryFrame.contentWindow.postMessage({
            type: 'sign-error',
            id: requestId,
            error: err instanceof Error ? err.message : 'Signing failed',
          }, '*');
        }
      }
    };

    window.addEventListener('intermediary-progress', progressHandler);
    window.addEventListener('intermediary-sign-request', signHandler);

    try {
      onProgress?.({ phase: 'preparing', message: 'Loading ZK circuits...' });

      const sdkMethod = isSPL ? 'depositSPL' : 'deposit';
      const params: Record<string, unknown> = {
        id: requestId,
        publicKey: this.keypair.publicKey.toString(),
        signatureHex: this.signatureHex,
        rpcUrl: getRpcUrl(),
        amount: toBaseUnits(amount, token.decimals),
      };

      if (isSPL) {
        params.mintAddress = token.mintAddress;
      }

      const result = await sendToIntermediarySDK(sdkMethod, params) as SDKTransactionResult;

      return { success: true, signature: result.tx, amount };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Deposit failed',
      };
    } finally {
      window.removeEventListener('intermediary-progress', progressHandler);
      window.removeEventListener('intermediary-sign-request', signHandler);
    }
  }

  async withdraw(
    token: Token,
    amount: number,
    recipientAddress: string,
    onProgress?: (status: ProgressStatus) => void
  ): Promise<TransactionResult> {
    await this.initialize();

    if (amount < token.minWithdraw) {
      return {
        success: false,
        error: `Minimum withdrawal is ${token.minWithdraw} ${token.symbol}`,
      };
    }

    const balance = await this.getPrivateBalance(token);
    if (balance.balance < amount) {
      return {
        success: false,
        error: `Insufficient balance: ${balance.balance.toFixed(4)} ${token.symbol}`,
      };
    }

    const isSPL = !isNativeSol(token.mintAddress);
    const sdkMethod = isSPL ? 'withdrawSPL' : 'withdraw';

    let lastError = 'Withdrawal failed';

    for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
      try {
        onProgress?.({
          phase: 'proving',
          message: attempt > 1
            ? `Retrying... (attempt ${attempt}/${MAX_RETRIES})`
            : 'Generating ZK proof...',
        });

        const params: Record<string, unknown> = {
          publicKey: this.keypair.publicKey.toString(),
          signatureHex: this.signatureHex,
          rpcUrl: getRpcUrl(),
          amount: toBaseUnits(amount, token.decimals),
          recipient: recipientAddress,
        };

        if (isSPL) {
          params.mintAddress = token.mintAddress;
        }

        const result = await sendToIntermediarySDK(sdkMethod, params) as SDKTransactionResult;

        onProgress?.({ phase: 'complete', message: 'Withdrawal successful!' });

        return {
          success: true,
          signature: result.tx,
          amount,
          fee: amount * token.withdrawFeeRate + token.rentFee,
        };
      } catch (error) {
        const errorMsg = error instanceof Error ? error.message : String(error);
        lastError = errorMsg;

        const isBlockhashError =
          errorMsg.toLowerCase().includes('block height') ||
          errorMsg.toLowerCase().includes('expired') ||
          errorMsg.toLowerCase().includes('blockhash');

        if (isBlockhashError && attempt < MAX_RETRIES) {
          await new Promise(resolve => setTimeout(resolve, RETRY_DELAY_MS));
          continue;
        }

        return { success: false, error: errorMsg };
      }
    }

    return { success: false, error: lastError };
  }

  isReady(): boolean {
    return this.isInitialized && this.signatureHex !== null;
  }

  destroy(): void {
    this.keypair.secretKey.fill(0);
    this.signatureHex = null;
    this.isInitialized = false;
  }
}

export function createIntermediaryClient(connection: Connection, keypair: Keypair): IntermediaryClient {
  return new IntermediaryClient(connection, keypair);
}

export function destroyIntermediaryClient(): void {
  destroyIntermediaryFrame();
}
