'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import * as Dialog from '@radix-ui/react-dialog';
import {
  Activity,
  CreditCard,
  Download,
  Eye,
  FileSpreadsheet,
  FolderOpen,
  HelpCircle,
  LayoutDashboard,
  Loader2,
  Radio,
  Settings,
  Trash2,
  Upload,
  UserPlus,
  X,
} from 'lucide-react';
import { useToast } from '@/components/providers/ToastProvider';
import { ActivityChart, type ActivitySeriesPoint } from '@/components/ui/ActivityChart';
import { GoogleSignInButton } from '@/components/ui/GoogleButton';
import { ThemeToggle } from '@/components/ui/ThemeToggle';
import { ApiError, apiRequest, formatCurrency, formatDate, formatDateTime } from '@/lib/api';
import { AddMembersSection } from './AddMembersSection';
import { ChannelInspectorSection } from './ChannelInspectorSection';
import { DashShell, type NavItem } from './DashShell';
import { MtprotoAccountSection } from './MtprotoAccountSection';
import type {
  AuthUser,
  ImportedFileSummary,
  ImportRowPreview,
  SubscriptionSummary,
  UserUsage,
} from './types';

const USER_NAV_ITEMS: NavItem[] = [
  { id: 'overview', label: 'Overview', icon: LayoutDashboard },
  { id: 'channel', label: 'Channel Information', icon: Radio },
  { id: 'members', label: 'Member Data Management', icon: FileSpreadsheet },
  { id: 'campaigns', label: 'Add Members', icon: UserPlus },
  { id: 'files', label: 'My Files', icon: FolderOpen },
  { id: 'subscription', label: 'Subscription', icon: CreditCard },
  { id: 'activity', label: 'Activity History', icon: Activity },
  { id: 'settings', label: 'Settings', icon: Settings },
  { id: 'support', label: 'Support', icon: HelpCircle },
];

interface OverviewPayload {
  user: AuthUser;
  subscription: SubscriptionSummary | null;
  usage: UserUsage;
  stats: {
    totalImportedIds: number;
    completedCampaigns: number;
    pendingJoinRequests: number;
  };
  chartSeries: ActivitySeriesPoint[];
  recentActivity: Array<{
    id: string;
    action: string;
    resourceType: string;
    createdAt: number;
  }>;
}

interface PlanOption {
  id: string;
  slug: string;
  name: string;
  tagline: string;
  priceMonthlyCents: number;
  currency: string;
  maxImportedIdsPerMonth: number;
  maxCampaignsPerMonth: number;
  maxCampaignSize: number;
  maxChannelLookupsPerDay: number;
  features: string[];
}

interface SupportTicket {
  id: string;
  subject: string;
  category: string;
  priority: string;
  message: string;
  status: string;
  adminReply: string | null;
  createdAt: number;
}

export function UserDashboardApp() {
  const { notify } = useToast();
  const [authLoading, setAuthLoading] = useState(true);
  const [user, setUser] = useState<AuthUser | null>(null);
  const [googleConfigured, setGoogleConfigured] = useState(false);
  const [brand, setBrand] = useState<{ platformName: string; logoUrl: string }>({
    platformName: 'TeleBridge',
    logoUrl: '',
  });
  const [activeNav, setActiveNav] = useState('overview');

  const [overview, setOverview] = useState<OverviewPayload | null>(null);
  const [files, setFiles] = useState<ImportedFileSummary[]>([]);
  const [plans, setPlans] = useState<PlanOption[]>([]);
  const [paymentGatewayConfigured, setPaymentGatewayConfigured] = useState(false);
  const [activityData, setActivityData] = useState<{
    auditLogs: Array<{ id: string; action: string; resourceType: string; createdAt: number }>;
    telegramApiLogs: Array<{
      id: string;
      method: string;
      chatRef: string | null;
      ok: boolean;
      errorDescription: string | null;
      durationMs: number;
      createdAt: number;
    }>;
  }>({ auditLogs: [], telegramApiLogs: [] });
  const [tickets, setTickets] = useState<SupportTicket[]>([]);

  // Member Data Management state
  const [pasteIdsText, setPasteIdsText] = useState('');
  const [importingData, setImportingData] = useState(false);
  const [lastImportReport, setLastImportReport] = useState<{
    file: ImportedFileSummary;
    previewRows: ImportRowPreview[];
  } | null>(null);

  // File Preview Modal
  const [previewModalFile, setPreviewModalFile] = useState<ImportedFileSummary | null>(null);
  const [previewModalRows, setPreviewModalRows] = useState<ImportRowPreview[]>([]);

  // Profile & Support Forms
  const [profileName, setProfileName] = useState('');
  const [savingProfile, setSavingProfile] = useState(false);
  const [ticketSubject, setTicketSubject] = useState('');
  const [ticketCategory, setTicketCategory] = useState<'general' | 'telegram' | 'billing' | 'security'>('general');
  const [ticketPriority, setTicketPriority] = useState<'low' | 'normal' | 'high'>('normal');
  const [ticketMessage, setTicketMessage] = useState('');
  const [submittingTicket, setSubmittingTicket] = useState(false);

  const loadWorkspaceData = useCallback(async () => {
    try {
      const [ov, fl, sub, act, tkt] = await Promise.all([
        apiRequest<OverviewPayload>('/api/dash/overview'),
        apiRequest<{ files: ImportedFileSummary[] }>('/api/files'),
        apiRequest<{
          plans: PlanOption[];
          paymentGatewayConfigured: boolean;
        }>('/api/subscription'),
        apiRequest<{
          auditLogs: Array<{ id: string; action: string; resourceType: string; createdAt: number }>;
          telegramApiLogs: Array<{
            id: string;
            method: string;
            chatRef: string | null;
            ok: boolean;
            errorDescription: string | null;
            durationMs: number;
            createdAt: number;
          }>;
        }>('/api/activity'),
        apiRequest<{ tickets: SupportTicket[] }>('/api/support'),
      ]);
      setOverview(ov);
      setFiles(fl.files);
      setPlans(sub.plans);
      setPaymentGatewayConfigured(sub.paymentGatewayConfigured);
      setActivityData(act);
      setTickets(tkt.tickets);
    } catch {
      // ignore if unauthenticated
    }
  }, []);

  useEffect(() => {
    apiRequest<{
      authenticated: boolean;
      user: AuthUser | null;
      brand?: { platformName: string; logoUrl: string };
      integrations: Record<string, boolean>;
    }>('/api/auth/me')
      .then((res) => {
        setGoogleConfigured(Boolean(res.integrations?.googleOAuthConfigured));
        if (res.brand) {
          setBrand({
            platformName: res.brand.platformName || 'TeleBridge',
            logoUrl: res.brand.logoUrl || '',
          });
        }
        if (res.authenticated && res.user) {
          setUser(res.user);
          setProfileName(res.user.name);
          void loadWorkspaceData();
        }
      })
      .finally(() => setAuthLoading(false));
  }, [loadWorkspaceData]);

  const handleLogout = async () => {
    await apiRequest('/api/auth/logout', { method: 'POST' });
    window.location.assign('/');
  };

  const handleCsvUpload = async (file: File) => {
    setImportingData(true);
    try {
      const fd = new FormData();
      fd.append('file', file);
      const res = await apiRequest<{
        file: ImportedFileSummary;
        previewRows: ImportRowPreview[];
      }>('/api/files/import', {
        method: 'POST',
        body: fd,
      });
      setLastImportReport(res);
      await loadWorkspaceData();
      notify({
        variant: 'success',
        title: 'CSV dataset imported',
        description: `${res.file.validRows} valid IDs ready.`,
      });
    } catch (err) {
      notify({
        variant: 'error',
        title: 'Import failed',
        description: err instanceof ApiError ? err.message : 'Unable to import CSV.',
      });
    } finally {
      setImportingData(false);
    }
  };

  const handlePasteImport = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pasteIdsText.trim()) return;
    setImportingData(true);
    try {
      const res = await apiRequest<{
        file: ImportedFileSummary;
        previewRows: ImportRowPreview[];
      }>('/api/files/import', {
        method: 'POST',
        body: JSON.stringify({
          filename: 'manual_ids.csv',
          content: pasteIdsText,
        }),
      });
      setLastImportReport(res);
      setPasteIdsText('');
      await loadWorkspaceData();
      notify({
        variant: 'success',
        title: 'Records validated and stored',
        description: `${res.file.validRows} valid, ${res.file.invalidRows} invalid, ${res.file.duplicateRows} duplicates.`,
      });
    } catch (err) {
      notify({
        variant: 'error',
        title: 'Validation failed',
        description: err instanceof ApiError ? err.message : 'Unable to process records.',
      });
    } finally {
      setImportingData(false);
    }
  };

  const handleRemoveInvalidFromReport = async (fileId: string) => {
    try {
      const res = await apiRequest<{
        file: ImportedFileSummary;
        previewRows: ImportRowPreview[];
      }>(`/api/files/${fileId}/remove-invalid`, { method: 'POST' });
      setLastImportReport(res);
      await loadWorkspaceData();
      notify({ variant: 'success', title: 'Invalid records removed' });
    } catch (err) {
      notify({
        variant: 'error',
        title: 'Cleanup failed',
        description: err instanceof ApiError ? err.message : 'Error cleaning records.',
      });
    }
  };

  const handleOpenFilePreview = async (file: ImportedFileSummary) => {
    setPreviewModalFile(file);
    try {
      const res = await apiRequest<{ rows: ImportRowPreview[] }>(
        `/api/files/${file.id}/preview?page=1&pageSize=100`,
      );
      setPreviewModalRows(res.rows);
    } catch {
      setPreviewModalRows([]);
    }
  };

  const handleDeleteFile = async (fileId: string) => {
    try {
      await apiRequest(`/api/files/${fileId}`, { method: 'DELETE' });
      await loadWorkspaceData();
      notify({ variant: 'info', title: 'File deleted' });
    } catch (err) {
      notify({
        variant: 'error',
        title: 'Cannot delete file',
        description: err instanceof ApiError ? err.message : 'Delete failed.',
      });
    }
  };

  const handlePlanCheckout = async (planId: string) => {
    try {
      const res = await apiRequest<{ redirectUrl?: string }>(
        '/api/subscription/checkout',
        {
          method: 'POST',
          body: JSON.stringify({ planId }),
        },
      );
      if (res.redirectUrl) {
        window.location.assign(res.redirectUrl);
      }
    } catch (err) {
      notify({
        variant: 'info',
        title: 'Payment provider not configured',
        description:
          err instanceof ApiError
            ? err.message
            : 'No payment gateway is configured on this deployment.',
      });
    }
  };

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingProfile(true);
    try {
      await apiRequest('/api/settings/profile', {
        method: 'PATCH',
        body: JSON.stringify({ name: profileName }),
      });
      setUser((prev) => (prev ? { ...prev, name: profileName } : prev));
      notify({ variant: 'success', title: 'Profile updated' });
    } catch (err) {
      notify({
        variant: 'error',
        title: 'Update failed',
        description: err instanceof ApiError ? err.message : 'Unable to save.',
      });
    } finally {
      setSavingProfile(false);
    }
  };

  const handleSubmitTicket = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmittingTicket(true);
    try {
      await apiRequest('/api/support', {
        method: 'POST',
        body: JSON.stringify({
          subject: ticketSubject,
          category: ticketCategory,
          priority: ticketPriority,
          message: ticketMessage,
        }),
      });
      setTicketSubject('');
      setTicketMessage('');
      await loadWorkspaceData();
      notify({ variant: 'success', title: 'Support request submitted' });
    } catch (err) {
      notify({
        variant: 'error',
        title: 'Submission failed',
        description: err instanceof ApiError ? err.message : 'Unable to submit.',
      });
    } finally {
      setSubmittingTicket(false);
    }
  };

  if (authLoading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#F8FAFC] dark:bg-[#09090B]">
        <Loader2 className="h-6 w-6 animate-spin text-blue-500" />
      </div>
    );
  }

  if (!user) {
    return (
      <div className="relative flex min-h-screen items-center justify-center bg-[#F8FAFC] px-6 text-zinc-900 dark:bg-[#09090B] dark:text-zinc-100">
        <div className="absolute right-6 top-6">
          <ThemeToggle />
        </div>
        <div className="w-full max-w-md rounded-2xl border border-zinc-200 bg-white p-8 text-center shadow-sm dark:border-white/[0.08] dark:bg-[#111114] dark:shadow-none">
          <h1 className="font-display text-xl font-semibold text-zinc-950 dark:text-white">
            Sign in to access your workspace
          </h1>
          <p className="mt-2 text-sm text-zinc-600 dark:text-zinc-400">
            Authenticate with your Google account to manage Telegram channels, CSV datasets, and invitation campaigns.
          </p>
          <div className="mt-6 flex flex-col items-center gap-3">
            <GoogleSignInButton configured={googleConfigured} />
            <Link
              href="/"
              className="text-xs text-zinc-500 transition-colors hover:text-zinc-950 dark:text-zinc-400 dark:hover:text-white"
            >
              Return to homepage
            </Link>
          </div>
        </div>
      </div>
    );
  }

  const activeLabel =
    USER_NAV_ITEMS.find((i) => i.id === activeNav)?.label || 'Overview';

  return (
    <DashShell
      title={brand.platformName}
      logoUrl={brand.logoUrl}
      breadcrumb={`Workspace / ${activeLabel}`}
      navItems={USER_NAV_ITEMS}
      activeNav={activeNav}
      onSelectNav={setActiveNav}
      user={user}
      onLogout={handleLogout}
      switcherHref={user.role === 'admin' ? '/dashboard' : undefined}
      switcherLabel={user.role === 'admin' ? 'Switch to Admin Console' : undefined}
    >
      {/* 1. Overview */}
      {activeNav === 'overview' && (
        <div className="space-y-6">
          <div className="flex flex-wrap items-end justify-between gap-4">
            <div>
              <h1 className="font-display text-2xl font-semibold tracking-tight text-zinc-950 dark:text-white">
                Welcome back, {user.name}
              </h1>
              <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">
                {user.email} · Account status:{' '}
                <span className="capitalize text-emerald-600 dark:text-emerald-400">{user.status}</span>
              </p>
            </div>
            <button
              type="button"
              onClick={() => setActiveNav('campaigns')}
              className="inline-flex items-center gap-2 rounded-xl bg-blue-600 px-4 py-2 text-xs font-medium text-white transition-colors hover:bg-blue-500 whitespace-nowrap"
            >
              <UserPlus className="h-3.5 w-3.5" />
              <span>New Invitation Campaign</span>
            </button>
          </div>

          {!overview ? (
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              {[1, 2, 3, 4].map((n) => (
                <div
                  key={n}
                  className="h-28 animate-pulse rounded-2xl border border-zinc-200 bg-white dark:border-white/[0.08] dark:bg-[#111114]"
                />
              ))}
            </div>
          ) : (
            <>
              {/* DB-backed Subscription Card */}
              <div className="rounded-2xl border border-zinc-200 bg-white p-6 shadow-sm dark:border-white/[0.08] dark:bg-[#111114] dark:shadow-none">
                <div className="flex flex-wrap items-start justify-between gap-6">
                  <div>
                    <p className="text-xs text-zinc-500 dark:text-zinc-400">Active Subscription</p>
                    <div className="mt-2 flex flex-wrap items-center gap-x-5 gap-y-2 text-sm text-zinc-700 dark:text-zinc-300">
                      <span>
                        Plan:{' '}
                        <strong className="font-display text-zinc-950 dark:text-white">
                          {overview.subscription?.planName ?? 'None'}
                        </strong>
                      </span>
                      <span className="hidden text-zinc-300 dark:text-zinc-600 sm:inline" aria-hidden="true">
                        ·
                      </span>
                      <span>
                        Expires:{' '}
                        <strong className="font-mono-tabular text-zinc-950 dark:text-white">
                          {formatDate(overview.subscription?.expiresAt)}
                        </strong>
                      </span>
                      <span className="hidden text-zinc-300 dark:text-zinc-600 sm:inline" aria-hidden="true">
                        ·
                      </span>
                      <span>
                        Remaining:{' '}
                        <strong className="font-mono-tabular text-emerald-600 dark:text-emerald-400">
                          {overview.subscription
                            ? `${overview.subscription.remainingDays} days`
                            : '0 days'}
                        </strong>
                      </span>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setActiveNav('subscription')}
                    className="rounded-xl border border-zinc-200 bg-zinc-50 px-3.5 py-2 text-xs font-medium text-zinc-700 hover:bg-zinc-100 dark:border-white/10 dark:bg-[#16161B] dark:text-zinc-200 dark:hover:bg-white/[0.08]"
                  >
                    View Plan & Quotas
                  </button>
                </div>

                {overview.subscription && (
                  <div className="mt-4 flex flex-wrap gap-x-4 gap-y-1 border-t border-zinc-200 pt-4 text-xs text-zinc-600 dark:border-white/[0.06] dark:text-zinc-400">
                    {overview.subscription.features.map((f) => (
                      <span key={f}>{f}</span>
                    ))}
                  </div>
                )}
              </div>

              {/* KPI Strip */}
              <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
                <div className="rounded-2xl border border-zinc-200 bg-white p-5 shadow-sm dark:border-white/[0.08] dark:bg-[#111114] dark:shadow-none">
                  <p className="text-xs text-zinc-500 dark:text-zinc-400">Total Imported IDs</p>
                  <p className="mt-2 font-mono-tabular text-2xl font-semibold text-zinc-950 dark:text-white">
                    {overview.stats.totalImportedIds.toLocaleString()}
                  </p>
                </div>
                <div className="rounded-2xl border border-zinc-200 bg-white p-5 shadow-sm dark:border-white/[0.08] dark:bg-[#111114] dark:shadow-none">
                  <p className="text-xs text-zinc-500 dark:text-zinc-400">Completed Campaigns</p>
                  <p className="mt-2 font-mono-tabular text-2xl font-semibold text-zinc-950 dark:text-white">
                    {overview.stats.completedCampaigns.toLocaleString()}
                  </p>
                </div>
                <div className="rounded-2xl border border-zinc-200 bg-white p-5 shadow-sm dark:border-white/[0.08] dark:bg-[#111114] dark:shadow-none">
                  <p className="text-xs text-zinc-500 dark:text-zinc-400">Pending Join Requests</p>
                  <p className="mt-2 font-mono-tabular text-2xl font-semibold text-blue-600 dark:text-blue-400">
                    {overview.stats.pendingJoinRequests.toLocaleString()}
                  </p>
                </div>
                <div className="rounded-2xl border border-zinc-200 bg-white p-5 shadow-sm dark:border-white/[0.08] dark:bg-[#111114] dark:shadow-none">
                  <p className="text-xs text-zinc-500 dark:text-zinc-400">Monthly ID Quota Used</p>
                  <p className="mt-2 font-mono-tabular text-2xl font-semibold text-zinc-950 dark:text-white">
                    {overview.usage.importedIdsThisMonth.toLocaleString()} /{' '}
                    {overview.subscription?.limits.maxImportedIdsPerMonth.toLocaleString() ??
                      0}
                  </p>
                </div>
              </div>

              {/* Chart + Recent Activity */}
              <div className="grid gap-6 lg:grid-cols-3">
                <div className="lg:col-span-2">
                  <ActivityChart data={overview.chartSeries} />
                </div>
                <div className="rounded-xl border border-zinc-200 bg-white p-5 shadow-sm dark:border-white/[0.08] dark:bg-[#111114] dark:shadow-none">
                  <h3 className="text-sm font-medium text-zinc-950 dark:text-zinc-100">
                    Recent Activity
                  </h3>
                  {overview.recentActivity.length === 0 ? (
                    <p className="mt-4 text-xs text-zinc-500">
                      No recorded actions yet.
                    </p>
                  ) : (
                    <ul className="mt-4 space-y-3">
                      {overview.recentActivity.map((item) => (
                        <li
                          key={item.id}
                          className="border-b border-zinc-200 pb-2.5 last:border-none dark:border-white/[0.04]"
                        >
                          <p className="text-xs font-medium text-zinc-800 dark:text-zinc-200">
                            {item.action.replace(/_/g, ' ')}
                          </p>
                          <p className="mt-0.5 font-mono-tabular text-[11px] text-zinc-500">
                            {formatDateTime(item.createdAt)}
                          </p>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>
            </>
          )}
        </div>
      )}

      {/* 2. Channel Information */}
      {activeNav === 'channel' && <ChannelInspectorSection />}

      {/* 3. Member Data Management */}
      {activeNav === 'members' && (
        <div className="space-y-6">
          <div>
            <h1 className="font-display text-2xl font-semibold tracking-tight text-zinc-950 dark:text-white">
              Member Data Management
            </h1>
            <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">
              Validate numeric Telegram IDs, remove invalid or duplicate entries, and export clean ids.csv files.
            </p>
          </div>

          <div className="grid gap-6 lg:grid-cols-2">
            <div className="rounded-2xl border border-zinc-200 bg-white p-6 shadow-sm dark:border-white/[0.08] dark:bg-[#111114] dark:shadow-none">
              <h2 className="font-display text-base font-semibold text-zinc-950 dark:text-white">
                Upload CSV File
              </h2>
              <p className="mt-1 text-xs text-zinc-600 dark:text-zinc-400">
                Accepts single-column CSV or TXT files up to 2 MB.
              </p>
              <label className="mt-5 flex cursor-pointer flex-col items-center justify-center rounded-xl border border-dashed border-zinc-300 bg-zinc-50 px-6 py-10 text-center transition-colors hover:border-blue-500/50 dark:border-white/15 dark:bg-[#09090B]">
                {importingData ? (
                  <Loader2 className="h-6 w-6 animate-spin text-blue-500 dark:text-blue-400" />
                ) : (
                  <Upload className="h-6 w-6 text-blue-500 dark:text-blue-400" />
                )}
                <span className="mt-3 text-xs font-medium text-zinc-800 dark:text-zinc-200">
                  Choose CSV file to validate and import
                </span>
                <input
                  type="file"
                  accept=".csv,.txt,text/csv,text/plain"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    e.currentTarget.value = '';
                    if (f) void handleCsvUpload(f);
                  }}
                  className="sr-only"
                />
              </label>
            </div>

            <form
              onSubmit={handlePasteImport}
              className="flex flex-col justify-between rounded-2xl border border-zinc-200 bg-white p-6 shadow-sm dark:border-white/[0.08] dark:bg-[#111114] dark:shadow-none"
            >
              <div>
                <h2 className="font-display text-base font-semibold text-zinc-950 dark:text-white">
                  Paste Numeric IDs
                </h2>
                <p className="mt-1 text-xs text-zinc-600 dark:text-zinc-400">
                  One numeric Telegram ID per line.
                </p>
                <textarea
                  rows={5}
                  value={pasteIdsText}
                  onChange={(e) => setPasteIdsText(e.target.value)}
                  placeholder={'8042749507\n3972539151\n5396815149'}
                  className="mt-4 w-full rounded-xl border border-zinc-200 bg-zinc-50 p-3 font-mono-tabular text-xs text-zinc-950 placeholder-zinc-400 focus:border-blue-500 focus:outline-none dark:border-white/10 dark:bg-[#09090B] dark:text-white dark:placeholder-zinc-600"
                />
              </div>
              <button
                type="submit"
                disabled={importingData}
                className="mt-4 inline-flex items-center justify-center gap-2 rounded-xl bg-blue-600 px-4 py-2.5 text-xs font-medium text-white hover:bg-blue-500 disabled:opacity-60"
              >
                {importingData ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <span>Validate & Import Records</span>
                )}
              </button>
            </form>
          </div>

          {lastImportReport && (
            <div className="space-y-4 rounded-2xl border border-zinc-200 bg-white p-6 shadow-sm dark:border-white/[0.08] dark:bg-[#111114] dark:shadow-none">
              <div className="flex flex-wrap items-center justify-between gap-4">
                <div>
                  <h3 className="font-display text-base font-semibold text-zinc-950 dark:text-white">
                    Import Validation Report — {lastImportReport.file.originalFilename}
                  </h3>
                  <p className="mt-0.5 text-xs text-zinc-600 dark:text-zinc-400">
                    Total: {lastImportReport.file.totalRows} · Valid:{' '}
                    {lastImportReport.file.validRows} · Invalid:{' '}
                    {lastImportReport.file.invalidRows} · Duplicates:{' '}
                    {lastImportReport.file.duplicateRows}
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  {(lastImportReport.file.invalidRows > 0 ||
                    lastImportReport.file.duplicateRows > 0) && (
                    <button
                      type="button"
                      onClick={() =>
                        void handleRemoveInvalidFromReport(lastImportReport.file.id)
                      }
                      className="inline-flex items-center gap-1.5 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3.5 py-2 text-xs font-medium text-amber-800 hover:bg-amber-500/20 dark:text-amber-200"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      <span>Remove invalid records</span>
                    </button>
                  )}
                  {lastImportReport.file.validRows > 0 ? (
                    <a
                      href={`/api/export/file/${lastImportReport.file.id}`}
                      download="ids.csv"
                      className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-emerald-500"
                    >
                      <Download className="h-3.5 w-3.5" />
                      <span>Export Clean ids.csv</span>
                    </a>
                  ) : (
                    <span
                      aria-disabled="true"
                      className="inline-flex cursor-not-allowed items-center gap-1.5 rounded-xl border border-zinc-200 bg-zinc-100 px-3.5 py-2 text-xs font-medium text-zinc-400 dark:border-white/10 dark:bg-white/[0.04] dark:text-zinc-500"
                    >
                      <Download className="h-3.5 w-3.5" />
                      <span>No Valid IDs to Export</span>
                    </span>
                  )}
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* 4. Add Members / Invitation Campaigns */}
      {activeNav === 'campaigns' && (
        <AddMembersSection
          files={files}
          onFilesUpdated={() => void loadWorkspaceData()}
        />
      )}

      {/* 5. My Files */}
      {activeNav === 'files' && (
        <div className="space-y-6">
          <div>
            <h1 className="font-display text-2xl font-semibold tracking-tight text-zinc-950 dark:text-white">
              My Files
            </h1>
            <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">
              Preview, clean, export, or remove your uploaded CSV datasets.
            </p>
          </div>

          {files.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-zinc-300 bg-white/80 p-12 text-center dark:border-white/[0.1] dark:bg-[#111114]/60">
              <FolderOpen className="mx-auto h-8 w-8 text-zinc-400 dark:text-zinc-500" />
              <p className="mt-3 text-sm font-medium text-zinc-800 dark:text-zinc-200">
                No CSV files uploaded yet
              </p>
              <button
                type="button"
                onClick={() => setActiveNav('members')}
                className="mt-4 rounded-xl bg-blue-600 px-4 py-2 text-xs font-medium text-white hover:bg-blue-500"
              >
                Import CSV Data
              </button>
            </div>
          ) : (
            <div className="overflow-x-auto rounded-2xl border border-zinc-200 bg-white shadow-sm dark:border-white/[0.08] dark:bg-[#111114] dark:shadow-none">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-zinc-200 text-zinc-500 dark:border-white/[0.08] dark:text-zinc-400">
                  <tr>
                    <th className="px-5 py-3.5 font-medium">Filename</th>
                    <th className="px-4 py-3.5 text-right font-medium">Total</th>
                    <th className="px-4 py-3.5 text-right font-medium">Valid</th>
                    <th className="px-4 py-3.5 text-right font-medium">Invalid</th>
                    <th className="px-4 py-3.5 font-medium">Uploaded</th>
                    <th className="px-5 py-3.5 text-right font-medium">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-200 dark:divide-white/[0.05]">
                  {files.map((file) => (
                    <tr key={file.id} className="hover:bg-zinc-50 dark:hover:bg-white/[0.02]">
                      <td className="px-5 py-3.5 font-medium text-zinc-900 dark:text-zinc-100">
                        {file.originalFilename}
                      </td>
                      <td className="px-4 py-3.5 text-right font-mono-tabular text-zinc-700 dark:text-zinc-300">
                        {file.totalRows}
                      </td>
                      <td className="px-4 py-3.5 text-right font-mono-tabular text-emerald-600 dark:text-emerald-400">
                        {file.validRows}
                      </td>
                      <td className="px-4 py-3.5 text-right font-mono-tabular text-rose-600 dark:text-rose-400">
                        {file.invalidRows + file.duplicateRows}
                      </td>
                      <td className="px-4 py-3.5 font-mono-tabular text-zinc-500 dark:text-zinc-400">
                        {formatDate(file.createdAt)}
                      </td>
                      <td className="px-5 py-3.5 text-right">
                        <div className="inline-flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => void handleOpenFilePreview(file)}
                            aria-label={`Preview ${file.originalFilename}`}
                            className="rounded-lg border border-zinc-200 p-1.5 text-zinc-600 hover:bg-zinc-100 dark:border-white/10 dark:text-zinc-300 dark:hover:bg-white/5"
                          >
                            <Eye className="h-3.5 w-3.5" />
                          </button>
                          {file.validRows > 0 ? (
                            <a
                              href={`/api/export/file/${file.id}`}
                              download="ids.csv"
                              aria-label={`Download ${file.originalFilename}`}
                              className="rounded-lg border border-zinc-200 p-1.5 text-emerald-600 hover:bg-emerald-500/10 dark:border-white/10 dark:text-emerald-400"
                            >
                              <Download className="h-3.5 w-3.5" />
                            </a>
                          ) : (
                            <span
                              aria-disabled="true"
                              title="No valid numeric IDs available to export"
                              className="cursor-not-allowed rounded-lg border border-zinc-200 p-1.5 text-zinc-300 dark:border-white/10 dark:text-zinc-600"
                            >
                              <Download className="h-3.5 w-3.5" />
                            </span>
                          )}
                          <button
                            type="button"
                            onClick={() => void handleDeleteFile(file.id)}
                            aria-label={`Delete ${file.originalFilename}`}
                            className="rounded-lg border border-zinc-200 p-1.5 text-rose-600 hover:bg-rose-500/10 dark:border-white/10 dark:text-rose-400"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {/* Animated Radix Preview Modal */}
          <Dialog.Root
            open={Boolean(previewModalFile)}
            onOpenChange={(open) => !open && setPreviewModalFile(null)}
          >
            <Dialog.Portal>
              <Dialog.Overlay className="fixed inset-0 z-40 bg-black/50 backdrop-blur-sm dark:bg-black/75" />
              <Dialog.Content className="fixed left-1/2 top-1/2 z-50 max-h-[80vh] w-[92vw] max-w-2xl -translate-x-1/2 -translate-y-1/2 overflow-hidden rounded-2xl border border-zinc-200 bg-white shadow-2xl dark:border-white/10 dark:bg-[#111114]">
                <div className="flex items-center justify-between border-b border-zinc-200 px-6 py-4 dark:border-white/[0.08]">
                  <Dialog.Title className="font-display text-base font-semibold text-zinc-950 dark:text-white">
                    {previewModalFile?.originalFilename}
                  </Dialog.Title>
                  <Dialog.Close asChild>
                    <button
                      type="button"
                      aria-label="Close preview"
                      className="rounded-lg p-1.5 text-zinc-500 hover:bg-zinc-100 hover:text-zinc-950 dark:text-zinc-400 dark:hover:bg-white/10 dark:hover:text-white"
                    >
                      <X className="h-4 w-4" />
                    </button>
                  </Dialog.Close>
                </div>
                <div className="max-h-[62vh] overflow-y-auto p-6">
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-zinc-200 text-zinc-500 dark:border-white/[0.08] dark:text-zinc-400">
                      <tr>
                        <th className="py-2 pr-4">Row</th>
                        <th className="py-2 pr-4">Raw Value</th>
                        <th className="py-2">Status</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-zinc-200 dark:divide-white/[0.04]">
                      {previewModalRows.map((r) => (
                        <tr key={`${r.rowNumber}-${r.rawValue}`}>
                          <td className="py-2 pr-4 font-mono-tabular text-zinc-500">
                            {r.rowNumber}
                          </td>
                          <td className="py-2 pr-4 font-mono-tabular text-zinc-800 dark:text-zinc-200">
                            {r.rawValue}
                          </td>
                          <td className="py-2">
                            {r.isValid && !r.isDuplicate ? (
                              <span className="text-emerald-600 dark:text-emerald-400">Valid</span>
                            ) : (
                              <span className="text-rose-600 dark:text-rose-400">
                                {r.validationError || 'Duplicate'}
                              </span>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </Dialog.Content>
            </Dialog.Portal>
          </Dialog.Root>
        </div>
      )}

      {/* 6. Subscription */}
      {activeNav === 'subscription' && (
        <div className="space-y-6">
          <div>
            <h1 className="font-display text-2xl font-semibold tracking-tight text-zinc-950 dark:text-white">
              Subscription & Usage
            </h1>
            <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">
              Manage your active subscription tier, monthly allowances, and plan upgrades.
            </p>
          </div>

          {overview?.subscription && (
            <div className="rounded-2xl border border-zinc-200 bg-white p-6 shadow-sm dark:border-white/[0.08] dark:bg-[#111114] dark:shadow-none">
              <div className="grid gap-4 sm:grid-cols-4">
                <div>
                  <p className="text-xs text-zinc-500">Current Plan</p>
                  <p className="mt-1 font-display text-lg font-semibold text-zinc-950 dark:text-white">
                    {overview.subscription.planName}
                  </p>
                </div>
                <div>
                  <p className="text-xs text-zinc-500">Status</p>
                  <p className="mt-1 text-sm font-medium capitalize text-emerald-600 dark:text-emerald-400">
                    {overview.subscription.status}
                  </p>
                </div>
                <div>
                  <p className="text-xs text-zinc-500">Expires</p>
                  <p className="mt-1 font-mono-tabular text-sm text-zinc-950 dark:text-white">
                    {formatDate(overview.subscription.expiresAt)}
                  </p>
                </div>
                <div>
                  <p className="text-xs text-zinc-500">Remaining</p>
                  <p className="mt-1 font-mono-tabular text-sm text-zinc-950 dark:text-white">
                    {overview.subscription.remainingDays} days
                  </p>
                </div>
              </div>
            </div>
          )}

          <div className="grid gap-5 md:grid-cols-2 lg:grid-cols-4">
            {plans.map((p) => {
              const isCurrent = overview?.subscription?.planId === p.id;
              return (
                <div
                  key={p.id}
                  className={`flex flex-col justify-between rounded-2xl border p-5 ${
                    isCurrent
                      ? 'border-blue-500/40 bg-blue-50/60 shadow-sm dark:bg-[#12141B] dark:shadow-none'
                      : 'border-zinc-200 bg-white shadow-sm dark:border-white/[0.08] dark:bg-[#111114] dark:shadow-none'
                  }`}
                >
                  <div>
                    <div className="flex items-baseline justify-between">
                      <h3 className="font-display text-base font-semibold text-zinc-950 dark:text-white">
                        {p.name}
                      </h3>
                      <span className="font-mono-tabular text-lg font-semibold text-zinc-950 dark:text-white">
                        {formatCurrency(p.priceMonthlyCents, p.currency)}
                      </span>
                    </div>
                    <p className="mt-1.5 text-xs text-zinc-600 dark:text-zinc-400">{p.tagline}</p>
                    <dl className="mt-4 space-y-1.5 border-t border-zinc-200 pt-3 text-xs dark:border-white/[0.06]">
                      <div className="flex justify-between">
                        <dt className="text-zinc-500">Monthly IDs</dt>
                        <dd className="font-mono-tabular text-zinc-800 dark:text-zinc-200">
                          {p.maxImportedIdsPerMonth.toLocaleString()}
                        </dd>
                      </div>
                      <div className="flex justify-between">
                        <dt className="text-zinc-500">Campaigns / mo</dt>
                        <dd className="font-mono-tabular text-zinc-800 dark:text-zinc-200">
                          {p.maxCampaignsPerMonth.toLocaleString()}
                        </dd>
                      </div>
                      <div className="flex justify-between">
                        <dt className="text-zinc-500">Max Size</dt>
                        <dd className="font-mono-tabular text-zinc-800 dark:text-zinc-200">
                          {p.maxCampaignSize.toLocaleString()}
                        </dd>
                      </div>
                    </dl>
                  </div>

                  <button
                    type="button"
                    disabled={isCurrent}
                    onClick={() => void handlePlanCheckout(p.id)}
                    className="mt-5 w-full rounded-xl border border-zinc-200 bg-zinc-50 px-4 py-2 text-xs font-medium text-zinc-900 transition-colors hover:bg-zinc-100 disabled:opacity-50 dark:border-white/10 dark:bg-white/[0.05] dark:text-white dark:hover:bg-white/[0.1]"
                  >
                    {isCurrent
                      ? 'Current Plan'
                      : paymentGatewayConfigured
                        ? 'Select Plan'
                        : 'Request Upgrade'}
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* 7. Activity History */}
      {activeNav === 'activity' && (
        <div className="space-y-6">
          <div>
            <h1 className="font-display text-2xl font-semibold tracking-tight text-zinc-950 dark:text-white">
              Activity History
            </h1>
            <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">
              Account actions and recent channel activity.
            </p>
          </div>

          <div className="grid gap-6 lg:grid-cols-2">
            <div className="rounded-2xl border border-zinc-200 bg-white p-5 shadow-sm dark:border-white/[0.08] dark:bg-[#111114] dark:shadow-none">
              <h2 className="font-display text-sm font-semibold text-zinc-950 dark:text-white">
                Workspace Audit Events
              </h2>
              <div className="mt-4 space-y-2.5">
                {activityData.auditLogs.length === 0 ? (
                  <p className="text-xs text-zinc-500">No events recorded.</p>
                ) : (
                  activityData.auditLogs.map((log) => (
                    <div
                      key={log.id}
                      className="flex items-center justify-between border-b border-zinc-200 pb-2 text-xs dark:border-white/[0.05]"
                    >
                      <span className="text-zinc-800 dark:text-zinc-200">
                        {log.action.replace(/_/g, ' ')}
                      </span>
                      <span className="font-mono-tabular text-zinc-500">
                        {formatDateTime(log.createdAt)}
                      </span>
                    </div>
                  ))
                )}
              </div>
            </div>

            <div className="rounded-2xl border border-zinc-200 bg-white p-5 shadow-sm dark:border-white/[0.08] dark:bg-[#111114] dark:shadow-none">
              <h2 className="font-display text-sm font-semibold text-zinc-950 dark:text-white">
                Channel Activity Logs
              </h2>
              <div className="mt-4 space-y-2.5">
                {activityData.telegramApiLogs.length === 0 ? (
                  <p className="text-xs text-zinc-500">No channel activity recorded yet.</p>
                ) : (
                  activityData.telegramApiLogs.map((log) => (
                    <div
                      key={log.id}
                      className="flex items-center justify-between border-b border-zinc-200 pb-2 text-xs dark:border-white/[0.05]"
                    >
                      <div>
                        <span className="font-mono-tabular text-zinc-900 dark:text-zinc-100">
                          {log.method}
                        </span>
                        {log.chatRef && (
                          <span className="ml-2 text-zinc-500 dark:text-zinc-400">{log.chatRef}</span>
                        )}
                      </div>
                      <span
                        className={
                          log.ok
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : 'text-rose-600 dark:text-rose-400'
                        }
                      >
                        {log.ok ? `OK (${log.durationMs}ms)` : log.errorDescription || 'Failed'}
                      </span>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* 8. Settings */}
      {activeNav === 'settings' && (
        <div className="space-y-6">
          <div>
            <h1 className="font-display text-2xl font-semibold tracking-tight text-zinc-950 dark:text-white">
              Account Settings
            </h1>
            <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">
              Manage your display profile and connected Telegram account.
            </p>
          </div>

          <form
            onSubmit={handleSaveProfile}
            className="max-w-2xl space-y-4 rounded-2xl border border-zinc-200 bg-white p-6 shadow-sm dark:border-white/[0.08] dark:bg-[#111114] dark:shadow-none"
          >
            <div>
              <label
                htmlFor="profile-name"
                className="block text-xs font-medium text-zinc-700 dark:text-zinc-300"
              >
                Display Name
              </label>
              <input
                id="profile-name"
                type="text"
                required
                value={profileName}
                onChange={(e) => setProfileName(e.target.value)}
                className="mt-1.5 w-full rounded-xl border border-zinc-200 bg-zinc-50 px-3.5 py-2.5 text-sm text-zinc-950 focus:border-blue-500 focus:outline-none dark:border-white/10 dark:bg-[#09090B] dark:text-white"
              />
            </div>
            <div>
              <p className="text-xs text-zinc-500">
                Email: <span className="text-zinc-700 dark:text-zinc-300">{user.email}</span>
              </p>
            </div>
            <button
              type="submit"
              disabled={savingProfile}
              className="rounded-xl bg-blue-600 px-4 py-2 text-xs font-medium text-white hover:bg-blue-500 disabled:opacity-60"
            >
              {savingProfile ? 'Saving...' : 'Save Profile'}
            </button>
          </form>

          <div className="max-w-2xl">
            <MtprotoAccountSection />
          </div>
        </div>
      )}

      {/* 9. Support */}
      {activeNav === 'support' && (
        <div className="space-y-6">
          <div>
            <h1 className="font-display text-2xl font-semibold tracking-tight text-zinc-950 dark:text-white">
              Support
            </h1>
            <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">
              Submit a ticket to platform operators and review responses.
            </p>
          </div>

          <div className="grid gap-6 lg:grid-cols-12">
            <form
              onSubmit={handleSubmitTicket}
              className="space-y-4 rounded-2xl border border-zinc-200 bg-white p-6 shadow-sm dark:border-white/[0.08] dark:bg-[#111114] dark:shadow-none lg:col-span-5"
            >
              <h2 className="font-display text-base font-semibold text-zinc-950 dark:text-white">
                Open Support Request
              </h2>
              <div>
                <label
                  htmlFor="tkt-subject"
                  className="block text-xs font-medium text-zinc-700 dark:text-zinc-300"
                >
                  Subject
                </label>
                <input
                  id="tkt-subject"
                  type="text"
                  required
                  value={ticketSubject}
                  onChange={(e) => setTicketSubject(e.target.value)}
                  className="mt-1.5 w-full rounded-xl border border-zinc-200 bg-zinc-50 px-3 py-2 text-sm text-zinc-950 focus:border-blue-500 focus:outline-none dark:border-white/10 dark:bg-[#09090B] dark:text-white"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label
                    htmlFor="tkt-cat"
                    className="block text-xs font-medium text-zinc-700 dark:text-zinc-300"
                  >
                    Category
                  </label>
                  <select
                    id="tkt-cat"
                    value={ticketCategory}
                    onChange={(e) =>
                      setTicketCategory(
                        e.target.value as 'general' | 'telegram' | 'billing' | 'security',
                      )
                    }
                    className="mt-1.5 w-full rounded-xl border border-zinc-200 bg-zinc-50 px-3 py-2 text-xs text-zinc-950 dark:border-white/10 dark:bg-[#09090B] dark:text-white"
                  >
                    <option value="general">General</option>
                    <option value="telegram">Telegram Channels</option>
                    <option value="billing">Subscription / Billing</option>
                    <option value="security">Account Access</option>
                  </select>
                </div>
                <div>
                  <label
                    htmlFor="tkt-prio"
                    className="block text-xs font-medium text-zinc-700 dark:text-zinc-300"
                  >
                    Priority
                  </label>
                  <select
                    id="tkt-prio"
                    value={ticketPriority}
                    onChange={(e) =>
                      setTicketPriority(
                        e.target.value as 'low' | 'normal' | 'high',
                      )
                    }
                    className="mt-1.5 w-full rounded-xl border border-zinc-200 bg-zinc-50 px-3 py-2 text-xs text-zinc-950 dark:border-white/10 dark:bg-[#09090B] dark:text-white"
                  >
                    <option value="low">Low</option>
                    <option value="normal">Normal</option>
                    <option value="high">High</option>
                  </select>
                </div>
              </div>
              <div>
                <label
                  htmlFor="tkt-msg"
                  className="block text-xs font-medium text-zinc-700 dark:text-zinc-300"
                >
                  Details
                </label>
                <textarea
                  id="tkt-msg"
                  rows={4}
                  required
                  value={ticketMessage}
                  onChange={(e) => setTicketMessage(e.target.value)}
                  className="mt-1.5 w-full rounded-xl border border-zinc-200 bg-zinc-50 px-3 py-2 text-sm text-zinc-950 focus:border-blue-500 focus:outline-none dark:border-white/10 dark:bg-[#09090B] dark:text-white"
                />
              </div>
              <button
                type="submit"
                disabled={submittingTicket}
                className="w-full rounded-xl bg-blue-600 px-4 py-2.5 text-xs font-medium text-white hover:bg-blue-500 disabled:opacity-60"
              >
                {submittingTicket ? 'Submitting...' : 'Submit Ticket'}
              </button>
            </form>

            <div className="rounded-2xl border border-zinc-200 bg-white p-6 shadow-sm dark:border-white/[0.08] dark:bg-[#111114] dark:shadow-none lg:col-span-7">
              <h2 className="font-display text-base font-semibold text-zinc-950 dark:text-white">
                Your Tickets
              </h2>
              {tickets.length === 0 ? (
                <p className="mt-4 text-xs text-zinc-500">
                  No support tickets opened yet.
                </p>
              ) : (
                <div className="mt-4 space-y-3">
                  {tickets.map((t) => (
                    <div
                      key={t.id}
                      className="rounded-xl border border-zinc-200 bg-zinc-50 p-4 dark:border-white/[0.06] dark:bg-[#09090B]"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <p className="text-sm font-medium text-zinc-950 dark:text-white">
                          {t.subject}
                        </p>
                        <span className="text-xs capitalize text-blue-600 dark:text-blue-400">
                          {t.status.replace('_', ' ')}
                        </span>
                      </div>
                      <p className="mt-1.5 text-xs text-zinc-600 dark:text-zinc-400">{t.message}</p>
                      {t.adminReply && (
                        <div className="mt-3 border-t border-zinc-200 pt-2.5 text-xs text-emerald-700 dark:border-white/[0.06] dark:text-emerald-300">
                          Administrator Reply: {t.adminReply}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </DashShell>
  );
}
