'use client';

import { useEffect, useCallback, useState } from 'react';
import { useWallet, useConnection } from '@solana/wallet-adapter-react';
import { WalletMultiButton } from '@solana/wallet-adapter-react-ui';
import Link from 'next/link';
import Image from 'next/image';
import { useRouter } from 'next/navigation';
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
import { isValidSolanaAddress, getExplorerUrl, shortenAddress } from '@/lib/utils';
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
import {
  getReceiveWallets,
  createReceiveWallet,
  ReceiveWallet,
} from '@/lib/private-receive';

type MainMode = 'send' | 'receive';
type PayMode = 'solana' | 'crosschain';
type PayStep = 'input' | 'confirm' | 'processing' | 'success' | 'error';
type CrosschainStatus = 'PENDING_DEPOSIT' | 'KNOWN_DEPOSIT_TX' | 'PROCESSING' | 'SUCCESS' | 'INCOMPLETE_DEPOSIT' | 'REFUNDED' | 'FAILED';

export default function PayPage() {
  const router = useRouter();
  const wallet = useWallet();
  const { publicKey, connected, signMessage } = wallet;
  const { connection } = useConnection();
  const {
    privateBalances,
    setPrivateBalances,
    setIsLoadingBalances,
    isLoadingBalances,
  } = useGhostStore();

  const [mainMode, setMainMode] = useState<MainMode>('send');
  const [payMode, setPayMode] = useState<PayMode>('solana');
  const [step, setStep] = useState<PayStep>('input');
  const [selectedToken, setSelectedToken] = useState<Token>(SUPPORTED_TOKENS[0]);
  const [amount, setAmount] = useState('');
  const [statusMessage, setStatusMessage] = useState('');
  const [txSignature, setTxSignature] = useState('');
  const [errorMessage, setErrorMessage] = useState('');

  const [recipientAddress, setRecipientAddress] = useState('');

  const [destinationChain, setDestinationChain] = useState('eth');
  const [destinationTokens, setDestinationTokens] = useState<NearToken[]>([]);
  const [selectedDestToken, setSelectedDestToken] = useState<NearToken | null>(null);
  const [crosschainRecipient, setCrosschainRecipient] = useState('');
  const [quote, setQuote] = useState<QuoteResponse | null>(null);
  const [isLoadingQuote, setIsLoadingQuote] = useState(false);
  const [quoteError, setQuoteError] = useState('');
  const [crosschainStatus, setCrosschainStatus] = useState<CrosschainStatus | null>(null);
  const [depositAddress, setDepositAddress] = useState('');

  const [receiveAddress, setReceiveAddress] = useState('');
  const [generatedLink, setGeneratedLink] = useState('');
  const [copied, setCopied] = useState(false);

  const [activeIntermediaryWallets, setActiveIntermediaryWallets] = useState<ReceiveWallet[]>([]);
  const [selectedIntermediaryWallet, setSelectedIntermediaryWallet] = useState<ReceiveWallet | null>(null);
  const [isCreatingIntermediaryWallet, setIsCreatingIntermediaryWallet] = useState(false);

  const currentBalance = privateBalances[selectedToken.symbol]?.balance || 0;
  const parsedAmount = parseTokenAmount(amount, selectedToken.decimals);
  const withdrawFee = calculateWithdrawFee(parsedAmount, selectedToken);
  const netAmount = calculateNetWithdraw(parsedAmount, selectedToken);

  const isValidAmount = parsedAmount > 0;
  const meetsMinimum = parsedAmount >= selectedToken.minWithdraw;
  const hasEnoughBalance = parsedAmount <= currentBalance;
  const isValidRecipient = payMode === 'solana' ? isValidSolanaAddress(recipientAddress) : crosschainRecipient.length > 0;
  const isOwnAddress = payMode === 'solana' && publicKey?.toString() === recipientAddress;

  const canProceed = connected && isValidAmount && meetsMinimum && isValidRecipient && !isOwnAddress && hasEnoughBalance;
  const canProceedCrosschain = connected && isValidAmount && meetsMinimum && hasEnoughBalance && selectedDestToken && crosschainRecipient && quote && !quoteError;

  const isValidReceiveAddress = isValidSolanaAddress(receiveAddress);
  const hasIntermediaryWallet = selectedIntermediaryWallet !== null;
  const canGenerateLink = isValidReceiveAddress && hasIntermediaryWallet && (payMode === 'crosschain' ? GHOST_TO_NEAR_ASSET[selectedToken.symbol] : true);

  useEffect(() => {
    if (mainMode === 'receive') {
      const wallets = getReceiveWallets();
      setActiveIntermediaryWallets(wallets);
      if (wallets.length > 0 && !selectedIntermediaryWallet) {
        setSelectedIntermediaryWallet(wallets[0]);
        setReceiveAddress(wallets[0].publicKey);
      } else if (wallets.length === 0) {
        setReceiveAddress('');
      }
    }
  }, [mainMode]);

  useEffect(() => {
    if (mainMode === 'receive' && selectedIntermediaryWallet) {
      setReceiveAddress(selectedIntermediaryWallet.publicKey);
    }
  }, [mainMode, selectedIntermediaryWallet]);

  const handleCreateIntermediaryWallet = async () => {
    if (!signMessage || !publicKey) return;

    setIsCreatingIntermediaryWallet(true);
    try {
      const { wallet: newWallet } = await createReceiveWallet(signMessage, publicKey.toBase58());
      const wallets = getReceiveWallets();
      setActiveIntermediaryWallets(wallets);
      setSelectedIntermediaryWallet(newWallet);
      setReceiveAddress(newWallet.publicKey);
    } catch {
      setErrorMessage('Failed to create intermediary wallet');
    } finally {
      setIsCreatingIntermediaryWallet(false);
    }
  };

  const loadBalances = useCallback(async () => {
    if (!publicKey || !signMessage) return;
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
  }, [publicKey, signMessage, connection, wallet, setPrivateBalances, setIsLoadingBalances]);

  const loadDestinationTokens = useCallback(async () => {
    try {
      const tokens = await fetchTokens();
      const chainTokens = tokens.filter(t => t.blockchain === destinationChain);
      setDestinationTokens(chainTokens);
      if (chainTokens.length > 0) {
        const majorToken = chainTokens.find(t => ['ETH', 'USDC', 'USDT', 'BTC', 'SOL'].includes(t.symbol));
        setSelectedDestToken(majorToken || chainTokens[0]);
      }
    } catch {
      setDestinationTokens([]);
    }
  }, [destinationChain]);

  const fetchQuoteForSend = useCallback(async () => {
    if (!selectedDestToken || !crosschainRecipient || !parsedAmount || parsedAmount <= 0) {
      setQuote(null);
      return;
    }

    const originAsset = GHOST_TO_NEAR_ASSET[selectedToken.symbol];
    if (!originAsset) {
      setQuoteError(`${selectedToken.symbol} is not supported for crosschain swaps`);
      return;
    }

    const netAmountAfterFees = calculateNetWithdraw(parsedAmount, selectedToken);
    if (netAmountAfterFees <= 0) {
      setQuoteError('Amount too small after fees');
      return;
    }

    setIsLoadingQuote(true);
    setQuoteError('');

    try {
      const result = await getQuote({
        originAsset,
        destinationAsset: selectedDestToken.assetId,
        amount: toSmallestUnits(netAmountAfterFees, selectedToken.decimals),
        recipient: crosschainRecipient,
        refundTo: publicKey?.toString() || '',
        dry: true,
        slippageTolerance: 100,
      });
      setQuote(result);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to get quote';
      setQuoteError(message);
      setQuote(null);
    } finally {
      setIsLoadingQuote(false);
    }
  }, [selectedDestToken, crosschainRecipient, parsedAmount, selectedToken, publicKey]);

  useEffect(() => {
    if (connected && publicKey && mainMode === 'send') {
      loadBalances();
    }
  }, [connected, publicKey, mainMode, loadBalances]);

  useEffect(() => {
    if (mainMode === 'send' && payMode === 'crosschain') {
      loadDestinationTokens();
    }
  }, [mainMode, payMode, destinationChain, loadDestinationTokens]);

  useEffect(() => {
    if (mainMode !== 'send' || payMode !== 'crosschain') return;

    const timer = setTimeout(() => {
      fetchQuoteForSend();
    }, 500);

    return () => clearTimeout(timer);
  }, [mainMode, payMode, fetchQuoteForSend]);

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

  const handleProceed = () => {
    if (payMode === 'solana') {
      if (!canProceed) return;
      if (!hasEnoughBalance) {
        router.push(`/dashboard?token=${selectedToken.symbol}&action=deposit`);
        return;
      }
      setStep('confirm');
    } else {
      if (!canProceedCrosschain) return;
      setStep('confirm');
    }
  };

  const handleGenerateLink = () => {
    if (!canGenerateLink) return;

    const baseUrl = typeof window !== 'undefined' ? window.location.origin : '';
    const params = new URLSearchParams({
      mode: payMode,
      token: selectedToken.symbol,
      address: receiveAddress,
    });

    if (amount && parsedAmount > 0) {
      params.set('amount', amount);
    }

    const link = `${baseUrl}/pay/request?${params.toString()}`;
    setGeneratedLink(link);
  };

  const handleCopyLink = async () => {
    if (!generatedLink) return;
    try {
      await navigator.clipboard.writeText(generatedLink);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setErrorMessage('Failed to copy link');
    }
  };

  const handleConfirmPaySolana = async () => {
    if (!publicKey || !hasEnoughBalance) return;

    setStep('processing');
    setStatusMessage('Generating ZK proof...');

    try {
      const { getGhostClient } = await import('@/lib/ghost-client');
      const client = getGhostClient(connection, wallet);
      await client.initialize();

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

  const handleConfirmPayCrosschain = async () => {
    if (!publicKey || !selectedDestToken || !quote) return;

    setStep('processing');
    setStatusMessage('Getting final quote...');

    try {
      const netAmountAfterFees = calculateNetWithdraw(parsedAmount, selectedToken);
      const originAsset = GHOST_TO_NEAR_ASSET[selectedToken.symbol];
      const finalQuote = await getQuote({
        originAsset,
        destinationAsset: selectedDestToken.assetId,
        amount: toSmallestUnits(netAmountAfterFees, selectedToken.decimals),
        recipient: crosschainRecipient,
        refundTo: publicKey.toString(),
        dry: false,
        slippageTolerance: 100,
      });

      if (!finalQuote.quote.depositAddress) {
        throw new Error('No deposit address received');
      }

      setDepositAddress(finalQuote.quote.depositAddress);
      setStatusMessage('Generating ZK proof for withdrawal...');

      const { getGhostClient } = await import('@/lib/ghost-client');
      const client = getGhostClient(connection, wallet);
      await client.initialize();

      const result = await client.withdraw(selectedToken, parsedAmount, finalQuote.quote.depositAddress);

      if (!result.success) {
        throw new Error(result.error || 'Withdrawal failed');
      }

      setTxSignature(result.signature || '');
      setStatusMessage('Waiting for crosschain swap...');
      setCrosschainStatus('PENDING_DEPOSIT');

      const pollStatus = async () => {
        const maxAttempts = 60;
        let attempts = 0;
        let incompleteCount = 0;

        while (attempts < maxAttempts) {
          await new Promise(r => setTimeout(r, 5000));
          attempts++;

          try {
            const status = await getSwapStatus(finalQuote.quote.depositAddress!);
            setCrosschainStatus(status.status);

            if (status.status === 'SUCCESS') {
              setStep('success');
              const updatedBalances = await client.getPrivateBalances();
              setPrivateBalances(updatedBalances);
              return;
            } else if (status.status === 'FAILED') {
              throw new Error('Swap failed - funds may be refunded');
            } else if (status.status === 'REFUNDED') {
              throw new Error('Swap refunded - check your wallet');
            } else if (status.status === 'INCOMPLETE_DEPOSIT') {
              incompleteCount++;
              if (incompleteCount >= 12) {
                throw new Error('Deposit amount mismatch - this may resolve automatically or be refunded');
              }
              setStatusMessage('Waiting for deposit confirmation...');
            } else if (status.status === 'PROCESSING') {
              setStatusMessage('Crosschain swap in progress...');
            } else {
              setStatusMessage(`Status: ${status.status.toLowerCase().replace(/_/g, ' ')}...`);
            }
          } catch (err) {
            if (err instanceof Error && err.message.includes('Swap')) {
              throw err;
            }
          }
        }

        throw new Error('Swap timeout - please check status manually');
      };

      await pollStatus();
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      setErrorMessage(message);
      setStep('error');
    }
  };

  const handleReset = () => {
    setStep('input');
    setAmount('');
    setRecipientAddress('');
    setCrosschainRecipient('');
    setStatusMessage('');
    setTxSignature('');
    setErrorMessage('');
    setQuote(null);
    setQuoteError('');
    setCrosschainStatus(null);
    setDepositAddress('');
    setGeneratedLink('');
    setCopied(false);
  };

  useEffect(() => {
    if (mainMode === 'send') {
      setSelectedIntermediaryWallet(null);
    }
    setStep('input');
    setAmount('');
    setRecipientAddress('');
    setCrosschainRecipient('');
    setStatusMessage('');
    setTxSignature('');
    setErrorMessage('');
    setQuote(null);
    setQuoteError('');
    setCrosschainStatus(null);
    setDepositAddress('');
    setGeneratedLink('');
    setCopied(false);
  }, [mainMode, payMode]);

  if (!connected) {
    return (
      <div className="min-h-screen bg-stone-50">
        <div className="fixed top-1/4 right-[15%] w-72 h-72 bg-stone-200/40 rounded-full blur-3xl animate-pulse-slow pointer-events-none" />
        <div className="fixed bottom-1/4 left-[10%] w-56 h-56 bg-stone-300/30 rounded-full blur-3xl animate-pulse-slow delay-500 pointer-events-none" />

        <header className="relative z-10 bg-stone-50">
          <div className="max-w-7xl mx-auto px-6 lg:px-8">
            <div className="flex items-center justify-between h-16 lg:h-20 border-b-2 border-stone-900">
              <Link href="/" className="flex items-center gap-3 cursor-pointer">
                <Image src="/ghost-logo.jpg" alt="Ghost" width={40} height={40} className="grayscale contrast-125 hover:grayscale-0 transition-all duration-300" />
                <span className="font-[family-name:var(--font-display)] text-xl font-semibold tracking-tight uppercase">Ghost</span>
              </Link>
              <div className="flex items-center gap-2 px-4 py-2 border-2 border-stone-900">
                <span className="relative flex h-2 w-2">
                  <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-green-600 opacity-75"></span>
                  <span className="relative inline-flex rounded-full h-2 w-2 bg-green-600"></span>
                </span>
                <span className="font-[family-name:var(--font-mono)] text-xs uppercase tracking-widest">Mainnet</span>
              </div>
            </div>
          </div>
        </header>

        <main className="flex items-center justify-center min-h-[calc(100vh-80px)] relative z-10 px-8">
          <div className="text-center max-w-md">
            <div className="w-24 h-24 mx-auto mb-10 border-2 border-stone-900 flex items-center justify-center">
              <svg className="w-12 h-12 text-stone-400" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="1">
                <path strokeLinecap="round" strokeLinejoin="round" d="M12 19l9 2-9-18-9 18 9-2zm0 0v-8" />
              </svg>
            </div>
            <p className="font-[family-name:var(--font-mono)] text-xs uppercase tracking-[0.25em] text-stone-400 mb-4">
              Private Payments
            </p>
            <h1 className="font-[family-name:var(--font-display)] text-4xl lg:text-5xl font-semibold tracking-tight text-stone-900 mb-4 leading-tight">
              Send & Receive<br />Privately
            </h1>
            <p className="font-[family-name:var(--font-body)] text-base lg:text-lg text-stone-500 mb-10 leading-relaxed">
              Connect your wallet to send private payments or request payments from others.
            </p>
            <WalletMultiButton />
          </div>
        </main>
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
              <Link href="/dashboard" className="font-[family-name:var(--font-body)] text-sm tracking-wide uppercase text-stone-500 hover:text-stone-900 transition-colors cursor-pointer py-2">
                Dashboard
              </Link>
              <span className="font-[family-name:var(--font-body)] text-sm font-semibold tracking-wide uppercase">
                Pay
              </span>
              <Link href="/swap" className="font-[family-name:var(--font-body)] text-sm tracking-wide uppercase text-stone-500 hover:text-stone-900 transition-colors cursor-pointer py-2">
                Swap
              </Link>
              <Link href="/earn" className="font-[family-name:var(--font-body)] text-sm tracking-wide uppercase text-stone-500 hover:text-stone-900 transition-colors cursor-pointer py-2">
                Earn
              </Link>
              <Link href="/stake" className="font-[family-name:var(--font-body)] text-sm tracking-wide uppercase text-stone-500 hover:text-stone-900 transition-colors cursor-pointer py-2">
                Stake
              </Link>
              <Link href="/markets" className="font-[family-name:var(--font-body)] text-sm tracking-wide uppercase text-stone-500 hover:text-stone-900 transition-colors cursor-pointer py-2">
                Markets
              </Link>
              <div className="flex items-center gap-2 pl-6 lg:pl-8 border-l-2 border-stone-900">
                <span className="relative flex h-2 w-2">
                  <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-green-600 opacity-75"></span>
                  <span className="relative inline-flex rounded-full h-2 w-2 bg-green-600"></span>
                </span>
                <span className="font-[family-name:var(--font-mono)] text-xs uppercase tracking-widest">Live</span>
              </div>
              <WalletMultiButton />
            </nav>
          </div>
        </div>
      </header>

      <main className="relative z-10 py-12">
        <div style={{ maxWidth: '560px', margin: '0 auto', padding: '0 24px' }}>
          <div style={{ marginBottom: '32px' }}>
            <p className="font-[family-name:var(--font-mono)] text-xs uppercase tracking-[0.25em] text-stone-400 mb-2">
              Private Transfer
            </p>
            <h1 className="font-[family-name:var(--font-display)] text-4xl font-semibold text-stone-900">
              {mainMode === 'send' ? 'Pay Anyone' : 'Request Payment'}
            </h1>
          </div>

          {step === 'input' && (
            <div className="flex mb-4 border-2 border-stone-900">
              <button
                onClick={() => setMainMode('send')}
                className={`flex-1 py-3 font-[family-name:var(--font-mono)] text-sm uppercase tracking-wider transition-colors ${
                  mainMode === 'send'
                    ? 'bg-stone-900 text-white'
                    : 'bg-white text-stone-500 hover:text-stone-900'
                }`}
              >
                Send
              </button>
              <button
                onClick={() => setMainMode('receive')}
                className={`flex-1 py-3 font-[family-name:var(--font-mono)] text-sm uppercase tracking-wider transition-colors ${
                  mainMode === 'receive'
                    ? 'bg-stone-900 text-white'
                    : 'bg-white text-stone-500 hover:text-stone-900'
                }`}
              >
                Receive
              </button>
            </div>
          )}

          {step === 'input' && (
            <div className="flex mb-6 border border-stone-200">
              <button
                onClick={() => setPayMode('solana')}
                className={`flex-1 py-2 font-[family-name:var(--font-mono)] text-xs uppercase tracking-wider transition-colors ${
                  payMode === 'solana'
                    ? 'bg-stone-100 text-stone-900'
                    : 'bg-white text-stone-400 hover:text-stone-600'
                }`}
              >
                Solana
              </button>
              <button
                onClick={() => setPayMode('crosschain')}
                className={`flex-1 py-2 font-[family-name:var(--font-mono)] text-xs uppercase tracking-wider transition-colors ${
                  payMode === 'crosschain'
                    ? 'bg-stone-100 text-stone-900'
                    : 'bg-white text-stone-400 hover:text-stone-600'
                }`}
              >
                Crosschain
              </button>
            </div>
          )}

          <div style={{ backgroundColor: 'white', border: '2px solid #0c0a09', padding: '32px' }}>

            {mainMode === 'send' && step === 'input' && (
              <>
                {payMode === 'solana' && (
                  <div style={{ marginBottom: '24px' }}>
                    <label className="font-[family-name:var(--font-mono)] text-xs uppercase tracking-[0.2em] text-stone-400" style={{ display: 'block', marginBottom: '12px' }}>
                      Recipient Address
                    </label>
                    <input
                      type="text"
                      placeholder="Enter Solana address..."
                      value={recipientAddress}
                      onChange={(e) => setRecipientAddress(e.target.value)}
                      className="w-full py-4 px-5 font-[family-name:var(--font-mono)] text-sm bg-stone-50 border-2 border-stone-200 focus:border-stone-900 transition-colors placeholder:text-stone-400"
                    />
                    {recipientAddress && !isValidSolanaAddress(recipientAddress) && (
                      <p className="font-[family-name:var(--font-mono)] text-xs text-red-500 mt-2">Invalid Solana address</p>
                    )}
                    {isOwnAddress && (
                      <p className="font-[family-name:var(--font-mono)] text-xs text-amber-600 mt-2">Cannot send to your own address. Use withdraw instead.</p>
                    )}
                  </div>
                )}

                {payMode === 'crosschain' && (
                  <>
                    <div style={{ marginBottom: '24px' }}>
                      <label className="font-[family-name:var(--font-mono)] text-xs uppercase tracking-[0.2em] text-stone-400" style={{ display: 'block', marginBottom: '12px' }}>
                        Destination Chain
                      </label>
                      <select
                        value={destinationChain}
                        onChange={(e) => setDestinationChain(e.target.value)}
                        className="w-full py-4 px-5 font-[family-name:var(--font-mono)] text-sm bg-stone-50 border-2 border-stone-200 focus:border-stone-900 transition-colors"
                      >
                        {Object.entries(SUPPORTED_CHAINS).map(([id, chain]) => (
                          <option key={id} value={id}>{chain.name}</option>
                        ))}
                      </select>
                    </div>

                    <div style={{ marginBottom: '24px' }}>
                      <label className="font-[family-name:var(--font-mono)] text-xs uppercase tracking-[0.2em] text-stone-400" style={{ display: 'block', marginBottom: '12px' }}>
                        Receive Token
                      </label>
                      <select
                        value={selectedDestToken?.assetId || ''}
                        onChange={(e) => {
                          const token = destinationTokens.find(t => t.assetId === e.target.value);
                          setSelectedDestToken(token || null);
                        }}
                        className="w-full py-4 px-5 font-[family-name:var(--font-mono)] text-sm bg-stone-50 border-2 border-stone-200 focus:border-stone-900 transition-colors"
                      >
                        {destinationTokens.map((token) => (
                          <option key={token.assetId} value={token.assetId}>
                            {token.symbol} {token.price ? `($${token.price.toFixed(2)})` : ''}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div style={{ marginBottom: '24px' }}>
                      <label className="font-[family-name:var(--font-mono)] text-xs uppercase tracking-[0.2em] text-stone-400" style={{ display: 'block', marginBottom: '12px' }}>
                        Recipient Address ({SUPPORTED_CHAINS[destinationChain]?.name})
                      </label>
                      <input
                        type="text"
                        placeholder={`Enter ${SUPPORTED_CHAINS[destinationChain]?.name} address...`}
                        value={crosschainRecipient}
                        onChange={(e) => setCrosschainRecipient(e.target.value)}
                        className="w-full py-4 px-5 font-[family-name:var(--font-mono)] text-sm bg-stone-50 border-2 border-stone-200 focus:border-stone-900 transition-colors placeholder:text-stone-400"
                      />
                    </div>
                  </>
                )}

                <div style={{ marginBottom: '24px' }}>
                  <label className="font-[family-name:var(--font-mono)] text-xs uppercase tracking-[0.2em] text-stone-400" style={{ display: 'block', marginBottom: '12px' }}>
                    Send Token
                  </label>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
                    {SUPPORTED_TOKENS.filter(token =>
                      payMode === 'solana' || GHOST_TO_NEAR_ASSET[token.symbol]
                    ).map((token) => {
                      const isSelected = selectedToken.symbol === token.symbol;
                      const balance = privateBalances[token.symbol]?.balance || 0;
                      const isSupported = payMode === 'solana' || GHOST_TO_NEAR_ASSET[token.symbol];
                      return (
                        <button
                          key={token.symbol}
                          onClick={() => setSelectedToken(token)}
                          disabled={!isSupported}
                          style={{
                            padding: '10px 16px',
                            backgroundColor: isSelected ? '#0c0a09' : '#f5f5f4',
                            color: isSelected ? '#fafaf9' : '#78716c',
                            border: isSelected ? 'none' : '1px solid #e7e5e4',
                            cursor: isSupported ? 'pointer' : 'not-allowed',
                            opacity: isSupported ? 1 : 0.5,
                          }}
                          className="font-[family-name:var(--font-mono)] text-sm transition-all"
                        >
                          <span>{token.symbol}</span>
                          <span className={`ml-2 text-xs ${isSelected ? 'text-stone-400' : 'text-stone-400'}`}>
                            {isLoadingBalances ? '...' : formatTokenAmount(balance, token.decimals, 2)}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div style={{ marginBottom: '24px' }}>
                  <label className="font-[family-name:var(--font-mono)] text-xs uppercase tracking-[0.2em] text-stone-400" style={{ display: 'block', marginBottom: '12px' }}>
                    Amount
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
                    <div
                      className="font-[family-name:var(--font-mono)] text-sm text-stone-400"
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        padding: '0 24px',
                        backgroundColor: '#f5f5f4',
                        border: '1px solid #e7e5e4',
                      }}
                    >
                      {selectedToken.symbol}
                    </div>
                  </div>
                  <div className="flex justify-between mt-2">
                    <span className="font-[family-name:var(--font-mono)] text-xs text-stone-400">
                      Available: {formatTokenAmount(currentBalance, selectedToken.decimals, 4)} {selectedToken.symbol}
                    </span>
                    {currentBalance > 0 && (
                      <button onClick={handleMaxClick} className="font-[family-name:var(--font-mono)] text-xs text-stone-500 hover:text-stone-900 transition-colors cursor-pointer">
                        Max
                      </button>
                    )}
                  </div>
                </div>

                {payMode === 'crosschain' && (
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
                          <span className="font-[family-name:var(--font-mono)] text-xs text-stone-500">You Send</span>
                          <span className="font-[family-name:var(--font-mono)] text-xs text-stone-700">
                            {formatTokenAmount(parsedAmount, selectedToken.decimals, 4)} {selectedToken.symbol}
                          </span>
                        </div>
                        <div className="flex justify-between mb-2">
                          <span className="font-[family-name:var(--font-mono)] text-xs text-stone-500">Ghost Fee</span>
                          <span className="font-[family-name:var(--font-mono)] text-xs text-stone-500">
                            -{formatTokenAmount(withdrawFee, selectedToken.decimals, 4)} {selectedToken.symbol}
                          </span>
                        </div>
                        <div className="flex justify-between mb-2 pt-2 border-t border-stone-200">
                          <span className="font-[family-name:var(--font-mono)] text-xs text-stone-500">Recipient Gets</span>
                          <span className="font-[family-name:var(--font-mono)] text-xs font-semibold text-green-600">
                            ~{quote.quote.amountOutFormatted} {selectedDestToken?.symbol} (~${quote.quote.amountOutUsd})
                          </span>
                        </div>
                        <div className="flex justify-between">
                          <span className="font-[family-name:var(--font-mono)] text-xs text-stone-500">Est. Time</span>
                          <span className="font-[family-name:var(--font-mono)] text-xs text-stone-700">~{quote.quote.timeEstimate}s</span>
                        </div>
                      </>
                    ) : (
                      <p className="font-[family-name:var(--font-mono)] text-xs text-stone-400">
                        Enter amount and recipient to see quote
                      </p>
                    )}
                  </div>
                )}

                {payMode === 'solana' && isValidAmount && meetsMinimum && (
                  <div className="mb-6 p-4 bg-stone-50 border border-stone-200">
                    <div className="flex justify-between mb-2">
                      <span className="font-[family-name:var(--font-mono)] text-xs text-stone-500">Network Fee</span>
                      <span className="font-[family-name:var(--font-mono)] text-xs text-stone-700">
                        {formatTokenAmount(withdrawFee, selectedToken.decimals, 4)} {selectedToken.symbol}
                      </span>
                    </div>
                    <div className="flex justify-between pt-2 border-t border-stone-200">
                      <span className="font-[family-name:var(--font-mono)] text-xs text-stone-500">Recipient Gets</span>
                      <span className="font-[family-name:var(--font-mono)] text-xs font-semibold text-stone-900">
                        ~{formatTokenAmount(netAmount, selectedToken.decimals, 4)} {selectedToken.symbol}
                      </span>
                    </div>
                  </div>
                )}

                {isValidAmount && meetsMinimum && !hasEnoughBalance && (
                  <div className="mb-6 p-4 bg-amber-50 border-2 border-amber-400">
                    <div className="flex items-start gap-3">
                      <svg className="w-5 h-5 text-amber-600 flex-shrink-0 mt-0.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2">
                        <path strokeLinecap="round" strokeLinejoin="round" d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
                      </svg>
                      <div>
                        <p className="font-[family-name:var(--font-body)] text-sm font-semibold text-amber-800">Insufficient Balance</p>
                        <p className="font-[family-name:var(--font-mono)] text-xs text-amber-600 mt-1">
                          You need {formatTokenAmount(parsedAmount - currentBalance, selectedToken.decimals, 4)} more {selectedToken.symbol}.
                        </p>
                      </div>
                    </div>
                  </div>
                )}

                <div className="flex items-center gap-2 p-3 bg-stone-50 border border-stone-100 mb-6">
                  <svg className="w-4 h-4 text-stone-400 flex-shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="1.5">
                    <path strokeLinecap="round" strokeLinejoin="round" d="M11.25 11.25l.041-.02a.75.75 0 011.063.852l-.708 2.836a.75.75 0 001.063.853l.041-.021M21 12a9 9 0 11-18 0 9 9 0 0118 0zm-9-3.75h.008v.008H12V8.25z" />
                  </svg>
                  <span className="font-[family-name:var(--font-mono)] text-xs text-stone-400">
                    Minimum: {selectedToken.minWithdraw} {selectedToken.symbol}
                    {payMode === 'crosschain' && ' • Powered by NEAR Intents'}
                  </span>
                </div>

                <button
                  onClick={handleProceed}
                  disabled={payMode === 'solana' ? !canProceed : !canProceedCrosschain}
                  className="font-[family-name:var(--font-body)] font-medium transition-all w-full py-4"
                  style={{
                    backgroundColor: (payMode === 'solana' ? canProceed : canProceedCrosschain) ? '#0c0a09' : '#e7e5e4',
                    color: (payMode === 'solana' ? canProceed : canProceedCrosschain) ? '#fafaf9' : '#a8a29e',
                    border: 'none',
                    cursor: (payMode === 'solana' ? canProceed : canProceedCrosschain) ? 'pointer' : 'not-allowed',
                  }}
                >
                  Continue
                </button>
              </>
            )}

            {mainMode === 'receive' && step === 'input' && (
              <>
                <div style={{ marginBottom: '24px' }}>
                  <label className="font-[family-name:var(--font-mono)] text-xs uppercase tracking-[0.2em] text-stone-400" style={{ display: 'block', marginBottom: '12px' }}>
                    Request Token
                  </label>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
                    {SUPPORTED_TOKENS.filter(token =>
                      payMode === 'solana' || GHOST_TO_NEAR_ASSET[token.symbol]
                    ).map((token) => {
                      const isSelected = selectedToken.symbol === token.symbol;
                      const isSupported = payMode === 'solana' || GHOST_TO_NEAR_ASSET[token.symbol];
                      return (
                        <button
                          key={token.symbol}
                          onClick={() => setSelectedToken(token)}
                          disabled={!isSupported}
                          style={{
                            padding: '10px 16px',
                            backgroundColor: isSelected ? '#0c0a09' : '#f5f5f4',
                            color: isSelected ? '#fafaf9' : '#78716c',
                            border: isSelected ? 'none' : '1px solid #e7e5e4',
                            cursor: isSupported ? 'pointer' : 'not-allowed',
                            opacity: isSupported ? 1 : 0.5,
                          }}
                          className="font-[family-name:var(--font-mono)] text-sm transition-all"
                        >
                          {token.symbol}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div style={{ marginBottom: '24px' }}>
                  <label className="font-[family-name:var(--font-mono)] text-xs uppercase tracking-[0.2em] text-stone-400" style={{ display: 'block', marginBottom: '12px' }}>
                    Amount <span className="text-stone-300">(Optional)</span>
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
                    <div
                      className="font-[family-name:var(--font-mono)] text-sm text-stone-400"
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        padding: '0 24px',
                        backgroundColor: '#f5f5f4',
                        border: '1px solid #e7e5e4',
                      }}
                    >
                      {selectedToken.symbol}
                    </div>
                  </div>
                  <p className="font-[family-name:var(--font-mono)] text-xs text-stone-400 mt-2">
                    Leave empty to let sender choose amount
                  </p>
                </div>

                <div style={{ marginBottom: '24px' }}>
                  <label className="font-[family-name:var(--font-mono)] text-xs uppercase tracking-[0.2em] text-stone-400" style={{ display: 'block', marginBottom: '12px' }}>
                    Privacy Receive Address
                  </label>

                  {activeIntermediaryWallets.length > 0 ? (
                    <div className="mb-3">
                      <select
                        value={selectedIntermediaryWallet?.publicKey || ''}
                        onChange={(e) => {
                          const w = activeIntermediaryWallets.find(wallet => wallet.publicKey === e.target.value);
                          if (w) {
                            setSelectedIntermediaryWallet(w);
                            setReceiveAddress(w.publicKey);
                          }
                        }}
                        className="w-full py-4 px-5 font-[family-name:var(--font-mono)] text-sm bg-stone-50 border-2 border-stone-200 focus:border-stone-900 transition-colors"
                      >
                        {activeIntermediaryWallets.map((w) => (
                          <option key={w.publicKey} value={w.publicKey}>
                            {w.label || `Privacy Wallet #${w.index}`} - {shortenAddress(w.publicKey)}
                          </option>
                        ))}
                      </select>
                    </div>
                  ) : (
                    <div className="mb-3 p-4 bg-amber-50 border-2 border-amber-300">
                      <p className="font-[family-name:var(--font-body)] text-sm text-amber-800 mb-2">
                        No privacy wallet found
                      </p>
                      <p className="font-[family-name:var(--font-mono)] text-xs text-amber-700 mb-3">
                        Create a privacy wallet to receive payments privately.
                        The sender won&apos;t be able to see your main wallet address.
                      </p>
                    </div>
                  )}

                  <button
                    onClick={handleCreateIntermediaryWallet}
                    disabled={isCreatingIntermediaryWallet}
                    className="w-full py-3 font-[family-name:var(--font-mono)] text-xs bg-stone-100 hover:bg-stone-200 transition-colors border border-stone-200 flex items-center justify-center gap-2"
                  >
                    {isCreatingIntermediaryWallet ? (
                      <>
                        <svg className="w-4 h-4 animate-spin" viewBox="0 0 24 24" fill="none">
                          <circle cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="2" strokeOpacity="0.25" />
                          <path d="M12 2a10 10 0 0110 10" stroke="currentColor" strokeWidth="2" />
                        </svg>
                        Creating...
                      </>
                    ) : (
                      <>
                        <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2">
                          <path strokeLinecap="round" strokeLinejoin="round" d="M12 4v16m8-8H4" />
                        </svg>
                        Create New Privacy Wallet
                      </>
                    )}
                  </button>

                  {selectedIntermediaryWallet && (
                    <div className="mt-3 p-3 bg-green-50 border border-green-200">
                      <p className="font-[family-name:var(--font-mono)] text-xs text-green-700 mb-1">
                        RECEIVE ADDRESS (Privacy Protected)
                      </p>
                      <p className="font-[family-name:var(--font-mono)] text-xs text-green-900 break-all">
                        {receiveAddress}
                      </p>
                    </div>
                  )}
                </div>

                <div className="mb-6 p-4 bg-stone-50 border border-stone-200">
                  <div className="flex items-start gap-3">
                    <svg className="w-5 h-5 text-stone-400 flex-shrink-0 mt-0.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="1.5">
                      <path strokeLinecap="round" strokeLinejoin="round" d="M9 12.75L11.25 15 15 9.75m-3-7.036A11.959 11.959 0 013.598 6 11.99 11.99 0 003 9.749c0 5.592 3.824 10.29 9 11.623 5.176-1.332 9-6.03 9-11.622 0-1.31-.21-2.571-.598-3.751h-.152c-3.196 0-6.1-1.248-8.25-3.285z" />
                    </svg>
                    <div>
                      <p className="font-[family-name:var(--font-body)] text-sm font-medium text-stone-700">
                        {payMode === 'solana' ? 'Private Solana Receive' : 'Private Crosschain Receive'}
                      </p>
                      <p className="font-[family-name:var(--font-mono)] text-xs text-stone-400 mt-1">
                        {payMode === 'solana'
                          ? 'Funds are received to a privacy wallet, then deposited to Privacy Cash and withdrawn to your main wallet with ZK proof. The sender never sees your main wallet.'
                          : 'Funds are bridged from any chain to your privacy wallet, then deposited to Privacy Cash and withdrawn to your main wallet. Complete privacy from sender to you.'
                        }
                      </p>
                      <Link
                        href="/receive"
                        className="inline-block mt-2 font-[family-name:var(--font-mono)] text-xs text-stone-500 hover:text-stone-900 underline"
                      >
                        Manage privacy wallets
                      </Link>
                    </div>
                  </div>
                </div>

                <button
                  onClick={handleGenerateLink}
                  disabled={!canGenerateLink}
                  className="font-[family-name:var(--font-body)] font-medium transition-all w-full py-4 mb-4"
                  style={{
                    backgroundColor: canGenerateLink ? '#0c0a09' : '#e7e5e4',
                    color: canGenerateLink ? '#fafaf9' : '#a8a29e',
                    border: 'none',
                    cursor: canGenerateLink ? 'pointer' : 'not-allowed',
                  }}
                >
                  Generate Payment Link
                </button>

                {generatedLink && (
                  <div className="p-4 bg-green-50 border-2 border-green-200">
                    <p className="font-[family-name:var(--font-mono)] text-xs text-green-700 mb-3">
                      Share this link to request payment:
                    </p>
                    <div className="flex gap-2">
                      <input
                        type="text"
                        readOnly
                        value={generatedLink}
                        className="flex-1 py-2 px-3 font-[family-name:var(--font-mono)] text-xs bg-white border border-green-200 text-stone-600"
                      />
                      <button
                        onClick={handleCopyLink}
                        className="px-4 py-2 font-[family-name:var(--font-mono)] text-xs bg-green-600 text-white hover:bg-green-700 transition-colors"
                      >
                        {copied ? 'Copied!' : 'Copy'}
                      </button>
                    </div>
                  </div>
                )}
              </>
            )}

            {mainMode === 'send' && step === 'confirm' && (
              <>
                <div className="text-center mb-8">
                  <div className="w-16 h-16 mx-auto mb-4 bg-stone-100 rounded-full flex items-center justify-center">
                    {payMode === 'crosschain' ? (
                      <svg className="w-8 h-8 text-stone-600" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="1.5">
                        <path strokeLinecap="round" strokeLinejoin="round" d="M7.5 21L3 16.5m0 0L7.5 12M3 16.5h13.5m0-13.5L21 7.5m0 0L16.5 12M21 7.5H7.5" />
                      </svg>
                    ) : (
                      <svg className="w-8 h-8 text-stone-600" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="1.5">
                        <path strokeLinecap="round" strokeLinejoin="round" d="M12 19l9 2-9-18-9 18 9-2zm0 0v-8" />
                      </svg>
                    )}
                  </div>
                  <h2 className="font-[family-name:var(--font-display)] text-2xl font-semibold text-stone-900 mb-2">
                    Confirm {payMode === 'crosschain' ? 'Crosschain ' : ''}Payment
                  </h2>
                  <p className="font-[family-name:var(--font-body)] text-sm text-stone-500">
                    Review the details before sending
                  </p>
                </div>

                <div className="space-y-4 mb-8">
                  {payMode === 'crosschain' && (
                    <div className="flex justify-between py-3 border-b border-stone-100">
                      <span className="font-[family-name:var(--font-mono)] text-xs uppercase text-stone-400">Destination</span>
                      <span className="font-[family-name:var(--font-mono)] text-sm text-stone-900">{SUPPORTED_CHAINS[destinationChain]?.name}</span>
                    </div>
                  )}
                  <div className="flex justify-between py-3 border-b border-stone-100">
                    <span className="font-[family-name:var(--font-mono)] text-xs uppercase text-stone-400">To</span>
                    <span className="font-[family-name:var(--font-mono)] text-sm text-stone-900">
                      {shortenAddress(payMode === 'solana' ? recipientAddress : crosschainRecipient)}
                    </span>
                  </div>
                  <div className="flex justify-between py-3 border-b border-stone-100">
                    <span className="font-[family-name:var(--font-mono)] text-xs uppercase text-stone-400">You Send</span>
                    <span className="font-[family-name:var(--font-mono)] text-sm font-semibold text-stone-900">
                      {formatTokenAmount(parsedAmount, selectedToken.decimals, 4)} {selectedToken.symbol}
                    </span>
                  </div>
                  <div className="flex justify-between py-3">
                    <span className="font-[family-name:var(--font-mono)] text-xs uppercase text-stone-400">Recipient Gets</span>
                    <span className="font-[family-name:var(--font-mono)] text-sm font-semibold text-green-600">
                      {payMode === 'crosschain' && quote
                        ? `~${quote.quote.amountOutFormatted} ${selectedDestToken?.symbol}`
                        : `~${formatTokenAmount(netAmount, selectedToken.decimals, 4)} ${selectedToken.symbol}`
                      }
                    </span>
                  </div>
                </div>

                <div className="flex gap-4">
                  <button
                    onClick={() => setStep('input')}
                    className="flex-1 py-4 font-[family-name:var(--font-body)] font-medium bg-stone-100 text-stone-600 hover:bg-stone-200 transition-colors cursor-pointer"
                  >
                    Back
                  </button>
                  <button
                    onClick={payMode === 'solana' ? handleConfirmPaySolana : handleConfirmPayCrosschain}
                    className="flex-1 py-4 font-[family-name:var(--font-body)] font-medium bg-stone-900 text-white hover:bg-stone-800 transition-colors cursor-pointer"
                  >
                    Send Payment
                  </button>
                </div>
              </>
            )}

            {step === 'processing' && (
              <div className="text-center py-8">
                <div className="w-20 h-20 mx-auto mb-6 bg-stone-100 rounded-full flex items-center justify-center">
                  <svg className="w-10 h-10 text-stone-600 animate-spin" viewBox="0 0 24 24" fill="none">
                    <circle cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="2" strokeOpacity="0.25" />
                    <path d="M12 2a10 10 0 0110 10" stroke="currentColor" strokeWidth="2" />
                  </svg>
                </div>
                <h2 className="font-[family-name:var(--font-display)] text-2xl font-semibold text-stone-900 mb-2">
                  Processing Payment
                </h2>
                <p className="font-[family-name:var(--font-body)] text-sm text-stone-500 mb-4">
                  {statusMessage || 'Please wait...'}
                </p>
                {crosschainStatus && (
                  <div className="inline-flex items-center gap-2 px-3 py-1 bg-blue-50 rounded-full mb-4">
                    <span className="relative flex h-2 w-2">
                      <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-blue-400 opacity-75"></span>
                      <span className="relative inline-flex rounded-full h-2 w-2 bg-blue-500"></span>
                    </span>
                    <span className="font-[family-name:var(--font-mono)] text-xs text-blue-700">
                      {crosschainStatus.replace('_', ' ')}
                    </span>
                  </div>
                )}
                <p className="font-[family-name:var(--font-mono)] text-xs text-stone-400">
                  Do not close this window
                </p>
              </div>
            )}

            {step === 'success' && (
              <div className="text-center py-8">
                <div className="w-20 h-20 mx-auto mb-6 bg-green-100 rounded-full flex items-center justify-center">
                  <svg className="w-10 h-10 text-green-600" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2">
                    <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
                  </svg>
                </div>
                <h2 className="font-[family-name:var(--font-display)] text-2xl font-semibold text-stone-900 mb-2">
                  Payment Sent!
                </h2>
                <p className="font-[family-name:var(--font-body)] text-sm text-stone-500 mb-6">
                  {payMode === 'crosschain' && quote
                    ? `~${quote.quote.amountOutFormatted} ${selectedDestToken?.symbol} sent to ${shortenAddress(crosschainRecipient)} on ${SUPPORTED_CHAINS[destinationChain]?.name}`
                    : `${formatTokenAmount(netAmount, selectedToken.decimals, 4)} ${selectedToken.symbol} sent to ${shortenAddress(recipientAddress)}`
                  }
                </p>

                {txSignature && (
                  <a
                    href={getExplorerUrl(txSignature)}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-2 font-[family-name:var(--font-mono)] text-xs text-stone-500 hover:text-stone-900 transition-colors mb-8"
                  >
                    View on Solana Explorer
                    <svg className="w-3 h-3" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2">
                      <path strokeLinecap="round" strokeLinejoin="round" d="M10 6H6a2 2 0 00-2 2v10a2 2 0 002 2h10a2 2 0 002-2v-4M14 4h6m0 0v6m0-6L10 14" />
                    </svg>
                  </a>
                )}

                <div className="flex gap-4">
                  <button
                    onClick={handleReset}
                    className="flex-1 py-4 font-[family-name:var(--font-body)] font-medium bg-stone-900 text-white hover:bg-stone-800 transition-colors cursor-pointer"
                  >
                    Send Another
                  </button>
                  <Link
                    href="/dashboard"
                    className="flex-1 py-4 font-[family-name:var(--font-body)] font-medium bg-stone-100 text-stone-600 hover:bg-stone-200 transition-colors text-center"
                  >
                    Dashboard
                  </Link>
                </div>
              </div>
            )}

            {step === 'error' && (
              <div className="text-center py-8">
                <div className="w-20 h-20 mx-auto mb-6 bg-red-100 rounded-full flex items-center justify-center">
                  <svg className="w-10 h-10 text-red-600" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2">
                    <line x1="18" y1="6" x2="6" y2="18" />
                    <line x1="6" y1="6" x2="18" y2="18" />
                  </svg>
                </div>
                <h2 className="font-[family-name:var(--font-display)] text-2xl font-semibold text-stone-900 mb-2">
                  Payment Failed
                </h2>
                <p className="font-[family-name:var(--font-body)] text-sm text-red-600 mb-4">
                  {errorMessage}
                </p>
                {depositAddress && (
                  <p className="font-[family-name:var(--font-mono)] text-xs text-stone-400 mb-8">
                    Deposit address: {shortenAddress(depositAddress)}
                  </p>
                )}

                <div className="flex gap-4">
                  <button
                    onClick={handleReset}
                    className="flex-1 py-4 font-[family-name:var(--font-body)] font-medium bg-stone-900 text-white hover:bg-stone-800 transition-colors cursor-pointer"
                  >
                    Try Again
                  </button>
                  <Link
                    href="/dashboard"
                    className="flex-1 py-4 font-[family-name:var(--font-body)] font-medium bg-stone-100 text-stone-600 hover:bg-stone-200 transition-colors text-center"
                  >
                    Dashboard
                  </Link>
                </div>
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
                  {mainMode === 'receive'
                    ? 'Private Payment Request'
                    : payMode === 'crosschain'
                      ? 'Private Crosschain Payment'
                      : 'Private Payment'
                  }
                </p>
                <p className="font-[family-name:var(--font-mono)] text-xs text-stone-400 mt-1">
                  {mainMode === 'receive'
                    ? 'No data is stored. The payment link contains all necessary information for the sender to complete the private payment.'
                    : payMode === 'crosschain'
                      ? 'Your transaction is processed through a ZK-proof system and bridged via NEAR Intents. The link between your wallet and the recipient is not visible on-chain.'
                      : 'Your transaction is processed through a ZK-proof system. The link between your wallet and the recipient is not visible on-chain.'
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
