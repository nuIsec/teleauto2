import Link from 'next/link';
import { eq } from 'drizzle-orm';
import { getDatabase } from '@/server/src/database/index.ts';
import { platformSettings } from '@/server/src/database/schema.ts';
import { BrandMark } from '@/components/ui/BrandMark';
import { ThemeToggle } from '@/components/ui/ThemeToggle';

export const dynamic = 'force-dynamic';

export default async function TermsPage() {
  const conn = await getDatabase();
  const [settings] = await conn.db
    .select()
    .from(platformSettings)
    .where(eq(platformSettings.id, 'default'))
    .limit(1);
  const platformName = settings?.platformName || 'TeleBridge';
  const logoUrl = settings?.logoUrl || '';

  return (
    <div className="min-h-screen bg-[#F8FAFC] text-zinc-900 dark:bg-[#09090B] dark:text-zinc-100">
      <header className="border-b border-zinc-200/80 px-6 py-4 dark:border-white/[0.08]">
        <div className="mx-auto flex max-w-4xl items-center justify-between gap-4">
          <Link href="/">
            <BrandMark name={platformName} logoUrl={logoUrl} />
          </Link>
          <div className="flex items-center gap-4">
            <Link
              href="/"
              className="text-xs font-medium text-zinc-600 transition-colors hover:text-zinc-950 dark:text-zinc-400 dark:hover:text-white"
            >
              Back to Home
            </Link>
            <ThemeToggle />
          </div>
        </div>
      </header>
      <main className="mx-auto max-w-3xl px-6 py-16">
        <h1 className="font-display text-3xl font-semibold text-zinc-950 dark:text-white">
          Terms of Service
        </h1>
        <p className="mt-3 text-xs text-zinc-500">Effective Date: 2026</p>
        <div className="mt-8 space-y-6 text-sm leading-relaxed text-zinc-700 dark:text-zinc-300">
          <section>
            <h2 className="font-display text-lg font-medium text-zinc-950 dark:text-white">
              1. Authorized Community Operations
            </h2>
            <p className="mt-2 text-zinc-600 dark:text-zinc-400">
              You agree to manage only Telegram channels and groups where you hold administrative authority and to invite members through opt-in invitation workflows.
            </p>
          </section>
          <section>
            <h2 className="font-display text-lg font-medium text-zinc-950 dark:text-white">
              2. Responsible Use
            </h2>
            <p className="mt-2 text-zinc-600 dark:text-zinc-400">
              Please use this platform responsibly and only with communities and member lists you are authorized to manage in accordance with Telegram community guidelines.
            </p>
          </section>
          <section>
            <h2 className="font-display text-lg font-medium text-zinc-950 dark:text-white">
              3. Subscriptions & Service Allowances
            </h2>
            <p className="mt-2 text-zinc-600 dark:text-zinc-400">
              Plan allowances and billing periods apply automatically based on your active subscription tier. Paid features pause upon subscription expiration until renewed.
            </p>
          </section>
        </div>
      </main>
    </div>
  );
}
