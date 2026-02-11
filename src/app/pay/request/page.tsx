'use client';

import { useEffect, useCallback, useState, Suspense } from 'react';
import { useSearchParams } from 'next/navigation';
import { useWallet, useConnection } from '@solana/wallet-adapter-react';
import { WalletMultiButton } from '@solana/wallet-adapter-react-ui';
import Link from 'next/link';
import Image from 'next/image';
import { useGhostStore } from '@/store/useGhostStore';
import { SUPPORTED_TOKENS, Token } from '@/lib/tokens';
import { fetchTokenPrice } from '@/lib/api';
import { PrivateBalance } from '@/types';
import {
  formatTokenAmount,
  parseTokenAmount,
  calculateWithdrawFee,
  calculateNetWithdraw,
} from '@/lib/tokens';
import { getExplorerUrl, shortenAddress } from '@/lib/utils';
import {
  fetchTokens,
  getQuote,
  getSwapStatus,
  SUPPORTED_CHAINS,
  GHOST_TO_NEAR_ASSET,
  NearToken,
  QuoteResponse,
  toSmallestUnits,
} from '@/lib/near-intents';

type PayStep = 'input' | 'deposit' | 'processing' | 'success' | 'error';
type CrosschainStatus = 'PENDING_DEPOSIT' | 'KNOWN_DEPOSIT_TX' | 'PROCESSING' | 'SUCCESS' | 'INCOMPLETE_DEPOSIT' | 'REFUNDED' | 'FAILED';

function PaymentRequestContent() {
  const searchParams = useSearchParams();
  const wallet = useWallet();
  const { publicKey, connected, signMessage } = wallet;
  const { connection } = useConnection();
  const {
    privateBalances,
    setPrivateBalances,
    setIsLoadingBalances,
    isLoadingBalances,
  } = useGhostStore();

  const mode = searchParams.get('mode') as 'solana' | 'crosschain' || 'solana';
  const tokenSymbol = searchParams.get('token') || 'SOL';
  const requestedAmount = searchParams.get('amount') || '';
  const recipientAddress = searchParams.get('address') || '';

  const requestedToken = SUPPORTED_TOKENS.find(t => t.symbol === tokenSymbol) || SUPPORTED_TOKENS[0];

  const [step, setStep] = useState<PayStep>('input');
  const [selectedToken, setSelectedToken] = useState<Token>(requestedToken);
  const [amount, setAmount] = useState(requestedAmount);
  const [statusMessage, setStatusMessage] = useState('');
  const [txSignature, setTxSignature] = useState('');
  const [errorMessage, setErrorMessage] = useState('');

  const [sourceChain, setSourceChain] = useState('eth');
  const [sourceTokens, setSourceTokens] = useState<NearToken[]>([]);
  const [selectedSourceToken, setSelectedSourceToken] = useState<NearToken | null>(null);
  const [isLoadingTokens, setIsLoadingTokens] = useState(false);
  const [quote, setQuote] = useState<QuoteResponse | null>(null);
  const [isLoadingQuote, setIsLoadingQuote] = useState(false);
  const [quoteError, setQuoteError] = useState('');
  const [crosschainStatus, setCrosschainStatus] = useState<CrosschainStatus | null>(null);
  const [depositAddress, setDepositAddress] = useState('');
  const [copied, setCopied] = useState(false);
  const [refundAddress, setRefundAddress] = useState('');

  const currentBalance = privateBalances[selectedToken.symbol]?.balance || 0;
  const parsedAmount = parseTokenAmount(amount, selectedToken.decimals);
  const withdrawFee = calculateWithdrawFee(parsedAmount, selectedToken);
  const netAmount = calculateNetWithdraw(parsedAmount, selectedToken);

  const isValidAmount = parsedAmount > 0;
  const meetsMinimum = parsedAmount >= selectedToken.minWithdraw;
  const hasEnoughBalance = mode === 'solana' ? parsedAmount <= currentBalance : true;
  const hasValidRecipient = recipientAddress.length > 30;

  const canProceedSolana = connected && isValidAmount && meetsMinimum && hasEnoughBalance && hasValidRecipient;

  const hasValidRefundAddress = refundAddress.length > 10;
  const canProceedCrosschain = isValidAmount && selectedSourceToken && quote && !quoteError && hasValidRecipient && hasValidRefundAddress;

  const loadBalances = useCallback(async () => {
    if (!publicKey || !signMessage || mode !== 'solana') return;
    setIsLoadingBalances(true);

    try {
      const { getGhostClient } = await import('@/lib/ghost-client');
      const client = getGhostClient(connection, wallet);
      await client.initialize();
      const balances = await client.getPrivateBalances();

      for (const symbol of Object.keys(balances)) {
        const price = await fetchTokenPrice(symbol);
        if (price > 0) {
          balances[symbol].usdValue = balances[symbol].balance * price;
        }
      }
      setPrivateBalances(balances);
    } catch {
      const emptyBalances: Record<string, PrivateBalance> = {};
      for (const token of SUPPORTED_TOKENS) {
        emptyBalances[token.symbol] = { token, balance: 0, baseUnits: 0, usdValue: 0 };
      }
      setPrivateBalances(emptyBalances);
    } finally {
      setIsLoadingBalances(false);
    }
  }, [publicKey, signMessage, connection, wallet, mode, setPrivateBalances, setIsLoadingBalances]);

  const loadSourceTokens = async (chain: string) => {
    setIsLoadingTokens(true);
    try {
      const tokens = await fetchTokens();
      const chainTokens = tokens.filter(t => t.blockchain === chain);
      setSourceTokens(chainTokens);
      if (chainTokens.length > 0) {
        const majorToken = chainTokens.find(t => ['ETH', 'USDC', 'USDT', 'BTC', 'WETH'].includes(t.symbol));
        setSelectedSourceToken(majorToken || chainTokens[0]);
      } else {
        setSelectedSourceToken(null);
      }
    } catch {
      setSourceTokens([]);
      setSelectedSourceToken(null);
    } finally {
      setIsLoadingTokens(false);
    }
  };

  const fetchQuotePreview = useCallback(async () => {
    if (mode !== 'crosschain' || !selectedSourceToken || !parsedAmount || parsedAmount <= 0 || !recipientAddress || !refundAddress) {
      setQuote(null);
      return;
    }

    const destinationAsset = GHOST_TO_NEAR_ASSET[requestedToken.symbol];
    if (!destinationAsset) {
      setQuoteError(`${requestedToken.symbol} is not supported for crosschain`);
      return;
    }

    setIsLoadingQuote(true);
    setQuoteError('');

    try {
      const result = await getQuote({
        originAsset: selectedSourceToken.assetId,
        destinationAsset: destinationAsset,
        amount: toSmallestUnits(parsedAmount, requestedToken.decimals),
        recipient: recipientAddress,
        refundTo: refundAddress,
        dry: true,
        slippageTolerance: 100,
        swapType: 'EXACT_OUTPUT',
      });
      setQuote(result);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to get quote';
      setQuoteError(message);
      setQuote(null);
    } finally {
      setIsLoadingQuote(false);
    }
  }, [mode, selectedSourceToken, parsedAmount, recipientAddress, refundAddress, requestedToken]);

  useEffect(() => {
    if (connected && publicKey && mode === 'solana') {
      loadBalances();
    }
  }, [connected, publicKey, mode, loadBalances]);

  useEffect(() => {
    if (mode === 'crosschain') {
      loadSourceTokens(sourceChain);
    }
  }, [mode, sourceChain]);

  useEffect(() => {
    if (mode !== 'crosschain') return;

    const timer = setTimeout(() => {
      fetchQuotePreview();
    }, 500);

    return () => clearTimeout(timer);
  }, [mode, fetchQuotePreview]);

  const handleAmountChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const value = e.target.value;
    if (/^[0-9]*\.?[0-9]*$/.test(value)) {
      setAmount(value);
    }
  };

  const handleMaxClick = () => {
    if (currentBalance > 0) {
      setAmount(formatTokenAmount(currentBalance, selectedToken.decimals, selectedToken.decimals));
    }
  };

  const handleCopyAddress = async () => {
    if (!depositAddress) return;
    try {
      await navigator.clipboard.writeText(depositAddress);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      const textArea = document.createElement('textarea');
      textArea.value = depositAddress;
      document.body.appendChild(textArea);
      textArea.select();
      document.execCommand('copy');
      document.body.removeChild(textArea);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    }
  };

  const handleGetDepositAddress = async () => {
    if (!selectedSourceToken || !quote || !refundAddress) return;

    setStep('deposit');
    setStatusMessage('Getting deposit address...');

    try {
      const destinationAsset = GHOST_TO_NEAR_ASSET[requestedToken.symbol];

      const finalQuote = await getQuote({
        originAsset: selectedSourceToken.assetId,
        destinationAsset: destinationAsset,
        amount: toSmallestUnits(parsedAmount, requestedToken.decimals),
        recipient: recipientAddress,
        refundTo: refundAddress,
        dry: false,
        slippageTolerance: 100,
        swapType: 'EXACT_OUTPUT',
      });

      if (!finalQuote.quote.depositAddress) {
        throw new Error('No deposit address received');
      }

      setDepositAddress(finalQuote.quote.depositAddress);
      setQuote(finalQuote);
      setStatusMessage('');
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to get deposit address';
      setErrorMessage(message);
      setStep('error');
    }
  };

  const handleConfirmSent = async () => {
    if (!depositAddress) return;

    setStep('processing');
    setStatusMessage('Waiting for your deposit...');
    setCrosschainStatus('PENDING_DEPOSIT');

    try {
      const maxAttempts = 120; // 10 minutes
      let attempts = 0;

      while (attempts < maxAttempts) {
        await new Promise(r => setTimeout(r, 5000));
        attempts++;

        try {
          const status = await getSwapStatus(depositAddress);
          setCrosschainStatus(status.status);

          if (status.status === 'SUCCESS') {
            setStep('success');
            return;
          } else if (status.status === 'FAILED') {
            throw new Error('Swap failed - funds will be refunded to the source address');
          } else if (status.status === 'REFUNDED') {
            throw new Error('Swap was refunded - check your source wallet');
          } else if (status.status === 'PROCESSING') {
            setStatusMessage('Processing crosschain swap...');
          } else if (status.status === 'KNOWN_DEPOSIT_TX') {
            setStatusMessage('Deposit detected! Processing...');
          } else {
            setStatusMessage(`Waiting for deposit... (${Math.floor(attempts * 5 / 60)}m ${(attempts * 5) % 60}s)`);
          }
        } catch (err) {
          if (err instanceof Error && (err.message.includes('Swap') || err.message.includes('refunded'))) {
            throw err;
          }
        }
      }

      throw new Error('Timeout - please check NEAR Intents explorer for status');
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      setErrorMessage(message);
      setStep('error');
    }
  };

  const handlePaySolana = async () => {
    if (!publicKey || !hasEnoughBalance) return;

    setStep('processing');
    setStatusMessage('Generating ZK proof...');

    try {
      const { getGhostClient } = await import('@/lib/ghost-client');
      const client = getGhostClient(connection, wallet);
      await client.initialize();

      if (currentBalance < parsedAmount) {
        setStatusMessage('Depositing funds to Ghost...');
        const depositAmount = parsedAmount - currentBalance + 0.001;
        const depositResult = await client.deposit(
          selectedToken,
          depositAmount,
          (status) => setStatusMessage(status.message)
        );
        if (!depositResult.success) {
          throw new Error(depositResult.error || 'Deposit failed');
        }
      }

      setStatusMessage('Sending payment...');
      const result = await client.withdraw(selectedToken, parsedAmount, recipientAddress);

      if (result.success) {
        setTxSignature(result.signature || '');
        setStep('success');
        const updatedBalances = await client.getPrivateBalances();
        setPrivateBalances(updatedBalances);
      } else {
        setErrorMessage(result.error || 'Payment failed');
        setStep('error');
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      setErrorMessage(message);
      setStep('error');
    }
  };

  const handleReset = () => {
    setStep('input');
    setStatusMessage('');
    setTxSignature('');
    setErrorMessage('');
    setQuote(null);
    setQuoteError('');
    setCrosschainStatus(null);
    setDepositAddress('');
    setCopied(false);
  };

  if (!hasValidRecipient) {
    return (
      <div className="min-h-screen bg-stone-50 flex items-center justify-center">
        <div className="text-center max-w-md p-8">
          <div className="w-20 h-20 mx-auto mb-6 bg-red-100 rounded-full flex items-center justify-center">
            <svg className="w-10 h-10 text-red-600" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2">
              <path strokeLinecap="round" strokeLinejoin="round" d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
            </svg>
          </div>
          <h1 className="font-[family-name:var(--font-display)] text-2xl font-semibold text-stone-900 mb-4">
            Invalid Payment Request
          </h1>
          <p className="font-[family-name:var(--font-body)] text-stone-500 mb-8">
            This payment link is invalid or has expired.
          </p>
          <Link
            href="/pay"
            className="inline-block px-6 py-3 bg-stone-900 text-white font-[family-name:var(--font-body)] hover:bg-stone-800 transition-colors"
          >
            Go to Pay
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-stone-50">
      <div className="fixed top-32 right-[10%] w-80 h-80 bg-stone-200/30 rounded-full blur-3xl animate-pulse-slow pointer-events-none z-0" />
      <div className="fixed bottom-48 left-[5%] w-56 h-56 bg-stone-300/20 rounded-full blur-3xl animate-pulse-slow delay-500 pointer-events-none z-0" />

      <header className="relative z-50 bg-stone-50">
        <div className="max-w-7xl mx-auto px-6 lg:px-8">
          <div className="flex items-center justify-between h-16 lg:h-20 border-b-2 border-stone-900">
            <Link href="/" className="flex items-center gap-3 cursor-pointer">
              <Image src="/ghost-logo.jpg" alt="Ghost" width={40} height={40} className="grayscale contrast-125 hover:grayscale-0 transition-all duration-300" />
              <span className="font-[family-name:var(--font-display)] text-xl font-semibold tracking-tight uppercase">Ghost</span>
            </Link>

            <nav className="flex items-center gap-8 lg:gap-10">
              <div className="flex items-center gap-2 pl-6 lg:pl-8 border-l-2 border-stone-900">
                <span className="relative flex h-2 w-2">
                  <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-green-600 opacity-75"></span>
                  <span className="relative inline-flex rounded-full h-2 w-2 bg-green-600"></span>
                </span>
                <span className="font-[family-name:var(--font-mono)] text-xs uppercase tracking-widest">Mainnet</span>
              </div>
              {mode === 'solana' && <WalletMultiButton />}
            </nav>
          </div>
        </div>
      </header>

      <main className="relative z-10 py-12">
        <div style={{ maxWidth: '560px', margin: '0 auto', padding: '0 24px' }}>
          <div style={{ marginBottom: '32px' }}>
            <p className="font-[family-name:var(--font-mono)] text-xs uppercase tracking-[0.25em] text-stone-400 mb-2">
              Payment Request
            </p>
            <h1 className="font-[family-name:var(--font-display)] text-4xl font-semibold text-stone-900">
              {mode === 'crosschain' ? 'Crosschain Payment' : 'Send Payment'}
            </h1>
          </div>

          <div className="mb-6 p-4 bg-blue-50 border-2 border-blue-200">
            <div className="flex items-start gap-3">
              <svg className="w-5 h-5 text-blue-600 flex-shrink-0 mt-0.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="1.5">
                <path strokeLinecap="round" strokeLinejoin="round" d="M15 9h3.75M15 12h3.75M15 15h3.75M4.5 19.5h15a2.25 2.25 0 002.25-2.25V6.75A2.25 2.25 0 0019.5 4.5h-15a2.25 2.25 0 00-2.25 2.25v10.5A2.25 2.25 0 004.5 19.5zm6-10.125a1.875 1.875 0 11-3.75 0 1.875 1.875 0 013.75 0zm1.294 6.336a6.721 6.721 0 01-3.17.789 6.721 6.721 0 01-3.168-.789 3.376 3.376 0 016.338 0z" />
              </svg>
              <div className="flex-1">
                <p className="font-[family-name:var(--font-body)] text-sm font-medium text-blue-900 mb-2">
                  Someone is requesting a payment
                </p>
                <div className="space-y-1">
                  <p className="font-[family-name:var(--font-mono)] text-xs text-blue-700">
                    Token: <span className="font-semibold">{requestedToken.symbol}</span>
                  </p>
                  {requestedAmount && (
                    <p className="font-[family-name:var(--font-mono)] text-xs text-blue-700">
                      Amount: <span className="font-semibold">{requestedAmount} {requestedToken.symbol}</span>
                    </p>
                  )}
                  <p className="font-[family-name:var(--font-mono)] text-xs text-blue-700">
                    To: <span className="font-semibold">{shortenAddress(recipientAddress)}</span>
                  </p>
                  <p className="font-[family-name:var(--font-mono)] text-xs text-blue-700">
                    Via: <span className="font-semibold">{mode === 'crosschain' ? 'Any Chain (NEAR Intents)' : 'Solana (Ghost)'}</span>
                  </p>
                </div>
              </div>
            </div>
          </div>

          <div className="bg-white border-2 border-stone-900 p-8">

            {mode === 'solana' && step === 'input' && (
              <>
                <div className="mb-4 p-3 bg-green-50 border border-green-200 rounded">
                  <p className="font-[family-name:var(--font-mono)] text-xs text-green-700">
                    No wallet connection needed! Send directly from your Solana wallet.
                  </p>
                </div>

                <div style={{ marginBottom: '24px' }}>
                  <label className="font-[family-name:var(--font-mono)] text-xs uppercase tracking-[0.2em] text-stone-400" style={{ display: 'block', marginBottom: '12px' }}>
                    Token to Send
                  </label>
                  <div className="p-4 bg-stone-50 border border-stone-200">
                    <span className="font-[family-name:var(--font-mono)] text-sm font-semibold">{selectedToken.symbol}</span>
                  </div>
                </div>

                <div style={{ marginBottom: '24px' }}>
                  <label className="font-[family-name:var(--font-mono)] text-xs uppercase tracking-[0.2em] text-stone-400" style={{ display: 'block', marginBottom: '12px' }}>
                    Amount to Send
                  </label>
                  <div className="p-4 bg-stone-900 border border-stone-900">
                    <p className="font-[family-name:var(--font-mono)] text-xl text-white font-semibold">
                      {requestedAmount || 'Any amount'} {selectedToken.symbol}
                    </p>
                  </div>
                </div>


                <div style={{ marginBottom: '24px' }}>
                  <label className="font-[family-name:var(--font-mono)] text-xs uppercase tracking-[0.2em] text-stone-400" style={{ display: 'block', marginBottom: '12px' }}>
                    Send To (Solana Address)
                  </label>
                  <div className="p-4 bg-stone-900 border-2 border-stone-900">
                    <p className="font-[family-name:var(--font-mono)] text-xs text-white break-all mb-3">
                      {recipientAddress}
                    </p>
                    <button
                      onClick={async () => {
                        try {
                          await navigator.clipboard.writeText(recipientAddress);
                          setCopied(true);
                          setTimeout(() => setCopied(false), 2000);
                        } catch {
                          const textArea = document.createElement('textarea');
                          textArea.value = recipientAddress;
                          document.body.appendChild(textArea);
                          textArea.select();
                          document.execCommand('copy');
                          document.body.removeChild(textArea);
                          setCopied(true);
                          setTimeout(() => setCopied(false), 2000);
                        }
                      }}
                      className="w-full py-2 font-[family-name:var(--font-mono)] text-xs bg-white text-stone-900 hover:bg-stone-100 transition-colors"
                    >
                      {copied ? 'Copied!' : 'Copy Address'}
                    </button>
                  </div>
                </div>

                <div className="mb-6 p-4 bg-blue-50 border border-blue-200">
                  <p className="font-[family-name:var(--font-body)] text-sm font-medium text-blue-900 mb-2">
                    How to pay:
                  </p>
                  <ol className="font-[family-name:var(--font-mono)] text-xs text-blue-700 space-y-1 list-decimal list-inside">
                    <li>Copy the address above</li>
                    <li>Open your Solana wallet (Phantom, Solflare, etc.)</li>
                    <li>Send {requestedAmount ? `${requestedAmount} ${selectedToken.symbol}` : `the requested amount of ${selectedToken.symbol}`}</li>
                    <li>The recipient will be notified automatically</li>
                  </ol>
                </div>

                <button
                  onClick={() => setStep('success')}
                  className="font-[family-name:var(--font-body)] font-medium transition-all w-full py-4 bg-stone-900 text-white hover:bg-stone-800"
                >
                  I&apos;ve Sent the Payment
                </button>
              </>
            )}

            {mode === 'crosschain' && step === 'input' && (
              <>
                <div className="mb-4 p-3 bg-green-50 border border-green-200 rounded">
                  <p className="font-[family-name:var(--font-mono)] text-xs text-green-700">
                    No wallet connection needed! Pay from any chain using your own wallet.
                  </p>
                </div>

                <div style={{ marginBottom: '24px' }}>
                  <label className="font-[family-name:var(--font-mono)] text-xs uppercase tracking-[0.2em] text-stone-400" style={{ display: 'block', marginBottom: '12px' }}>
                    Pay From Chain
                  </label>
                  <select
                    value={sourceChain}
                    onChange={(e) => setSourceChain(e.target.value)}
                    className="w-full py-4 px-5 font-[family-name:var(--font-mono)] text-sm bg-stone-50 border-2 border-stone-200 focus:border-stone-900 transition-colors"
                  >
                    {Object.entries(SUPPORTED_CHAINS).map(([id, chain]) => (
                      <option key={id} value={id}>{chain.name}</option>
                    ))}
                  </select>
                </div>

                <div style={{ marginBottom: '24px' }}>
                  <label className="font-[family-name:var(--font-mono)] text-xs uppercase tracking-[0.2em] text-stone-400" style={{ display: 'block', marginBottom: '12px' }}>
                    Pay With Token
                  </label>
                  {isLoadingTokens ? (
                    <div className="w-full py-4 px-5 font-[family-name:var(--font-mono)] text-sm bg-stone-50 border-2 border-stone-200 flex items-center gap-2">
                      <svg className="w-4 h-4 animate-spin" viewBox="0 0 24 24" fill="none">
                        <circle cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="2" strokeOpacity="0.25" />
                        <path d="M12 2a10 10 0 0110 10" stroke="currentColor" strokeWidth="2" />
                      </svg>
                      <span className="text-stone-500">Loading tokens...</span>
                    </div>
                  ) : sourceTokens.length === 0 ? (
                    <div className="w-full py-4 px-5 font-[family-name:var(--font-mono)] text-sm bg-amber-50 border-2 border-amber-200 text-amber-700">
                      No tokens available for {SUPPORTED_CHAINS[sourceChain]?.name || sourceChain}
                    </div>
                  ) : (
                    <select
                      value={selectedSourceToken?.assetId || ''}
                      onChange={(e) => {
                        const token = sourceTokens.find(t => t.assetId === e.target.value);
                        setSelectedSourceToken(token || null);
                      }}
                      className="w-full py-4 px-5 font-[family-name:var(--font-mono)] text-sm bg-stone-50 border-2 border-stone-200 focus:border-stone-900 transition-colors"
                    >
                      {sourceTokens.map((token) => (
                        <option key={token.assetId} value={token.assetId}>
                          {token.symbol} {token.price ? `($${token.price.toFixed(2)})` : ''}
                        </option>
                      ))}
                    </select>
                  )}
                </div>

                <div style={{ marginBottom: '24px' }}>
                  <label className="font-[family-name:var(--font-mono)] text-xs uppercase tracking-[0.2em] text-stone-400" style={{ display: 'block', marginBottom: '12px' }}>
                    Your {SUPPORTED_CHAINS[sourceChain]?.name} Address
                    <span className="text-stone-300 ml-2">(for refunds)</span>
                  </label>
                  <input
                    type="text"
                    value={refundAddress}
                    onChange={(e) => setRefundAddress(e.target.value.trim())}
                    placeholder={sourceChain === 'eth' || sourceChain === 'arb' || sourceChain === 'base' || sourceChain === 'op' || sourceChain === 'pol' ? '0x...' : 'Your address on ' + SUPPORTED_CHAINS[sourceChain]?.name}
                    className="w-full py-4 px-5 font-[family-name:var(--font-mono)] text-sm bg-stone-50 border-2 border-stone-200 focus:border-stone-900 transition-colors"
                    style={{ outline: 'none' }}
                  />
                  <p className="font-[family-name:var(--font-mono)] text-xs text-stone-400 mt-2">
                    If the swap fails, funds will be refunded to this address
                  </p>
                </div>

                {!requestedAmount && (
                  <div style={{ marginBottom: '24px' }}>
                    <label className="font-[family-name:var(--font-mono)] text-xs uppercase tracking-[0.2em] text-stone-400" style={{ display: 'block', marginBottom: '12px' }}>
                      Amount to Send
                    </label>
                    <div style={{ display: 'flex' }}>
                      <input
                        type="text"
                        inputMode="decimal"
                        value={amount}
                        onChange={handleAmountChange}
                        placeholder="0.00"
                        className="font-[family-name:var(--font-mono)]"
                        style={{
                          flex: 1,
                          padding: '16px 20px',
                          fontSize: '24px',
                          backgroundColor: '#fafaf9',
                          border: '1px solid #e7e5e4',
                          borderRight: 'none',
                          outline: 'none',
                        }}
                      />
                      <div className="font-[family-name:var(--font-mono)] text-sm text-stone-400" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '0 24px', backgroundColor: '#f5f5f4', border: '1px solid #e7e5e4' }}>
                        {requestedToken.symbol}
                      </div>
                    </div>
                  </div>
                )}

                <div className="mb-6 p-4 bg-stone-50 border border-stone-200">
                  {isLoadingQuote ? (
                    <div className="flex items-center gap-2">
                      <svg className="w-4 h-4 animate-spin" viewBox="0 0 24 24" fill="none">
                        <circle cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="2" strokeOpacity="0.25" />
                        <path d="M12 2a10 10 0 0110 10" stroke="currentColor" strokeWidth="2" />
                      </svg>
                      <span className="font-[family-name:var(--font-mono)] text-xs text-stone-500">Getting quote...</span>
                    </div>
                  ) : quoteError ? (
                    <p className="font-[family-name:var(--font-mono)] text-xs text-red-500">{quoteError}</p>
                  ) : quote ? (
                    <>
                      <div className="flex justify-between mb-2">
                        <span className="font-[family-name:var(--font-mono)] text-xs text-stone-500">You Pay</span>
                        <span className="font-[family-name:var(--font-mono)] text-xs font-semibold text-stone-900">
                          ~{quote.quote.amountInFormatted} {selectedSourceToken?.symbol}
                        </span>
                      </div>
                      <div className="flex justify-between mb-2">
                        <span className="font-[family-name:var(--font-mono)] text-xs text-stone-500">USD Value</span>
                        <span className="font-[family-name:var(--font-mono)] text-xs text-stone-700">~${quote.quote.amountInUsd}</span>
                      </div>
                      <div className="flex justify-between mb-2 pt-2 border-t border-stone-200">
                        <span className="font-[family-name:var(--font-mono)] text-xs text-stone-500">Recipient Gets</span>
                        <span className="font-[family-name:var(--font-mono)] text-xs font-semibold text-green-600">
                          ~{quote.quote.amountOutFormatted} {requestedToken.symbol}
                        </span>
                      </div>
                      <div className="flex justify-between">
                        <span className="font-[family-name:var(--font-mono)] text-xs text-stone-500">Est. Time</span>
                        <span className="font-[family-name:var(--font-mono)] text-xs text-stone-700">~{quote.quote.timeEstimate}s</span>
                      </div>
                    </>
                  ) : (
                    <p className="font-[family-name:var(--font-mono)] text-xs text-stone-400">
                      Select chain and token to see quote
                    </p>
                  )}
                </div>

                <button
                  onClick={handleGetDepositAddress}
                  disabled={!canProceedCrosschain}
                  className="font-[family-name:var(--font-body)] font-medium transition-all w-full py-4"
                  style={{
                    backgroundColor: canProceedCrosschain ? '#0c0a09' : '#e7e5e4',
                    color: canProceedCrosschain ? '#fafaf9' : '#a8a29e',
                    border: 'none',
                    cursor: canProceedCrosschain ? 'pointer' : 'not-allowed',
                  }}
                >
                  Get Deposit Address
                </button>
              </>
            )}

            {mode === 'crosschain' && step === 'deposit' && depositAddress && (
              <div>
                <div className="text-center mb-6">
                  <div className="w-16 h-16 mx-auto mb-4 bg-amber-100 rounded-full flex items-center justify-center">
                    <svg className="w-8 h-8 text-amber-600" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="1.5">
                      <path strokeLinecap="round" strokeLinejoin="round" d="M12 6v12m-3-2.818l.879.659c1.171.879 3.07.879 4.242 0 1.172-.879 1.172-2.303 0-3.182C13.536 12.219 12.768 12 12 12c-.725 0-1.45-.22-2.003-.659-1.106-.879-1.106-2.303 0-3.182s2.9-.879 4.006 0l.415.33M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
                    </svg>
                  </div>
                  <h2 className="font-[family-name:var(--font-display)] text-xl font-semibold text-stone-900 mb-2">
                    Send Your Payment
                  </h2>
                  <p className="font-[family-name:var(--font-body)] text-sm text-stone-500">
                    Send exactly <span className="font-semibold">{quote?.quote.amountInFormatted} {selectedSourceToken?.symbol}</span> on <span className="font-semibold">{SUPPORTED_CHAINS[sourceChain]?.name}</span>
                  </p>
                </div>

                <div className="mb-6">
                  <label className="font-[family-name:var(--font-mono)] text-xs uppercase tracking-[0.2em] text-stone-400" style={{ display: 'block', marginBottom: '12px' }}>
                    Deposit Address on {SUPPORTED_CHAINS[sourceChain]?.name}
                  </label>
                  <div className="p-4 bg-stone-900 border-2 border-stone-900">
                    <p className="font-[family-name:var(--font-mono)] text-xs text-white break-all mb-3">
                      {depositAddress}
                    </p>
                    <button
                      onClick={handleCopyAddress}
                      className="w-full py-2 font-[family-name:var(--font-mono)] text-xs bg-white text-stone-900 hover:bg-stone-100 transition-colors"
                    >
                      {copied ? 'Copied!' : 'Copy Address'}
                    </button>
                  </div>
                </div>

                <div className="mb-6 p-4 bg-amber-50 border-2 border-amber-300">
                  <p className="font-[family-name:var(--font-body)] text-sm font-medium text-amber-800 mb-2">
                    Important:
                  </p>
                  <ul className="font-[family-name:var(--font-mono)] text-xs text-amber-700 space-y-1 list-disc list-inside">
                    <li>Send from your wallet on {SUPPORTED_CHAINS[sourceChain]?.name}</li>
                    <li>Send exactly {quote?.quote.amountInFormatted} {selectedSourceToken?.symbol}</li>
                    <li>This address expires in ~10 minutes</li>
                    <li>Funds will be delivered to {shortenAddress(recipientAddress)} on Solana</li>
                  </ul>
                </div>

                <button
                  onClick={handleConfirmSent}
                  className="font-[family-name:var(--font-body)] font-medium transition-all w-full py-4 bg-stone-900 text-white hover:bg-stone-800"
                >
                  I&apos;ve Sent the Payment
                </button>

                <button
                  onClick={handleReset}
                  className="font-[family-name:var(--font-mono)] text-xs text-stone-500 hover:text-stone-900 transition-colors w-full mt-4"
                >
                  Cancel and go back
                </button>
              </div>
            )}

            {step === 'processing' && (
              <div className="text-center py-4">
                <div className="w-20 h-20 mx-auto mb-6 bg-stone-100 rounded-full flex items-center justify-center">
                  <svg className="w-10 h-10 text-stone-600 animate-spin" viewBox="0 0 24 24" fill="none">
                    <circle cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="2" strokeOpacity="0.25" />
                    <path d="M12 2a10 10 0 0110 10" stroke="currentColor" strokeWidth="2" />
                  </svg>
                </div>
                <h2 className="font-[family-name:var(--font-display)] text-2xl font-semibold text-stone-900 mb-2">
                  {mode === 'crosschain' ? 'Waiting for Payment' : 'Processing Payment'}
                </h2>
                <p className="font-[family-name:var(--font-body)] text-sm text-stone-500 mb-4">
                  {statusMessage || 'Please wait...'}
                </p>

                {crosschainStatus && (
                  <div className="inline-flex items-center gap-2 px-3 py-1 bg-blue-50 rounded-full">
                    <span className="relative flex h-2 w-2">
                      <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-blue-400 opacity-75"></span>
                      <span className="relative inline-flex rounded-full h-2 w-2 bg-blue-500"></span>
                    </span>
                    <span className="font-[family-name:var(--font-mono)] text-xs text-blue-700">
                      {crosschainStatus.replace(/_/g, ' ')}
                    </span>
                  </div>
                )}

                <p className="font-[family-name:var(--font-mono)] text-xs text-stone-400 mt-4">
                  Do not close this window
                </p>
              </div>
            )}

            {step === 'success' && (
              <div className="text-center py-4">
                <div className="w-20 h-20 mx-auto mb-6 bg-green-100 rounded-full flex items-center justify-center">
                  <svg className="w-10 h-10 text-green-600" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2">
                    <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
                  </svg>
                </div>
                <h2 className="font-[family-name:var(--font-display)] text-2xl font-semibold text-stone-900 mb-2">
                  Payment Sent!
                </h2>
                <p className="font-[family-name:var(--font-body)] text-sm text-stone-500 mb-6">
                  {mode === 'crosschain'
                    ? `Payment delivered to ${shortenAddress(recipientAddress)} on Solana`
                    : `${formatTokenAmount(netAmount, requestedToken.decimals, 4)} ${requestedToken.symbol} sent to ${shortenAddress(recipientAddress)}`
                  }
                </p>

                {txSignature && (
                  <a
                    href={getExplorerUrl(txSignature)}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-2 font-[family-name:var(--font-mono)] text-xs text-stone-500 hover:text-stone-900 transition-colors mb-6"
                  >
                    View on Explorer
                    <svg className="w-3 h-3" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2">
                      <path strokeLinecap="round" strokeLinejoin="round" d="M10 6H6a2 2 0 00-2 2v10a2 2 0 002 2h10a2 2 0 002-2v-4M14 4h6m0 0v6m0-6L10 14" />
                    </svg>
                  </a>
                )}

                <Link
                  href="/pay"
                  className="block w-full py-4 font-[family-name:var(--font-body)] font-medium bg-stone-900 text-white hover:bg-stone-800 transition-colors text-center"
                >
                  Done
                </Link>
              </div>
            )}

            {step === 'error' && (
              <div className="text-center py-4">
                <div className="w-20 h-20 mx-auto mb-6 bg-red-100 rounded-full flex items-center justify-center">
                  <svg className="w-10 h-10 text-red-600" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2">
                    <line x1="18" y1="6" x2="6" y2="18" />
                    <line x1="6" y1="6" x2="18" y2="18" />
                  </svg>
                </div>
                <h2 className="font-[family-name:var(--font-display)] text-2xl font-semibold text-stone-900 mb-2">
                  Payment Failed
                </h2>
                <p className="font-[family-name:var(--font-body)] text-sm text-red-600 mb-6">
                  {errorMessage}
                </p>

                <button
                  onClick={handleReset}
                  className="w-full py-4 font-[family-name:var(--font-body)] font-medium bg-stone-900 text-white hover:bg-stone-800 transition-colors"
                >
                  Try Again
                </button>
              </div>
            )}

          </div>

          <div className="mt-8 p-4 border border-stone-200 bg-white">
            <div className="flex items-start gap-3">
              <svg className="w-5 h-5 text-stone-400 flex-shrink-0 mt-0.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="1.5">
                <path strokeLinecap="round" strokeLinejoin="round" d="M9 12.75L11.25 15 15 9.75m-3-7.036A11.959 11.959 0 013.598 6 11.99 11.99 0 003 9.749c0 5.592 3.824 10.29 9 11.623 5.176-1.332 9-6.03 9-11.622 0-1.31-.21-2.571-.598-3.751h-.152c-3.196 0-6.1-1.248-8.25-3.285z" />
              </svg>
              <div>
                <p className="font-[family-name:var(--font-body)] text-sm font-medium text-stone-700">
                  {mode === 'crosschain' ? 'Private Crosschain Payment' : 'Private Payment'}
                </p>
                <p className="font-[family-name:var(--font-mono)] text-xs text-stone-400 mt-1">
                  {mode === 'crosschain'
                    ? 'Your payment is bridged via NEAR Intents from any chain. The recipient receives funds on Solana with no on-chain link to your source wallet.'
                    : 'Your transaction uses ZK-proofs for privacy. The link between your wallet and the recipient is not visible on-chain.'
                  }
                </p>
              </div>
            </div>
          </div>
        </div>
      </main>
    </div>
  );
}

export default function PaymentRequestPage() {
  return (
    <Suspense fallback={
      <div className="min-h-screen bg-stone-50 flex items-center justify-center">
        <div className="w-10 h-10 border-2 border-stone-300 border-t-stone-900 rounded-full animate-spin"></div>
      </div>
    }>
      <PaymentRequestContent />
    </Suspense>
  );
}
