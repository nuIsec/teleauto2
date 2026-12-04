'use client';

import React, { useCallback, useEffect, useState } from 'react';
import * as Slider from '@radix-ui/react-slider';
import * as Switch from '@radix-ui/react-switch';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Download,
  Info,
  Loader2,
  Play,
  Radio,
  RefreshCw,
  Search,
  ShieldAlert,
  Square,
  Users,
} from 'lucide-react';
import { useToast } from '@/components/providers/ToastProvider';
import {
  ApiError,
  apiRequest,
  apiRequestData,
  formatDateTime,
} from '@/lib/api';
import type {
  CommunityInfo,
  CommunityParticipantCounts,
  ExportLogItem,
  ParticipantRecordItem,
  RetrievalJobStatusDto,
  TelegramAccountSummary,
} from './types';

interface CommunityDetailsPayload {
  community: CommunityInfo;
  counts: CommunityParticipantCounts;
  latestJob: RetrievalJobStatusDto | null;
  jobs: RetrievalJobStatusDto[];
  exportHistory: ExportLogItem[];
}

interface ParticipantsPayload {
  participants: ParticipantRecordItem[];
  counts: CommunityParticipantCounts;
  restrictions: string[];
  participantVisibility: string;
  pagination: { page: number; pageSize: number; total: number };
}

type ParticipantTab = 'admins' | 'members' | 'restricted';

const EMPTY_COUNTS: CommunityParticipantCounts = {
  availableAdminRecords: 0,
  availableParticipantRecords: 0,
  totalUniqueRetrievedRecords: 0,
  exportableRecords: 0,
};

function formatVisibilityLabel(v?: string): string {
  switch (v) {
    case 'visible':
    case 'public_participants':
      return 'Public Participants';
    case 'admins_only':
      return 'Administrators Only';
    case 'hidden':
    case 'hidden_by_community':
      return 'Hidden by Community';
    case 'restricted':
    case 'unavailable_for_channels':
      return 'Restricted / Private Roster';
    default:
      return 'Unknown';
  }
}

function formatAccessStatusBadge(status?: string): {
  label: string;
  cls: string;
} {
  switch (status) {
    case 'accessible':
      return {
        label: 'Accessible',
        cls: 'border-emerald-500/20 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300',
      };
    case 'limited':
      return {
        label: 'Limited Access',
        cls: 'border-amber-500/20 bg-amber-500/10 text-amber-700 dark:text-amber-300',
      };
    case 'restricted':
      return {
        label: 'Restricted',
        cls: 'border-rose-500/20 bg-rose-500/10 text-rose-700 dark:text-rose-300',
      };
    case 'inaccessible':
    case 'unsupported':
      return {
        label: status === 'unsupported' ? 'Unsupported' : 'Inaccessible',
        cls: 'border-rose-500/30 bg-rose-500/15 text-rose-700 dark:text-rose-300',
      };
    default:
      return {
        label: 'Inspected',
        cls: 'border-zinc-300 bg-zinc-100 text-zinc-700 dark:border-white/10 dark:bg-zinc-800 dark:text-zinc-300',
      };
  }
}

function formatJobStatusBadge(status: RetrievalJobStatusDto['status']): string {
  switch (status) {
    case 'completed':
      return 'border-emerald-500/20 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300';
    case 'running':
    case 'queued':
      return 'border-blue-500/20 bg-blue-500/10 text-blue-700 dark:text-blue-300';
    case 'partial':
    case 'restricted':
      return 'border-amber-500/20 bg-amber-500/10 text-amber-700 dark:text-amber-300';
    case 'cancelled':
      return 'border-zinc-300 bg-zinc-100 text-zinc-600 dark:border-white/10 dark:bg-zinc-800 dark:text-zinc-400';
    case 'failed':
    default:
      return 'border-rose-500/20 bg-rose-500/10 text-rose-700 dark:text-rose-300';
  }
}

export function ChannelInspectorSection({
  onCommunityInspected,
}: {
  onCommunityInspected?: (community: CommunityInfo) => void;
}) {
  const { notify } = useToast();

  // Form & inspection state
  const [usernameInput, setUsernameInput] = useState('');
  const [includeAdmins, setIncludeAdmins] = useState(true);
  const [useMtproto, setUseMtproto] = useState(true);
  const [inspecting, setInspecting] = useState(false);
  const [inspectError, setInspectError] = useState<string | null>(null);

  // Account & saved communities state
  const [activeAccount, setActiveAccount] = useState<TelegramAccountSummary | null>(
    null,
  );
  const [savedCommunities, setSavedCommunities] = useState<CommunityInfo[]>([]);

  // Active community details state
  const [community, setCommunity] = useState<CommunityInfo | null>(null);
  const [counts, setCounts] = useState<CommunityParticipantCounts>(EMPTY_COUNTS);
  const [latestJob, setLatestJob] = useState<RetrievalJobStatusDto | null>(null);
  const [exportHistory, setExportHistory] = useState<ExportLogItem[]>([]);
  const [lastExportedCount, setLastExportedCount] = useState<number>(0);

  // Retrieval job actions
  const [startingJobMode, setStartingJobMode] = useState<'admins' | 'participants' | null>(
    null,
  );
  const [cancellingJob, setCancellingJob] = useState(false);

  // Participant tabs & pagination
  const [activeTab, setActiveTab] = useState<ParticipantTab>('admins');
  const [participants, setParticipants] = useState<ParticipantRecordItem[]>([]);
  const [participantsPage, setParticipantsPage] = useState(1);
  const [participantsTotal, setParticipantsTotal] = useState(0);
  const [loadingParticipants, setLoadingParticipants] = useState(false);
  const pageSize = 25;

  // Export panel controls
  const [processAll, setProcessAll] = useState(true);
  const [selectedCount, setSelectedCount] = useState(0);
  const [exportMode, setExportMode] = useState<'ids_only' | 'structured'>('ids_only');
  const [exportRoleScope, setExportRoleScope] = useState<'all' | 'admins' | 'members'>(
    'all',
  );
  const [exporting, setExporting] = useState(false);

  const loadInitialWorkspace = useCallback(async () => {
    try {
      const [mtRes, comRes] = await Promise.all([
        apiRequest<{ configured: boolean; accounts: TelegramAccountSummary[] }>(
          '/api/mtproto/status',
        ),
        apiRequestData<{ communities: CommunityInfo[] }>('/api/telegram/communities'),
      ]);
      const active = mtRes.accounts.find((a) => a.accountStatus === 'active') ?? null;
      setActiveAccount(active);
      setSavedCommunities(comRes.communities || []);
    } catch {
      // ignore initial non-blocking load errors
    }
  }, []);

  useEffect(() => {
    let active = true;
    Promise.all([
      apiRequest<{ configured: boolean; accounts: TelegramAccountSummary[] }>(
        '/api/mtproto/status',
      ),
      apiRequestData<{ communities: CommunityInfo[] }>('/api/telegram/communities'),
    ])
      .then(([mtRes, comRes]) => {
        if (!active) return;
        const activeAcct = mtRes.accounts.find((a) => a.accountStatus === 'active') ?? null;
        setActiveAccount(activeAcct);
        setSavedCommunities(comRes.communities || []);
      })
      .catch(() => {
        // ignore initial non-blocking load errors
      });
    return () => {
      active = false;
    };
  }, []);

  const loadParticipants = useCallback(
    async (
      communityId: string,
      role: 'admins' | 'members',
      page: number,
    ) => {
      setLoadingParticipants(true);
      try {
        const res = await apiRequestData<ParticipantsPayload>(
          `/api/telegram/communities/${encodeURIComponent(communityId)}/participants?role=${role}&page=${page}&pageSize=${pageSize}`,
        );
        setParticipants(res.participants);
        setParticipantsTotal(res.pagination.total);
        setCounts(res.counts);
      } catch {
        setParticipants([]);
        setParticipantsTotal(0);
      } finally {
        setLoadingParticipants(false);
      }
    },
    [],
  );

  const refreshCommunityDetails = useCallback(
    async (communityId: string) => {
      try {
        const details = await apiRequestData<CommunityDetailsPayload>(
          `/api/telegram/communities/${encodeURIComponent(communityId)}`,
        );
        setCommunity(details.community);
        setCounts(details.counts);
        setLatestJob(details.latestJob);
        setExportHistory(details.exportHistory || []);

        const latestCompletedExport = (details.exportHistory || []).find(
          (e) => e.status === 'completed',
        );
        if (latestCompletedExport) {
          setLastExportedCount(latestCompletedExport.exportedCount);
        }

        if (details.counts.exportableRecords === 0) {
          setSelectedCount(0);
        } else {
          setSelectedCount((prev) =>
            prev <= 0
              ? details.counts.exportableRecords
              : Math.min(prev, details.counts.exportableRecords),
          );
        }
      } catch {
        // handled cleanly
      }
    },
    [],
  );

  useEffect(() => {
    if (!community || activeTab === 'restricted') return;
    let active = true;
    apiRequestData<ParticipantsPayload>(
      `/api/telegram/communities/${encodeURIComponent(community.id)}/participants?role=${activeTab}&page=${participantsPage}&pageSize=${pageSize}`,
    )
      .then((res) => {
        if (!active) return;
        setParticipants(res.participants);
        setParticipantsTotal(res.pagination.total);
        setCounts(res.counts);
        setLoadingParticipants(false);
      })
      .catch(() => {
        if (!active) return;
        setParticipants([]);
        setParticipantsTotal(0);
        setLoadingParticipants(false);
      });
    return () => {
      active = false;
    };
  }, [community, activeTab, participantsPage]);

  // Poll active retrieval job until terminal state
  const jobId = latestJob?.jobId;
  const jobStatus = latestJob?.status;
  useEffect(() => {
    if (!community || !jobId) return;
    if (jobStatus !== 'queued' && jobStatus !== 'running') return;

    const timer = setInterval(async () => {
      try {
        const res = await apiRequestData<{ job: RetrievalJobStatusDto }>(
          `/api/telegram/retrieval-jobs/${encodeURIComponent(jobId)}`,
        );
        setLatestJob(res.job);
        if (res.job.status !== 'queued' && res.job.status !== 'running') {
          await refreshCommunityDetails(community.id);
          if (activeTab !== 'restricted') {
            await loadParticipants(community.id, activeTab, participantsPage);
          }
        }
      } catch {
        // ignore transient polling error
      }
    }, 2000);

    return () => clearInterval(timer);
  }, [
    community,
    jobId,
    jobStatus,
    activeTab,
    participantsPage,
    refreshCommunityDetails,
    loadParticipants,
  ]);

  const handleInspect = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!usernameInput.trim()) return;
    setInspecting(true);
    setInspectError(null);
    try {
      const res = await apiRequestData<{ community: CommunityInfo }>(
        '/api/telegram/communities/inspect',
        {
          method: 'POST',
          body: JSON.stringify({
            username: usernameInput.trim(),
            includeAdmins,
            useMtproto,
          }),
        },
      );
      setCommunity(res.community);
      const nextCounts = res.community.counts ?? EMPTY_COUNTS;
      setCounts(nextCounts);
      setSelectedCount(nextCounts.exportableRecords);
      setLastExportedCount(0);
      setParticipantsPage(1);
      setActiveTab(
        nextCounts.availableAdminRecords > 0
          ? 'admins'
          : nextCounts.availableParticipantRecords > 0
            ? 'members'
            : 'restricted',
      );
      onCommunityInspected?.(res.community);
      await Promise.all([
        refreshCommunityDetails(res.community.id),
        loadInitialWorkspace(),
      ]);
      notify({
        variant: 'success',
        title: 'Community inspected',
        description: `Loaded verified metadata for ${res.community.username}.`,
      });
    } catch (err) {
      const msg =
        err instanceof ApiError
          ? err.message
          : 'Unable to retrieve community information.';
      setInspectError(msg);
      notify({
        variant: 'error',
        title: 'Inspection failed',
        description: msg,
      });
    } finally {
      setInspecting(false);
    }
  };

  const handleSelectSavedCommunity = async (id: string) => {
    if (!id) return;
    setInspectError(null);
    setParticipantsPage(1);
    await refreshCommunityDetails(id);
    await loadParticipants(id, activeTab === 'restricted' ? 'admins' : activeTab, 1);
  };

  const handleStartRetrievalJob = async (mode: 'admins' | 'participants') => {
    if (!community) return;
    setStartingJobMode(mode);
    try {
      const res = await apiRequestData<{ job: RetrievalJobStatusDto }>(
        '/api/telegram/retrieval-jobs',
        {
          method: 'POST',
          body: JSON.stringify({
            communityId: community.id,
            mode,
            telegramAccountId: activeAccount?.id ?? null,
          }),
        },
      );
      setLatestJob(res.job);
      notify({
        variant: 'info',
        title:
          mode === 'admins'
            ? 'Administrator retrieval queued'
            : 'Participant retrieval queued',
        description:
          'Processing only records officially returned by Telegram for this account.',
      });
    } catch (err) {
      notify({
        variant: 'error',
        title: 'Could not start retrieval job',
        description:
          err instanceof ApiError ? err.message : 'Unable to start retrieval job.',
      });
    } finally {
      setStartingJobMode(null);
    }
  };

  const handleCancelJob = async () => {
    if (!latestJob || !community) return;
    setCancellingJob(true);
    try {
      const res = await apiRequestData<{ job: RetrievalJobStatusDto }>(
        `/api/telegram/retrieval-jobs/${encodeURIComponent(latestJob.jobId)}/cancel`,
        { method: 'POST' },
      );
      setLatestJob(res.job);
      await refreshCommunityDetails(community.id);
      notify({
        variant: 'info',
        title: 'Retrieval job cancelled',
      });
    } catch (err) {
      notify({
        variant: 'error',
        title: 'Cancel failed',
        description: err instanceof ApiError ? err.message : 'Unable to cancel job.',
      });
    } finally {
      setCancellingJob(false);
    }
  };

  // STRICT EXPORT BOUNDING: Never fall back to community.memberCount
  const scopedExportableCount =
    exportRoleScope === 'admins'
      ? counts.availableAdminRecords
      : exportRoleScope === 'members'
        ? counts.availableParticipantRecords
        : counts.exportableRecords;

  const maxSliderRecords = Math.max(1, scopedExportableCount);
  const clampedSelectedCount =
    scopedExportableCount === 0
      ? 0
      : processAll
        ? scopedExportableCount
        : Math.min(Math.max(1, selectedCount), scopedExportableCount);

  const sliderStep =
    maxSliderRecords <= 100
      ? 1
      : maxSliderRecords <= 1000
        ? 10
        : maxSliderRecords <= 10000
          ? 50
          : 250;

  const handleExportCsv = async () => {
    if (!community || scopedExportableCount === 0) {
      notify({
        variant: 'info',
        title: 'No exportable records available',
        description:
          'Run an authorized retrieval or inspect a community with visible records first.',
      });
      return;
    }

    setExporting(true);
    try {
      const params = new URLSearchParams({
        mode: exportMode,
        role: exportRoleScope,
        limit: String(clampedSelectedCount),
      });
      if (latestJob?.jobId) {
        params.set('jobId', latestJob.jobId);
      }

      const res = await fetch(
        `/api/telegram/communities/${encodeURIComponent(community.id)}/export?${params.toString()}`,
        {
          method: 'GET',
          credentials: 'include',
        },
      );

      if (!res.ok) {
        let message = `CSV export failed (${res.status})`;
        try {
          const errJson = (await res.json()) as {
            error?: string | { message?: string };
          };
          if (typeof errJson.error === 'string') {
            message = errJson.error;
          } else if (errJson.error && typeof errJson.error.message === 'string') {
            message = errJson.error.message;
          }
        } catch {
          // ignore non-json error
        }
        throw new Error(message);
      }

      const exportedCountHeader = Number(
        res.headers.get('X-Export-Count') || clampedSelectedCount,
      );
      const duplicateHeader = Number(res.headers.get('X-Export-Duplicates') || 0);
      const invalidHeader = Number(res.headers.get('X-Export-Invalid') || 0);

      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = exportMode === 'structured' ? 'participants.csv' : 'ids.csv';
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);

      setLastExportedCount(exportedCountHeader);
      await refreshCommunityDetails(community.id);

      notify({
        variant: 'success',
        title: `${exportMode === 'structured' ? 'participants.csv' : 'ids.csv'} downloaded`,
        description: `Exported ${exportedCountHeader.toLocaleString()} record(s) (${duplicateHeader} duplicate, ${invalidHeader} invalid excluded).`,
      });
    } catch (err) {
      notify({
        variant: 'error',
        title: 'Export failed',
        description: err instanceof Error ? err.message : 'Unable to export CSV.',
      });
    } finally {
      setExporting(false);
    }
  };

  const accessBadge = formatAccessStatusBadge(community?.accessStatus);
  const jobIsActive =
    latestJob?.status === 'queued' || latestJob?.status === 'running';
  const totalPages = Math.max(1, Math.ceil(participantsTotal / pageSize));

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-semibold tracking-tight text-zinc-950 dark:text-white">
            Telegram Channel &amp; Community Inspector
          </h1>
          <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">
            Inspect public channels or groups, monitor authorized participant retrieval jobs, and export verified records.
          </p>
        </div>
        {savedCommunities.length > 0 && (
          <div className="w-full sm:w-72">
            <label
              htmlFor="saved-community-select"
              className="sr-only"
            >
              Load previously inspected community
            </label>
            <select
              id="saved-community-select"
              value={community?.id || ''}
              onChange={(e) => void handleSelectSavedCommunity(e.target.value)}
              className="w-full rounded-xl border border-zinc-200 bg-white px-3 py-2 text-xs text-zinc-800 focus:border-blue-500 focus:outline-none dark:border-white/10 dark:bg-[#111114] dark:text-zinc-200"
            >
              <option value="">Recent inspected communities...</option>
              {savedCommunities.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.title} ({item.username})
                </option>
              ))}
            </select>
          </div>
        )}
      </div>

      {/* Inspection Input Form */}
      <form
        onSubmit={handleInspect}
        className="space-y-5 rounded-2xl border border-zinc-200 bg-white p-6 shadow-sm dark:border-white/[0.08] dark:bg-[#111114] dark:shadow-none"
      >
        <div className="grid gap-4 sm:grid-cols-12 sm:items-end">
          <div className="sm:col-span-8">
            <label
              htmlFor="channel-username-input"
              className="block text-xs font-medium text-zinc-700 dark:text-zinc-300"
            >
              Public Telegram Username or t.me Link
            </label>
            <div className="relative mt-1.5">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-zinc-400 dark:text-zinc-500" />
              <input
                id="channel-username-input"
                type="text"
                required
                value={usernameInput}
                onChange={(e) => setUsernameInput(e.target.value)}
                placeholder="@channelname or https://t.me/channelname"
                className="w-full rounded-xl border border-zinc-200 bg-zinc-50 py-2.5 pl-9 pr-3 text-sm text-zinc-950 placeholder-zinc-400 focus:border-blue-500 focus:outline-none dark:border-white/10 dark:bg-[#09090B] dark:text-white dark:placeholder-zinc-600"
              />
            </div>
          </div>
          <div className="sm:col-span-4">
            <button
              type="submit"
              disabled={inspecting}
              className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-blue-600 px-4 py-2.5 text-sm font-medium text-white transition-colors hover:bg-blue-500 disabled:opacity-60 whitespace-nowrap"
            >
              {inspecting ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <>
                  <Radio className="h-4 w-4" />
                  <span>Inspect Community</span>
                </>
              )}
            </button>
          </div>
        </div>

        <div className="grid gap-4 border-t border-zinc-200 pt-4 dark:border-white/[0.06] sm:grid-cols-2">
          <div className="flex items-center justify-between gap-4">
            <div>
              <p className="text-xs font-medium text-zinc-800 dark:text-zinc-200">
                Include administrator information
              </p>
              <p className="mt-0.5 text-xs text-zinc-500">
                Retrieves public administrator records when permitted by Telegram.
              </p>
            </div>
            <Switch.Root
              checked={includeAdmins}
              onCheckedChange={setIncludeAdmins}
              aria-label="Include administrator information"
              className="relative h-6 w-11 shrink-0 cursor-pointer rounded-full border border-zinc-300 bg-zinc-200 transition-colors data-[state=checked]:bg-blue-600 dark:border-white/10 dark:bg-zinc-800"
            >
              <Switch.Thumb className="block h-5 w-5 translate-x-0.5 rounded-full bg-white shadow-sm transition-transform data-[state=checked]:translate-x-5" />
            </Switch.Root>
          </div>

          <div className="flex items-center justify-between gap-4">
            <div>
              <p className="text-xs font-medium text-zinc-800 dark:text-zinc-200">
                Use linked Telegram account
              </p>
              <p className="mt-0.5 text-xs text-zinc-500">
                {activeAccount
                  ? `Using ${activeAccount.telegramUsername || activeAccount.telegramFirstName || 'linked account'} for visibility checks.`
                  : 'No active Telegram account linked in Settings (Bot API only).'}
              </p>
            </div>
            <Switch.Root
              checked={useMtproto && Boolean(activeAccount)}
              disabled={!activeAccount}
              onCheckedChange={setUseMtproto}
              aria-label="Use linked Telegram account"
              className="relative h-6 w-11 shrink-0 cursor-pointer rounded-full border border-zinc-300 bg-zinc-200 transition-colors data-[state=checked]:bg-blue-600 disabled:cursor-not-allowed disabled:opacity-50 dark:border-white/10 dark:bg-zinc-800"
            >
              <Switch.Thumb className="block h-5 w-5 translate-x-0.5 rounded-full bg-white shadow-sm transition-transform data-[state=checked]:translate-x-5" />
            </Switch.Root>
          </div>
        </div>

        {inspectError && (
          <div
            role="alert"
            className="flex items-start gap-2.5 rounded-xl border border-rose-500/30 bg-rose-500/10 p-3.5 text-xs text-rose-700 dark:text-rose-300"
          >
            <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
            <span>{inspectError}</span>
          </div>
        )}
      </form>

      {inspecting && !community ? (
        <div className="space-y-4">
          <div className="h-44 animate-pulse rounded-2xl border border-zinc-200 bg-white dark:border-white/[0.08] dark:bg-[#111114]" />
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-6">
            {Array.from({ length: 6 }).map((_, idx) => (
              <div
                key={idx}
                className="h-24 animate-pulse rounded-2xl border border-zinc-200 bg-white dark:border-white/[0.08] dark:bg-[#111114]"
              />
            ))}
          </div>
        </div>
      ) : community ? (
        <div className="space-y-6">
          {/* 1. Community Overview Card */}
          <div className="rounded-2xl border border-zinc-200 bg-white p-6 shadow-sm dark:border-white/[0.08] dark:bg-[#111114] dark:shadow-none">
            <div className="flex flex-col gap-6 sm:flex-row sm:items-start">
              <div className="relative flex h-20 w-20 shrink-0 items-center justify-center overflow-hidden rounded-2xl border border-zinc-200 bg-zinc-100 dark:border-white/10 dark:bg-zinc-900">
                {community.photoUrl ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={community.photoUrl}
                    alt={community.title}
                    referrerPolicy="no-referrer"
                    className="h-full w-full object-cover"
                  />
                ) : (
                  <span className="font-display text-2xl font-semibold text-zinc-700 dark:text-zinc-300">
                    {community.title.slice(0, 1).toUpperCase()}
                  </span>
                )}
              </div>

              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h2 className="font-display text-xl font-semibold text-zinc-950 dark:text-white">
                      {community.title}
                    </h2>
                    <p className="mt-0.5 font-mono-tabular text-sm text-blue-600 dark:text-blue-400">
                      {community.username}
                    </p>
                  </div>
                  <span
                    className={`inline-flex items-center rounded-lg border px-2.5 py-1 text-xs font-medium ${accessBadge.cls}`}
                  >
                    {accessBadge.label}
                  </span>
                </div>

                {community.description && (
                  <p className="mt-3 text-sm leading-relaxed text-zinc-700 dark:text-zinc-300">
                    {community.description}
                  </p>
                )}

                <dl className="mt-5 grid grid-cols-2 gap-4 border-t border-zinc-200 pt-4 dark:border-white/[0.08] sm:grid-cols-4">
                  <div>
                    <dt className="text-xs text-zinc-500">Entity Type</dt>
                    <dd className="mt-1 text-sm font-medium capitalize text-zinc-900 dark:text-zinc-100">
                      {community.type}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-xs text-zinc-500">Telegram Chat ID</dt>
                    <dd className="mt-1 font-mono-tabular text-sm font-medium text-zinc-900 dark:text-zinc-100">
                      {community.telegramChatId}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-xs text-zinc-500">Participant Visibility</dt>
                    <dd className="mt-1 text-sm font-medium text-zinc-900 dark:text-zinc-100">
                      {formatVisibilityLabel(community.participantVisibility)}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-xs text-zinc-500">Bot Permissions</dt>
                    <dd className="mt-1 text-sm font-medium text-zinc-900 dark:text-zinc-100">
                      {community.canInviteUsers
                        ? 'Admin (Invite Access)'
                        : community.botIsAdmin
                          ? 'Admin (Read Only)'
                          : 'Public Read Only'}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-xs text-zinc-500">Data Source</dt>
                    <dd className="mt-1 text-sm font-medium uppercase text-zinc-900 dark:text-zinc-100">
                      {(community.dataSource || 'bot_api').replace('_', ' ')}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-xs text-zinc-500">Last Inspected</dt>
                    <dd className="mt-1 font-mono-tabular text-xs font-medium text-zinc-700 dark:text-zinc-300">
                      {formatDateTime(community.inspectedAt)}
                    </dd>
                  </div>
                </dl>

                {community.restrictions && community.restrictions.length > 0 && (
                  <div className="mt-4 space-y-1.5 rounded-xl border border-amber-500/20 bg-amber-500/10 p-3.5 text-xs text-amber-800 dark:bg-amber-500/5 dark:text-amber-200">
                    <div className="flex items-center gap-2 font-medium">
                      <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                      <span>Telegram Visibility &amp; Access Notes</span>
                    </div>
                    <ul className="list-disc space-y-1 pl-5">
                      {community.restrictions.map((item, i) => (
                        <li key={i}>{item}</li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* 2. Separated Real Metrics Cards */}
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-6">
            <div className="rounded-2xl border border-zinc-200 bg-white p-4 shadow-sm dark:border-white/[0.08] dark:bg-[#111114] dark:shadow-none">
              <p className="text-[11px] font-medium text-zinc-500">
                Reported Member Count
              </p>
              <p className="mt-1.5 font-mono-tabular text-xl font-semibold text-zinc-950 dark:text-white">
                {community.memberCount !== null
                  ? community.memberCount.toLocaleString()
                  : '—'}
              </p>
              <p className="mt-1 text-[10px] text-zinc-500">
                Telegram metadata only
              </p>
            </div>

            <div className="rounded-2xl border border-zinc-200 bg-white p-4 shadow-sm dark:border-white/[0.08] dark:bg-[#111114] dark:shadow-none">
              <p className="text-[11px] font-medium text-zinc-500">
                Available Admin Records
              </p>
              <p className="mt-1.5 font-mono-tabular text-xl font-semibold text-blue-600 dark:text-blue-400">
                {counts.availableAdminRecords.toLocaleString()}
              </p>
              <p className="mt-1 text-[10px] text-zinc-500">
                Stored authorized admins
              </p>
            </div>

            <div className="rounded-2xl border border-zinc-200 bg-white p-4 shadow-sm dark:border-white/[0.08] dark:bg-[#111114] dark:shadow-none">
              <p className="text-[11px] font-medium text-zinc-500">
                Available Participant Records
              </p>
              <p className="mt-1.5 font-mono-tabular text-xl font-semibold text-indigo-600 dark:text-indigo-400">
                {counts.availableParticipantRecords.toLocaleString()}
              </p>
              <p className="mt-1 text-[10px] text-zinc-500">
                Authorized member records
              </p>
            </div>

            <div className="rounded-2xl border border-zinc-200 bg-white p-4 shadow-sm dark:border-white/[0.08] dark:bg-[#111114] dark:shadow-none">
              <p className="text-[11px] font-medium text-zinc-500">
                Total Unique Retrieved
              </p>
              <p className="mt-1.5 font-mono-tabular text-xl font-semibold text-zinc-950 dark:text-white">
                {counts.totalUniqueRetrievedRecords.toLocaleString()}
              </p>
              <p className="mt-1 text-[10px] text-zinc-500">
                Deduplicated in storage
              </p>
            </div>

            <div className="rounded-2xl border border-zinc-200 bg-white p-4 shadow-sm dark:border-white/[0.08] dark:bg-[#111114] dark:shadow-none">
              <p className="text-[11px] font-medium text-zinc-500">
                Selected for Export
              </p>
              <p className="mt-1.5 font-mono-tabular text-xl font-semibold text-zinc-950 dark:text-white">
                {clampedSelectedCount.toLocaleString()}
              </p>
              <p className="mt-1 text-[10px] text-zinc-500">
                Bounded to {scopedExportableCount.toLocaleString()} available
              </p>
            </div>

            <div className="rounded-2xl border border-zinc-200 bg-white p-4 shadow-sm dark:border-white/[0.08] dark:bg-[#111114] dark:shadow-none">
              <p className="text-[11px] font-medium text-zinc-500">
                Successfully Exported
              </p>
              <p className="mt-1.5 font-mono-tabular text-xl font-semibold text-emerald-600 dark:text-emerald-400">
                {lastExportedCount.toLocaleString()}
              </p>
              <p className="mt-1 text-[10px] text-zinc-500">
                Latest verified CSV run
              </p>
            </div>
          </div>

          {/* 3. Authorized Retrieval Job Panel */}
          <div className="space-y-4 rounded-2xl border border-zinc-200 bg-white p-6 shadow-sm dark:border-white/[0.08] dark:bg-[#111114] dark:shadow-none">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div>
                <h3 className="font-display text-base font-semibold text-zinc-950 dark:text-white">
                  Authorized Retrieval Jobs
                </h3>
                <p className="mt-0.5 text-xs text-zinc-600 dark:text-zinc-400">
                  Start a background retrieval job using official Telegram APIs. Only records returned by Telegram are persisted.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={jobIsActive || startingJobMode !== null}
                  onClick={() => void handleStartRetrievalJob('admins')}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-zinc-200 bg-zinc-50 px-3.5 py-2 text-xs font-medium text-zinc-800 hover:bg-zinc-100 disabled:opacity-50 dark:border-white/10 dark:bg-[#09090B] dark:text-zinc-200 dark:hover:bg-white/[0.06]"
                >
                  {startingJobMode === 'admins' ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Play className="h-3.5 w-3.5" />
                  )}
                  <span>Retrieve Admins</span>
                </button>
                <button
                  type="button"
                  disabled={
                    jobIsActive ||
                    startingJobMode !== null ||
                    !activeAccount
                  }
                  onClick={() => void handleStartRetrievalJob('participants')}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-blue-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-blue-500 disabled:opacity-50"
                >
                  {startingJobMode === 'participants' ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Play className="h-3.5 w-3.5" />
                  )}
                  <span>Retrieve Authorized Participants</span>
                </button>
                <button
                  type="button"
                  onClick={() => void refreshCommunityDetails(community.id)}
                  aria-label="Refresh job status"
                  className="inline-flex items-center gap-1 rounded-xl border border-zinc-200 bg-white px-2.5 py-2 text-xs text-zinc-700 hover:bg-zinc-50 dark:border-white/10 dark:bg-[#09090B] dark:text-zinc-300 dark:hover:bg-white/[0.06]"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>

            {!activeAccount && (
              <div className="flex items-start gap-2 rounded-xl border border-zinc-200 bg-zinc-50 p-3 text-xs text-zinc-600 dark:border-white/[0.06] dark:bg-[#09090B] dark:text-zinc-400">
                <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-blue-500" />
                <span>
                  Link an authorized Telegram account under Account Settings to enable paginated MTProto participant retrieval. Bot-based administrator retrieval works whenever administrator lists are public.
                </span>
              </div>
            )}

            {latestJob ? (
              <div className="space-y-3 rounded-xl border border-zinc-200 bg-zinc-50 p-4 dark:border-white/[0.06] dark:bg-[#09090B]">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex flex-wrap items-center gap-2.5">
                    <span
                      className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-0.5 text-xs font-medium capitalize ${formatJobStatusBadge(latestJob.status)}`}
                    >
                      {jobIsActive && <Loader2 className="h-3 w-3 animate-spin" />}
                      {latestJob.status}
                    </span>
                    <span className="font-mono-tabular text-xs text-zinc-500">
                      Job {latestJob.jobId} · Mode: {latestJob.mode}
                    </span>
                  </div>
                  {jobIsActive && (
                    <button
                      type="button"
                      disabled={cancellingJob}
                      onClick={() => void handleCancelJob()}
                      className="inline-flex items-center gap-1 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-1 text-xs font-medium text-rose-700 hover:bg-rose-500/20 disabled:opacity-50 dark:text-rose-300"
                    >
                      <Square className="h-3 w-3" />
                      <span>{cancellingJob ? 'Cancelling...' : 'Cancel Job'}</span>
                    </button>
                  )}
                </div>

                <dl className="grid grid-cols-2 gap-3 text-xs sm:grid-cols-5">
                  <div>
                    <dt className="text-zinc-500">Records Returned</dt>
                    <dd className="mt-0.5 font-mono-tabular font-semibold text-zinc-900 dark:text-zinc-100">
                      {latestJob.recordsReturned.toLocaleString()}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-zinc-500">Unique Stored</dt>
                    <dd className="mt-0.5 font-mono-tabular font-semibold text-emerald-600 dark:text-emerald-400">
                      {latestJob.uniqueRecordsProcessed.toLocaleString()}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-zinc-500">Duplicates</dt>
                    <dd className="mt-0.5 font-mono-tabular font-semibold text-amber-600 dark:text-amber-400">
                      {latestJob.duplicateRecords.toLocaleString()}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-zinc-500">Invalid</dt>
                    <dd className="mt-0.5 font-mono-tabular font-semibold text-rose-600 dark:text-rose-400">
                      {latestJob.invalidRecords.toLocaleString()}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-zinc-500">Exportable</dt>
                    <dd className="mt-0.5 font-mono-tabular font-semibold text-blue-600 dark:text-blue-400">
                      {latestJob.exportableRecords.toLocaleString()}
                    </dd>
                  </div>
                </dl>

                {latestJob.completionReason && (
                  <p className="text-xs text-zinc-700 dark:text-zinc-300">
                    Completion detail: {latestJob.completionReason}
                  </p>
                )}

                {latestJob.floodWaitUntil && (
                  <p className="flex items-center gap-1.5 text-xs text-amber-700 dark:text-amber-300">
                    <Clock className="h-3.5 w-3.5 shrink-0" />
                    <span>
                      Telegram rate-limit wait scheduled until{' '}
                      {formatDateTime(latestJob.floodWaitUntil)}.
                    </span>
                  </p>
                )}

                {latestJob.lastError && (
                  <p className="text-xs text-rose-600 dark:text-rose-400">
                    {latestJob.errorCode ? `[${latestJob.errorCode}] ` : ''}
                    {latestJob.lastError}
                  </p>
                )}
              </div>
            ) : (
              <p className="text-xs text-zinc-500">
                No retrieval jobs executed for this community yet.
              </p>
            )}
          </div>

          {/* 4. Separated Participant Data Panel */}
          <div className="space-y-4 rounded-2xl border border-zinc-200 bg-white p-6 shadow-sm dark:border-white/[0.08] dark:bg-[#111114] dark:shadow-none">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-200 pb-4 dark:border-white/[0.06]">
              <div>
                <h3 className="font-display text-base font-semibold text-zinc-950 dark:text-white">
                  Retrieved Records &amp; Visibility Breakdown
                </h3>
                <p className="mt-0.5 text-xs text-zinc-500">
                  Administrators, authorized participants, and restricted categories are tracked separately.
                </p>
              </div>
              <div className="flex flex-wrap gap-2" role="tablist">
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === 'admins'}
                  onClick={() => {
                    setActiveTab('admins');
                    setParticipantsPage(1);
                  }}
                  className={`rounded-xl px-3 py-1.5 text-xs font-medium transition-colors ${
                    activeTab === 'admins'
                      ? 'bg-blue-600 text-white'
                      : 'border border-zinc-200 bg-zinc-50 text-zinc-700 hover:bg-zinc-100 dark:border-white/10 dark:bg-[#09090B] dark:text-zinc-300'
                  }`}
                >
                  Administrators ({counts.availableAdminRecords})
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === 'members'}
                  onClick={() => {
                    setActiveTab('members');
                    setParticipantsPage(1);
                  }}
                  className={`rounded-xl px-3 py-1.5 text-xs font-medium transition-colors ${
                    activeTab === 'members'
                      ? 'bg-blue-600 text-white'
                      : 'border border-zinc-200 bg-zinc-50 text-zinc-700 hover:bg-zinc-100 dark:border-white/10 dark:bg-[#09090B] dark:text-zinc-300'
                  }`}
                >
                  Authorized Participants ({counts.availableParticipantRecords})
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === 'restricted'}
                  onClick={() => setActiveTab('restricted')}
                  className={`rounded-xl px-3 py-1.5 text-xs font-medium transition-colors ${
                    activeTab === 'restricted'
                      ? 'bg-amber-600 text-white'
                      : 'border border-zinc-200 bg-zinc-50 text-zinc-700 hover:bg-zinc-100 dark:border-white/10 dark:bg-[#09090B] dark:text-zinc-300'
                  }`}
                >
                  Unavailable / Restricted Info
                </button>
              </div>
            </div>

            {activeTab === 'restricted' ? (
              <div className="space-y-3 rounded-xl border border-zinc-200 bg-zinc-50 p-4 text-xs text-zinc-700 dark:border-white/[0.06] dark:bg-[#09090B] dark:text-zinc-300">
                <p className="font-medium text-zinc-950 dark:text-white">
                  Why reported member count ({community.memberCount?.toLocaleString() ?? 'Unknown'}) differs from exportable records:
                </p>
                <ul className="list-disc space-y-1.5 pl-5">
                  <li>
                    Broadcast channels do not allow non-administrators to query subscriber rosters. Telegram returns only the aggregate reported member count and optional public administrator entries.
                  </li>
                  <li>
                    Supergroups with hidden participant lists withhold regular member rosters from non-administrator accounts.
                  </li>
                  <li>
                    Current community visibility status:{' '}
                    <span className="font-semibold">
                      {formatVisibilityLabel(community.participantVisibility)}
                    </span>
                    .
                  </li>
                  {community.restrictions &&
                    community.restrictions.map((r, idx) => <li key={idx}>{r}</li>)}
                </ul>
              </div>
            ) : loadingParticipants ? (
              <div className="space-y-2 py-4">
                {Array.from({ length: 4 }).map((_, i) => (
                  <div
                    key={i}
                    className="h-9 animate-pulse rounded-lg bg-zinc-100 dark:bg-white/[0.05]"
                  />
                ))}
              </div>
            ) : participants.length === 0 ? (
              <div className="rounded-xl border border-dashed border-zinc-300 bg-zinc-50 px-6 py-8 text-center text-xs text-zinc-500 dark:border-white/[0.1] dark:bg-[#09090B]">
                No{' '}
                {activeTab === 'admins'
                  ? 'administrator'
                  : 'authorized participant'}{' '}
                records are currently stored for this community.
              </div>
            ) : (
              <div className="space-y-3">
                <div className="overflow-x-auto rounded-xl border border-zinc-200 dark:border-white/[0.06]">
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-zinc-200 bg-zinc-50 text-zinc-500 dark:border-white/[0.06] dark:bg-[#09090B] dark:text-zinc-400">
                      <tr>
                        <th className="px-3 py-2.5 font-medium">Telegram User ID</th>
                        <th className="px-3 py-2.5 font-medium">Username</th>
                        <th className="px-3 py-2.5 font-medium">First Name</th>
                        <th className="px-3 py-2.5 font-medium">Role</th>
                        <th className="px-3 py-2.5 font-medium">Source</th>
                        <th className="px-3 py-2.5 font-medium">Retrieved</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-zinc-200 dark:divide-white/[0.04]">
                      {participants.map((row) => (
                        <tr
                          key={row.id}
                          className="hover:bg-zinc-50 dark:hover:bg-white/[0.02]"
                        >
                          <td className="px-3 py-2 font-mono-tabular font-medium text-zinc-900 dark:text-zinc-100">
                            {row.telegramUserId}
                          </td>
                          <td className="px-3 py-2 font-mono-tabular text-blue-600 dark:text-blue-400">
                            {row.username || '—'}
                          </td>
                          <td className="px-3 py-2 text-zinc-700 dark:text-zinc-300">
                            {row.firstName || '—'}
                          </td>
                          <td className="px-3 py-2 capitalize text-zinc-700 dark:text-zinc-300">
                            {row.role}
                          </td>
                          <td className="px-3 py-2 uppercase text-zinc-500">
                            {row.retrievalSource.replace('_', ' ')}
                          </td>
                          <td className="px-3 py-2 font-mono-tabular text-zinc-500">
                            {formatDateTime(row.retrievedAt)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                {totalPages > 1 && (
                  <div className="flex items-center justify-between text-xs text-zinc-600 dark:text-zinc-400">
                    <span>
                      Page {participantsPage} of {totalPages} ({participantsTotal.toLocaleString()} total)
                    </span>
                    <div className="flex gap-2">
                      <button
                        type="button"
                        disabled={participantsPage <= 1}
                        onClick={() => setParticipantsPage((p) => Math.max(1, p - 1))}
                        className="rounded-lg border border-zinc-200 px-3 py-1 hover:bg-zinc-100 disabled:opacity-50 dark:border-white/10 dark:hover:bg-white/5"
                      >
                        Previous
                      </button>
                      <button
                        type="button"
                        disabled={participantsPage >= totalPages}
                        onClick={() =>
                          setParticipantsPage((p) => Math.min(totalPages, p + 1))
                        }
                        className="rounded-lg border border-zinc-200 px-3 py-1 hover:bg-zinc-100 disabled:opacity-50 dark:border-white/10 dark:hover:bg-white/5"
                      >
                        Next
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* 5. Export Panel — Strictly bounded to actual exportable records */}
          <div className="space-y-5 rounded-2xl border border-zinc-200 bg-white p-6 shadow-sm dark:border-white/[0.08] dark:bg-[#111114] dark:shadow-none">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div>
                <h3 className="font-display text-base font-semibold text-zinc-950 dark:text-white">
                  Verified CSV Export
                </h3>
                <p className="mt-0.5 text-xs text-zinc-600 dark:text-zinc-400">
                  Exportable authorized records in selected scope:{' '}
                  <span className="font-mono-tabular font-semibold text-zinc-900 dark:text-zinc-100">
                    {scopedExportableCount.toLocaleString()}
                  </span>
                </p>
              </div>
              <button
                type="button"
                onClick={() => void handleExportCsv()}
                disabled={exporting || scopedExportableCount === 0}
                className="inline-flex items-center gap-2 rounded-xl bg-emerald-600 px-4 py-2.5 text-xs font-medium text-white transition-colors hover:bg-emerald-500 disabled:cursor-not-allowed disabled:opacity-50 whitespace-nowrap"
              >
                {exporting ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Download className="h-3.5 w-3.5" />
                )}
                <span>
                  Download {exportMode === 'structured' ? 'participants.csv' : 'ids.csv'}
                </span>
              </button>
            </div>

            {scopedExportableCount === 0 ? (
              <div className="rounded-xl border border-dashed border-zinc-300 bg-zinc-50 px-4 py-4 text-xs text-zinc-500 dark:border-white/[0.1] dark:bg-[#09090B]">
                0 exportable records are available in this scope. Export controls remain disabled until authorized records exist.
              </div>
            ) : (
              <div className="space-y-4 border-t border-zinc-200 pt-4 dark:border-white/[0.06]">
                <div className="grid gap-4 sm:grid-cols-2">
                  <div>
                    <label
                      htmlFor="export-format-select"
                      className="block text-xs font-medium text-zinc-700 dark:text-zinc-300"
                    >
                      CSV Format
                    </label>
                    <select
                      id="export-format-select"
                      value={exportMode}
                      onChange={(e) =>
                        setExportMode(
                          e.target.value === 'structured' ? 'structured' : 'ids_only',
                        )
                      }
                      className="mt-1.5 w-full rounded-xl border border-zinc-200 bg-zinc-50 px-3 py-2 text-xs text-zinc-800 focus:border-blue-500 focus:outline-none dark:border-white/10 dark:bg-[#09090B] dark:text-zinc-200"
                    >
                      <option value="ids_only">
                        IDs Only (ids.csv — strict numeric lines)
                      </option>
                      <option value="structured">
                        Structured Participant CSV (participants.csv)
                      </option>
                    </select>
                  </div>

                  <div>
                    <label
                      htmlFor="export-scope-select"
                      className="block text-xs font-medium text-zinc-700 dark:text-zinc-300"
                    >
                      Record Category
                    </label>
                    <select
                      id="export-scope-select"
                      value={exportRoleScope}
                      onChange={(e) => {
                        const next = e.target.value as 'all' | 'admins' | 'members';
                        setExportRoleScope(next);
                        setProcessAll(true);
                      }}
                      className="mt-1.5 w-full rounded-xl border border-zinc-200 bg-zinc-50 px-3 py-2 text-xs text-zinc-800 focus:border-blue-500 focus:outline-none dark:border-white/10 dark:bg-[#09090B] dark:text-zinc-200"
                    >
                      <option value="all">
                        All Authorized Records ({counts.exportableRecords})
                      </option>
                      <option value="admins">
                        Administrators Only ({counts.availableAdminRecords})
                      </option>
                      <option value="members">
                        Participants Only ({counts.availableParticipantRecords})
                      </option>
                    </select>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-6 pt-1">
                  <div className="flex items-center gap-3">
                    <Switch.Root
                      checked={processAll}
                      onCheckedChange={setProcessAll}
                      aria-label="Export all available records"
                      className="relative h-6 w-11 shrink-0 cursor-pointer rounded-full border border-zinc-300 bg-zinc-200 transition-colors data-[state=checked]:bg-blue-600 dark:border-white/10 dark:bg-zinc-800"
                    >
                      <Switch.Thumb className="block h-5 w-5 translate-x-0.5 rounded-full bg-white shadow-sm transition-transform data-[state=checked]:translate-x-5" />
                    </Switch.Root>
                    <span className="text-xs font-medium text-zinc-700 dark:text-zinc-200">
                      Export all available records ({scopedExportableCount.toLocaleString()})
                    </span>
                  </div>

                  {!processAll && (
                    <div className="flex flex-wrap items-center gap-4">
                      <div className="w-64 sm:w-72">
                        <Slider.Root
                          value={[Math.max(1, Math.min(selectedCount || 1, maxSliderRecords))]}
                          min={1}
                          max={maxSliderRecords}
                          step={sliderStep}
                          onValueChange={([val]) => {
                            if (val !== undefined) {
                              setSelectedCount(
                                val >= maxSliderRecords ? maxSliderRecords : val,
                              );
                            }
                          }}
                          aria-label="Export record limit"
                          className="relative flex h-5 w-full touch-none select-none items-center"
                        >
                          <Slider.Track className="relative h-1.5 w-full grow overflow-hidden rounded-full bg-zinc-200 dark:bg-zinc-800">
                            <Slider.Range className="absolute h-full bg-blue-500" />
                          </Slider.Track>
                          <Slider.Thumb className="block h-4 w-4 rounded-full border border-zinc-300 bg-white shadow focus:outline-none focus:ring-2 focus:ring-blue-500 dark:border-white/20" />
                        </Slider.Root>
                      </div>
                      <span className="font-mono-tabular text-xs text-zinc-700 dark:text-zinc-200">
                        {clampedSelectedCount.toLocaleString()} /{' '}
                        {scopedExportableCount.toLocaleString()} records
                      </span>
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* Export History */}
            <div className="border-t border-zinc-200 pt-4 dark:border-white/[0.06]">
              <h4 className="text-xs font-semibold text-zinc-800 dark:text-zinc-200">
                Recent Export History
              </h4>
              {exportHistory.length === 0 ? (
                <p className="mt-2 text-xs text-zinc-500">
                  No CSV exports recorded for this community yet.
                </p>
              ) : (
                <div className="mt-3 overflow-x-auto rounded-xl border border-zinc-200 dark:border-white/[0.06]">
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-zinc-200 bg-zinc-50 text-zinc-500 dark:border-white/[0.06] dark:bg-[#09090B] dark:text-zinc-400">
                      <tr>
                        <th className="px-3 py-2 font-medium">Exported</th>
                        <th className="px-3 py-2 font-medium">Selected</th>
                        <th className="px-3 py-2 font-medium">Duplicates</th>
                        <th className="px-3 py-2 font-medium">Invalid</th>
                        <th className="px-3 py-2 font-medium">Status</th>
                        <th className="px-3 py-2 font-medium">Timestamp</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-zinc-200 dark:divide-white/[0.04]">
                      {exportHistory.slice(0, 5).map((exp) => (
                        <tr key={exp.id}>
                          <td className="px-3 py-2 font-mono-tabular font-medium text-emerald-600 dark:text-emerald-400">
                            {exp.exportedCount.toLocaleString()}
                          </td>
                          <td className="px-3 py-2 font-mono-tabular text-zinc-700 dark:text-zinc-300">
                            {exp.selectedCount.toLocaleString()}
                          </td>
                          <td className="px-3 py-2 font-mono-tabular text-zinc-500">
                            {exp.duplicateCount}
                          </td>
                          <td className="px-3 py-2 font-mono-tabular text-zinc-500">
                            {exp.invalidCount}
                          </td>
                          <td className="px-3 py-2 capitalize text-zinc-700 dark:text-zinc-300">
                            <span className="inline-flex items-center gap-1">
                              <CheckCircle2 className="h-3 w-3 text-emerald-500" />
                              {exp.status}
                            </span>
                          </td>
                          <td className="px-3 py-2 font-mono-tabular text-zinc-500">
                            {formatDateTime(exp.createdAt)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        </div>
      ) : (
        <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-zinc-300 bg-white/80 px-6 py-14 text-center dark:border-white/[0.12] dark:bg-[#111114]/60">
          <Users className="h-8 w-8 text-zinc-400 dark:text-zinc-500" />
          <p className="mt-3 text-sm font-medium text-zinc-800 dark:text-zinc-200">
            No community inspected yet
          </p>
          <p className="mt-1 max-w-md text-xs leading-relaxed text-zinc-500">
            Enter a public Telegram @username or https://t.me/ link above to inspect community metadata, view visibility restrictions, retrieve authorized participant records, and export verified CSV files.
          </p>
        </div>
      )}
    </div>
  );
}
