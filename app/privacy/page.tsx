import Link from 'next/link';
import { BrandMark } from '@/components/ui/BrandMark';

export default function PrivacyPage() {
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
          Privacy Policy
        </h1>
        <p className="mt-3 text-xs text-zinc-500">Effective Date: 2026</p>
        <div className="mt-8 space-y-6 text-sm leading-relaxed text-zinc-300">
          <section>
            <h2 className="font-display text-lg font-medium text-white">
              1. Information Collected
            </h2>
            <p className="mt-2 text-zinc-400">
              When you sign in with Google OAuth, we store your verified email address, display name, and profile avatar to provision your workspace and enforce subscription limits.
            </p>
          </section>
          <section>
            <h2 className="font-display text-lg font-medium text-white">
              2. Telegram Data & CSV Processing
            </h2>
            <p className="mt-2 text-zinc-400">
              We retrieve only publicly available community metadata exposed by the official Telegram Bot API. Exported ids.csv files are streamed directly to your browser and are not stored permanently on our servers.
            </p>
          </section>
          <section>
            <h2 className="font-display text-lg font-medium text-white">
              3. Data Security & Retention
            </h2>
            <p className="mt-2 text-zinc-400">
              Sessions are protected with encrypted HTTP-only cookies. Uploaded CSV datasets and campaign logs remain isolated to your account and can be deleted at any time from your workspace.
            </p>
          </section>
        </div>
      </main>
    </div>
  );
}
