export interface EventMetadata {
  eventId: string;
  title: string;
  subtitle?: string;
  imageUrl?: string;
  isLive?: boolean;
}

export interface MarketMetadata {
  marketId: string;
  title: string;
  subtitle?: string;
  description?: string;
  status: string;
  result?: string;
  closeTime: number;
  openTime: number;
  settlementTime?: number;
  isTradable: boolean;
  rulesPrimary?: string;
  rulesSecondary?: string;
}

export interface MarketPricing {
  buyYesPriceUsd: number | null;
  buyNoPriceUsd: number | null;
  sellYesPriceUsd: number | null;
  sellNoPriceUsd: number | null;
  volume: number;
  volume24h: number;
  openInterest: number;
  liquidityDollars?: number;
  notionalValueDollars?: number;
}

export interface Market {
  marketId: string;
  event: string;
  status: 'open' | 'closed' | 'cancelled';
  result: '' | 'pending' | 'yes' | 'no';
  openTime: number;
  closeTime: number;
  settlementTime: number;
  metadata: MarketMetadata;
  pricing: MarketPricing;
}

export interface PredictionEvent {
  eventId: string;
  series: string;
  winner: string;
  multipleWinners: boolean;
  isActive: boolean;
  isLive: boolean;
  isTrending: boolean;
  isRecommended: boolean;
  category: string;
  subcategory: string;
  metadata: EventMetadata;
  markets?: Market[];
  tvlDollars: string;
  volumeUsd: string;
  closeCondition: string;
  beginAt: string | null;
  rulesPdf: string;
}

export interface Pagination {
  start: number;
  end: number;
  total: number;
  hasNext: boolean;
}

export interface EventsResponse {
  data: PredictionEvent[];
  pagination: Pagination;
}

export interface Position {
  pubkey: string;
  owner: string;
  ownerPubkey: string;
  market: string;
  marketId: string;
  marketIdHash: string;
  isYes: boolean;
  contracts: string;
  totalCostUsd: string;
  sizeUsd: string;
  valueUsd: string | null;
  avgPriceUsd: string;
  markPriceUsd: string | null;
  sellPriceUsd: string | null;
  pnlUsd: string | null;
  pnlUsdPercent: number | null;
  pnlUsdAfterFees: string | null;
  pnlUsdAfterFeesPercent: number | null;
  openOrders: number;
  feesPaidUsd: string;
  realizedPnlUsd: number;
  claimed: boolean;
  claimedUsd: string;
  openedAt: number;
  updatedAt: number;
  claimableAt: number | null;
  payoutUsd: string;
  claimable: boolean;
  eventId: string;
  eventMetadata: EventMetadata;
  marketMetadata: MarketMetadata;
}

export interface Order {
  pubkey: string;
  owner: string;
  ownerPubkey: string;
  market: string;
  marketId: string;
  marketIdHash: string;
  eventId: string;
  position: string;
  status: 'pending' | 'filled' | 'failed';
  isYes: boolean;
  isBuy: boolean;
  createdAt: number;
  updatedAt: number;
  contracts: string;
  maxFillPriceUsd: string;
  maxBuyPriceUsd: string | null;
  minSellPriceUsd: string | null;
  filledAt: number;
  filledContracts: string;
  avgFillPriceUsd: string;
  settled: boolean;
  orderId: string;
  sizeUsd: string;
  eventMetadata: EventMetadata;
  marketMetadata: MarketMetadata;
  externalOrderId: string;
}

export interface CreateOrderRequest {
  ownerPubkey: string;
  marketId: string;
  isYes: boolean;
  isBuy: boolean;
  contracts: string | number;
  maxBuyPriceUsd?: string | number;
  minSellPriceUsd?: string | number;
  depositAmount?: string | number;
  depositMint?: string;
  positionPubkey?: string;
}

export interface CreateOrderResponse {
  transaction: string | null;
  txMeta: {
    blockhash: string;
    lastValidBlockHeight: number;
  } | null;
  externalOrderId: string | null;
  order: {
    orderPubkey: string | null;
    orderAtaPubkey: string | null;
    userPubkey: string;
    marketId: string;
    marketIdHash: string;
    positionPubkey: string;
    isBuy: boolean;
    isYes: boolean;
    contracts: string;
    newContracts: string;
    maxBuyPriceUsd: string | null;
    minSellPriceUsd: string | null;
    externalOrderId: string | null;
    orderCostUsd: string;
    newAvgPriceUsd: string;
    newSizeUsd: string;
    newPayoutUsd: string;
    estimatedProtocolFeeUsd: string;
    estimatedVenueFeeUsd: string;
    estimatedTotalFeeUsd: string;
  };
}

export interface ClaimPositionResponse {
  transaction: string;
  txMeta: {
    blockhash: string;
    lastValidBlockHeight: number;
  };
  position: {
    positionPubkey: string;
    marketPubkey: string;
    userPubkey: string;
    ownerPubkey: string;
    isYes: boolean;
    contracts: string;
    payoutAmountUsd: string;
  };
}

export interface TradingStatus {
  trading_active: boolean;
}

export interface HistoryEvent {
  id: number;
  eventType: 'order_created' | 'order_filled' | 'order_failed' | 'payout_claimed' | 'position_updated' | 'position_lost';
  signature: string;
  slot: string;
  timestamp: number;
  orderPubkey: string;
  positionPubkey: string;
  marketId: string;
  ownerPubkey: string;
  isBuy: boolean;
  isYes: boolean;
  contracts: string;
  filledContracts: string;
  avgFillPriceUsd: string;
  eventMetadata: EventMetadata;
  marketMetadata: MarketMetadata;
}

export interface Profile {
  ownerPubkey: string;
  realizedPnlUsd: string;
  totalVolumeUsd: string;
  predictionsCount: string;
  correctPredictions: string;
  wrongPredictions: string;
  totalActiveContracts: string;
  totalPositionsValueUsd: string;
}

export interface LeaderboardEntry {
  ownerPubkey: string;
  realizedPnlUsd: string;
  totalVolumeUsd: string;
  predictionsCount: number;
  correctPredictions: number;
  wrongPredictions: number;
  winRatePct: string;
  period: string;
}

export type MarketCategory = 'all' | 'crypto' | 'sports' | 'politics' | 'esports' | 'culture' | 'economics' | 'tech';
export type MarketFilter = 'new' | 'live' | 'trending';

export type OrderbookLevelRaw = [number, number];
export type OrderbookLevelDollars = [string, number];

export interface OrderbookResponse {
  yes: OrderbookLevelRaw[];
  no: OrderbookLevelRaw[];
  yes_dollars: OrderbookLevelDollars[];
  no_dollars: OrderbookLevelDollars[];
}

export interface OrderbookLevel {
  price: number;
  priceCents: number;
  size: number;
  total: number;
}

export interface Orderbook {
  marketId: string;
  yesBids: OrderbookLevel[];
  yesAsks: OrderbookLevel[];
  noBids: OrderbookLevel[];
  noAsks: OrderbookLevel[];
  bestYesBid: number | null;
  bestYesAsk: number | null;
  bestNoBid: number | null;
  bestNoAsk: number | null;
  yesSpread: number;
  noSpread: number;
  lastUpdate: number;
}

export interface Trade {
  id: number;
  ownerPubkey: string;
  marketId: string;
  eventId: string;
  message: string;
  timestamp: number;
  action: 'buy' | 'sell';
  side: 'yes' | 'no';
  eventTitle: string;
  marketTitle: string;
  amountUsd: string;
  priceUsd: string;
  eventImageUrl: string;
  isYes?: boolean;
  isBuy?: boolean;
  sizeUsd?: string;
}

export interface OrderStatusEvent {
  eventType: 'created' | 'matched' | 'filled' | 'partially_filled' | 'failed' | 'cancelled';
  timestamp: number;
  filledContracts?: string;
  remainingContracts?: string;
  avgFillPriceUsd?: string;
  error?: string;
}

export interface OrderStatus {
  orderPubkey: string;
  status: 'pending' | 'filled' | 'failed' | 'cancelled';
  events: OrderStatusEvent[];
  filledContracts: string;
  remainingContracts: string;
  avgFillPriceUsd: string;
}

export interface VaultInfo {
  pubkey: string;
  balance: string;
  availableBalance: string;
  lockedBalance: string;
}

export interface PnlHistoryPoint {
  timestamp: number;
  realizedPnlUsd: string;
  unrealizedPnlUsd: string;
  totalPnlUsd: string;
}

export interface PnlHistory {
  ownerPubkey: string;
  period: string;
  data: PnlHistoryPoint[];
}

export type PrivatePredictOperationStatus =
  | 'pending'
  | 'withdrawing'
  | 'trading'
  | 'monitoring'
  | 'completed'
  | 'failed'
  | 'recovery_needed';

export interface PrivatePredictOperation {
  id: string;
  nonce: string;
  status: PrivatePredictOperationStatus;
  marketId: string;
  eventId: string;
  isYes: boolean;
  isBuy: boolean;
  inputAmount: number;
  contracts: number;
  maxPriceUsd: number;
  slippageBps: number;
  ephemeralPubkey: string;
  createdAt: number;
  updatedAt: number;
  error?: string;
  txSignatures: {
    withdraw?: string;
    trade?: string;
    reshield?: string;
  };
  orderPubkey?: string;
  positionPubkey?: string;
  filledContracts?: number;
  avgFillPriceUsd?: number;
  fees: {
    privacyCashFee: number;
    protocolFee: number;
    venueFee: number;
    totalFee: number;
  };
}
