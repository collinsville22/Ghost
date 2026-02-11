import Link from 'next/link';
import Image from 'next/image';

interface Stat {
  value: string;
  label: string;
}

interface Step {
  num: string;
  title: string;
  desc: string;
}

const STATS: Stat[] = [
  { value: 'Groth16', label: 'ZK System' },
  { value: 'Solana', label: 'Network' },
  { value: '<2s', label: 'Proof Time' },
  { value: '6', label: 'Tokens' },
];

const STEPS: Step[] = [
  {
    num: '01',
    title: 'Generate Proof',
    desc: 'WASM-powered proof generation runs in-browser. Private data never leaves your device.',
  },
  {
    num: '02',
    title: 'Submit Transaction',
    desc: 'Your transaction joins millions in the anonymity set. Completely indistinguishable.',
  },
  {
    num: '03',
    title: 'Verify On-Chain',
    desc: 'Solana verifies proof validity without seeing details. Mathematically guaranteed privacy.',
  },
];

const FOOTER_LINKS = ['GitHub', 'Twitter', 'Docs'];

export default function Home() {
  return (
    <div className="min-h-screen bg-stone-50 relative">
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
              <Link
                href="/dashboard"
                className="font-[family-name:var(--font-body)] text-sm font-semibold tracking-wide uppercase hover:text-stone-500 transition-colors cursor-pointer py-2"
              >
                Launch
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
            </nav>
          </div>
        </div>
      </header>

      <section className="relative z-10 pt-16 lg:pt-24 pb-20 lg:pb-28">
        <div className="max-w-7xl mx-auto px-6 lg:px-8">
          <div className="grid grid-cols-12 gap-6 lg:gap-8">
            <div className="col-span-12 lg:col-span-8">
              <p className="font-[family-name:var(--font-mono)] text-xs uppercase tracking-[0.25em] text-stone-500 mb-6 lg:mb-8">
                Privacy Infrastructure for Solana
              </p>
              <h1 className="font-[family-name:var(--font-display)] text-5xl sm:text-6xl lg:text-8xl xl:text-[100px] font-semibold leading-[0.9] tracking-tight text-stone-900">
                Invisible
                <br />
                <span className="text-stone-400">Transactions.</span>
              </h1>
            </div>

            <div className="col-span-12 lg:col-span-5 lg:col-start-7 mt-8 lg:mt-12">
              <p className="font-[family-name:var(--font-body)] text-lg lg:text-xl text-stone-600 leading-relaxed max-w-lg">
                Zero-knowledge proofs shield your deposits, withdrawals, and transfers.
                Complete financial privacy on the fastest blockchain.
              </p>
              <div className="flex flex-wrap items-center gap-4 mt-8 lg:mt-10">
                <Link
                  href="/dashboard"
                  className="inline-flex items-center gap-3 px-8 py-4 bg-stone-900 text-stone-50 font-[family-name:var(--font-body)] text-sm font-semibold uppercase tracking-wide hover:bg-stone-700 transition-colors cursor-pointer"
                >
                  Enter App
                  <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                    <path d="M7 17L17 7M17 7H7M17 7V17" />
                  </svg>
                </Link>
                <a
                  href="https://github.com"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="font-[family-name:var(--font-body)] text-sm font-semibold uppercase tracking-wide text-stone-500 hover:text-stone-900 transition-colors cursor-pointer px-4 py-4"
                >
                  Read Docs
                </a>
              </div>
            </div>
          </div>
        </div>
      </section>

      <section className="relative z-10 py-16 lg:py-20 border-y-2 border-stone-900 bg-stone-900 text-stone-50">
        <div className="max-w-7xl mx-auto px-6 lg:px-8">
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-8 lg:gap-0">
            {STATS.map((stat, i) => (
              <div
                key={stat.label}
                className={`${i < 3 ? 'lg:border-r lg:border-stone-700' : ''}`}
              >
                <div className="lg:pl-6">
                  <p className="font-[family-name:var(--font-display)] text-3xl lg:text-4xl font-semibold tracking-tight">
                    {stat.value}
                  </p>
                  <p className="font-[family-name:var(--font-mono)] text-xs uppercase tracking-[0.15em] text-stone-400 mt-2">
                    {stat.label}
                  </p>
                </div>
              </div>
            ))}
          </div>
        </div>
      </section>

      <section className="relative z-10 py-20 lg:py-28">
        <div className="max-w-7xl mx-auto px-6 lg:px-8">
          <div className="grid grid-cols-12 gap-6 mb-12 lg:mb-16">
            <div className="col-span-12 lg:col-span-6">
              <p className="font-[family-name:var(--font-mono)] text-xs uppercase tracking-[0.25em] text-stone-500 mb-3">
                Capabilities
              </p>
              <h2 className="font-[family-name:var(--font-display)] text-4xl lg:text-5xl font-semibold tracking-tight text-stone-900 leading-tight">
                Full Privacy
                <br />
                Stack
              </h2>
            </div>
          </div>

          <div className="grid grid-cols-12 gap-4 lg:gap-6">
            <div className="col-span-12 lg:col-span-7 bg-white border-2 border-stone-900 p-8 lg:p-10 group hover:bg-stone-900 hover:text-stone-50 transition-colors duration-300 cursor-pointer">
              <div className="flex items-start justify-between mb-8 lg:mb-10">
                <span className="font-[family-name:var(--font-mono)] text-xs uppercase tracking-[0.15em] text-stone-400 group-hover:text-stone-500">
                  01
                </span>
                <div className="w-12 h-12 border-2 border-current flex items-center justify-center">
                  <svg className="w-6 h-6" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="1.5">
                    <path strokeLinecap="round" strokeLinejoin="round" d="M12 4.5v15m7.5-7.5h-15" />
                  </svg>
                </div>
              </div>
              <h3 className="font-[family-name:var(--font-display)] text-2xl lg:text-3xl font-semibold mb-3">
                Private Deposits
              </h3>
              <p className="font-[family-name:var(--font-body)] text-base lg:text-lg text-stone-500 group-hover:text-stone-400 leading-relaxed max-w-md">
                Shield funds in encrypted pools. Deposit amounts are completely hidden from on-chain observers.
              </p>
            </div>

            <div className="col-span-12 lg:col-span-5 space-y-4 lg:space-y-6">
              <div className="bg-white border-2 border-stone-900 p-6 lg:p-8 group hover:bg-stone-900 hover:text-stone-50 transition-colors duration-300 cursor-pointer">
                <div className="flex items-start justify-between mb-6">
                  <span className="font-[family-name:var(--font-mono)] text-xs uppercase tracking-[0.15em] text-stone-400 group-hover:text-stone-500">
                    02
                  </span>
                  <div className="w-10 h-10 border-2 border-current flex items-center justify-center">
                    <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="1.5">
                      <path strokeLinecap="round" strokeLinejoin="round" d="M4.5 19.5l15-15m0 0H8.25m11.25 0v11.25" />
                    </svg>
                  </div>
                </div>
                <h3 className="font-[family-name:var(--font-display)] text-xl lg:text-2xl font-semibold mb-2">
                  Private Withdrawals
                </h3>
                <p className="font-[family-name:var(--font-body)] text-stone-500 group-hover:text-stone-400 leading-relaxed">
                  Withdraw to any address. Complete unlinkability.
                </p>
              </div>

              <div className="bg-stone-100 border-2 border-stone-200 p-6 lg:p-8 relative">
                <div className="absolute top-4 right-4 font-[family-name:var(--font-mono)] text-[10px] uppercase tracking-[0.15em] text-stone-400 px-2 py-1 border border-stone-300">
                  Soon
                </div>
                <div className="flex items-start justify-between mb-6">
                  <span className="font-[family-name:var(--font-mono)] text-xs uppercase tracking-[0.15em] text-stone-400">
                    03
                  </span>
                </div>
                <h3 className="font-[family-name:var(--font-display)] text-xl lg:text-2xl font-semibold text-stone-400 mb-2">
                  Anonymous Swaps
                </h3>
                <p className="font-[family-name:var(--font-body)] text-stone-400 leading-relaxed">
                  Trade without revealing strategies.
                </p>
              </div>
            </div>
          </div>
        </div>
      </section>

      <section className="relative z-10 py-20 lg:py-28 bg-white border-y-2 border-stone-900">
        <div className="max-w-7xl mx-auto px-6 lg:px-8">
          <div className="grid grid-cols-12 gap-6 mb-12 lg:mb-16">
            <div className="col-span-12 lg:col-span-6 lg:col-start-7 lg:text-right">
              <p className="font-[family-name:var(--font-mono)] text-xs uppercase tracking-[0.25em] text-stone-500 mb-3">
                Process
              </p>
              <h2 className="font-[family-name:var(--font-display)] text-4xl lg:text-5xl font-semibold tracking-tight text-stone-900 leading-tight">
                How It
                <br />
                Works
              </h2>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-3 gap-12 lg:gap-8">
            {STEPS.map((step) => (
              <div key={step.num} className="relative">
                <div className="font-[family-name:var(--font-display)] text-[100px] lg:text-[140px] font-bold text-stone-100 leading-none absolute -top-4 -left-2 select-none pointer-events-none">
                  {step.num}
                </div>
                <div className="relative pt-16 lg:pt-24">
                  <h3 className="font-[family-name:var(--font-display)] text-xl lg:text-2xl font-semibold mb-3">
                    {step.title}
                  </h3>
                  <p className="font-[family-name:var(--font-body)] text-stone-500 leading-relaxed">
                    {step.desc}
                  </p>
                </div>
              </div>
            ))}
          </div>
        </div>
      </section>

      <section className="relative z-10 py-24 lg:py-32">
        <div className="max-w-7xl mx-auto px-6 lg:px-8 text-center">
          <h2 className="font-[family-name:var(--font-display)] text-5xl lg:text-7xl font-semibold tracking-tight text-stone-900 mb-6">
            Go Private.
          </h2>
          <p className="font-[family-name:var(--font-body)] text-lg lg:text-xl text-stone-500 mb-10 max-w-md mx-auto leading-relaxed">
            Start protecting your financial privacy today. No registration required.
          </p>
          <Link
            href="/dashboard"
            className="inline-flex items-center gap-3 px-10 py-5 bg-stone-900 text-stone-50 font-[family-name:var(--font-body)] text-sm font-semibold uppercase tracking-wide hover:bg-stone-700 transition-colors cursor-pointer"
          >
            Launch App
            <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M7 17L17 7M17 7H7M17 7V17" />
            </svg>
          </Link>
        </div>
      </section>

      <footer className="relative z-10 border-t-2 border-stone-900">
        <div className="max-w-7xl mx-auto px-6 lg:px-8 py-8 lg:py-10">
          <div className="flex flex-col lg:flex-row items-center justify-between gap-6">
            <div className="flex items-center gap-3">
              <Image
                src="/ghost-logo.jpg"
                alt="Ghost"
                width={28}
                height={28}
                className="grayscale opacity-50"
              />
              <span className="font-[family-name:var(--font-mono)] text-xs uppercase tracking-[0.15em] text-stone-400">
                Built with Privacy Cash SDK
              </span>
            </div>
            <div className="flex items-center gap-8">
              {FOOTER_LINKS.map((link) => (
                <a
                  key={link}
                  href="#"
                  className="font-[family-name:var(--font-body)] text-sm uppercase tracking-wide text-stone-400 hover:text-stone-900 transition-colors cursor-pointer py-2"
                >
                  {link}
                </a>
              ))}
            </div>
          </div>
        </div>
      </footer>
    </div>
  );
}
