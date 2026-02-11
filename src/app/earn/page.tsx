'use client';

import { useState, useEffect, useCallback } from 'react';
import { useWallet } from '@solana/wallet-adapter-react';
import { WalletMultiButton } from '@solana/wallet-adapter-react-ui';
import { Connection, LAMPORTS_PER_SOL } from '@solana/web3.js';
import Link from 'next/link';
import Image from 'next/image';
import {
  getPrivateLendService,
  LEND_TOKENS,
  type LendToken,
  type LendPosition,
  type LendPositionStatus,
} from '@/lib/private-lend';
import { getGhostClient, type GhostClient } from '@/lib/ghost-client';
import { WSOL_MINT } from '@/lib/tokens';

function getRpcUrl(): string {
  if (typeof window !== 'undefined') {
    return `${window.location.origin}/api/rpc`;
  }
  return 'http://localhost:3000/api/rpc';
}
const JL_SOL_MINT = '2uQsyo1fXXQkDtcpXnLofWy88PxcvnfH2L8FPSE62FVU';
const PRICE_REFRESH_INTERVAL = 5 * 60 * 1000;
const SUCCESS_DELAY = 2000;

const STATUS_MESSAGES: Record<LendPositionStatus, string> = {
  pending: 'Preparing...',
  withdrawing: 'Withdrawing from Privacy Cash...',
  swapping: 'Swapping tokens...',
  depositing: 'Depositing to Jupiter Lend...',
  deposited: 'Position active',
  withdrawing_position: 'Withdrawing position...',
  completed: 'Complete',
  failed: 'Failed',
  recovery_needed: 'Recovery needed',
};

const TVL_DATA: Record<string, string> = {
  USDS: '$29M',
  JupUSD: '$45.7M',
  USDC: '$493M',
  USDT: '$56.4M',
  SOL: '291K SOL',
  EURC: '$15.3M',
};

const DEFAULT_PRICES: Record<string, number> = {
  SOL: 150,
  USDC: 1,
  USDT: 1,
  USDS: 1,
  JupUSD: 1,
  EURC: 1.05,
};

interface DepositFees {
  rentFee: number;
  totalFee: number;
  grossAmountNeeded: number;
}

interface ActivePositionBalance {
  jlTokens: number;
  sol: number;
}

interface RpcResponse<T> {
  result?: T;
  error?: { message: string };
}

interface BalanceResult {
  value: number;
}

interface TokenAccountResult {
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

async function fetchRpc<T>(method: string, params: unknown[]): Promise<RpcResponse<T>> {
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
  return response.json();
}

async function fetchTokenBalance(owner: string, mint: string): Promise<number> {
  try {
    const data = await fetchRpc<TokenAccountResult>('getTokenAccountsByOwner', [
      owner,
      { mint },
      { encoding: 'jsonParsed' },
    ]);
    if (data.result?.value?.length) {
      const tokenAmount = data.result.value[0]?.account?.data?.parsed?.info?.tokenAmount;
      return parseFloat(tokenAmount?.uiAmountString || '0');
    }
  } catch {
    return 0;
  }
  return 0;
}

export default function EarnPage() {
  const wallet = useWallet();
  const { publicKey, connected, signMessage } = wallet;

  const [connection] = useState(() => new Connection(getRpcUrl()));
  const [lendService] = useState(() => getPrivateLendService(connection));
  const [ghostClient, setGhostClient] = useState<GhostClient | null>(null);

  const [selectedToken, setSelectedToken] = useState<LendToken | null>(null);
  const [activeTab, setActiveTab] = useState<'earn' | 'history'>('earn');
  const [viewMode, setViewMode] = useState<'grid' | 'list'>('list');

  const [shieldedBalances, setShieldedBalances] = useState<Record<string, number>>({});
  const [jlTokenBalances, setJlTokenBalances] = useState<Record<string, number>>({});
  const [isLoadingBalances, setIsLoadingBalances] = useState(false);

  const [positions, setPositions] = useState<LendPosition[]>([]);
  const [activePositions, setActivePositions] = useState<LendPosition[]>([]);
  const [stuckPositions, setStuckPositions] = useState<LendPosition[]>([]);
  const [retryingPositionId, setRetryingPositionId] = useState<string | null>(null);
  const [ephemeralBalances, setEphemeralBalances] = useState<Record<string, number>>({});
  const [activePositionBalances, setActivePositionBalances] = useState<Record<string, ActivePositionBalance>>({});
  const [isCheckingBalances, setIsCheckingBalances] = useState(false);

  const [prices, setPrices] = useState<Record<string, number>>(DEFAULT_PRICES);

  const [showDepositModal, setShowDepositModal] = useState(false);
  const [showWithdrawModal, setShowWithdrawModal] = useState(false);
  const [depositAmount, setDepositAmount] = useState('');
  const [withdrawAmount, setWithdrawAmount] = useState('');

  const [depositFees, setDepositFees] = useState<DepositFees | null>(null);

  const [isProcessing, setIsProcessing] = useState(false);
  const [txStatus, setTxStatus] = useState<LendPositionStatus | null>(null);
  const [txMessage, setTxMessage] = useState('');
  const [txProgress, setTxProgress] = useState(0);
  const [txError, setTxError] = useState<string | null>(null);
  const [currentTxSignature, setCurrentTxSignature] = useState<string | null>(null);

  useEffect(() => {
    if (connected && publicKey) {
      setGhostClient(getGhostClient(connection, wallet));
    }
  }, [connected, publicKey, connection, wallet]);

  const loadBalances = useCallback(async () => {
    if (!ghostClient || !connected) return;

    setIsLoadingBalances(true);
    try {
      await ghostClient.initialize();

      const balances: Record<string, number> = {};
      const jlBalances: Record<string, number> = {};

      try {
        balances['SOL'] = await ghostClient.getBalance();
      } catch {
        balances['SOL'] = 0;
      }

      for (const token of Object.values(LEND_TOKENS)) {
        try {
          if (token.symbol !== 'SOL') {
            balances[token.symbol] = await ghostClient.getBalanceSPL(token.mint);
          }
          jlBalances[token.symbol] = await ghostClient.getBalanceSPL(token.jlMint);
        } catch {
          if (token.symbol !== 'SOL') {
            balances[token.symbol] = 0;
          }
          jlBalances[token.symbol] = 0;
        }
      }

      setShieldedBalances(balances);
      setJlTokenBalances(jlBalances);
    } catch {
      const defaultBalances: Record<string, number> = {};
      const defaultJlBalances: Record<string, number> = {};
      for (const token of Object.values(LEND_TOKENS)) {
        defaultBalances[token.symbol] = 0;
        defaultJlBalances[token.symbol] = 0;
      }
      setShieldedBalances(defaultBalances);
      setJlTokenBalances(defaultJlBalances);
    } finally {
      setIsLoadingBalances(false);
    }
  }, [ghostClient, connected]);

  useEffect(() => {
    loadBalances();
  }, [loadBalances]);

  useEffect(() => {
    const fetchPrices = async () => {
      try {
        const response = await fetch(
          'https://api.coingecko.com/api/v3/simple/price?ids=solana&vs_currencies=usd'
        );
        const data = await response.json();
        if (data.solana?.usd) {
          setPrices(prev => ({ ...prev, SOL: data.solana.usd }));
        }
      } catch {
        setPrices(prev => ({ ...prev, SOL: DEFAULT_PRICES.SOL }));
      }
    };

    fetchPrices();
    const interval = setInterval(fetchPrices, PRICE_REFRESH_INTERVAL);
    return () => clearInterval(interval);
  }, []);

  useEffect(() => {
    if (connected) {
      setPositions(lendService.getAllPositions());
      setActivePositions(lendService.getActivePositions());
      setStuckPositions(lendService.getStuckPositions());
    }
  }, [connected, lendService]);

  const handleRetryPosition = async (positionId: string) => {
    if (!signMessage || !ghostClient) return;

    setRetryingPositionId(positionId);
    setTxError(null);

    try {
      await lendService.retryPosition(
        signMessage,
        ghostClient,
        positionId,
        (status, message, progress, txSig) => {
          setTxStatus(status);
          setTxMessage(message);
          setTxProgress(progress);
          if (txSig) setCurrentTxSignature(txSig);
        }
      );

      await loadBalances();
      setPositions(lendService.getAllPositions());
      setActivePositions(lendService.getActivePositions());
      setStuckPositions(lendService.getStuckPositions());
      setRetryingPositionId(null);
      setTxStatus(null);
      setTxMessage('');
      setTxProgress(0);
    } catch (error) {
      setTxError(error instanceof Error ? error.message : 'Retry failed');
      setRetryingPositionId(null);
    }
  };

  const checkEphemeralBalances = useCallback(async () => {
    if (stuckPositions.length === 0) return;

    setIsCheckingBalances(true);
    const balances: Record<string, number> = {};

    for (const position of stuckPositions) {
      if (position.ephemeralPubkey) {
        try {
          const solData = await fetchRpc<BalanceResult>('getBalance', [position.ephemeralPubkey]);
          const solBalance = (solData.result?.value || 0) / LAMPORTS_PER_SOL;
          const wsolBalance = await fetchTokenBalance(position.ephemeralPubkey, WSOL_MINT);
          const jlSolBalance = await fetchTokenBalance(position.ephemeralPubkey, JL_SOL_MINT);
          balances[position.id] = solBalance + wsolBalance + jlSolBalance;
        } catch {
          balances[position.id] = 0;
        }
      }
    }

    setEphemeralBalances(balances);
    setIsCheckingBalances(false);
  }, [stuckPositions]);

  useEffect(() => {
    if (stuckPositions.length > 0) {
      checkEphemeralBalances();
    }
  }, [stuckPositions, checkEphemeralBalances]);

  const dismissPosition = (positionId: string) => {
    const allPositions = lendService.getAllPositions().map(p => {
      if (p.id === positionId) {
        return {
          ...p,
          status: 'failed' as LendPositionStatus,
          ephemeralPubkey: '',
          error: 'Dismissed by user - no funds in ephemeral wallet',
          updatedAt: Date.now(),
        };
      }
      return p;
    });
    localStorage.setItem('ghost_private_lend_positions', JSON.stringify(allPositions));
    setStuckPositions(lendService.getStuckPositions());
    setEphemeralBalances(prev => {
      const updated = { ...prev };
      delete updated[positionId];
      return updated;
    });
  };

  const checkActivePositionBalances = useCallback(async () => {
    if (activePositions.length === 0) return;

    const balances: Record<string, ActivePositionBalance> = {};

    for (const position of activePositions) {
      if (position.ephemeralPubkey) {
        try {
          const tokenConfig = LEND_TOKENS[position.token];
          if (!tokenConfig) continue;

          const solData = await fetchRpc<BalanceResult>('getBalance', [position.ephemeralPubkey]);
          const solBalance = (solData.result?.value || 0) / LAMPORTS_PER_SOL;
          const jlTokenBalance = await fetchTokenBalance(position.ephemeralPubkey, tokenConfig.jlMint);
          balances[position.id] = { jlTokens: jlTokenBalance, sol: solBalance };
        } catch {
          continue;
        }
      }
    }

    setActivePositionBalances(balances);
  }, [activePositions]);

  useEffect(() => {
    if (activePositions.length > 0) {
      checkActivePositionBalances();
    }
  }, [activePositions, checkActivePositionBalances]);

  useEffect(() => {
    const calculateFees = async () => {
      if (!selectedToken || !depositAmount || parseFloat(depositAmount) <= 0) {
        setDepositFees(null);
        return;
      }

      try {
        const amount = parseFloat(depositAmount);
        const fees = await lendService.calculateActualFees(amount, selectedToken);
        setDepositFees({
          rentFee: fees.rentFee,
          totalFee: fees.totalFee,
          grossAmountNeeded: fees.grossAmountNeeded,
        });
      } catch {
        setDepositFees(null);
      }
    };

    calculateFees();
  }, [depositAmount, selectedToken, lendService]);

  const handleDeposit = async () => {
    if (!selectedToken || !signMessage || !ghostClient) return;

    const amount = parseFloat(depositAmount);
    if (isNaN(amount) || amount <= 0) {
      setTxError('Invalid amount');
      return;
    }

    const tokenConfig = LEND_TOKENS[selectedToken];
    if (amount < tokenConfig.minAmount) {
      setTxError(`Minimum deposit: ${tokenConfig.minAmount} ${selectedToken}`);
      return;
    }

    if (depositFees && depositFees.grossAmountNeeded > (shieldedBalances[selectedToken] || 0)) {
      setTxError(`Insufficient balance. Need ${depositFees.grossAmountNeeded.toFixed(4)} ${selectedToken} (including ${depositFees.totalFee.toFixed(4)} fees)`);
      return;
    }

    setIsProcessing(true);
    setTxError(null);
    setCurrentTxSignature(null);

    try {
      await lendService.deposit(
        signMessage,
        ghostClient,
        { token: selectedToken, amount },
        (status, message, progress, txSig) => {
          setTxStatus(status);
          setTxMessage(message);
          setTxProgress(progress);
          if (txSig) setCurrentTxSignature(txSig);
        }
      );

      await loadBalances();
      setPositions(lendService.getAllPositions());
      setActivePositions(lendService.getActivePositions());
      setDepositAmount('');
      setShowDepositModal(false);

      setTimeout(() => {
        setIsProcessing(false);
        setTxStatus(null);
        setTxMessage('');
        setTxProgress(0);
      }, SUCCESS_DELAY);
    } catch (error) {
      setTxError(error instanceof Error ? error.message : 'Deposit failed');
      setIsProcessing(false);
    }
  };

  const handleWithdraw = async () => {
    if (!selectedToken || !signMessage || !ghostClient) return;

    const amount = parseFloat(withdrawAmount);
    if (isNaN(amount) || amount <= 0) {
      setTxError('Invalid amount');
      return;
    }

    const position = activePositions.find(p => p.token === selectedToken);
    if (!position) {
      setTxError('No active position found');
      return;
    }

    const positionBalance = activePositionBalances[position.id]?.jlTokens || 0;

    setIsProcessing(true);
    setTxError(null);
    setCurrentTxSignature(null);

    try {
      await lendService.withdraw(
        signMessage,
        ghostClient,
        {
          positionId: position.id,
          amount,
          withdrawAll: amount >= positionBalance * 0.99 || amount >= positionBalance,
        },
        (status, message, progress, txSig) => {
          setTxStatus(status);
          setTxMessage(message);
          setTxProgress(progress);
          if (txSig) setCurrentTxSignature(txSig);
        }
      );

      await loadBalances();
      setPositions(lendService.getAllPositions());
      setActivePositions(lendService.getActivePositions());
      setWithdrawAmount('');
      setShowWithdrawModal(false);

      setTimeout(() => {
        setIsProcessing(false);
        setTxStatus(null);
        setTxMessage('');
        setTxProgress(0);
      }, SUCCESS_DELAY);
    } catch (error) {
      setTxError(error instanceof Error ? error.message : 'Withdraw failed');
      setIsProcessing(false);
    }
  };

  const openDepositModal = (token: LendToken) => {
    setSelectedToken(token);
    setShowDepositModal(true);
    setShowWithdrawModal(false);
    setDepositAmount('');
    setTxError(null);
  };

  const openWithdrawModal = (token: LendToken) => {
    setSelectedToken(token);
    setShowWithdrawModal(true);
    setShowDepositModal(false);
    setWithdrawAmount('');
    setTxError(null);
  };

  const calculateEarnings = (token: LendToken): number => {
    const jlBalance = jlTokenBalances[token] || 0;
    if (jlBalance === 0) return 0;
    const tokenConfig = LEND_TOKENS[token];
    return jlBalance * (tokenConfig.apy / 100);
  };

  const totalDeposited = Object.values(jlTokenBalances).reduce((sum, balance) => sum + balance, 0);

  return (
    <div className="min-h-screen bg-stone-50">
      <div className="fixed top-32 right-[10%] w-80 h-80 bg-stone-200/30 rounded-full blur-3xl animate-pulse-slow pointer-events-none z-0" />
      <div className="fixed bottom-48 left-[5%] w-56 h-56 bg-stone-300/20 rounded-full blur-3xl animate-pulse-slow delay-500 pointer-events-none z-0" />

      <header className="relative z-50 bg-stone-50">
        <div className="max-w-7xl mx-auto px-6 lg:px-8">
          <div className="flex items-center justify-between h-16 lg:h-20 border-b-2 border-stone-900">
            <Link href="/" className="flex items-center gap-3 cursor-pointer">
              <Image src="/ghost-logo.jpg" alt="Ghost" width={40} height={40} className="grayscale contrast-125 hover:grayscale-0 transition-all duration-300" />
              <span className="font-[family-name:var(--font-display)] text-xl font-semibold tracking-tight uppercase">Ghost</span>
            </Link>

            <nav className="flex items-center gap-8 lg:gap-10">
              <Link href="/dashboard" className="font-[family-name:var(--font-body)] text-sm tracking-wide uppercase text-stone-500 hover:text-stone-900 transition-colors cursor-pointer py-2">
                Dashboard
              </Link>
              <Link href="/pay" className="font-[family-name:var(--font-body)] text-sm tracking-wide uppercase text-stone-500 hover:text-stone-900 transition-colors cursor-pointer py-2">
                Pay
              </Link>
              <Link href="/swap" className="font-[family-name:var(--font-body)] text-sm tracking-wide uppercase text-stone-500 hover:text-stone-900 transition-colors cursor-pointer py-2">
                Swap
              </Link>
              <span className="font-[family-name:var(--font-body)] text-sm font-semibold tracking-wide uppercase">
                Earn
              </span>
              <Link href="/stake" className="font-[family-name:var(--font-body)] text-sm tracking-wide uppercase text-stone-500 hover:text-stone-900 transition-colors cursor-pointer py-2">
                Stake
              </Link>
              <Link href="/markets" className="font-[family-name:var(--font-body)] text-sm tracking-wide uppercase text-stone-500 hover:text-stone-900 transition-colors cursor-pointer py-2">
                Markets
              </Link>
              <div className="flex items-center gap-2 pl-6 lg:pl-8 border-l-2 border-stone-900">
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

      <main className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-12">
        {!connected ? (
          <div className="text-center py-20">
            <h1 className="text-4xl font-bold mb-4">Earn Interest on Your Crypto</h1>
            <p className="text-zinc-400 mb-8">
              Passively get yield using Jupiter Lend's Earning Vaults
            </p>
            <WalletMultiButton />
          </div>
        ) : (
          <>
            <div className="mb-8">
              <div className="flex items-center justify-between mb-6">
                <div>
                  <h1 className="text-3xl font-bold mb-2">Earn Interest on Your Crypto</h1>
                  <p className="text-zinc-400">
                    Passively get yield using Jupiter Lend's Earning Vaults{' '}
                    <a href="#" className="text-blue-400 hover:text-blue-300">
                      How it works
                    </a>
                  </p>
                </div>
                <div className="text-right">
                  <div className="text-sm text-zinc-400 mb-1">TOTAL DEPOSITS</div>
                  <div className="text-2xl font-bold">
                    ${totalDeposited.toFixed(2)}
                  </div>
                </div>
              </div>

              <div className="flex items-center justify-between border-b border-zinc-800">
                <div className="flex space-x-8">
                  <button
                    onClick={() => setActiveTab('earn')}
                    className={`pb-4 px-2 font-semibold transition ${
                      activeTab === 'earn'
                        ? 'text-white border-b-2 border-white'
                        : 'text-zinc-400 hover:text-white'
                    }`}
                  >
                    Earn
                  </button>
                  <button
                    onClick={() => setActiveTab('history')}
                    className={`pb-4 px-2 font-semibold transition ${
                      activeTab === 'history'
                        ? 'text-white border-b-2 border-white'
                        : 'text-zinc-400 hover:text-white'
                    }`}
                  >
                    History
                  </button>
                </div>

                <div className="flex items-center space-x-2">
                  <button
                    onClick={() => setViewMode('grid')}
                    className={`p-2 rounded ${
                      viewMode === 'grid' ? 'bg-zinc-800' : 'hover:bg-zinc-800/50'
                    }`}
                  >
                    <svg className="w-5 h-5" fill="currentColor" viewBox="0 0 20 20">
                      <path d="M3 3h6v6H3V3zm8 0h6v6h-6V3zM3 11h6v6H3v-6zm8 0h6v6h-6v-6z" />
                    </svg>
                  </button>
                  <button
                    onClick={() => setViewMode('list')}
                    className={`p-2 rounded ${
                      viewMode === 'list' ? 'bg-zinc-800' : 'hover:bg-zinc-800/50'
                    }`}
                  >
                    <svg className="w-5 h-5" fill="currentColor" viewBox="0 0 20 20">
                      <path d="M3 4h14v2H3V4zm0 5h14v2H3V9zm0 5h14v2H3v-2z" />
                    </svg>
                  </button>
                </div>
              </div>
            </div>

            {stuckPositions.length > 0 && (
              <div className="mb-6 bg-amber-50 border-2 border-amber-400 p-6">
                <div className="flex items-center justify-between mb-4">
                  <div className="flex items-center gap-3">
                    <div className="w-8 h-8 rounded-full bg-amber-400 flex items-center justify-center">
                      <span className="text-white font-bold">!</span>
                    </div>
                    <div>
                      <h3 className="font-[family-name:var(--font-display)] text-lg font-semibold">
                        Stuck Transactions Found
                      </h3>
                      <p className="text-sm text-stone-600">
                        These transactions were interrupted. Click retry to continue.
                      </p>
                    </div>
                  </div>
                  <button
                    onClick={() => {
                      lendService.clearAllStuckPositions();
                      setStuckPositions([]);
                      setEphemeralBalances({});
                    }}
                    className="text-sm text-stone-500 hover:text-stone-700 underline"
                  >
                    Clear All
                  </button>
                </div>

                <div className="space-y-3">
                  {isCheckingBalances && (
                    <div className="flex items-center gap-2 text-sm text-stone-600">
                      <div className="w-3 h-3 border-2 border-stone-600 border-t-transparent rounded-full animate-spin"></div>
                      Checking ephemeral wallet balances...
                    </div>
                  )}
                  {stuckPositions.map((position) => {
                    const ephemeralBalance = ephemeralBalances[position.id];
                    const hasFunds = ephemeralBalance !== undefined && ephemeralBalance > 0.001;

                    return (
                      <div
                        key={position.id}
                        className={`bg-white border-2 p-4 flex items-center justify-between ${
                          hasFunds ? 'border-amber-500' : 'border-stone-300'
                        }`}
                      >
                        <div className="flex items-center gap-4">
                          <div className={`w-10 h-10 border-2 flex items-center justify-center font-bold ${
                            hasFunds ? 'bg-amber-100 border-amber-500' : 'bg-stone-100 border-stone-300'
                          }`}>
                            {position.token[0]}
                          </div>
                          <div>
                            <div className="font-semibold">
                              {position.action === 'deposit' ? 'Deposit' : 'Withdraw'}{' '}
                              {position.inputAmount?.toFixed(4)} {position.token}
                            </div>
                            <div className="font-[family-name:var(--font-mono)] text-xs text-stone-500 uppercase">
                              Status: {STATUS_MESSAGES[position.status]}
                            </div>
                            {ephemeralBalance !== undefined && (
                              <div className={`font-[family-name:var(--font-mono)] text-xs mt-1 ${
                                hasFunds ? 'text-amber-600 font-semibold' : 'text-stone-400'
                              }`}>
                                Ephemeral balance: {ephemeralBalance.toFixed(6)} SOL
                              </div>
                            )}
                          </div>
                        </div>

                        {retryingPositionId === position.id ? (
                          <div className="flex items-center gap-3">
                            <div className="w-4 h-4 border-2 border-stone-900 border-t-transparent rounded-full animate-spin"></div>
                            <span className="font-[family-name:var(--font-mono)] text-xs uppercase">
                              {txMessage || 'Retrying...'}
                            </span>
                          </div>
                        ) : hasFunds ? (
                          <button
                            onClick={() => handleRetryPosition(position.id)}
                            disabled={retryingPositionId !== null}
                            className="bg-amber-500 text-white px-6 py-2 font-[family-name:var(--font-body)] text-sm uppercase tracking-wide hover:bg-amber-600 transition disabled:opacity-50 disabled:cursor-not-allowed"
                          >
                            {position.action === 'deposit' ? 'Retry Deposit' : 'Recover Funds'}
                          </button>
                        ) : ephemeralBalance !== undefined ? (
                          <button
                            onClick={() => dismissPosition(position.id)}
                            disabled={retryingPositionId !== null}
                            className="bg-stone-200 text-stone-600 px-6 py-2 font-[family-name:var(--font-body)] text-sm uppercase tracking-wide hover:bg-stone-300 transition disabled:opacity-50 disabled:cursor-not-allowed"
                          >
                            Dismiss
                          </button>
                        ) : (
                          <div className="w-4 h-4 border-2 border-stone-400 border-t-transparent rounded-full animate-spin"></div>
                        )}
                      </div>
                    );
                  })}
                </div>

                {txError && (
                  <div className="mt-4 bg-red-50 border-2 border-red-400 p-3 text-sm text-red-700">
                    {txError}
                  </div>
                )}
              </div>
            )}

            {activePositions.length > 0 && (
              <div className="mb-6 bg-green-50 border-2 border-green-500 p-6">
                <div className="flex items-center gap-3 mb-4">
                  <div className="w-8 h-8 rounded-full bg-green-500 flex items-center justify-center">
                    <span className="text-white font-bold">&#x2713;</span>
                  </div>
                  <div>
                    <h3 className="font-[family-name:var(--font-display)] text-lg font-semibold text-green-800">
                      Active Earning Positions
                    </h3>
                    <p className="text-sm text-green-700">
                      Your funds are earning yield in Jupiter Lend
                    </p>
                  </div>
                </div>

                <div className="space-y-3">
                  {activePositions.map((position) => {
                    const balances = activePositionBalances[position.id];
                    const tokenConfig = LEND_TOKENS[position.token];
                    const jlBalance = balances?.jlTokens || 0;
                    const yearlyEarnings = jlBalance * (tokenConfig?.apy || 0) / 100;

                    return (
                      <div
                        key={position.id}
                        className="bg-white border-2 border-green-500 p-4"
                      >
                        <div className="flex items-center justify-between">
                          <div className="flex items-center gap-4">
                            <div className="w-12 h-12 bg-green-100 border-2 border-green-500 flex items-center justify-center font-bold text-green-700">
                              {position.token[0]}
                            </div>
                            <div>
                              <div className="font-semibold text-lg">
                                {jlBalance > 0 ? jlBalance.toFixed(6) : '...'} jl{position.token}
                              </div>
                              <div className="text-sm text-stone-600">
                                ≈ {jlBalance > 0 ? jlBalance.toFixed(4) : position.inputAmount?.toFixed(4)} {position.token} deposited
                              </div>
                              <div className="font-[family-name:var(--font-mono)] text-xs text-green-600">
                                Earning {tokenConfig?.apy.toFixed(2)}% APY
                              </div>
                            </div>
                          </div>
                          <div className="flex items-center gap-4">
                            <div className="text-right">
                              <div className="text-green-600 font-semibold">
                                +{yearlyEarnings.toFixed(4)} {position.token}/yr
                              </div>
                              <div className="text-green-500 text-sm">
                                ≈ ${(yearlyEarnings * (prices[position.token] || 1)).toFixed(2)}/yr
                              </div>
                              <div className="font-[family-name:var(--font-mono)] text-xs text-stone-500">
                                Wallet: {position.ephemeralPubkey?.slice(0, 4)}...{position.ephemeralPubkey?.slice(-4)}
                              </div>
                            </div>
                            <button
                              onClick={() => {
                                setSelectedToken(position.token as LendToken);
                                setWithdrawAmount(jlBalance > 0 ? jlBalance.toFixed(6) : '');
                                setShowWithdrawModal(true);
                              }}
                              className="bg-stone-900 text-white px-4 py-2 font-[family-name:var(--font-body)] text-sm uppercase tracking-wide hover:bg-stone-800 transition"
                            >
                              Withdraw
                            </button>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {activeTab === 'earn' && (
              <div className="space-y-4">
                <div className="grid grid-cols-12 gap-4 px-6 py-3 text-xs text-zinc-400 uppercase tracking-wider font-mono">
                  <div className="col-span-3">Vault</div>
                  <div className="col-span-2 text-right">APY</div>
                  <div className="col-span-2 text-right">Deposited</div>
                  <div className="col-span-2 text-right">Earnings</div>
                  <div className="col-span-2 text-right">TVL</div>
                  <div className="col-span-1"></div>
                </div>

                {Object.values(LEND_TOKENS)
                  .sort((a, b) => b.apy - a.apy)
                  .map((token) => {
                    const activePos = activePositions.find(p => p.token === token.symbol);
                    const activePosBalance = activePos ? activePositionBalances[activePos.id]?.jlTokens || 0 : 0;
                    const deposited = activePosBalance > 0 ? activePosBalance : (jlTokenBalances[token.symbol] || 0);
                    const earnings = deposited * (token.apy / 100);
                    const hasPosition = deposited > 0;

                    return (
                      <div
                        key={token.symbol}
                        className="bg-zinc-900/50 border border-zinc-800 rounded-lg p-6 hover:border-zinc-700 transition cursor-pointer"
                        onClick={() => openDepositModal(token.symbol)}
                      >
                        <div className="grid grid-cols-12 gap-4 items-center">
                          <div className="col-span-3 flex items-center space-x-3">
                            <div className="w-10 h-10 rounded-full bg-zinc-800 flex items-center justify-center text-xl font-bold">
                              {token.symbol[0]}
                            </div>
                            <div>
                              <div className="font-semibold">{token.symbol}</div>
                              <div className="text-sm text-zinc-400">{token.name}</div>
                            </div>
                          </div>

                          <div className="col-span-2 text-right">
                            <div className="text-lg font-bold text-green-400">
                              {token.apy.toFixed(2)}%
                            </div>
                          </div>

                          <div className="col-span-2 text-right">
                            {hasPosition ? (
                              <>
                                <div className="font-semibold">
                                  {deposited.toFixed(token.decimals === 9 ? 4 : 2)} {token.symbol}
                                </div>
                                <div className="text-sm text-zinc-400">
                                  ${(deposited * (prices[token.symbol] || 1)).toFixed(2)}
                                </div>
                              </>
                            ) : (
                              <div className="text-zinc-500">-</div>
                            )}
                          </div>

                          <div className="col-span-2 text-right">
                            {hasPosition ? (
                              <div className="text-green-400 font-semibold">
                                +${(earnings * (prices[token.symbol] || 1)).toFixed(2)}/yr
                              </div>
                            ) : (
                              <div className="text-zinc-500">-</div>
                            )}
                          </div>

                          <div className="col-span-2 text-right">
                            <div className="text-zinc-400">
                              {TVL_DATA[token.symbol] || '-'}
                            </div>
                          </div>

                          <div className="col-span-1 text-right">
                            <button
                              onClick={(e) => {
                                e.stopPropagation();
                                hasPosition ? openWithdrawModal(token.symbol) : openDepositModal(token.symbol);
                              }}
                              className="text-zinc-400 hover:text-white"
                            >
                              →
                            </button>
                          </div>
                        </div>
                      </div>
                    );
                  })}
              </div>
            )}

            {activeTab === 'history' && (
              <div className="space-y-4">
                {positions.length === 0 ? (
                  <div className="text-center py-20 text-zinc-400">
                    No transaction history yet
                  </div>
                ) : (
                  positions
                    .sort((a, b) => b.createdAt - a.createdAt)
                    .map((position) => (
                      <div
                        key={position.id}
                        className="bg-zinc-900/50 border border-zinc-800 rounded-lg p-6"
                      >
                        <div className="flex items-center justify-between">
                          <div className="flex items-center space-x-4">
                            <div className="w-10 h-10 rounded-full bg-zinc-800 flex items-center justify-center font-bold">
                              {position.token[0]}
                            </div>
                            <div>
                              <div className="font-semibold">
                                {position.action === 'deposit' ? 'Deposit' : 'Withdraw'} {position.token}
                              </div>
                              <div className="text-sm text-zinc-400">
                                {new Date(position.createdAt).toLocaleDateString()}
                              </div>
                            </div>
                          </div>
                          <div className="text-right">
                            <div className="font-semibold">
                              {position.inputAmount?.toFixed(2)} {position.token}
                            </div>
                            <div className="text-sm text-zinc-400">
                              {STATUS_MESSAGES[position.status]}
                            </div>
                          </div>
                        </div>
                      </div>
                    ))
                )}
              </div>
            )}
          </>
        )}
      </main>

      {showDepositModal && selectedToken && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
          <div className="bg-stone-50 border-2 border-stone-900 max-w-md w-full p-8">
            {isProcessing ? (
              <div className="py-8">
                <div className="flex items-center gap-3 mb-6">
                  <div className="w-4 h-4 border-2 border-stone-900 border-t-transparent rounded-full animate-spin"></div>
                  <span className="font-[family-name:var(--font-mono)] text-sm text-stone-900 uppercase tracking-wide">
                    {txMessage || STATUS_MESSAGES[txStatus || 'pending']}
                  </span>
                </div>

                <div className="w-full h-1 bg-stone-200 mb-6">
                  <div
                    className="h-full bg-stone-900 transition-all duration-500"
                    style={{ width: `${txProgress}%` }}
                  />
                </div>

                {currentTxSignature && (
                  <div className="text-center">
                    <a
                      href={`https://solscan.io/tx/${currentTxSignature}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="font-[family-name:var(--font-mono)] text-xs text-stone-500 hover:text-stone-900 underline uppercase tracking-wide"
                    >
                      View on Solscan
                    </a>
                  </div>
                )}
              </div>
            ) : (
              <>
                <div className="flex items-center justify-between mb-6">
                  <div className="flex items-center space-x-3">
                    <div className="w-10 h-10 rounded-full bg-zinc-800 flex items-center justify-center text-xl font-bold">
                      {selectedToken[0]}
                    </div>
                    <div>
                      <div className="font-bold text-lg">{selectedToken}</div>
                      <div className="text-sm text-zinc-400">
                        {LEND_TOKENS[selectedToken].name}
                      </div>
                    </div>
                  </div>
                  <button
                    onClick={() => setShowDepositModal(false)}
                    className="text-zinc-400 hover:text-white text-2xl"
                  >
                    &#xd7;
                  </button>
                </div>

                {(jlTokenBalances[selectedToken] || 0) > 0 && (
                  <div className="bg-zinc-900/50 rounded-lg p-4 mb-6">
                    <div className="flex justify-between items-center mb-2">
                      <span className="text-sm text-zinc-400">Your Earnings</span>
                      <span className="text-green-400 font-semibold">
                        +${calculateEarnings(selectedToken).toFixed(2)}/yr
                      </span>
                    </div>
                    <div className="flex justify-between items-center">
                      <span className="text-sm text-zinc-400">Deposited</span>
                      <span className="font-semibold">
                        {jlTokenBalances[selectedToken].toFixed(2)} {selectedToken}
                      </span>
                    </div>
                  </div>
                )}

                <div className="mb-6">
                  <div className="flex justify-between items-center mb-2">
                    <span className="text-sm text-zinc-400">APY</span>
                    <span className="text-xl font-bold text-green-400">
                      {LEND_TOKENS[selectedToken].apy.toFixed(2)}%
                    </span>
                  </div>
                </div>

                <div className="mb-6">
                  <label className="text-sm text-zinc-400 block mb-2">Deposit</label>
                  <div className="bg-zinc-900 border border-zinc-800 rounded-lg p-4">
                    <div className="flex items-center justify-between mb-2">
                      <input
                        type="text"
                        value={depositAmount}
                        onChange={(e) => setDepositAmount(e.target.value)}
                        placeholder="0.00"
                        className="bg-transparent text-2xl font-semibold w-full outline-none"
                      />
                      <span className="text-zinc-400 ml-2">{selectedToken}</span>
                    </div>
                    <div className="flex items-center justify-between">
                      <span className="text-sm text-zinc-400">
                        Available: {(shieldedBalances[selectedToken] || 0).toFixed(2)}
                      </span>
                      <div className="flex space-x-2">
                        <button
                          onClick={() =>
                            setDepositAmount(
                              ((shieldedBalances[selectedToken] || 0) * 0.5).toFixed(2)
                            )
                          }
                          className="text-xs bg-zinc-800 hover:bg-zinc-700 px-2 py-1 rounded"
                        >
                          HALF
                        </button>
                        <button
                          onClick={() =>
                            setDepositAmount((shieldedBalances[selectedToken] || 0).toFixed(2))
                          }
                          className="text-xs bg-zinc-800 hover:bg-zinc-700 px-2 py-1 rounded"
                        >
                          MAX
                        </button>
                      </div>
                    </div>
                  </div>
                </div>

                {depositAmount && parseFloat(depositAmount) > 0 && (
                  <div className="bg-zinc-900/50 rounded-lg p-4 mb-6 text-sm space-y-2">
                    <div className="flex justify-between">
                      <span className="text-zinc-400">Expected yearly earnings</span>
                      <span className="text-green-400 font-semibold">
                        +$
                        {(
                          parseFloat(depositAmount) *
                          (LEND_TOKENS[selectedToken].apy / 100)
                        ).toFixed(2)}
                      </span>
                    </div>
                    {depositFees && (
                      <>
                        <div className="border-t border-zinc-700 pt-2 mt-2">
                          <div className="flex justify-between text-zinc-500">
                            <span>Privacy Cash rent fee</span>
                            <span>{depositFees.rentFee.toFixed(4)} {selectedToken}</span>
                          </div>
                          <div className="flex justify-between text-zinc-500">
                            <span>Total withdrawal fee</span>
                            <span>{depositFees.totalFee.toFixed(4)} {selectedToken}</span>
                          </div>
                          <div className="flex justify-between font-semibold text-zinc-300 mt-1">
                            <span>Required balance</span>
                            <span>{depositFees.grossAmountNeeded.toFixed(4)} {selectedToken}</span>
                          </div>
                        </div>
                        {depositFees.grossAmountNeeded > (shieldedBalances[selectedToken] || 0) && (
                          <div className="text-yellow-500 text-xs mt-2">
                            Insufficient balance. Need {depositFees.grossAmountNeeded.toFixed(4)} {selectedToken} (including fees)
                          </div>
                        )}
                      </>
                    )}
                  </div>
                )}

                {txError && (
                  <div className="bg-red-500/10 border border-red-500/50 rounded-lg p-3 mb-4 text-sm text-red-400">
                    {txError}
                  </div>
                )}

                <button
                  onClick={handleDeposit}
                  disabled={!depositAmount || parseFloat(depositAmount) <= 0}
                  className="w-full bg-green-600 hover:bg-green-500 disabled:bg-zinc-800 disabled:text-zinc-500 text-white font-bold py-4 rounded-lg transition uppercase tracking-wide"
                >
                  Deposit with Privacy Cash
                </button>
              </>
            )}
          </div>
        </div>
      )}

      {showWithdrawModal && selectedToken && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
          <div className="bg-stone-50 border-2 border-stone-900 max-w-md w-full p-8">
            {isProcessing ? (
              <div className="py-8">
                <div className="flex items-center gap-3 mb-6">
                  <div className="w-4 h-4 border-2 border-stone-900 border-t-transparent rounded-full animate-spin"></div>
                  <span className="font-[family-name:var(--font-mono)] text-sm text-stone-900 uppercase tracking-wide">
                    {txMessage || STATUS_MESSAGES[txStatus || 'pending']}
                  </span>
                </div>

                <div className="w-full h-1 bg-stone-200 mb-6">
                  <div
                    className="h-full bg-stone-900 transition-all duration-500"
                    style={{ width: `${txProgress}%` }}
                  />
                </div>

                {currentTxSignature && (
                  <div className="text-center">
                    <a
                      href={`https://solscan.io/tx/${currentTxSignature}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="font-[family-name:var(--font-mono)] text-xs text-stone-500 hover:text-stone-900 underline uppercase tracking-wide"
                    >
                      View on Solscan
                    </a>
                  </div>
                )}
              </div>
            ) : (
              <>
                <div className="flex items-center justify-between mb-6">
                  <div className="flex items-center space-x-3">
                    <div className="w-10 h-10 border-2 border-stone-900 flex items-center justify-center text-xl font-bold">
                      {selectedToken[0]}
                    </div>
                    <div>
                      <div className="font-bold text-lg">{selectedToken}</div>
                      <div className="font-[family-name:var(--font-mono)] text-xs text-stone-500 uppercase">
                        Withdraw Position
                      </div>
                    </div>
                  </div>
                  <button
                    onClick={() => setShowWithdrawModal(false)}
                    className="text-stone-400 hover:text-stone-900 text-2xl"
                  >
                    &#xd7;
                  </button>
                </div>

                {(() => {
                  const activePos = activePositions.find(p => p.token === selectedToken);
                  const activePosBalance = activePos ? activePositionBalances[activePos.id]?.jlTokens || 0 : 0;
                  const availableBalance = activePosBalance > 0 ? activePosBalance : (jlTokenBalances[selectedToken] || 0);
                  const tokenConfig = LEND_TOKENS[selectedToken];
                  const yearlyEarnings = availableBalance * (tokenConfig?.apy || 0) / 100;

                  return (
                    <>
                      <div className="bg-stone-100 border-2 border-stone-200 p-4 mb-6">
                        <div className="flex justify-between items-center mb-2">
                          <span className="font-[family-name:var(--font-mono)] text-xs text-stone-500 uppercase">Your Earnings</span>
                          <span className="text-green-600 font-semibold">
                            +${yearlyEarnings.toFixed(2)}/yr
                          </span>
                        </div>
                        <div className="flex justify-between items-center">
                          <span className="font-[family-name:var(--font-mono)] text-xs text-stone-500 uppercase">Deposited</span>
                          <span className="font-semibold">
                            {availableBalance.toFixed(6)} jl{selectedToken}
                          </span>
                        </div>
                      </div>

                      <div className="mb-6">
                        <label className="font-[family-name:var(--font-mono)] text-xs text-stone-500 uppercase block mb-2">
                          Amount to Withdraw
                        </label>
                        <div className="bg-white border-2 border-stone-900 p-4">
                          <div className="flex items-center justify-between mb-2">
                            <input
                              type="text"
                              value={withdrawAmount}
                              onChange={(e) => setWithdrawAmount(e.target.value)}
                              placeholder="0.00"
                              className="bg-transparent text-2xl font-semibold w-full outline-none"
                            />
                            <span className="text-stone-500 ml-2 font-[family-name:var(--font-mono)]">jl{selectedToken}</span>
                          </div>
                          <div className="flex items-center justify-between">
                            <span className="font-[family-name:var(--font-mono)] text-xs text-stone-500">
                              Available: {availableBalance.toFixed(6)}
                            </span>
                            <div className="flex space-x-2">
                              <button
                                onClick={() =>
                                  setWithdrawAmount((availableBalance * 0.5).toFixed(6))
                                }
                                className="font-[family-name:var(--font-mono)] text-xs bg-stone-200 hover:bg-stone-300 px-2 py-1 uppercase"
                              >
                                Half
                              </button>
                              <button
                                onClick={() => setWithdrawAmount(availableBalance.toFixed(6))}
                                className="font-[family-name:var(--font-mono)] text-xs bg-stone-200 hover:bg-stone-300 px-2 py-1 uppercase"
                              >
                                Max
                              </button>
                            </div>
                          </div>
                        </div>
                      </div>
                    </>
                  );
                })()}

                {txError && (
                  <div className="bg-red-50 border-2 border-red-400 p-3 mb-4 text-sm text-red-700">
                    {txError}
                  </div>
                )}

                <button
                  onClick={handleWithdraw}
                  disabled={!withdrawAmount || parseFloat(withdrawAmount) <= 0}
                  className="w-full bg-[#0c0a09] hover:bg-stone-800 disabled:bg-stone-300 disabled:text-stone-500 text-white font-[family-name:var(--font-body)] py-4 transition uppercase tracking-wide"
                >
                  Withdraw to Privacy Cash
                </button>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
