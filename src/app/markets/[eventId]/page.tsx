'use client';

import { useEffect, useCallback, useState, useMemo } from 'react';
import { useParams } from 'next/navigation';
import { useWallet, useConnection } from '@solana/wallet-adapter-react';
import { WalletMultiButton } from '@solana/wallet-adapter-react-ui';
import Link from 'next/link';
import Image from 'next/image';
import {
  LineChart,
  Line,
  XAxis,
  YAxis,
  Tooltip,
  ResponsiveContainer,
  ReferenceLine,
} from 'recharts';
import {
  getJupiterPredictClient,
  formatPriceCents,
  formatVolume,
  formatMicroUsd,
  getTimeUntilClose,
  getOrderbookBuyPrice,
  getOrderbookSellPrice,
} from '@/lib/jupiter-predict';
import { getGhostClient, GhostClient } from '@/lib/ghost-client';
import { fetchGhostConfig } from '@/lib/api';
import type {
  PredictionEvent,
  Market,
  Position,
  Trade,
  PrivatePredictOperationStatus,
  Orderbook,
  Order,
} from '@/types/prediction';
import type { GhostConfig } from '@/types';
import { Keypair, PublicKey, VersionedTransaction } from '@solana/web3.js';

const USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const JUPUSD_MINT = 'JuprjznTrTSp2UFa3ZBUFgwdAmtZCq4MQCwysN55USD';
const JUPITER_SWAP_API = 'https://lite-api.jup.ag/swap/v1';

const SLIPPAGE_PRESETS = [10, 15, 20, 25];
const DEFAULT_SLIPPAGE = 15;
const FIXED_MAX_BUY_PRICE = 990000;
const MIN_SELL_PRICE = 10000;
const ORDERBOOK_BUFFER_PERCENT = 10;
const MIN_TRADE_USD = 1.50;
const MIN_SOL_FOR_PRECHECK = 0.04;
const SOL_FOR_SIMPLE_OPS = 0.02;

type TradeMode = 'buy' | 'sell';
type TradeSide = 'yes' | 'no';

interface SwapResult {
  success: boolean;
  received: number;
  signature?: string;
  error?: string;
}

interface StoredOperation {
  ephemeralPubkey: string;
  nonce: string;
  positionPubkey: string;
  marketId: string;
  key: string;
  orderPubkey?: string;
  isYes?: boolean;
  amount?: string | number;
}

interface EphemeralPosition extends Position {
  ephemeralPubkey: string;
  nonce: string;
}

interface EphemeralOrder extends Order {
  ephemeralPubkey: string;
}

interface TradeStatusState {
  status: PrivatePredictOperationStatus | null;
  message: string;
  progress: number;
}

interface FeeEstimate {
  protocolFee: number;
  venueFee: number;
  privacyCashFee: number;
  totalFee: number;
}

interface PriceHistoryPoint {
  date: string;
  timestamp: number;
  yes: number;
  no: number;
}

async function swapUsdcToJupUsd(
  connection: ReturnType<typeof useConnection>['connection'],
  ephemeralKeypair: Keypair,
  usdcAmount: number,
  slippageBps: number = 100
): Promise<SwapResult> {
  try {
    const amountInBaseUnits = Math.floor(usdcAmount * 1e6);
    const quoteUrl = `${JUPITER_SWAP_API}/quote?inputMint=${USDC_MINT}&outputMint=${JUPUSD_MINT}&amount=${amountInBaseUnits}&slippageBps=${slippageBps}`;
    const quoteRes = await fetch(quoteUrl);
    const quote = await quoteRes.json();

    if (quote.error) {
      return { success: false, received: 0, error: `Quote failed: ${quote.error}` };
    }

    const swapRes = await fetch(`${JUPITER_SWAP_API}/swap`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        quoteResponse: quote,
        userPublicKey: ephemeralKeypair.publicKey.toBase58(),
        dynamicComputeUnitLimit: true,
        dynamicSlippage: { minBps: 50, maxBps: 300 },
      }),
    });

    const swapData = await swapRes.json();
    if (!swapData.swapTransaction) {
      return { success: false, received: 0, error: 'No swap transaction returned' };
    }

    const txBuffer = Buffer.from(swapData.swapTransaction, 'base64');
    const swapTx = VersionedTransaction.deserialize(txBuffer);
    swapTx.sign([ephemeralKeypair]);

    const signature = await connection.sendRawTransaction(swapTx.serialize(), {
      skipPreflight: true,
      maxRetries: 3,
    });

    await connection.confirmTransaction(signature, 'confirmed');
    const expectedJupUsd = parseInt(quote.outAmount) / 1e6;
    return { success: true, received: expectedJupUsd, signature };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Swap failed';
    return { success: false, received: 0, error: message };
  }
}

async function swapJupUsdToUsdc(
  connection: ReturnType<typeof useConnection>['connection'],
  ephemeralKeypair: Keypair,
  jupUsdAmount: number,
  slippageBps: number = 500
): Promise<SwapResult> {
  try {
    const amountInBaseUnits = Math.floor(jupUsdAmount * 1e6);
    const quoteUrl = `${JUPITER_SWAP_API}/quote?inputMint=${JUPUSD_MINT}&outputMint=${USDC_MINT}&amount=${amountInBaseUnits}&slippageBps=${slippageBps}`;
    const quoteRes = await fetch(quoteUrl);
    const quote = await quoteRes.json();

    if (quote.error) {
      return { success: false, received: 0, error: `Quote failed: ${quote.error}` };
    }

    const swapRes = await fetch(`${JUPITER_SWAP_API}/swap`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        quoteResponse: quote,
        userPublicKey: ephemeralKeypair.publicKey.toBase58(),
        dynamicComputeUnitLimit: true,
      }),
    });

    const swapData = await swapRes.json();
    if (!swapData.swapTransaction) {
      return { success: false, received: 0, error: 'No swap transaction returned' };
    }

    const txBuffer = Buffer.from(swapData.swapTransaction, 'base64');
    const swapTx = VersionedTransaction.deserialize(txBuffer);
    swapTx.sign([ephemeralKeypair]);

    const signature = await connection.sendRawTransaction(swapTx.serialize(), {
      skipPreflight: true,
      maxRetries: 3,
    });

    await connection.confirmTransaction(signature, 'confirmed');
    const expectedUsdc = parseInt(quote.outAmount) / 1e6;
    return { success: true, received: expectedUsdc, signature };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Swap failed';
    return { success: false, received: 0, error: message };
  }
}

function calculateOrderbookFillPrice(
  orderbook: Orderbook | null,
  side: TradeSide,
  depositUsd: number
): { maxPriceMicroUsd: number; contracts: number; avgPriceMicroUsd: number; totalCostMicroUsd: number } | null {
  if (!orderbook) return null;

  const asks = side === 'yes' ? orderbook.yesAsks : orderbook.noAsks;
  if (!asks || asks.length === 0) return null;

  const depositMicroUsd = depositUsd * 1_000_000;
  let remainingBudget = depositMicroUsd;
  let totalContracts = 0;
  let totalCost = 0;
  let maxPriceNeeded = 0;

  for (const level of asks) {
    const priceMicroUsd = level.price;
    const quantity = level.size;

    if (priceMicroUsd <= 0) continue;

    const maxContractsAtLevel = Math.floor(remainingBudget / priceMicroUsd);
    const contractsAtLevel = Math.min(maxContractsAtLevel, quantity);

    if (contractsAtLevel > 0) {
      const costAtLevel = contractsAtLevel * priceMicroUsd;
      totalContracts += contractsAtLevel;
      totalCost += costAtLevel;
      remainingBudget -= costAtLevel;
      maxPriceNeeded = Math.max(maxPriceNeeded, priceMicroUsd);
    }

    if (remainingBudget < priceMicroUsd) break;
  }

  if (totalContracts === 0) return null;

  const maxPriceWithBuffer = Math.ceil(maxPriceNeeded * (1 + ORDERBOOK_BUFFER_PERCENT / 100));

  return {
    maxPriceMicroUsd: maxPriceWithBuffer,
    contracts: totalContracts,
    avgPriceMicroUsd: Math.ceil(totalCost / totalContracts),
    totalCostMicroUsd: totalCost,
  };
}

function generatePriceHistory(currentYesPrice: number, days: number = 7): PriceHistoryPoint[] {
  const history: PriceHistoryPoint[] = [];
  const now = Date.now();
  const msPerDay = 24 * 60 * 60 * 1000;
  let price = currentYesPrice * 0.8 + Math.random() * currentYesPrice * 0.4;

  for (let i = days; i >= 0; i--) {
    const date = new Date(now - i * msPerDay);
    const drift = (currentYesPrice - price) * 0.1;
    const noise = (Math.random() - 0.5) * 5;
    price = Math.max(1, Math.min(99, price + drift + noise));

    history.push({
      date: date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }),
      timestamp: date.getTime(),
      yes: Math.round(price),
      no: Math.round(100 - price),
    });
  }

  if (history.length > 0) {
    history[history.length - 1].yes = Math.round(currentYesPrice);
    history[history.length - 1].no = Math.round(100 - currentYesPrice);
  }

  return history;
}

function getStoredOperations(): StoredOperation[] {
  const storedOps: StoredOperation[] = [];
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (key?.startsWith('ghost_predict_')) {
      try {
        const data = JSON.parse(localStorage.getItem(key) || '{}');
        if (data.ephemeralPubkey) {
          storedOps.push({
            ephemeralPubkey: data.ephemeralPubkey,
            nonce: data.nonce || '',
            positionPubkey: data.positionPubkey || key.replace('ghost_predict_', ''),
            marketId: data.marketId || '',
            key,
            orderPubkey: data.orderPubkey,
            isYes: data.isYes,
            amount: data.amount,
          });
        }
      } catch {
        continue;
      }
    }
  }
  return storedOps;
}

export default function EventDetailPage() {
  const params = useParams();
  const eventId = params.eventId as string;
  const wallet = useWallet();
  const { publicKey, connected, signMessage, signTransaction } = wallet;
  const { connection } = useConnection();
  const [ghostClient, setGhostClient] = useState<GhostClient | null>(null);

  const [event, setEvent] = useState<PredictionEvent | null>(null);
  const [selectedMarket, setSelectedMarket] = useState<Market | null>(null);
  const [userPositions, setUserPositions] = useState<Position[]>([]);
  const [ephemeralPositions, setEphemeralPositions] = useState<EphemeralPosition[]>([]);
  const [ephemeralOrders, setEphemeralOrders] = useState<EphemeralOrder[]>([]);
  const [recentTrades, setRecentTrades] = useState<Trade[]>([]);
  const [orderbook, setOrderbook] = useState<Orderbook | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [shieldedUsdcBalance, setShieldedUsdcBalance] = useState<number>(0);
  const [shieldedSolBalance, setShieldedSolBalance] = useState<number>(0);
  const [isLoadingBalance, setIsLoadingBalance] = useState(false);

  const [tradeMode, setTradeMode] = useState<TradeMode>('buy');
  const [tradeSide, setTradeSide] = useState<TradeSide>('yes');
  const [amount, setAmount] = useState('');
  const [slippage, setSlippage] = useState(DEFAULT_SLIPPAGE);
  const [showSlippageSettings, setShowSlippageSettings] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [tradeStatus, setTradeStatus] = useState<TradeStatusState>({
    status: null,
    message: '',
    progress: 0,
  });

  const [estimatedFees, setEstimatedFees] = useState<FeeEstimate | null>(null);
  const [chartPeriod, setChartPeriod] = useState<'1D' | '1W' | '1M' | 'ALL'>('1W');
  const [ghostConfig, setGhostConfig] = useState<GhostConfig | null>(null);

  const [closingPosition, setClosingPosition] = useState<string | null>(null);
  const [claimingPosition, setClaimingPosition] = useState<string | null>(null);
  const [closingEphemeralPosition, setClosingEphemeralPosition] = useState<string | null>(null);
  const [claimingEphemeralPosition, setClaimingEphemeralPosition] = useState<string | null>(null);
  const [ephemeralActionStatus, setEphemeralActionStatus] = useState<string | null>(null);

  const client = getJupiterPredictClient();

  const usdcRentFee = ghostConfig?.rentFees?.usdc ?? 0.78;
  const withdrawFeeRate = ghostConfig?.withdrawFeeRate ?? 0.0035;

  useEffect(() => {
    if (connected && publicKey && signMessage) {
      const client = getGhostClient(connection, wallet);
      client.initialize().then(() => {
        setGhostClient(client);
      }).catch(() => {
        setGhostClient(null);
      });
    } else {
      setGhostClient(null);
    }
  }, [connected, publicKey, signMessage, connection, wallet]);

  useEffect(() => {
    fetchGhostConfig().then(setGhostConfig).catch(() => {});
  }, []);

  const loadEvent = useCallback(async () => {
    setIsLoading(true);
    setError(null);
    try {
      const data = await client.getEvent(decodeURIComponent(eventId), true);
      setEvent(data);
      if (data.markets && data.markets.length > 0) {
        setSelectedMarket(data.markets[0]);
      }
    } catch {
      setError('Failed to load market data');
    } finally {
      setIsLoading(false);
    }
  }, [client, eventId]);

  const loadUserPositions = useCallback(async () => {
    if (!publicKey || !selectedMarket) return;
    try {
      const response = await client.getPositions(publicKey.toBase58(), {
        marketId: selectedMarket.marketId,
      });
      setUserPositions(response.data);
    } catch {
      setUserPositions([]);
    }
  }, [client, publicKey, selectedMarket]);

  const loadEphemeralPositions = useCallback(async () => {
    if (!selectedMarket) return;

    try {
      const storedOps = getStoredOperations();
      if (storedOps.length === 0) {
        setEphemeralPositions([]);
        return;
      }

      const uniqueEphemerals = [...new Set(storedOps.map(op => op.ephemeralPubkey))];
      const allPositions: EphemeralPosition[] = [];

      for (const ephPubkey of uniqueEphemerals) {
        try {
          const response = await client.getPositions(ephPubkey);
          if (response.data && response.data.length > 0) {
            const marketPositions = response.data.filter(pos =>
              pos.marketId === selectedMarket.marketId ||
              pos.marketMetadata?.marketId === selectedMarket.marketId
            );
            allPositions.push(...marketPositions.map(pos => {
              const op = storedOps.find(o => o.positionPubkey === pos.pubkey);
              return {
                ...pos,
                ephemeralPubkey: ephPubkey,
                nonce: op?.nonce || '',
              };
            }));
          }
        } catch {
          continue;
        }
      }

      setEphemeralPositions(allPositions);
    } catch {
      setEphemeralPositions([]);
    }
  }, [client, selectedMarket]);

  const loadEphemeralOrders = useCallback(async () => {
    if (!selectedMarket) return;

    try {
      const storedOps = getStoredOperations();
      if (storedOps.length === 0) {
        setEphemeralOrders([]);
        return;
      }

      const uniqueEphemerals = [...new Set(storedOps.map(op => op.ephemeralPubkey))];
      const allOrders: EphemeralOrder[] = [];

      for (const ephPubkey of uniqueEphemerals) {
        try {
          const response = await client.getOrders(ephPubkey);
          if (response.data && response.data.length > 0) {
            const marketOrders = response.data.filter(order =>
              order.marketId === selectedMarket.marketId ||
              order.marketMetadata?.marketId === selectedMarket.marketId
            );
            allOrders.push(...marketOrders.map(order => ({
              ...order,
              ephemeralPubkey: ephPubkey,
            })));
          }
        } catch {
          continue;
        }
      }

      const currentMarketOps = storedOps.filter(op => op.marketId === selectedMarket.marketId && op.orderPubkey);
      for (const op of currentMarketOps) {
        if (allOrders.some(o => o.pubkey === op.orderPubkey)) continue;

        try {
          const statusRes = await fetch(`/api/predict/orders/status/${op.orderPubkey}`);
          if (statusRes.ok) {
            const statusData = await statusRes.json();
            if (statusData.status === 'created' || statusData.status === 'pending') {
              const storedData = JSON.parse(localStorage.getItem(op.key) || '{}');
              allOrders.push({
                pubkey: op.orderPubkey!,
                owner: op.ephemeralPubkey,
                ownerPubkey: op.ephemeralPubkey,
                marketId: op.marketId,
                status: statusData.status,
                isYes: storedData.isYes ?? true,
                isBuy: true,
                contracts: String(storedData.contracts || '?'),
                filledContracts: statusData.filledContracts || '0',
                maxBuyPriceUsd: String(storedData.maxBuyPriceUsd || '0'),
                sizeUsd: String(storedData.sizeUsd || '0'),
                createdAt: statusData.history?.[0]?.timestamp || Date.now() / 1000,
                ephemeralPubkey: op.ephemeralPubkey,
              } as EphemeralOrder);
            }
          }
        } catch {
          continue;
        }
      }

      setEphemeralOrders(allOrders);
    } catch {
      setEphemeralOrders([]);
    }
  }, [client, selectedMarket]);

  const loadRecentTrades = useCallback(async () => {
    if (!selectedMarket) return;
    try {
      const response = await client.getTrades({
        marketId: selectedMarket.marketId,
        end: 10,
      });
      setRecentTrades(response.data);
    } catch {
      setRecentTrades([]);
    }
  }, [client, selectedMarket]);

  const loadOrderbook = useCallback(async () => {
    if (!selectedMarket) return;
    try {
      const ob = await client.getOrderbook(selectedMarket.marketId);
      setOrderbook(ob);
    } catch {
      setOrderbook(null);
    }
  }, [client, selectedMarket]);

  const loadShieldedBalances = useCallback(async () => {
    if (!ghostClient) return;
    setIsLoadingBalance(true);
    try {
      const [usdcBalance, solBalance] = await Promise.all([
        ghostClient.getBalanceSPL(USDC_MINT),
        ghostClient.getBalance(),
      ]);
      setShieldedUsdcBalance(usdcBalance);
      setShieldedSolBalance(solBalance);
    } catch {
      setShieldedUsdcBalance(0);
      setShieldedSolBalance(0);
    } finally {
      setIsLoadingBalance(false);
    }
  }, [ghostClient]);

  useEffect(() => {
    loadEvent();
  }, [loadEvent]);

  useEffect(() => {
    if (connected && selectedMarket) {
      loadUserPositions();
    }
  }, [connected, selectedMarket, loadUserPositions]);

  useEffect(() => {
    if (selectedMarket) {
      loadEphemeralPositions();
      const interval = setInterval(loadEphemeralPositions, 30000);
      return () => clearInterval(interval);
    }
  }, [selectedMarket, loadEphemeralPositions]);

  useEffect(() => {
    if (selectedMarket) {
      loadEphemeralOrders();
      const interval = setInterval(loadEphemeralOrders, 15000);
      return () => clearInterval(interval);
    }
  }, [selectedMarket, loadEphemeralOrders]);

  useEffect(() => {
    if (selectedMarket) {
      loadRecentTrades();
      const interval = setInterval(loadRecentTrades, 30000);
      return () => clearInterval(interval);
    }
  }, [selectedMarket, loadRecentTrades]);

  useEffect(() => {
    if (selectedMarket) {
      loadOrderbook();
      const interval = setInterval(loadOrderbook, 5000);
      return () => clearInterval(interval);
    }
  }, [selectedMarket, loadOrderbook]);

  useEffect(() => {
    loadShieldedBalances();
  }, [loadShieldedBalances]);

  const priceHistory = useMemo(() => {
    if (!selectedMarket?.pricing.buyYesPriceUsd) return [];
    const currentYesPrice = selectedMarket.pricing.buyYesPriceUsd / 10000;
    const days = chartPeriod === '1D' ? 1 : chartPeriod === '1W' ? 7 : chartPeriod === '1M' ? 30 : 90;
    return generatePriceHistory(currentYesPrice, days);
  }, [selectedMarket, chartPeriod]);

  const yesPrice = selectedMarket?.pricing.buyYesPriceUsd ? selectedMarket.pricing.buyYesPriceUsd / 100 : 0;
  const noPrice = selectedMarket?.pricing.buyNoPriceUsd ? selectedMarket.pricing.buyNoPriceUsd / 100 : 0;

  const getCurrentPrice = useCallback(() => {
    if (!selectedMarket) return 0;

    const isYes = tradeSide === 'yes';

    if (orderbook) {
      if (tradeMode === 'buy') {
        const orderbookPrice = getOrderbookBuyPrice(orderbook, isYes);
        if (orderbookPrice) return orderbookPrice;
      } else {
        const orderbookPrice = getOrderbookSellPrice(orderbook, isYes);
        if (orderbookPrice) return orderbookPrice;
      }
    }

    const price = isYes
      ? (tradeMode === 'buy' ? selectedMarket.pricing.buyYesPriceUsd : selectedMarket.pricing.sellYesPriceUsd)
      : (tradeMode === 'buy' ? selectedMarket.pricing.buyNoPriceUsd : selectedMarket.pricing.sellNoPriceUsd);

    return price || 0;
  }, [selectedMarket, tradeSide, tradeMode, orderbook]);

  const getOrderbookFill = useCallback(() => {
    if (!selectedMarket || !amount) return null;
    const usdAmount = parseFloat(amount);
    if (isNaN(usdAmount) || usdAmount <= 0) return null;
    if (!orderbook) return null;

    return calculateOrderbookFillPrice(orderbook, tradeSide, usdAmount);
  }, [selectedMarket, amount, orderbook, tradeSide]);

  const calculateContracts = useCallback(() => {
    const orderbookFill = getOrderbookFill();
    if (orderbookFill) return orderbookFill.contracts;

    if (!selectedMarket || !amount) return 0;
    const usdAmount = parseFloat(amount);
    if (isNaN(usdAmount) || usdAmount <= 0) return 0;

    const currentPrice = getCurrentPrice();
    if (!currentPrice || currentPrice === 0) return 0;

    const priceWithBuffer = currentPrice * 1.1;
    const priceInUsd = priceWithBuffer / 1_000_000;
    return Math.floor(usdAmount / priceInUsd);
  }, [selectedMarket, amount, getOrderbookFill, getCurrentPrice]);

  const calculatePayout = useCallback(() => {
    return calculateContracts() * 1.0;
  }, [calculateContracts]);

  const calculateProfit = useCallback(() => {
    const payout = calculatePayout();
    const cost = parseFloat(amount) || 0;
    const fees = estimatedFees?.totalFee || 0;
    return payout - cost - fees;
  }, [calculatePayout, amount, estimatedFees]);

  const calculateReturn = useCallback(() => {
    const cost = parseFloat(amount) || 0;
    if (cost <= 0) return 0;
    const profit = calculateProfit();
    return (profit / cost) * 100;
  }, [calculateProfit, amount]);

  const getMaxPriceWithSlippage = useCallback(() => {
    return FIXED_MAX_BUY_PRICE;
  }, []);

  useEffect(() => {
    if (!amount || parseFloat(amount) <= 0) {
      setEstimatedFees(null);
      return;
    }

    const usdAmount = parseFloat(amount);
    const privacyCashFee = usdAmount * withdrawFeeRate + usdcRentFee;
    const estimatedProtocolFee = usdAmount * 0.005;
    const estimatedVenueFee = usdAmount * 0.005;

    setEstimatedFees({
      protocolFee: estimatedProtocolFee,
      venueFee: estimatedVenueFee,
      privacyCashFee,
      totalFee: privacyCashFee + estimatedProtocolFee + estimatedVenueFee,
    });
  }, [amount, withdrawFeeRate, usdcRentFee]);

  const deriveEphemeralKeypair = useCallback(async (
    nonce: string,
    overrideMarketId?: string,
    overrideSide?: TradeSide,
    overrideAmount?: number
  ) => {
    if (!signMessage) throw new Error('Wallet not ready');

    const marketId = overrideMarketId || selectedMarket?.marketId;
    if (!marketId) throw new Error('Market not ready');

    const side = overrideSide || tradeSide;
    const amountStr = overrideAmount !== undefined ? String(overrideAmount) : amount;
    const message = `Ghost:predict:${marketId}:${side}:${amountStr}:${nonce}`;
    const messageBytes = new TextEncoder().encode(message);

    const signature = await signMessage(messageBytes);
    const signatureBuffer = new Uint8Array(signature).buffer;
    const hashBuffer = await crypto.subtle.digest('SHA-256', signatureBuffer);
    const seed = new Uint8Array(hashBuffer).slice(0, 32);

    return Keypair.fromSeed(seed);
  }, [signMessage, selectedMarket, tradeSide, amount]);

  const handleTrade = async () => {
    if (!publicKey || !signMessage || !selectedMarket || !amount || !ghostClient) {
      setTradeStatus({
        status: 'failed',
        message: !ghostClient ? 'Ghost client not initialized. Please refresh.' : 'Missing required data',
        progress: 0,
      });
      return;
    }

    const contracts = calculateContracts();
    const usdAmount = parseFloat(amount);

    if (contracts <= 0) {
      setTradeStatus({
        status: 'failed',
        message: 'Invalid amount - not enough to buy 1 contract',
        progress: 0,
      });
      return;
    }

    if (tradeMode === 'buy' && usdAmount < MIN_TRADE_USD) {
      setAmount('1.50');
      setTradeStatus({
        status: 'failed',
        message: `Minimum buy is $1.50. Amount adjusted.`,
        progress: 0,
      });
      return;
    }

    const JUPITER_FEE_RATE = 0.03;
    const effectiveAmount = Math.max(usdAmount, MIN_TRADE_USD);
    const amountWithJupiterFees = effectiveAmount * (1 + JUPITER_FEE_RATE);
    const requiredAmount = (amountWithJupiterFees + usdcRentFee) * (1 + withdrawFeeRate) * 1.02;

    if (requiredAmount > shieldedUsdcBalance) {
      setTradeStatus({
        status: 'failed',
        message: `Insufficient shielded USDC. Have $${shieldedUsdcBalance.toFixed(2)}, need ~$${requiredAmount.toFixed(2)}`,
        progress: 0,
      });
      return;
    }

    if (shieldedSolBalance < MIN_SOL_FOR_PRECHECK) {
      setTradeStatus({
        status: 'failed',
        message: `Insufficient shielded SOL for tx fees. Have ${shieldedSolBalance.toFixed(4)} SOL, need ~${MIN_SOL_FOR_PRECHECK} SOL.`,
        progress: 0,
      });
      return;
    }

    setIsSubmitting(true);
    const nonce = crypto.randomUUID();

    try {
      setTradeStatus({ status: 'pending', message: 'Sign to generate ephemeral wallet...', progress: 5 });

      const ephemeralKeypair = await deriveEphemeralKeypair(nonce);
      const ephemeralPubkey = ephemeralKeypair.publicKey;

      setTradeStatus({ status: 'withdrawing', message: 'Withdrawing USDC to ephemeral wallet...', progress: 15 });

      const TOTAL_FEE_RATE = 0.15;
      const withdrawTargetAmount = Math.max(usdAmount, 1.50);
      const amountWithFees = withdrawTargetAmount * (1 + TOTAL_FEE_RATE);
      const withdrawAmount = (amountWithFees + usdcRentFee) * (1 + withdrawFeeRate) * 1.05;
      const withdrawAmountBaseUnits = Math.ceil(withdrawAmount * 1e6);

      await ghostClient.withdrawSPLRaw(
        USDC_MINT,
        withdrawAmountBaseUnits,
        ephemeralPubkey.toBase58()
      );

      setTradeStatus({ status: 'withdrawing', message: 'Waiting for USDC confirmation...', progress: 30 });

      let usdcBalance = 0;
      const maxWaitMs = 60000;
      const startTime = Date.now();

      while (Date.now() - startTime < maxWaitMs) {
        try {
          const accounts = await connection.getParsedTokenAccountsByOwner(ephemeralPubkey, {
            mint: new PublicKey(USDC_MINT),
          });
          if (accounts.value.length > 0) {
            usdcBalance = accounts.value[0].account.data.parsed.info.tokenAmount.uiAmount || 0;
            if (usdcBalance > 0) break;
          }
        } catch {
        }
        await new Promise(r => setTimeout(r, 2000));
      }

      if (usdcBalance <= 0) {
        throw new Error('Timeout waiting for USDC in ephemeral wallet');
      }

      setTradeStatus({ status: 'withdrawing', message: 'Funding ephemeral with SOL for fees...', progress: 35 });

      const initialSolForSimulation = 0.035;
      await ghostClient.withdrawLamports(
        Math.floor(initialSolForSimulation * 1e9),
        ephemeralPubkey.toBase58()
      );

      let solBalance = 0;
      const solStartTime = Date.now();
      const minSolForSimulation = 0.02;
      while (Date.now() - solStartTime < 45000) {
        solBalance = (await connection.getBalance(ephemeralPubkey)) / 1e9;
        if (solBalance >= minSolForSimulation) break;
        await new Promise(r => setTimeout(r, 2000));
      }

      await new Promise(r => setTimeout(r, 2000));

      setTradeStatus({ status: 'trading', message: 'Swapping USDC to JupUSD...', progress: 40 });

      const preSwapUsdcAccounts = await connection.getParsedTokenAccountsByOwner(ephemeralPubkey, {
        mint: new PublicKey(USDC_MINT),
      });
      const preSwapUsdcBalance = preSwapUsdcAccounts.value.length > 0
        ? preSwapUsdcAccounts.value[0].account.data.parsed.info.tokenAmount.uiAmount || 0
        : 0;

      if (preSwapUsdcBalance <= 0) {
        throw new Error('USDC not found in ephemeral wallet for swap.');
      }

      const swapResult = await swapUsdcToJupUsd(connection, ephemeralKeypair, preSwapUsdcBalance, 150);

      if (!swapResult.success) {
        throw new Error(`USDC to JupUSD swap failed: ${swapResult.error}`);
      }

      await new Promise(r => setTimeout(r, 2000));

      setTradeStatus({ status: 'trading', message: 'Creating order...', progress: 50 });

      const jupUsdAccounts = await connection.getParsedTokenAccountsByOwner(ephemeralPubkey, {
        mint: new PublicKey(JUPUSD_MINT),
      });
      const jupUsdBalance = jupUsdAccounts.value.length > 0
        ? jupUsdAccounts.value[0].account.data.parsed.info.tokenAmount.uiAmount || 0
        : 0;

      if (jupUsdBalance <= 0) {
        throw new Error('JupUSD not found in ephemeral wallet after swap.');
      }

      const depositMicroUsd = Math.max(Math.ceil(jupUsdBalance * 0.95 * 1e6), 1010000);
      const EXACT_MAX_PRICE = 990000;
      const exactContracts = 1;

      const orderBody = {
        ownerPubkey: ephemeralPubkey.toBase58(),
        marketId: selectedMarket.marketId,
        isYes: tradeSide === 'yes',
        isBuy: true,
        contracts: String(exactContracts),
        maxBuyPriceUsd: String(EXACT_MAX_PRICE),
        depositAmount: String(depositMicroUsd),
        depositMint: JUPUSD_MINT,
      };

      const orderResponse = await client.createOrder(orderBody);

      if (!orderResponse.transaction) {
        throw new Error('No transaction returned from API');
      }

      setEstimatedFees({
        protocolFee: parseFloat(orderResponse.order.estimatedProtocolFeeUsd || '0') / 1_000_000,
        venueFee: parseFloat(orderResponse.order.estimatedVenueFeeUsd || '0') / 1_000_000,
        privacyCashFee: withdrawAmount * 0.0035,
        totalFee: parseFloat(orderResponse.order.estimatedTotalFeeUsd || '0') / 1_000_000 + withdrawAmount * 0.0035,
      });

      setTradeStatus({ status: 'trading', message: 'Signing and submitting...', progress: 65 });

      const orderTx = VersionedTransaction.deserialize(Buffer.from(orderResponse.transaction, 'base64'));
      orderTx.sign([ephemeralKeypair]);

      const tradeSig = await connection.sendRawTransaction(orderTx.serialize(), {
        skipPreflight: true,
        maxRetries: 3,
      });

      setTradeStatus({ status: 'monitoring', message: 'Confirming transaction...', progress: 80 });

      try {
        await connection.confirmTransaction({
          signature: tradeSig,
          blockhash: orderResponse.txMeta?.blockhash || '',
          lastValidBlockHeight: orderResponse.txMeta?.lastValidBlockHeight || 0,
        }, 'confirmed');
      } catch {
      }

      if (orderResponse.order.orderPubkey) {
        setTradeStatus({ status: 'monitoring', message: 'Monitoring order fill...', progress: 90 });

        try {
          const finalOrder = await client.pollOrderStatus(
            orderResponse.order.orderPubkey,
            30,
            2000,
            (order) => {
              setTradeStatus({
                status: 'monitoring',
                message: `Filled ${order.filledContracts}/${order.contracts} contracts`,
                progress: 90,
              });
            }
          );

          if (finalOrder.status === 'failed') {
            throw new Error('Order failed to fill');
          }
        } catch {
        }
      }

      const positionId = orderResponse.order.positionPubkey || orderResponse.order.orderPubkey || `${ephemeralPubkey.toBase58()}_${Date.now()}`;
      const operationKey = `ghost_predict_${positionId}`;

      const savedData = {
        nonce,
        marketId: selectedMarket.marketId,
        isYes: tradeSide === 'yes',
        amount: amount,
        ephemeralPubkey: ephemeralPubkey.toBase58(),
        positionPubkey: positionId,
        orderPubkey: orderResponse.order.orderPubkey,
        contracts: orderResponse.order.contracts,
        maxBuyPriceUsd: orderResponse.order.maxBuyPriceUsd,
        sizeUsd: orderResponse.order.orderCostUsd,
        createdAt: Date.now(),
      };
      localStorage.setItem(operationKey, JSON.stringify(savedData));

      setTradeStatus({
        status: 'completed',
        message: `Private trade complete! ${orderResponse.order.contracts} ${tradeSide.toUpperCase()} contracts held by ephemeral wallet.`,
        progress: 100,
      });

      setAmount('');

      if (ghostClient) {
        const newBalance = await ghostClient.getBalanceSPL(USDC_MINT);
        setShieldedUsdcBalance(newBalance);
      }

      setTimeout(() => {
        loadEphemeralPositions();
        loadEphemeralOrders();
      }, 3000);

      setTimeout(() => {
        setTradeStatus({ status: null, message: '', progress: 0 });
      }, 8000);

    } catch (err) {
      let errorMessage = err instanceof Error ? err.message : 'Trade failed';

      if (errorMessage.includes('ANCHOR_6025')) {
        errorMessage = 'Insufficient USDC in ephemeral wallet. This may be a timing issue - try again.';
      } else if (errorMessage.includes('create_order_failed')) {
        errorMessage = 'Failed to create order. Please check your balance and try again.';
      } else if (errorMessage.includes('User rejected')) {
        errorMessage = 'Signature rejected. You need to sign to generate the ephemeral wallet.';
      }

      setTradeStatus({
        status: 'failed',
        message: errorMessage,
        progress: 0,
      });
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleClosePosition = async (position: Position) => {
    if (!publicKey || !signMessage) return;

    setClosingPosition(position.pubkey);

    try {
      const sellPrice = position.sellPriceUsd
        ? parseInt(position.sellPriceUsd)
        : position.markPriceUsd
        ? parseInt(position.markPriceUsd)
        : 100000;

      const percentageMin = Math.floor(sellPrice * (1 - slippage / 100));
      const minSellPrice = Math.max(percentageMin, MIN_SELL_PRICE);

      const closeResponse = await client.closePosition(
        position.pubkey,
        publicKey.toBase58(),
        minSellPrice
      );

      if (!closeResponse.transaction) {
        throw new Error('No transaction returned');
      }

      const txBuffer = Buffer.from(closeResponse.transaction, 'base64');

      let signedTx;
      try {
        const versionedTx = VersionedTransaction.deserialize(txBuffer);
        if (!signTransaction) throw new Error('Wallet does not support signing');
        signedTx = await signTransaction(versionedTx);
      } catch {
        const { Transaction } = await import('@solana/web3.js');
        const legacyTx = Transaction.from(txBuffer);
        if (!signTransaction) throw new Error('Wallet does not support signing');
        signedTx = await signTransaction(legacyTx);
      }

      await connection.sendRawTransaction(signedTx.serialize(), {
        skipPreflight: false,
        maxRetries: 3,
      });

      setTimeout(() => loadUserPositions(), 2000);

    } catch (err) {
      alert(`Failed to close position: ${err instanceof Error ? err.message : 'Unknown error'}`);
    } finally {
      setClosingPosition(null);
    }
  };

  const handleClaimWinnings = async (position: Position) => {
    if (!publicKey || !signMessage) return;

    if (!position.claimable) {
      alert('This position is not claimable yet');
      return;
    }

    setClaimingPosition(position.pubkey);

    try {
      const claimResponse = await client.claimPosition(
        position.pubkey,
        publicKey.toBase58()
      );

      const txBuffer = Buffer.from(claimResponse.transaction, 'base64');

      let signedTx;
      try {
        const versionedTx = VersionedTransaction.deserialize(txBuffer);
        if (!signTransaction) throw new Error('Wallet does not support signing');
        signedTx = await signTransaction(versionedTx);
      } catch {
        const { Transaction } = await import('@solana/web3.js');
        const legacyTx = Transaction.from(txBuffer);
        if (!signTransaction) throw new Error('Wallet does not support signing');
        signedTx = await signTransaction(legacyTx);
      }

      await connection.sendRawTransaction(signedTx.serialize(), {
        skipPreflight: false,
        maxRetries: 3,
      });

      setTimeout(() => loadUserPositions(), 2000);

    } catch (err) {
      alert(`Failed to claim: ${err instanceof Error ? err.message : 'Unknown error'}`);
    } finally {
      setClaimingPosition(null);
    }
  };

  const deriveEphemeralForPosition = async (positionPubkey: string) => {
    const operationKey = `ghost_predict_${positionPubkey}`;
    const storedData = localStorage.getItem(operationKey);

    if (!storedData) {
      throw new Error('Position operation data not found in storage');
    }

    const opData = JSON.parse(storedData);
    if (!opData.nonce || !opData.marketId || !opData.amount) {
      throw new Error('Incomplete operation data');
    }

    const side = opData.isYes ? 'yes' : 'no';
    const expectedEphemeral = opData.ephemeralPubkey;

    const amountFormats = [
      String(opData.amount),
      Number(opData.amount).toFixed(2),
      Number(opData.amount).toFixed(1),
      Number(opData.amount).toFixed(0),
    ];

    for (const amountStr of amountFormats) {
      const message = `Ghost:predict:${opData.marketId}:${side}:${amountStr}:${opData.nonce}`;
      const messageBytes = new TextEncoder().encode(message);
      const signature = await signMessage!(messageBytes);
      const signatureBuffer = new Uint8Array(signature).buffer;
      const hashBuffer = await crypto.subtle.digest('SHA-256', signatureBuffer);
      const seed = new Uint8Array(hashBuffer).slice(0, 32);

      const keypair = Keypair.fromSeed(seed);

      if (keypair.publicKey.toBase58() === expectedEphemeral) {
        return keypair;
      }
    }

    throw new Error(`Could not derive matching ephemeral. Expected: ${expectedEphemeral}`);
  };

  const handleCloseEphemeralPosition = async (position: EphemeralPosition) => {
    if (!signMessage || !ghostClient) return;

    setClosingEphemeralPosition(position.pubkey);
    setEphemeralActionStatus('Deriving ephemeral wallet...');

    try {
      const ephemeralKeypair = await deriveEphemeralForPosition(position.pubkey);
      const ephemeralPubkey = ephemeralKeypair.publicKey;

      if (ephemeralPubkey.toBase58() !== position.ephemeralPubkey) {
        throw new Error('Derived ephemeral does not match stored ephemeral');
      }

      setEphemeralActionStatus('Checking SOL balance...');
      let solBalance = await connection.getBalance(ephemeralPubkey) / 1e9;
      const MIN_SOL_FOR_CLOSE = 0.005;

      if (solBalance < MIN_SOL_FOR_CLOSE) {
        if (shieldedSolBalance < SOL_FOR_SIMPLE_OPS) {
          throw new Error(`Need ${SOL_FOR_SIMPLE_OPS} shielded SOL for tx fees. Shield some SOL first.`);
        }

        setEphemeralActionStatus('Withdrawing SOL for fees...');
        const solForFeesLamports = Math.ceil(SOL_FOR_SIMPLE_OPS * 1e9);
        await ghostClient.withdrawLamports(solForFeesLamports, ephemeralPubkey.toBase58());

        const startTime = Date.now();
        while (Date.now() - startTime < 45000) {
          solBalance = await connection.getBalance(ephemeralPubkey) / 1e9;
          if (solBalance >= MIN_SOL_FOR_CLOSE) break;
          await new Promise(r => setTimeout(r, 2000));
        }

        if (solBalance < MIN_SOL_FOR_CLOSE) {
          throw new Error('SOL withdrawal timed out');
        }
      }

      const sellPrice = position.sellPriceUsd
        ? parseInt(position.sellPriceUsd)
        : position.markPriceUsd
        ? parseInt(position.markPriceUsd)
        : 100000;

      const percentageMin = Math.floor(sellPrice * (1 - slippage / 100));
      const minSellPrice = Math.max(percentageMin, MIN_SELL_PRICE);

      setEphemeralActionStatus('Creating close order...');
      const closeResponse = await client.closePosition(
        position.pubkey,
        ephemeralPubkey.toBase58(),
        minSellPrice
      );

      if (!closeResponse.transaction) {
        throw new Error('No transaction returned');
      }

      setEphemeralActionStatus('Signing transaction...');
      const txBuffer = Buffer.from(closeResponse.transaction, 'base64');
      const versionedTx = VersionedTransaction.deserialize(txBuffer);
      versionedTx.sign([ephemeralKeypair]);

      setEphemeralActionStatus('Submitting transaction...');
      const txSig = await connection.sendRawTransaction(versionedTx.serialize(), {
        skipPreflight: true,
        maxRetries: 3,
      });

      setEphemeralActionStatus('Confirming transaction...');
      if (!closeResponse.txMeta) {
        throw new Error('No transaction metadata in close response');
      }
      const confirmation = await connection.confirmTransaction({
        signature: txSig,
        blockhash: closeResponse.txMeta.blockhash,
        lastValidBlockHeight: closeResponse.txMeta.lastValidBlockHeight,
      }, 'confirmed');

      if (confirmation.value.err) {
        throw new Error(`Transaction failed: ${JSON.stringify(confirmation.value.err)}`);
      }

      setEphemeralActionStatus('Checking proceeds...');
      await new Promise(r => setTimeout(r, 3000));

      const jupUsdAccounts = await connection.getParsedTokenAccountsByOwner(ephemeralPubkey, {
        mint: new PublicKey(JUPUSD_MINT),
      });

      let jupUsdBalance = 0;
      if (jupUsdAccounts.value.length > 0) {
        jupUsdBalance = jupUsdAccounts.value[0].account.data.parsed.info.tokenAmount.uiAmount || 0;
      }

      if (jupUsdBalance > 0.01) {
        setEphemeralActionStatus('Swapping JupUSD to USDC...');

        const swapResult = await swapJupUsdToUsdc(connection, ephemeralKeypair, jupUsdBalance, 500);

        if (swapResult.success) {
          await new Promise(r => setTimeout(r, 2000));
        }
      }

      setEphemeralActionStatus('Reshielding USDC...');
      const usdcAccounts = await connection.getParsedTokenAccountsByOwner(ephemeralPubkey, {
        mint: new PublicKey(USDC_MINT),
      });

      if (usdcAccounts.value.length > 0) {
        const usdcBalance = usdcAccounts.value[0].account.data.parsed.info.tokenAmount.uiAmount || 0;
        if (usdcBalance > 0.01) {
          const usdcBaseUnits = Math.floor(usdcBalance * 1e6);
          await ghostClient.depositSPLFromKeypair(ephemeralKeypair, USDC_MINT, usdcBaseUnits, (status) => {
            setEphemeralActionStatus(status.message);
          });
        }
      }

      const finalSolBalance = await connection.getBalance(ephemeralPubkey) / 1e9;
      if (finalSolBalance > 0.003) {
        const solLamports = Math.floor((finalSolBalance - 0.001) * 1e9);
        await ghostClient.depositFromKeypair(ephemeralKeypair, solLamports, (status) => {
          setEphemeralActionStatus(status.message);
        });
      }

      localStorage.removeItem(`ghost_predict_${position.pubkey}`);

      setTimeout(() => {
        loadEphemeralPositions();
        loadShieldedBalances();
      }, 2000);

      setEphemeralActionStatus(null);
      alert('Position closed and proceeds reshielded!');

    } catch (err) {
      alert(`Failed to close: ${err instanceof Error ? err.message : 'Unknown error'}`);
      setEphemeralActionStatus(null);
    } finally {
      setClosingEphemeralPosition(null);
    }
  };

  const handleClaimEphemeralWinnings = async (position: EphemeralPosition) => {
    if (!signMessage || !ghostClient) return;

    if (!position.claimable) {
      alert('This position is not claimable yet');
      return;
    }

    setClaimingEphemeralPosition(position.pubkey);
    setEphemeralActionStatus('Deriving ephemeral wallet...');

    try {
      const ephemeralKeypair = await deriveEphemeralForPosition(position.pubkey);
      const ephemeralPubkey = ephemeralKeypair.publicKey;

      if (ephemeralPubkey.toBase58() !== position.ephemeralPubkey) {
        throw new Error('Derived ephemeral does not match stored ephemeral');
      }

      setEphemeralActionStatus('Checking SOL balance...');
      let solBalance = await connection.getBalance(ephemeralPubkey) / 1e9;
      const MIN_SOL_FOR_CLAIM = 0.005;

      if (solBalance < MIN_SOL_FOR_CLAIM) {
        if (shieldedSolBalance < SOL_FOR_SIMPLE_OPS) {
          throw new Error(`Need ${SOL_FOR_SIMPLE_OPS} shielded SOL for tx fees. Shield some SOL first.`);
        }

        setEphemeralActionStatus('Withdrawing SOL for fees...');
        const solForFeesLamports = Math.ceil(SOL_FOR_SIMPLE_OPS * 1e9);
        await ghostClient.withdrawLamports(solForFeesLamports, ephemeralPubkey.toBase58());

        const startTime = Date.now();
        while (Date.now() - startTime < 45000) {
          solBalance = await connection.getBalance(ephemeralPubkey) / 1e9;
          if (solBalance >= MIN_SOL_FOR_CLAIM) break;
          await new Promise(r => setTimeout(r, 2000));
        }

        if (solBalance < MIN_SOL_FOR_CLAIM) {
          throw new Error('SOL withdrawal timed out');
        }
      }

      setEphemeralActionStatus('Creating claim transaction...');
      const claimResponse = await client.claimPosition(
        position.pubkey,
        ephemeralPubkey.toBase58()
      );

      if (!claimResponse.transaction) {
        throw new Error('No transaction returned');
      }

      setEphemeralActionStatus('Signing transaction...');
      const txBuffer = Buffer.from(claimResponse.transaction, 'base64');
      const versionedTx = VersionedTransaction.deserialize(txBuffer);
      versionedTx.sign([ephemeralKeypair]);

      setEphemeralActionStatus('Submitting transaction...');
      const txSig = await connection.sendRawTransaction(versionedTx.serialize(), {
        skipPreflight: true,
        maxRetries: 3,
      });

      setEphemeralActionStatus('Confirming transaction...');
      const confirmation = await connection.confirmTransaction({
        signature: txSig,
        blockhash: claimResponse.txMeta.blockhash,
        lastValidBlockHeight: claimResponse.txMeta.lastValidBlockHeight,
      }, 'confirmed');

      if (confirmation.value.err) {
        throw new Error(`Transaction failed: ${JSON.stringify(confirmation.value.err)}`);
      }

      setEphemeralActionStatus('Checking winnings...');
      await new Promise(r => setTimeout(r, 3000));

      const jupUsdAccounts = await connection.getParsedTokenAccountsByOwner(ephemeralPubkey, {
        mint: new PublicKey(JUPUSD_MINT),
      });

      let jupUsdBalance = 0;
      if (jupUsdAccounts.value.length > 0) {
        jupUsdBalance = jupUsdAccounts.value[0].account.data.parsed.info.tokenAmount.uiAmount || 0;
      }

      if (jupUsdBalance > 0.01) {
        setEphemeralActionStatus('Swapping JupUSD to USDC...');

        const swapResult = await swapJupUsdToUsdc(connection, ephemeralKeypair, jupUsdBalance, 500);

        if (swapResult.success) {
          await new Promise(r => setTimeout(r, 2000));
        }
      }

      setEphemeralActionStatus('Reshielding USDC...');
      const usdcAccounts = await connection.getParsedTokenAccountsByOwner(ephemeralPubkey, {
        mint: new PublicKey(USDC_MINT),
      });

      if (usdcAccounts.value.length > 0) {
        const usdcBalance = usdcAccounts.value[0].account.data.parsed.info.tokenAmount.uiAmount || 0;
        if (usdcBalance > 0.01) {
          const usdcBaseUnits = Math.floor(usdcBalance * 1e6);
          await ghostClient.depositSPLFromKeypair(ephemeralKeypair, USDC_MINT, usdcBaseUnits, (status) => {
            setEphemeralActionStatus(status.message);
          });
        }
      }

      const finalSolBalance = await connection.getBalance(ephemeralPubkey) / 1e9;
      if (finalSolBalance > 0.003) {
        const solLamports = Math.floor((finalSolBalance - 0.001) * 1e9);
        await ghostClient.depositFromKeypair(ephemeralKeypair, solLamports, (status) => {
          setEphemeralActionStatus(status.message);
        });
      }

      localStorage.removeItem(`ghost_predict_${position.pubkey}`);

      setTimeout(() => {
        loadEphemeralPositions();
        loadShieldedBalances();
      }, 2000);

      setEphemeralActionStatus(null);
      alert('Winnings claimed and reshielded!');

    } catch (err) {
      alert(`Failed to claim: ${err instanceof Error ? err.message : 'Unknown error'}`);
      setEphemeralActionStatus(null);
    } finally {
      setClaimingEphemeralPosition(null);
    }
  };

  return (
    <div className="min-h-screen bg-stone-50">
      <header className="bg-white border-b-2 border-stone-900">
        <div className="max-w-7xl mx-auto px-6 lg:px-8">
          <div className="flex items-center justify-between h-16 lg:h-20">
            <Link href="/" className="flex items-center gap-3">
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
                href="/markets"
                className="font-[family-name:var(--font-body)] text-sm tracking-wide uppercase text-stone-500 hover:text-stone-900 transition-colors"
              >
                Back
              </Link>
              <WalletMultiButton />
            </nav>
          </div>
        </div>
      </header>

      <main className="max-w-7xl mx-auto px-6 lg:px-8 py-8 lg:py-12">
        <div className="grid lg:grid-cols-3 gap-8">
          <div className="lg:col-span-2 space-y-6">
            <div className="bg-white border-2 border-stone-900 p-6">
              <div className="flex gap-6">
                {event?.metadata.imageUrl && (
                  <div className="flex-shrink-0 w-20 h-20 bg-stone-100 border border-stone-200">
                    <img src={event?.metadata.imageUrl} alt="" className="w-full h-full object-cover" />
                  </div>
                )}
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2 mb-2">
                    <span className="px-2 py-0.5 bg-stone-900 text-white text-xs font-medium uppercase tracking-wide">
                      {event?.category}
                    </span>
                    {event?.isLive && (
                      <span className="px-2 py-0.5 bg-green-600 text-white text-xs font-medium uppercase tracking-wide flex items-center gap-1">
                        <span className="w-1.5 h-1.5 bg-white rounded-full animate-pulse" />
                        Live
                      </span>
                    )}
                  </div>
                  <h1 className="font-[family-name:var(--font-display)] text-2xl lg:text-3xl font-bold tracking-tight">
                    {event?.metadata.title}
                  </h1>
                </div>
              </div>

              <div className="mt-6 flex flex-wrap gap-6 text-sm">
                <div>
                  <span className="text-stone-500 uppercase tracking-wide text-xs">Volume</span>
                  <div className="font-[family-name:var(--font-mono)] font-semibold">
                    {event?.volumeUsd && formatVolume(parseInt(event.volumeUsd) / 1_000_000)}
                  </div>
                </div>
                <div>
                  <span className="text-stone-500 uppercase tracking-wide text-xs">TVL</span>
                  <div className="font-[family-name:var(--font-mono)] font-semibold">
                    {event?.tvlDollars && formatVolume(parseInt(event.tvlDollars) / 1_000_000)}
                  </div>
                </div>
                {selectedMarket && (
                  <div>
                    <span className="text-stone-500 uppercase tracking-wide text-xs">Closes</span>
                    <div className="font-[family-name:var(--font-mono)] font-semibold text-amber-600">
                      {getTimeUntilClose(selectedMarket.closeTime)}
                    </div>
                  </div>
                )}
              </div>
            </div>

            <div className="bg-white border-2 border-stone-900 p-6">
              <div className="flex items-center justify-between mb-4">
                <h2 className="font-[family-name:var(--font-body)] text-sm font-semibold uppercase tracking-wide">
                  Price History
                </h2>
                <div className="flex gap-1">
                  {(['1D', '1W', '1M', 'ALL'] as const).map((period) => (
                    <button
                      key={period}
                      onClick={() => setChartPeriod(period)}
                      className={`px-3 py-1 text-xs font-medium transition-colors ${
                        chartPeriod === period
                          ? 'bg-stone-900 text-white'
                          : 'bg-stone-100 text-stone-600 hover:bg-stone-200'
                      }`}
                    >
                      {period}
                    </button>
                  ))}
                </div>
              </div>

              <div className="h-64">
                <ResponsiveContainer width="100%" height="100%">
                  <LineChart data={priceHistory} margin={{ top: 5, right: 5, bottom: 5, left: 0 }}>
                    <XAxis
                      dataKey="date"
                      tick={{ fontSize: 11, fill: '#78716c' }}
                      tickLine={false}
                      axisLine={{ stroke: '#e7e5e4' }}
                    />
                    <YAxis
                      domain={[0, 100]}
                      tick={{ fontSize: 11, fill: '#78716c' }}
                      tickLine={false}
                      axisLine={false}
                      tickFormatter={(v) => `${v}%`}
                      width={40}
                    />
                    <Tooltip
                      contentStyle={{ background: '#1c1917', border: 'none', borderRadius: 0, fontSize: 12 }}
                      labelStyle={{ color: '#a8a29e' }}
                      formatter={(value, name) => [`${value ?? 0}¢`, name === 'yes' ? 'Yes' : 'No']}
                    />
                    <ReferenceLine y={50} stroke="#d6d3d1" strokeDasharray="3 3" />
                    <Line type="stepAfter" dataKey="yes" stroke="#16a34a" strokeWidth={2} dot={false} activeDot={{ r: 4, fill: '#16a34a' }} />
                    <Line type="stepAfter" dataKey="no" stroke="#dc2626" strokeWidth={2} dot={false} activeDot={{ r: 4, fill: '#dc2626' }} />
                  </LineChart>
                </ResponsiveContainer>
              </div>

              <div className="flex justify-center gap-6 mt-4">
                <div className="flex items-center gap-2">
                  <div className="w-3 h-3 bg-green-600" />
                  <span className="text-sm text-stone-600">Yes {Math.round((selectedMarket?.pricing.buyYesPriceUsd || 0) / 100)}%</span>
                </div>
                <div className="flex items-center gap-2">
                  <div className="w-3 h-3 bg-red-600" />
                  <span className="text-sm text-stone-600">No {Math.round((selectedMarket?.pricing.buyNoPriceUsd || 0) / 100)}%</span>
                </div>
              </div>
            </div>

            {orderbook && (
              <div className="bg-white border-2 border-stone-900 p-4">
                <h2 className="font-[family-name:var(--font-body)] text-xs font-semibold uppercase tracking-wide mb-3 text-stone-500">
                  Live Orderbook
                </h2>
                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <div className="text-xs font-semibold text-green-600 mb-2">YES</div>
                    <div className="space-y-1">
                      <div className="flex justify-between text-xs text-stone-500">
                        <span>Best Bid</span>
                        <span className="font-mono">{orderbook.bestYesBid ? formatPriceCents(orderbook.bestYesBid) : '-'}</span>
                      </div>
                      <div className="flex justify-between text-xs text-stone-500">
                        <span>Best Ask</span>
                        <span className="font-mono">{orderbook.bestYesAsk ? formatPriceCents(orderbook.bestYesAsk) : '-'}</span>
                      </div>
                      <div className="flex justify-between text-xs text-stone-500">
                        <span>Spread</span>
                        <span className="font-mono">{formatPriceCents(orderbook.yesSpread)}</span>
                      </div>
                    </div>
                    <div className="mt-2 text-xs">
                      <div className="text-stone-400 mb-1">Asks (sell orders)</div>
                      {orderbook.yesAsks.slice(0, 3).map((level, i) => (
                        <div key={i} className="flex justify-between text-stone-600">
                          <span className="font-mono">{level.priceCents}c</span>
                          <span className="font-mono text-stone-400">{level.size.toLocaleString()}</span>
                        </div>
                      ))}
                    </div>
                  </div>

                  <div>
                    <div className="text-xs font-semibold text-red-600 mb-2">NO</div>
                    <div className="space-y-1">
                      <div className="flex justify-between text-xs text-stone-500">
                        <span>Best Bid</span>
                        <span className="font-mono">{orderbook.bestNoBid ? formatPriceCents(orderbook.bestNoBid) : '-'}</span>
                      </div>
                      <div className="flex justify-between text-xs text-stone-500">
                        <span>Best Ask</span>
                        <span className="font-mono">{orderbook.bestNoAsk ? formatPriceCents(orderbook.bestNoAsk) : '-'}</span>
                      </div>
                      <div className="flex justify-between text-xs text-stone-500">
                        <span>Spread</span>
                        <span className="font-mono">{formatPriceCents(orderbook.noSpread)}</span>
                      </div>
                    </div>
                    <div className="mt-2 text-xs">
                      <div className="text-stone-400 mb-1">Asks (sell orders)</div>
                      {orderbook.noAsks.slice(0, 3).map((level, i) => (
                        <div key={i} className="flex justify-between text-stone-600">
                          <span className="font-mono">{level.priceCents}c</span>
                          <span className="font-mono text-stone-400">{level.size.toLocaleString()}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              </div>
            )}

            {recentTrades.length > 0 && (
              <div className="bg-white border-2 border-stone-900 p-4">
                <h2 className="font-[family-name:var(--font-body)] text-xs font-semibold uppercase tracking-wide mb-3 text-stone-500">
                  Recent Trades
                </h2>
                <div className="flex gap-4 overflow-x-auto pb-2">
                  {recentTrades.slice(0, 5).map((trade) => (
                    <div key={trade.id} className="flex-shrink-0 flex items-center gap-2 text-sm">
                      <span className={`px-2 py-0.5 text-xs font-medium ${
                        trade.side === 'yes' ? 'bg-green-100 text-green-800' : 'bg-red-100 text-red-800'
                      }`}>
                        {trade.action === 'buy' ? 'Buy' : 'Sell'} {trade.side === 'yes' ? 'Yes' : 'No'}
                      </span>
                      <span className="font-[family-name:var(--font-mono)] text-stone-600">
                        {formatMicroUsd(trade.amountUsd)}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {event?.markets && event.markets.length > 1 && (
              <div className="bg-white border-2 border-stone-900 p-6">
                <h2 className="font-[family-name:var(--font-body)] text-sm font-semibold uppercase tracking-wide mb-4">
                  Select Outcome
                </h2>
                <div className="space-y-2">
                  {event?.markets.map((market) => {
                    const mYesPrice = market.pricing.buyYesPriceUsd || 0;
                    const mNoPrice = market.pricing.buyNoPriceUsd || 0;
                    const isSelected = selectedMarket?.marketId === market.marketId;

                    return (
                      <button
                        key={market.marketId}
                        onClick={() => setSelectedMarket(market)}
                        className={`w-full flex items-center justify-between p-4 transition-colors ${
                          isSelected ? 'bg-stone-900 text-white' : 'bg-stone-50 hover:bg-stone-100'
                        }`}
                      >
                        <span className="font-medium">{market.metadata.title}</span>
                        <div className="flex items-center gap-4">
                          <span className={`font-[family-name:var(--font-mono)] ${isSelected ? 'text-green-400' : 'text-green-600'}`}>
                            Yes {formatPriceCents(mYesPrice)}
                          </span>
                          <span className={`font-[family-name:var(--font-mono)] ${isSelected ? 'text-red-400' : 'text-red-600'}`}>
                            No {formatPriceCents(mNoPrice)}
                          </span>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {userPositions.length > 0 && (
              <div className="bg-white border-2 border-stone-900 p-6">
                <h2 className="font-[family-name:var(--font-body)] text-sm font-semibold uppercase tracking-wide mb-4">
                  Your Positions
                </h2>
                <div className="space-y-3">
                  {userPositions.map((position) => (
                    <div key={position.pubkey} className="p-4 bg-stone-50">
                      <div className="flex items-center justify-between mb-3">
                        <div className="flex items-center gap-3">
                          <span className={`px-3 py-1 text-sm font-semibold uppercase ${
                            position.isYes ? 'bg-green-600 text-white' : 'bg-red-600 text-white'
                          }`}>
                            {position.isYes ? 'Yes' : 'No'}
                          </span>
                          <span className="font-[family-name:var(--font-mono)]">
                            {position.contracts} contracts
                          </span>
                        </div>
                        <div className="text-right">
                          <div className="font-[family-name:var(--font-mono)]">
                            {formatMicroUsd(position.sizeUsd)} cost
                          </div>
                          {position.pnlUsd && (
                            <div className={`text-sm font-[family-name:var(--font-mono)] ${
                              parseInt(position.pnlUsd) >= 0 ? 'text-green-600' : 'text-red-600'
                            }`}>
                              {parseInt(position.pnlUsd) >= 0 ? '+' : ''}{formatMicroUsd(position.pnlUsd)} PnL
                            </div>
                          )}
                        </div>
                      </div>

                      <div className="flex gap-2 mt-3 pt-3 border-t border-stone-200">
                        {position.claimable ? (
                          <button
                            onClick={() => handleClaimWinnings(position)}
                            disabled={claimingPosition === position.pubkey}
                            className="flex-1 py-2 bg-green-600 text-white text-sm font-semibold uppercase tracking-wide hover:bg-green-700 disabled:opacity-50"
                          >
                            {claimingPosition === position.pubkey ? 'Claiming...' : `Claim ${formatMicroUsd(position.payoutUsd)}`}
                          </button>
                        ) : (
                          <button
                            onClick={() => handleClosePosition(position)}
                            disabled={closingPosition === position.pubkey}
                            className="flex-1 py-2 bg-stone-900 text-white text-sm font-semibold uppercase tracking-wide hover:bg-stone-800 disabled:opacity-50"
                          >
                            {closingPosition === position.pubkey ? 'Closing...' : 'Close Position'}
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {ephemeralOrders.length > 0 && (
              <div className="bg-white border-2 border-amber-500 p-6">
                <div className="flex items-center justify-between mb-1">
                  <h2 className="font-[family-name:var(--font-body)] text-sm font-semibold uppercase tracking-wide text-amber-700">
                    Pending Orders
                  </h2>
                  <button
                    onClick={() => {
                      const storedOps = getStoredOperations();
                      for (const op of storedOps) {
                        localStorage.removeItem(op.key);
                      }
                      setEphemeralOrders([]);
                    }}
                    className="text-xs text-stone-500 hover:text-stone-700 underline font-[family-name:var(--font-mono)] uppercase tracking-wide"
                  >
                    Clear All
                  </button>
                </div>
                <p className="text-xs text-stone-500 mb-4">
                  Orders waiting to fill
                </p>
                <div className="space-y-3">
                  {ephemeralOrders.map((order) => (
                    <div key={order.pubkey} className="p-4 bg-amber-50">
                      <div className="flex items-center justify-between mb-2">
                        <div className="flex items-center gap-3">
                          <span className={`px-3 py-1 text-sm font-semibold uppercase ${
                            order.isYes ? 'bg-green-600 text-white' : 'bg-red-600 text-white'
                          }`}>
                            {order.isBuy ? 'Buy' : 'Sell'} {order.isYes ? 'Yes' : 'No'}
                          </span>
                          <span className={`px-2 py-1 text-xs font-medium uppercase ${
                            order.status === 'pending' ? 'bg-amber-200 text-amber-800' :
                            order.status === 'filled' ? 'bg-green-200 text-green-800' :
                            'bg-stone-200 text-stone-600'
                          }`}>
                            {order.status}
                          </span>
                        </div>
                        <div className="text-right">
                          <div className="text-lg font-bold font-[family-name:var(--font-mono)]">
                            {order.contracts} contracts
                          </div>
                          <div className="text-xs text-stone-500">
                            Max {formatPriceCents(parseInt(order.maxBuyPriceUsd || '0'))} per contract
                          </div>
                        </div>
                      </div>
                      <div className="flex justify-between text-xs text-stone-500 mt-2">
                        <span>Filled: {order.filledContracts || '0'}/{order.contracts}</span>
                        <span>Cost: {formatMicroUsd(order.sizeUsd || '0')}</span>
                      </div>
                      <div className="text-xs text-stone-400 font-mono mt-1 truncate">
                        Order: {order.pubkey?.slice(0, 12)}...
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {ephemeralPositions.length > 0 && (
              <div className="bg-white border-2 border-purple-500 p-6">
                <h2 className="font-[family-name:var(--font-body)] text-sm font-semibold uppercase tracking-wide mb-1 text-purple-700">
                  Private Positions
                </h2>
                <p className="text-xs text-stone-500 mb-4">
                  Filled orders held in ephemeral wallets
                </p>
                <div className="space-y-3">
                  {ephemeralPositions.map((position) => (
                    <div key={position.pubkey} className="p-4 bg-purple-50">
                      <div className="flex items-center justify-between mb-3">
                        <div className="flex items-center gap-3">
                          <span className={`px-3 py-1 text-sm font-semibold uppercase ${
                            position.isYes ? 'bg-green-600 text-white' : 'bg-red-600 text-white'
                          }`}>
                            {position.isYes ? 'Yes' : 'No'}
                          </span>
                          <span className="font-[family-name:var(--font-mono)]">
                            {position.contracts} contracts
                          </span>
                        </div>
                        <div className="text-right">
                          <div className="font-[family-name:var(--font-mono)]">
                            {formatMicroUsd(position.sizeUsd)} cost
                          </div>
                          {position.pnlUsd && (
                            <div className={`text-sm font-[family-name:var(--font-mono)] ${
                              parseInt(position.pnlUsd) >= 0 ? 'text-green-600' : 'text-red-600'
                            }`}>
                              {parseInt(position.pnlUsd) >= 0 ? '+' : ''}{formatMicroUsd(position.pnlUsd)} PnL
                            </div>
                          )}
                        </div>
                      </div>

                      <div className="text-xs text-stone-500 font-mono mb-3 truncate">
                        Wallet: {position.ephemeralPubkey.slice(0, 8)}...{position.ephemeralPubkey.slice(-6)}
                      </div>

                      {(closingEphemeralPosition === position.pubkey || claimingEphemeralPosition === position.pubkey) && ephemeralActionStatus && (
                        <div className="text-xs text-purple-600 mb-3 animate-pulse">
                          {ephemeralActionStatus}
                        </div>
                      )}

                      <div className="flex gap-2 mt-3 pt-3 border-t border-purple-200">
                        {position.claimable ? (
                          <button
                            onClick={() => handleClaimEphemeralWinnings(position)}
                            disabled={claimingEphemeralPosition === position.pubkey || closingEphemeralPosition !== null}
                            className={`flex-1 py-2 text-sm font-semibold uppercase tracking-wide ${
                              claimingEphemeralPosition === position.pubkey
                                ? 'bg-green-400 text-white cursor-wait'
                                : 'bg-green-600 text-white hover:bg-green-700'
                            } disabled:opacity-50`}
                          >
                            {claimingEphemeralPosition === position.pubkey
                              ? 'Claiming...'
                              : `Claim ${formatMicroUsd(position.payoutUsd)}`}
                          </button>
                        ) : (
                          <button
                            onClick={() => handleCloseEphemeralPosition(position)}
                            disabled={closingEphemeralPosition === position.pubkey || claimingEphemeralPosition !== null}
                            className={`flex-1 py-2 text-sm font-semibold uppercase tracking-wide ${
                              closingEphemeralPosition === position.pubkey
                                ? 'bg-stone-600 text-white cursor-wait'
                                : 'bg-stone-900 text-white hover:bg-stone-800'
                            } disabled:opacity-50`}
                          >
                            {closingEphemeralPosition === position.pubkey
                              ? 'Closing...'
                              : 'Close Position'}
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {selectedMarket?.metadata.description && (
              <div className="bg-white border-2 border-stone-900 p-6">
                <h2 className="font-[family-name:var(--font-body)] text-sm font-semibold uppercase tracking-wide mb-4">
                  Resolution Rules
                </h2>
                <p className="text-sm text-stone-600 whitespace-pre-wrap leading-relaxed">
                  {selectedMarket.metadata.description}
                </p>
              </div>
            )}
          </div>

          <div className="lg:col-span-1">
            <div className="bg-white border-2 border-stone-900 sticky top-4">
              {selectedMarket && (
                <div className="p-4 border-b-2 border-stone-900 bg-stone-50">
                  <div className="flex items-center gap-3">
                    {event?.metadata.imageUrl && (
                      <img src={event?.metadata.imageUrl} alt="" className="w-10 h-10 object-cover" />
                    )}
                    <div className="flex-1 min-w-0">
                      <div className="text-xs text-stone-500 truncate">{event?.metadata.title}</div>
                      <div className="font-semibold truncate">
                        {tradeMode === 'buy' ? 'Buy' : 'Sell'} {tradeSide === 'yes' ? 'Yes' : 'No'} - {selectedMarket.metadata.title}
                      </div>
                    </div>
                  </div>
                </div>
              )}

              <div className="p-6">
                {!connected ? (
                  <div className="text-center py-8">
                    <p className="text-stone-500 mb-4">Connect wallet to trade</p>
                    <WalletMultiButton />
                  </div>
                ) : selectedMarket?.status !== 'open' && selectedMarket?.metadata.isTradable === false ? (
                  <div className="text-center py-8">
                    <p className="text-stone-500">This market is not currently tradable</p>
                  </div>
                ) : (
                  <>
                    <div className="flex border-2 border-stone-900 mb-4">
                      <button
                        onClick={() => setTradeMode('buy')}
                        className={`flex-1 py-3 text-sm font-bold uppercase tracking-wide transition-colors ${
                          tradeMode === 'buy' ? 'bg-stone-900 text-white' : 'bg-white text-stone-400 hover:text-stone-600'
                        }`}
                      >
                        Buy
                      </button>
                      <button
                        onClick={() => setTradeMode('sell')}
                        className={`flex-1 py-3 text-sm font-bold uppercase tracking-wide transition-colors border-l-2 border-stone-900 ${
                          tradeMode === 'sell' ? 'bg-stone-900 text-white' : 'bg-white text-stone-400 hover:text-stone-600'
                        }`}
                      >
                        Sell
                      </button>
                    </div>

                    <div className="grid grid-cols-2 gap-3 mb-4">
                      <button
                        onClick={() => setTradeSide('yes')}
                        className={`relative p-4 transition-all ${
                          tradeSide === 'yes'
                            ? 'bg-green-600 text-white ring-2 ring-green-600 ring-offset-2'
                            : 'bg-green-50 text-green-800 hover:bg-green-100 border-2 border-green-200'
                        }`}
                      >
                        <div className="text-xs uppercase tracking-wide mb-1 opacity-80">Yes</div>
                        <div className="font-[family-name:var(--font-mono)] text-2xl font-bold">
                          {formatPriceCents(yesPrice)}
                        </div>
                        {tradeSide === 'yes' && (
                          <div className="absolute top-2 right-2">
                            <svg className="w-5 h-5" fill="currentColor" viewBox="0 0 20 20">
                              <path fillRule="evenodd" d="M10 18a8 8 0 100-16 8 8 0 000 16zm3.707-9.293a1 1 0 00-1.414-1.414L9 10.586 7.707 9.293a1 1 0 00-1.414 1.414l2 2a1 1 0 001.414 0l4-4z" clipRule="evenodd" />
                            </svg>
                          </div>
                        )}
                      </button>
                      <button
                        onClick={() => setTradeSide('no')}
                        className={`relative p-4 transition-all ${
                          tradeSide === 'no'
                            ? 'bg-red-600 text-white ring-2 ring-red-600 ring-offset-2'
                            : 'bg-red-50 text-red-800 hover:bg-red-100 border-2 border-red-200'
                        }`}
                      >
                        <div className="text-xs uppercase tracking-wide mb-1 opacity-80">No</div>
                        <div className="font-[family-name:var(--font-mono)] text-2xl font-bold">
                          {formatPriceCents(noPrice)}
                        </div>
                        {tradeSide === 'no' && (
                          <div className="absolute top-2 right-2">
                            <svg className="w-5 h-5" fill="currentColor" viewBox="0 0 20 20">
                              <path fillRule="evenodd" d="M10 18a8 8 0 100-16 8 8 0 000 16zm3.707-9.293a1 1 0 00-1.414-1.414L9 10.586 7.707 9.293a1 1 0 00-1.414 1.414l2 2a1 1 0 001.414 0l4-4z" clipRule="evenodd" />
                            </svg>
                          </div>
                        )}
                      </button>
                    </div>

                    {ghostClient && (
                      <div className="mb-4 p-3 bg-stone-900 text-white">
                        <div className="flex items-center justify-between">
                          <div className="flex items-center gap-2">
                            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z" />
                            </svg>
                            <span className="text-xs uppercase tracking-wide">Private Mode</span>
                          </div>
                          <div className="text-right">
                            <div className="text-xs text-stone-400">Shielded USDC</div>
                            <div className="font-[family-name:var(--font-mono)] font-semibold">
                              {isLoadingBalance ? '...' : `$${shieldedUsdcBalance.toFixed(2)}`}
                            </div>
                          </div>
                        </div>
                        {!isLoadingBalance && shieldedSolBalance < MIN_SOL_FOR_PRECHECK && (
                          <div className="mt-2 p-2 bg-red-50 border border-red-200 text-xs text-red-700">
                            Need {MIN_SOL_FOR_PRECHECK} shielded SOL for tx fees (have {shieldedSolBalance.toFixed(4)})
                          </div>
                        )}
                      </div>
                    )}

                    {!ghostClient && connected && (
                      <div className="mb-4 p-3 bg-amber-100 text-amber-800 text-sm">
                        Initializing privacy layer...
                      </div>
                    )}

                    <div className="mb-4">
                      <div className="flex items-center justify-between mb-2">
                        <label className="text-xs text-stone-500 uppercase tracking-wide">
                          You&apos;re Paying
                        </label>
                        <button
                          onClick={() => setShowSlippageSettings(!showSlippageSettings)}
                          className="text-xs text-stone-500 hover:text-stone-700 flex items-center gap-1"
                        >
                          <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.065 2.572c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.572 1.065c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 00-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 00-1.065-2.572c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0 001.066-2.573c-.94-1.543.826-3.31 2.37-2.37.996.608 2.296.07 2.572-1.065z" />
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
                          </svg>
                          {slippage}% slippage
                        </button>
                      </div>

                      {showSlippageSettings && (
                        <div className="mb-3 p-3 bg-stone-50 border border-stone-200">
                          <div className="text-xs text-stone-500 mb-2">Max Slippage</div>
                          <div className="flex gap-2">
                            {SLIPPAGE_PRESETS.map((preset) => (
                              <button
                                key={preset}
                                onClick={() => setSlippage(preset)}
                                className={`flex-1 py-1.5 text-xs font-medium transition-colors ${
                                  slippage === preset
                                    ? 'bg-stone-900 text-white'
                                    : 'bg-white border border-stone-200 hover:bg-stone-100'
                                }`}
                              >
                                {preset}%
                              </button>
                            ))}
                            <input
                              type="number"
                              value={slippage}
                              onChange={(e) => setSlippage(parseFloat(e.target.value) || 0)}
                              className="w-16 px-2 py-1.5 text-xs text-center border border-stone-200 focus:border-stone-900 outline-none"
                              min="0.1"
                              max="50"
                              step="0.1"
                            />
                          </div>
                        </div>
                      )}

                      <div className="relative">
                        <input
                          type="number"
                          value={amount}
                          onChange={(e) => setAmount(e.target.value)}
                          onBlur={(e) => {
                            const val = parseFloat(e.target.value);
                            if (tradeMode === 'buy' && val > 0 && val < 1.50) {
                              setAmount('1.50');
                            }
                          }}
                          placeholder="0.00"
                          min={tradeMode === 'buy' ? '1.50' : '0'}
                          step="0.01"
                          className="w-full px-4 py-4 bg-stone-50 border-2 border-stone-200 focus:border-stone-900 outline-none font-[family-name:var(--font-mono)] text-2xl text-right pr-16"
                        />
                        <span className="absolute right-4 top-1/2 -translate-y-1/2 text-stone-400 font-semibold">
                          USDC
                        </span>
                      </div>
                      <div className="flex gap-2 mt-2">
                        {[5, 10, 25, 50, 100].map((preset) => (
                          <button
                            key={preset}
                            onClick={() => setAmount(String(preset))}
                            className={`flex-1 py-2 text-sm font-medium transition-colors ${
                              amount === String(preset)
                                ? 'bg-stone-900 text-white'
                                : 'bg-stone-100 hover:bg-stone-200 text-stone-600'
                            }`}
                          >
                            ${preset}
                          </button>
                        ))}
                      </div>
                    </div>

                    {amount && parseFloat(amount) > 0 && (
                      <div className="mb-6 p-4 bg-stone-50 border border-stone-200 space-y-2">
                        <div className="flex justify-between text-sm">
                          <span className="text-stone-500">Price per contract</span>
                          <span className="font-[family-name:var(--font-mono)]">
                            {formatPriceCents(getCurrentPrice())}
                          </span>
                        </div>
                        <div className="flex justify-between text-sm">
                          <span className="text-stone-500">Max price (ceiling)</span>
                          <span className="font-[family-name:var(--font-mono)]">
                            {formatPriceCents(getMaxPriceWithSlippage())}
                          </span>
                        </div>
                        <div className="flex justify-between text-sm">
                          <span className="text-stone-500">Contracts</span>
                          <span className="font-[family-name:var(--font-mono)] font-semibold">
                            {calculateContracts()}
                          </span>
                        </div>

                        {estimatedFees && (
                          <div className="pt-2 mt-2 border-t border-stone-200 space-y-1">
                            <div className="flex justify-between text-xs text-stone-400">
                              <span>Protocol fee (est.)</span>
                              <span className="font-[family-name:var(--font-mono)]">
                                ${estimatedFees.protocolFee.toFixed(4)}
                              </span>
                            </div>
                            <div className="flex justify-between text-xs text-stone-400">
                              <span>Venue fee (est.)</span>
                              <span className="font-[family-name:var(--font-mono)]">
                                ${estimatedFees.venueFee.toFixed(4)}
                              </span>
                            </div>
                            <div className="flex justify-between text-sm font-medium">
                              <span className="text-stone-500">Total fees (est.)</span>
                              <span className="font-[family-name:var(--font-mono)]">
                                ${estimatedFees.totalFee.toFixed(4)}
                              </span>
                            </div>
                          </div>
                        )}

                        <div className="pt-2 mt-2 border-t border-stone-200">
                          <div className="flex justify-between">
                            <span className="text-stone-500 text-sm">Payout if {tradeSide === 'yes' ? 'Yes' : 'No'} wins</span>
                            <span className="font-[family-name:var(--font-mono)] text-lg font-bold text-green-600">
                              ${calculatePayout().toFixed(2)}
                            </span>
                          </div>
                          <div className="flex justify-between text-sm mt-1">
                            <span className="text-stone-500">Potential profit (after fees)</span>
                            <span className={`font-[family-name:var(--font-mono)] font-semibold ${calculateProfit() >= 0 ? 'text-green-600' : 'text-red-600'}`}>
                              {calculateProfit() >= 0 ? '+' : ''}${calculateProfit().toFixed(2)} ({calculateReturn().toFixed(0)}%)
                            </span>
                          </div>
                        </div>
                      </div>
                    )}

                    {tradeStatus.status && (
                      <div className={`mb-4 p-3 text-sm ${
                        tradeStatus.status === 'failed'
                          ? 'bg-red-100 text-red-800 border border-red-200'
                          : tradeStatus.status === 'completed'
                          ? 'bg-green-100 text-green-800 border border-green-200'
                          : 'bg-amber-100 text-amber-800 border border-amber-200'
                      }`}>
                        <div className="flex items-center justify-between">
                          <span>{tradeStatus.message}</span>
                          {tradeStatus.progress > 0 && tradeStatus.progress < 100 && (
                            <span className="font-[family-name:var(--font-mono)]">{tradeStatus.progress}%</span>
                          )}
                        </div>
                        {tradeStatus.progress > 0 && tradeStatus.progress < 100 && (
                          <div className="mt-2 h-1 bg-amber-200 overflow-hidden">
                            <div
                              className="h-full bg-amber-600 transition-all duration-300"
                              style={{ width: `${tradeStatus.progress}%` }}
                            />
                          </div>
                        )}
                      </div>
                    )}

                    <button
                      onClick={handleTrade}
                      disabled={isSubmitting || !ghostClient || !amount || parseFloat(amount) <= 0 || calculateContracts() <= 0 || shieldedUsdcBalance < (parseFloat(amount) || 0) || shieldedSolBalance < MIN_SOL_FOR_PRECHECK || !orderbook}
                      className={`w-full py-4 text-base font-bold uppercase tracking-wide transition-all ${
                        isSubmitting || !ghostClient || !amount || parseFloat(amount) <= 0 || calculateContracts() <= 0 || shieldedUsdcBalance < (parseFloat(amount) || 0) || shieldedSolBalance < MIN_SOL_FOR_PRECHECK || !orderbook
                          ? 'bg-stone-200 text-stone-400 cursor-not-allowed'
                          : tradeSide === 'yes'
                          ? 'bg-green-600 text-white hover:bg-green-700 active:scale-[0.98]'
                          : 'bg-red-600 text-white hover:bg-red-700 active:scale-[0.98]'
                      }`}
                    >
                      {isSubmitting
                        ? 'Processing...'
                        : !ghostClient
                        ? 'Initializing...'
                        : calculateContracts() <= 0 && amount && parseFloat(amount) > 0
                        ? 'Amount too small'
                        : shieldedSolBalance < MIN_SOL_FOR_PRECHECK
                        ? 'Need Shielded SOL for Fees'
                        : shieldedUsdcBalance < (parseFloat(amount) || 0)
                        ? 'Insufficient Shielded USDC'
                        : !orderbook
                        ? 'Loading prices...'
                        : `Private ${tradeMode === 'buy' ? 'Buy' : 'Sell'} ${tradeSide.toUpperCase()}`
                      }
                    </button>
                  </>
                )}
              </div>

              <div className="px-6 py-3 bg-stone-50 border-t border-stone-200">
                <p className="text-xs text-stone-400 text-center">
                  Powered by Jupiter Predict
                </p>
              </div>
            </div>
          </div>
        </div>
      </main>
    </div>
  );
}
