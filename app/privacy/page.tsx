import Link from 'next/link';
import { eq } from 'drizzle-orm';
import { getDatabase } from '@/server/src/database/index.ts';
import { platformSettings } from '@/server/src/database/schema.ts';
import { BrandMark } from '@/components/ui/BrandMark';
import { ThemeToggle } from '@/components/ui/ThemeToggle';

export const dynamic = 'force-dynamic';

export default async function PrivacyPage() {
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
          Privacy Policy
        </h1>
        <p className="mt-3 text-xs text-zinc-500">Effective Date: 2026</p>
        <div className="mt-8 space-y-6 text-sm leading-relaxed text-zinc-700 dark:text-zinc-300">
          <section>
            <h2 className="font-display text-lg font-medium text-zinc-950 dark:text-white">
              1. Information Collected
            </h2>
            <p className="mt-2 text-zinc-600 dark:text-zinc-400">
              When you sign in with Google, we store your verified email address, display name, and profile photo to set up your workspace and manage your subscription plan.
            </p>
          </section>
          <section>
            <h2 className="font-display text-lg font-medium text-zinc-950 dark:text-white">
              2. Community Data & CSV Processing
            </h2>
            <p className="mt-2 text-zinc-600 dark:text-zinc-400">
              We retrieve only publicly available community details. Exported ids.csv files are downloaded directly to your browser and are not stored permanently.
            </p>
          </section>
          <section>
            <h2 className="font-display text-lg font-medium text-zinc-950 dark:text-white">
              3. Data & Workspace Controls
            </h2>
            <p className="mt-2 text-zinc-600 dark:text-zinc-400">
              Your workspace sessions, uploaded CSV datasets, and activity history remain isolated to your account and can be removed at any time.
            </p>
          </section>
        </div>
      </main>
    </div>
  );
}
