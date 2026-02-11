import { NextResponse } from 'next/server';
import { privacyConfig } from '@/lib/config';

interface PrivacyCashConfig {
  withdrawFeeRate: number;
  depositFeeRate: number;
  rentFees: Record<string, number>;
  minWithdraw: Record<string, number>;
  minDeposit: Record<string, number>;
  supportedTokens: string[];
  relayerPubkey?: string;
  merkleTreePubkey?: string;
}

const DEFAULT_CONFIG: PrivacyCashConfig = {
  withdrawFeeRate: 0.0035,
  depositFeeRate: 0,
  rentFees: {
    SOL: 0.006,
    USDC: 0.78,
    USDT: 0.78,
    ZEC: 0.0022,
    ORE: 0.0078,
    STORE: 0.0077,
  },
  minWithdraw: {
    SOL: 0.01,
    USDC: 2,
    USDT: 2,
    ZEC: 0.01,
    ORE: 0.02,
    STORE: 0.02,
  },
  minDeposit: {
    SOL: 0.01,
    USDC: 2,
    USDT: 2,
    ZEC: 0.01,
    ORE: 0.02,
    STORE: 0.02,
  },
  supportedTokens: ['SOL', 'USDC', 'USDT', 'ZEC', 'ORE', 'STORE'],
};

let cachedConfig: PrivacyCashConfig | null = null;
let cacheTimestamp = 0;
const CACHE_DURATION = 5 * 60 * 1000;

export async function GET() {
  const now = Date.now();

  if (cachedConfig && now - cacheTimestamp < CACHE_DURATION) {
    return NextResponse.json(cachedConfig);
  }

  try {
    const response = await fetch(`${privacyConfig.relayerUrl}/config`, {
      headers: { 'Accept': 'application/json' },
      next: { revalidate: 300 },
    });

    if (!response.ok) {
      throw new Error(`API responded with status ${response.status}`);
    }

    const data = await response.json();

    cachedConfig = {
      withdrawFeeRate: data.withdrawFeeRate ?? DEFAULT_CONFIG.withdrawFeeRate,
      depositFeeRate: data.depositFeeRate ?? DEFAULT_CONFIG.depositFeeRate,
      rentFees: data.rentFees ?? DEFAULT_CONFIG.rentFees,
      minWithdraw: data.minWithdraw ?? DEFAULT_CONFIG.minWithdraw,
      minDeposit: data.minDeposit ?? DEFAULT_CONFIG.minDeposit,
      supportedTokens: data.supportedTokens ?? DEFAULT_CONFIG.supportedTokens,
      relayerPubkey: data.relayerPubkey,
      merkleTreePubkey: data.merkleTreePubkey,
    };
    cacheTimestamp = now;

    return NextResponse.json(cachedConfig);
  } catch {
    return NextResponse.json(DEFAULT_CONFIG);
  }
}
