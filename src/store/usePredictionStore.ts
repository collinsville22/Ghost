import { create } from 'zustand';
import type { PredictionEvent, Position, Order, MarketCategory, MarketFilter } from '@/types/prediction';

interface PredictionState {
  events: PredictionEvent[];
  isLoadingEvents: boolean;
  selectedCategory: MarketCategory;
  selectedFilter: MarketFilter | null;
  positions: Position[];
  orders: Order[];
  isLoadingPositions: boolean;
  isLoadingOrders: boolean;
  tradingActive: boolean;
  setEvents: (events: PredictionEvent[]) => void;
  setIsLoadingEvents: (loading: boolean) => void;
  setSelectedCategory: (category: MarketCategory) => void;
  setSelectedFilter: (filter: MarketFilter | null) => void;
  setPositions: (positions: Position[]) => void;
  setOrders: (orders: Order[]) => void;
  setIsLoadingPositions: (loading: boolean) => void;
  setIsLoadingOrders: (loading: boolean) => void;
  setTradingActive: (active: boolean) => void;
  clearUserData: () => void;
}

export const usePredictionStore = create<PredictionState>((set) => ({
  events: [],
  isLoadingEvents: false,
  selectedCategory: 'all',
  selectedFilter: null,
  positions: [],
  orders: [],
  isLoadingPositions: false,
  isLoadingOrders: false,
  tradingActive: true,
  setEvents: (events) => set({ events }),
  setIsLoadingEvents: (isLoadingEvents) => set({ isLoadingEvents }),
  setSelectedCategory: (selectedCategory) => set({ selectedCategory }),
  setSelectedFilter: (selectedFilter) => set({ selectedFilter }),
  setPositions: (positions) => set({ positions }),
  setOrders: (orders) => set({ orders }),
  setIsLoadingPositions: (isLoadingPositions) => set({ isLoadingPositions }),
  setIsLoadingOrders: (isLoadingOrders) => set({ isLoadingOrders }),
  setTradingActive: (tradingActive) => set({ tradingActive }),
  clearUserData: () => set({ positions: [], orders: [] }),
}));
