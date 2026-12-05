'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  FileSpreadsheet,
  Loader2,
  Pause,
  Play,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Square,
  Upload,
  X,
} from 'lucide-react';
import { useToast } from '@/components/providers/ToastProvider';
import { ApiError, apiRequest, apiRequestData, formatDateTime } from '@/lib/api';
import {
  isAcceptedLocalCsvFilename,
  parseLocalIdsCsv,
  type LocalCsvParseResult,
} from '@/lib/localCsv';
import type {
  CommunityInfo,
  DirectCampaignRecord,
  TelegramAccountSummary,
} from './types';

function formatConnectionBadge(status: TelegramAccountSummary['connectionStatus']): {
  label: string;
  cls: string;
} {
  switch (status) {
    case 'connected':
      return {
        label: 'Connected',
        cls: 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300',
      };
    case 'rate_limited':
      return {
        label: 'Rate Limited',
        cls: 'bg-amber-500/10 text-amber-700 dark:text-amber-300',
      };
    case 'revoked':
      return {
        label: 'Revoked',
        cls: 'bg-rose-500/10 text-rose-700 dark:text-rose-300',
      };
    case 'expired':
      return {
        label: 'Expired',
        cls: 'bg-rose-500/10 text-rose-700 dark:text-rose-300',
      };
    case 'error':
      return {
        label: 'Connection Error',
        cls: 'bg-rose-500/10 text-rose-700 dark:text-rose-300',
      };
    default:
      return {
        label: 'Disconnected',
        cls: 'bg-zinc-200 text-zinc-700 dark:bg-white/10 dark:text-zinc-300',
      };
  }
}

function formatCampaignStatusBadge(status: string): string {
  switch (status) {
    case 'running':
      return 'text-blue-600 dark:text-blue-400';
    case 'completed':
      return 'text-emerald-600 dark:text-emerald-400';
    case 'rate_limited':
    case 'paused':
      return 'text-amber-600 dark:text-amber-400';
    case 'failed':
    case 'canceled':
      return 'text-rose-600 dark:text-rose-400';
    default:
      return 'text-zinc-600 dark:text-zinc-400';
  }
}

export function AddMembersSection() {
  const { notify } = useToast();
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Step 1: Destination Selection
  const [destUsername, setDestUsername] = useState('');
  const [validatingDest, setValidatingDest] = useState(false);
  const [destError, setDestError] = useState<string | null>(null);
  const [destination, setDestination] = useState<CommunityInfo | null>(null);

  // Step 2: Telegram Account Selection
  const [accounts, setAccounts] = useState<TelegramAccountSummary[]>([]);
  const [loadingAccounts, setLoadingAccounts] = useState(true);
  const [selectedAccountId, setSelectedAccountId] = useState('');

  // Step 3: Local CSV Upload (Browser-only, never uploaded to server)
  const [readingCsv, setReadingCsv] = useState(false);
  const [localCsvName, setLocalCsvName] = useState<string | null>(null);
  const [localCsvResult, setLocalCsvResult] = useState<LocalCsvParseResult | null>(
    null,
  );

  // Step 4: Direct Addition Config
  const [campaignName, setCampaignName] = useState('');
  const [delaySeconds, setDelaySeconds] = useState(3);
  const [maxSize, setMaxSize] = useState(50);
  const [consentConfirmed, setConsentConfirmed] = useState(false);
  const [creatingCampaign, setCreatingCampaign] = useState(false);

  // Step 5: Direct Addition Campaign Progress
  const [campaigns, setCampaigns] = useState<DirectCampaignRecord[]>([]);
  const [loadingCampaigns, setLoadingCampaigns] = useState(true);

  const releaseLocalCsvReferences = useCallback(() => {
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
    setLocalCsvResult(null);
    setLocalCsvName(null);
  }, []);

  const loadAccounts = useCallback(async () => {
    setLoadingAccounts(true);
    try {
      const res = await apiRequest<{
        configured: boolean;
        accounts: TelegramAccountSummary[];
      }>('/api/mtproto/status');
      setAccounts(res.accounts);
      const nextId =
        selectedAccountId &&
        res.accounts.some(
          (a) => a.id === selectedAccountId && a.accountStatus === 'active',
        )
          ? selectedAccountId
          : (res.accounts.find((a) => a.accountStatus === 'active')?.id ?? '');
      setSelectedAccountId(nextId);
      setDestination((curDest) =>
        curDest && curDest.accountValidation?.telegramAccountId !== nextId
          ? null
          : curDest,
      );
    } catch {
      // handled gracefully
    } finally {
      setLoadingAccounts(false);
    }
  }, [selectedAccountId]);

  const loadCampaigns = useCallback(async () => {
    try {
      const data = await apiRequestData<{ campaigns: DirectCampaignRecord[] }>(
        '/api/direct-campaigns',
      );
      setCampaigns(data.campaigns ?? []);
    } catch {
      // handled gracefully
    } finally {
      setLoadingCampaigns(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    Promise.all([
      apiRequest<{ accounts: TelegramAccountSummary[] }>('/api/mtproto/status').catch(
        () => ({ accounts: [] as TelegramAccountSummary[] }),
      ),
      apiRequestData<{ campaigns: DirectCampaignRecord[] }>(
        '/api/direct-campaigns',
      ).catch(() => ({ campaigns: [] as DirectCampaignRecord[] })),
    ])
      .then(([accRes, cmpRes]) => {
        if (!active) return;
        setAccounts(accRes.accounts);
        const firstActive = accRes.accounts.find((a) => a.accountStatus === 'active');
        if (firstActive) {
          setSelectedAccountId(firstActive.id);
        }
        setCampaigns(cmpRes.campaigns ?? []);
      })
      .finally(() => {
        if (active) {
          setLoadingAccounts(false);
          setLoadingCampaigns(false);
        }
      });

    return () => {
      active = false;
    };
  }, []);

  // Release in-browser CSV references on page hide / unload / close / unmount
  useEffect(() => {
    const handlePageCleanup = () => {
      releaseLocalCsvReferences();
    };
    window.addEventListener('pagehide', handlePageCleanup);
    window.addEventListener('beforeunload', handlePageCleanup);
    return () => {
      window.removeEventListener('pagehide', handlePageCleanup);
      window.removeEventListener('beforeunload', handlePageCleanup);
      handlePageCleanup();
    };
  }, [releaseLocalCsvReferences]);

  // Poll progress automatically while any campaign is active or in FloodWait
  const hasActiveCampaign = campaigns.some(
    (c) => c.status === 'running' || c.status === 'rate_limited',
  );
  useEffect(() => {
    if (!hasActiveCampaign) return;
    const timer = setInterval(() => {
      void loadCampaigns();
    }, 2500);
    return () => clearInterval(timer);
  }, [hasActiveCampaign, loadCampaigns]);

  const selectedAccount =
    accounts.find((a) => a.id === selectedAccountId) ?? null;

  const destinationValidatedForSelectedAccount = Boolean(
    destination &&
      selectedAccount &&
      selectedAccount.accountStatus === 'active' &&
      destination.accountValidation?.telegramAccountId === selectedAccount.id &&
      destination.accountValidation?.validated &&
      destination.accountValidation?.canAddMembers,
  );

  const handleSelectAccount = (accountId: string) => {
    setSelectedAccountId(accountId);
    setDestError(null);
    if (
      destination &&
      destination.accountValidation?.telegramAccountId !== accountId
    ) {
      setDestination(null);
    }
  };

  const handleValidateDestination = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!destUsername.trim()) return;
    setDestError(null);
    if (!selectedAccountId || selectedAccount?.accountStatus !== 'active') {
      const msg =
        'Choose a connected, active Telegram account in Step 2 to validate destination permissions.';
      setDestError(msg);
      notify({
        variant: 'error',
        title: 'Select an active Telegram account first',
        description: msg,
      });
      return;
    }

    setValidatingDest(true);
    try {
      const res = await apiRequest<{ community: CommunityInfo }>(
        '/api/telegram/communities/inspect',
        {
          method: 'POST',
          body: JSON.stringify({
            username: destUsername.trim(),
            telegramAccountId: selectedAccountId,
            useMtproto: true,
          }),
        },
      );
      setDestination(res.community);

      const perm = res.community.accountValidation;
      if (perm && !perm.canAddMembers) {
        notify({
          variant: 'info',
          title: 'Destination found, permissions restricted',
          description:
            perm.reason ||
            'The selected Telegram account does not have permission to add members here.',
        });
      } else {
        notify({
          variant: 'success',
          title: 'Destination and permissions verified',
          description: `${res.community.title} (${res.community.username})`,
        });
      }
    } catch (err) {
      const msg =
        err instanceof ApiError
          ? err.message
          : 'Unable to validate destination channel or group.';
      setDestination(null);
      setDestError(msg);
      notify({
        variant: 'error',
        title: 'Destination validation failed',
        description: msg,
      });
    } finally {
      setValidatingDest(false);
    }
  };

  const handleLocalCsvChange = async (
    e: React.ChangeEvent<HTMLInputElement>,
  ) => {
    const file = e.target.files?.[0] ?? null;
    e.currentTarget.value = '';
    if (!file) return;

    if (!isAcceptedLocalCsvFilename(file.name)) {
      notify({
        variant: 'error',
        title: 'Invalid file format',
        description: 'Select an ids.csv file with a .csv extension.',
      });
      return;
    }

    if (file.size > 5 * 1024 * 1024) {
      notify({
        variant: 'error',
        title: 'File too large',
        description: 'Select an ids.csv file under 5 MB.',
      });
      return;
    }

    setReadingCsv(true);
    try {
      const rawText = await file.text();
      const parsed = parseLocalIdsCsv(rawText);
      const safeName = file.name.slice(0, 120);

      setLocalCsvName(safeName);
      setLocalCsvResult(parsed);

      if (!parsed.headerValid) {
        notify({
          variant: 'error',
          title: 'CSV header validation failed',
          description:
            parsed.headerError || 'CSV must contain a single "Id" column.',
        });
      } else {
        setMaxSize(Math.max(1, parsed.validCount || 1));
        notify({
          variant: parsed.validCount > 0 ? 'success' : 'info',
          title: 'CSV validated locally in browser',
          description: `${parsed.validCount} valid, ${parsed.invalidCount} invalid, ${parsed.duplicateCount} duplicate.`,
        });
      }
    } catch {
      releaseLocalCsvReferences();
      notify({
        variant: 'error',
        title: 'Unable to read local CSV',
        description: 'Could not read the selected file in browser memory.',
      });
    } finally {
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
      setReadingCsv(false);
    }
  };

  const handleDismissInvalidPreview = () => {
    if (!localCsvResult || !localCsvResult.headerValid) return;
    const validOnlyRows = localCsvResult.rows.filter(
      (r) => r.isValid && !r.isDuplicate,
    );
    setLocalCsvResult({
      ...localCsvResult,
      totalRows: validOnlyRows.length,
      invalidCount: 0,
      duplicateCount: 0,
      rows: validOnlyRows,
    });
    notify({
      variant: 'success',
      title: 'Cleaned local preview',
      description:
        'Invalid and duplicate entries removed from preview without modifying your file.',
    });
  };

  const handleStartDirectCampaign = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!destinationValidatedForSelectedAccount || !destination) {
      notify({
        variant: 'error',
        title: 'Verify destination permissions first',
        description:
          'Validate a destination channel or group with an authorized Telegram account.',
      });
      return;
    }
    if (!localCsvResult || !localCsvResult.headerValid || localCsvResult.validIds.length === 0) {
      notify({
        variant: 'error',
        title: 'Select a valid local ids.csv file',
        description: 'Ensure at least one valid numeric Telegram ID is loaded.',
      });
      return;
    }
    if (!consentConfirmed) {
      notify({
        variant: 'error',
        title: 'User consent confirmation required',
        description:
          'Confirm that listed users explicitly authorized direct addition.',
      });
      return;
    }

    setCreatingCampaign(true);
    try {
      const created = await apiRequestData<{ campaign: DirectCampaignRecord }>(
        '/api/direct-campaigns',
        {
          method: 'POST',
          body: JSON.stringify({
            communityId: destination.id,
            telegramAccountId: selectedAccountId,
            name: campaignName.trim(),
            delaySeconds: Math.max(2, delaySeconds),
            maxSize: Math.min(Math.max(1, maxSize), localCsvResult.validIds.length),
            userIds: localCsvResult.validIds,
            consentConfirmed: true,
          }),
        },
      );

      await apiRequestData(`/api/direct-campaigns/${created.campaign.id}/start`, {
        method: 'POST',
      });

      setCampaignName('');
      setConsentConfirmed(false);
      releaseLocalCsvReferences();
      await loadCampaigns();
      notify({
        variant: 'success',
        title: 'Direct addition campaign started',
        description: 'Consented IDs queued and local file references released.',
      });
    } catch (err) {
      notify({
        variant: 'error',
        title: 'Unable to start direct addition',
        description:
          err instanceof ApiError
            ? err.message
            : 'Unable to launch direct addition campaign.',
      });
    } finally {
      setCreatingCampaign(false);
    }
  };

  const handleCampaignControl = async (
    id: string,
    action: 'start' | 'pause' | 'resume' | 'cancel',
  ) => {
    try {
      await apiRequestData(`/api/direct-campaigns/${id}/${action}`, {
        method: 'POST',
      });
      await loadCampaigns();
      notify({
        variant: 'info',
        title:
          action === 'cancel'
            ? 'Campaign canceled'
            : action === 'pause'
              ? 'Campaign paused'
              : 'Campaign resumed',
      });
    } catch (err) {
      notify({
        variant: 'error',
        title: 'Action failed',
        description:
          err instanceof ApiError ? err.message : 'Unable to update campaign.',
      });
    }
  };

  const canLaunch =
    destinationValidatedForSelectedAccount &&
    Boolean(localCsvResult?.headerValid && localCsvResult.validIds.length > 0) &&
    campaignName.trim().length >= 2 &&
    consentConfirmed &&
    !creatingCampaign;

  return (
    <div className="space-y-8">
      <div>
        <h1 className="font-display text-2xl font-semibold tracking-tight text-zinc-950 dark:text-white">
          Add Members
        </h1>
        <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">
          Validate destination permissions with your connected Telegram account, process ids.csv locally in your browser, and add consented users directly.
        </p>
      </div>

      {/* Step 1: Destination Selection */}
      <section className="rounded-2xl border border-zinc-200 bg-white p-6 shadow-sm dark:border-white/[0.08] dark:bg-[#111114] dark:shadow-none">
        <div className="flex items-center justify-between gap-4">
          <h2 className="font-display text-base font-semibold text-zinc-950 dark:text-white">
            Step 1. Destination Channel or Group
          </h2>
          {destination && (
            <button
              type="button"
              onClick={() => setDestination(null)}
              className="text-xs font-medium text-blue-600 hover:text-blue-500 dark:text-blue-400 dark:hover:text-blue-300"
            >
              Change destination
            </button>
          )}
        </div>

        {!destination ? (
          <div className="mt-4 space-y-2.5">
            <form
              onSubmit={handleValidateDestination}
              className="flex flex-col gap-3 sm:flex-row"
            >
              <input
                type="text"
                required
                value={destUsername}
                onChange={(e) => {
                  setDestUsername(e.target.value);
                  if (destError) setDestError(null);
                }}
                placeholder="@mychannel"
                aria-label="Destination channel username"
                className="flex-1 rounded-xl border border-zinc-200 bg-zinc-50 px-3.5 py-2.5 text-sm text-zinc-950 placeholder-zinc-400 focus:border-blue-500 focus:outline-none dark:border-white/10 dark:bg-[#09090B] dark:text-white dark:placeholder-zinc-600"
              />
              <button
                type="submit"
                disabled={validatingDest}
                className="inline-flex items-center justify-center gap-2 rounded-xl bg-blue-600 px-5 py-2.5 text-sm font-medium text-white transition-colors hover:bg-blue-500 disabled:opacity-60 whitespace-nowrap"
              >
                {validatingDest ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <span>Validate Destination</span>
                )}
              </button>
            </form>
            {destError && (
              <div
                role="alert"
                className="flex items-start gap-2.5 rounded-xl border border-rose-500/20 bg-rose-500/10 px-4 py-3 text-xs text-rose-800 dark:bg-rose-500/5 dark:text-rose-200"
              >
                <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-rose-600 dark:text-rose-400" />
                <span>{destError}</span>
              </div>
            )}
            <p className="text-[11px] text-zinc-500">
              {selectedAccount && selectedAccount.accountStatus === 'active'
                ? 'Destination and add-member permissions will be verified using your selected Telegram account below.'
                : 'Connect and select an active Telegram account below to validate destination permissions.'}
            </p>
          </div>
        ) : (
          <div className="mt-4 space-y-3">
            <div className="flex items-center gap-4 rounded-xl border border-zinc-200 bg-zinc-50 p-4 dark:border-white/[0.08] dark:bg-[#09090B]">
              <div className="flex h-12 w-12 shrink-0 items-center justify-center overflow-hidden rounded-xl border border-zinc-200 bg-zinc-100 dark:border-white/10 dark:bg-zinc-900">
                {destination.photoUrl ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={destination.photoUrl}
                    alt={destination.title}
                    referrerPolicy="no-referrer"
                    className="h-full w-full object-cover"
                  />
                ) : (
                  <span className="font-display text-base font-semibold text-zinc-700 dark:text-zinc-200">
                    {destination.title.slice(0, 1).toUpperCase()}
                  </span>
                )}
              </div>
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-semibold text-zinc-950 dark:text-white">
                  {destination.title}
                </p>
                <p className="font-mono-tabular text-xs text-blue-600 dark:text-blue-400">
                  {destination.username} · <span className="capitalize">{destination.type}</span>
                </p>
              </div>
              <div className="text-right">
                <p className="text-[11px] text-zinc-500">Members</p>
                <p className="font-mono-tabular text-sm font-medium text-zinc-900 dark:text-zinc-100">
                  {destination.memberCount !== null
                    ? destination.memberCount.toLocaleString()
                    : '—'}
                </p>
              </div>
            </div>

            {destination.accountValidation && (
              <div
                className={`flex items-start gap-2.5 rounded-xl border px-4 py-3 text-xs ${
                  destination.accountValidation.canAddMembers
                    ? 'border-emerald-500/20 bg-emerald-500/10 text-emerald-800 dark:bg-emerald-500/5 dark:text-emerald-200'
                    : 'border-rose-500/20 bg-rose-500/10 text-rose-800 dark:bg-rose-500/5 dark:text-rose-200'
                }`}
              >
                {destination.accountValidation.canAddMembers ? (
                  <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
                ) : (
                  <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-rose-600 dark:text-rose-400" />
                )}
                <div className="min-w-0 flex-1">
                  <p className="font-medium">
                    {destination.accountValidation.canAddMembers
                      ? `Account authorized to add members (role: ${destination.accountValidation.role})`
                      : `Selected account cannot add members (role: ${destination.accountValidation.role})`}
                  </p>
                  {destination.accountValidation.reason && (
                    <p className="mt-0.5 opacity-90">
                      {destination.accountValidation.reason}
                    </p>
                  )}
                </div>
              </div>
            )}
          </div>
        )}
      </section>

      {/* Step 2: Telegram Account Selection */}
      <section className="space-y-4 rounded-2xl border border-zinc-200 bg-white p-6 shadow-sm dark:border-white/[0.08] dark:bg-[#111114] dark:shadow-none">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="font-display text-base font-semibold text-zinc-950 dark:text-white">
              Step 2. Telegram Account Selection
            </h2>
            <p className="mt-0.5 text-xs text-zinc-600 dark:text-zinc-400">
              Choose which connected Telegram account validates destination permissions and performs direct additions.
            </p>
          </div>
          <button
            type="button"
            onClick={() => void loadAccounts()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-200 bg-zinc-50 px-3 py-1.5 text-xs text-zinc-700 hover:bg-zinc-100 dark:border-white/10 dark:bg-[#09090B] dark:text-zinc-300 dark:hover:text-white"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            <span>Refresh</span>
          </button>
        </div>

        {loadingAccounts ? (
          <div className="flex items-center gap-2 text-xs text-zinc-600 dark:text-zinc-400">
            <Loader2 className="h-4 w-4 animate-spin text-blue-500 dark:text-blue-400" />
            <span>Loading connected Telegram accounts...</span>
          </div>
        ) : accounts.length === 0 ? (
          <div className="rounded-xl border border-dashed border-zinc-300 bg-zinc-50 p-5 text-xs text-zinc-600 dark:border-white/15 dark:bg-[#09090B] dark:text-zinc-400">
            No connected Telegram account found. Link an authorized Telegram account on the Overview or Settings page first.
          </div>
        ) : (
          <div className="grid gap-3 sm:grid-cols-2">
            {accounts.map((acc, idx) => {
              const badge = formatConnectionBadge(acc.connectionStatus);
              const isActive = acc.accountStatus === 'active';
              const isSelected = selectedAccountId === acc.id;

              return (
                <button
                  key={acc.id}
                  type="button"
                  disabled={!isActive}
                  onClick={() => handleSelectAccount(acc.id)}
                  aria-pressed={isSelected}
                  className={`flex items-start justify-between gap-3 rounded-xl border p-4 text-left transition-colors ${
                    isSelected
                      ? 'border-blue-500 bg-blue-50/60 dark:border-blue-500 dark:bg-blue-500/10'
                      : 'border-zinc-200 bg-zinc-50 hover:border-zinc-300 dark:border-white/[0.08] dark:bg-[#09090B] dark:hover:border-white/20'
                  } ${!isActive ? 'cursor-not-allowed opacity-60' : 'cursor-pointer'}`}
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-medium text-zinc-950 dark:text-white">
                        Connected Account #{idx + 1}
                      </span>
                      <span
                        className={`rounded-md px-2 py-0.5 text-[11px] font-medium ${badge.cls}`}
                      >
                        {badge.label}
                      </span>
                    </div>
                    <p className="mt-1 text-[11px] text-zinc-500">
                      Status:{' '}
                      <span
                        className={`capitalize ${
                          isActive
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : 'text-rose-600 dark:text-rose-400'
                        }`}
                      >
                        {acc.accountStatus}
                      </span>
                      {acc.lastValidationAt
                        ? ` · Verified ${formatDateTime(acc.lastValidationAt)}`
                        : acc.lastConnectedAt
                          ? ` · Connected ${formatDateTime(acc.lastConnectedAt)}`
                          : ''}
                    </p>
                  </div>

                  <span
                    className={`mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full border ${
                      isSelected
                        ? 'border-blue-600 bg-blue-600 text-white'
                        : 'border-zinc-300 dark:border-white/20'
                    }`}
                  >
                    {isSelected && <CheckCircle2 className="h-3.5 w-3.5" />}
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </section>

      {/* Step 3: Local CSV Processing (No Server Upload) */}
      <section className="space-y-5 rounded-2xl border border-zinc-200 bg-white p-6 shadow-sm dark:border-white/[0.08] dark:bg-[#111114] dark:shadow-none">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="font-display text-base font-semibold text-zinc-950 dark:text-white">
              Step 3. Local CSV Selection (ids.csv)
            </h2>
            <p className="mt-0.5 text-xs text-zinc-600 dark:text-zinc-400">
              Parsed directly in your browser with single-column &quot;Id&quot; validation. Your CSV file is never uploaded or saved on the server.
            </p>
          </div>
          {localCsvName && (
            <button
              type="button"
              onClick={releaseLocalCsvReferences}
              className="inline-flex items-center gap-1 rounded-lg border border-zinc-200 px-2.5 py-1 text-xs text-zinc-600 hover:bg-zinc-100 dark:border-white/10 dark:text-zinc-300 dark:hover:bg-white/5"
            >
              <X className="h-3.5 w-3.5" />
              <span>Clear file</span>
            </button>
          )}
        </div>

        <label className="flex cursor-pointer flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-zinc-300 bg-zinc-50 px-4 py-6 text-center transition-colors hover:border-blue-500/50 dark:border-white/15 dark:bg-[#09090B]">
          {readingCsv ? (
            <Loader2 className="h-5 w-5 animate-spin text-blue-500 dark:text-blue-400" />
          ) : localCsvName ? (
            <FileSpreadsheet className="h-5 w-5 text-blue-500 dark:text-blue-400" />
          ) : (
            <Upload className="h-5 w-5 text-blue-500 dark:text-blue-400" />
          )}
          <span className="text-xs font-medium text-zinc-800 dark:text-zinc-200">
            {localCsvName
              ? `Selected locally: ${localCsvName}`
              : 'Choose local ids.csv file'}
          </span>
          <span className="text-[11px] text-zinc-500">
            Must contain exactly one column header named &quot;Id&quot;
          </span>
          <input
            ref={fileInputRef}
            type="file"
            accept=".csv,text/csv"
            onChange={(e) => void handleLocalCsvChange(e)}
            className="sr-only"
          />
        </label>

        {localCsvResult && !localCsvResult.headerValid && (
          <div className="flex items-start gap-2.5 rounded-xl border border-rose-500/20 bg-rose-500/10 px-4 py-3 text-xs text-rose-800 dark:bg-rose-500/5 dark:text-rose-200">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600 dark:text-rose-400" />
            <span>{localCsvResult.headerError}</span>
          </div>
        )}

        {localCsvResult && localCsvResult.headerValid && (
          <div className="space-y-4 border-t border-zinc-200 pt-4 dark:border-white/[0.06]">
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <div className="rounded-xl border border-zinc-200 bg-zinc-50 p-3 dark:border-white/[0.06] dark:bg-[#09090B]">
                <p className="text-[11px] text-zinc-500">Total Records</p>
                <p
                  data-testid="csv-total-count"
                  className="mt-1 font-mono-tabular text-lg font-semibold text-zinc-950 dark:text-white"
                >
                  {localCsvResult.totalRows}
                </p>
              </div>
              <div className="rounded-xl border border-zinc-200 bg-zinc-50 p-3 dark:border-white/[0.06] dark:bg-[#09090B]">
                <p className="text-[11px] text-zinc-500">Valid IDs</p>
                <p
                  data-testid="csv-valid-count"
                  className="mt-1 font-mono-tabular text-lg font-semibold text-emerald-600 dark:text-emerald-400"
                >
                  {localCsvResult.validCount}
                </p>
              </div>
              <div className="rounded-xl border border-zinc-200 bg-zinc-50 p-3 dark:border-white/[0.06] dark:bg-[#09090B]">
                <p className="text-[11px] text-zinc-500">Invalid IDs</p>
                <p
                  data-testid="csv-invalid-count"
                  className="mt-1 font-mono-tabular text-lg font-semibold text-rose-600 dark:text-rose-400"
                >
                  {localCsvResult.invalidCount}
                </p>
              </div>
              <div className="rounded-xl border border-zinc-200 bg-zinc-50 p-3 dark:border-white/[0.06] dark:bg-[#09090B]">
                <p className="text-[11px] text-zinc-500">Duplicates</p>
                <p
                  data-testid="csv-duplicate-count"
                  className="mt-1 font-mono-tabular text-lg font-semibold text-amber-600 dark:text-amber-400"
                >
                  {localCsvResult.duplicateCount}
                </p>
              </div>
            </div>

            {(localCsvResult.invalidCount > 0 ||
              localCsvResult.duplicateCount > 0) && (
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-500/20 bg-amber-500/10 px-4 py-3 dark:bg-amber-500/5">
                <p className="text-xs text-amber-800 dark:text-amber-200">
                  Duplicates and invalid entries are excluded automatically. Your original file on disk is never modified.
                </p>
                <button
                  type="button"
                  onClick={handleDismissInvalidPreview}
                  className="rounded-lg bg-amber-500/20 px-3 py-1.5 text-xs font-medium text-amber-800 hover:bg-amber-500/30 whitespace-nowrap dark:text-amber-200"
                >
                  Show valid IDs only
                </button>
              </div>
            )}

            {localCsvResult.validCount === 0 && (
              <div
                role="alert"
                className="flex items-start gap-2.5 rounded-xl border border-rose-500/20 bg-rose-500/10 px-4 py-3 text-xs text-rose-800 dark:bg-rose-500/5 dark:text-rose-200"
              >
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600 dark:text-rose-400" />
                <span>
                  No valid numeric Telegram user IDs remain in this file. Check your entries and select a valid ids.csv file.
                </span>
              </div>
            )}

            {localCsvResult.rows.length > 0 && (
              <div className="space-y-2">
                <div className="max-h-72 overflow-auto rounded-xl border border-zinc-200 dark:border-white/[0.06]">
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-zinc-200 bg-zinc-50 text-zinc-600 dark:border-white/[0.06] dark:bg-[#0D0D10] dark:text-zinc-400">
                      <tr>
                        <th className="whitespace-nowrap px-3 py-2 font-medium">Row</th>
                        <th className="whitespace-nowrap px-3 py-2 font-medium">Id</th>
                        <th className="px-3 py-2 font-medium">Validation Status</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-zinc-200 dark:divide-white/[0.04]">
                      {localCsvResult.rows.slice(0, 25).map((row) => (
                        <tr
                          key={`${row.rowNumber}-${row.rawValue}`}
                          className="hover:bg-zinc-50 dark:hover:bg-white/[0.02]"
                        >
                          <td className="whitespace-nowrap px-3 py-2 font-mono-tabular text-zinc-500">
                            {row.rowNumber}
                          </td>
                          <td className="whitespace-nowrap px-3 py-2 font-mono-tabular text-zinc-800 dark:text-zinc-200">
                            {row.normalizedId ?? row.rawValue}
                          </td>
                          <td className="px-3 py-2">
                            {row.isValid && !row.isDuplicate ? (
                              <span className="text-emerald-600 dark:text-emerald-400">
                                Valid
                              </span>
                            ) : row.isDuplicate ? (
                              <span className="text-amber-600 dark:text-amber-400">
                                Duplicate (excluded)
                              </span>
                            ) : (
                              <span className="text-rose-600 dark:text-rose-400">
                                {row.validationError || 'Invalid'}
                              </span>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                {localCsvResult.rows.length > 25 && (
                  <p className="text-[11px] text-zinc-500">
                    Showing first 25 of {localCsvResult.rows.length} rows parsed locally.
                  </p>
                )}
              </div>
            )}
          </div>
        )}
      </section>

      {/* Step 4: Direct Addition Execution */}
      <form
        onSubmit={handleStartDirectCampaign}
        className="space-y-5 rounded-2xl border border-zinc-200 bg-white p-6 shadow-sm dark:border-white/[0.08] dark:bg-[#111114] dark:shadow-none"
      >
        <h2 className="font-display text-base font-semibold text-zinc-950 dark:text-white">
          Step 4. Direct Addition Execution
        </h2>

        <div className="grid gap-4 sm:grid-cols-3">
          <div className="sm:col-span-1">
            <label
              htmlFor="dcmp-name"
              className="block text-xs font-medium text-zinc-700 dark:text-zinc-300"
            >
              Campaign Name
            </label>
            <input
              id="dcmp-name"
              type="text"
              required
              value={campaignName}
              onChange={(e) => setCampaignName(e.target.value)}
              placeholder="Consented Member Onboarding"
              className="mt-1.5 w-full rounded-xl border border-zinc-200 bg-zinc-50 px-3 py-2 text-sm text-zinc-950 placeholder-zinc-400 focus:border-blue-500 focus:outline-none dark:border-white/10 dark:bg-[#09090B] dark:text-white dark:placeholder-zinc-600"
            />
          </div>

          <div>
            <label
              htmlFor="dcmp-delay"
              className="block text-xs font-medium text-zinc-700 dark:text-zinc-300"
            >
              Delay Between Additions (min 2s)
            </label>
            <input
              id="dcmp-delay"
              type="number"
              min={2}
              max={3600}
              required
              value={delaySeconds}
              onChange={(e) =>
                setDelaySeconds(Math.max(2, Number(e.target.value) || 2))
              }
              className="mt-1.5 w-full rounded-xl border border-zinc-200 bg-zinc-50 px-3 py-2 font-mono-tabular text-sm text-zinc-950 focus:border-blue-500 focus:outline-none dark:border-white/10 dark:bg-[#09090B] dark:text-white"
            />
          </div>

          <div>
            <label
              htmlFor="dcmp-size"
              className="block text-xs font-medium text-zinc-700 dark:text-zinc-300"
            >
              Maximum Additions
            </label>
            <input
              id="dcmp-size"
              type="number"
              min={1}
              max={Math.max(1, localCsvResult?.validCount ?? 50000)}
              required
              value={maxSize}
              onChange={(e) => setMaxSize(Math.max(1, Number(e.target.value) || 1))}
              className="mt-1.5 w-full rounded-xl border border-zinc-200 bg-zinc-50 px-3 py-2 font-mono-tabular text-sm text-zinc-950 focus:border-blue-500 focus:outline-none dark:border-white/10 dark:bg-[#09090B] dark:text-white"
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-4 border-t border-zinc-200 pt-4 dark:border-white/[0.06]">
          <label className="flex cursor-pointer items-start gap-2.5 text-xs text-zinc-700 dark:text-zinc-300">
            <input
              type="checkbox"
              checked={consentConfirmed}
              onChange={(e) => setConsentConfirmed(e.target.checked)}
              className="mt-0.5 rounded border-zinc-300 bg-white dark:border-white/20 dark:bg-[#09090B]"
            />
            <span>
              I confirm that all Telegram user IDs in this list have explicitly consented to be added directly to the selected destination.
            </span>
          </label>

          <button
            type="submit"
            disabled={!canLaunch}
            className="inline-flex items-center gap-2 rounded-xl bg-blue-600 px-5 py-2.5 text-sm font-medium text-white transition-colors hover:bg-blue-500 disabled:opacity-50 whitespace-nowrap"
          >
            {creatingCampaign ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Play className="h-4 w-4" />
            )}
            <span>Start Direct Addition</span>
          </button>
        </div>
      </form>

      {/* Step 5: Campaign Progress */}
      <section className="space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="font-display text-base font-semibold text-zinc-950 dark:text-white">
            Step 5. Campaign Progress
          </h2>
          <button
            type="button"
            onClick={() => void loadCampaigns()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-200 bg-white px-3 py-1.5 text-xs text-zinc-700 hover:text-zinc-950 dark:border-white/10 dark:bg-[#111114] dark:text-zinc-300 dark:hover:text-white"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            <span>Refresh</span>
          </button>
        </div>

        {loadingCampaigns ? (
          <div className="h-28 animate-pulse rounded-2xl border border-zinc-200 bg-white dark:border-white/[0.08] dark:bg-[#111114]" />
        ) : campaigns.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-zinc-300 bg-white/80 p-8 text-center text-xs text-zinc-500 dark:border-white/[0.1] dark:bg-[#111114]/60">
            No direct addition campaigns started yet. Complete steps 1 through 4 above to launch your first campaign.
          </div>
        ) : (
          <div className="space-y-4">
            {campaigns.map((c) => {
              const progressPct =
                c.maxSize > 0
                  ? Math.min(100, Math.round((c.processedCount / c.maxSize) * 100))
                  : 0;

              return (
                <div
                  key={c.id}
                  data-testid="direct-campaign-card"
                  className="rounded-2xl border border-zinc-200 bg-white p-5 shadow-sm dark:border-white/[0.08] dark:bg-[#111114] dark:shadow-none"
                >
                  <div className="flex flex-wrap items-start justify-between gap-4">
                    <div>
                      <h3 className="font-display text-sm font-semibold text-zinc-950 dark:text-white">
                        {c.name}
                      </h3>
                      <p className="mt-0.5 text-xs text-zinc-600 dark:text-zinc-400">
                        {c.communityUsername} · Status:{' '}
                        <span
                          className={`font-medium capitalize ${formatCampaignStatusBadge(
                            c.status,
                          )}`}
                        >
                          {c.status.replace('_', ' ')}
                        </span>
                        {c.status === 'rate_limited' && c.floodWaitUntil
                          ? ` · Resumes after ${formatDateTime(c.floodWaitUntil)}`
                          : ''}
                      </p>
                      {c.lastError && (
                        <p className="mt-1.5 text-xs text-rose-600 dark:text-rose-400">
                          {c.lastError}
                        </p>
                      )}
                    </div>

                    <div className="flex items-center gap-2">
                      {(c.status === 'running' || c.status === 'rate_limited') && (
                        <button
                          type="button"
                          onClick={() => void handleCampaignControl(c.id, 'pause')}
                          className="inline-flex items-center gap-1 rounded-lg border border-zinc-200 px-3 py-1.5 text-xs text-zinc-700 hover:bg-zinc-100 dark:border-white/10 dark:text-zinc-200 dark:hover:bg-white/5"
                        >
                          <Pause className="h-3.5 w-3.5" />
                          <span>Pause</span>
                        </button>
                      )}
                      {(c.status === 'paused' || c.status === 'draft') && (
                        <button
                          type="button"
                          onClick={() => void handleCampaignControl(c.id, 'resume')}
                          className="inline-flex items-center gap-1 rounded-lg bg-blue-600 px-3 py-1.5 text-xs text-white hover:bg-blue-500"
                        >
                          <Play className="h-3.5 w-3.5" />
                          <span>Resume</span>
                        </button>
                      )}
                      {c.status !== 'completed' && c.status !== 'canceled' && (
                        <button
                          type="button"
                          onClick={() => void handleCampaignControl(c.id, 'cancel')}
                          className="inline-flex items-center gap-1 rounded-lg border border-rose-500/30 px-3 py-1.5 text-xs text-rose-600 hover:bg-rose-500/10 dark:text-rose-300"
                        >
                          <Square className="h-3 w-3" />
                          <span>Cancel</span>
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="mt-3 h-1.5 w-full overflow-hidden rounded-full bg-zinc-200 dark:bg-white/[0.06]">
                    <div
                      className="h-full rounded-full bg-blue-600 transition-all"
                      style={{ width: `${progressPct}%` }}
                    />
                  </div>

                  <dl className="mt-4 grid grid-cols-2 gap-3 border-t border-zinc-200 pt-4 text-xs dark:border-white/[0.06] sm:grid-cols-4">
                    <div>
                      <dt className="text-zinc-500">Valid IDs</dt>
                      <dd className="mt-1 font-mono-tabular font-medium text-zinc-950 dark:text-white">
                        {c.totalValidIds}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-zinc-500">Processed</dt>
                      <dd className="mt-1 font-mono-tabular font-medium text-zinc-950 dark:text-white">
                        {c.processedCount} / {c.maxSize}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-zinc-500">Added</dt>
                      <dd className="mt-1 font-mono-tabular font-medium text-emerald-600 dark:text-emerald-400">
                        {c.addedCount}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-zinc-500">Already Member</dt>
                      <dd className="mt-1 font-mono-tabular font-medium text-blue-600 dark:text-blue-400">
                        {c.alreadyMemberCount}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-zinc-500">Skipped (Privacy)</dt>
                      <dd className="mt-1 font-mono-tabular font-medium text-amber-600 dark:text-amber-400">
                        {c.skippedPrivacyCount}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-zinc-500">Not Eligible</dt>
                      <dd className="mt-1 font-mono-tabular font-medium text-zinc-700 dark:text-zinc-300">
                        {c.notEligibleCount}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-zinc-500">Rate Limited</dt>
                      <dd className="mt-1 font-mono-tabular font-medium text-amber-600 dark:text-amber-400">
                        {c.rateLimitedCount}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-zinc-500">Failed</dt>
                      <dd className="mt-1 font-mono-tabular font-medium text-rose-600 dark:text-rose-400">
                        {c.failedCount}
                      </dd>
                    </div>
                  </dl>
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
