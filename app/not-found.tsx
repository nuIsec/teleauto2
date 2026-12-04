import Link from 'next/link';
import { ArrowLeft } from 'lucide-react';
import { ThemeToggle } from '@/components/ui/ThemeToggle';

export default function NotFoundPage() {
  return (
    <div className="relative flex min-h-screen items-center justify-center bg-[#F8FAFC] px-6 py-12 text-zinc-900 dark:bg-[#09090B] dark:text-zinc-100">
      <div className="absolute right-6 top-6">
        <ThemeToggle />
      </div>
      <div className="w-full max-w-md rounded-2xl border border-zinc-200 bg-white p-8 text-center shadow-sm dark:border-white/[0.08] dark:bg-[#111114] dark:shadow-none">
        <p className="font-mono-tabular text-xs font-medium text-blue-600 dark:text-blue-400">
          404
        </p>
        <h1 className="mt-2 font-display text-2xl font-semibold tracking-tight text-zinc-950 dark:text-white">
          Page not found
        </h1>
        <p className="mt-2 text-sm text-zinc-600 dark:text-zinc-400">
          The page you are looking for does not exist or may have been moved.
        </p>
        <div className="mt-6 flex justify-center">
          <Link
            href="/"
            className="inline-flex items-center gap-2 rounded-xl bg-blue-600 px-5 py-2.5 text-sm font-medium text-white transition-colors hover:bg-blue-500"
          >
            <ArrowLeft className="h-4 w-4" />
            <span>Back to Home</span>
          </Link>
        </div>
      </div>
    </div>
  );
}
