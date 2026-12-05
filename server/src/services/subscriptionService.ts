import { and, desc, eq, gte, sql } from 'drizzle-orm';
import { generateId, type AppDb, type DatabaseConnection } from '../database/index.ts';
import {
  directMemberCampaigns,
  importRecords,
  invitationCampaigns,
  subscriptionPlans,
  subscriptions,
  telegramApiLogs,
} from '../database/schema.ts';

export interface EffectiveLimits {
  maxImportedIdsPerMonth: number;
  maxCampaignsPerMonth: number;
  maxCampaignSize: number;
  maxChannelLookupsPerDay: number;
}

export interface SubscriptionSummary {
  subscriptionId: string;
  planId: string;
  planSlug: string;
  planName: string;
  tagline: string;
  priceMonthlyCents: number;
  currency: string;
  status: string;
  paymentStatus: string;
  startDate: number;
  expiresAt: number;
  remainingDays: number;
  isExpired: boolean;
  isActive: boolean;
  features: string[];
  limits: EffectiveLimits;
}

export async function ensureUserSubscription(
  connOrDb: DatabaseConnection | AppDb,
  userId: string,
  role: 'user' | 'admin' = 'user',
): Promise<void> {
  const db = 'db' in connOrDb ? connOrDb.db : connOrDb;
  const [existing] = await db
    .select()
    .from(subscriptions)
    .where(eq(subscriptions.userId, userId))
    .limit(1);

  if (existing) return;

  const targetPlanId = role === 'admin' ? 'plan_enterprise' : 'plan_free';
  const [primaryPlan] = await db
    .select()
    .from(subscriptionPlans)
    .where(eq(subscriptionPlans.id, targetPlanId))
    .limit(1);
  const [fallbackPlan] = primaryPlan
    ? [primaryPlan]
    : await db.select().from(subscriptionPlans).limit(1);
  const plan = primaryPlan || fallbackPlan;

  if (!plan) return;

  const now = Date.now();
  const durationDays = role === 'admin' ? 365 : 30;
  const expiresAt = now + durationDays * 24 * 60 * 60 * 1000;

  await db.insert(subscriptions).values({
    id: generateId('sub'),
    userId,
    planId: plan.id,
    status: 'active',
    paymentStatus: role === 'admin' ? 'manual' : 'free',
    startDate: now,
    expiresAt,
    createdAt: now,
    updatedAt: now,
  });
}

export async function getUserSubscriptionSummary(
  conn: DatabaseConnection,
  userId: string,
): Promise<SubscriptionSummary | null> {
  const now = Date.now();
  const [row] = await conn.db
    .select({
      sub: subscriptions,
      plan: subscriptionPlans,
    })
    .from(subscriptions)
    .innerJoin(subscriptionPlans, eq(subscriptions.planId, subscriptionPlans.id))
    .where(eq(subscriptions.userId, userId))
    .orderBy(desc(subscriptions.createdAt))
    .limit(1);

  if (!row) return null;

  const { sub, plan } = row;
  let effectiveStatus = sub.status;

  if (effectiveStatus === 'active' && sub.expiresAt <= now) {
    effectiveStatus = 'expired';
    await conn.db
      .update(subscriptions)
      .set({ status: 'expired', updatedAt: now })
      .where(eq(subscriptions.id, sub.id));
  }

  const isExpired = effectiveStatus === 'expired' || sub.expiresAt <= now;
  const isActive = effectiveStatus === 'active' && !isExpired;
  const remainingMs = Math.max(0, sub.expiresAt - now);
  const remainingDays = Math.ceil(remainingMs / (24 * 60 * 60 * 1000));

  let customLimits: Partial<EffectiveLimits> = {};
  if (sub.customLimitsJson) {
    try {
      customLimits = JSON.parse(sub.customLimitsJson) as Partial<EffectiveLimits>;
    } catch {
      customLimits = {};
    }
  }

  let features: string[] = [];
  try {
    features = JSON.parse(plan.featuresJson) as string[];
  } catch {
    features = [];
  }

  const limits: EffectiveLimits = {
    maxImportedIdsPerMonth:
      customLimits.maxImportedIdsPerMonth ?? plan.maxImportedIdsPerMonth,
    maxCampaignsPerMonth:
      customLimits.maxCampaignsPerMonth ?? plan.maxCampaignsPerMonth,
    maxCampaignSize: customLimits.maxCampaignSize ?? plan.maxCampaignSize,
    maxChannelLookupsPerDay:
      customLimits.maxChannelLookupsPerDay ?? plan.maxChannelLookupsPerDay,
  };

  return {
    subscriptionId: sub.id,
    planId: plan.id,
    planSlug: plan.slug,
    planName: plan.name,
    tagline: plan.tagline,
    priceMonthlyCents: plan.priceMonthlyCents,
    currency: plan.currency,
    status: effectiveStatus,
    paymentStatus: sub.paymentStatus,
    startDate: sub.startDate,
    expiresAt: sub.expiresAt,
    remainingDays,
    isExpired,
    isActive,
    features,
    limits,
  };
}

export interface UserUsageMetrics {
  importedIdsThisMonth: number;
  campaignsThisMonth: number;
  channelLookupsToday: number;
}

export async function getUserUsageMetrics(
  conn: DatabaseConnection,
  userId: string,
): Promise<UserUsageMetrics> {
  const now = new Date();
  const monthStart = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1),
  ).getTime();
  const dayStart = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()),
  ).getTime();

  const [importedCountRow] = await conn.db
    .select({ count: sql<number>`count(*)` })
    .from(importRecords)
    .where(
      and(
        eq(importRecords.userId, userId),
        eq(importRecords.isValid, true),
        eq(importRecords.isDuplicate, false),
        gte(importRecords.createdAt, monthStart),
      ),
    );

  const [campaignsCountRow] = await conn.db
    .select({ count: sql<number>`count(*)` })
    .from(invitationCampaigns)
    .where(
      and(
        eq(invitationCampaigns.userId, userId),
        gte(invitationCampaigns.createdAt, monthStart),
      ),
    );

  const [directCampaignsCountRow] = await conn.db
    .select({ count: sql<number>`count(*)` })
    .from(directMemberCampaigns)
    .where(
      and(
        eq(directMemberCampaigns.userId, userId),
        gte(directMemberCampaigns.createdAt, monthStart),
      ),
    );

  const [lookupsCountRow] = await conn.db
    .select({ count: sql<number>`count(*)` })
    .from(telegramApiLogs)
    .where(
      and(
        eq(telegramApiLogs.userId, userId),
        eq(telegramApiLogs.method, 'getChat'),
        gte(telegramApiLogs.createdAt, dayStart),
      ),
    );

  return {
    importedIdsThisMonth: Number(importedCountRow?.count ?? 0),
    campaignsThisMonth:
      Number(campaignsCountRow?.count ?? 0) +
      Number(directCampaignsCountRow?.count ?? 0),
    channelLookupsToday: Number(lookupsCountRow?.count ?? 0),
  };
}

export async function checkSubscriptionAllowance(
  conn: DatabaseConnection,
  userId: string,
  action: 'import_ids' | 'create_campaign' | 'channel_lookup',
  amount = 1,
): Promise<{ allowed: boolean; reason?: string; summary?: SubscriptionSummary }> {
  const summary = await getUserSubscriptionSummary(conn, userId);
  if (!summary) {
    return {
      allowed: false,
      reason: 'No subscription found for this account.',
    };
  }
  if (!summary.isActive) {
    return {
      allowed: false,
      reason: `Your ${summary.planName} subscription is ${summary.status}. Renew or contact an administrator to restore access.`,
      summary,
    };
  }

  const usage = await getUserUsageMetrics(conn, userId);

  if (action === 'import_ids') {
    if (usage.importedIdsThisMonth + amount > summary.limits.maxImportedIdsPerMonth) {
      return {
        allowed: false,
        reason: `Monthly import quota exceeded (${usage.importedIdsThisMonth}/${summary.limits.maxImportedIdsPerMonth} IDs used).`,
        summary,
      };
    }
  } else if (action === 'create_campaign') {
    if (usage.campaignsThisMonth + 1 > summary.limits.maxCampaignsPerMonth) {
      return {
        allowed: false,
        reason: `Monthly campaign limit reached (${usage.campaignsThisMonth}/${summary.limits.maxCampaignsPerMonth} campaigns used).`,
        summary,
      };
    }
    if (amount > summary.limits.maxCampaignSize) {
      return {
        allowed: false,
        reason: `Requested campaign size (${amount}) exceeds your plan maximum (${summary.limits.maxCampaignSize}).`,
        summary,
      };
    }
  } else if (action === 'channel_lookup') {
    if (usage.channelLookupsToday + 1 > summary.limits.maxChannelLookupsPerDay) {
      return {
        allowed: false,
        reason: `Daily channel inspection limit reached (${usage.channelLookupsToday}/${summary.limits.maxChannelLookupsPerDay}).`,
        summary,
      };
    }
  }

  return { allowed: true, summary };
}
