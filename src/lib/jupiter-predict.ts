import type {
  PredictionEvent,
  Market,
  Position,
  Order,
  CreateOrderRequest,
  CreateOrderResponse,
  ClaimPositionResponse,
  TradingStatus,
  HistoryEvent,
  Profile,
  LeaderboardEntry,
  Pagination,
  MarketCategory,
  MarketFilter,
  Orderbook,
  OrderbookResponse,
  OrderbookLevel,
  Trade,
  OrderStatus,
  VaultInfo,
  PnlHistory,
} from '@/types/prediction';

const JUPITER_PREDICT_API = 'https://prediction-market-api.jup.ag';
const LOCAL_PROXY_API = '/api/predict';

const isBrowser = typeof window !== 'undefined';

interface GetEventsOptions {
  category?: MarketCategory;
  subcategory?: string;
  filter?: MarketFilter;
  sortBy?: 'volume' | 'beginAt';
  sortDirection?: 'asc' | 'desc';
  includeMarkets?: boolean;
  start?: number;
  end?: number;
}

interface GetPositionsOptions {
  marketId?: string;
  isYes?: boolean;
  start?: number;
  end?: number;
}

interface GetHistoryOptions {
  positionPubkey?: string;
  start?: number;
  end?: number;
}

interface GetLeaderboardOptions {
  period?: 'all_time' | 'weekly' | 'monthly';
  metric?: 'pnl' | 'volume' | 'win_rate';
  limit?: number;
}

interface GetTradesOptions {
  marketId?: string;
  eventId?: string;
  start?: number;
  end?: number;
}

interface LeaderboardResponse {
  data: LeaderboardEntry[];
  summary: Record<string, unknown>;
}

type ProxyPathPrefix =
  | '/api/v1/events'
  | '/api/v1/trades'
  | '/api/v1/positions'
  | '/api/v1/orders'
  | '/api/v1/trading-status'
  | '/api/v1/orderbook';

const PROXY_PATH_MAP: Record<ProxyPathPrefix, string> = {
  '/api/v1/events': `${LOCAL_PROXY_API}/events`,
  '/api/v1/trades': `${LOCAL_PROXY_API}/trades`,
  '/api/v1/positions': `${LOCAL_PROXY_API}/positions`,
  '/api/v1/orders': `${LOCAL_PROXY_API}/orders`,
  '/api/v1/trading-status': `${LOCAL_PROXY_API}/trading-status`,
  '/api/v1/orderbook': `${LOCAL_PROXY_API}/orderbook`,
};

export class JupiterPredictClient {
  private baseUrl: string;
  private useProxy: boolean;

  constructor(baseUrl: string = JUPITER_PREDICT_API, useProxy: boolean = isBrowser) {
    this.baseUrl = baseUrl;
    this.useProxy = useProxy;
  }

  private resolveUrl(path: string): string {
    if (!this.useProxy) {
      return `${this.baseUrl}${path}`;
    }

    for (const [prefix, replacement] of Object.entries(PROXY_PATH_MAP)) {
      if (path.startsWith(prefix)) {
        return path.replace(prefix, replacement);
      }
    }

    return `${this.baseUrl}${path}`;
  }

  private async fetch<T>(path: string, options?: RequestInit): Promise<T> {
    const url = this.resolveUrl(path);

    const response = await fetch(url, {
      ...options,
      headers: {
        'Accept': 'application/json',
        'Content-Type': 'application/json',
        ...options?.headers,
      },
    });

    if (!response.ok) {
      const errorText = await response.text();
      throw new Error(`Jupiter Predict API error (${response.status}): ${errorText}`);
    }

    return response.json();
  }

  async getEvents(options: GetEventsOptions = {}): Promise<{ data: PredictionEvent[]; pagination: Pagination }> {
    const params = new URLSearchParams();

    if (options.category && options.category !== 'all') {
      params.append('category', options.category);
    }
    if (options.subcategory) params.append('subcategory', options.subcategory);
    if (options.filter) params.append('filter', options.filter);
    if (options.sortBy) params.append('sortBy', options.sortBy);
    if (options.sortDirection) params.append('sortDirection', options.sortDirection);
    if (options.includeMarkets !== undefined) params.append('includeMarkets', String(options.includeMarkets));
    if (options.start !== undefined) params.append('start', String(options.start));
    if (options.end !== undefined) params.append('end', String(options.end));

    return this.fetch(`/api/v1/events?${params.toString()}`);
  }

  async getEvent(eventId: string, includeMarkets = true): Promise<PredictionEvent> {
    const params = new URLSearchParams({ includeMarkets: String(includeMarkets) });
    return this.fetch(`/api/v1/events/${encodeURIComponent(eventId)}?${params.toString()}`);
  }

  async searchEvents(query: string, limit = 10): Promise<{ data: PredictionEvent[] }> {
    const params = new URLSearchParams({ query, limit: String(limit) });
    return this.fetch(`/api/v1/events/search?${params.toString()}`);
  }

  async getSuggestedEvents(pubkey: string): Promise<{ data: PredictionEvent[] }> {
    return this.fetch(`/api/v1/events/suggested/${pubkey}`);
  }

  async getMarket(marketId: string): Promise<Market> {
    return this.fetch(`/api/v1/markets/${encodeURIComponent(marketId)}`);
  }

  async getEventMarkets(eventId: string, start = 0, end = 50): Promise<{ data: Market[]; pagination: Pagination }> {
    const params = new URLSearchParams({ start: String(start), end: String(end) });
    return this.fetch(`/api/v1/events/${encodeURIComponent(eventId)}/markets?${params.toString()}`);
  }

  async getOrderbookRaw(marketId: string): Promise<OrderbookResponse> {
    return this.fetch(`/api/v1/orderbook/${encodeURIComponent(marketId)}`);
  }

  async getOrderbook(marketId: string): Promise<Orderbook> {
    const raw = await this.getOrderbookRaw(marketId);
    return parseOrderbook(marketId, raw);
  }

  async getTradingStatus(): Promise<TradingStatus> {
    return this.fetch('/api/v1/trading-status');
  }

  async getOrders(ownerPubkey: string, start = 0, end = 50): Promise<{ data: Order[]; pagination: Pagination }> {
    const params = new URLSearchParams({
      ownerPubkey,
      start: String(start),
      end: String(end),
    });
    return this.fetch(`/api/v1/orders?${params.toString()}`);
  }

  async getOrder(orderPubkey: string): Promise<Order> {
    return this.fetch(`/api/v1/orders/${orderPubkey}`);
  }

  async createOrder(request: CreateOrderRequest): Promise<CreateOrderResponse> {
    return this.fetch('/api/v1/orders', {
      method: 'POST',
      body: JSON.stringify(request),
    });
  }

  async cancelOrder(ownerPubkey: string, orderPubkey: string): Promise<{ transaction: string }> {
    return this.fetch('/api/v1/orders', {
      method: 'DELETE',
      body: JSON.stringify({ ownerPubkey, orderPubkey }),
    });
  }

  async cancelAllOrders(
    ownerPubkey: string,
    statuses?: ('pending' | 'filled' | 'failed')[]
  ): Promise<{ data: Record<string, unknown>[] }> {
    return this.fetch('/api/v1/orders/close-all', {
      method: 'DELETE',
      body: JSON.stringify({ ownerPubkey, statuses }),
    });
  }

  async getPositions(
    ownerPubkey: string,
    options: GetPositionsOptions = {}
  ): Promise<{ data: Position[]; pagination: Pagination }> {
    const params = new URLSearchParams({ ownerPubkey });
    if (options.marketId) params.append('marketId', options.marketId);
    if (options.isYes !== undefined) params.append('isYes', String(options.isYes));
    if (options.start !== undefined) params.append('start', String(options.start));
    if (options.end !== undefined) params.append('end', String(options.end));

    return this.fetch(`/api/v1/positions?${params.toString()}`);
  }

  async getPosition(positionPubkey: string): Promise<Position> {
    return this.fetch(`/api/v1/positions/${positionPubkey}`);
  }

  async closePosition(
    positionPubkey: string,
    ownerPubkey: string,
    minSellPriceUsd: number | string
  ): Promise<CreateOrderResponse> {
    return this.fetch(`/api/v1/positions/${positionPubkey}`, {
      method: 'DELETE',
      body: JSON.stringify({ ownerPubkey, minSellPriceUsd }),
    });
  }

  async closeAllPositions(
    ownerPubkey: string,
    minSellPriceSlippageBps = 100
  ): Promise<{ data: (CreateOrderResponse | ClaimPositionResponse)[] }> {
    return this.fetch('/api/v1/positions', {
      method: 'DELETE',
      body: JSON.stringify({ ownerPubkey, minSellPriceSlippageBps }),
    });
  }

  async claimPosition(positionPubkey: string, ownerPubkey: string): Promise<ClaimPositionResponse> {
    return this.fetch(`/api/v1/positions/${positionPubkey}/claim`, {
      method: 'POST',
      body: JSON.stringify({ ownerPubkey }),
    });
  }

  async getHistory(
    ownerPubkey: string,
    options: GetHistoryOptions = {}
  ): Promise<{ data: HistoryEvent[]; pagination: Pagination }> {
    const params = new URLSearchParams({ ownerPubkey });
    if (options.positionPubkey) params.append('positionPubkey', options.positionPubkey);
    if (options.start !== undefined) params.append('start', String(options.start));
    if (options.end !== undefined) params.append('end', String(options.end));

    return this.fetch(`/api/v1/history?${params.toString()}`);
  }

  async getProfile(ownerPubkey: string): Promise<Profile> {
    return this.fetch(`/api/v1/profiles/${ownerPubkey}`);
  }

  async getLeaderboard(options: GetLeaderboardOptions = {}): Promise<LeaderboardResponse> {
    const params = new URLSearchParams();
    if (options.period) params.append('period', options.period);
    if (options.metric) params.append('metric', options.metric);
    if (options.limit) params.append('limit', String(options.limit));

    return this.fetch(`/api/v1/leaderboards?${params.toString()}`);
  }

  async getOrderStatus(orderPubkey: string): Promise<OrderStatus> {
    return this.fetch(`/api/v1/orders/status/${orderPubkey}`);
  }

  async pollOrderStatus(
    orderPubkey: string,
    maxAttempts = 30,
    intervalMs = 2000,
    onProgress?: (status: Order) => void
  ): Promise<Order> {
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const order = await this.getOrder(orderPubkey);

      if (onProgress) {
        onProgress(order);
      }

      if (order.status === 'filled' || order.status === 'failed') {
        return order;
      }

      await new Promise(resolve => setTimeout(resolve, intervalMs));
    }

    throw new Error(`Order polling timed out after ${maxAttempts} attempts for order ${orderPubkey}`);
  }

  async getTrades(options: GetTradesOptions = {}): Promise<{ data: Trade[]; pagination: Pagination }> {
    const params = new URLSearchParams();
    if (options.marketId) params.append('marketId', options.marketId);
    if (options.eventId) params.append('eventId', options.eventId);
    if (options.start !== undefined) params.append('start', String(options.start));
    if (options.end !== undefined) params.append('end', String(options.end));

    return this.fetch(`/api/v1/trades?${params.toString()}`);
  }

  async getPnlHistory(
    ownerPubkey: string,
    period: 'day' | 'week' | 'month' | 'all' = 'week'
  ): Promise<PnlHistory> {
    const params = new URLSearchParams({ period });
    return this.fetch(`/api/v1/profiles/${ownerPubkey}/pnl-history?${params.toString()}`);
  }

  async getVaultInfo(): Promise<VaultInfo> {
    return this.fetch('/api/v1/vault-info');
  }

  async getForecast(marketId?: string): Promise<Record<string, unknown>> {
    const params = marketId ? new URLSearchParams({ marketId }) : new URLSearchParams();
    return this.fetch(`/api/v1/forecast?${params.toString()}`);
  }
}

let clientInstance: JupiterPredictClient | null = null;

export function getJupiterPredictClient(): JupiterPredictClient {
  if (!clientInstance) {
    clientInstance = new JupiterPredictClient();
  }
  return clientInstance;
}

function computeCumulativeTotals(levels: OrderbookLevel[]): void {
  let cumulative = 0;
  for (const level of levels) {
    cumulative += level.size;
    level.total = cumulative;
  }
}

export function parseOrderbook(marketId: string, raw: OrderbookResponse): Orderbook {
  const yesBids: OrderbookLevel[] = (raw.yes || [])
    .map(([priceCents, size]) => ({
      priceCents,
      price: priceCents * 10_000,
      size,
      total: 0,
    }))
    .sort((a, b) => b.price - a.price);

  const noBids: OrderbookLevel[] = (raw.no || [])
    .map(([priceCents, size]) => ({
      priceCents,
      price: priceCents * 10_000,
      size,
      total: 0,
    }))
    .sort((a, b) => b.price - a.price);

  const yesAsks: OrderbookLevel[] = noBids
    .map((level) => ({
      priceCents: 100 - level.priceCents,
      price: (100 - level.priceCents) * 10_000,
      size: level.size,
      total: 0,
    }))
    .filter((l) => l.priceCents > 0)
    .sort((a, b) => a.price - b.price);

  const noAsks: OrderbookLevel[] = yesBids
    .map((level) => ({
      priceCents: 100 - level.priceCents,
      price: (100 - level.priceCents) * 10_000,
      size: level.size,
      total: 0,
    }))
    .filter((l) => l.priceCents > 0)
    .sort((a, b) => a.price - b.price);

  computeCumulativeTotals(yesBids);
  computeCumulativeTotals(yesAsks);
  computeCumulativeTotals(noBids);
  computeCumulativeTotals(noAsks);

  const bestYesBid = yesBids.length > 0 ? yesBids[0].price : null;
  const bestYesAsk = yesAsks.length > 0 ? yesAsks[0].price : null;
  const bestNoBid = noBids.length > 0 ? noBids[0].price : null;
  const bestNoAsk = noAsks.length > 0 ? noAsks[0].price : null;

  return {
    marketId,
    yesBids,
    yesAsks,
    noBids,
    noAsks,
    bestYesBid,
    bestYesAsk,
    bestNoBid,
    bestNoAsk,
    yesSpread: bestYesAsk !== null && bestYesBid !== null ? bestYesAsk - bestYesBid : 0,
    noSpread: bestNoAsk !== null && bestNoBid !== null ? bestNoAsk - bestNoBid : 0,
    lastUpdate: Date.now(),
  };
}

export function getOrderbookBuyPrice(orderbook: Orderbook, isYes: boolean): number | null {
  return isYes ? orderbook.bestYesAsk : orderbook.bestNoAsk;
}

export function getOrderbookSellPrice(orderbook: Orderbook, isYes: boolean): number | null {
  return isYes ? orderbook.bestYesBid : orderbook.bestNoBid;
}

export function microUsdToPrice(microUsd: number | null): number {
  if (microUsd === null) return 0;
  return microUsd / 1_000_000;
}

export function formatPricePercent(price: number): string {
  return `${Math.round(price * 100)}%`;
}

export function formatPriceCents(microUsd: number | null | undefined): string {
  if (microUsd === null || microUsd === undefined) return '—';
  const cents = Math.round(microUsd / 10_000);
  return `${cents}¢`;
}

export function formatVolume(volume: number): string {
  if (volume >= 1_000_000_000) return `$${(volume / 1_000_000_000).toFixed(1)}B`;
  if (volume >= 1_000_000) return `$${(volume / 1_000_000).toFixed(1)}M`;
  if (volume >= 1_000) return `$${(volume / 1_000).toFixed(1)}K`;
  return `$${volume.toFixed(0)}`;
}

export function formatMicroUsd(microUsd: string | number): string {
  const value = typeof microUsd === 'string' ? parseInt(microUsd, 10) : microUsd;
  const dollars = value / 1_000_000;
  if (dollars >= 1000) return `$${(dollars / 1000).toFixed(1)}K`;
  if (dollars >= 1) return `$${dollars.toFixed(2)}`;
  return `$${dollars.toFixed(4)}`;
}

export function getTimeUntilClose(closeTime: number): string {
  const now = Date.now() / 1000;
  const diff = closeTime - now;

  if (diff <= 0) return 'Closed';

  const days = Math.floor(diff / 86400);
  const hours = Math.floor((diff % 86400) / 3600);
  const minutes = Math.floor((diff % 3600) / 60);

  if (days > 30) return `${Math.floor(days / 30)}mo`;
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${minutes}m`;
  return `${minutes}m`;
}

const CATEGORY_DISPLAY_NAMES: Record<string, string> = {
  all: 'All',
  crypto: 'Crypto',
  sports: 'Sports',
  politics: 'Politics',
  esports: 'Esports',
  culture: 'Culture',
  economics: 'Economics',
  tech: 'Tech',
};

export function getCategoryDisplayName(category: string): string {
  return CATEGORY_DISPLAY_NAMES[category] || category;
}
