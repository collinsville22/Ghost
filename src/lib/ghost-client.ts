'use client';

import { Connection, PublicKey, Keypair, VersionedTransaction } from '@solana/web3.js';
import { WalletContextState } from '@solana/wallet-adapter-react';
import { SUPPORTED_TOKENS, SOL_MINT, fromBaseUnits, toBaseUnits } from './tokens';
import { Token, PrivateBalance, TransactionResult } from '@/types';

const SIGN_MESSAGE = 'Privacy Money account sign in';
const SDK_INIT_TIMEOUT_MS = 60000;
const SDK_READY_CHECK_INTERVAL_MS = 100;
const SDK_READY_TIMEOUT_MS = 30000;
const WITHDRAW_MAX_RETRIES = 3;
const WITHDRAW_RETRY_DELAY_MS = 1000;

interface SDKCallback {
  resolve: (value: unknown) => void;
  reject: (reason: Error) => void;
}

interface BalanceResult {
  lamports?: number;
  amount?: number;
  base_units?: number;
}

interface TransactionSDKResult {
  tx: string;
}

interface RPCResponse {
  result?: {
    value: {
      blockhash: string;
    };
  };
  error?: {
    message: string;
  };
}

interface ProgressDetail {
  id: string;
  phase: string;
}

interface SignRequestDetail {
  id: string;
  tx: string;
}

let sdkFrame: HTMLIFrameElement | null = null;
let sdkReady = false;
let pendingCallbacks: Map<string, SDKCallback> = new Map();
let messageHandler: ((e: MessageEvent) => void) | null = null;

function getSDKRpcUrl(): string {
  if (typeof window !== 'undefined') {
    return `${window.location.origin}/api/rpc`;
  }
  return 'http://localhost:3000/api/rpc';
}

function isNativeSol(mintAddress: string): boolean {
  return mintAddress === SOL_MINT;
}

function destroySDKFrame(): void {
  if (sdkFrame) {
    sdkFrame.remove();
    sdkFrame = null;
  }
  sdkReady = false;
  pendingCallbacks.clear();
  if (messageHandler) {
    window.removeEventListener('message', messageHandler);
    messageHandler = null;
  }
}

function generateRequestId(): string {
  return Math.random().toString(36).slice(2);
}

function initSDKFrame(forceRefresh = false): Promise<void> {
  return new Promise((resolve, reject) => {
    if (forceRefresh) {
      destroySDKFrame();
    }

    if (sdkReady && sdkFrame?.contentWindow) {
      resolve();
      return;
    }

    if (sdkFrame && !sdkReady) {
      if (!sdkFrame.contentWindow) {
        destroySDKFrame();
      } else {
        const checkReady = setInterval(() => {
          if (sdkReady) {
            clearInterval(checkReady);
            resolve();
          }
        }, SDK_READY_CHECK_INTERVAL_MS);
        setTimeout(() => {
          clearInterval(checkReady);
          reject(new Error('SDK initialization timeout waiting for existing frame'));
        }, SDK_READY_TIMEOUT_MS);
        return;
      }
    }

    sdkFrame = document.createElement('iframe');
    sdkFrame.src = '/sdk-worker.html?v=' + Date.now();
    sdkFrame.style.display = 'none';
    document.body.appendChild(sdkFrame);

    const timeout = setTimeout(() => {
      reject(new Error('SDK initialization timeout'));
    }, SDK_INIT_TIMEOUT_MS);

    if (messageHandler) {
      window.removeEventListener('message', messageHandler);
    }

    messageHandler = (e: MessageEvent) => {
      if (e.data.type === 'ready') {
        clearTimeout(timeout);
        sdkReady = true;
        resolve();
      } else if (e.data.type === 'error') {
        clearTimeout(timeout);
        reject(new Error(e.data.message));
      } else if (e.data.type === 'result' || e.data.type === 'balance-result') {
        const cb = pendingCallbacks.get(e.data.id);
        if (cb) {
          pendingCallbacks.delete(e.data.id);
          if (e.data.success === false || e.data.error) {
            cb.reject(new Error(e.data.error || 'Unknown SDK error'));
          } else {
            cb.resolve(e.data.data);
          }
        }
      } else if (e.data.type === 'sign') {
        window.dispatchEvent(new CustomEvent('sdk-sign-request', { detail: e.data }));
      } else if (e.data.type === 'progress') {
        window.dispatchEvent(new CustomEvent('sdk-progress', { detail: e.data }));
      }
    };

    window.addEventListener('message', messageHandler);
  });
}

function sendToSDK(type: string, params: Record<string, unknown>): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const id = (params.id as string) || generateRequestId();
    pendingCallbacks.set(id, { resolve, reject });
    sdkFrame?.contentWindow?.postMessage({ type, params: { ...params, id }, id }, '*');
  });
}

function sendSignedTx(id: string, signedTx: string): void {
  if (!sdkFrame?.contentWindow) {
    throw new Error('SDK frame not available');
  }
  sdkFrame.contentWindow.postMessage({ type: 'signed', tx: signedTx, id }, '*');
}

async function fetchFreshBlockhash(): Promise<string> {
  const response = await fetch(getSDKRpcUrl(), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'getLatestBlockhash',
      params: [{ commitment: 'confirmed' }],
    }),
  });
  const result: RPCResponse = await response.json();
  if (result.error) {
    throw new Error(result.error.message || 'Failed to fetch blockhash');
  }
  if (!result.result?.value?.blockhash) {
    throw new Error('Invalid blockhash response');
  }
  return result.result.value.blockhash;
}

function deserializeTransaction(base64Tx: string): VersionedTransaction {
  const txBytes = Uint8Array.from(atob(base64Tx), c => c.charCodeAt(0));
  return VersionedTransaction.deserialize(txBytes);
}

function serializeTransaction(tx: VersionedTransaction): string {
  return btoa(String.fromCharCode(...tx.serialize()));
}

export class GhostClient {
  private connection: Connection;
  private wallet: WalletContextState;
  private isInitialized = false;
  private signature: Uint8Array | null = null;
  private signatureHex: string | null = null;

  constructor(connection: Connection, wallet: WalletContextState) {
    this.connection = connection;
    this.wallet = wallet;
  }

  get publicKey(): PublicKey | null {
    return this.wallet.publicKey;
  }

  getEncryptionInfo(): { publicKey: string; signatureHex: string } | null {
    if (!this.isInitialized || !this.wallet.publicKey || !this.signatureHex) {
      return null;
    }
    return {
      publicKey: this.wallet.publicKey.toString(),
      signatureHex: this.signatureHex,
    };
  }

  async initialize(forceRefresh = false): Promise<void> {
    if (!this.wallet.publicKey || !this.wallet.signMessage) {
      throw new Error('Wallet not connected');
    }

    if (forceRefresh) {
      this.isInitialized = false;
      this.signature = null;
      this.signatureHex = null;
    }

    if (this.isInitialized && this.signature) {
      return;
    }

    await initSDKFrame(forceRefresh);

    const message = new TextEncoder().encode(SIGN_MESSAGE);
    this.signature = await this.wallet.signMessage(message);
    this.signatureHex = Array.from(this.signature).map(b => b.toString(16).padStart(2, '0')).join('');
    this.isInitialized = true;
  }

  async forceRefresh(): Promise<void> {
    return this.initialize(true);
  }

  async getPrivateBalances(): Promise<Record<string, PrivateBalance>> {
    if (!this.wallet.publicKey) {
      throw new Error('Wallet not connected');
    }

    const balances: Record<string, PrivateBalance> = {};
    for (const token of SUPPORTED_TOKENS) {
      balances[token.symbol] = { token, balance: 0, baseUnits: 0, usdValue: 0 };
    }

    await this.initialize();

    const balancePromises = SUPPORTED_TOKENS.map(async (token): Promise<{ symbol: string; balance: PrivateBalance } | null> => {
      try {
        if (isNativeSol(token.mintAddress)) {
          const result = await sendToSDK('balance', {
            publicKey: this.wallet.publicKey!.toString(),
            signatureHex: this.signatureHex,
            rpcUrl: getSDKRpcUrl(),
          }) as BalanceResult;

          if (result?.lamports) {
            return {
              symbol: token.symbol,
              balance: {
                token,
                balance: fromBaseUnits(result.lamports, token.decimals),
                baseUnits: result.lamports,
                usdValue: 0,
              }
            };
          }
        } else {
          const result = await sendToSDK('balanceSPL', {
            publicKey: this.wallet.publicKey!.toString(),
            signatureHex: this.signatureHex,
            rpcUrl: getSDKRpcUrl(),
            mintAddress: token.mintAddress,
          }) as BalanceResult;

          if (result?.base_units || result?.amount) {
            const baseUnits = result.base_units || 0;
            return {
              symbol: token.symbol,
              balance: {
                token,
                balance: fromBaseUnits(baseUnits, token.decimals),
                baseUnits,
                usdValue: 0,
              }
            };
          }
        }
      } catch {
        return null;
      }
      return null;
    });

    const results = await Promise.all(balancePromises);

    for (const result of results) {
      if (result) {
        balances[result.symbol] = result.balance;
      }
    }

    return balances;
  }

  async getPrivateBalance(token: Token): Promise<PrivateBalance> {
    if (!this.wallet.publicKey) {
      return { token, balance: 0, baseUnits: 0, usdValue: 0 };
    }

    try {
      await this.initialize();

      if (isNativeSol(token.mintAddress)) {
        const result = await sendToSDK('balance', {
          publicKey: this.wallet.publicKey.toString(),
          signatureHex: this.signatureHex,
          rpcUrl: getSDKRpcUrl(),
        }) as BalanceResult;

        if (result?.lamports) {
          return {
            token,
            balance: fromBaseUnits(result.lamports, token.decimals),
            baseUnits: result.lamports,
            usdValue: 0,
          };
        }
      } else {
        const result = await sendToSDK('balanceSPL', {
          publicKey: this.wallet.publicKey.toString(),
          signatureHex: this.signatureHex,
          rpcUrl: getSDKRpcUrl(),
          mintAddress: token.mintAddress,
        }) as BalanceResult;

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
      return { token, balance: 0, baseUnits: 0, usdValue: 0 };
    }

    return { token, balance: 0, baseUnits: 0, usdValue: 0 };
  }

  async deposit(
    token: Token,
    amount: number,
    onProgress?: (status: { phase: string; message: string }) => void
  ): Promise<TransactionResult> {
    if (!this.wallet.publicKey || !this.wallet.signTransaction) {
      throw new Error('Wallet not connected');
    }

    await this.initialize();

    if (amount < token.minDeposit) {
      return { success: false, error: `Minimum deposit is ${token.minDeposit} ${token.symbol}` };
    }

    const requestId = generateRequestId();
    const isSPL = !isNativeSol(token.mintAddress);

    const progressHandler = (e: Event) => {
      const detail = (e as CustomEvent<ProgressDetail>).detail;
      if (detail.id === requestId) {
        const messages: Record<string, string> = {
          proving: 'Generating ZK proof...',
          signing: 'Please approve in wallet...',
        };
        onProgress?.({ phase: detail.phase, message: messages[detail.phase] || detail.phase });
      }
    };

    const signHandler = async (e: Event) => {
      const detail = (e as CustomEvent<SignRequestDetail>).detail;
      if (detail.id !== requestId) return;

      onProgress?.({ phase: 'signing', message: 'Refreshing blockhash...' });

      try {
        const tx = deserializeTransaction(detail.tx);
        const blockhash = await fetchFreshBlockhash();
        tx.message.recentBlockhash = blockhash;

        onProgress?.({ phase: 'signing', message: 'Please approve in wallet...' });
        const signed = await this.wallet.signTransaction!(tx);
        sendSignedTx(requestId, serializeTransaction(signed));
      } catch (err) {
        if (sdkFrame?.contentWindow) {
          sdkFrame.contentWindow.postMessage({
            type: 'sign-error',
            id: requestId,
            error: err instanceof Error ? err.message : 'Transaction signing failed'
          }, '*');
        }
      }
    };

    window.addEventListener('sdk-progress', progressHandler);
    window.addEventListener('sdk-sign-request', signHandler);

    try {
      onProgress?.({ phase: 'preparing', message: 'Loading ZK circuits...' });

      const sdkMethod = isSPL ? 'depositSPL' : 'deposit';
      const params: Record<string, unknown> = {
        id: requestId,
        publicKey: this.wallet.publicKey.toString(),
        signatureHex: this.signatureHex,
        rpcUrl: getSDKRpcUrl(),
        amount: toBaseUnits(amount, token.decimals),
      };

      if (isSPL) {
        params.mintAddress = token.mintAddress;
      }

      const result = await sendToSDK(sdkMethod, params) as TransactionSDKResult;

      return { success: true, signature: result.tx, amount };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Deposit failed';
      if (message.includes('rejected')) {
        return { success: false, error: 'Transaction cancelled' };
      }
      return { success: false, error: message };
    } finally {
      window.removeEventListener('sdk-progress', progressHandler);
      window.removeEventListener('sdk-sign-request', signHandler);
    }
  }

  async withdraw(token: Token, amount: number, recipientAddress?: string): Promise<TransactionResult> {
    if (!this.wallet.publicKey) {
      throw new Error('Wallet not connected');
    }

    await this.initialize();

    if (amount < token.minWithdraw) {
      return { success: false, error: `Minimum withdrawal is ${token.minWithdraw} ${token.symbol}` };
    }

    const balance = await this.getPrivateBalance(token);
    if (balance.balance < amount) {
      return { success: false, error: `Insufficient balance: ${balance.balance.toFixed(4)} ${token.symbol}` };
    }

    const isSPL = !isNativeSol(token.mintAddress);
    const sdkMethod = isSPL ? 'withdrawSPL' : 'withdraw';

    let lastError = 'Withdrawal failed';
    for (let attempt = 1; attempt <= WITHDRAW_MAX_RETRIES; attempt++) {
      try {
        const params: Record<string, unknown> = {
          publicKey: this.wallet.publicKey.toString(),
          signatureHex: this.signatureHex,
          rpcUrl: getSDKRpcUrl(),
          amount: toBaseUnits(amount, token.decimals),
          recipient: recipientAddress || this.wallet.publicKey.toString(),
        };

        if (isSPL) {
          params.mintAddress = token.mintAddress;
        }

        const result = await sendToSDK(sdkMethod, params) as TransactionSDKResult;

        return {
          success: true,
          signature: result.tx,
          amount,
          fee: amount * token.withdrawFeeRate + token.rentFee,
        };
      } catch (error) {
        const errorMsg = error instanceof Error ? error.message : String(error);
        lastError = errorMsg;

        const isBlockhashError = errorMsg.toLowerCase().includes('block height') ||
                                 errorMsg.toLowerCase().includes('expired') ||
                                 errorMsg.toLowerCase().includes('blockhash');

        if (isBlockhashError && attempt < WITHDRAW_MAX_RETRIES) {
          await new Promise(resolve => setTimeout(resolve, WITHDRAW_RETRY_DELAY_MS));
          continue;
        }

        return { success: false, error: errorMsg };
      }
    }

    return { success: false, error: lastError };
  }

  async getConfig(): Promise<{
    withdrawFeeRate: number;
    depositFeeRate: number;
    rentFees: Record<string, number>;
    minWithdraw: Record<string, number>;
  }> {
    return {
      withdrawFeeRate: 0.0035,
      depositFeeRate: 0,
      rentFees: Object.fromEntries(SUPPORTED_TOKENS.map(t => [t.symbol, t.rentFee])),
      minWithdraw: Object.fromEntries(SUPPORTED_TOKENS.map(t => [t.symbol, t.minWithdraw])),
    };
  }

  async getBalance(): Promise<number> {
    if (!this.wallet.publicKey) return 0;

    try {
      await this.initialize();
      const result = await sendToSDK('balance', {
        publicKey: this.wallet.publicKey.toString(),
        signatureHex: this.signatureHex,
        rpcUrl: getSDKRpcUrl(),
      }) as BalanceResult;

      return result?.lamports ? result.lamports / 1e9 : 0;
    } catch {
      return 0;
    }
  }

  async getBalanceSPL(mintAddress: string): Promise<number> {
    if (!this.wallet.publicKey) return 0;

    try {
      await this.initialize();
      const result = await sendToSDK('balanceSPL', {
        publicKey: this.wallet.publicKey.toString(),
        signatureHex: this.signatureHex,
        rpcUrl: getSDKRpcUrl(),
        mintAddress,
      }) as BalanceResult;

      const token = SUPPORTED_TOKENS.find(t => t.mintAddress === mintAddress);
      const decimals = token?.decimals || 6;

      return result?.base_units ? result.base_units / Math.pow(10, decimals) : 0;
    } catch {
      return 0;
    }
  }

  async withdrawLamports(amountLamports: number, recipient: string): Promise<string> {
    if (!this.wallet.publicKey) {
      throw new Error('Wallet not connected');
    }

    await this.initialize();

    const result = await sendToSDK('withdraw', {
      publicKey: this.wallet.publicKey.toString(),
      signatureHex: this.signatureHex,
      rpcUrl: getSDKRpcUrl(),
      amount: amountLamports,
      recipient,
    }) as TransactionSDKResult;

    return result.tx;
  }

  async withdrawSPLRaw(mintAddress: string, amountBaseUnits: number, recipient: string): Promise<string> {
    if (!this.wallet.publicKey) {
      throw new Error('Wallet not connected');
    }

    await this.initialize();

    const result = await sendToSDK('withdrawSPL', {
      publicKey: this.wallet.publicKey.toString(),
      signatureHex: this.signatureHex,
      rpcUrl: getSDKRpcUrl(),
      mintAddress,
      amount: amountBaseUnits,
      recipient,
    }) as TransactionSDKResult;

    return result.tx;
  }

  async depositFromKeypair(
    ephemeralKeypair: Keypair,
    amountLamports: number,
    onProgress?: (status: { phase: string; message: string }) => void
  ): Promise<string> {
    if (!this.wallet.publicKey) {
      throw new Error('Wallet not connected');
    }

    await this.initialize();

    const requestId = generateRequestId();

    const signHandler = async (e: Event) => {
      const detail = (e as CustomEvent<SignRequestDetail>).detail;
      if (detail.id !== requestId) return;

      onProgress?.({ phase: 'signing', message: 'Signing with ephemeral wallet...' });

      try {
        const tx = deserializeTransaction(detail.tx);
        const blockhash = await fetchFreshBlockhash();
        tx.message.recentBlockhash = blockhash;
        tx.sign([ephemeralKeypair]);
        sendSignedTx(requestId, serializeTransaction(tx));
      } catch (err) {
        if (sdkFrame?.contentWindow) {
          sdkFrame.contentWindow.postMessage({
            type: 'sign-error',
            id: requestId,
            error: err instanceof Error ? err.message : 'Signing failed',
          }, '*');
        }
      }
    };

    const progressHandler = (e: Event) => {
      const detail = (e as CustomEvent<ProgressDetail>).detail;
      if (detail.id === requestId) {
        const messages: Record<string, string> = {
          proving: 'Generating ZK proof...',
          signing: 'Signing transaction...',
        };
        onProgress?.({ phase: detail.phase, message: messages[detail.phase] || detail.phase });
      }
    };

    window.addEventListener('sdk-progress', progressHandler);
    window.addEventListener('sdk-sign-request', signHandler);

    try {
      onProgress?.({ phase: 'preparing', message: 'Preparing deposit...' });

      const result = await sendToSDK('deposit', {
        id: requestId,
        publicKey: this.wallet.publicKey.toString(),
        signatureHex: this.signatureHex,
        signer: ephemeralKeypair.publicKey.toString(),
        rpcUrl: getSDKRpcUrl(),
        amount: amountLamports,
      }) as TransactionSDKResult;

      return result.tx;
    } finally {
      window.removeEventListener('sdk-progress', progressHandler);
      window.removeEventListener('sdk-sign-request', signHandler);
    }
  }

  async depositSPLFromKeypair(
    ephemeralKeypair: Keypair,
    mintAddress: string,
    amountBaseUnits: number,
    onProgress?: (status: { phase: string; message: string }) => void
  ): Promise<string> {
    if (!this.wallet.publicKey) {
      throw new Error('Wallet not connected');
    }

    await this.initialize();

    const requestId = generateRequestId();

    const signHandler = async (e: Event) => {
      const detail = (e as CustomEvent<SignRequestDetail>).detail;
      if (detail.id !== requestId) return;

      onProgress?.({ phase: 'signing', message: 'Signing with ephemeral wallet...' });

      try {
        const tx = deserializeTransaction(detail.tx);
        const blockhash = await fetchFreshBlockhash();
        tx.message.recentBlockhash = blockhash;
        tx.sign([ephemeralKeypair]);
        sendSignedTx(requestId, serializeTransaction(tx));
      } catch (err) {
        if (sdkFrame?.contentWindow) {
          sdkFrame.contentWindow.postMessage({
            type: 'sign-error',
            id: requestId,
            error: err instanceof Error ? err.message : 'Signing failed',
          }, '*');
        }
      }
    };

    const progressHandler = (e: Event) => {
      const detail = (e as CustomEvent<ProgressDetail>).detail;
      if (detail.id === requestId) {
        const messages: Record<string, string> = {
          proving: 'Generating ZK proof...',
          signing: 'Signing transaction...',
        };
        onProgress?.({ phase: detail.phase, message: messages[detail.phase] || detail.phase });
      }
    };

    window.addEventListener('sdk-progress', progressHandler);
    window.addEventListener('sdk-sign-request', signHandler);

    try {
      onProgress?.({ phase: 'preparing', message: 'Preparing deposit...' });

      const result = await sendToSDK('depositSPL', {
        id: requestId,
        publicKey: this.wallet.publicKey.toString(),
        signatureHex: this.signatureHex,
        signer: ephemeralKeypair.publicKey.toString(),
        rpcUrl: getSDKRpcUrl(),
        mintAddress,
        amount: amountBaseUnits,
      }) as TransactionSDKResult;

      return result.tx;
    } finally {
      window.removeEventListener('sdk-progress', progressHandler);
      window.removeEventListener('sdk-sign-request', signHandler);
    }
  }

  clearCache(): void {
    Object.keys(localStorage)
      .filter(k => k.startsWith('ghost_'))
      .forEach(k => localStorage.removeItem(k));
  }

  isReady(): boolean {
    return this.isInitialized && this.signature !== null;
  }
}

let instance: GhostClient | null = null;

export function getGhostClient(connection: Connection, wallet: WalletContextState): GhostClient {
  if (!instance || instance.publicKey?.toString() !== wallet.publicKey?.toString()) {
    instance = new GhostClient(connection, wallet);
  }
  return instance;
}

export function clearGhostClient(): void {
  if (instance) {
    instance.clearCache();
    instance = null;
  }
  destroySDKFrame();
}

export { destroySDKFrame };
