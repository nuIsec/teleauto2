'use client';

import React, { useEffect, useState } from 'react';
import { motion } from 'motion/react';
import { ArrowRight, Loader2, Mail, ShieldAlert } from 'lucide-react';
import { ThemeToggle } from '@/components/ui/ThemeToggle';
import { ApiError, apiRequest } from '@/lib/api';

export default function HiddenAdminLoginPage() {
  const [email, setEmail] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState<{
    type: 'info' | 'error';
    text: string;
  } | null>(null);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get('error') === 'invalid_or_expired') {
      queueMicrotask(() => {
        setFeedback({
          type: 'error',
          text: 'The verification link is invalid, expired, or has already been used.',
        });
      });
    }
  }, []);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!email.trim()) return;
    setSubmitting(true);
    setFeedback(null);

    try {
      const res = await apiRequest<{ ok: boolean; message: string }>(
        '/api/auth/admin/request-link',
        {
          method: 'POST',
          body: JSON.stringify({ email: email.trim() }),
        },
      );
      setFeedback({
        type: 'info',
        text:
          res.message ||
          'If the submitted address is authorized, a single-use verification link has been sent.',
      });
    } catch (err) {
      const msg =
        err instanceof ApiError
          ? err.message
          : 'Unable to process verification request.';
      setFeedback({ type: 'error', text: msg });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="relative flex min-h-screen items-center justify-center bg-[#F8FAFC] px-6 py-12 text-zinc-900 dark:bg-[#09090B] dark:text-zinc-100">
      <div className="absolute right-6 top-6">
        <ThemeToggle />
      </div>
      <motion.div
        initial={{ opacity: 0, y: 10 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.25, ease: [0.16, 1, 0.3, 1] }}
        className="w-full max-w-sm rounded-2xl border border-zinc-200 bg-white p-7 shadow-sm dark:border-white/[0.08] dark:bg-[#111114] dark:shadow-none"
      >
        <h1 className="font-display text-lg font-semibold tracking-tight text-zinc-950 dark:text-white">
          Administrator Sign-In
        </h1>
        <p className="mt-1.5 text-xs leading-relaxed text-zinc-600 dark:text-zinc-400">
          Enter your configured administrator email to receive a single-use verification link.
        </p>

        <form onSubmit={handleSubmit} className="mt-6 space-y-4">
          <div>
            <label
              htmlFor="admin-email"
              className="block text-xs font-medium text-zinc-700 dark:text-zinc-300"
            >
              Email Address
            </label>
            <div className="relative mt-1.5">
              <Mail className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-zinc-400 dark:text-zinc-500" />
              <input
                id="admin-email"
                type="email"
                required
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="admin@example.com"
                className="w-full rounded-xl border border-zinc-200 bg-zinc-50 py-2.5 pl-9 pr-3 text-sm text-zinc-950 placeholder-zinc-400 focus:border-blue-500 focus:outline-none dark:border-white/10 dark:bg-[#09090B] dark:text-white dark:placeholder-zinc-600"
              />
            </div>
          </div>

          <button
            type="submit"
            disabled={submitting}
            className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-blue-600 px-4 py-2.5 text-sm font-medium text-white transition-colors hover:bg-blue-500 disabled:opacity-60"
          >
            {submitting ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <>
                <span>Send Verification Link</span>
                <ArrowRight className="h-4 w-4" />
              </>
            )}
          </button>
        </form>

        {feedback && (
          <div
            role="status"
            className={`mt-4 flex items-start gap-2.5 rounded-xl border p-3 text-xs leading-relaxed ${
              feedback.type === 'error'
                ? 'border-rose-500/30 bg-rose-50 text-rose-700 dark:bg-rose-500/10 dark:text-rose-200'
                : 'border-blue-500/30 bg-blue-50 text-blue-700 dark:bg-blue-500/10 dark:text-blue-200'
            }`}
          >
            {feedback.type === 'error' && (
              <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-rose-500 dark:text-rose-400" />
            )}
            <span>{feedback.text}</span>
          </div>
        )}
      </motion.div>
    </div>
  );
}
