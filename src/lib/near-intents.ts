'use client';

const API_BASE = 'https://1click.chaindefuser.com';

export interface NearToken {
  assetId: string;
  decimals: number;
  blockchain: string;
  symbol: string;
  price: number;
  priceUpdatedAt: string;
  contractAddress?: string;
}

export interface QuoteRequest {
  dry: boolean;
  swapType: 'EXACT_INPUT' | 'EXACT_OUTPUT';
  slippageTolerance: number;
  originAsset: string;
  depositType: 'ORIGIN_CHAIN';
  destinationAsset: string;
  amount: string;
  refundTo: string;
  refundType: 'ORIGIN_CHAIN';
  recipient: string;
  recipientType: 'DESTINATION_CHAIN';
  deadline: string;
}

export interface Quote {
  amountIn: string;
  amountInFormatted: string;
  amountInUsd: string;
  minAmountIn: string;
  amountOut: string;
  amountOutFormatted: string;
  amountOutUsd: string;
  minAmountOut: string;
  timeEstimate: number;
  depositAddress?: string;
}

export interface QuoteResponse {
  quote: Quote;
  quoteRequest: QuoteRequest;
  signature: string;
  timestamp: string;
  correlationId: string;
}

export interface SwapStatus {
  status: 'PENDING_DEPOSIT' | 'KNOWN_DEPOSIT_TX' | 'PROCESSING' | 'SUCCESS' | 'INCOMPLETE_DEPOSIT' | 'REFUNDED' | 'FAILED';
  originAsset?: string;
  destinationAsset?: string;
  amountIn?: string;
  amountOut?: string;
  recipient?: string;
  txHash?: string;
}

export const SUPPORTED_CHAINS: Record<string, { name: string; icon?: string }> = {
  eth: { name: 'Ethereum' },
  arb: { name: 'Arbitrum' },
  base: { name: 'Base' },
  op: { name: 'Optimism' },
  pol: { name: 'Polygon' },
  bsc: { name: 'BNB Chain' },
  avax: { name: 'Avalanche' },
  btc: { name: 'Bitcoin' },
  near: { name: 'NEAR' },
  sui: { name: 'Sui' },
  ton: { name: 'TON' },
  tron: { name: 'TRON' },
  doge: { name: 'Dogecoin' },
  xrp: { name: 'XRP' },
  zec: { name: 'Zcash' },
  stellar: { name: 'Stellar' },
  cardano: { name: 'Cardano' },
  aptos: { name: 'Aptos' },
  ltc: { name: 'Litecoin' },
  bch: { name: 'Bitcoin Cash' },
  gnosis: { name: 'Gnosis' },
  starknet: { name: 'Starknet' },
  bera: { name: 'Berachain' },
  monad: { name: 'Monad' },
};

export const GHOST_TO_NEAR_ASSET: Record<string, string> = {
  'SOL': 'nep141:sol.omft.near',
  'USDC': 'nep141:sol-5ce3bf3a31af18be40ba30f721101b4341690186.omft.near',
  'USDT': 'nep141:sol-c800a4bd850783ccb82c2b2c7e84175443606352.omft.near',
};

export function getCrosschainSupportedTokens(): string[] {
  return Object.keys(GHOST_TO_NEAR_ASSET);
}

let cachedTokens: NearToken[] | null = null;
let cacheTimestamp = 0;
const CACHE_DURATION = 5 * 60 * 1000;

export async function fetchTokens(): Promise<NearToken[]> {
  if (cachedTokens && Date.now() - cacheTimestamp < CACHE_DURATION) {
    return cachedTokens;
  }

  const response = await fetch(`${API_BASE}/v0/tokens`);
  if (!response.ok) {
    throw new Error(`Failed to fetch tokens: ${response.statusText}`);
  }

  cachedTokens = await response.json();
  cacheTimestamp = Date.now();
  return cachedTokens!;
}

export async function getTokensByChain(chain: string): Promise<NearToken[]> {
  const tokens = await fetchTokens();
  return tokens.filter(t => t.blockchain === chain);
}

export async function getChains(): Promise<string[]> {
  const tokens = await fetchTokens();
  const chains = [...new Set(tokens.map(t => t.blockchain))];
  return chains.filter(c => SUPPORTED_CHAINS[c]);
}

export async function getQuote(params: {
  originAsset: string;
  destinationAsset: string;
  amount: string;
  recipient: string;
  refundTo: string;
  dry?: boolean;
  slippageTolerance?: number;
  swapType?: 'EXACT_INPUT' | 'EXACT_OUTPUT';
}): Promise<QuoteResponse> {
  const deadline = new Date(Date.now() + 10 * 60 * 1000).toISOString();

  const quoteRequest: QuoteRequest = {
    dry: params.dry ?? true,
    swapType: params.swapType ?? 'EXACT_INPUT',
    slippageTolerance: params.slippageTolerance ?? 100,
    originAsset: params.originAsset,
    depositType: 'ORIGIN_CHAIN',
    destinationAsset: params.destinationAsset,
    amount: params.amount,
    refundTo: params.refundTo,
    refundType: 'ORIGIN_CHAIN',
    recipient: params.recipient,
    recipientType: 'DESTINATION_CHAIN',
    deadline,
  };

  const response = await fetch(`${API_BASE}/v0/quote`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(quoteRequest),
  });

  if (!response.ok) {
    const error = await response.json().catch(() => ({ message: response.statusText }));
    throw new Error(error.message || `Quote request failed: ${response.statusText}`);
  }

  return response.json();
}

export async function getSwapStatus(depositAddress: string): Promise<SwapStatus> {
  const response = await fetch(`${API_BASE}/v0/status?depositAddress=${encodeURIComponent(depositAddress)}`);

  if (!response.ok) {
    throw new Error(`Failed to get status: ${response.statusText}`);
  }

  return response.json();
}

export async function submitDeposit(depositAddress: string, txHash: string): Promise<void> {
  const response = await fetch(`${API_BASE}/v0/deposit/submit`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ depositAddress, txHash }),
  });

  if (!response.ok) {
    const error = await response.json().catch(() => ({ message: response.statusText }));
    throw new Error(error.message || `Submit deposit failed: ${response.statusText}`);
  }
}

export function formatTokenAmount(amount: string, decimals: number): string {
  const num = BigInt(amount);
  const divisor = BigInt(10 ** decimals);
  const whole = num / divisor;
  const fraction = num % divisor;

  if (fraction === BigInt(0)) {
    return whole.toString();
  }

  const fractionStr = fraction.toString().padStart(decimals, '0').replace(/0+$/, '');
  return `${whole}.${fractionStr}`;
}

export function toSmallestUnits(amount: number, decimals: number): string {
  const multiplier = 10 ** decimals;
  return Math.floor(amount * multiplier).toString();
}
