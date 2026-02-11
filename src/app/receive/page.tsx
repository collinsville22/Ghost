'use client';

import { useEffect, useCallback, useState, useMemo } from 'react';
import { useWallet, useConnection } from '@solana/wallet-adapter-react';
import { WalletMultiButton } from '@solana/wallet-adapter-react-ui';
import { Keypair, PublicKey } from '@solana/web3.js';
import Link from 'next/link';
import Image from 'next/image';
import { SUPPORTED_TOKENS, Token, formatTokenAmount } from '@/lib/tokens';
import { fetchTokenPrice } from '@/lib/api';
import { shortenAddress } from '@/lib/utils';
import { getGhostClient } from '@/lib/ghost-client';
import {
  PrivateReceiveService,
  ReceiveWallet,
  ReceiveWalletState,
  ReceiveOperation,
  deriveReceiveKeypair,
  getReceiveWallets,
  createReceiveWallet,
  removeReceiveWallet,
} from '@/lib/private-receive';

type ViewMode = 'list' | 'detail' | 'reshield' | 'recovery';

function getRpcUrl(): string {
  if (typeof window !== 'undefined') {
    return `${window.location.origin}/api/rpc`;
  }
  return 'http://localhost:3000/api/rpc';
}
const REFRESH_INTERVAL_MS = 30000;
const COPY_FEEDBACK_MS = 2000;

function Header(): JSX.Element {
  return (
    <header className="relative z-50 bg-stone-50">
      <div className="max-w-7xl mx-auto px-6 lg:px-8">
        <div className="flex items-center justify-between h-16 lg:h-20 border-b-2 border-stone-900">
          <Link href="/" className="flex items-center gap-3">
            <Image src="/ghost-logo.jpg" alt="Ghost" width={40} height={40} className="grayscale contrast-125" />
            <span className="font-[family-name:var(--font-display)] text-xl font-semibold tracking-tight uppercase">Ghost</span>
          </Link>
          <nav className="flex items-center gap-8">
            <Link href="/dashboard" className="font-[family-name:var(--font-body)] text-sm tracking-wide uppercase text-stone-500 hover:text-stone-900 transition-colors">
              Dashboard
            </Link>
            <Link href="/pay" className="font-[family-name:var(--font-body)] text-sm font-semibold tracking-wide uppercase">
              Pay
            </Link>
            <div className="flex items-center gap-2 pl-6 border-l-2 border-stone-900">
              <span className="relative flex h-2 w-2">
                <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-green-600 opacity-75"></span>
                <span className="relative inline-flex rounded-full h-2 w-2 bg-green-600"></span>
              </span>
              <span className="font-[family-name:var(--font-mono)] text-xs uppercase tracking-widest">Live</span>
            </div>
            <WalletMultiButton />
          </nav>
        </div>
      </div>
    </header>
  );
}

function SpinnerIcon({ className }: { className?: string }): JSX.Element {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none">
      <circle cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="2" strokeOpacity="0.25" />
      <path d="M12 2a10 10 0 0110 10" stroke="currentColor" strokeWidth="2" />
    </svg>
  );
}

function BackButton({ onClick, disabled }: { onClick: () => void; disabled?: boolean }): JSX.Element {
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      className="mb-6 font-[family-name:var(--font-mono)] text-xs text-stone-500 hover:text-stone-900 transition-colors flex items-center gap-2"
    >
      <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2">
        <path strokeLinecap="round" strokeLinejoin="round" d="M15 19l-7-7 7-7" />
      </svg>
      Back
    </button>
  );
}

function formatTimeAgo(timestamp: number): string {
  const seconds = Math.floor((Date.now() - timestamp) / 1000);
  if (seconds < 60) return 'just now';
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ago`;
  return `${Math.floor(seconds / 86400)}d ago`;
}

export default function ReceivePage(): JSX.Element {
  const wallet = useWallet();
  const { publicKey, connected, signMessage } = wallet;
  const { connection } = useConnection();

  const [viewMode, setViewMode] = useState<ViewMode>('list');
  const [wallets, setWallets] = useState<ReceiveWallet[]>([]);
  const [selectedWallet, setSelectedWallet] = useState<ReceiveWallet | null>(null);
  const [selectedKeypair, setSelectedKeypair] = useState<Keypair | null>(null);
  const [walletState, setWalletState] = useState<ReceiveWalletState | null>(null);
  const [tokenPrices, setTokenPrices] = useState<Record<string, number>>({});
  const [pendingOperations, setPendingOperations] = useState<ReceiveOperation[]>([]);

  const [isCreating, setIsCreating] = useState(false);
  const [isSelecting, setIsSelecting] = useState<number | null>(null);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [isProcessing, setIsProcessing] = useState(false);
  const [copied, setCopied] = useState(false);

  const [selectedToken, setSelectedToken] = useState<Token>(SUPPORTED_TOKENS[0]);
  const [amount, setAmount] = useState('');
  const [statusMessage, setStatusMessage] = useState('');
  const [errorMessage, setErrorMessage] = useState('');
  const [progress, setProgress] = useState(0);

  const [selectedOperation, setSelectedOperation] = useState<ReceiveOperation | null>(null);
  const [recoveryAction, setRecoveryAction] = useState<'reshield' | 'withdraw'>('reshield');

  const receiveService = useMemo(() => new PrivateReceiveService(getRpcUrl()), []);

  const loadPrices = useCallback(async () => {
    const prices: Record<string, number> = {};
    for (const token of SUPPORTED_TOKENS) {
      try {
        prices[token.symbol] = await fetchTokenPrice(token.symbol);
      } catch {
        prices[token.symbol] = 0;
      }
    }
    setTokenPrices(prices);
  }, []);

  const loadWallets = useCallback(() => {
    setWallets(getReceiveWallets());
  }, []);

  const loadPendingOperations = useCallback(() => {
    setPendingOperations(receiveService.getPendingOperations());
  }, [receiveService]);

  const loadWalletState = useCallback(async (wallet: ReceiveWallet, keypair: Keypair) => {
    setIsRefreshing(true);
    try {
      const state = await receiveService.getWalletState(wallet, keypair, tokenPrices);
      setWalletState(state);
    } catch {
      setErrorMessage('Failed to load wallet state');
    } finally {
      setIsRefreshing(false);
    }
  }, [receiveService, tokenPrices]);

  const handleCreateWallet = useCallback(async () => {
    if (!signMessage || !publicKey) {
      setErrorMessage('Wallet not connected or does not support message signing');
      return;
    }

    setIsCreating(true);
    setErrorMessage('');

    try {
      const { wallet, keypair } = await createReceiveWallet(
        signMessage,
        publicKey.toBase58()
      );
      loadWallets();
      setSelectedWallet(wallet);
      setSelectedKeypair(keypair);
      await loadWalletState(wallet, keypair);
      setViewMode('detail');
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      if (message.includes('User rejected')) {
        setErrorMessage('Signature request was rejected');
      } else {
        setErrorMessage(`Failed to create wallet: ${message}`);
      }
    } finally {
      setIsCreating(false);
    }
  }, [signMessage, publicKey, loadWallets, loadWalletState]);

  const handleSelectWallet = useCallback(async (wallet: ReceiveWallet) => {
    if (!signMessage || !publicKey) return;

    setIsSelecting(wallet.index);
    setErrorMessage('');

    try {
      const keypair = await deriveReceiveKeypair(signMessage, publicKey.toBase58(), wallet.index);
      setSelectedKeypair(keypair);
      setSelectedWallet(wallet);
      await loadWalletState(wallet, keypair);
      setViewMode('detail');
    } catch {
      setErrorMessage('Failed to access wallet. Please try again.');
    } finally {
      setIsSelecting(null);
    }
  }, [signMessage, publicKey, loadWalletState]);

  const handleCopyAddress = async () => {
    if (!selectedKeypair) return;
    try {
      await navigator.clipboard.writeText(selectedKeypair.publicKey.toBase58());
      setCopied(true);
      setTimeout(() => setCopied(false), COPY_FEEDBACK_MS);
    } catch {
      const textArea = document.createElement('textarea');
      textArea.value = selectedKeypair.publicKey.toBase58();
      document.body.appendChild(textArea);
      textArea.select();
      document.execCommand('copy');
      document.body.removeChild(textArea);
      setCopied(true);
      setTimeout(() => setCopied(false), COPY_FEEDBACK_MS);
    }
  };

  const handleReshield = async () => {
    if (!selectedKeypair || !walletState || !selectedWallet || !publicKey) return;

    const parsedAmount = parseFloat(amount);
    if (isNaN(parsedAmount) || parsedAmount <= 0) {
      setErrorMessage('Invalid amount');
      return;
    }

    const balance = walletState.balances[selectedToken.symbol]?.balance || 0;
    if (parsedAmount > balance) {
      setErrorMessage('Insufficient balance');
      return;
    }

    setIsProcessing(true);
    setStatusMessage('Starting reshield...');
    setErrorMessage('');
    setProgress(0);

    try {
      const ghostClient = getGhostClient(connection, wallet);

      const result = await receiveService.reshieldToPrivacyCash(
        selectedKeypair,
        ghostClient,
        selectedToken,
        parsedAmount,
        selectedWallet.index,
        (status, prog) => {
          setStatusMessage(status);
          setProgress(prog);
        }
      );

      if (result.success) {
        setStatusMessage('Reshield successful! Funds added to your Privacy Cash balance.');
        setAmount('');
        await loadWalletState(selectedWallet, selectedKeypair);
        setTimeout(() => {
          setViewMode('detail');
          setStatusMessage('');
          setProgress(0);
        }, 2000);
      } else {
        setErrorMessage(result.error || 'Reshield failed');
        loadPendingOperations();
      }
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : 'Reshield failed');
      loadPendingOperations();
    } finally {
      setIsProcessing(false);
    }
  };

  const handleRecovery = async () => {
    if (!selectedOperation || !signMessage || !publicKey) return;

    setIsProcessing(true);
    setStatusMessage('Starting recovery...');
    setErrorMessage('');

    try {
      const ghostClient = getGhostClient(connection, wallet);

      const result = await receiveService.recoverOperation(
        signMessage,
        publicKey.toBase58(),
        selectedOperation.id,
        ghostClient,
        recoveryAction,
        recoveryAction === 'withdraw' ? publicKey.toBase58() : undefined,
        (msg) => setStatusMessage(msg)
      );

      if (result.success) {
        setStatusMessage('Recovery successful!');
        loadPendingOperations();
        setTimeout(() => {
          setViewMode('list');
          setSelectedOperation(null);
          setStatusMessage('');
        }, 2000);
      } else {
        setErrorMessage(result.error || 'Recovery failed');
      }
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : 'Recovery failed');
    } finally {
      setIsProcessing(false);
    }
  };

  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);

  const handleDeleteWallet = (confirmed: boolean = false) => {
    if (!selectedWallet) return;

    if (walletState && walletState.totalUsdValue > 0.01 && !confirmed) {
      setShowDeleteConfirm(true);
      return;
    }

    removeReceiveWallet(selectedWallet.index);
    loadWallets();
    setViewMode('list');
    setSelectedWallet(null);
    setSelectedKeypair(null);
    setWalletState(null);
    setShowDeleteConfirm(false);
  };

  const navigateToReshield = () => {
    setViewMode('reshield');
    setAmount('');
    setErrorMessage('');
    setStatusMessage('');
  };

  const navigateToDetail = () => {
    setViewMode('detail');
    setErrorMessage('');
    setStatusMessage('');
  };

  const navigateToRecovery = (op: ReceiveOperation) => {
    setSelectedOperation(op);
    setViewMode('recovery');
    setErrorMessage('');
    setStatusMessage('');
  };

  const resetToList = () => {
    setViewMode('list');
    setSelectedWallet(null);
    setSelectedKeypair(null);
    setWalletState(null);
    setErrorMessage('');
    setStatusMessage('');
    setShowDeleteConfirm(false);
  };

  useEffect(() => {
    loadWallets();
    loadPrices();
    loadPendingOperations();
  }, [loadWallets, loadPrices, loadPendingOperations]);

  useEffect(() => {
    if (!selectedWallet || !selectedKeypair) return;
    const interval = setInterval(() => {
      loadWalletState(selectedWallet, selectedKeypair);
    }, REFRESH_INTERVAL_MS);
    return () => clearInterval(interval);
  }, [selectedWallet, selectedKeypair, loadWalletState]);

  if (!connected) {
    return (
      <div className="min-h-screen bg-stone-50">
        <Header />
        <main className="flex items-center justify-center min-h-[calc(100vh-80px)] px-8">
          <div className="text-center max-w-md">
            <div className="w-24 h-24 mx-auto mb-10 border-2 border-stone-900 flex items-center justify-center">
              <svg className="w-12 h-12 text-stone-400" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="1">
                <path strokeLinecap="round" strokeLinejoin="round" d="M3 10h18M7 15h1m4 0h1m-7 4h12a3 3 0 003-3V8a3 3 0 00-3-3H6a3 3 0 00-3 3v8a3 3 0 003 3z" />
              </svg>
            </div>
            <h1 className="font-[family-name:var(--font-display)] text-4xl font-semibold text-stone-900 mb-4">
              Receive Privately
            </h1>
            <p className="font-[family-name:var(--font-body)] text-stone-500 mb-10">
              Connect your wallet to create private receive addresses.
            </p>
            <WalletMultiButton />
          </div>
        </main>
      </div>
    );
  }

  const renderListView = () => (
    <>
      {pendingOperations.length > 0 && (
        <div className="mb-6 p-4 bg-amber-50 border-2 border-amber-400">
          <h3 className="font-[family-name:var(--font-body)] text-sm font-semibold text-amber-800 mb-2">
            Pending Recovery
          </h3>
          <p className="font-[family-name:var(--font-mono)] text-xs text-amber-700 mb-3">
            {pendingOperations.length} operation(s) need attention
          </p>
          {pendingOperations.map(op => (
            <button
              key={op.id}
              onClick={() => navigateToRecovery(op)}
              className="w-full mb-2 p-3 bg-amber-100 hover:bg-amber-200 transition-colors text-left"
            >
              <div className="flex items-center justify-between">
                <span className="font-[family-name:var(--font-mono)] text-xs text-amber-800">
                  Wallet #{op.walletIndex} - {op.status}
                </span>
                <span className="font-[family-name:var(--font-mono)] text-xs text-amber-600">
                  {formatTimeAgo(op.createdAt)}
                </span>
              </div>
              {op.error && (
                <p className="font-[family-name:var(--font-mono)] text-xs text-red-600 mt-1 truncate">
                  {op.error}
                </p>
              )}
            </button>
          ))}
        </div>
      )}

      <button
        onClick={handleCreateWallet}
        disabled={isCreating || isSelecting !== null}
        className="w-full mb-6 p-4 border-2 border-dashed border-stone-300 hover:border-stone-900 transition-colors flex items-center justify-center gap-3 disabled:opacity-50 disabled:cursor-not-allowed"
      >
        {isCreating ? (
          <SpinnerIcon className="w-5 h-5 animate-spin" />
        ) : (
          <svg className="w-5 h-5 text-stone-400" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2">
            <path strokeLinecap="round" strokeLinejoin="round" d="M12 4v16m8-8H4" />
          </svg>
        )}
        <span className="font-[family-name:var(--font-mono)] text-sm text-stone-600">
          {isCreating ? 'Creating...' : 'Create New Receive Address'}
        </span>
      </button>

      {wallets.length === 0 ? (
        <div className="text-center py-12 border-2 border-stone-200 bg-white">
          <svg className="w-12 h-12 mx-auto mb-4 text-stone-300" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="1">
            <path strokeLinecap="round" strokeLinejoin="round" d="M20 13V6a2 2 0 00-2-2H6a2 2 0 00-2 2v7m16 0v5a2 2 0 01-2 2H6a2 2 0 01-2-2v-5m16 0h-2.586a1 1 0 00-.707.293l-2.414 2.414a1 1 0 01-.707.293h-3.172a1 1 0 01-.707-.293l-2.414-2.414A1 1 0 006.586 13H4" />
          </svg>
          <p className="font-[family-name:var(--font-body)] text-stone-500">
            No receive wallets yet
          </p>
          <p className="font-[family-name:var(--font-mono)] text-xs text-stone-400 mt-2">
            Create one to start receiving privately
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {wallets.map(w => (
            <button
              key={w.index}
              onClick={() => handleSelectWallet(w)}
              disabled={isSelecting !== null || isCreating}
              className="w-full p-4 bg-white border-2 border-stone-200 hover:border-stone-900 transition-colors text-left disabled:opacity-50 disabled:cursor-not-allowed"
            >
              <div className="flex items-center justify-between">
                <div>
                  <p className="font-[family-name:var(--font-mono)] text-sm font-medium text-stone-900">
                    {w.label || `Receive Wallet #${w.index}`}
                  </p>
                  <p className="font-[family-name:var(--font-mono)] text-xs text-stone-400 mt-1">
                    {shortenAddress(w.publicKey)}
                  </p>
                </div>
                <div className="text-right flex items-center gap-2">
                  {isSelecting === w.index ? (
                    <SpinnerIcon className="w-4 h-4 animate-spin text-stone-500" />
                  ) : (
                    <p className="font-[family-name:var(--font-mono)] text-xs text-stone-400">
                      Created {formatTimeAgo(w.createdAt)}
                    </p>
                  )}
                </div>
              </div>
            </button>
          ))}
        </div>
      )}

      <div className="mt-8 p-4 bg-blue-50 border border-blue-200">
        <h3 className="font-[family-name:var(--font-body)] text-sm font-medium text-blue-900 mb-3">
          How It Works
        </h3>
        <ul className="space-y-2">
          <li className="font-[family-name:var(--font-mono)] text-xs text-blue-700 flex items-start gap-2">
            <span className="text-blue-400">1.</span>
            Create a receive address and share it with the sender
          </li>
          <li className="font-[family-name:var(--font-mono)] text-xs text-blue-700 flex items-start gap-2">
            <span className="text-blue-400">2.</span>
            When funds arrive, reshield them to your Privacy Cash balance
          </li>
          <li className="font-[family-name:var(--font-mono)] text-xs text-blue-700 flex items-start gap-2">
            <span className="text-blue-400">3.</span>
            Funds are now private and can be used across Ghost features
          </li>
        </ul>
      </div>
    </>
  );

  const renderDetailView = () => {
    if (!selectedWallet || !walletState || !selectedKeypair) return null;

    const positiveBalances = Object.values(walletState.balances).filter(b => b.balance > 0);

    return (
      <>
        <BackButton onClick={resetToList} />

        <div className="bg-white border-2 border-stone-900 p-6 mb-6">
          <div className="flex items-center justify-between mb-4">
            <h2 className="font-[family-name:var(--font-display)] text-xl font-semibold text-stone-900">
              {selectedWallet.label || `Receive Wallet #${selectedWallet.index}`}
            </h2>
            {isRefreshing && <SpinnerIcon className="w-4 h-4 animate-spin text-stone-400" />}
          </div>

          <div className="mb-6">
            <p className="font-[family-name:var(--font-mono)] text-xs text-stone-400 mb-2">RECEIVE ADDRESS</p>
            <div className="flex items-center gap-2">
              <p className="font-[family-name:var(--font-mono)] text-sm text-stone-900 break-all flex-1">
                {selectedKeypair.publicKey.toBase58()}
              </p>
              <button
                onClick={handleCopyAddress}
                className="px-3 py-1 font-[family-name:var(--font-mono)] text-xs bg-stone-100 hover:bg-stone-200 transition-colors"
              >
                {copied ? 'Copied!' : 'Copy'}
              </button>
            </div>
            <p className="font-[family-name:var(--font-mono)] text-xs text-stone-400 mt-2">
              Share this address to receive funds
            </p>
          </div>

          <div className="mb-6">
            <p className="font-[family-name:var(--font-mono)] text-xs text-stone-400 mb-2">WALLET BALANCE</p>
            {positiveBalances.length === 0 ? (
              <p className="font-[family-name:var(--font-mono)] text-sm text-stone-400">
                No funds received yet
              </p>
            ) : (
              <div className="space-y-2">
                {positiveBalances.map(b => (
                  <div key={b.token.symbol} className="flex items-center justify-between py-2 border-b border-stone-100">
                    <span className="font-[family-name:var(--font-mono)] text-sm text-stone-900">
                      {formatTokenAmount(b.balance, b.token.decimals, 6)} {b.token.symbol}
                    </span>
                    <span className="font-[family-name:var(--font-mono)] text-xs text-stone-500">
                      ${b.usdValue.toFixed(2)}
                    </span>
                  </div>
                ))}
              </div>
            )}
            <div className="flex justify-between mt-3 pt-3 border-t border-stone-200">
              <span className="font-[family-name:var(--font-mono)] text-xs text-stone-500">Total Value</span>
              <span className="font-[family-name:var(--font-mono)] text-sm font-semibold text-stone-900">
                ${walletState.totalUsdValue.toFixed(2)}
              </span>
            </div>
          </div>

          <div className="space-y-3">
            <button
              onClick={navigateToReshield}
              disabled={!walletState.hasReshieldableBalance}
              className="w-full py-3 font-[family-name:var(--font-body)] font-medium bg-stone-900 text-white hover:bg-stone-800 transition-colors disabled:bg-stone-300 disabled:cursor-not-allowed"
            >
              Reshield to Privacy Cash
            </button>

            <button
              onClick={() => handleDeleteWallet(false)}
              className="w-full py-3 font-[family-name:var(--font-mono)] text-xs text-red-500 hover:text-red-700 transition-colors border border-red-200 hover:border-red-400"
            >
              Delete Wallet
            </button>
          </div>
        </div>

        {showDeleteConfirm && (
          <div className="mb-6 p-4 bg-red-50 border-2 border-red-400">
            <h3 className="font-[family-name:var(--font-body)] text-sm font-semibold text-red-800 mb-2">
              Warning: Wallet Has Balance
            </h3>
            <p className="font-[family-name:var(--font-mono)] text-xs text-red-700 mb-4">
              This wallet has ${walletState.totalUsdValue.toFixed(2)} in funds. Deleting it will remove the wallet from your list, but you can always recover the address later by creating a new wallet with the same index.
            </p>
            <div className="flex gap-3">
              <button
                onClick={() => handleDeleteWallet(true)}
                className="flex-1 py-2 font-[family-name:var(--font-mono)] text-xs bg-red-600 text-white hover:bg-red-700 transition-colors"
              >
                Delete Anyway
              </button>
              <button
                onClick={() => setShowDeleteConfirm(false)}
                className="flex-1 py-2 font-[family-name:var(--font-mono)] text-xs bg-stone-200 text-stone-700 hover:bg-stone-300 transition-colors"
              >
                Cancel
              </button>
            </div>
          </div>
        )}

        <div className="p-4 bg-green-50 border border-green-200">
          <h3 className="font-[family-name:var(--font-body)] text-sm font-medium text-green-900 mb-2">
            Privacy Note
          </h3>
          <p className="font-[family-name:var(--font-mono)] text-xs text-green-700">
            Reshielding uses ZK proofs to deposit funds directly to your main Privacy Cash balance.
            After reshielding, there is no on-chain link between this receive address and your main wallet.
          </p>
        </div>
      </>
    );
  };

  const renderReshieldView = () => {
    if (!selectedWallet || !walletState || !selectedKeypair) return null;

    const positiveBalances = Object.values(walletState.balances).filter(b => b.balance > 0);
    const currentBalance = walletState.balances[selectedToken.symbol]?.balance || 0;

    return (
      <>
        <BackButton onClick={navigateToDetail} disabled={isProcessing} />

        <div className="bg-white border-2 border-stone-900 p-6">
          <h2 className="font-[family-name:var(--font-display)] text-xl font-semibold text-stone-900 mb-2">
            Reshield to Privacy Cash
          </h2>
          <p className="font-[family-name:var(--font-mono)] text-xs text-stone-500 mb-6">
            Send funds from this receive wallet to your main Privacy Cash balance
          </p>

          <div className="mb-6">
            <label className="font-[family-name:var(--font-mono)] text-xs uppercase tracking-[0.2em] text-stone-400 block mb-3">
              Token
            </label>
            <div className="flex flex-wrap gap-2">
              {positiveBalances.map(b => (
                <button
                  key={b.token.symbol}
                  onClick={() => {
                    setSelectedToken(b.token);
                    setAmount('');
                  }}
                  disabled={isProcessing}
                  className={`px-4 py-2 font-[family-name:var(--font-mono)] text-sm transition-colors ${
                    selectedToken.symbol === b.token.symbol
                      ? 'bg-stone-900 text-white'
                      : 'bg-stone-100 text-stone-600 hover:bg-stone-200'
                  }`}
                >
                  {b.token.symbol}
                  <span className="ml-2 text-xs opacity-70">
                    {formatTokenAmount(b.balance, b.token.decimals, 4)}
                  </span>
                </button>
              ))}
            </div>
          </div>

          <div className="mb-6">
            <label className="font-[family-name:var(--font-mono)] text-xs uppercase tracking-[0.2em] text-stone-400 block mb-3">
              Amount
            </label>
            <div className="flex">
              <input
                type="text"
                inputMode="decimal"
                value={amount}
                onChange={e => {
                  if (/^[0-9]*\.?[0-9]*$/.test(e.target.value)) {
                    setAmount(e.target.value);
                  }
                }}
                placeholder="0.00"
                disabled={isProcessing}
                className="flex-1 py-4 px-5 font-[family-name:var(--font-mono)] text-xl bg-stone-50 border border-stone-200 border-r-0"
              />
              <div className="flex items-center px-4 bg-stone-100 border border-stone-200 font-[family-name:var(--font-mono)] text-sm text-stone-500">
                {selectedToken.symbol}
              </div>
            </div>
            <div className="flex justify-between mt-2">
              <span className="font-[family-name:var(--font-mono)] text-xs text-stone-400">
                Available: {formatTokenAmount(currentBalance, selectedToken.decimals, 6)}
              </span>
              <button
                onClick={() => setAmount(currentBalance.toString())}
                disabled={isProcessing}
                className="font-[family-name:var(--font-mono)] text-xs text-stone-500 hover:text-stone-900"
              >
                Max
              </button>
            </div>
          </div>

          {isProcessing && (
            <div className="mb-6">
              <div className="flex items-center justify-between mb-2">
                <span className="font-[family-name:var(--font-mono)] text-xs text-stone-500">
                  {statusMessage}
                </span>
                <span className="font-[family-name:var(--font-mono)] text-xs text-stone-400">
                  {progress}%
                </span>
              </div>
              <div className="h-2 bg-stone-200 overflow-hidden">
                <div
                  className="h-full bg-stone-900 transition-all duration-300"
                  style={{ width: `${progress}%` }}
                />
              </div>
            </div>
          )}

          {statusMessage && !isProcessing && (
            <div className="mb-6 p-4 bg-green-50 border border-green-200">
              <p className="font-[family-name:var(--font-mono)] text-sm text-green-700">{statusMessage}</p>
            </div>
          )}

          <button
            onClick={handleReshield}
            disabled={isProcessing || !amount || parseFloat(amount) <= 0}
            className="w-full py-4 font-[family-name:var(--font-body)] font-medium bg-stone-900 text-white hover:bg-stone-800 transition-colors disabled:bg-stone-300 disabled:cursor-not-allowed flex items-center justify-center gap-2"
          >
            {isProcessing ? (
              <>
                <SpinnerIcon className="w-5 h-5 animate-spin" />
                Processing...
              </>
            ) : (
              'Reshield to Privacy Cash'
            )}
          </button>

          <p className="mt-4 font-[family-name:var(--font-mono)] text-xs text-stone-400 text-center">
            Funds will be deposited to your main Privacy Cash balance using ZK proofs.
          </p>
        </div>
      </>
    );
  };

  const renderRecoveryView = () => {
    if (!selectedOperation) return null;

    return (
      <>
        <BackButton onClick={resetToList} disabled={isProcessing} />

        <div className="bg-white border-2 border-amber-400 p-6">
          <h2 className="font-[family-name:var(--font-display)] text-xl font-semibold text-stone-900 mb-2">
            Recover Operation
          </h2>
          <p className="font-[family-name:var(--font-mono)] text-xs text-stone-500 mb-6">
            Operation {selectedOperation.id.slice(0, 16)}...
          </p>

          <div className="mb-6 p-4 bg-stone-50 border border-stone-200">
            <div className="flex justify-between mb-2">
              <span className="font-[family-name:var(--font-mono)] text-xs text-stone-500">Status</span>
              <span className="font-[family-name:var(--font-mono)] text-xs text-amber-600 font-semibold">
                {selectedOperation.status.toUpperCase()}
              </span>
            </div>
            <div className="flex justify-between mb-2">
              <span className="font-[family-name:var(--font-mono)] text-xs text-stone-500">Wallet</span>
              <span className="font-[family-name:var(--font-mono)] text-xs text-stone-700">
                #{selectedOperation.walletIndex}
              </span>
            </div>
            {selectedOperation.token && (
              <div className="flex justify-between mb-2">
                <span className="font-[family-name:var(--font-mono)] text-xs text-stone-500">Token</span>
                <span className="font-[family-name:var(--font-mono)] text-xs text-stone-700">
                  {selectedOperation.amount} {selectedOperation.token}
                </span>
              </div>
            )}
            {selectedOperation.error && (
              <div className="mt-3 pt-3 border-t border-stone-200">
                <p className="font-[family-name:var(--font-mono)] text-xs text-red-600">
                  {selectedOperation.error}
                </p>
              </div>
            )}
          </div>

          <div className="mb-6">
            <label className="font-[family-name:var(--font-mono)] text-xs uppercase tracking-[0.2em] text-stone-400 block mb-3">
              Recovery Action
            </label>
            <div className="space-y-2">
              <button
                onClick={() => setRecoveryAction('reshield')}
                className={`w-full p-3 text-left transition-colors ${
                  recoveryAction === 'reshield'
                    ? 'bg-stone-900 text-white'
                    : 'bg-stone-100 text-stone-600 hover:bg-stone-200'
                }`}
              >
                <span className="font-[family-name:var(--font-mono)] text-sm font-medium">
                  Reshield to Privacy Cash
                </span>
                <p className="font-[family-name:var(--font-mono)] text-xs opacity-70 mt-1">
                  Retry depositing funds to your Privacy Cash balance
                </p>
              </button>
              <button
                onClick={() => setRecoveryAction('withdraw')}
                className={`w-full p-3 text-left transition-colors ${
                  recoveryAction === 'withdraw'
                    ? 'bg-stone-900 text-white'
                    : 'bg-stone-100 text-stone-600 hover:bg-stone-200'
                }`}
              >
                <span className="font-[family-name:var(--font-mono)] text-sm font-medium">
                  Withdraw to Main Wallet
                </span>
                <p className="font-[family-name:var(--font-mono)] text-xs opacity-70 mt-1">
                  Send funds directly to your connected wallet (no privacy)
                </p>
              </button>
            </div>
          </div>

          {statusMessage && (
            <div className="mb-6 p-4 bg-blue-50 border border-blue-200">
              <p className="font-[family-name:var(--font-mono)] text-sm text-blue-700">{statusMessage}</p>
            </div>
          )}

          <button
            onClick={handleRecovery}
            disabled={isProcessing}
            className="w-full py-4 font-[family-name:var(--font-body)] font-medium bg-amber-500 text-white hover:bg-amber-600 transition-colors disabled:bg-stone-300 disabled:cursor-not-allowed flex items-center justify-center gap-2"
          >
            {isProcessing ? (
              <>
                <SpinnerIcon className="w-5 h-5 animate-spin" />
                Recovering...
              </>
            ) : (
              'Recover Funds'
            )}
          </button>
        </div>
      </>
    );
  };

  const getViewTitle = (): string => {
    switch (viewMode) {
      case 'list': return 'Receive Wallets';
      case 'detail': return 'Wallet Details';
      case 'reshield': return 'Reshield';
      case 'recovery': return 'Recovery';
    }
  };

  return (
    <div className="min-h-screen bg-stone-50">
      <Header />

      <main className="relative z-10 py-12">
        <div style={{ maxWidth: '640px', margin: '0 auto', padding: '0 24px' }}>
          <div className="mb-8">
            <p className="font-[family-name:var(--font-mono)] text-xs uppercase tracking-[0.25em] text-stone-400 mb-2">
              Private Receive
            </p>
            <h1 className="font-[family-name:var(--font-display)] text-4xl font-semibold text-stone-900">
              {getViewTitle()}
            </h1>
          </div>

          {errorMessage && (
            <div className="mb-6 p-4 bg-red-50 border-2 border-red-200">
              <p className="font-[family-name:var(--font-mono)] text-sm text-red-600">{errorMessage}</p>
            </div>
          )}

          {viewMode === 'list' && renderListView()}
          {viewMode === 'detail' && renderDetailView()}
          {viewMode === 'reshield' && renderReshieldView()}
          {viewMode === 'recovery' && renderRecoveryView()}
        </div>
      </main>
    </div>
  );
}
