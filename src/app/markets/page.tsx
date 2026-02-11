'use client';

import { useEffect, useCallback, useState } from 'react';
import { useWallet } from '@solana/wallet-adapter-react';
import { WalletMultiButton } from '@solana/wallet-adapter-react-ui';
import Link from 'next/link';
import Image from 'next/image';
import { usePredictionStore } from '@/store/usePredictionStore';
import {
  getJupiterPredictClient,
  formatPriceCents,
  formatVolume,
  getTimeUntilClose,
  getCategoryDisplayName,
} from '@/lib/jupiter-predict';
import type { MarketCategory, MarketFilter, PredictionEvent } from '@/types/prediction';

const CATEGORIES: MarketCategory[] = ['all', 'crypto', 'politics', 'sports', 'economics', 'tech', 'culture', 'esports'];
const FILTERS: { value: MarketFilter | null; label: string }[] = [
  { value: null, label: 'All' },
  { value: 'trending', label: 'Trending' },
  { value: 'live', label: 'Live' },
  { value: 'new', label: 'New' },
];

function EventCard({ event }: { event: PredictionEvent }) {
  const market = event.markets?.[0];
  const yesPrice = market?.pricing?.buyYesPriceUsd;
  const noPrice = market?.pricing?.buyNoPriceUsd;

  return (
    <Link
      href={`/markets/${encodeURIComponent(event.eventId)}`}
      className="block bg-white border-2 border-stone-200 hover:border-stone-900 transition-colors p-4 lg:p-5"
    >
      <div className="flex gap-4">
        {event.metadata.imageUrl && (
          <div className="flex-shrink-0 w-16 h-16 lg:w-20 lg:h-20 bg-stone-100 overflow-hidden">
            <img
              src={event.metadata.imageUrl}
              alt=""
              className="w-full h-full object-cover"
            />
          </div>
        )}
        <div className="flex-1 min-w-0">
          <div className="flex items-start justify-between gap-2">
            <h3 className="font-[family-name:var(--font-body)] text-sm lg:text-base font-medium text-stone-900 line-clamp-2">
              {event.metadata.title}
            </h3>
            {event.isLive && (
              <span className="flex-shrink-0 px-2 py-0.5 bg-green-100 text-green-800 text-xs font-medium uppercase tracking-wide">
                Live
              </span>
            )}
          </div>

          <div className="mt-2 flex items-center gap-3 text-xs text-stone-500">
            <span className="uppercase tracking-wide">{event.category}</span>
            {market && (
              <>
                <span>•</span>
                <span>{getTimeUntilClose(market.closeTime)}</span>
              </>
            )}
            <span>•</span>
            <span>{formatVolume(parseInt(event.volumeUsd) / 1_000_000)} vol</span>
          </div>

          {market && (
            <div className="mt-3 flex items-center gap-3">
              <div className="flex-1 bg-stone-100 px-3 py-2">
                <div className="text-xs text-stone-500 uppercase tracking-wide">Yes</div>
                <div className="font-[family-name:var(--font-mono)] text-lg font-semibold text-green-600">
                  {formatPriceCents(yesPrice)}
                </div>
              </div>
              <div className="flex-1 bg-stone-100 px-3 py-2">
                <div className="text-xs text-stone-500 uppercase tracking-wide">No</div>
                <div className="font-[family-name:var(--font-mono)] text-lg font-semibold text-red-600">
                  {formatPriceCents(noPrice)}
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </Link>
  );
}

export default function MarketsPage() {
  const { publicKey, connected } = useWallet();
  const {
    events,
    isLoadingEvents,
    selectedCategory,
    selectedFilter,
    positions,
    tradingActive,
    setEvents,
    setIsLoadingEvents,
    setSelectedCategory,
    setSelectedFilter,
    setPositions,
    setIsLoadingPositions,
    setTradingActive,
  } = usePredictionStore();

  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<PredictionEvent[] | null>(null);

  const client = getJupiterPredictClient();

  const loadEvents = useCallback(async () => {
    setIsLoadingEvents(true);
    try {
      const response = await client.getEvents({
        category: selectedCategory,
        filter: selectedFilter || undefined,
        includeMarkets: true,
        start: 0,
        end: 20,
      });
      setEvents(response.data || []);
    } catch {
      setEvents([]);
    } finally {
      setIsLoadingEvents(false);
    }
  }, [client, selectedCategory, selectedFilter, setEvents, setIsLoadingEvents]);

  const loadTradingStatus = useCallback(async () => {
    try {
      const status = await client.getTradingStatus();
      setTradingActive(status.trading_active);
    } catch {
    }
  }, [client, setTradingActive]);

  const loadPositions = useCallback(async () => {
    if (!publicKey) return;
    setIsLoadingPositions(true);
    try {
      const response = await client.getPositions(publicKey.toBase58());
      setPositions(response.data);
    } catch {
    } finally {
      setIsLoadingPositions(false);
    }
  }, [client, publicKey, setPositions, setIsLoadingPositions]);

  const handleSearch = useCallback(async (query: string) => {
    if (!query.trim()) {
      setSearchResults(null);
      return;
    }
    try {
      const response = await client.searchEvents(query, 10);
      setSearchResults(response.data);
    } catch {
      setSearchResults([]);
    }
  }, [client]);

  useEffect(() => {
    loadEvents();
    loadTradingStatus();
  }, [loadEvents, loadTradingStatus]);

  useEffect(() => {
    if (connected && publicKey) {
      loadPositions();
    }
  }, [connected, publicKey, loadPositions]);

  useEffect(() => {
    const timer = setTimeout(() => {
      handleSearch(searchQuery);
    }, 300);
    return () => clearTimeout(timer);
  }, [searchQuery, handleSearch]);

  const displayEvents = searchResults !== null ? searchResults : events;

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
                href="/dashboard"
                className="font-[family-name:var(--font-body)] text-sm tracking-wide uppercase text-stone-500 hover:text-stone-900 transition-colors"
              >
                Dashboard
              </Link>
              <Link
                href="/pay"
                className="font-[family-name:var(--font-body)] text-sm tracking-wide uppercase text-stone-500 hover:text-stone-900 transition-colors"
              >
                Pay
              </Link>
              <Link
                href="/swap"
                className="font-[family-name:var(--font-body)] text-sm tracking-wide uppercase text-stone-500 hover:text-stone-900 transition-colors"
              >
                Swap
              </Link>
              <Link
                href="/earn"
                className="font-[family-name:var(--font-body)] text-sm tracking-wide uppercase text-stone-500 hover:text-stone-900 transition-colors"
              >
                Earn
              </Link>
              <Link
                href="/stake"
                className="font-[family-name:var(--font-body)] text-sm tracking-wide uppercase text-stone-500 hover:text-stone-900 transition-colors"
              >
                Stake
              </Link>
              <span className="font-[family-name:var(--font-body)] text-sm font-semibold tracking-wide uppercase">
                Markets
              </span>
              <div className="flex items-center gap-2 pl-6 lg:pl-8 border-l-2 border-stone-900">
                <span className={`relative flex h-2 w-2`}>
                  <span className={`animate-ping absolute inline-flex h-full w-full rounded-full ${tradingActive ? 'bg-green-600' : 'bg-red-600'} opacity-75`} />
                  <span className={`relative inline-flex rounded-full h-2 w-2 ${tradingActive ? 'bg-green-600' : 'bg-red-600'}`} />
                </span>
                <span className="font-[family-name:var(--font-mono)] text-xs uppercase tracking-widest">
                  {tradingActive ? 'Live' : 'Paused'}
                </span>
              </div>
              <WalletMultiButton />
            </nav>
          </div>
        </div>
      </header>

      <main className="max-w-7xl mx-auto px-6 lg:px-8 py-8 lg:py-12">
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4 mb-8">
          <div>
            <p className="font-[family-name:var(--font-mono)] text-xs text-stone-500 uppercase tracking-widest mb-1">
              Jupiter Predict
            </p>
            <h1 className="font-[family-name:var(--font-display)] text-3xl lg:text-4xl font-bold tracking-tight">
              Markets
            </h1>
          </div>

          <div className="relative">
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search markets..."
              className="w-full lg:w-80 px-4 py-2 bg-white border-2 border-stone-200 focus:border-stone-900 outline-none font-[family-name:var(--font-body)] text-sm"
            />
            {searchQuery && (
              <button
                onClick={() => setSearchQuery('')}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-stone-400 hover:text-stone-600"
              >
                ×
              </button>
            )}
          </div>
        </div>

        {connected && positions.length > 0 && (
          <div className="mb-8 p-4 bg-white border-2 border-stone-900">
            <div className="flex items-center justify-between">
              <div>
                <h2 className="font-[family-name:var(--font-body)] text-sm font-semibold uppercase tracking-wide">
                  Your Positions
                </h2>
                <p className="text-sm text-stone-500 mt-1">
                  {positions.length} active position{positions.length !== 1 ? 's' : ''}
                </p>
              </div>
              <Link
                href="/markets/positions"
                className="px-4 py-2 bg-stone-900 text-white text-sm font-medium hover:bg-stone-800 transition-colors"
              >
                View All
              </Link>
            </div>
          </div>
        )}

        <div className="flex flex-col lg:flex-row lg:items-center gap-4 mb-6">
          <div className="flex flex-wrap gap-2">
            {CATEGORIES.map((category) => (
              <button
                key={category}
                onClick={() => {
                  setSelectedCategory(category);
                  setSearchResults(null);
                  setSearchQuery('');
                }}
                className={`px-3 py-1.5 text-sm font-medium uppercase tracking-wide transition-colors ${
                  selectedCategory === category
                    ? 'bg-stone-900 text-white'
                    : 'bg-white border border-stone-200 text-stone-600 hover:border-stone-400'
                }`}
              >
                {getCategoryDisplayName(category)}
              </button>
            ))}
          </div>

          <div className="flex gap-2 lg:ml-auto">
            {FILTERS.map((filter) => (
              <button
                key={filter.value || 'all'}
                onClick={() => {
                  setSelectedFilter(filter.value);
                  setSearchResults(null);
                  setSearchQuery('');
                }}
                className={`px-3 py-1.5 text-sm font-medium transition-colors ${
                  selectedFilter === filter.value
                    ? 'bg-stone-900 text-white'
                    : 'bg-white border border-stone-200 text-stone-600 hover:border-stone-400'
                }`}
              >
                {filter.label}
              </button>
            ))}
          </div>
        </div>

        {isLoadingEvents ? (
          <div className="grid gap-4 lg:grid-cols-2">
            {[...Array(6)].map((_, i) => (
              <div key={i} className="bg-white border-2 border-stone-200 p-5 animate-pulse">
                <div className="flex gap-4">
                  <div className="w-20 h-20 bg-stone-200" />
                  <div className="flex-1">
                    <div className="h-4 bg-stone-200 w-3/4 mb-2" />
                    <div className="h-3 bg-stone-200 w-1/2 mb-4" />
                    <div className="flex gap-3">
                      <div className="flex-1 h-12 bg-stone-200" />
                      <div className="flex-1 h-12 bg-stone-200" />
                    </div>
                  </div>
                </div>
              </div>
            ))}
          </div>
        ) : displayEvents.length === 0 ? (
          <div className="text-center py-12">
            <p className="text-stone-500">
              {searchQuery ? 'No markets found for your search.' : 'No markets available.'}
            </p>
          </div>
        ) : (
          <div className="grid gap-4 lg:grid-cols-2">
            {displayEvents.map((event) => (
              <EventCard key={event.eventId} event={event} />
            ))}
          </div>
        )}

        <div className="mt-12 text-center">
          <p className="text-xs text-stone-400">
            Powered by{' '}
            <a
              href="https://jup.ag/prediction"
              target="_blank"
              rel="noopener noreferrer"
              className="text-stone-500 hover:text-stone-700 underline"
            >
              Jupiter Predict
            </a>
          </p>
        </div>
      </main>
    </div>
  );
}
