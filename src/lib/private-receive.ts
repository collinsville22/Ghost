import {
  Keypair,
  Connection,
  PublicKey,
  Transaction,
  LAMPORTS_PER_SOL,
  SystemProgram,
} from '@solana/web3.js';
import {
  getAssociatedTokenAddress,
  getAccount,
  createAssociatedTokenAccountInstruction,
  createTransferInstruction,
} from '@solana/spl-token';
import { SUPPORTED_TOKENS, Token } from './tokens';

const STORAGE_KEY = 'ghost_receive_wallets';
const OPERATIONS_KEY = 'ghost_receive_operations';
const DERIVATION_PREFIX = 'Ghost:receive';
const MIN_SOL_FOR_FEES = 0.003;
const RESHIELD_FEE_RESERVE = 0.006;

export interface ReceiveWallet {
  index: number;
  publicKey: string;
  createdAt: number;
  label?: string;
}

export interface ReceiveOperation {
  id: string;
  walletIndex: number;
  ephemeralPubkey: string;
  status: ReceiveOperationStatus;
  token?: string;
  amount?: number;
  createdAt: number;
  updatedAt: number;
  error?: string;
  txSignature?: string;
}

export type ReceiveOperationStatus =
  | 'pending'
  | 'reshielding'
  | 'completed'
  | 'failed'
  | 'recovered';

interface StoredData {
  wallets: ReceiveWallet[];
  nextIndex: number;
}

interface TokenBalance {
  token: Token;
  balance: number;
  baseUnits: number;
  usdValue: number;
}

export interface ReceiveWalletState {
  wallet: ReceiveWallet;
  balances: Record<string, TokenBalance>;
  totalUsdValue: number;
  hasReshieldableBalance: boolean;
}

interface GhostClient {
  initialize(): Promise<void>;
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

function getStoredData(): StoredData {
  if (typeof window === 'undefined') {
    return { wallets: [], nextIndex: 0 };
  }
  const data = localStorage.getItem(STORAGE_KEY);
  return data ? JSON.parse(data) : { wallets: [], nextIndex: 0 };
}

function saveStoredData(data: StoredData): void {
  if (typeof window === 'undefined') return;
  localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
}

export async function deriveReceiveKeypair(
  signMessage: (msg: Uint8Array) => Promise<Uint8Array>,
  walletPubkey: string,
  index: number
): Promise<Keypair> {
  const message = `${DERIVATION_PREFIX}:${walletPubkey}:${index}`;
  const messageBytes = new TextEncoder().encode(message);
  const signature = await signMessage(messageBytes);
  const signatureBuffer = new Uint8Array(signature).buffer;
  const hashBuffer = await crypto.subtle.digest('SHA-256', signatureBuffer);
  const seed = new Uint8Array(hashBuffer).slice(0, 32);
  return Keypair.fromSeed(seed);
}

export function getReceiveWallets(): ReceiveWallet[] {
  return getStoredData().wallets;
}

export function getReceiveWallet(index: number): ReceiveWallet | null {
  const data = getStoredData();
  return data.wallets.find(w => w.index === index) || null;
}

export async function createReceiveWallet(
  signMessage: (msg: Uint8Array) => Promise<Uint8Array>,
  walletPubkey: string,
  label?: string
): Promise<{ wallet: ReceiveWallet; keypair: Keypair }> {
  const data = getStoredData();
  const index = data.nextIndex;

  const keypair = await deriveReceiveKeypair(signMessage, walletPubkey, index);

  const wallet: ReceiveWallet = {
    index,
    publicKey: keypair.publicKey.toBase58(),
    createdAt: Date.now(),
    label,
  };

  data.wallets.push(wallet);
  data.nextIndex = index + 1;
  saveStoredData(data);

  return { wallet, keypair };
}

export function updateWalletLabel(index: number, label: string): void {
  const data = getStoredData();
  const wallet = data.wallets.find(w => w.index === index);
  if (wallet) {
    wallet.label = label;
    saveStoredData(data);
  }
}

export function removeReceiveWallet(index: number): void {
  const data = getStoredData();
  data.wallets = data.wallets.filter(w => w.index !== index);
  saveStoredData(data);
}

export class PrivateReceiveService {
  private connection: Connection;

  constructor(rpcUrl: string) {
    this.connection = new Connection(rpcUrl);
  }

  async getWalletBalances(
    publicKey: PublicKey,
    tokenPrices: Record<string, number> = {}
  ): Promise<Record<string, TokenBalance>> {
    const balances: Record<string, TokenBalance> = {};

    for (const token of SUPPORTED_TOKENS) {
      const price = tokenPrices[token.symbol] || 0;

      if (token.symbol === 'SOL') {
        try {
          const lamports = await this.connection.getBalance(publicKey);
          const balance = lamports / LAMPORTS_PER_SOL;
          balances[token.symbol] = {
            token,
            balance,
            baseUnits: lamports,
            usdValue: balance * price,
          };
        } catch {
          balances[token.symbol] = { token, balance: 0, baseUnits: 0, usdValue: 0 };
        }
      } else {
        try {
          const mint = new PublicKey(token.mintAddress);
          const ata = await getAssociatedTokenAddress(mint, publicKey);
          const account = await getAccount(this.connection, ata);
          const baseUnits = Number(account.amount);
          const balance = baseUnits / Math.pow(10, token.decimals);
          balances[token.symbol] = {
            token,
            balance,
            baseUnits,
            usdValue: balance * price,
          };
        } catch {
          balances[token.symbol] = { token, balance: 0, baseUnits: 0, usdValue: 0 };
        }
      }
    }

    return balances;
  }

  async getWalletState(
    wallet: ReceiveWallet,
    keypair: Keypair,
    tokenPrices: Record<string, number> = {}
  ): Promise<ReceiveWalletState> {
    const balances = await this.getWalletBalances(keypair.publicKey, tokenPrices);
    const totalUsdValue = Object.values(balances).reduce((sum, b) => sum + b.usdValue, 0);

    const solBalance = balances['SOL']?.balance || 0;
    const hasNonSolTokens = Object.entries(balances).some(
      ([symbol, b]) => symbol !== 'SOL' && b.balance > 0
    );
    const hasReshieldableBalance =
      solBalance > MIN_SOL_FOR_FEES || (hasNonSolTokens && solBalance >= MIN_SOL_FOR_FEES);

    return {
      wallet,
      balances,
      totalUsdValue,
      hasReshieldableBalance,
    };
  }

  async reshieldToPrivacyCash(
    keypair: Keypair,
    ghostClient: GhostClient,
    token: Token,
    amount: number,
    walletIndex: number,
    onProgress?: (status: string, progress: number) => void
  ): Promise<{ success: boolean; signature?: string; error?: string }> {
    const operationId = `receive_${walletIndex}_${Date.now()}`;

    const operation: ReceiveOperation = {
      id: operationId,
      walletIndex,
      ephemeralPubkey: keypair.publicKey.toBase58(),
      status: 'pending',
      token: token.symbol,
      amount,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    this.saveOperation(operation);

    try {
      onProgress?.('Initializing Privacy Cash...', 10);
      await ghostClient.initialize();

      operation.status = 'reshielding';
      operation.updatedAt = Date.now();
      this.saveOperation(operation);

      onProgress?.('Reshielding to Privacy Cash...', 30);

      let signature: string;

      if (token.symbol === 'SOL') {
        const lamports = await this.connection.getBalance(keypair.publicKey);
        const reserveLamports = Math.floor(RESHIELD_FEE_RESERVE * LAMPORTS_PER_SOL);
        const reshieldLamports = Math.max(0, lamports - reserveLamports);

        if (reshieldLamports <= 0) {
          throw new Error(
            `Insufficient SOL. Available: ${(lamports / LAMPORTS_PER_SOL).toFixed(6)}, needed for fees: ${RESHIELD_FEE_RESERVE}`
          );
        }

        onProgress?.('Depositing SOL to Privacy Cash...', 50);
        signature = await ghostClient.depositFromKeypair(keypair, reshieldLamports);
      } else {
        const solBalance = await this.connection.getBalance(keypair.publicKey);
        if (solBalance < MIN_SOL_FOR_FEES * LAMPORTS_PER_SOL) {
          throw new Error(
            `Insufficient SOL for fees. Available: ${(solBalance / LAMPORTS_PER_SOL).toFixed(6)}, needed: ${MIN_SOL_FOR_FEES}`
          );
        }

        const baseUnits = Math.floor(amount * Math.pow(10, token.decimals));

        onProgress?.(`Depositing ${token.symbol} to Privacy Cash...`, 50);
        signature = await ghostClient.depositSPLFromKeypair(keypair, token.mintAddress, baseUnits);

        onProgress?.('Reshielding remaining SOL...', 80);
        const remainingSol = await this.connection.getBalance(keypair.publicKey);
        if (remainingSol > 5_000_000) {
          try {
            await ghostClient.depositFromKeypair(keypair, remainingSol - 50_000);
          } catch (_) {
            // Leftover SOL sweep is non-fatal; funds remain in ephemeral wallet
          }
        }
      }

      operation.status = 'completed';
      operation.txSignature = signature;
      operation.updatedAt = Date.now();
      this.saveOperation(operation);

      onProgress?.('Reshield complete!', 100);

      setTimeout(() => this.removeOperation(operationId), 300000);

      return { success: true, signature };
    } catch (error) {
      const errorMsg = error instanceof Error ? error.message : String(error);
      operation.status = 'failed';
      operation.error = errorMsg;
      operation.updatedAt = Date.now();
      this.saveOperation(operation);

      return { success: false, error: errorMsg };
    }
  }

  async withdrawToWallet(
    keypair: Keypair,
    recipient: PublicKey,
    token: Token,
    amount: number
  ): Promise<{ success: boolean; signature?: string; error?: string }> {
    try {
      if (token.symbol === 'SOL') {
        const lamports = await this.connection.getBalance(keypair.publicKey);
        const sendLamports = Math.floor(amount * LAMPORTS_PER_SOL);
        const actualSend = Math.min(sendLamports, lamports - 5000);

        if (actualSend <= 0) {
          return { success: false, error: 'Insufficient balance for transfer' };
        }

        const tx = new Transaction().add(
          SystemProgram.transfer({
            fromPubkey: keypair.publicKey,
            toPubkey: recipient,
            lamports: actualSend,
          })
        );

        const { blockhash } = await this.connection.getLatestBlockhash();
        tx.recentBlockhash = blockhash;
        tx.feePayer = keypair.publicKey;
        tx.sign(keypair);

        const signature = await this.connection.sendRawTransaction(tx.serialize());
        await this.connection.confirmTransaction(signature, 'confirmed');

        return { success: true, signature };
      }

      const mint = new PublicKey(token.mintAddress);
      const fromAta = await getAssociatedTokenAddress(mint, keypair.publicKey);
      const toAta = await getAssociatedTokenAddress(mint, recipient);

      const tx = new Transaction();

      try {
        await getAccount(this.connection, toAta);
      } catch {
        tx.add(
          createAssociatedTokenAccountInstruction(keypair.publicKey, toAta, recipient, mint)
        );
      }

      const baseUnits = Math.floor(amount * Math.pow(10, token.decimals));
      tx.add(createTransferInstruction(fromAta, toAta, keypair.publicKey, baseUnits));

      const { blockhash } = await this.connection.getLatestBlockhash();
      tx.recentBlockhash = blockhash;
      tx.feePayer = keypair.publicKey;
      tx.sign(keypair);

      const signature = await this.connection.sendRawTransaction(tx.serialize());
      await this.connection.confirmTransaction(signature, 'confirmed');

      return { success: true, signature };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : String(error) };
    }
  }

  async recoverOperation(
    signMessage: (msg: Uint8Array) => Promise<Uint8Array>,
    walletPubkey: string,
    operationId: string,
    ghostClient: GhostClient,
    action: 'reshield' | 'withdraw',
    withdrawAddress?: string,
    onProgress?: (message: string) => void
  ): Promise<{ success: boolean; signature?: string; error?: string }> {
    const operation = this.getOperation(operationId);
    if (!operation) {
      return { success: false, error: 'Operation not found' };
    }

    onProgress?.('Regenerating wallet keypair...');
    const keypair = await deriveReceiveKeypair(signMessage, walletPubkey, operation.walletIndex);

    const balances = await this.getWalletBalances(keypair.publicKey);
    const positiveBalances = Object.values(balances).filter(b => b.balance > 0);

    if (positiveBalances.length === 0) {
      this.removeOperation(operationId);
      return { success: false, error: 'No funds to recover' };
    }

    onProgress?.(
      `Found: ${positiveBalances.map(b => `${b.balance.toFixed(4)} ${b.token.symbol}`).join(', ')}`
    );

    if (action === 'reshield') {
      await ghostClient.initialize();

      for (const balance of positiveBalances) {
        if (balance.token.symbol === 'SOL') {
          const lamports = await this.connection.getBalance(keypair.publicKey);
          const reshieldLamports = lamports - Math.floor(RESHIELD_FEE_RESERVE * LAMPORTS_PER_SOL);
          if (reshieldLamports > 0) {
            onProgress?.(`Reshielding ${(reshieldLamports / LAMPORTS_PER_SOL).toFixed(4)} SOL...`);
            await ghostClient.depositFromKeypair(keypair, reshieldLamports);
          }
        } else {
          onProgress?.(`Reshielding ${balance.balance.toFixed(4)} ${balance.token.symbol}...`);
          await ghostClient.depositSPLFromKeypair(
            keypair,
            balance.token.mintAddress,
            balance.baseUnits
          );
        }
      }

      operation.status = 'recovered';
      operation.updatedAt = Date.now();
      this.saveOperation(operation);

      setTimeout(() => this.removeOperation(operationId), 60000);
      return { success: true };
    }

    if (!withdrawAddress) {
      return { success: false, error: 'Withdraw address required' };
    }

    const recipient = new PublicKey(withdrawAddress);

    for (const balance of positiveBalances) {
      onProgress?.(`Withdrawing ${balance.balance.toFixed(4)} ${balance.token.symbol}...`);
      await this.withdrawToWallet(keypair, recipient, balance.token, balance.balance);
    }

    operation.status = 'recovered';
    operation.updatedAt = Date.now();
    this.saveOperation(operation);

    setTimeout(() => this.removeOperation(operationId), 60000);
    return { success: true };
  }

  getPendingOperations(): ReceiveOperation[] {
    return this.getAllOperations().filter(
      op => !['completed', 'recovered'].includes(op.status)
    );
  }

  private saveOperation(op: ReceiveOperation): void {
    if (typeof window === 'undefined') return;
    const ops = this.getAllOperations();
    const index = ops.findIndex(o => o.id === op.id);
    if (index >= 0) {
      ops[index] = op;
    } else {
      ops.push(op);
    }
    localStorage.setItem(OPERATIONS_KEY, JSON.stringify(ops));
  }

  getOperation(id: string): ReceiveOperation | null {
    return this.getAllOperations().find(o => o.id === id) || null;
  }

  getAllOperations(): ReceiveOperation[] {
    if (typeof window === 'undefined') return [];
    const data = localStorage.getItem(OPERATIONS_KEY);
    return data ? JSON.parse(data) : [];
  }

  private removeOperation(id: string): void {
    if (typeof window === 'undefined') return;
    const ops = this.getAllOperations().filter(o => o.id !== id);
    localStorage.setItem(OPERATIONS_KEY, JSON.stringify(ops));
  }
}
