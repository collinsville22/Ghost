import { GhostConfig } from '@/types';

const API_BASE_URL = typeof window !== 'undefined' ? '/api/privacy' : 'https://api3.privacycash.org';

export async function fetchGhostConfig(): Promise<GhostConfig> {
  try {
    const response = await fetch(`${API_BASE_URL}/config`, {
      next: { revalidate: 300 },
    });

    if (!response.ok) {
      throw new Error('Failed to fetch config');
    }

    const data = await response.json();

    return {
      withdrawFeeRate: data.withdraw_fee_rate || 0.0035,
      depositFeeRate: data.deposit_fee_rate || 0,
      rentFees: data.rent_fees || {},
      minWithdraw: data.min_withdraw || {},
      tokenPrices: data.prices || {},
    };
  } catch {
    return {
      withdrawFeeRate: 0.0035,
      depositFeeRate: 0,
      rentFees: {
        sol: 0.006,
        usdc: 0.78,
        usdt: 0.78,
        zec: 0.0022,
        ore: 0.0078,
        store: 0.0077,
      },
      minWithdraw: {
        sol: 0.01,
        usdc: 2,
        usdt: 2,
        zec: 0.01,
        ore: 0.02,
        store: 0.02,
      },
      tokenPrices: {},
    };
  }
}

export async function fetchTokenPrice(symbol: string): Promise<number> {
  try {
    const config = await fetchGhostConfig();
    return config.tokenPrices[symbol.toLowerCase()] || 0;
  } catch {
    return 0;
  }
}

export async function fetchMerkleRoot(tokenName?: string): Promise<{ root: string; nextIndex: number }> {
  let url = `${API_BASE_URL}/merkle/root`;
  if (tokenName) {
    url += `?token=${tokenName}`;
  }

  const response = await fetch(url);
  if (!response.ok) {
    throw new Error('Failed to fetch merkle root');
  }

  return await response.json();
}

export async function fetchPoolStats(): Promise<{
  totalDeposits: number;
  totalWithdrawals: number;
  uniqueUsers: number;
}> {
  try {
    const response = await fetch(`${API_BASE_URL}/stats`, {
      next: { revalidate: 60 },
    });

    if (!response.ok) {
      throw new Error('Failed to fetch pool stats');
    }

    return await response.json();
  } catch {
    return {
      totalDeposits: 0,
      totalWithdrawals: 0,
      uniqueUsers: 0,
    };
  }
}
