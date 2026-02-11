'use client';

import { useState, useEffect, useCallback } from 'react';
import { useWallet } from '@solana/wallet-adapter-react';
import { WalletMultiButton } from '@solana/wallet-adapter-react-ui';
import { Connection, LAMPORTS_PER_SOL } from '@solana/web3.js';
import Link from 'next/link';
import Image from 'next/image';
import {
  stakeService,
  LST_TOKENS,
} from '@/lib/private-stake';
import type {
  LSTToken,
  StakePosition,
  StakePositionStatus,
  SanctumLSTData,
} from '@/types/staking';
import { getGhostClient, type GhostClient } from '@/lib/ghost-client';

function getRpcUrl(): string {
  if (typeof window !== 'undefined') {
    return `${window.location.origin}/api/rpc`;
  }
  return 'http://localhost:3000/api/rpc';
}
const REFRESH_INTERVAL_MS = 5 * 60 * 1000;
const DEFAULT_SOL_PRICE = 150;

const STATUS_MESSAGES: Record<StakePositionStatus, string> = {
  pending: 'Preparing...',
  withdrawing: 'Withdrawing from Privacy Cash...',
  staking: 'Swapping SOL to LST...',
  staked: 'Position active',
  unstaking: 'Swapping LST to SOL...',
  reshielding: 'Reshielding to Privacy Cash...',
  completed: 'Complete',
  failed: 'Failed',
  recovery_needed: 'Recovery needed',
};

interface PositionBalance {
  lstBalance: number;
  solValue: number;
}

interface EphemeralBalance {
  sol: number;
  lst: number;
}

interface ScanResult {
  position: StakePosition;
  solBalance: number;
  lstBalance: number;
}

interface RpcResponse<T> {
  jsonrpc: string;
  id: number;
  result?: T;
  error?: { code: number; message: string };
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

interface SolPriceResponse {
  solana?: {
    usd?: number;
  };
}

interface LstApiResponse {
  lsts: SanctumLSTData[];
}

async function fetchRpc<T>(method: string, params: unknown[]): Promise<T | null> {
  try {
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

    if (!response.ok) {
      return null;
    }

    const data: RpcResponse<T> = await response.json();
    return data.result ?? null;
  } catch {
    return null;
  }
}

function formatTvl(tvl: number): string {
  if (tvl > 1000000) {
    return `${(tvl / 1000000).toFixed(1)}M SOL`;
  }
  if (tvl > 1000) {
    return `${(tvl / 1000).toFixed(1)}K SOL`;
  }
  return `${tvl.toFixed(0)} SOL`;
}

export default function StakePage() {
  const wallet = useWallet();
  const { publicKey, connected, signMessage } = wallet;

  const [connection] = useState(() => new Connection(getRpcUrl()));
  const [ghostClient, setGhostClient] = useState<GhostClient | null>(null);

  const [selectedToken, setSelectedToken] = useState<LSTToken | null>(null);
  const [showStakeModal, setShowStakeModal] = useState(false);
  const [showUnstakeModal, setShowUnstakeModal] = useState(false);
  const [stakeAmount, setStakeAmount] = useState('');

  const [shieldedSolBalance, setShieldedSolBalance] = useState(0);
  const [isLoadingBalances, setIsLoadingBalances] = useState(false);

  const [lstData, setLstData] = useState<Record<string, SanctumLSTData>>({});
  const [isLoadingLstData, setIsLoadingLstData] = useState(false);

  const [activePositions, setActivePositions] = useState<StakePosition[]>([]);
  const [positionBalances, setPositionBalances] = useState<Record<string, PositionBalance>>({});
  const [selectedPosition, setSelectedPosition] = useState<StakePosition | null>(null);

  const [stuckPositions, setStuckPositions] = useState<StakePosition[]>([]);
  const [ephemeralBalances, setEphemeralBalances] = useState<Record<string, EphemeralBalance>>({});
  const [isCheckingBalances, setIsCheckingBalances] = useState(false);
  const [retryingPositionId, setRetryingPositionId] = useState<string | null>(null);

  const [isScanning, setIsScanning] = useState(false);
  const [scanResults, setScanResults] = useState<ScanResult[]>([]);

  const [solPrice, setSolPrice] = useState(0);

  const [isProcessing, setIsProcessing] = useState(false);
  const [txStatus, setTxStatus] = useState<StakePositionStatus | null>(null);
  const [txMessage, setTxMessage] = useState('');
  const [txProgress, setTxProgress] = useState(0);
  const [txError, setTxError] = useState<string | null>(null);
  const [currentTxSignature, setCurrentTxSignature] = useState<string | null>(null);

  useEffect(() => {
    if (connected && publicKey) {
      const client = getGhostClient(connection, wallet);
      setGhostClient(client);
    }
  }, [connected, publicKey, connection, wallet]);

  const fetchLstData = useCallback(async () => {
    setIsLoadingLstData(true);
    try {
      const response = await fetch('/api/sanctum/lsts');
      if (!response.ok) {
        throw new Error('Failed to fetch LST data');
      }
      const data: LstApiResponse = await response.json();

      const lstMap: Record<string, SanctumLSTData> = {};
      for (const lst of data.lsts) {
        lstMap[lst.mint] = lst;
      }
      setLstData(lstMap);
    } catch {
      setLstData({});
    } finally {
      setIsLoadingLstData(false);
    }
  }, []);

  useEffect(() => {
    fetchLstData();
    const interval = setInterval(fetchLstData, REFRESH_INTERVAL_MS);
    return () => clearInterval(interval);
  }, [fetchLstData]);

  const loadBalances = useCallback(async () => {
    if (!ghostClient || !connected) return;

    setIsLoadingBalances(true);
    try {
      await ghostClient.initialize();
      const balance = await ghostClient.getBalance();
      setShieldedSolBalance(balance);
    } catch {
      setShieldedSolBalance(0);
    } finally {
      setIsLoadingBalances(false);
    }
  }, [ghostClient, connected]);

  useEffect(() => {
    loadBalances();
  }, [loadBalances]);

  useEffect(() => {
    const fetchPrice = async () => {
      try {
        const response = await fetch(
          'https://api.coingecko.com/api/v3/simple/price?ids=solana&vs_currencies=usd'
        );
        const data: SolPriceResponse = await response.json();
        if (data.solana?.usd) {
          setSolPrice(data.solana.usd);
        }
      } catch {
        setSolPrice(DEFAULT_SOL_PRICE);
      }
    };

    fetchPrice();
    const interval = setInterval(fetchPrice, REFRESH_INTERVAL_MS);
    return () => clearInterval(interval);
  }, []);

  useEffect(() => {
    if (connected) {
      const active = stakeService.getActivePositions();
      setActivePositions(active);

      const stuck = stakeService.getStuckPositions();
      setStuckPositions(stuck);
    }
  }, [connected]);

  const checkEphemeralBalances = useCallback(async () => {
    if (stuckPositions.length === 0) return;

    setIsCheckingBalances(true);
    const balances: Record<string, EphemeralBalance> = {};

    for (const position of stuckPositions) {
      if (position.ephemeralPubkey) {
        try {
          const lstConfig = LST_TOKENS[position.lstToken];

          const solResult = await fetchRpc<BalanceResult>('getBalance', [position.ephemeralPubkey]);
          const solBalance = (solResult?.value || 0) / LAMPORTS_PER_SOL;

          let lstBalance = 0;
          const lstResult = await fetchRpc<TokenAccountResult>('getTokenAccountsByOwner', [
            position.ephemeralPubkey,
            { mint: lstConfig.mint },
            { encoding: 'jsonParsed' },
          ]);

          if (lstResult?.value?.length && lstResult.value.length > 0) {
            const tokenAmount = lstResult.value[0]?.account?.data?.parsed?.info?.tokenAmount;
            lstBalance = parseFloat(tokenAmount?.uiAmountString || '0');
          }

          balances[position.id] = { sol: solBalance, lst: lstBalance };
        } catch {
          balances[position.id] = { sol: 0, lst: 0 };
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

  const handleRetryPosition = async (positionId: string) => {
    if (!signMessage || !ghostClient) return;

    setRetryingPositionId(positionId);
    setTxError(null);

    try {
      await stakeService.retryPosition(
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
      setActivePositions(stakeService.getActivePositions());
      setStuckPositions(stakeService.getStuckPositions());
      setScanResults(prev => prev.filter(r => r.position.id !== positionId));

      setRetryingPositionId(null);
      setTxStatus(null);
      setTxMessage('');
      setTxProgress(0);
    } catch (error) {
      setTxError(error instanceof Error ? error.message : 'Retry failed');
      setRetryingPositionId(null);
    }
  };

  const handleScanForLeftovers = async () => {
    setIsScanning(true);
    setScanResults([]);

    try {
      const results = await stakeService.scanAllForLeftoverFunds();
      setScanResults(results);

      if (results.length > 0) {
        setStuckPositions(stakeService.getStuckPositions());
      }
    } catch (error) {
      setTxError(error instanceof Error ? error.message : 'Scan failed');
    } finally {
      setIsScanning(false);
    }
  };

  const dismissPosition = (positionId: string) => {
    const allPositions = stakeService.getAllPositions().map(p => {
      if (p.id === positionId) {
        return {
          ...p,
          status: 'failed' as StakePositionStatus,
          ephemeralPubkey: '',
          error: 'Dismissed by user',
          updatedAt: Date.now(),
        };
      }
      return p;
    });
    localStorage.setItem('ghost_private_stake_positions', JSON.stringify(allPositions));

    setStuckPositions(stakeService.getStuckPositions());

    setEphemeralBalances(prev => {
      const updated = { ...prev };
      delete updated[positionId];
      return updated;
    });
  };

  const checkPositionBalances = useCallback(async () => {
    if (!signMessage || activePositions.length === 0) return;

    const balances: Record<string, PositionBalance> = {};

    for (const position of activePositions) {
      try {
        const lstConfig = LST_TOKENS[position.lstToken];

        const result = await fetchRpc<TokenAccountResult>('getTokenAccountsByOwner', [
          position.ephemeralPubkey,
          { mint: lstConfig.mint },
          { encoding: 'jsonParsed' },
        ]);

        let lstBalance = 0;
        if (result?.value?.length && result.value.length > 0) {
          const tokenAmount = result.value[0]?.account?.data?.parsed?.info?.tokenAmount;
          lstBalance = parseFloat(tokenAmount?.uiAmountString || '0');
        }

        const lstInfo = lstData[lstConfig.mint];
        const solValue = lstBalance * (lstInfo?.sol_value || 1);

        balances[position.id] = { lstBalance, solValue };
      } catch {
        balances[position.id] = { lstBalance: 0, solValue: 0 };
      }
    }

    setPositionBalances(balances);
  }, [signMessage, activePositions, lstData]);

  useEffect(() => {
    if (activePositions.length > 0) {
      checkPositionBalances();
    }
  }, [activePositions, checkPositionBalances]);

  const getApy = (token: LSTToken): number => {
    const lstConfig = LST_TOKENS[token];
    const lstInfo = lstData[lstConfig.mint];
    return lstInfo?.apy || 0;
  };

  const getTvl = (token: LSTToken): number => {
    const lstConfig = LST_TOKENS[token];
    const lstInfo = lstData[lstConfig.mint];
    return lstInfo?.tvl || 0;
  };

  const handleStake = async () => {
    if (!selectedToken || !signMessage || !ghostClient) return;

    const amount = parseFloat(stakeAmount);
    if (isNaN(amount) || amount <= 0) {
      setTxError('Invalid amount');
      return;
    }

    if (amount > shieldedSolBalance) {
      setTxError(`Insufficient SOL. Have ${shieldedSolBalance.toFixed(4)}, need ${amount.toFixed(4)}`);
      return;
    }

    setIsProcessing(true);
    setTxError(null);
    setCurrentTxSignature(null);

    try {
      await stakeService.stake(
        signMessage,
        ghostClient,
        { lstToken: selectedToken, amount },
        (status, message, progress, txSig) => {
          setTxStatus(status);
          setTxMessage(message);
          setTxProgress(progress);
          if (txSig) setCurrentTxSignature(txSig);
        }
      );

      await loadBalances();
      setActivePositions(stakeService.getActivePositions());

      setStakeAmount('');
      setShowStakeModal(false);

      setTimeout(() => {
        setIsProcessing(false);
        setTxStatus(null);
        setTxMessage('');
        setTxProgress(0);
      }, 2000);
    } catch (error) {
      setTxError(error instanceof Error ? error.message : 'Stake failed');
      setIsProcessing(false);
    }
  };

  const handleUnstake = async () => {
    if (!selectedPosition || !signMessage || !ghostClient) return;

    setIsProcessing(true);
    setTxError(null);
    setCurrentTxSignature(null);

    try {
      await stakeService.unstake(
        signMessage,
        ghostClient,
        { positionId: selectedPosition.id, unstakeAll: true },
        (status, message, progress, txSig) => {
          setTxStatus(status);
          setTxMessage(message);
          setTxProgress(progress);
          if (txSig) setCurrentTxSignature(txSig);
        }
      );

      await loadBalances();
      setActivePositions(stakeService.getActivePositions());

      setSelectedPosition(null);
      setShowUnstakeModal(false);

      setTimeout(() => {
        setIsProcessing(false);
        setTxStatus(null);
        setTxMessage('');
        setTxProgress(0);
      }, 2000);
    } catch (error) {
      setTxError(error instanceof Error ? error.message : 'Unstake failed');
      setIsProcessing(false);
    }
  };

  const totalStakedSol = Object.values(positionBalances).reduce(
    (sum, { solValue }) => sum + solValue,
    0
  );

  const parsedStakeAmount = parseFloat(stakeAmount) || 0;
  const isInsufficientBalance = parsedStakeAmount > 0 && parsedStakeAmount > shieldedSolBalance;
  const isStakeDisabled = !stakeAmount || parsedStakeAmount <= 0 || isInsufficientBalance;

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
              <Link href="/earn" className="font-[family-name:var(--font-body)] text-sm tracking-wide uppercase text-stone-500 hover:text-stone-900 transition-colors cursor-pointer py-2">
                Earn
              </Link>
              <span className="font-[family-name:var(--font-body)] text-sm font-semibold tracking-wide uppercase">
                Stake
              </span>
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

      <main className="relative z-10 max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-12">
        {!connected ? (
          <div className="text-center py-20">
            <h1 className="font-[family-name:var(--font-display)] text-4xl font-bold mb-4 uppercase tracking-tight">
              Liquid Staking
            </h1>
            <p className="font-[family-name:var(--font-body)] text-stone-500 mb-8">
              Stake SOL privately and earn yield with instant liquidity
            </p>
            <WalletMultiButton />
          </div>
        ) : (
          <>
            <div className="mb-8">
              <div className="flex items-center justify-between mb-6">
                <div>
                  <h1 className="font-[family-name:var(--font-display)] text-3xl font-bold mb-2 uppercase tracking-tight">
                    Liquid Staking
                  </h1>
                  <p className="font-[family-name:var(--font-body)] text-stone-500">
                    Stake SOL privately via Liquid Staking Tokens. Earn yield while maintaining instant liquidity.
                  </p>
                </div>
                <div className="text-right">
                  <div className="font-[family-name:var(--font-mono)] text-xs text-stone-400 uppercase tracking-wider mb-1">
                    Total Staked
                  </div>
                  <div className="font-[family-name:var(--font-display)] text-2xl font-bold">
                    {totalStakedSol.toFixed(4)} SOL
                  </div>
                  <div className="font-[family-name:var(--font-mono)] text-sm text-stone-500">
                    ${(totalStakedSol * solPrice).toFixed(2)}
                  </div>
                </div>
              </div>

              <div className="bg-white border-2 border-stone-900 p-6 mb-8">
                <div className="flex items-center justify-between">
                  <div>
                    <div className="font-[family-name:var(--font-mono)] text-xs text-stone-400 uppercase tracking-wider mb-1">
                      Shielded SOL Balance
                    </div>
                    <div className="font-[family-name:var(--font-display)] text-2xl font-bold">
                      {isLoadingBalances ? '...' : shieldedSolBalance.toFixed(4)} SOL
                    </div>
                    <div className="font-[family-name:var(--font-mono)] text-sm text-stone-500">
                      ${(shieldedSolBalance * solPrice).toFixed(2)}
                    </div>
                  </div>
                  <div className="flex items-center gap-4">
                    <button
                      onClick={handleScanForLeftovers}
                      disabled={isScanning}
                      className="font-[family-name:var(--font-mono)] text-xs uppercase tracking-wide text-amber-600 hover:text-amber-800 transition disabled:opacity-50"
                    >
                      {isScanning ? 'Scanning...' : 'Scan for Lost Funds'}
                    </button>
                    <button
                      onClick={loadBalances}
                      disabled={isLoadingBalances}
                      className="font-[family-name:var(--font-mono)] text-xs uppercase tracking-wide text-stone-500 hover:text-stone-900 transition"
                    >
                      {isLoadingBalances ? 'Loading...' : 'Refresh'}
                    </button>
                  </div>
                </div>
              </div>
            </div>

            {scanResults.length > 0 && (
              <div className="mb-8 bg-green-50 border-2 border-green-500 p-6">
                <div className="flex items-center gap-3 mb-4">
                  <div className="w-8 h-8 rounded-full bg-green-500 flex items-center justify-center">
                    <svg className="w-5 h-5 text-white" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="3">
                      <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
                    </svg>
                  </div>
                  <div>
                    <h3 className="font-[family-name:var(--font-display)] text-lg font-semibold text-green-800">
                      Found {scanResults.length} Position{scanResults.length > 1 ? 's' : ''} with Leftover Funds!
                    </h3>
                    <p className="text-sm text-green-700">
                      These positions were marked completed but still have funds. Click retry to recover them.
                    </p>
                  </div>
                </div>

                <div className="space-y-3">
                  {scanResults.map((result) => (
                    <div
                      key={result.position.id}
                      className="bg-white border-2 border-green-400 p-4 flex items-center justify-between"
                    >
                      <div className="flex items-center gap-4">
                        <div className="w-10 h-10 border-2 flex items-center justify-center font-bold rounded-full bg-green-100 border-green-500">
                          {result.position.lstToken.slice(0, 2).toUpperCase()}
                        </div>
                        <div>
                          <div className="font-semibold">
                            {result.position.id.startsWith('stake_') ? 'Stake' : 'Unstake'} Position
                          </div>
                          <div className="font-[family-name:var(--font-mono)] text-sm text-green-600 font-semibold">
                            Found: {result.solBalance.toFixed(4)} SOL, {result.lstBalance.toFixed(4)} {result.position.lstToken}
                          </div>
                          <div className="font-[family-name:var(--font-mono)] text-xs text-stone-500">
                            Ephemeral: {result.position.ephemeralPubkey?.slice(0, 8)}...
                          </div>
                        </div>
                      </div>

                      {retryingPositionId === result.position.id ? (
                        <div className="flex items-center gap-3">
                          <div className="w-4 h-4 border-2 border-stone-900 border-t-transparent rounded-full animate-spin"></div>
                          <span className="font-[family-name:var(--font-mono)] text-xs uppercase">
                            {txMessage || 'Recovering...'}
                          </span>
                        </div>
                      ) : (
                        <button
                          onClick={() => handleRetryPosition(result.position.id)}
                          disabled={retryingPositionId !== null}
                          className="bg-green-600 text-white px-6 py-2 font-[family-name:var(--font-body)] text-sm uppercase tracking-wide hover:bg-green-700 transition disabled:opacity-50 disabled:cursor-not-allowed"
                        >
                          Recover
                        </button>
                      )}
                    </div>
                  ))}
                </div>

                <button
                  onClick={() => setScanResults([])}
                  className="mt-4 text-sm text-stone-500 hover:text-stone-700 underline"
                >
                  Dismiss Results
                </button>
              </div>
            )}

            {stuckPositions.length > 0 && (
              <div className="mb-8 bg-amber-50 border-2 border-amber-400 p-6">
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
                      stakeService.clearAllStuckPositions();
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
                    const hasFunds = ephemeralBalance && (ephemeralBalance.sol > 0.001 || ephemeralBalance.lst > 0);

                    return (
                      <div
                        key={position.id}
                        className={`bg-white border-2 p-4 flex items-center justify-between ${
                          hasFunds ? 'border-amber-500' : 'border-stone-300'
                        }`}
                      >
                        <div className="flex items-center gap-4">
                          <div className={`w-10 h-10 border-2 flex items-center justify-center font-bold rounded-full ${
                            hasFunds ? 'bg-amber-100 border-amber-500' : 'bg-stone-100 border-stone-300'
                          }`}>
                            {position.lstToken.slice(0, 2).toUpperCase()}
                          </div>
                          <div>
                            <div className="font-semibold">
                              {position.id.startsWith('stake_') ? 'Stake' : 'Unstake'}{' '}
                              {position.solAmount?.toFixed(4)} SOL → {position.lstToken}
                            </div>
                            <div className="font-[family-name:var(--font-mono)] text-xs text-stone-500 uppercase">
                              Status: {STATUS_MESSAGES[position.status]}
                            </div>
                            {ephemeralBalance && (
                              <div className={`font-[family-name:var(--font-mono)] text-xs mt-1 ${
                                hasFunds ? 'text-amber-600 font-semibold' : 'text-stone-400'
                              }`}>
                                Ephemeral: {ephemeralBalance.sol.toFixed(4)} SOL, {ephemeralBalance.lst.toFixed(4)} {position.lstToken}
                                {hasFunds && ' - Funds found!'}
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
                            Retry
                          </button>
                        ) : ephemeralBalance ? (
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

                {txError && retryingPositionId && (
                  <div className="mt-4 bg-red-50 border-2 border-red-400 p-3 text-sm text-red-700">
                    {txError}
                  </div>
                )}
              </div>
            )}

            {activePositions.length > 0 && (
              <div className="mb-8">
                <h2 className="font-[family-name:var(--font-display)] text-xl font-bold mb-4 uppercase tracking-tight">
                  Your Staked Positions
                </h2>
                <div className="space-y-4">
                  {activePositions.map((position) => {
                    const lstConfig = LST_TOKENS[position.lstToken];
                    const balances = positionBalances[position.id];
                    const lstBalance = balances?.lstBalance || position.lstAmount;
                    const solValue = balances?.solValue || position.solAmount;
                    const apy = getApy(position.lstToken);
                    const yearlyEarnings = solValue * (apy / 100);

                    return (
                      <div
                        key={position.id}
                        className="bg-white border-2 border-green-600 p-6"
                      >
                        <div className="flex items-center justify-between">
                          <div className="flex items-center gap-4">
                            <div className="w-12 h-12 bg-green-100 border-2 border-green-600 flex items-center justify-center font-bold text-green-700 rounded-full">
                              {position.lstToken.slice(0, 2).toUpperCase()}
                            </div>
                            <div>
                              <div className="font-[family-name:var(--font-display)] font-semibold text-lg">
                                {lstBalance.toFixed(6)} {position.lstToken}
                              </div>
                              <div className="font-[family-name:var(--font-body)] text-sm text-stone-600">
                                {lstConfig.name}
                              </div>
                              <div className="font-[family-name:var(--font-mono)] text-xs text-green-600">
                                Earning {apy.toFixed(2)}% APY
                              </div>
                            </div>
                          </div>
                          <div className="flex items-center gap-6">
                            <div className="text-right">
                              <div className="font-[family-name:var(--font-display)] font-semibold">
                                {solValue.toFixed(4)} SOL
                              </div>
                              <div className="font-[family-name:var(--font-mono)] text-sm text-stone-500">
                                ${(solValue * solPrice).toFixed(2)}
                              </div>
                              <div className="font-[family-name:var(--font-mono)] text-xs text-green-600">
                                +{yearlyEarnings.toFixed(4)} SOL/yr
                              </div>
                            </div>
                            <button
                              onClick={() => {
                                setSelectedPosition(position);
                                setShowUnstakeModal(true);
                              }}
                              className="bg-[#0c0a09] text-white px-6 py-3 font-[family-name:var(--font-body)] text-sm uppercase tracking-wide hover:bg-stone-800 transition"
                            >
                              Unstake
                            </button>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            <div>
              <h2 className="font-[family-name:var(--font-display)] text-xl font-bold mb-4 uppercase tracking-tight">
                Available LSTs
              </h2>

              {isLoadingLstData ? (
                <div className="text-center py-12">
                  <div className="w-8 h-8 border-2 border-stone-900 border-t-transparent rounded-full animate-spin mx-auto mb-4"></div>
                  <p className="font-[family-name:var(--font-mono)] text-sm text-stone-500 uppercase">
                    Loading LST data...
                  </p>
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
                  {Object.values(LST_TOKENS).map((lstConfig) => {
                    const apy = getApy(lstConfig.symbol);
                    const tvl = getTvl(lstConfig.symbol);

                    return (
                      <div
                        key={lstConfig.symbol}
                        onClick={() => {
                          setSelectedToken(lstConfig.symbol);
                          setShowStakeModal(true);
                        }}
                        className="bg-white border-2 border-stone-900 p-6 hover:bg-stone-50 transition cursor-pointer group"
                      >
                        <div className="flex items-center gap-4 mb-4">
                          <div className="w-12 h-12 bg-stone-100 border-2 border-stone-900 flex items-center justify-center font-bold rounded-full group-hover:bg-stone-200 transition">
                            {lstConfig.symbol.slice(0, 2).toUpperCase()}
                          </div>
                          <div>
                            <div className="font-[family-name:var(--font-display)] font-semibold">
                              {lstConfig.symbol}
                            </div>
                            <div className="font-[family-name:var(--font-body)] text-sm text-stone-500">
                              {lstConfig.name}
                            </div>
                          </div>
                        </div>

                        <div className="font-[family-name:var(--font-body)] text-sm text-stone-600 mb-4">
                          {lstConfig.description}
                        </div>

                        <div className="flex flex-wrap gap-2 mb-4">
                          {lstConfig.features.map((feature) => (
                            <span
                              key={feature}
                              className="font-[family-name:var(--font-mono)] text-xs bg-stone-100 px-2 py-1 uppercase"
                            >
                              {feature}
                            </span>
                          ))}
                        </div>

                        <div className="flex items-center justify-between border-t-2 border-stone-200 pt-4">
                          <div>
                            <div className="font-[family-name:var(--font-mono)] text-xs text-stone-400 uppercase">
                              APY
                            </div>
                            <div className="font-[family-name:var(--font-display)] text-xl font-bold text-green-600">
                              {apy.toFixed(2)}%
                            </div>
                          </div>
                          <div className="text-right">
                            <div className="font-[family-name:var(--font-mono)] text-xs text-stone-400 uppercase">
                              TVL
                            </div>
                            <div className="font-[family-name:var(--font-mono)] text-sm">
                              {formatTvl(tvl)}
                            </div>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </>
        )}
      </main>

      {showStakeModal && selectedToken && (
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
                  <div className="flex items-center gap-4">
                    <div className="w-12 h-12 bg-stone-100 border-2 border-stone-900 flex items-center justify-center font-bold rounded-full">
                      {selectedToken.slice(0, 2).toUpperCase()}
                    </div>
                    <div>
                      <div className="font-[family-name:var(--font-display)] font-bold text-lg">
                        Stake to {selectedToken}
                      </div>
                      <div className="font-[family-name:var(--font-body)] text-sm text-stone-500">
                        {LST_TOKENS[selectedToken].name}
                      </div>
                    </div>
                  </div>
                  <button
                    onClick={() => setShowStakeModal(false)}
                    className="text-stone-400 hover:text-stone-900 text-2xl"
                  >
                    ×
                  </button>
                </div>

                <div className="bg-green-50 border-2 border-green-600 p-4 mb-6">
                  <div className="flex items-center justify-between">
                    <span className="font-[family-name:var(--font-mono)] text-xs text-stone-600 uppercase">
                      Current APY
                    </span>
                    <span className="font-[family-name:var(--font-display)] text-2xl font-bold text-green-600">
                      {getApy(selectedToken).toFixed(2)}%
                    </span>
                  </div>
                </div>

                <div className="mb-6">
                  <label className="font-[family-name:var(--font-mono)] text-xs text-stone-400 uppercase block mb-2">
                    Amount to Stake
                  </label>
                  <div className="bg-white border-2 border-stone-900 p-4">
                    <div className="flex items-center justify-between mb-2">
                      <input
                        type="text"
                        value={stakeAmount}
                        onChange={(e) => setStakeAmount(e.target.value)}
                        placeholder="0.00"
                        className="bg-transparent text-2xl font-semibold w-full outline-none"
                      />
                      <span className="text-stone-500 ml-2 font-[family-name:var(--font-mono)]">SOL</span>
                    </div>
                    <div className="flex items-center justify-between">
                      <span className="font-[family-name:var(--font-mono)] text-xs text-stone-500">
                        Available: {shieldedSolBalance.toFixed(4)} SOL
                      </span>
                      <div className="flex gap-2">
                        <button
                          onClick={() => setStakeAmount((shieldedSolBalance * 0.5).toFixed(4))}
                          className="font-[family-name:var(--font-mono)] text-xs bg-stone-200 hover:bg-stone-300 px-2 py-1 uppercase"
                        >
                          Half
                        </button>
                        <button
                          onClick={() => setStakeAmount((shieldedSolBalance * 0.95).toFixed(4))}
                          className="font-[family-name:var(--font-mono)] text-xs bg-stone-200 hover:bg-stone-300 px-2 py-1 uppercase"
                        >
                          Max
                        </button>
                      </div>
                    </div>
                  </div>
                </div>

                {parsedStakeAmount > 0 && (
                  <div className="bg-stone-100 border-2 border-stone-200 p-4 mb-6">
                    <div className="flex justify-between mb-2">
                      <span className="font-[family-name:var(--font-mono)] text-xs text-stone-500 uppercase">
                        You'll receive (est.)
                      </span>
                      <span className="font-[family-name:var(--font-display)] font-semibold">
                        ~{parsedStakeAmount.toFixed(4)} {selectedToken}
                      </span>
                    </div>
                    <div className="flex justify-between">
                      <span className="font-[family-name:var(--font-mono)] text-xs text-stone-500 uppercase">
                        Yearly earnings (est.)
                      </span>
                      <span className="font-[family-name:var(--font-mono)] text-sm text-green-600">
                        +{(parsedStakeAmount * getApy(selectedToken) / 100).toFixed(4)} SOL
                      </span>
                    </div>
                  </div>
                )}

                {isInsufficientBalance && (
                  <div className="bg-red-50 border-2 border-red-400 p-3 mb-4 text-sm text-red-700">
                    Insufficient SOL. Have {shieldedSolBalance.toFixed(4)}, need {parsedStakeAmount.toFixed(4)}
                  </div>
                )}

                {txError && (
                  <div className="bg-red-50 border-2 border-red-400 p-3 mb-4 text-sm text-red-700">
                    {txError}
                  </div>
                )}

                <button
                  onClick={handleStake}
                  disabled={isStakeDisabled}
                  className="w-full bg-[#0c0a09] hover:bg-stone-800 disabled:bg-stone-300 disabled:text-stone-500 text-white font-[family-name:var(--font-body)] py-4 transition uppercase tracking-wide"
                >
                  Stake with Privacy Cash
                </button>

                <p className="font-[family-name:var(--font-mono)] text-xs text-stone-400 text-center mt-4">
                  LST tokens will be held in your ephemeral wallet.
                  <br />
                  Unstake anytime to reshield SOL to Privacy Cash.
                </p>
              </>
            )}
          </div>
        </div>
      )}

      {showUnstakeModal && selectedPosition && (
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
                  <div className="flex items-center gap-4">
                    <div className="w-12 h-12 bg-stone-100 border-2 border-stone-900 flex items-center justify-center font-bold rounded-full">
                      {selectedPosition.lstToken.slice(0, 2).toUpperCase()}
                    </div>
                    <div>
                      <div className="font-[family-name:var(--font-display)] font-bold text-lg">
                        Unstake {selectedPosition.lstToken}
                      </div>
                      <div className="font-[family-name:var(--font-body)] text-sm text-stone-500">
                        {LST_TOKENS[selectedPosition.lstToken].name}
                      </div>
                    </div>
                  </div>
                  <button
                    onClick={() => setShowUnstakeModal(false)}
                    className="text-stone-400 hover:text-stone-900 text-2xl"
                  >
                    ×
                  </button>
                </div>

                <div className="bg-stone-100 border-2 border-stone-200 p-4 mb-6">
                  <div className="flex justify-between mb-2">
                    <span className="font-[family-name:var(--font-mono)] text-xs text-stone-500 uppercase">
                      Current Position
                    </span>
                    <span className="font-[family-name:var(--font-display)] font-semibold">
                      {(positionBalances[selectedPosition.id]?.lstBalance || selectedPosition.lstAmount).toFixed(6)} {selectedPosition.lstToken}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="font-[family-name:var(--font-mono)] text-xs text-stone-500 uppercase">
                      SOL Value
                    </span>
                    <span className="font-[family-name:var(--font-display)] font-semibold">
                      {(positionBalances[selectedPosition.id]?.solValue || selectedPosition.solAmount).toFixed(4)} SOL
                    </span>
                  </div>
                </div>

                <div className="bg-blue-50 border-2 border-blue-400 p-4 mb-6">
                  <p className="font-[family-name:var(--font-body)] text-sm text-blue-800">
                    Unstaking will swap your {selectedPosition.lstToken} back to SOL and reshield it to your Privacy Cash balance.
                  </p>
                </div>

                {txError && (
                  <div className="bg-red-50 border-2 border-red-400 p-3 mb-4 text-sm text-red-700">
                    {txError}
                  </div>
                )}

                <button
                  onClick={handleUnstake}
                  className="w-full bg-[#0c0a09] hover:bg-stone-800 text-white font-[family-name:var(--font-body)] py-4 transition uppercase tracking-wide"
                >
                  Unstake All
                </button>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
