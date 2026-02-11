import path from 'path';

interface PrivacyConfig {
  rpcUrl: string;
  relayerUrl: string;
  circuitBasePath: string;
  maxWithdrawRetries: number;
  retryDelayMs: number;
  requestTimeoutMs: number;
  cacheDirectory: string;
}

interface AppConfig {
  nodeEnv: string;
  isProduction: boolean;
  isDevelopment: boolean;
  logLevel: string;
}

function getOptionalEnv(key: string, defaultValue: string): string {
  return process.env[key] || defaultValue;
}

export const appConfig: AppConfig = {
  nodeEnv: getOptionalEnv('NODE_ENV', 'development'),
  isProduction: process.env.NODE_ENV === 'production',
  isDevelopment: process.env.NODE_ENV !== 'production',
  logLevel: getOptionalEnv('LOG_LEVEL', 'info'),
};

export const privacyConfig: PrivacyConfig = {
  rpcUrl: getOptionalEnv(
    'NEXT_PUBLIC_SOLANA_RPC_URL',
    'https://api.mainnet-beta.solana.com'
  ),
  relayerUrl: getOptionalEnv(
    'RELAYER_API_URL',
    'https://api3.privacycash.org'
  ),
  circuitBasePath: path.join(
    process.cwd(),
    'node_modules',
    'privacycash',
    'circuit2',
    'transaction2'
  ),
  maxWithdrawRetries: 5,
  retryDelayMs: 2000,
  requestTimeoutMs: 300000,
  cacheDirectory: path.join(process.cwd(), '.cache', 'ghost-utxos'),
};

export const tokenConfig = {
  sol: {
    minDeposit: 0.01,
    minWithdraw: 0.01,
    depositFeeRate: 0,
    withdrawFeeRate: 0.0035,
    rentFee: 0.006,
  },
  usdc: {
    minDeposit: 1,
    minWithdraw: 1,
    depositFeeRate: 0,
    withdrawFeeRate: 0.0035,
    rentFee: 0.5,
  },
  usdt: {
    minDeposit: 1,
    minWithdraw: 1,
    depositFeeRate: 0,
    withdrawFeeRate: 0.0035,
    rentFee: 0.5,
  },
};
