import Link from 'next/link';
import { BrandMark } from '@/components/ui/BrandMark';

export default function TermsPage() {
  return (
    <div className="min-h-screen bg-[#09090B] text-zinc-100">
      <header className="border-b border-white/[0.08] px-6 py-4">
        <div className="mx-auto flex max-w-4xl items-center justify-between">
          <Link href="/">
            <BrandMark />
          </Link>
          <Link
            href="/"
            className="text-xs font-medium text-zinc-400 transition-colors hover:text-white"
          >
            Back to Home
          </Link>
        </div>
      </header>
      <main className="mx-auto max-w-3xl px-6 py-16">
        <h1 className="font-display text-3xl font-semibold text-white">
          Terms of Service
        </h1>
        <p className="mt-3 text-xs text-zinc-500">Effective Date: 2026</p>
        <div className="mt-8 space-y-6 text-sm leading-relaxed text-zinc-300">
          <section>
            <h2 className="font-display text-lg font-medium text-white">
              1. Authorized Community Operations
            </h2>
            <p className="mt-2 text-zinc-400">
              You agree to manage only Telegram channels and groups where you hold administrative authority and to invite members solely through opt-in invitation links and official Telegram Bot API workflows.
            </p>
          </section>
          <section>
            <h2 className="font-display text-lg font-medium text-white">
              2. Prohibited Activities
            </h2>
            <p className="mt-2 text-zinc-400">
              Unauthorized member scraping, unsolicited bulk messaging, automated user-account harvesting, or attempting to bypass Telegram platform permissions is strictly prohibited and will result in account suspension.
            </p>
          </section>
          <section>
            <h2 className="font-display text-lg font-medium text-white">
              3. Subscriptions & Service Limits
            </h2>
            <p className="mt-2 text-zinc-400">
              Plan quotas and expiration dates are enforced automatically. Paid features pause upon subscription expiration until renewed.
            </p>
          </section>
        </div>
      </main>
    </div>
  );
}
