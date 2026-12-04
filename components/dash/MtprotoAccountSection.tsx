'use client';

import React, { useCallback, useEffect, useState } from 'react';
import {
  CheckCircle2,
  KeyRound,
  Loader2,
  RefreshCw,
  ShieldCheck,
  ShieldOff,
  Trash2,
} from 'lucide-react';
import { useToast } from '@/components/providers/ToastProvider';
import { ApiError, apiRequest, formatDateTime } from '@/lib/api';
import type { TelegramAccountSummary } from './types';

export function MtprotoAccountSection() {
  const { notify } = useToast();
  const [loading, setLoading] = useState(true);
  const [configured, setConfigured] = useState(false);
  const [accounts, setAccounts] = useState<TelegramAccountSummary[]>([]);

  // Explicit 2-step official Telegram MTProto phone auth state
  const [phoneNumber, setPhoneNumber] = useState('');
  const [explicitAuthorization, setExplicitAuthorization] = useState(false);
  const [challenge, setChallenge] = useState<{
    challengeId: string;
    expiresAt: number;
    isCodeViaApp: boolean;
  } | null>(null);
  const [verificationCode, setVerificationCode] = useState('');
  const [confirmAccountLink, setConfirmAccountLink] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [busyAccountId, setBusyAccountId] = useState<string | null>(null);

  const loadStatus = useCallback(async () => {
    try {
      const res = await apiRequest<{
        configured: boolean;
        accounts: TelegramAccountSummary[];
      }>('/api/mtproto/status');
      setConfigured(res.configured);
      setAccounts(res.accounts);
    } catch {
      // ignore initial error
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    apiRequest<{
      configured: boolean;
      accounts: TelegramAccountSummary[];
    }>('/api/mtproto/status')
      .then((res) => {
        if (cancelled) return;
        setConfigured(res.configured);
        setAccounts(res.accounts);
      })
      .catch(() => {
        // ignore initial error
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const handleStartAuth = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!explicitAuthorization) return;
    setSubmitting(true);
    try {
      const res = await apiRequest<{
        challengeId: string;
        expiresAt: number;
        isCodeViaApp: boolean;
      }>('/api/mtproto/auth/start', {
        method: 'POST',
        body: JSON.stringify({
          phoneNumber,
          explicitAuthorization: true,
        }),
      });
      setChallenge(res);
      setVerificationCode('');
      setConfirmAccountLink(false);
      notify({
        variant: 'info',
        title: 'Verification code dispatched',
        description: res.isCodeViaApp
          ? 'Check your official Telegram app for the login code.'
          : 'Check SMS or your Telegram client for the official login code.',
      });
    } catch (err) {
      notify({
        variant: 'error',
        title: 'Unable to start verification',
        description:
          err instanceof ApiError
            ? err.message
            : 'Telegram account linking is not currently available.',
      });
    } finally {
      setSubmitting(false);
    }
  };

  const handleVerifyAuth = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!challenge || !confirmAccountLink) return;
    setSubmitting(true);
    try {
      await apiRequest<{ account: TelegramAccountSummary }>('/api/mtproto/auth/verify', {
        method: 'POST',
        body: JSON.stringify({
          challengeId: challenge.challengeId,
          code: verificationCode,
          confirmAccountLink: true,
        }),
      });
      setChallenge(null);
      setPhoneNumber('');
      setVerificationCode('');
      setExplicitAuthorization(false);
      setConfirmAccountLink(false);
      await loadStatus();
      notify({
        variant: 'success',
        title: 'Telegram account linked',
        description: 'Your Telegram account is now connected to your workspace.',
      });
    } catch (err) {
      notify({
        variant: 'error',
        title: 'Verification failed',
        description:
          err instanceof ApiError ? err.message : 'Unable to verify login code.',
      });
    } finally {
      setSubmitting(false);
    }
  };

  const handleVerifyConnection = async (accountId: string) => {
    setBusyAccountId(accountId);
    try {
      await apiRequest(`/api/mtproto/accounts/${accountId}/verify`, {
        method: 'POST',
      });
      await loadStatus();
      notify({
        variant: 'success',
        title: 'Connection verified',
        description: 'Your Telegram account connection is active.',
      });
    } catch (err) {
      await loadStatus();
      notify({
        variant: 'error',
        title: 'Connection check failed',
        description:
          err instanceof ApiError ? err.message : 'Unable to verify session.',
      });
    } finally {
      setBusyAccountId(null);
    }
  };

  const handleRevoke = async (accountId: string) => {
    setBusyAccountId(accountId);
    try {
      await apiRequest(`/api/mtproto/accounts/${accountId}/revoke`, {
        method: 'POST',
      });
      await loadStatus();
      notify({
        variant: 'info',
        title: 'Account session removed',
        description: 'The connected Telegram session has been deactivated.',
      });
    } catch (err) {
      notify({
        variant: 'error',
        title: 'Revocation failed',
        description: err instanceof ApiError ? err.message : 'Unable to revoke session.',
      });
    } finally {
      setBusyAccountId(null);
    }
  };

  const handleDisconnect = async (accountId: string) => {
    setBusyAccountId(accountId);
    try {
      await apiRequest(`/api/mtproto/accounts/${accountId}`, {
        method: 'DELETE',
      });
      await loadStatus();
      notify({
        variant: 'success',
        title: 'Telegram account disconnected',
        description: 'Session logged out and removed from your workspace.',
      });
    } catch (err) {
      notify({
        variant: 'error',
        title: 'Disconnect failed',
        description: err instanceof ApiError ? err.message : 'Unable to disconnect.',
      });
    } finally {
      setBusyAccountId(null);
    }
  };

  const activeAccount = accounts.find((a) => a.accountStatus === 'active');

  return (
    <div className="space-y-5 rounded-2xl border border-zinc-200 bg-white p-6 shadow-sm dark:border-white/[0.08] dark:bg-[#111114] dark:shadow-none">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h2 className="font-display text-base font-semibold text-zinc-950 dark:text-white">
            Connected Telegram Account
          </h2>
          <p className="mt-1 text-xs text-zinc-600 dark:text-zinc-400">
            Link an authorized Telegram account through official phone verification.
          </p>
        </div>
        <span
          className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-medium ${
            configured
              ? 'border border-emerald-500/20 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400'
              : 'border border-zinc-200 bg-zinc-100 text-zinc-600 dark:border-white/10 dark:bg-zinc-800/80 dark:text-zinc-400'
          }`}
        >
          <KeyRound className="h-3.5 w-3.5" />
          {configured ? 'Available' : 'Unavailable'}
        </span>
      </div>

      {loading ? (
        <div className="flex items-center gap-2 text-xs text-zinc-600 dark:text-zinc-400">
          <Loader2 className="h-4 w-4 animate-spin text-blue-500 dark:text-blue-400" />
          <span>Checking Telegram account status...</span>
        </div>
      ) : (
        <>
          {accounts.length > 0 && (
            <div className="space-y-3">
              {accounts.map((acc) => {
                const isBusy = busyAccountId === acc.id;
                return (
                  <div
                    key={acc.id}
                    className="space-y-3 rounded-xl border border-zinc-200 bg-zinc-50 p-4 dark:border-white/[0.06] dark:bg-[#09090B]"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <div className="flex flex-wrap items-center gap-2">
                          <p className="text-sm font-medium text-zinc-950 dark:text-white">
                            {acc.telegramFirstName || 'Telegram Account'}{' '}
                            {acc.telegramUsername ? (
                              <span className="font-mono-tabular text-xs text-blue-600 dark:text-blue-400">
                                {acc.telegramUsername}
                              </span>
                            ) : null}
                          </p>
                          <span
                            className={`rounded-md px-2 py-0.5 text-[11px] font-medium capitalize ${
                              acc.connectionStatus === 'connected'
                                ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                                : acc.connectionStatus === 'rate_limited'
                                  ? 'bg-amber-500/10 text-amber-700 dark:text-amber-300'
                                  : 'bg-zinc-200 text-zinc-700 dark:bg-white/10 dark:text-zinc-300'
                            }`}
                          >
                            {acc.connectionStatus.replace('_', ' ')}
                          </span>
                        </div>
                        <p className="mt-0.5 text-[11px] text-zinc-500">
                          Account:{' '}
                          <span
                            className={
                              acc.accountStatus === 'active'
                                ? 'capitalize text-emerald-600 dark:text-emerald-400'
                                : 'capitalize text-rose-600 dark:text-rose-400'
                            }
                          >
                            {acc.accountStatus}
                          </span>
                          {acc.lastValidationAt
                            ? ` · Validated: ${formatDateTime(acc.lastValidationAt)}`
                            : acc.lastConnectedAt
                              ? ` · Last connected: ${formatDateTime(acc.lastConnectedAt)}`
                              : ''}
                        </p>
                        {acc.lastError && (
                          <p className="mt-1 text-[11px] text-rose-600 dark:text-rose-400">
                            Last error: {acc.lastError}
                          </p>
                        )}
                        {acc.revokedReason && (
                          <p className="mt-1 text-[11px] text-zinc-600 dark:text-zinc-400">
                            {acc.revokedReason}
                          </p>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-2 text-xs">
                        {acc.accountStatus === 'active' && (
                          <>
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handleVerifyConnection(acc.id)}
                              className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-200 bg-white px-3 py-1.5 text-zinc-700 hover:bg-zinc-100 disabled:opacity-60 dark:border-white/10 dark:bg-[#141418] dark:text-zinc-200 dark:hover:bg-white/[0.08]"
                            >
                              {isBusy ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                              ) : (
                                <RefreshCw className="h-3.5 w-3.5" />
                              )}
                              <span>Verify</span>
                            </button>
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handleRevoke(acc.id)}
                              className="inline-flex items-center gap-1.5 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-1.5 text-amber-700 hover:bg-amber-500/20 disabled:opacity-60 dark:text-amber-300"
                            >
                              <ShieldOff className="h-3.5 w-3.5" />
                              <span>Revoke</span>
                            </button>
                          </>
                        )}
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleDisconnect(acc.id)}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-1.5 text-rose-700 hover:bg-rose-500/20 disabled:opacity-60 dark:text-rose-300"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                          <span>Disconnect</span>
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {!configured && !activeAccount && (
            <div className="rounded-xl border border-zinc-200 bg-zinc-50 p-4 text-xs text-zinc-600 dark:border-white/[0.06] dark:bg-[#09090B] dark:text-zinc-400">
              Telegram account linking is not currently enabled on this workspace.
            </div>
          )}

          {configured && !activeAccount && !challenge && (
            <form onSubmit={handleStartAuth} className="space-y-4">
              <div>
                <label
                  htmlFor="mtproto-phone"
                  className="block text-xs font-medium text-zinc-700 dark:text-zinc-300"
                >
                  Telegram Phone Number (International Format)
                </label>
                <input
                  id="mtproto-phone"
                  type="tel"
                  required
                  value={phoneNumber}
                  onChange={(e) => setPhoneNumber(e.target.value)}
                  placeholder="+15551234567"
                  className="mt-1.5 w-full rounded-xl border border-zinc-200 bg-zinc-50 px-3.5 py-2.5 text-sm text-zinc-950 placeholder-zinc-400 focus:border-blue-500 focus:outline-none dark:border-white/10 dark:bg-[#09090B] dark:text-white dark:placeholder-zinc-600"
                />
              </div>

              <label className="flex cursor-pointer items-start gap-2.5 text-xs text-zinc-700 dark:text-zinc-300">
                <input
                  type="checkbox"
                  checked={explicitAuthorization}
                  onChange={(e) => setExplicitAuthorization(e.target.checked)}
                  className="mt-0.5 rounded border-zinc-300 bg-white dark:border-white/20 dark:bg-[#09090B]"
                />
                <span>
                  I explicitly authorize {`TeleBridge`} to initiate Telegram&apos;s official verification sign-in flow for this account.
                </span>
              </label>

              <button
                type="submit"
                disabled={submitting || !explicitAuthorization}
                className="inline-flex items-center gap-2 rounded-xl bg-blue-600 px-4 py-2 text-xs font-medium text-white hover:bg-blue-500 disabled:opacity-50"
              >
                {submitting ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <ShieldCheck className="h-3.5 w-3.5" />
                )}
                <span>Send Verification Code</span>
              </button>
            </form>
          )}

          {configured && !activeAccount && challenge && (
            <form onSubmit={handleVerifyAuth} className="space-y-4">
              <div className="rounded-xl border border-blue-500/20 bg-blue-500/5 p-3 text-xs text-blue-700 dark:text-blue-200">
                Verification code requested. Enter the official code sent to your Telegram app or SMS before expiration.
              </div>

              <div>
                <label
                  htmlFor="mtproto-code"
                  className="block text-xs font-medium text-zinc-700 dark:text-zinc-300"
                >
                  Telegram Verification Code
                </label>
                <input
                  id="mtproto-code"
                  type="text"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  required
                  value={verificationCode}
                  onChange={(e) => setVerificationCode(e.target.value)}
                  placeholder="12345"
                  className="mt-1.5 w-full rounded-xl border border-zinc-200 bg-zinc-50 px-3.5 py-2.5 font-mono-tabular text-sm text-zinc-950 placeholder-zinc-400 focus:border-blue-500 focus:outline-none dark:border-white/10 dark:bg-[#09090B] dark:text-white dark:placeholder-zinc-600"
                />
              </div>

              <label className="flex cursor-pointer items-start gap-2.5 text-xs text-zinc-700 dark:text-zinc-300">
                <input
                  type="checkbox"
                  checked={confirmAccountLink}
                  onChange={(e) => setConfirmAccountLink(e.target.checked)}
                  className="mt-0.5 rounded border-zinc-300 bg-white dark:border-white/20 dark:bg-[#09090B]"
                />
                <span>
                  I confirm linking this Telegram account to my workspace.
                </span>
              </label>

              <div className="flex items-center gap-3">
                <button
                  type="submit"
                  disabled={submitting || !confirmAccountLink}
                  className="inline-flex items-center gap-2 rounded-xl bg-emerald-600 px-4 py-2 text-xs font-medium text-white hover:bg-emerald-500 disabled:opacity-50"
                >
                  {submitting ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <CheckCircle2 className="h-3.5 w-3.5" />
                  )}
                  <span>Confirm & Link Account</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setChallenge(null);
                    setVerificationCode('');
                    setConfirmAccountLink(false);
                  }}
                  className="rounded-xl border border-zinc-200 px-3.5 py-2 text-xs text-zinc-700 hover:bg-zinc-100 dark:border-white/10 dark:text-zinc-300 dark:hover:bg-white/5"
                >
                  Cancel
                </button>
              </div>
            </form>
          )}
        </>
      )}
    </div>
  );
}
