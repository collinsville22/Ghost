'use client';

import { useEffect, useCallback, useState, ChangeEvent } from 'react';
import { useWallet, useConnection } from '@solana/wallet-adapter-react';
import { WalletMultiButton } from '@solana/wallet-adapter-react-ui';
import Link from 'next/link';
import Image from 'next/image';
import { useGhostStore } from '@/store/useGhostStore';
import { SUPPORTED_TOKENS, Token } from '@/lib/tokens';
import { fetchGhostConfig, fetchTokenPrice } from '@/lib/api';
import { PrivateBalance } from '@/types';
import {
  formatTokenAmount,
  parseTokenAmount,
  calculateWithdrawFee,
  calculateNetWithdraw,
} from '@/lib/tokens';
import { isValidSolanaAddress, getExplorerUrl } from '@/lib/utils';

type TabType = 'deposit' | 'withdraw';
type TransactionStatus = 'idle' | 'preparing' | 'signing' | 'confirming' | 'success' | 'error';

export default function DashboardPage() {
  const wallet = useWallet();
  const { publicKey, connected, signMessage } = wallet;
  const { connection } = useConnection();
  const {
    selectedToken,
    setSelectedToken,
    setConfig,
    privateBalances,
    setPrivateBalances,
    setIsLoadingBalances,
    isLoadingBalances,
    clearBalances,
    showBalances,
    toggleShowBalances,
    transactionState,
    setTransactionState,
    resetTransactionState,
  } = useGhostStore();

  const [activeTab, setActiveTab] = useState<TabType>('deposit');
  const [amount, setAmount] = useState('');
  const [recipientAddress, setRecipientAddress] = useState('');
  const [useOwnWallet, setUseOwnWallet] = useState(true);

  const currentBalance = privateBalances[selectedToken.symbol]?.balance || 0;
  const parsedAmount = parseTokenAmount(amount, selectedToken.decimals);
  const isValidAmount = parsedAmount > 0;
  const meetsMinDeposit = activeTab === 'deposit' && parsedAmount >= selectedToken.minDeposit;
  const meetsMinWithdraw = activeTab === 'withdraw' && parsedAmount >= selectedToken.minWithdraw;
  const hasEnoughBalance = activeTab === 'withdraw' && parsedAmount <= currentBalance;
  const isValidRecipient = activeTab === 'withdraw' && (useOwnWallet || isValidSolanaAddress(recipientAddress));
  const isProcessing = ['preparing', 'signing', 'confirming'].includes(transactionState.status);

  const canSubmit =
    connected &&
    isValidAmount &&
    ((activeTab === 'deposit' && meetsMinDeposit) ||
      (activeTab === 'withdraw' && meetsMinWithdraw && hasEnoughBalance && isValidRecipient)) &&
    !isProcessing;

  const loadConfig = useCallback(async () => {
    try {
      const config = await fetchGhostConfig();
      setConfig(config);
    } catch {}
  }, [setConfig]);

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

  useEffect(() => {
    loadConfig();
  }, [loadConfig]);

  useEffect(() => {
    if (connected && publicKey) {
      loadBalances();
    } else {
      clearBalances();
    }
  }, [connected, publicKey, loadBalances, clearBalances]);

  useEffect(() => {
    if (publicKey && useOwnWallet) {
      setRecipientAddress(publicKey.toString());
    }
  }, [publicKey, useOwnWallet]);

  useEffect(() => {
    resetTransactionState();
    setAmount('');
  }, [activeTab, selectedToken, resetTransactionState]);

  const handleAmountChange = (e: ChangeEvent<HTMLInputElement>) => {
    const value = e.target.value;
    if (/^[0-9]*\.?[0-9]*$/.test(value)) {
      setAmount(value);
    }
  };

  const handleMaxClick = () => {
    if (activeTab === 'withdraw' && currentBalance > 0) {
      setAmount(formatTokenAmount(currentBalance, selectedToken.decimals, selectedToken.decimals));
    }
  };

  const handleSubmit = useCallback(async () => {
    if (!canSubmit || !publicKey) return;

    try {
      setTransactionState({ status: 'preparing', message: 'Generating ZK proof...' });
      const { getGhostClient } = await import('@/lib/ghost-client');
      const client = getGhostClient(connection, wallet);
      await client.initialize();

      let result;
      if (activeTab === 'deposit') {
        result = await client.deposit(selectedToken, parsedAmount, (status) => {
          setTransactionState({ status: status.phase as TransactionStatus, message: status.message });
        });
      } else {
        const recipient = useOwnWallet ? undefined : recipientAddress;
        result = await client.withdraw(selectedToken, parsedAmount, recipient);
      }

      if (result.success) {
        setTransactionState({
          status: 'success',
          message: `${activeTab === 'deposit' ? 'Deposit' : 'Withdrawal'} successful`,
          signature: result.signature,
        });
        const updatedBalances = await client.getPrivateBalances();
        setPrivateBalances(updatedBalances);
        setAmount('');
      } else {
        setTransactionState({
          status: 'error',
          message: result.error || 'Transaction failed',
        });
      }
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Unknown error';
      setTransactionState({
        status: 'error',
        message: errorMessage.includes(':') ? errorMessage : `Transaction failed: ${errorMessage}`,
      });
    }
  }, [canSubmit, publicKey, connection, wallet, activeTab, selectedToken, parsedAmount, useOwnWallet, recipientAddress, setTransactionState, setPrivateBalances]);

  if (!connected) {
    return (
      <div className="min-h-screen bg-stone-50">
        <div className="fixed top-1/4 right-[15%] w-72 h-72 bg-stone-200/40 rounded-full blur-3xl animate-pulse-slow pointer-events-none" />
        <div className="fixed bottom-1/4 left-[10%] w-56 h-56 bg-stone-300/30 rounded-full blur-3xl animate-pulse-slow delay-500 pointer-events-none" />

        <header className="relative z-10 bg-stone-50">
          <div className="max-w-7xl mx-auto px-6 lg:px-8">
            <div className="flex items-center justify-between h-16 lg:h-20 border-b-2 border-stone-900">
              <Link href="/" className="flex items-center gap-3 cursor-pointer">
                <Image
                  src="/ghost-logo.jpg"
                  alt="Ghost"
                  width={40}
                  height={40}
                  className="grayscale contrast-125 hover:grayscale-0 transition-all duration-300"
                />
                <span className="font-[family-name:var(--font-display)] text-xl font-semibold tracking-tight uppercase">
                  Ghost
                </span>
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
                <path strokeLinecap="round" strokeLinejoin="round" d="M21 12a2.25 2.25 0 00-2.25-2.25H15a3 3 0 11-6 0H5.25A2.25 2.25 0 003 12m18 0v6a2.25 2.25 0 01-2.25 2.25H5.25A2.25 2.25 0 013 18v-6m18 0V9M3 12V9m18 0a2.25 2.25 0 00-2.25-2.25H5.25A2.25 2.25 0 003 9m18 0V6a2.25 2.25 0 00-2.25-2.25H5.25A2.25 2.25 0 003 6v3" />
              </svg>
            </div>
            <p className="font-[family-name:var(--font-mono)] text-xs uppercase tracking-[0.25em] text-stone-400 mb-4">
              Authentication Required
            </p>
            <h1 className="font-[family-name:var(--font-display)] text-4xl lg:text-5xl font-semibold tracking-tight text-stone-900 mb-4 leading-tight">
              Connect
              <br />
              Wallet
            </h1>
            <p className="font-[family-name:var(--font-body)] text-base lg:text-lg text-stone-500 mb-10 leading-relaxed">
              Connect a Solana wallet to access your private balances and execute shielded transactions.
            </p>
            <WalletMultiButton />
            <p className="font-[family-name:var(--font-mono)] text-xs uppercase tracking-[0.15em] text-stone-400 mt-6">
              Phantom / Solflare / Backpack
            </p>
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
              <Image
                src="/ghost-logo.jpg"
                alt="Ghost"
                width={40}
                height={40}
                className="grayscale contrast-125 hover:grayscale-0 transition-all duration-300"
              />
              <span className="font-[family-name:var(--font-display)] text-xl font-semibold tracking-tight uppercase">
                Ghost
              </span>
            </Link>

            <nav className="flex items-center gap-8 lg:gap-10">
              <span className="font-[family-name:var(--font-body)] text-sm font-semibold tracking-wide uppercase">
                Dashboard
              </span>
              <Link
                href="/pay"
                className="font-[family-name:var(--font-body)] text-sm tracking-wide uppercase text-stone-500 hover:text-stone-900 transition-colors cursor-pointer py-2"
              >
                Pay
              </Link>
              <Link
                href="/swap"
                className="font-[family-name:var(--font-body)] text-sm tracking-wide uppercase text-stone-500 hover:text-stone-900 transition-colors cursor-pointer py-2"
              >
                Swap
              </Link>
              <Link
                href="/earn"
                className="font-[family-name:var(--font-body)] text-sm tracking-wide uppercase text-stone-500 hover:text-stone-900 transition-colors cursor-pointer py-2"
              >
                Earn
              </Link>
              <Link
                href="/stake"
                className="font-[family-name:var(--font-body)] text-sm tracking-wide uppercase text-stone-500 hover:text-stone-900 transition-colors cursor-pointer py-2"
              >
                Stake
              </Link>
              <Link
                href="/markets"
                className="font-[family-name:var(--font-body)] text-sm tracking-wide uppercase text-stone-500 hover:text-stone-900 transition-colors cursor-pointer py-2"
              >
                Markets
              </Link>
              <a
                href="https://github.com"
                target="_blank"
                rel="noopener noreferrer"
                className="font-[family-name:var(--font-body)] text-sm tracking-wide uppercase text-stone-500 hover:text-stone-900 transition-colors cursor-pointer py-2"
              >
                Docs
              </a>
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
        <div style={{ maxWidth: '800px', margin: '0 auto', padding: '0 24px' }}>
          <div style={{ marginBottom: '32px' }}>
            <p className="font-[family-name:var(--font-mono)] text-xs uppercase tracking-[0.25em] text-stone-400 mb-2">
              Overview
            </p>
            <h1 className="font-[family-name:var(--font-display)] text-4xl font-semibold text-stone-900">
              Dashboard
            </h1>
          </div>

          <div style={{ backgroundColor: 'white', border: '2px solid #0c0a09', padding: '32px' }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '32px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                <span className="font-[family-name:var(--font-mono)] text-xs uppercase tracking-[0.2em] text-stone-400">
                  Private Balance
                </span>
                <span style={{ padding: '4px 10px', backgroundColor: '#0c0a09', color: '#fafaf9' }} className="font-[family-name:var(--font-mono)] text-[10px] uppercase tracking-wider">
                  Shielded
                </span>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
                <button
                  onClick={loadBalances}
                  disabled={isLoadingBalances}
                  className="p-2 text-stone-400 hover:text-stone-600 transition-colors cursor-pointer disabled:cursor-not-allowed"
                  title="Refresh balance"
                >
                  <svg className={`w-5 h-5 ${isLoadingBalances ? 'animate-spin' : ''}`} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="1.5">
                    <path strokeLinecap="round" strokeLinejoin="round" d="M16.023 9.348h4.992v-.001M2.985 19.644v-4.992m0 0h4.992m-4.993 0l3.181 3.183a8.25 8.25 0 0013.803-3.7M4.031 9.865a8.25 8.25 0 0113.803-3.7l3.181 3.182m0-4.991v4.99" />
                  </svg>
                </button>
                <button
                  onClick={toggleShowBalances}
                  className="p-2 text-stone-400 hover:text-stone-600 transition-colors cursor-pointer"
                >
                  {showBalances ? (
                    <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="1.5">
                      <path strokeLinecap="round" strokeLinejoin="round" d="M2.036 12.322a1.012 1.012 0 010-.639C3.423 7.51 7.36 4.5 12 4.5c4.638 0 8.573 3.007 9.963 7.178.07.207.07.431 0 .639C20.577 16.49 16.64 19.5 12 19.5c-4.638 0-8.573-3.007-9.963-7.178z" />
                      <path strokeLinecap="round" strokeLinejoin="round" d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
                    </svg>
                  ) : (
                    <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="1.5">
                      <path strokeLinecap="round" strokeLinejoin="round" d="M3.98 8.223A10.477 10.477 0 001.934 12C3.226 16.338 7.244 19.5 12 19.5c.993 0 1.953-.138 2.863-.395M6.228 6.228A10.45 10.45 0 0112 4.5c4.756 0 8.773 3.162 10.065 7.498a10.523 10.523 0 01-4.293 5.774M6.228 6.228L3 3m3.228 3.228l3.65 3.65m7.894 7.894L21 21m-3.228-3.228l-3.65-3.65m0 0a3 3 0 10-4.243-4.243m4.242 4.242L9.88 9.88" />
                    </svg>
                  )}
                </button>
              </div>
            </div>

            <div style={{ display: 'flex', alignItems: 'baseline', gap: '16px', marginBottom: '32px' }}>
              <span
                className={`font-[family-name:var(--font-mono)] font-bold tracking-tight text-stone-900 ${!showBalances ? 'blur-md select-none' : ''}`}
                style={{ fontSize: '48px', cursor: !showBalances ? 'pointer' : 'default' }}
                onClick={() => !showBalances && toggleShowBalances()}
              >
                {isLoadingBalances ? '-.---' : formatTokenAmount(currentBalance, selectedToken.decimals, 3)}
              </span>
              <span className="font-[family-name:var(--font-mono)] text-xl text-stone-400">
                {selectedToken.symbol}
              </span>
            </div>

            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', marginBottom: '32px' }}>
              {SUPPORTED_TOKENS.map((token: Token) => {
                const isSelected = selectedToken.symbol === token.symbol;
                const balance = privateBalances[token.symbol]?.balance || 0;
                return (
                  <button
                    key={token.symbol}
                    onClick={() => setSelectedToken(token)}
                    style={{
                      padding: '6px 12px',
                      backgroundColor: isSelected ? '#0c0a09' : '#f5f5f4',
                      color: isSelected ? '#fafaf9' : '#78716c',
                      border: isSelected ? 'none' : '1px solid #e7e5e4',
                      cursor: 'pointer',
                      position: 'relative',
                    }}
                    className="font-[family-name:var(--font-mono)] text-sm transition-all"
                  >
                    {token.symbol}
                    {balance > 0 && !isSelected && (
                      <span style={{ position: 'absolute', top: '-4px', right: '-4px', width: '8px', height: '8px', backgroundColor: '#16a34a', borderRadius: '50%' }} />
                    )}
                  </button>
                );
              })}
            </div>

            <div style={{ display: 'flex', gap: '16px', marginBottom: '32px' }}>
              <button
                onClick={() => setActiveTab('deposit')}
                style={{
                  flex: 1,
                  padding: '14px',
                  backgroundColor: activeTab === 'deposit' ? '#0c0a09' : '#f5f5f4',
                  color: activeTab === 'deposit' ? '#fafaf9' : '#78716c',
                  border: activeTab === 'deposit' ? 'none' : '1px solid #e7e5e4',
                  cursor: 'pointer',
                }}
                className="font-[family-name:var(--font-body)] font-medium transition-all"
              >
                Deposit
              </button>
              <button
                onClick={() => setActiveTab('withdraw')}
                style={{
                  flex: 1,
                  padding: '14px',
                  backgroundColor: activeTab === 'withdraw' ? '#0c0a09' : '#f5f5f4',
                  color: activeTab === 'withdraw' ? '#fafaf9' : '#78716c',
                  border: activeTab === 'withdraw' ? 'none' : '1px solid #e7e5e4',
                  cursor: 'pointer',
                }}
                className="font-[family-name:var(--font-body)] font-medium transition-all"
              >
                Withdraw
              </button>
            </div>

            <div style={{ paddingTop: '24px', borderTop: '1px solid #e7e5e4' }}>
              <div style={{ marginBottom: '16px' }}>
                <label className="font-[family-name:var(--font-mono)] text-xs uppercase tracking-[0.2em] text-stone-400" style={{ display: 'block', marginBottom: '12px' }}>
                  {activeTab === 'deposit' ? 'Deposit' : 'Withdraw'} Amount
                </label>
                <div style={{ display: 'flex' }}>
                  <input
                    type="text"
                    inputMode="decimal"
                    value={amount}
                    onChange={handleAmountChange}
                    placeholder="0.00"
                    disabled={transactionState.status !== 'idle'}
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
                {activeTab === 'withdraw' && currentBalance > 0 && (
                  <button
                    onClick={handleMaxClick}
                    className="font-[family-name:var(--font-mono)] text-xs text-stone-400 hover:text-stone-600 transition-colors cursor-pointer"
                    style={{ marginTop: '8px' }}
                  >
                    Max: {formatTokenAmount(currentBalance, selectedToken.decimals, 4)} {selectedToken.symbol}
                  </button>
                )}
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', padding: '12px', backgroundColor: '#fafaf9', border: '1px solid #f5f5f4', marginBottom: '24px' }}>
                <svg className="w-4 h-4 text-stone-400 flex-shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="1.5">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M11.25 11.25l.041-.02a.75.75 0 011.063.852l-.708 2.836a.75.75 0 001.063.853l.041-.021M21 12a9 9 0 11-18 0 9 9 0 0118 0zm-9-3.75h.008v.008H12V8.25z" />
                </svg>
                <span className="font-[family-name:var(--font-mono)] text-xs text-stone-400">
                  {activeTab === 'deposit'
                    ? `Minimum deposit: ${selectedToken.minDeposit} ${selectedToken.symbol}`
                    : `Minimum withdrawal: ${selectedToken.minWithdraw} ${selectedToken.symbol}`}
                </span>
              </div>

              {activeTab === 'withdraw' && (
                <div className="mb-6">
                  <label className="flex items-center gap-3 cursor-pointer group mb-3">
                    <div className={`w-5 h-5 border-2 flex items-center justify-center transition-colors ${useOwnWallet ? 'bg-stone-900 border-stone-900' : 'border-stone-300 group-hover:border-stone-900'}`}>
                      {useOwnWallet && (
                        <svg className="w-3 h-3 text-white" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="3">
                          <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
                        </svg>
                      )}
                    </div>
                    <input
                      type="checkbox"
                      checked={useOwnWallet}
                      onChange={(e) => setUseOwnWallet(e.target.checked)}
                      className="sr-only"
                    />
                    <span className="font-[family-name:var(--font-body)] text-sm text-stone-600">
                      Withdraw to my wallet
                    </span>
                  </label>
                  {!useOwnWallet && (
                    <input
                      type="text"
                      placeholder="Enter recipient Solana address"
                      value={recipientAddress}
                      onChange={(e) => setRecipientAddress(e.target.value)}
                      disabled={transactionState.status !== 'idle'}
                      className="w-full py-3 px-4 font-[family-name:var(--font-mono)] text-sm bg-stone-50 border-2 border-stone-200 focus:border-stone-900 transition-colors placeholder:text-stone-400"
                    />
                  )}
                </div>
              )}

              {transactionState.status !== 'idle' && (
                <div className={`mb-6 p-5 border-2 flex items-center gap-5 ${
                  transactionState.status === 'success' ? 'bg-green-50 border-green-600' :
                  transactionState.status === 'error' ? 'bg-red-50 border-red-600' : 'bg-stone-50 border-stone-300'
                }`}>
                  {transactionState.status === 'success' ? (
                    <div className="w-10 h-10 bg-green-600 flex items-center justify-center flex-shrink-0">
                      <svg className="w-5 h-5 text-white" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
                        <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
                      </svg>
                    </div>
                  ) : transactionState.status === 'error' ? (
                    <div className="w-10 h-10 bg-red-600 flex items-center justify-center flex-shrink-0">
                      <svg className="w-5 h-5 text-white" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
                        <line x1="18" y1="6" x2="6" y2="18" />
                        <line x1="6" y1="6" x2="18" y2="18" />
                      </svg>
                    </div>
                  ) : (
                    <div className="w-10 h-10 bg-stone-300 flex items-center justify-center flex-shrink-0">
                      <svg className="w-5 h-5 text-stone-600 animate-spin" viewBox="0 0 24 24" fill="none">
                        <circle cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="2" strokeOpacity="0.25" />
                        <path d="M12 2a10 10 0 0110 10" stroke="currentColor" strokeWidth="2" />
                      </svg>
                    </div>
                  )}
                  <div className="flex-1 min-w-0">
                    <p className={`font-[family-name:var(--font-body)] font-semibold ${
                      transactionState.status === 'success' ? 'text-green-700' :
                      transactionState.status === 'error' ? 'text-red-700' : 'text-stone-900'
                    }`}>
                      {transactionState.message}
                    </p>
                    {transactionState.signature && (
                      <a
                        href={getExplorerUrl(transactionState.signature)}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="font-[family-name:var(--font-mono)] text-xs text-stone-500 hover:text-stone-900 transition-colors"
                      >
                        View on explorer
                      </a>
                    )}
                  </div>
                  <button
                    onClick={resetTransactionState}
                    className="p-2 hover:bg-black/5 transition-colors cursor-pointer"
                  >
                    <svg className="w-4 h-4 text-stone-400" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                      <line x1="18" y1="6" x2="6" y2="18" />
                      <line x1="6" y1="6" x2="18" y2="18" />
                    </svg>
                  </button>
                </div>
              )}

              <button
                onClick={handleSubmit}
                disabled={!canSubmit}
                className="font-[family-name:var(--font-body)] font-medium transition-all"
                style={{
                  width: '100%',
                  padding: '16px',
                  backgroundColor: canSubmit ? '#a8a29e' : '#e7e5e4',
                  color: canSubmit ? '#44403c' : '#a8a29e',
                  border: 'none',
                  cursor: canSubmit ? 'pointer' : 'not-allowed',
                }}
              >
                {isProcessing ? (
                  <span style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '8px' }}>
                    <svg className="w-4 h-4 animate-spin" fill="none" viewBox="0 0 24 24">
                      <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                      <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z" />
                    </svg>
                    Processing...
                  </span>
                ) : (
                  `${activeTab === 'deposit' ? 'Deposit' : 'Withdraw'} ${selectedToken.symbol}`
                )}
              </button>
            </div>
          </div>
        </div>
      </main>
    </div>
  );
}
