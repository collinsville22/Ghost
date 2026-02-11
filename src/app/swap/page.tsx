'use client';

import { useState, useEffect, useCallback, ChangeEvent } from 'react';
import { useWallet } from '@solana/wallet-adapter-react';
import { WalletMultiButton } from '@solana/wallet-adapter-react-ui';
import { Connection } from '@solana/web3.js';
import Link from 'next/link';
import Image from 'next/image';
import {
  PrivateSwapService,
  SWAP_SUPPORTED_TOKENS,
  SwapToken,
  SwapQuote,
  SwapOperation,
  SwapStatus,
} from '@/lib/private-swap';
import { getGhostClient, GhostClient } from '@/lib/ghost-client';

function getRpcUrl(): string {
  if (typeof window !== 'undefined') {
    return `${window.location.origin}/api/rpc`;
  }
  return 'http://localhost:3000/api/rpc';
}

const STATUS_MESSAGES: Record<SwapStatus, string> = {
  pending: 'Preparing swap...',
  withdrawing: 'Withdrawing from Privacy Cash...',
  withdrawn: 'Confirming withdrawal...',
  swapping: 'Executing swap on Jupiter...',
  swapped: 'Confirming swap...',
  reshielding: 'Reshielding to Privacy Cash...',
  completed: 'Swap complete!',
  failed: 'Swap failed',
  recovered: 'Funds recovered',
};

const MIN_SWAP_AMOUNTS: Record<SwapToken, number> = {
  SOL: 0.01,
  USDC: 0.1,
  USDT: 0.1,
  ZEC: 0.001,
  ORE: 0.1,
  STORE: 0.1,
};

const SLIPPAGE_OPTIONS = [0.1, 0.5, 1.0] as const;
const LAMPORTS_MULTIPLIER = 1e9;
const FEE_RESERVE_LAMPORTS = 10_000_000;
const QUOTE_DEBOUNCE_MS = 500;

type RecoveryOption = 'retry' | 'reshield-input' | 'reshield-output' | 'withdraw';

interface PendingOperation extends SwapOperation {
  balances: {
    input: number;
    output: number;
    sol: number;
  };
}

interface ShieldedBalances extends Record<SwapToken, number> {}

const createInitialBalances = (): ShieldedBalances => ({
  SOL: 0,
  USDC: 0,
  USDT: 0,
  ZEC: 0,
  ORE: 0,
  STORE: 0,
});

export default function SwapPage() {
  const wallet = useWallet();
  const { publicKey, connected, signMessage } = wallet;

  const [inputToken, setInputToken] = useState<SwapToken>('SOL');
  const [outputToken, setOutputToken] = useState<SwapToken>('USDC');
  const [inputAmount, setInputAmount] = useState('');
  const [slippage, setSlippage] = useState<number>(0.5);

  const [quote, setQuote] = useState<SwapQuote | null>(null);
  const [isLoadingQuote, setIsLoadingQuote] = useState(false);
  const [quoteError, setQuoteError] = useState<string | null>(null);

  const [shieldedBalances, setShieldedBalances] = useState<ShieldedBalances>(createInitialBalances);
  const [isLoadingBalances, setIsLoadingBalances] = useState(false);

  const [isSwapping, setIsSwapping] = useState(false);
  const [swapStatus, setSwapStatus] = useState<SwapStatus | null>(null);
  const [swapProgress, setSwapProgress] = useState(0);
  const [swapMessage, setSwapMessage] = useState('');
  const [swapError, setSwapError] = useState<string | null>(null);
  const [completedSwap, setCompletedSwap] = useState<SwapOperation | null>(null);

  const [pendingOperations, setPendingOperations] = useState<PendingOperation[]>([]);
  const [showRecovery, setShowRecovery] = useState(false);
  const [isRecovering, setIsRecovering] = useState(false);

  const [swapService] = useState(() => new PrivateSwapService(getRpcUrl()));
  const [connection] = useState(() => new Connection(getRpcUrl()));
  const [ghostClient, setGhostClient] = useState<GhostClient | null>(null);

  useEffect(() => {
    if (connected && publicKey) {
      const client = getGhostClient(connection, wallet);
      setGhostClient(client);
    }
  }, [connected, publicKey, connection, wallet]);

  const loadBalances = useCallback(async () => {
    if (!ghostClient || !connected) return;

    setIsLoadingBalances(true);
    try {
      const balances = createInitialBalances();

      await ghostClient.initialize();

      try {
        balances.SOL = await ghostClient.getBalance();
      } catch {
        balances.SOL = 0;
      }

      const splTokens: SwapToken[] = ['USDC', 'USDT', 'ZEC', 'ORE', 'STORE'];
      await Promise.all(
        splTokens.map(async (token) => {
          try {
            const tokenInfo = SWAP_SUPPORTED_TOKENS[token];
            balances[token] = await ghostClient.getBalanceSPL(tokenInfo.mint);
          } catch {
            balances[token] = 0;
          }
        })
      );

      setShieldedBalances(balances);
    } catch {
      setShieldedBalances(createInitialBalances());
    } finally {
      setIsLoadingBalances(false);
    }
  }, [ghostClient, connected]);

  useEffect(() => {
    loadBalances();
  }, [loadBalances]);

  const checkPendingOperations = useCallback(async () => {
    if (!signMessage) return;

    try {
      const pending = await swapService.getPendingOperations(signMessage);
      setPendingOperations(pending);
      if (pending.length > 0) {
        setShowRecovery(true);
      }
    } catch {
      setPendingOperations([]);
    }
  }, [signMessage, swapService]);

  useEffect(() => {
    if (connected && signMessage) {
      checkPendingOperations();
    }
  }, [connected, signMessage, checkPendingOperations]);

  useEffect(() => {
    const fetchQuote = async () => {
      const amount = parseFloat(inputAmount);
      if (!amount || amount <= 0 || inputToken === outputToken) {
        setQuote(null);
        setQuoteError(null);
        return;
      }

      const minAmount = MIN_SWAP_AMOUNTS[inputToken];
      if (amount < minAmount) {
        setQuote(null);
        setQuoteError(`Minimum swap amount is ${minAmount} ${inputToken}`);
        return;
      }

      setIsLoadingQuote(true);
      setQuoteError(null);

      try {
        const newQuote = await swapService.getQuote(
          inputToken,
          outputToken,
          amount,
          Math.floor(slippage * 100)
        );
        setQuote(newQuote);

        const inputInfo = SWAP_SUPPORTED_TOKENS[inputToken];
        if (!inputInfo.isNative && newQuote.fees.totalSolNeeded > 0) {
          const solBalance = shieldedBalances.SOL || 0;
          if (solBalance < newQuote.fees.totalSolNeeded) {
            setQuoteError(
              `Need ~${newQuote.fees.totalSolNeeded.toFixed(4)} shielded SOL for fees (have ${solBalance.toFixed(4)})`
            );
          }
        }
      } catch (error) {
        setQuoteError(error instanceof Error ? error.message : 'Failed to get quote');
        setQuote(null);
      } finally {
        setIsLoadingQuote(false);
      }
    };

    const debounce = setTimeout(fetchQuote, QUOTE_DEBOUNCE_MS);
    return () => clearTimeout(debounce);
  }, [inputAmount, inputToken, outputToken, slippage, swapService, shieldedBalances]);

  const handleSwapTokens = () => {
    setInputToken(outputToken);
    setOutputToken(inputToken);
    setInputAmount('');
    setQuote(null);
  };

  const handleMaxAmount = () => {
    const balance = shieldedBalances[inputToken];
    if (balance <= 0) return;

    let maxAmount: number;
    if (inputToken === 'SOL') {
      const balanceLamports = Math.round(balance * LAMPORTS_MULTIPLIER);
      const maxLamports = Math.max(0, balanceLamports - FEE_RESERVE_LAMPORTS);
      maxAmount = maxLamports / LAMPORTS_MULTIPLIER;
    } else {
      maxAmount = balance;
    }

    const formatted = Number(maxAmount.toFixed(6));
    if (formatted > 0) {
      setInputAmount(formatted.toString());
    }
  };

  const handleSwap = async () => {
    if (!connected || !signMessage || !ghostClient || !quote) return;

    const amount = parseFloat(inputAmount);
    if (amount <= 0) return;

    if (shieldedBalances[inputToken] < amount) {
      setSwapError(`Insufficient shielded ${inputToken} balance. Please deposit first.`);
      return;
    }

    setIsSwapping(true);
    setSwapError(null);
    setCompletedSwap(null);

    try {
      const operation = await swapService.executeSwap(
        signMessage,
        ghostClient,
        inputToken,
        outputToken,
        amount,
        Math.floor(slippage * 100),
        (status, message, progress) => {
          setSwapStatus(status);
          setSwapMessage(message);
          setSwapProgress(progress);
        }
      );

      setCompletedSwap(operation);
      setInputAmount('');
      setQuote(null);
      await loadBalances();
    } catch (error) {
      setSwapError(error instanceof Error ? error.message : 'Swap failed');
    } finally {
      setIsSwapping(false);
      setSwapStatus(null);
    }
  };

  const handleRecover = async (operationId: string, option: RecoveryOption) => {
    if (!signMessage || !ghostClient) return;

    setIsRecovering(true);
    try {
      await swapService.recoverSwap(
        signMessage,
        operationId,
        ghostClient,
        option,
        publicKey?.toBase58(),
        (message) => setSwapMessage(message)
      );

      await checkPendingOperations();
      await loadBalances();
    } catch (error) {
      setSwapError(error instanceof Error ? error.message : 'Recovery failed');
    } finally {
      setIsRecovering(false);
    }
  };

  const handleAmountChange = (e: ChangeEvent<HTMLInputElement>) => {
    const value = e.target.value;
    if (value === '' || /^\d*\.?\d*$/.test(value)) {
      setInputAmount(value);
    }
  };

  const tokenList = Object.keys(SWAP_SUPPORTED_TOKENS) as SwapToken[];
  const parsedInputAmount = parseFloat(inputAmount) || 0;
  const hasInsufficientBalance = parsedInputAmount > shieldedBalances[inputToken] && parsedInputAmount > 0;
  const needsSolForFees =
    quote &&
    inputToken !== 'SOL' &&
    quote.fees.totalSolNeeded > 0 &&
    shieldedBalances.SOL < quote.fees.totalSolNeeded;

  const isSwapDisabled =
    isSwapping ||
    isLoadingQuote ||
    !quote ||
    parsedInputAmount <= 0 ||
    parsedInputAmount > shieldedBalances[inputToken];

  const getSwapButtonText = (): string => {
    if (isSwapping) return 'Swapping...';
    if (isLoadingQuote) return 'Getting Quote...';
    if (!inputAmount || parsedInputAmount <= 0) return 'Enter Amount';
    if (parsedInputAmount > shieldedBalances[inputToken]) return 'Insufficient Balance';
    return `Swap ${inputToken} for ${outputToken}`;
  };

  if (!connected) {
    return (
      <div className="min-h-screen bg-stone-50">
        <div className="fixed top-1/4 right-[15%] w-72 h-72 bg-stone-200/40 rounded-full blur-3xl animate-pulse-slow pointer-events-none" />
        <div className="fixed bottom-1/4 left-[10%] w-56 h-56 bg-stone-300/30 rounded-full blur-3xl animate-pulse-slow delay-500 pointer-events-none" />

        <header className="relative z-10 bg-stone-50">
          <div className="max-w-7xl mx-auto px-6 lg:px-8">
            <div className="flex items-center justify-between h-16 lg:h-20 border-b-2 border-stone-900">
              <Link href="/" className="flex items-center gap-3 cursor-pointer">
                <Image
                  src="/ghost-logo.jpg"
                  alt="Ghost"
                  width={40}
                  height={40}
                  className="grayscale contrast-125 hover:grayscale-0 transition-all duration-300"
                />
                <span className="font-[family-name:var(--font-display)] text-xl font-semibold tracking-tight uppercase">
                  Ghost
                </span>
              </Link>
              <div className="flex items-center gap-2 px-4 py-2 border-2 border-stone-900">
                <span className="relative flex h-2 w-2">
                  <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-green-600 opacity-75" />
                  <span className="relative inline-flex rounded-full h-2 w-2 bg-green-600" />
                </span>
                <span className="font-[family-name:var(--font-mono)] text-xs uppercase tracking-widest">
                  Mainnet
                </span>
              </div>
            </div>
          </div>
        </header>

        <main className="flex items-center justify-center min-h-[calc(100vh-80px)] relative z-10 px-8">
          <div className="text-center max-w-md">
            <div className="w-24 h-24 mx-auto mb-10 border-2 border-stone-900 flex items-center justify-center">
              <svg
                className="w-12 h-12 text-stone-400"
                fill="none"
                viewBox="0 0 24 24"
                stroke="currentColor"
                strokeWidth="1"
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  d="M7.5 21L3 16.5m0 0L7.5 12M3 16.5h13.5m0-13.5L21 7.5m0 0L16.5 12M21 7.5H7.5"
                />
              </svg>
            </div>
            <p className="font-[family-name:var(--font-mono)] text-xs uppercase tracking-[0.25em] text-stone-400 mb-4">
              Private Swap
            </p>
            <h1 className="font-[family-name:var(--font-display)] text-4xl lg:text-5xl font-semibold tracking-tight text-stone-900 mb-4 leading-tight">
              Connect
              <br />
              Wallet
            </h1>
            <p className="font-[family-name:var(--font-body)] text-base lg:text-lg text-stone-500 mb-10 leading-relaxed">
              Connect your wallet to swap tokens privately using zero-knowledge proofs.
            </p>
            <WalletMultiButton />
          </div>
        </main>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-stone-50">
      <div className="fixed top-32 right-[10%] w-80 h-80 bg-stone-200/30 rounded-full blur-3xl animate-pulse-slow pointer-events-none z-0" />
      <div className="fixed bottom-48 left-[5%] w-56 h-56 bg-stone-300/20 rounded-full blur-3xl animate-pulse-slow delay-500 pointer-events-none z-0" />

      <header className="relative z-50 bg-stone-50">
        <div className="max-w-7xl mx-auto px-6 lg:px-8">
          <div className="flex items-center justify-between h-16 lg:h-20 border-b-2 border-stone-900">
            <Link href="/" className="flex items-center gap-3 cursor-pointer">
              <Image
                src="/ghost-logo.jpg"
                alt="Ghost"
                width={40}
                height={40}
                className="grayscale contrast-125 hover:grayscale-0 transition-all duration-300"
              />
              <span className="font-[family-name:var(--font-display)] text-xl font-semibold tracking-tight uppercase">
                Ghost
              </span>
            </Link>

            <nav className="flex items-center gap-8 lg:gap-10">
              <Link
                href="/dashboard"
                className="font-[family-name:var(--font-body)] text-sm tracking-wide uppercase text-stone-500 hover:text-stone-900 transition-colors cursor-pointer py-2"
              >
                Dashboard
              </Link>
              <Link
                href="/pay"
                className="font-[family-name:var(--font-body)] text-sm tracking-wide uppercase text-stone-500 hover:text-stone-900 transition-colors cursor-pointer py-2"
              >
                Pay
              </Link>
              <span className="font-[family-name:var(--font-body)] text-sm font-semibold tracking-wide uppercase">
                Swap
              </span>
              <Link
                href="/earn"
                className="font-[family-name:var(--font-body)] text-sm tracking-wide uppercase text-stone-500 hover:text-stone-900 transition-colors cursor-pointer py-2"
              >
                Earn
              </Link>
              <Link
                href="/stake"
                className="font-[family-name:var(--font-body)] text-sm tracking-wide uppercase text-stone-500 hover:text-stone-900 transition-colors cursor-pointer py-2"
              >
                Stake
              </Link>
              <Link
                href="/markets"
                className="font-[family-name:var(--font-body)] text-sm tracking-wide uppercase text-stone-500 hover:text-stone-900 transition-colors cursor-pointer py-2"
              >
                Markets
              </Link>
              <div className="flex items-center gap-2 pl-6 lg:pl-8 border-l-2 border-stone-900">
                <span className="relative flex h-2 w-2">
                  <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-green-600 opacity-75" />
                  <span className="relative inline-flex rounded-full h-2 w-2 bg-green-600" />
                </span>
                <span className="font-[family-name:var(--font-mono)] text-xs uppercase tracking-widest">
                  Live
                </span>
              </div>
              <WalletMultiButton />
            </nav>
          </div>
        </div>
      </header>

      <main className="relative z-10 py-12">
        <div style={{ maxWidth: '560px', margin: '0 auto', padding: '0 24px' }}>
          <div style={{ marginBottom: '32px' }}>
            <p className="font-[family-name:var(--font-mono)] text-xs uppercase tracking-[0.25em] text-stone-400 mb-2">
              Private Exchange
            </p>
            <h1 className="font-[family-name:var(--font-display)] text-4xl font-semibold text-stone-900">
              Swap
            </h1>
          </div>

          {pendingOperations.length > 0 && (
            <div
              style={{
                backgroundColor: '#fef3c7',
                border: '2px solid #f59e0b',
                padding: '20px',
                marginBottom: '24px',
              }}
            >
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  marginBottom: '12px',
                }}
              >
                <span
                  className="font-[family-name:var(--font-mono)] text-xs uppercase tracking-[0.2em]"
                  style={{ color: '#92400e' }}
                >
                  {pendingOperations.length} Pending Operation
                  {pendingOperations.length > 1 ? 's' : ''}
                </span>
                <button
                  onClick={() => setShowRecovery(!showRecovery)}
                  className="font-[family-name:var(--font-mono)] text-xs uppercase tracking-wider"
                  style={{ color: '#92400e', cursor: 'pointer', background: 'none', border: 'none' }}
                >
                  {showRecovery ? 'Hide' : 'Show'}
                </button>
              </div>
              {showRecovery &&
                pendingOperations.map((op) => (
                  <div
                    key={op.id}
                    style={{
                      backgroundColor: 'white',
                      padding: '16px',
                      marginTop: '12px',
                      border: '1px solid #fcd34d',
                    }}
                  >
                    <p className="font-[family-name:var(--font-mono)] text-sm" style={{ marginBottom: '8px' }}>
                      {op.inputAmount} {op.inputToken} → {op.outputToken}
                    </p>
                    <p
                      className="font-[family-name:var(--font-mono)] text-xs text-stone-500"
                      style={{ marginBottom: '12px' }}
                    >
                      Status: {op.status} | Found:{' '}
                      {op.balances.input > 0 && `${op.balances.input.toFixed(4)} ${op.inputToken}`}
                      {op.balances.output > 0 && ` ${op.balances.output.toFixed(4)} ${op.outputToken}`}
                      {op.balances.sol > 0.001 && ` ${op.balances.sol.toFixed(4)} SOL`}
                    </p>
                    <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                      <button
                        onClick={() => handleRecover(op.id, 'retry')}
                        disabled={isRecovering}
                        style={{
                          padding: '8px 16px',
                          backgroundColor: '#16a34a',
                          color: 'white',
                          border: 'none',
                          cursor: isRecovering ? 'not-allowed' : 'pointer',
                          opacity: isRecovering ? 0.5 : 1,
                        }}
                        className="font-[family-name:var(--font-body)] text-sm"
                      >
                        Retry
                      </button>
                      {op.balances.input > 0 && (
                        <button
                          onClick={() => handleRecover(op.id, 'reshield-input')}
                          disabled={isRecovering}
                          style={{
                            padding: '8px 16px',
                            backgroundColor: '#0c0a09',
                            color: 'white',
                            border: 'none',
                            cursor: isRecovering ? 'not-allowed' : 'pointer',
                            opacity: isRecovering ? 0.5 : 1,
                          }}
                          className="font-[family-name:var(--font-body)] text-sm"
                        >
                          Reshield {op.inputToken}
                        </button>
                      )}
                      {op.balances.output > 0 && (
                        <button
                          onClick={() => handleRecover(op.id, 'reshield-output')}
                          disabled={isRecovering}
                          style={{
                            padding: '8px 16px',
                            backgroundColor: '#0c0a09',
                            color: 'white',
                            border: 'none',
                            cursor: isRecovering ? 'not-allowed' : 'pointer',
                            opacity: isRecovering ? 0.5 : 1,
                          }}
                          className="font-[family-name:var(--font-body)] text-sm"
                        >
                          Reshield {op.outputToken}
                        </button>
                      )}
                      {(op.balances.input > 0 || op.balances.sol > 0.001) && (
                        <button
                          onClick={() => handleRecover(op.id, 'withdraw')}
                          disabled={isRecovering}
                          style={{
                            padding: '8px 16px',
                            backgroundColor: '#dc2626',
                            color: 'white',
                            border: 'none',
                            cursor: isRecovering ? 'not-allowed' : 'pointer',
                            opacity: isRecovering ? 0.5 : 1,
                          }}
                          className="font-[family-name:var(--font-body)] text-sm"
                        >
                          Withdraw to Wallet
                        </button>
                      )}
                    </div>
                  </div>
                ))}
            </div>
          )}

          <div style={{ backgroundColor: 'white', border: '2px solid #0c0a09', padding: '32px' }}>
            <div style={{ marginBottom: '24px' }}>
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  marginBottom: '12px',
                }}
              >
                <span className="font-[family-name:var(--font-mono)] text-xs uppercase tracking-[0.2em] text-stone-400">
                  From (Shielded)
                </span>
                <span className="font-[family-name:var(--font-mono)] text-xs text-stone-400">
                  Balance: {isLoadingBalances ? '...' : shieldedBalances[inputToken].toFixed(4)} {inputToken}
                </span>
              </div>
              <div style={{ display: 'flex', gap: '12px' }}>
                <div style={{ flex: 1, position: 'relative' }}>
                  <input
                    type="text"
                    inputMode="decimal"
                    value={inputAmount}
                    onChange={handleAmountChange}
                    placeholder="0.00"
                    disabled={isSwapping}
                    className="font-[family-name:var(--font-mono)]"
                    style={{
                      width: '100%',
                      padding: '16px 60px 16px 20px',
                      fontSize: '24px',
                      backgroundColor: '#fafaf9',
                      border: '1px solid #e7e5e4',
                      outline: 'none',
                    }}
                  />
                  <button
                    onClick={handleMaxAmount}
                    disabled={isSwapping}
                    className="font-[family-name:var(--font-mono)] text-xs uppercase"
                    style={{
                      position: 'absolute',
                      right: '16px',
                      top: '50%',
                      transform: 'translateY(-50%)',
                      color: '#78716c',
                      background: 'none',
                      border: 'none',
                      cursor: isSwapping ? 'not-allowed' : 'pointer',
                    }}
                  >
                    Max
                  </button>
                </div>
                <select
                  value={inputToken}
                  onChange={(e) => setInputToken(e.target.value as SwapToken)}
                  disabled={isSwapping}
                  className="font-[family-name:var(--font-mono)] text-sm"
                  style={{
                    padding: '16px 20px',
                    backgroundColor: '#0c0a09',
                    color: '#fafaf9',
                    border: 'none',
                    cursor: isSwapping ? 'not-allowed' : 'pointer',
                    minWidth: '100px',
                  }}
                >
                  {tokenList
                    .filter((t) => t !== outputToken)
                    .map((token) => (
                      <option key={token} value={token}>
                        {token}
                      </option>
                    ))}
                </select>
              </div>
            </div>

            <div style={{ display: 'flex', justifyContent: 'center', margin: '-8px 0' }}>
              <button
                onClick={handleSwapTokens}
                disabled={isSwapping}
                style={{
                  padding: '12px',
                  backgroundColor: '#f5f5f4',
                  border: '2px solid #0c0a09',
                  cursor: isSwapping ? 'not-allowed' : 'pointer',
                  zIndex: 10,
                }}
              >
                <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeWidth={2}
                    d="M7 16V4m0 0L3 8m4-4l4 4m6 0v12m0 0l4-4m-4 4l-4-4"
                  />
                </svg>
              </button>
            </div>

            <div style={{ marginBottom: '24px' }}>
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  marginBottom: '12px',
                }}
              >
                <span className="font-[family-name:var(--font-mono)] text-xs uppercase tracking-[0.2em] text-stone-400">
                  To (Shielded)
                </span>
                <span className="font-[family-name:var(--font-mono)] text-xs text-stone-400">
                  Balance: {isLoadingBalances ? '...' : shieldedBalances[outputToken].toFixed(4)} {outputToken}
                </span>
              </div>
              <div style={{ display: 'flex', gap: '12px' }}>
                <input
                  type="text"
                  value={quote ? quote.outputAmount.toFixed(6) : ''}
                  readOnly
                  placeholder="0.00"
                  className="font-[family-name:var(--font-mono)]"
                  style={{
                    flex: 1,
                    padding: '16px 20px',
                    fontSize: '24px',
                    backgroundColor: '#f5f5f4',
                    border: '1px solid #e7e5e4',
                    outline: 'none',
                    color: '#78716c',
                  }}
                />
                <select
                  value={outputToken}
                  onChange={(e) => setOutputToken(e.target.value as SwapToken)}
                  disabled={isSwapping}
                  className="font-[family-name:var(--font-mono)] text-sm"
                  style={{
                    padding: '16px 20px',
                    backgroundColor: '#0c0a09',
                    color: '#fafaf9',
                    border: 'none',
                    cursor: isSwapping ? 'not-allowed' : 'pointer',
                    minWidth: '100px',
                  }}
                >
                  {tokenList
                    .filter((t) => t !== inputToken)
                    .map((token) => (
                      <option key={token} value={token}>
                        {token}
                      </option>
                    ))}
                </select>
              </div>
            </div>

            {quote && (
              <div
                style={{
                  padding: '20px',
                  backgroundColor: '#fafaf9',
                  border: '1px solid #e7e5e4',
                  marginBottom: '24px',
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '8px' }}>
                  <span className="font-[family-name:var(--font-mono)] text-xs text-stone-500">Rate</span>
                  <span className="font-[family-name:var(--font-mono)] text-xs text-stone-700">
                    1 {inputToken} = {quote.exchangeRate.toFixed(6)} {outputToken}
                  </span>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '8px' }}>
                  <span className="font-[family-name:var(--font-mono)] text-xs text-stone-500">
                    Price Impact
                  </span>
                  <span
                    className="font-[family-name:var(--font-mono)] text-xs"
                    style={{ color: quote.priceImpact > 1 ? '#dc2626' : '#16a34a' }}
                  >
                    {quote.priceImpact.toFixed(2)}%
                  </span>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '8px' }}>
                  <span className="font-[family-name:var(--font-mono)] text-xs text-stone-500">
                    Min. Received
                  </span>
                  <span className="font-[family-name:var(--font-mono)] text-xs text-stone-700">
                    {quote.minimumReceived.toFixed(6)} {outputToken}
                  </span>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '8px' }}>
                  <span className="font-[family-name:var(--font-mono)] text-xs text-stone-500">Route</span>
                  <span className="font-[family-name:var(--font-mono)] text-xs text-stone-700">
                    {quote.route.slice(0, 3).join(' -> ')}
                  </span>
                </div>

                <div style={{ borderTop: '1px solid #e7e5e4', marginTop: '12px', paddingTop: '12px' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '6px' }}>
                    <span className="font-[family-name:var(--font-mono)] text-xs text-stone-400">
                      Privacy Cash Fee (0.35%)
                    </span>
                    <span className="font-[family-name:var(--font-mono)] text-xs text-stone-500">
                      {quote.fees.privacyCashFee.toFixed(6)} {inputToken}
                    </span>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '6px' }}>
                    <span className="font-[family-name:var(--font-mono)] text-xs text-stone-400">
                      Est. TX Fees
                    </span>
                    <span className="font-[family-name:var(--font-mono)] text-xs text-stone-500">
                      ~{quote.fees.estimatedTxFee.toFixed(6)} SOL
                    </span>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                    <span className="font-[family-name:var(--font-mono)] text-xs text-stone-400">
                      Actual Swap Amount
                    </span>
                    <span className="font-[family-name:var(--font-mono)] text-xs text-stone-700 font-medium">
                      {quote.fees.actualSwapAmount.toFixed(6)} {inputToken}
                    </span>
                  </div>
                  <p className="font-[family-name:var(--font-mono)] text-xs text-stone-400 mt-2 italic">
                    * Exact fees calculated at execution time
                  </p>
                </div>
              </div>
            )}

            <div style={{ marginBottom: '24px' }}>
              <span
                className="font-[family-name:var(--font-mono)] text-xs uppercase tracking-[0.2em] text-stone-400"
                style={{ display: 'block', marginBottom: '12px' }}
              >
                Slippage Tolerance
              </span>
              <div style={{ display: 'flex', gap: '8px' }}>
                {SLIPPAGE_OPTIONS.map((s) => (
                  <button
                    key={s}
                    onClick={() => setSlippage(s)}
                    disabled={isSwapping}
                    style={{
                      padding: '8px 16px',
                      backgroundColor: slippage === s ? '#0c0a09' : '#f5f5f4',
                      color: slippage === s ? '#fafaf9' : '#78716c',
                      border: slippage === s ? 'none' : '1px solid #e7e5e4',
                      cursor: isSwapping ? 'not-allowed' : 'pointer',
                    }}
                    className="font-[family-name:var(--font-mono)] text-sm"
                  >
                    {s}%
                  </button>
                ))}
              </div>
            </div>

            {(quoteError || swapError) && (
              <div
                style={{
                  backgroundColor: '#fef2f2',
                  border: '1px solid #fecaca',
                  padding: '16px',
                  marginBottom: '24px',
                }}
              >
                <p className="font-[family-name:var(--font-mono)] text-sm" style={{ color: '#dc2626' }}>
                  {quoteError || swapError}
                </p>
              </div>
            )}

            {hasInsufficientBalance && (
              <div
                style={{
                  backgroundColor: '#fef3c7',
                  border: '1px solid #fcd34d',
                  padding: '16px',
                  marginBottom: '24px',
                }}
              >
                <p className="font-[family-name:var(--font-mono)] text-sm" style={{ color: '#92400e' }}>
                  Insufficient shielded {inputToken} balance.{' '}
                  <Link href="/dashboard" style={{ textDecoration: 'underline' }}>
                    Deposit more
                  </Link>
                </p>
              </div>
            )}

            {needsSolForFees && (
              <div
                style={{
                  backgroundColor: '#fef3c7',
                  border: '1px solid #fcd34d',
                  padding: '16px',
                  marginBottom: '24px',
                }}
              >
                <p className="font-[family-name:var(--font-mono)] text-sm" style={{ color: '#92400e' }}>
                  Need ~{quote.fees.totalSolNeeded.toFixed(4)} shielded SOL for transaction fees.{' '}
                  <Link href="/dashboard" style={{ textDecoration: 'underline' }}>
                    Deposit SOL
                  </Link>
                </p>
                <p className="font-[family-name:var(--font-mono)] text-xs text-stone-500 mt-1">
                  Current SOL balance: {shieldedBalances.SOL.toFixed(4)} SOL
                </p>
              </div>
            )}

            {isSwapping && swapStatus && (
              <div
                style={{
                  backgroundColor: '#f5f5f4',
                  border: '1px solid #e7e5e4',
                  padding: '20px',
                  marginBottom: '24px',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: '12px', marginBottom: '12px' }}>
                  <div
                    style={{
                      width: '16px',
                      height: '16px',
                      border: '2px solid #0c0a09',
                      borderTopColor: 'transparent',
                      borderRadius: '50%',
                      animation: 'spin 1s linear infinite',
                    }}
                  />
                  <span className="font-[family-name:var(--font-mono)] text-sm text-stone-700">
                    {swapMessage || STATUS_MESSAGES[swapStatus]}
                  </span>
                </div>
                <div style={{ width: '100%', height: '4px', backgroundColor: '#e7e5e4' }}>
                  <div
                    style={{
                      width: `${swapProgress}%`,
                      height: '100%',
                      backgroundColor: '#0c0a09',
                      transition: 'width 0.5s',
                    }}
                  />
                </div>
              </div>
            )}

            {completedSwap && (
              <div
                style={{
                  backgroundColor: '#f0fdf4',
                  border: '1px solid #bbf7d0',
                  padding: '16px',
                  marginBottom: '24px',
                }}
              >
                <p className="font-[family-name:var(--font-mono)] text-sm" style={{ color: '#16a34a' }}>
                  Swapped {completedSwap.inputAmount} {completedSwap.inputToken} for{' '}
                  {completedSwap.expectedOutputAmount.toFixed(4)} {completedSwap.outputToken}
                </p>
              </div>
            )}

            <button
              onClick={handleSwap}
              disabled={isSwapDisabled}
              style={{
                width: '100%',
                padding: '18px',
                backgroundColor: isSwapDisabled ? '#d6d3d1' : '#0c0a09',
                color: isSwapDisabled ? '#78716c' : '#fafaf9',
                border: 'none',
                cursor: isSwapDisabled ? 'not-allowed' : 'pointer',
              }}
              className="font-[family-name:var(--font-body)] text-base font-medium"
            >
              {getSwapButtonText()}
            </button>
          </div>

          <div
            style={{
              marginTop: '24px',
              padding: '24px',
              backgroundColor: 'white',
              border: '1px solid #e7e5e4',
            }}
          >
            <p className="font-[family-name:var(--font-mono)] text-xs uppercase tracking-[0.2em] text-stone-400 mb-3">
              How It Works
            </p>
            <ol
              className="font-[family-name:var(--font-body)] text-sm text-stone-500"
              style={{ listStyle: 'decimal', paddingLeft: '20px', lineHeight: '1.8' }}
            >
              <li>Your shielded {inputToken} is withdrawn to a temporary wallet</li>
              <li>The temporary wallet swaps via Jupiter</li>
              <li>Output is reshielded to your Privacy Cash balance</li>
              <li>No link between your identity and the swap</li>
            </ol>
          </div>
        </div>
      </main>

      <style jsx>{`
        @keyframes spin {
          to {
            transform: rotate(360deg);
          }
        }
      `}</style>
    </div>
  );
}
