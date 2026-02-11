'use client';

import { ReactNode } from 'react';
import { WalletProvider } from './WalletProvider';

interface Props {
  children: ReactNode;
}

export function Providers({ children }: Props) {
  return <WalletProvider>{children}</WalletProvider>;
}
