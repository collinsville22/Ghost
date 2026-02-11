import { NextRequest, NextResponse } from 'next/server';

const SANCTUM_API = 'https://extra-api.sanctum.so/v1';

const SUPPORTED_LST_MINTS = [
  'J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn',
  'mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So',
  'bSo13r4TkiE4KumL71LsHTPpL2euBYLFx6h9HP3piy1',
  'jupSoLaHXQiZZTSfEWMTRRgpnyFm8f6sZdosWBjx93v',
  '5oVNBeEEQvYi1cX3ir8Dx5n1P7pdxydbGF2X4TxVusJm',
];

const LST_INFO: Record<string, { symbol: string; name: string; logo_uri: string }> = {
  'J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn': {
    symbol: 'jitoSOL',
    name: 'Jito Staked SOL',
    logo_uri: 'https://storage.googleapis.com/token-metadata/JitoSOL-256.png',
  },
  'mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So': {
    symbol: 'mSOL',
    name: 'Marinade Staked SOL',
    logo_uri: 'https://raw.githubusercontent.com/solana-labs/token-list/main/assets/mainnet/mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So/logo.png',
  },
  'bSo13r4TkiE4KumL71LsHTPpL2euBYLFx6h9HP3piy1': {
    symbol: 'bSOL',
    name: 'BlazeStake Staked SOL',
    logo_uri: 'https://raw.githubusercontent.com/solana-labs/token-list/main/assets/mainnet/bSo13r4TkiE4KumL71LsHTPpL2euBYLFx6h9HP3piy1/logo.png',
  },
  'jupSoLaHXQiZZTSfEWMTRRgpnyFm8f6sZdosWBjx93v': {
    symbol: 'jupSOL',
    name: 'Jupiter Staked SOL',
    logo_uri: 'https://static.jup.ag/jupSOL/icon.png',
  },
  '5oVNBeEEQvYi1cX3ir8Dx5n1P7pdxydbGF2X4TxVusJm': {
    symbol: 'INF',
    name: 'Sanctum Infinity',
    logo_uri: 'https://arweave.net/LPOWoY0NzlNNf9WEoVY0fHzGDy0HMHQn4KJQ9UNksWQ',
  },
};

export async function GET(request: NextRequest) {
  const lstQueryParams = SUPPORTED_LST_MINTS.map(mint => `lst=${mint}`).join('&');

  let apyData: Record<string, number> = {};
  let solValues: Record<string, string> = {};

  try {
    const [apyResponse, solValueResponse] = await Promise.all([
      fetch(`${SANCTUM_API}/apy/latest?${lstQueryParams}`, {
        method: 'GET',
        headers: { 'Accept': 'application/json' },
        next: { revalidate: 60 },
      }),
      fetch(`${SANCTUM_API}/sol-value/current?${lstQueryParams}`, {
        method: 'GET',
        headers: { 'Accept': 'application/json' },
        next: { revalidate: 60 },
      }),
    ]);

    if (apyResponse.ok) {
      const apyJson = await apyResponse.json();
      apyData = apyJson.apys || {};
    }

    if (solValueResponse.ok) {
      const solValueJson = await solValueResponse.json();
      solValues = solValueJson.solValues || {};
    }

    const supportedLsts = SUPPORTED_LST_MINTS.map((mint) => {
      const info = LST_INFO[mint];
      const apy = apyData[mint] || 0;
      const solValueLamports = solValues[mint] ? parseInt(solValues[mint]) : 1e9;
      const sol_value = solValueLamports / 1e9;

      return {
        mint,
        symbol: info?.symbol || 'Unknown',
        name: info?.name || 'Unknown LST',
        logo_uri: info?.logo_uri || '',
        decimals: 9,
        token_program: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
        sol_value,
        apy: apy * 100,
        tvl: 0,
      };
    });

    supportedLsts.sort((a, b) => b.apy - a.apy);

    return NextResponse.json({
      lsts: supportedLsts,
      timestamp: Date.now(),
    });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Failed to fetch LST data' },
      { status: 500 }
    );
  }
}
