'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import * as Dialog from '@radix-ui/react-dialog';
import * as Switch from '@radix-ui/react-switch';
import {
  Activity,
  Ban,
  CheckCircle2,
  CreditCard,
  HelpCircle,
  LayoutDashboard,
  Loader2,
  Plus,
  Search,
  Settings,
  ShieldAlert,
  Trash2,
  Unlock,
  Upload,
  Users,
  X,
} from 'lucide-react';
import { useToast } from '@/components/providers/ToastProvider';
import { DashShell, type NavItem } from '@/components/dash/DashShell';
import { BrandMark } from '@/components/ui/BrandMark';
import { ThemeToggle } from '@/components/ui/ThemeToggle';
import type { AuthUser, SubscriptionSummary } from '@/components/dash/types';
import { ApiError, apiRequest, formatCurrency, formatDate, formatDateTime } from '@/lib/api';

const ADMIN_NAV_ITEMS: NavItem[] = [
  { id: 'overview', label: 'Overview', icon: LayoutDashboard },
  { id: 'users', label: 'Users', icon: Users },
  { id: 'plans', label: 'Subscriptions & Plans', icon: CreditCard },
  { id: 'campaigns', label: 'Campaigns', icon: Activity },
  { id: 'security', label: 'Security & IP Blocks', icon: ShieldAlert },
  { id: 'settings', label: 'Platform Settings', icon: Settings },
  { id: 'support', label: 'Support Queue', icon: HelpCircle },
];

interface AdminOverviewData {
  metrics: {
    totalUsers: number;
    activeUsers: number;
    suspendedUsers: number;
    totalSubscriptions: number;
    activeSubscriptions: number;
    expiredSubscriptions: number;
    totalCampaigns: number;
    totalRevenueCents: number;
    activeBlockedIps: number;
  };
  recentRegistrations: Array<{
    id: string;
    email: string;
    name: string;
    role: string;
    status: string;
    createdAt: number;
  }>;
  recentSecurityEvents: Array<{
    id: string;
    eventType: string;
    severity: string;
    ipAddress: string | null;
    createdAt: number;
  }>;
}

interface AdminUserRow {
  id: string;
  email: string;
  name: string;
  role: string;
  status: 'active' | 'suspended';
  createdAt: number;
  lastLoginAt: number | null;
  subscription: SubscriptionSummary | null;
}

interface AdminPlanRow {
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
  isActive: boolean;
  sortOrder: number;
}

interface SecurityData {
  blockedIps: Array<{
    id: string;
    ipAddress: string;
    reason: string;
    failedAttempts: number;
    isActive: boolean;
    blockedAt: number;
    unblockedAt: number | null;
  }>;
  loginAttempts: Array<{
    id: string;
    email: string;
    ipAddress: string;
    attemptType: string;
    success: boolean;
    failureReason: string | null;
    createdAt: number;
  }>;
  securityEvents: Array<{
    id: string;
    eventType: string;
    severity: string;
    ipAddress: string | null;
    detailsJson: string | null;
    createdAt: number;
  }>;
  auditLogs: Array<{
    id: string;
    actorUserId: string | null;
    action: string;
    resourceType: string;
    ipAddress: string | null;
    createdAt: number;
  }>;
}

export function AdminDashboardApp() {
  const { notify } = useToast();
  const [authLoading, setAuthLoading] = useState(true);
  const [user, setUser] = useState<AuthUser | null>(null);
  const [activeNav, setActiveNav] = useState('overview');

  const [overview, setOverview] = useState<AdminOverviewData | null>(null);
  const [userSearch, setUserSearch] = useState('');
  const [usersList, setUsersList] = useState<AdminUserRow[]>([]);
  const [plans, setPlans] = useState<AdminPlanRow[]>([]);
  const [campaigns, setCampaigns] = useState<
    Array<{
      id: string;
      name: string;
      userEmail: string;
      communityUsername: string;
      status: string;
      invitationsGenerated: number;
      joinRequestsReceived: number;
      failedOperations: number;
      createdAt: number;
    }>
  >([]);
  const [security, setSecurity] = useState<SecurityData | null>(null);
  const [mtprotoAccounts, setMtprotoAccounts] = useState<
    Array<{
      id: string;
      userId: string;
      userEmail: string;
      userName: string;
      accountStatus: string;
      telegramUsername: string | null;
      telegramFirstName: string | null;
      lastConnectedAt: number | null;
      createdAt: number;
    }>
  >([]);
  const [integrations, setIntegrations] = useState<Record<string, boolean>>({});
  const [tickets, setTickets] = useState<
    Array<{
      id: string;
      userEmail: string;
      subject: string;
      category: string;
      priority: string;
      message: string;
      status: string;
      adminReply: string | null;
      createdAt: number;
    }>
  >([]);

  // Subscription assignment modal
  const [managingUser, setManagingUser] = useState<AdminUserRow | null>(null);
  const [assignPlanId, setAssignPlanId] = useState('plan_professional');
  const [assignStatus, setAssignStatus] = useState<'active' | 'expired' | 'suspended' | 'canceled'>('active');
  const [assignExtendDays, setAssignExtendDays] = useState(30);
  const [customMaxIds, setCustomMaxIds] = useState('');

  // Plan editor modal
  const [editingPlan, setEditingPlan] = useState<Partial<AdminPlanRow> | null>(null);

  // Platform Settings state
  const [settingsForm, setSettingsForm] = useState({
    platformName: 'TeleBridge',
    logoUrl: '',
    faviconUrl: '',
    heroHeadline: '',
    heroSubheadline: '',
    maintenanceMode: false,
    allowRegistrations: true,
    telegramBotToken: '',
    telegramWebhookSecret: '',
    smtpHost: '',
    smtpPort: 587,
    smtpUser: '',
    smtpPass: '',
    smtpFrom: '',
  });
  const [savingSettings, setSavingSettings] = useState(false);
  const [uploadingLogo, setUploadingLogo] = useState(false);
  const [brand, setBrand] = useState<{ platformName: string; logoUrl: string }>({
    platformName: 'TeleBridge',
    logoUrl: '',
  });

  const loadAdminData = useCallback(async (searchQuery = '') => {
    try {
      const [ov, us, pl, cm, sec, st, tk, mtp] = await Promise.all([
        apiRequest<AdminOverviewData>('/api/admin/overview'),
        apiRequest<{ users: AdminUserRow[] }>(
          `/api/admin/users?q=${encodeURIComponent(searchQuery)}`,
        ),
        apiRequest<{ plans: AdminPlanRow[] }>('/api/admin/plans'),
        apiRequest<{
          campaigns: Array<{
            id: string;
            name: string;
            userEmail: string;
            communityUsername: string;
            status: string;
            invitationsGenerated: number;
            joinRequestsReceived: number;
            failedOperations: number;
            createdAt: number;
          }>;
        }>('/api/admin/campaigns'),
        apiRequest<SecurityData>('/api/admin/security'),
        apiRequest<{
          settings: {
            platformName: string;
            logoUrl: string;
            faviconUrl: string;
            heroHeadline: string;
            heroSubheadline: string;
            maintenanceMode: boolean;
            allowRegistrations: boolean;
            smtpHost: string;
            smtpPort: number;
            smtpUser: string;
            smtpFrom: string;
          };
        }>('/api/admin/settings'),
        apiRequest<{
          tickets: Array<{
            id: string;
            userEmail: string;
            subject: string;
            category: string;
            priority: string;
            message: string;
            status: string;
            adminReply: string | null;
            createdAt: number;
          }>;
        }>('/api/admin/support'),
        apiRequest<{
          accounts: Array<{
            id: string;
            userId: string;
            userEmail: string;
            userName: string;
            accountStatus: string;
            telegramUsername: string | null;
            telegramFirstName: string | null;
            lastConnectedAt: number | null;
            createdAt: number;
          }>;
        }>('/api/admin/mtproto/accounts'),
      ]);

      setOverview(ov);
      setUsersList(us.users);
      setPlans(pl.plans);
      setCampaigns(cm.campaigns);
      setSecurity(sec);
      setTickets(tk.tickets);
      setMtprotoAccounts(mtp.accounts);
      setSettingsForm((prev) => ({
        ...prev,
        ...st.settings,
      }));
      setBrand({
        platformName: st.settings.platformName || 'TeleBridge',
        logoUrl: st.settings.logoUrl || '',
      });
    } catch {
      // ignore if unauthorized
    }
  }, []);

  useEffect(() => {
    apiRequest<{
      authenticated: boolean;
      user: AuthUser | null;
      brand?: { platformName: string; logoUrl: string };
      integrations?: Record<string, boolean>;
    }>('/api/auth/me')
      .then((res) => {
        setIntegrations(res.integrations || {});
        if (res.brand) {
          setBrand({
            platformName: res.brand.platformName || 'TeleBridge',
            logoUrl: res.brand.logoUrl || '',
          });
        }
        if (res.authenticated && res.user) {
          setUser(res.user);
          if (res.user.role === 'admin') {
            void loadAdminData();
          }
        }
      })
      .finally(() => setAuthLoading(false));
  }, [loadAdminData]);

  const handleLogout = async () => {
    await apiRequest('/api/auth/logout', { method: 'POST' });
    window.location.assign('/');
  };

  const handleToggleUserStatus = async (u: AdminUserRow) => {
    const nextStatus = u.status === 'active' ? 'suspended' : 'active';
    try {
      await apiRequest(`/api/admin/users/${u.id}/status`, {
        method: 'PATCH',
        body: JSON.stringify({ status: nextStatus }),
      });
      await loadAdminData(userSearch);
      notify({
        variant: 'info',
        title: `User ${nextStatus === 'suspended' ? 'suspended' : 'reactivated'}`,
      });
    } catch (err) {
      notify({
        variant: 'error',
        title: 'Status change failed',
        description: err instanceof ApiError ? err.message : 'Unable to update user.',
      });
    }
  };

  const handleAssignSubscription = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!managingUser) return;
    try {
      await apiRequest(`/api/admin/users/${managingUser.id}/subscription`, {
        method: 'POST',
        body: JSON.stringify({
          planId: assignPlanId,
          status: assignStatus,
          paymentStatus: 'manual',
          extendDays: assignExtendDays,
          customLimits: customMaxIds
            ? { maxImportedIdsPerMonth: Number(customMaxIds) }
            : undefined,
        }),
      });
      setManagingUser(null);
      await loadAdminData(userSearch);
      notify({ variant: 'success', title: 'User subscription updated' });
    } catch (err) {
      notify({
        variant: 'error',
        title: 'Update failed',
        description: err instanceof ApiError ? err.message : 'Unable to update subscription.',
      });
    }
  };

  const handleSavePlan = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingPlan) return;
    try {
      if (editingPlan.id) {
        await apiRequest(`/api/admin/plans/${editingPlan.id}`, {
          method: 'PATCH',
          body: JSON.stringify(editingPlan),
        });
      } else {
        await apiRequest('/api/admin/plans', {
          method: 'POST',
          body: JSON.stringify(editingPlan),
        });
      }
      setEditingPlan(null);
      await loadAdminData(userSearch);
      notify({ variant: 'success', title: 'Subscription plan saved' });
    } catch (err) {
      notify({
        variant: 'error',
        title: 'Save failed',
        description: err instanceof ApiError ? err.message : 'Unable to save plan.',
      });
    }
  };

  const handleDeletePlan = async (planId: string) => {
    try {
      await apiRequest(`/api/admin/plans/${planId}`, { method: 'DELETE' });
      await loadAdminData(userSearch);
      notify({ variant: 'info', title: 'Plan deleted' });
    } catch (err) {
      notify({
        variant: 'error',
        title: 'Cannot delete plan',
        description: err instanceof ApiError ? err.message : 'Delete failed.',
      });
    }
  };

  const handleUnblockIp = async (blockId: string) => {
    try {
      await apiRequest(`/api/admin/security/unblock/${blockId}`, {
        method: 'POST',
      });
      await loadAdminData(userSearch);
      notify({ variant: 'success', title: 'IP address unblocked' });
    } catch (err) {
      notify({
        variant: 'error',
        title: 'Unblock failed',
        description: err instanceof ApiError ? err.message : 'Unable to unblock IP.',
      });
    }
  };

  const handleSavePlatformSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingSettings(true);
    try {
      await apiRequest('/api/admin/settings', {
        method: 'PATCH',
        body: JSON.stringify(settingsForm),
      });
      setBrand({
        platformName: settingsForm.platformName || 'TeleBridge',
        logoUrl: settingsForm.logoUrl || '',
      });
      notify({ variant: 'success', title: 'Platform settings saved' });
    } catch (err) {
      notify({
        variant: 'error',
        title: 'Save failed',
        description: err instanceof ApiError ? err.message : 'Unable to save settings.',
      });
    } finally {
      setSavingSettings(false);
    }
  };

  const handleUploadSiteLogo = async (file: File) => {
    setUploadingLogo(true);
    try {
      const formData = new FormData();
      formData.append('logo', file);
      const res = await apiRequest<{ ok: boolean; logoUrl: string }>(
        '/api/admin/settings/logo',
        {
          method: 'POST',
          body: formData,
        },
      );
      setSettingsForm((prev) => ({ ...prev, logoUrl: res.logoUrl }));
      setBrand((prev) => ({ ...prev, logoUrl: res.logoUrl }));
      notify({
        variant: 'success',
        title: 'Site logo updated',
        description: 'The new combined logo is live across the platform.',
      });
    } catch (err) {
      notify({
        variant: 'error',
        title: 'Logo upload failed',
        description:
          err instanceof ApiError ? err.message : 'Unable to upload logo image.',
      });
    } finally {
      setUploadingLogo(false);
    }
  };

  const handleResetSiteLogo = async () => {
    const nextForm = { ...settingsForm, logoUrl: '' };
    setSettingsForm(nextForm);
    setBrand((prev) => ({ ...prev, logoUrl: '' }));
    try {
      await apiRequest('/api/admin/settings', {
        method: 'PATCH',
        body: JSON.stringify(nextForm),
      });
      notify({ variant: 'info', title: 'Restored default combined logo' });
    } catch {
      notify({
        variant: 'info',
        title: 'Logo cleared',
        description: 'Click Save Platform Settings to apply changes.',
      });
    }
  };

  const handleTestTelegramBot = async () => {
    try {
      const res = await apiRequest<{
        ok: boolean;
        bot: { username: string; first_name: string };
      }>('/api/admin/telegram/test', { method: 'POST' });
      notify({
        variant: 'success',
        title: 'Telegram Bot verified',
        description: `Connected as @${res.bot.username}`,
      });
    } catch (err) {
      notify({
        variant: 'error',
        title: 'Bot connection failed',
        description: err instanceof ApiError ? err.message : 'Unable to connect to Telegram.',
      });
    }
  };

  const handleRevokeMtprotoAccount = async (accountId: string) => {
    try {
      await apiRequest(`/api/admin/mtproto/accounts/${accountId}/revoke`, {
        method: 'POST',
      });
      await loadAdminData(userSearch);
      notify({
        variant: 'info',
        title: 'MTProto session revoked',
      });
    } catch (err) {
      notify({
        variant: 'error',
        title: 'Revocation failed',
        description: err instanceof ApiError ? err.message : 'Unable to revoke MTProto session.',
      });
    }
  };

  const handleTicketReply = async (
    ticketId: string,
    status: 'in_progress' | 'resolved',
    reply: string,
  ) => {
    try {
      await apiRequest(`/api/admin/support/${ticketId}`, {
        method: 'PATCH',
        body: JSON.stringify({ status, adminReply: reply }),
      });
      await loadAdminData(userSearch);
      notify({ variant: 'success', title: 'Support ticket updated' });
    } catch (err) {
      notify({
        variant: 'error',
        title: 'Reply failed',
        description: err instanceof ApiError ? err.message : 'Unable to reply.',
      });
    }
  };

  if (authLoading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#F8FAFC] dark:bg-[#09090B]">
        <Loader2 className="h-6 w-6 animate-spin text-blue-500" />
      </div>
    );
  }

  if (!user || user.role !== 'admin') {
    return (
      <div className="relative flex min-h-screen items-center justify-center bg-[#F8FAFC] px-6 text-zinc-900 dark:bg-[#09090B] dark:text-zinc-100">
        <div className="absolute right-6 top-6">
          <ThemeToggle />
        </div>
        <div className="w-full max-w-md rounded-2xl border border-zinc-200 bg-white p-8 text-center shadow-sm dark:border-white/[0.08] dark:bg-[#111114] dark:shadow-none">
          <h1 className="font-display text-lg font-semibold text-zinc-950 dark:text-white">
            Administrator Access Required
          </h1>
          <p className="mt-2 text-sm text-zinc-600 dark:text-zinc-400">
            This management console is restricted to verified platform administrators.
          </p>
          <div className="mt-6 flex justify-center gap-4 text-xs">
            <Link
              href="/login-admin"
              className="rounded-xl bg-blue-600 px-4 py-2 font-medium text-white hover:bg-blue-500"
            >
              Verify Admin Session
            </Link>
            <Link
              href="/"
              className="rounded-xl border border-zinc-200 px-4 py-2 font-medium text-zinc-700 hover:text-zinc-950 dark:border-white/10 dark:text-zinc-300 dark:hover:text-white"
            >
              Return Home
            </Link>
          </div>
        </div>
      </div>
    );
  }

  const activeLabel =
    ADMIN_NAV_ITEMS.find((i) => i.id === activeNav)?.label || 'Overview';

  return (
    <DashShell
      title={brand.platformName}
      logoUrl={brand.logoUrl}
      breadcrumb={`Administration / ${activeLabel}`}
      navItems={ADMIN_NAV_ITEMS}
      activeNav={activeNav}
      onSelectNav={setActiveNav}
      user={user}
      onLogout={handleLogout}
      switcherHref="/dash"
      switcherLabel="Switch to User Workspace"
    >
      {/* 1. Overview */}
      {activeNav === 'overview' && overview && (
        <div className="space-y-6">
          <h1 className="font-display text-2xl font-semibold tracking-tight text-zinc-950 dark:text-white">
            Platform Operations Overview
          </h1>

          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <div className="rounded-2xl border border-zinc-200 bg-white p-5 shadow-sm dark:border-white/[0.08] dark:bg-[#111114] dark:shadow-none">
              <p className="text-xs text-zinc-500 dark:text-zinc-400">Registered Users</p>
              <p className="mt-2 font-mono-tabular text-2xl font-semibold text-zinc-950 dark:text-white">
                {overview.metrics.totalUsers}
              </p>
              <p className="mt-1 text-xs text-zinc-500">
                {overview.metrics.activeUsers} active · {overview.metrics.suspendedUsers} suspended
              </p>
            </div>
            <div className="rounded-2xl border border-zinc-200 bg-white p-5 shadow-sm dark:border-white/[0.08] dark:bg-[#111114] dark:shadow-none">
              <p className="text-xs text-zinc-500 dark:text-zinc-400">Subscriptions</p>
              <p className="mt-2 font-mono-tabular text-2xl font-semibold text-zinc-950 dark:text-white">
                {overview.metrics.activeSubscriptions}
              </p>
              <p className="mt-1 text-xs text-zinc-500">
                {overview.metrics.totalSubscriptions} total · {overview.metrics.expiredSubscriptions} expired
              </p>
            </div>
            <div className="rounded-2xl border border-zinc-200 bg-white p-5 shadow-sm dark:border-white/[0.08] dark:bg-[#111114] dark:shadow-none">
              <p className="text-xs text-zinc-500 dark:text-zinc-400">Invitation Campaigns</p>
              <p className="mt-2 font-mono-tabular text-2xl font-semibold text-zinc-950 dark:text-white">
                {overview.metrics.totalCampaigns}
              </p>
              <p className="mt-1 text-xs text-zinc-500">
                Revenue: {formatCurrency(overview.metrics.totalRevenueCents)}
              </p>
            </div>
            <div className="rounded-2xl border border-zinc-200 bg-white p-5 shadow-sm dark:border-white/[0.08] dark:bg-[#111114] dark:shadow-none">
              <p className="text-xs text-zinc-500 dark:text-zinc-400">Blocked IP Addresses</p>
              <p className="mt-2 font-mono-tabular text-2xl font-semibold text-rose-600 dark:text-rose-400">
                {overview.metrics.activeBlockedIps}
              </p>
              <p className="mt-1 text-xs text-zinc-500">
                Persistent manual-unblock gate
              </p>
            </div>
          </div>

          <div className="grid gap-6 lg:grid-cols-2">
            <div className="rounded-2xl border border-zinc-200 bg-white p-5 shadow-sm dark:border-white/[0.08] dark:bg-[#111114] dark:shadow-none">
              <h2 className="font-display text-sm font-semibold text-zinc-950 dark:text-white">
                Recent Registrations
              </h2>
              <div className="mt-4 space-y-2.5">
                {overview.recentRegistrations.length === 0 ? (
                  <p className="text-xs text-zinc-500">
                    No registrations recorded yet.
                  </p>
                ) : (
                  overview.recentRegistrations.map((u) => (
                    <div
                      key={u.id}
                      className="flex items-center justify-between border-b border-zinc-200 pb-2 text-xs dark:border-white/[0.05]"
                    >
                      <div>
                        <p className="font-medium text-zinc-900 dark:text-zinc-100">{u.name}</p>
                        <p className="text-zinc-500">{u.email}</p>
                      </div>
                      <span className="font-mono-tabular text-zinc-500 dark:text-zinc-400">
                        {formatDate(u.createdAt)}
                      </span>
                    </div>
                  ))
                )}
              </div>
            </div>

            <div className="rounded-2xl border border-zinc-200 bg-white p-5 shadow-sm dark:border-white/[0.08] dark:bg-[#111114] dark:shadow-none">
              <h2 className="font-display text-sm font-semibold text-zinc-950 dark:text-white">
                Recent Security Events
              </h2>
              <div className="mt-4 space-y-2.5">
                {overview.recentSecurityEvents.length === 0 ? (
                  <p className="text-xs text-zinc-500">
                    No security events recorded yet.
                  </p>
                ) : (
                  overview.recentSecurityEvents.map((ev) => (
                    <div
                      key={ev.id}
                      className="flex items-center justify-between border-b border-zinc-200 pb-2 text-xs dark:border-white/[0.05]"
                    >
                      <div>
                        <p className="font-medium text-zinc-900 dark:text-zinc-100">
                          {ev.eventType.replace(/_/g, ' ')}
                        </p>
                        <p className="font-mono-tabular text-zinc-500">
                          {ev.ipAddress || '—'} · {ev.severity}
                        </p>
                      </div>
                      <span className="font-mono-tabular text-zinc-500 dark:text-zinc-400">
                        {formatDateTime(ev.createdAt)}
                      </span>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* 2. User Management */}
      {activeNav === 'users' && (
        <div className="space-y-6">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <h1 className="font-display text-2xl font-semibold tracking-tight text-zinc-950 dark:text-white">
              User Management
            </h1>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void loadAdminData(userSearch);
              }}
              className="flex items-center gap-2"
            >
              <div className="relative">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-400 dark:text-zinc-500" />
                <input
                  type="text"
                  value={userSearch}
                  onChange={(e) => setUserSearch(e.target.value)}
                  placeholder="Search email or name..."
                  className="rounded-xl border border-zinc-200 bg-white py-2 pl-8 pr-3 text-xs text-zinc-950 placeholder-zinc-400 focus:border-blue-500 focus:outline-none dark:border-white/10 dark:bg-[#111114] dark:text-white dark:placeholder-zinc-500"
                />
              </div>
              <button
                type="submit"
                className="rounded-xl bg-blue-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-blue-500"
              >
                Search
              </button>
            </form>
          </div>

          <div className="overflow-x-auto rounded-2xl border border-zinc-200 bg-white shadow-sm dark:border-white/[0.08] dark:bg-[#111114] dark:shadow-none">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-zinc-200 text-zinc-500 dark:border-white/[0.08] dark:text-zinc-400">
                <tr>
                  <th className="px-5 py-3.5 font-medium">User</th>
                  <th className="px-4 py-3.5 font-medium">Role</th>
                  <th className="px-4 py-3.5 font-medium">Status</th>
                  <th className="px-4 py-3.5 font-medium">Plan & Expiry</th>
                  <th className="px-4 py-3.5 font-medium">Registered</th>
                  <th className="px-5 py-3.5 text-right font-medium">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-200 dark:divide-white/[0.05]">
                {usersList.map((u) => (
                  <tr key={u.id} className="hover:bg-zinc-50 dark:hover:bg-white/[0.02]">
                    <td className="px-5 py-3.5">
                      <p className="font-medium text-zinc-900 dark:text-zinc-100">{u.name}</p>
                      <p className="text-zinc-500">{u.email}</p>
                    </td>
                    <td className="px-4 py-3.5 capitalize text-zinc-700 dark:text-zinc-300">
                      {u.role}
                    </td>
                    <td className="px-4 py-3.5">
                      <span
                        className={
                          u.status === 'active'
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : 'text-rose-600 dark:text-rose-400'
                        }
                      >
                        {u.status}
                      </span>
                    </td>
                    <td className="px-4 py-3.5 font-mono-tabular text-zinc-700 dark:text-zinc-300">
                      {u.subscription
                        ? `${u.subscription.planName} (${formatDate(u.subscription.expiresAt)})`
                        : 'No plan'}
                    </td>
                    <td className="px-4 py-3.5 font-mono-tabular text-zinc-500 dark:text-zinc-400">
                      {formatDate(u.createdAt)}
                    </td>
                    <td className="px-5 py-3.5 text-right">
                      <div className="inline-flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            setManagingUser(u);
                            setAssignPlanId(
                              u.subscription?.planId || 'plan_free',
                            );
                            setAssignStatus(
                              (u.subscription?.status as
                                | 'active'
                                | 'expired'
                                | 'suspended'
                                | 'canceled') || 'active',
                            );
                            setAssignExtendDays(30);
                            setCustomMaxIds('');
                          }}
                          className="rounded-lg border border-zinc-200 px-2.5 py-1 text-zinc-700 hover:bg-zinc-100 dark:border-white/10 dark:text-zinc-200 dark:hover:bg-white/5"
                        >
                          Manage Plan
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleToggleUserStatus(u)}
                          className={`rounded-lg border px-2.5 py-1 ${
                            u.status === 'active'
                              ? 'border-rose-500/30 text-rose-700 hover:bg-rose-500/10 dark:text-rose-300'
                              : 'border-emerald-500/30 text-emerald-700 hover:bg-emerald-500/10 dark:text-emerald-300'
                          }`}
                        >
                          {u.status === 'active' ? 'Suspend' : 'Reactivate'}
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <Dialog.Root
            open={Boolean(managingUser)}
            onOpenChange={(open) => !open && setManagingUser(null)}
          >
            <Dialog.Portal>
              <Dialog.Overlay className="fixed inset-0 z-40 bg-black/50 backdrop-blur-sm dark:bg-black/75" />
              <Dialog.Content className="fixed left-1/2 top-1/2 z-50 w-[92vw] max-w-md -translate-x-1/2 -translate-y-1/2 rounded-2xl border border-zinc-200 bg-white p-6 shadow-2xl dark:border-white/10 dark:bg-[#111114]">
                <div className="flex items-center justify-between">
                  <Dialog.Title className="font-display text-base font-semibold text-zinc-950 dark:text-white">
                    Manage Subscription — {managingUser?.name}
                  </Dialog.Title>
                  <Dialog.Close asChild>
                    <button
                      type="button"
                      aria-label="Close"
                      className="rounded-lg p-1 text-zinc-500 hover:text-zinc-950 dark:text-zinc-400 dark:hover:text-white"
                    >
                      <X className="h-4 w-4" />
                    </button>
                  </Dialog.Close>
                </div>
                <form onSubmit={handleAssignSubscription} className="mt-5 space-y-4">
                  <div>
                    <label className="block text-xs text-zinc-700 dark:text-zinc-300">Plan</label>
                    <select
                      value={assignPlanId}
                      onChange={(e) => setAssignPlanId(e.target.value)}
                      className="mt-1 w-full rounded-xl border border-zinc-200 bg-zinc-50 px-3 py-2 text-xs text-zinc-950 dark:border-white/10 dark:bg-[#09090B] dark:text-white"
                    >
                      {plans.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name} ({formatCurrency(p.priceMonthlyCents, p.currency)})
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs text-zinc-700 dark:text-zinc-300">Status</label>
                      <select
                        value={assignStatus}
                        onChange={(e) =>
                          setAssignStatus(
                            e.target.value as
                              | 'active'
                              | 'expired'
                              | 'suspended'
                              | 'canceled',
                          )
                        }
                        className="mt-1 w-full rounded-xl border border-zinc-200 bg-zinc-50 px-3 py-2 text-xs text-zinc-950 dark:border-white/10 dark:bg-[#09090B] dark:text-white"
                      >
                        <option value="active">Active</option>
                        <option value="suspended">Suspended</option>
                        <option value="expired">Expired</option>
                        <option value="canceled">Canceled</option>
                      </select>
                    </div>
                    <div>
                      <label className="block text-xs text-zinc-700 dark:text-zinc-300">
                        Extend Days
                      </label>
                      <input
                        type="number"
                        min={1}
                        max={3650}
                        value={assignExtendDays}
                        onChange={(e) =>
                          setAssignExtendDays(Number(e.target.value))
                        }
                        className="mt-1 w-full rounded-xl border border-zinc-200 bg-zinc-50 px-3 py-2 font-mono-tabular text-xs text-zinc-950 dark:border-white/10 dark:bg-[#09090B] dark:text-white"
                      />
                    </div>
                  </div>
                  <div>
                    <label className="block text-xs text-zinc-700 dark:text-zinc-300">
                      Custom Monthly ID Limit (optional)
                    </label>
                    <input
                      type="number"
                      min={1}
                      value={customMaxIds}
                      onChange={(e) => setCustomMaxIds(e.target.value)}
                      placeholder="Leave blank to use plan default"
                      className="mt-1 w-full rounded-xl border border-zinc-200 bg-zinc-50 px-3 py-2 font-mono-tabular text-xs text-zinc-950 dark:border-white/10 dark:bg-[#09090B] dark:text-white"
                    />
                  </div>
                  <button
                    type="submit"
                    className="w-full rounded-xl bg-blue-600 px-4 py-2.5 text-xs font-medium text-white hover:bg-blue-500"
                  >
                    Save Subscription
                  </button>
                </form>
              </Dialog.Content>
            </Dialog.Portal>
          </Dialog.Root>
        </div>
      )}

      {/* 3. Subscriptions & Plans Manager */}
      {activeNav === 'plans' && (
        <div className="space-y-6">
          <div className="flex items-center justify-between">
            <h1 className="font-display text-2xl font-semibold tracking-tight text-zinc-950 dark:text-white">
              Subscription Plans
            </h1>
            <button
              type="button"
              onClick={() =>
                setEditingPlan({
                  slug: '',
                  name: '',
                  tagline: '',
                  priceMonthlyCents: 4900,
                  currency: 'USD',
                  maxImportedIdsPerMonth: 10000,
                  maxCampaignsPerMonth: 20,
                  maxCampaignSize: 1000,
                  maxChannelLookupsPerDay: 100,
                  features: ['Custom plan allowance'],
                  isActive: true,
                  sortOrder: 10,
                })
              }
              className="inline-flex items-center gap-1.5 rounded-xl bg-blue-600 px-4 py-2 text-xs font-medium text-white hover:bg-blue-500"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>Create Plan</span>
            </button>
          </div>

          <div className="grid gap-4 md:grid-cols-2">
            {plans.map((p) => (
              <div
                key={p.id}
                className="rounded-2xl border border-zinc-200 bg-white p-5 shadow-sm dark:border-white/[0.08] dark:bg-[#111114] dark:shadow-none"
              >
                <div className="flex items-start justify-between gap-4">
                  <div>
                    <h3 className="font-display text-base font-semibold text-zinc-950 dark:text-white">
                      {p.name}{' '}
                      <span className="ml-2 text-xs font-normal text-zinc-500 dark:text-zinc-400">
                        ({p.isActive ? 'Enabled' : 'Disabled'})
                      </span>
                    </h3>
                    <p className="mt-1 text-xs text-zinc-600 dark:text-zinc-400">{p.tagline}</p>
                  </div>
                  <span className="font-mono-tabular text-lg font-semibold text-zinc-950 dark:text-white">
                    {formatCurrency(p.priceMonthlyCents, p.currency)}
                  </span>
                </div>
                <div className="mt-4 flex flex-wrap gap-4 border-t border-zinc-200 pt-3 font-mono-tabular text-xs text-zinc-700 dark:border-white/[0.06] dark:text-zinc-300">
                  <span>IDs/mo: {p.maxImportedIdsPerMonth.toLocaleString()}</span>
                  <span>Campaigns/mo: {p.maxCampaignsPerMonth}</span>
                  <span>Max size: {p.maxCampaignSize}</span>
                </div>
                <div className="mt-4 flex gap-2">
                  <button
                    type="button"
                    onClick={() => setEditingPlan(p)}
                    className="rounded-lg border border-zinc-200 px-3 py-1.5 text-xs text-zinc-700 hover:bg-zinc-100 dark:border-white/10 dark:text-zinc-200 dark:hover:bg-white/5"
                  >
                    Edit
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleDeletePlan(p.id)}
                    className="inline-flex items-center gap-1 rounded-lg border border-rose-500/30 px-3 py-1.5 text-xs text-rose-600 hover:bg-rose-500/10 dark:text-rose-300"
                  >
                    <Trash2 className="h-3 w-3" />
                    <span>Delete</span>
                  </button>
                </div>
              </div>
            ))}
          </div>

          <Dialog.Root
            open={Boolean(editingPlan)}
            onOpenChange={(open) => !open && setEditingPlan(null)}
          >
            <Dialog.Portal>
              <Dialog.Overlay className="fixed inset-0 z-40 bg-black/50 backdrop-blur-sm dark:bg-black/75" />
              <Dialog.Content className="fixed left-1/2 top-1/2 z-50 max-h-[85vh] w-[92vw] max-w-lg -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-2xl border border-zinc-200 bg-white p-6 shadow-2xl dark:border-white/10 dark:bg-[#111114]">
                <Dialog.Title className="font-display text-base font-semibold text-zinc-950 dark:text-white">
                  {editingPlan?.id ? 'Edit Plan' : 'Create Subscription Plan'}
                </Dialog.Title>
                {editingPlan && (
                  <form onSubmit={handleSavePlan} className="mt-4 space-y-3 text-xs">
                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <label className="block text-zinc-600 dark:text-zinc-400">Name</label>
                        <input
                          required
                          value={editingPlan.name || ''}
                          onChange={(e) =>
                            setEditingPlan({ ...editingPlan, name: e.target.value })
                          }
                          className="mt-1 w-full rounded-xl border border-zinc-200 bg-zinc-50 px-3 py-2 text-zinc-950 dark:border-white/10 dark:bg-[#09090B] dark:text-white"
                        />
                      </div>
                      <div>
                        <label className="block text-zinc-600 dark:text-zinc-400">Slug</label>
                        <input
                          required
                          value={editingPlan.slug || ''}
                          onChange={(e) =>
                            setEditingPlan({ ...editingPlan, slug: e.target.value })
                          }
                          className="mt-1 w-full rounded-xl border border-zinc-200 bg-zinc-50 px-3 py-2 text-zinc-950 dark:border-white/10 dark:bg-[#09090B] dark:text-white"
                        />
                      </div>
                    </div>
                    <div>
                      <label className="block text-zinc-600 dark:text-zinc-400">Tagline</label>
                      <input
                        required
                        value={editingPlan.tagline || ''}
                        onChange={(e) =>
                          setEditingPlan({ ...editingPlan, tagline: e.target.value })
                        }
                        className="mt-1 w-full rounded-xl border border-zinc-200 bg-zinc-50 px-3 py-2 text-zinc-950 dark:border-white/10 dark:bg-[#09090B] dark:text-white"
                      />
                    </div>
                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <label className="block text-zinc-600 dark:text-zinc-400">Price (cents)</label>
                        <input
                          type="number"
                          min={0}
                          required
                          value={editingPlan.priceMonthlyCents ?? 0}
                          onChange={(e) =>
                            setEditingPlan({
                              ...editingPlan,
                              priceMonthlyCents: Number(e.target.value),
                            })
                          }
                          className="mt-1 w-full rounded-xl border border-zinc-200 bg-zinc-50 px-3 py-2 font-mono-tabular text-zinc-950 dark:border-white/10 dark:bg-[#09090B] dark:text-white"
                        />
                      </div>
                      <div>
                        <label className="block text-zinc-600 dark:text-zinc-400">IDs / Month</label>
                        <input
                          type="number"
                          min={1}
                          required
                          value={editingPlan.maxImportedIdsPerMonth ?? 500}
                          onChange={(e) =>
                            setEditingPlan({
                              ...editingPlan,
                              maxImportedIdsPerMonth: Number(e.target.value),
                            })
                          }
                          className="mt-1 w-full rounded-xl border border-zinc-200 bg-zinc-50 px-3 py-2 font-mono-tabular text-zinc-950 dark:border-white/10 dark:bg-[#09090B] dark:text-white"
                        />
                      </div>
                    </div>
                    <div className="grid grid-cols-3 gap-3">
                      <div>
                        <label className="block text-zinc-600 dark:text-zinc-400">Campaigns / Mo</label>
                        <input
                          type="number"
                          min={0}
                          required
                          value={editingPlan.maxCampaignsPerMonth ?? 5}
                          onChange={(e) =>
                            setEditingPlan({
                              ...editingPlan,
                              maxCampaignsPerMonth: Number(e.target.value),
                            })
                          }
                          className="mt-1 w-full rounded-xl border border-zinc-200 bg-zinc-50 px-3 py-2 font-mono-tabular text-zinc-950 dark:border-white/10 dark:bg-[#09090B] dark:text-white"
                        />
                      </div>
                      <div>
                        <label className="block text-zinc-600 dark:text-zinc-400">Max Size</label>
                        <input
                          type="number"
                          min={1}
                          required
                          value={editingPlan.maxCampaignSize ?? 100}
                          onChange={(e) =>
                            setEditingPlan({
                              ...editingPlan,
                              maxCampaignSize: Number(e.target.value),
                            })
                          }
                          className="mt-1 w-full rounded-xl border border-zinc-200 bg-zinc-50 px-3 py-2 font-mono-tabular text-zinc-950 dark:border-white/10 dark:bg-[#09090B] dark:text-white"
                        />
                      </div>
                      <div>
                        <label className="block text-zinc-600 dark:text-zinc-400">Lookups / Day</label>
                        <input
                          type="number"
                          min={1}
                          required
                          value={editingPlan.maxChannelLookupsPerDay ?? 25}
                          onChange={(e) =>
                            setEditingPlan({
                              ...editingPlan,
                              maxChannelLookupsPerDay: Number(e.target.value),
                            })
                          }
                          className="mt-1 w-full rounded-xl border border-zinc-200 bg-zinc-50 px-3 py-2 font-mono-tabular text-zinc-950 dark:border-white/10 dark:bg-[#09090B] dark:text-white"
                        />
                      </div>
                    </div>
                    <div className="flex items-center justify-between pt-2">
                      <span className="text-zinc-700 dark:text-zinc-300">Plan Enabled</span>
                      <Switch.Root
                        checked={Boolean(editingPlan.isActive)}
                        onCheckedChange={(val) =>
                          setEditingPlan({ ...editingPlan, isActive: val })
                        }
                        className="relative h-6 w-11 rounded-full border border-zinc-300 bg-zinc-200 data-[state=checked]:bg-blue-600 dark:border-white/10 dark:bg-zinc-800"
                      >
                        <Switch.Thumb className="block h-5 w-5 translate-x-0.5 rounded-full bg-white shadow-sm transition-transform data-[state=checked]:translate-x-5" />
                      </Switch.Root>
                    </div>
                    <div className="flex justify-end gap-2 pt-3">
                      <button
                        type="button"
                        onClick={() => setEditingPlan(null)}
                        className="rounded-xl border border-zinc-200 px-4 py-2 text-zinc-700 hover:bg-zinc-100 dark:border-white/10 dark:text-zinc-300 dark:hover:bg-white/5"
                      >
                        Cancel
                      </button>
                      <button
                        type="submit"
                        className="rounded-xl bg-blue-600 px-4 py-2 font-medium text-white hover:bg-blue-500"
                      >
                        Save Plan
                      </button>
                    </div>
                  </form>
                )}
              </Dialog.Content>
            </Dialog.Portal>
          </Dialog.Root>
        </div>
      )}

      {/* 4. Platform Campaigns */}
      {activeNav === 'campaigns' && (
        <div className="space-y-6">
          <h1 className="font-display text-2xl font-semibold tracking-tight text-zinc-950 dark:text-white">
            All Platform Campaigns
          </h1>
          <div className="overflow-x-auto rounded-2xl border border-zinc-200 bg-white shadow-sm dark:border-white/[0.08] dark:bg-[#111114] dark:shadow-none">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-zinc-200 text-zinc-500 dark:border-white/[0.08] dark:text-zinc-400">
                <tr>
                  <th className="px-5 py-3.5 font-medium">Campaign</th>
                  <th className="px-4 py-3.5 font-medium">User</th>
                  <th className="px-4 py-3.5 font-medium">Destination</th>
                  <th className="px-4 py-3.5 font-medium">Status</th>
                  <th className="px-4 py-3.5 text-right font-medium">Generated</th>
                  <th className="px-4 py-3.5 text-right font-medium">Join Req</th>
                  <th className="px-5 py-3.5 text-right font-medium">Failed</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-200 dark:divide-white/[0.05]">
                {campaigns.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="px-5 py-8 text-center text-zinc-500">
                      No campaigns created on the platform yet.
                    </td>
                  </tr>
                ) : (
                  campaigns.map((c) => (
                    <tr key={c.id}>
                      <td className="px-5 py-3.5 font-medium text-zinc-950 dark:text-white">
                        {c.name}
                      </td>
                      <td className="px-4 py-3.5 text-zinc-600 dark:text-zinc-400">{c.userEmail}</td>
                      <td className="px-4 py-3.5 font-mono-tabular text-blue-600 dark:text-blue-400">
                        {c.communityUsername}
                      </td>
                      <td className="px-4 py-3.5 capitalize text-zinc-700 dark:text-zinc-200">
                        {c.status}
                      </td>
                      <td className="px-4 py-3.5 text-right font-mono-tabular text-zinc-800 dark:text-zinc-200">
                        {c.invitationsGenerated}
                      </td>
                      <td className="px-4 py-3.5 text-right font-mono-tabular text-emerald-600 dark:text-emerald-400">
                        {c.joinRequestsReceived}
                      </td>
                      <td className="px-5 py-3.5 text-right font-mono-tabular text-rose-600 dark:text-rose-400">
                        {c.failedOperations}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* 5. Security Management */}
      {activeNav === 'security' && security && (
        <div className="space-y-6">
          <h1 className="font-display text-2xl font-semibold tracking-tight text-zinc-950 dark:text-white">
            Security & IP Blocking
          </h1>

          {/* Blocked IPs */}
          <div className="rounded-2xl border border-zinc-200 bg-white p-6 shadow-sm dark:border-white/[0.08] dark:bg-[#111114] dark:shadow-none">
            <h2 className="font-display text-base font-semibold text-zinc-950 dark:text-white">
              Blocked IP Addresses
            </h2>
            {security.blockedIps.length === 0 ? (
              <p className="mt-3 text-xs text-zinc-500">
                No IP addresses are currently blocked.
              </p>
            ) : (
              <div className="mt-4 overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-zinc-200 text-zinc-500 dark:border-white/[0.08] dark:text-zinc-400">
                    <tr>
                      <th className="py-2 pr-4">IP Address</th>
                      <th className="py-2 pr-4">Reason</th>
                      <th className="py-2 pr-4">Failures</th>
                      <th className="py-2 pr-4">State</th>
                      <th className="py-2 pr-4">Blocked At</th>
                      <th className="py-2 text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-200 dark:divide-white/[0.05]">
                    {security.blockedIps.map((b) => (
                      <tr key={b.id}>
                        <td className="py-2.5 pr-4 font-mono-tabular text-zinc-950 dark:text-white">
                          {b.ipAddress}
                        </td>
                        <td className="py-2.5 pr-4 text-zinc-700 dark:text-zinc-300">{b.reason}</td>
                        <td className="py-2.5 pr-4 font-mono-tabular text-rose-600 dark:text-rose-400">
                          {b.failedAttempts}
                        </td>
                        <td className="py-2.5 pr-4">
                          {b.isActive ? (
                            <span className="inline-flex items-center gap-1 text-rose-600 dark:text-rose-400">
                              <Ban className="h-3 w-3" /> Blocked
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400">
                              <CheckCircle2 className="h-3 w-3" /> Unblocked
                            </span>
                          )}
                        </td>
                        <td className="py-2.5 pr-4 font-mono-tabular text-zinc-500 dark:text-zinc-400">
                          {formatDateTime(b.blockedAt)}
                        </td>
                        <td className="py-2.5 text-right">
                          {b.isActive && (
                            <button
                              type="button"
                              onClick={() => void handleUnblockIp(b.id)}
                              className="inline-flex items-center gap-1 rounded-lg bg-emerald-600/15 px-2.5 py-1 text-emerald-700 hover:bg-emerald-600/25 dark:bg-emerald-600/20 dark:text-emerald-300 dark:hover:bg-emerald-600/30"
                            >
                              <Unlock className="h-3 w-3" />
                              <span>Unblock</span>
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* Failed Login Attempts */}
          <div className="rounded-2xl border border-zinc-200 bg-white p-6 shadow-sm dark:border-white/[0.08] dark:bg-[#111114] dark:shadow-none">
            <h2 className="font-display text-base font-semibold text-zinc-950 dark:text-white">
              Authentication Attempts Log
            </h2>
            <div className="mt-4 overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-zinc-200 text-zinc-500 dark:border-white/[0.08] dark:text-zinc-400">
                  <tr>
                    <th className="py-2 pr-4">Type</th>
                    <th className="py-2 pr-4">Email</th>
                    <th className="py-2 pr-4">IP Address</th>
                    <th className="py-2 pr-4">Result</th>
                    <th className="py-2">Timestamp</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-200 dark:divide-white/[0.04]">
                  {security.loginAttempts.map((a) => (
                    <tr key={a.id}>
                      <td className="py-2 pr-4 text-zinc-700 dark:text-zinc-300">{a.attemptType}</td>
                      <td className="py-2 pr-4 text-zinc-800 dark:text-zinc-200">{a.email}</td>
                      <td className="py-2 pr-4 font-mono-tabular text-zinc-500 dark:text-zinc-400">
                        {a.ipAddress}
                      </td>
                      <td className="py-2 pr-4">
                        {a.success ? (
                          <span className="text-emerald-600 dark:text-emerald-400">Success</span>
                        ) : (
                          <span className="text-rose-600 dark:text-rose-400">
                            {a.failureReason || 'Failed'}
                          </span>
                        )}
                      </td>
                      <td className="py-2 font-mono-tabular text-zinc-500">
                        {formatDateTime(a.createdAt)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {/* Authorized MTProto Account Sessions */}
          <div className="rounded-2xl border border-zinc-200 bg-white p-6 shadow-sm dark:border-white/[0.08] dark:bg-[#111114] dark:shadow-none">
            <h2 className="font-display text-base font-semibold text-zinc-950 dark:text-white">
              Encrypted Telegram MTProto Sessions
            </h2>
            {mtprotoAccounts.length === 0 ? (
              <p className="mt-3 text-xs text-zinc-500">
                No Telegram MTProto accounts linked yet.
              </p>
            ) : (
              <div className="mt-4 overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-zinc-200 text-zinc-500 dark:border-white/[0.08] dark:text-zinc-400">
                    <tr>
                      <th className="py-2 pr-4">User</th>
                      <th className="py-2 pr-4">Telegram Account</th>
                      <th className="py-2 pr-4">Status</th>
                      <th className="py-2 pr-4">Last Connected</th>
                      <th className="py-2 text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-200 dark:divide-white/[0.04]">
                    {mtprotoAccounts.map((acc) => (
                      <tr key={acc.id}>
                        <td className="py-2.5 pr-4 text-zinc-800 dark:text-zinc-200">{acc.userEmail}</td>
                        <td className="py-2.5 pr-4 font-mono-tabular text-zinc-700 dark:text-zinc-300">
                          {acc.telegramUsername || acc.telegramFirstName || 'Authorized Account'}
                        </td>
                        <td className="py-2.5 pr-4 capitalize">
                          <span
                            className={
                              acc.accountStatus === 'active'
                                ? 'text-emerald-600 dark:text-emerald-400'
                                : 'text-rose-600 dark:text-rose-400'
                            }
                          >
                            {acc.accountStatus}
                          </span>
                        </td>
                        <td className="py-2.5 pr-4 font-mono-tabular text-zinc-500">
                          {acc.lastConnectedAt
                            ? formatDateTime(acc.lastConnectedAt)
                            : 'Never'}
                        </td>
                        <td className="py-2.5 text-right">
                          {acc.accountStatus === 'active' && (
                            <button
                              type="button"
                              onClick={() => void handleRevokeMtprotoAccount(acc.id)}
                              className="rounded-lg bg-rose-500/15 px-2.5 py-1 text-rose-700 hover:bg-rose-500/25 dark:text-rose-300"
                            >
                              Revoke
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {/* 6. Platform Settings */}
      {activeNav === 'settings' && (
        <div className="space-y-6">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <h1 className="font-display text-2xl font-semibold tracking-tight text-zinc-950 dark:text-white">
              Platform Settings
            </h1>
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span
                className={`rounded-lg border px-2.5 py-1.5 ${
                  integrations.telegramBotConfigured
                    ? 'border-emerald-500/20 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                    : 'border-amber-500/20 bg-amber-500/10 text-amber-700 dark:text-amber-300'
                }`}
              >
                Bot API: {integrations.telegramBotConfigured ? 'Ready' : 'Unset'}
              </span>
              <span
                className={`rounded-lg border px-2.5 py-1.5 ${
                  integrations.telegramMtprotoConfigured
                    ? 'border-emerald-500/20 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                    : 'border-amber-500/20 bg-amber-500/10 text-amber-700 dark:text-amber-300'
                }`}
              >
                MTProto (Env): {integrations.telegramMtprotoConfigured ? 'Ready' : 'Unset'}
              </span>
              <button
                type="button"
                onClick={() => void handleTestTelegramBot()}
                className="rounded-xl border border-zinc-200 bg-white px-4 py-2 text-xs font-medium text-zinc-800 hover:bg-zinc-100 dark:border-white/10 dark:bg-[#111114] dark:text-zinc-200 dark:hover:bg-white/5"
              >
                Test Telegram Bot Connection
              </button>
            </div>
          </div>

          <form
            onSubmit={handleSavePlatformSettings}
            className="space-y-5 rounded-2xl border border-zinc-200 bg-white p-6 text-xs shadow-sm dark:border-white/[0.08] dark:bg-[#111114] dark:shadow-none"
          >
            <div className="space-y-4">
              <div>
                <label className="block text-zinc-600 dark:text-zinc-400">Platform Name</label>
                <input
                  required
                  value={settingsForm.platformName}
                  onChange={(e) =>
                    setSettingsForm({ ...settingsForm, platformName: e.target.value })
                  }
                  className="mt-1.5 w-full rounded-xl border border-zinc-200 bg-zinc-50 px-3 py-2 text-sm text-zinc-950 sm:max-w-md dark:border-white/10 dark:bg-[#09090B] dark:text-white"
                />
              </div>

              <div className="space-y-4 rounded-xl border border-zinc-200 bg-zinc-50 p-4 dark:border-white/[0.08] dark:bg-[#09090B]">
                <div className="flex flex-wrap items-center justify-between gap-4">
                  <div>
                    <p className="text-xs font-medium text-zinc-950 dark:text-white">
                      Combined Site Logo Image
                    </p>
                    <p className="mt-0.5 text-[11px] text-zinc-600 dark:text-zinc-400">
                      Upload a single image containing both your logo mark and site name (PNG, JPG, WebP, or GIF up to 2 MB).
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl bg-blue-600 px-3.5 py-2 text-xs font-medium text-white transition-colors hover:bg-blue-500">
                      {uploadingLogo ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Upload className="h-3.5 w-3.5" />
                      )}
                      <span>{uploadingLogo ? 'Uploading...' : 'Upload Logo Image'}</span>
                      <input
                        type="file"
                        accept="image/png,image/jpeg,image/webp,image/gif"
                        disabled={uploadingLogo}
                        onChange={(e) => {
                          const file = e.target.files?.[0];
                          e.currentTarget.value = '';
                          if (file) void handleUploadSiteLogo(file);
                        }}
                        className="sr-only"
                      />
                    </label>
                    {settingsForm.logoUrl && (
                      <button
                        type="button"
                        onClick={() => void handleResetSiteLogo()}
                        className="rounded-xl border border-zinc-200 px-3 py-2 text-xs text-zinc-700 hover:bg-zinc-100 dark:border-white/10 dark:text-zinc-300 dark:hover:bg-white/5"
                      >
                        Reset to Default
                      </button>
                    )}
                  </div>
                </div>

                <div className="grid gap-4 border-t border-zinc-200 pt-4 dark:border-white/[0.06] sm:grid-cols-2 sm:items-center">
                  <div className="flex items-center gap-3">
                    <span className="text-[11px] uppercase tracking-wider text-zinc-500">
                      Preview
                    </span>
                    <div className="rounded-lg border border-zinc-200 bg-white px-3 py-2 dark:border-white/10 dark:bg-[#111114]">
                      <BrandMark
                        name={settingsForm.platformName}
                        logoUrl={settingsForm.logoUrl}
                      />
                    </div>
                  </div>
                  <div>
                    <label className="block text-zinc-600 dark:text-zinc-400">
                      Logo Image URL (optional)
                    </label>
                    <input
                      value={settingsForm.logoUrl}
                      onChange={(e) =>
                        setSettingsForm({ ...settingsForm, logoUrl: e.target.value })
                      }
                      placeholder="/uploads/site-logo.png or https://..."
                      className="mt-1.5 w-full rounded-xl border border-zinc-200 bg-white px-3 py-2 text-sm text-zinc-950 placeholder-zinc-400 dark:border-white/10 dark:bg-[#111114] dark:text-white dark:placeholder-zinc-600"
                    />
                  </div>
                </div>
              </div>
            </div>

            <div>
              <label className="block text-zinc-600 dark:text-zinc-400">Landing Hero Headline</label>
              <input
                required
                value={settingsForm.heroHeadline}
                onChange={(e) =>
                  setSettingsForm({ ...settingsForm, heroHeadline: e.target.value })
                }
                className="mt-1.5 w-full rounded-xl border border-zinc-200 bg-zinc-50 px-3 py-2 text-sm text-zinc-950 dark:border-white/10 dark:bg-[#09090B] dark:text-white"
              />
            </div>

            <div>
              <label className="block text-zinc-600 dark:text-zinc-400">Landing Hero Subheadline</label>
              <textarea
                rows={2}
                required
                value={settingsForm.heroSubheadline}
                onChange={(e) =>
                  setSettingsForm({
                    ...settingsForm,
                    heroSubheadline: e.target.value,
                  })
                }
                className="mt-1.5 w-full rounded-xl border border-zinc-200 bg-zinc-50 px-3 py-2 text-sm text-zinc-950 dark:border-white/10 dark:bg-[#09090B] dark:text-white"
              />
            </div>

            <div className="grid gap-4 border-t border-zinc-200 pt-4 dark:border-white/[0.06] sm:grid-cols-2">
              <div>
                <label className="block text-zinc-600 dark:text-zinc-400">
                  Telegram Bot Token Override (stored encrypted)
                </label>
                <input
                  type="password"
                  value={settingsForm.telegramBotToken}
                  onChange={(e) =>
                    setSettingsForm({
                      ...settingsForm,
                      telegramBotToken: e.target.value,
                    })
                  }
                  placeholder="Leave blank to keep existing"
                  className="mt-1.5 w-full rounded-xl border border-zinc-200 bg-zinc-50 px-3 py-2 text-sm text-zinc-950 dark:border-white/10 dark:bg-[#09090B] dark:text-white"
                />
              </div>
              <div>
                <label className="block text-zinc-600 dark:text-zinc-400">
                  Telegram Webhook Secret Override
                </label>
                <input
                  type="password"
                  value={settingsForm.telegramWebhookSecret}
                  onChange={(e) =>
                    setSettingsForm({
                      ...settingsForm,
                      telegramWebhookSecret: e.target.value,
                    })
                  }
                  placeholder="Leave blank to keep existing"
                  className="mt-1.5 w-full rounded-xl border border-zinc-200 bg-zinc-50 px-3 py-2 text-sm text-zinc-950 dark:border-white/10 dark:bg-[#09090B] dark:text-white"
                />
              </div>
            </div>

            <div className="grid gap-4 border-t border-zinc-200 pt-4 dark:border-white/[0.06] sm:grid-cols-4">
              <div>
                <label className="block text-zinc-600 dark:text-zinc-400">SMTP Host</label>
                <input
                  value={settingsForm.smtpHost}
                  onChange={(e) =>
                    setSettingsForm({ ...settingsForm, smtpHost: e.target.value })
                  }
                  className="mt-1.5 w-full rounded-xl border border-zinc-200 bg-zinc-50 px-3 py-2 text-sm text-zinc-950 dark:border-white/10 dark:bg-[#09090B] dark:text-white"
                />
              </div>
              <div>
                <label className="block text-zinc-600 dark:text-zinc-400">SMTP Port</label>
                <input
                  type="number"
                  value={settingsForm.smtpPort}
                  onChange={(e) =>
                    setSettingsForm({
                      ...settingsForm,
                      smtpPort: Number(e.target.value),
                    })
                  }
                  className="mt-1.5 w-full rounded-xl border border-zinc-200 bg-zinc-50 px-3 py-2 font-mono-tabular text-sm text-zinc-950 dark:border-white/10 dark:bg-[#09090B] dark:text-white"
                />
              </div>
              <div>
                <label className="block text-zinc-600 dark:text-zinc-400">SMTP User</label>
                <input
                  value={settingsForm.smtpUser}
                  onChange={(e) =>
                    setSettingsForm({ ...settingsForm, smtpUser: e.target.value })
                  }
                  className="mt-1.5 w-full rounded-xl border border-zinc-200 bg-zinc-50 px-3 py-2 text-sm text-zinc-950 dark:border-white/10 dark:bg-[#09090B] dark:text-white"
                />
              </div>
              <div>
                <label className="block text-zinc-600 dark:text-zinc-400">SMTP From</label>
                <input
                  value={settingsForm.smtpFrom}
                  onChange={(e) =>
                    setSettingsForm({ ...settingsForm, smtpFrom: e.target.value })
                  }
                  className="mt-1.5 w-full rounded-xl border border-zinc-200 bg-zinc-50 px-3 py-2 text-sm text-zinc-950 dark:border-white/10 dark:bg-[#09090B] dark:text-white"
                />
              </div>
            </div>

            <div className="flex flex-wrap gap-8 border-t border-zinc-200 pt-4 dark:border-white/[0.06]">
              <div className="flex items-center gap-3">
                <Switch.Root
                  checked={settingsForm.allowRegistrations}
                  onCheckedChange={(val) =>
                    setSettingsForm({ ...settingsForm, allowRegistrations: val })
                  }
                  className="relative h-6 w-11 rounded-full border border-zinc-300 bg-zinc-200 data-[state=checked]:bg-blue-600 dark:border-white/10 dark:bg-zinc-800"
                >
                  <Switch.Thumb className="block h-5 w-5 translate-x-0.5 rounded-full bg-white shadow-sm transition-transform data-[state=checked]:translate-x-5" />
                </Switch.Root>
                <span className="text-zinc-700 dark:text-zinc-200">Allow new user registrations</span>
              </div>

              <div className="flex items-center gap-3">
                <Switch.Root
                  checked={settingsForm.maintenanceMode}
                  onCheckedChange={(val) =>
                    setSettingsForm({ ...settingsForm, maintenanceMode: val })
                  }
                  className="relative h-6 w-11 rounded-full border border-zinc-300 bg-zinc-200 data-[state=checked]:bg-amber-600 dark:border-white/10 dark:bg-zinc-800"
                >
                  <Switch.Thumb className="block h-5 w-5 translate-x-0.5 rounded-full bg-white shadow-sm transition-transform data-[state=checked]:translate-x-5" />
                </Switch.Root>
                <span className="text-zinc-700 dark:text-zinc-200">Maintenance mode</span>
              </div>
            </div>

            <button
              type="submit"
              disabled={savingSettings}
              className="rounded-xl bg-blue-600 px-5 py-2.5 font-medium text-white hover:bg-blue-500 disabled:opacity-60"
            >
              {savingSettings ? 'Saving...' : 'Save Platform Settings'}
            </button>
          </form>
        </div>
      )}

      {/* 7. Support Queue */}
      {activeNav === 'support' && (
        <div className="space-y-6">
          <h1 className="font-display text-2xl font-semibold tracking-tight text-zinc-950 dark:text-white">
            Support Queue
          </h1>
          {tickets.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-zinc-300 bg-white/80 p-8 text-center text-xs text-zinc-500 dark:border-white/[0.1] dark:bg-transparent">
              No support tickets submitted.
            </div>
          ) : (
            <div className="space-y-4">
              {tickets.map((t) => (
                <div
                  key={t.id}
                  className="space-y-3 rounded-2xl border border-zinc-200 bg-white p-5 shadow-sm dark:border-white/[0.08] dark:bg-[#111114] dark:shadow-none"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h3 className="text-sm font-semibold text-zinc-950 dark:text-white">
                        {t.subject}
                      </h3>
                      <p className="text-xs text-zinc-500">
                        {t.userEmail} · {t.category} · Priority: {t.priority}
                      </p>
                    </div>
                    <span className="text-xs capitalize text-blue-600 dark:text-blue-400">
                      {t.status.replace('_', ' ')}
                    </span>
                  </div>
                  <p className="text-xs text-zinc-700 dark:text-zinc-300">{t.message}</p>
                  {t.adminReply && (
                    <p className="text-xs text-emerald-700 dark:text-emerald-400">
                      Reply: {t.adminReply}
                    </p>
                  )}
                  <div className="flex gap-2 pt-2">
                    <button
                      type="button"
                      onClick={() =>
                        void handleTicketReply(
                          t.id,
                          'resolved',
                          'Resolved by platform administration.',
                        )
                      }
                      className="rounded-lg bg-emerald-600/15 px-3 py-1.5 text-xs text-emerald-700 hover:bg-emerald-600/25 dark:bg-emerald-600/20 dark:text-emerald-300 dark:hover:bg-emerald-600/30"
                    >
                      Mark Resolved
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </DashShell>
  );
}
