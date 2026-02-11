'use client';

import { useMemo, useEffect, useCallback, ReactNode, useRef } from 'react';
import { ConnectionProvider, WalletProvider as SolanaWalletProvider, useWallet } from '@solana/wallet-adapter-react';
import { WalletModalProvider } from '@solana/wallet-adapter-react-ui';
import { PhantomWalletAdapter, SolflareWalletAdapter } from '@solana/wallet-adapter-wallets';
import { clusterApiUrl } from '@solana/web3.js';

import '@solana/wallet-adapter-react-ui/styles.css';

interface Props {
  children: ReactNode;
}

async function clearGhostClientSafe() {
  if (typeof window === 'undefined') return;
  try {
    const { clearGhostClient } = await import('@/lib/ghost-client');
    clearGhostClient();
  } catch {
  }
}

function WalletCleanupHandler({ children }: { children: ReactNode }) {
  const { connected, publicKey } = useWallet();
  const prevConnectedRef = useRef(connected);
  const prevPublicKeyRef = useRef(publicKey?.toString());

  useEffect(() => {
    if (prevConnectedRef.current && !connected) {
      clearGhostClientSafe();
    }
    prevConnectedRef.current = connected;
  }, [connected]);

  useEffect(() => {
    const currentKey = publicKey?.toString();
    if (prevPublicKeyRef.current && prevPublicKeyRef.current !== currentKey) {
      clearGhostClientSafe();
    }
    prevPublicKeyRef.current = currentKey;
  }, [publicKey]);

  return <>{children}</>;
}

export function WalletProvider({ children }: Props) {
  const endpoint = useMemo(() => {
    const rpcUrl = process.env.NEXT_PUBLIC_SOLANA_RPC_URL;
    return rpcUrl || clusterApiUrl('mainnet-beta');
  }, []);

  const wallets = useMemo(() => [
    new PhantomWalletAdapter(),
    new SolflareWalletAdapter(),
  ], []);

  const onError = useCallback(() => {
  }, []);

  return (
    <ConnectionProvider endpoint={endpoint}>
      <SolanaWalletProvider
        wallets={wallets}
        autoConnect
        onError={onError}
        localStorageKey="ghost-wallet"
      >
        <WalletModalProvider>
          <WalletCleanupHandler>{children}</WalletCleanupHandler>
        </WalletModalProvider>
      </SolanaWalletProvider>
    </ConnectionProvider>
  );
}
