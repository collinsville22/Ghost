'use client';

import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { Token, PrivateBalance, TransactionState, GhostConfig } from '@/types';
import { SUPPORTED_TOKENS } from '@/lib/tokens';

interface GhostState {
  selectedToken: Token;
  privateBalances: Record<string, PrivateBalance>;
  isLoadingBalances: boolean;
  config: GhostConfig | null;
  transactionState: TransactionState;
  showBalances: boolean;
  setSelectedToken: (token: Token) => void;
  setPrivateBalances: (balances: Record<string, PrivateBalance>) => void;
  updatePrivateBalance: (symbol: string, balance: PrivateBalance) => void;
  setIsLoadingBalances: (loading: boolean) => void;
  setConfig: (config: GhostConfig) => void;
  setTransactionState: (state: TransactionState) => void;
  resetTransactionState: () => void;
  toggleShowBalances: () => void;
  clearBalances: () => void;
}

const initialTransactionState: TransactionState = {
  status: 'idle',
  message: '',
};

export const useGhostStore = create<GhostState>()(
  persist(
    (set) => ({
      selectedToken: SUPPORTED_TOKENS[0],
      privateBalances: {},
      isLoadingBalances: false,
      config: null,
      transactionState: initialTransactionState,
      showBalances: true,
      setSelectedToken: (token) => set({ selectedToken: token }),
      setPrivateBalances: (balances) => set({ privateBalances: balances }),
      updatePrivateBalance: (symbol, balance) =>
        set((state) => ({
          privateBalances: {
            ...state.privateBalances,
            [symbol]: balance,
          },
        })),
      setIsLoadingBalances: (loading) => set({ isLoadingBalances: loading }),
      setConfig: (config) => set({ config }),
      setTransactionState: (transactionState) => set({ transactionState }),
      resetTransactionState: () => set({ transactionState: initialTransactionState }),
      toggleShowBalances: () => set((state) => ({ showBalances: !state.showBalances })),
      clearBalances: () => set({ privateBalances: {} }),
    }),
    {
      name: 'ghost-storage',
      partialize: (state) => ({
        showBalances: state.showBalances,
      }),
    }
  )
);
