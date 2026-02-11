import { Token } from '@/types';

export type { Token };

export const SOL_MINT = 'So11111111111111111111111111111111111111112';
export const USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
export const USDT_MINT = 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB';
export const WSOL_MINT = SOL_MINT;

export const SUPPORTED_TOKENS: Token[] = [
  {
    symbol: 'SOL',
    name: 'Solana',
    decimals: 9,
    mintAddress: 'So11111111111111111111111111111111111111112',
    iconUrl: '/tokens/sol.svg',
    minDeposit: 0.01,
    minWithdraw: 0.01,
    depositFeeRate: 0,
    withdrawFeeRate: 0.0035,
    rentFee: 0.006,
  },
  {
    symbol: 'USDC',
    name: 'USD Coin',
    decimals: 6,
    mintAddress: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
    iconUrl: '/tokens/usdc.svg',
    minDeposit: 2,
    minWithdraw: 2,
    depositFeeRate: 0,
    withdrawFeeRate: 0.0035,
    rentFee: 0.78,
  },
  {
    symbol: 'USDT',
    name: 'Tether USD',
    decimals: 6,
    mintAddress: 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB',
    iconUrl: '/tokens/usdt.svg',
    minDeposit: 2,
    minWithdraw: 2,
    depositFeeRate: 0,
    withdrawFeeRate: 0.0035,
    rentFee: 0.78,
  },
  {
    symbol: 'ZEC',
    name: 'Zcash',
    decimals: 8,
    mintAddress: 'A7bdiYdS5GjqGFtxf17ppRHtDKPkkRqbKtR27dxvQXaS',
    iconUrl: '/tokens/zec.svg',
    minDeposit: 0.01,
    minWithdraw: 0.01,
    depositFeeRate: 0,
    withdrawFeeRate: 0.0035,
    rentFee: 0.0022,
  },
  {
    symbol: 'ORE',
    name: 'Ore',
    decimals: 11,
    mintAddress: 'oreoU2P8bN6jkk3jbaiVxYnG1dCXcYxwhwyK9jSybcp',
    iconUrl: '/tokens/ore.svg',
    minDeposit: 0.02,
    minWithdraw: 0.02,
    depositFeeRate: 0,
    withdrawFeeRate: 0.0035,
    rentFee: 0.0078,
  },
  {
    symbol: 'STORE',
    name: 'Store',
    decimals: 11,
    mintAddress: 'sTorERYB6xAZ1SSbwpK3zoK2EEwbBrc7TZAzg1uCGiH',
    iconUrl: '/tokens/store.svg',
    minDeposit: 0.02,
    minWithdraw: 0.02,
    depositFeeRate: 0,
    withdrawFeeRate: 0.0035,
    rentFee: 0.0077,
  },
];

export function getTokenBySymbol(symbol: string): Token | undefined {
  return SUPPORTED_TOKENS.find(t => t.symbol.toLowerCase() === symbol.toLowerCase());
}

export function getTokenByMint(mintAddress: string): Token | undefined {
  return SUPPORTED_TOKENS.find(t => t.mintAddress === mintAddress);
}

export function formatTokenAmount(amount: number, decimals: number, maxDecimals = 6): string {
  if (amount === 0) return '0';

  const formatted = amount.toFixed(maxDecimals);
  const parts = formatted.split('.');

  if (parts.length === 1) return parts[0];

  const integerPart = parts[0];
  let decimalPart = parts[1].replace(/0+$/, '');

  if (!decimalPart) return integerPart;

  return `${integerPart}.${decimalPart}`;
}

export function parseTokenAmount(input: string, decimals: number): number {
  const cleaned = input.replace(/[^0-9.]/g, '');
  const parts = cleaned.split('.');

  if (parts.length > 2) return 0;

  let result = parts[0] || '0';
  if (parts.length === 2) {
    result += '.' + parts[1].slice(0, decimals);
  }

  return parseFloat(result) || 0;
}

export function toBaseUnits(amount: number, decimals: number): number {
  return Math.floor(amount * Math.pow(10, decimals));
}

export function fromBaseUnits(baseUnits: number, decimals: number): number {
  return baseUnits / Math.pow(10, decimals);
}

export function calculateWithdrawFee(amount: number, token: Token): number {
  const percentFee = amount * token.withdrawFeeRate;
  const totalFee = percentFee + token.rentFee;
  return totalFee;
}

export function calculateNetWithdraw(amount: number, token: Token): number {
  const fee = calculateWithdrawFee(amount, token);
  return Math.max(0, amount - fee);
}
