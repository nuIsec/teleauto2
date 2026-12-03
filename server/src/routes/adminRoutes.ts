import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { Router } from 'express';
import multer from 'multer';
import { desc, eq, like, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import { getIntegrationStatus, loadConfig } from '../config/env.ts';
import { generateId, getDatabase } from '../database/index.ts';
import {
  auditLogs,
  blockedIps,
  importedFiles,
  invitationCampaigns,
  loginAttempts,
  payments,
  platformSettings,
  securityEvents,
  subscriptionPlans,
  subscriptions,
  supportTickets,
  telegramCommunities,
  users,
} from '../database/schema.ts';
import {
  TelegramBotClient,
  TelegramServiceError,
} from '../integrations/telegram.ts';
import { getMtprotoManager } from '../integrations/telegramMtproto.ts';
import { listAdminTelegramAccounts } from '../services/mtprotoSessionService.ts';
import {
  getClientIp,
  requireAdmin,
  type RequestWithAuth,
} from '../middleware/security.ts';
import { sendSubscriptionNotificationEmail } from '../services/emailService.ts';
import { logAudit, unblockIpAddress } from '../services/securityService.ts';
import { getUserSubscriptionSummary } from '../services/subscriptionService.ts';
import { decryptSecret, encryptSecret } from '../utils/crypto.ts';

function paramStr(val: string | string[] | undefined): string {
  return Array.isArray(val) ? (val[0] ?? '') : (val ?? '');
}

const assignSubscriptionSchema = z.object({
  planId: z.string().trim().min(1),
  status: z.enum(['active', 'expired', 'suspended', 'canceled']),
  paymentStatus: z.enum(['free', 'paid', 'manual', 'pending', 'past_due']).default('manual'),
  extendDays: z.number().int().min(1).max(3650).optional(),
  expiresAt: z.number().int().optional(),
  customLimits: z
    .object({
      maxImportedIdsPerMonth: z.number().int().min(0).optional(),
      maxCampaignsPerMonth: z.number().int().min(0).optional(),
      maxCampaignSize: z.number().int().min(1).optional(),
      maxChannelLookupsPerDay: z.number().int().min(0).optional(),
    })
    .optional(),
  notes: z.string().max(500).optional(),
});

const planSchema = z.object({
  slug: z
    .string()
    .trim()
    .min(2)
    .max(40)
    .regex(/^[a-z0-9_-]+$/),
  name: z.string().trim().min(2).max(60),
  tagline: z.string().trim().min(4).max(180),
  priceMonthlyCents: z.number().int().min(0).max(10000000),
  currency: z.string().trim().length(3).default('USD'),
  maxImportedIdsPerMonth: z.number().int().min(1),
  maxCampaignsPerMonth: z.number().int().min(0),
  maxCampaignSize: z.number().int().min(1),
  maxChannelLookupsPerDay: z.number().int().min(1),
  features: z.array(z.string().trim().min(2).max(120)).min(1).max(12),
  isActive: z.boolean().default(true),
  sortOrder: z.number().int().min(0).default(10),
});

function isSafeLogoUrl(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) return true;
  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) return true;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

function detectImageExtension(buf: Buffer): 'png' | 'jpg' | 'webp' | 'gif' | null {
  if (buf.length < 12) return null;
  if (
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47
  ) {
    return 'png';
  }
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return 'jpg';
  }
  if (
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'webp';
  }
  const gifHeader = buf.subarray(0, 6).toString('ascii');
  if (gifHeader === 'GIF87a' || gifHeader === 'GIF89a') {
    return 'gif';
  }
  return null;
}

const logoUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 2 * 1024 * 1024 },
});

const platformSettingsSchema = z.object({
  platformName: z.string().trim().min(2).max(60),
  logoUrl: z
    .string()
    .trim()
    .max(500)
    .default('')
    .refine(isSafeLogoUrl, 'Logo URL must be a relative path or http(s) URL.'),
  faviconUrl: z.string().trim().max(500).default(''),
  heroHeadline: z.string().trim().min(5).max(200),
  heroSubheadline: z.string().trim().min(10).max(500),
  maintenanceMode: z.boolean(),
  allowRegistrations: z.boolean(),
  telegramBotToken: z.string().trim().max(250).optional(),
  telegramWebhookSecret: z.string().trim().max(250).optional(),
  smtpHost: z.string().trim().max(200).optional(),
  smtpPort: z.number().int().min(1).max(65535).optional(),
  smtpUser: z.string().trim().max(200).optional(),
  smtpPass: z.string().trim().max(250).optional(),
  smtpFrom: z.string().trim().max(200).optional(),
});

const supportReplySchema = z.object({
  status: z.enum(['open', 'in_progress', 'resolved']),
  adminReply: z.string().trim().min(2).max(4000),
});

export function createAdminRouter(): Router {
  const router = Router();
  router.use(requireAdmin);

  router.get('/overview', (_req, res) => {
    const conn = getDatabase();
    const now = Date.now();

    const totalUsers = Number(
      conn.db.select({ count: sql<number>`count(*)` }).from(users).get()?.count ?? 0,
    );
    const activeUsers = Number(
      conn.db
        .select({ count: sql<number>`count(*)` })
        .from(users)
        .where(eq(users.status, 'active'))
        .get()?.count ?? 0,
    );
    const suspendedUsers = Number(
      conn.db
        .select({ count: sql<number>`count(*)` })
        .from(users)
        .where(eq(users.status, 'suspended'))
        .get()?.count ?? 0,
    );

    const totalSubscriptions = Number(
      conn.db
        .select({ count: sql<number>`count(*)` })
        .from(subscriptions)
        .get()?.count ?? 0,
    );
    const activeSubscriptions = Number(
      conn.db
        .select({ count: sql<number>`count(*)` })
        .from(subscriptions)
        .where(
          sql`${subscriptions.status} = 'active' AND ${subscriptions.expiresAt} > ${now}`,
        )
        .get()?.count ?? 0,
    );
    const expiredSubscriptions = Number(
      conn.db
        .select({ count: sql<number>`count(*)` })
        .from(subscriptions)
        .where(
          sql`${subscriptions.status} = 'expired' OR ${subscriptions.expiresAt} <= ${now}`,
        )
        .get()?.count ?? 0,
    );

    const totalCampaigns = Number(
      conn.db
        .select({ count: sql<number>`count(*)` })
        .from(invitationCampaigns)
        .get()?.count ?? 0,
    );

    const revenueRow = conn.db
      .select({ total: sql<number>`coalesce(sum(${payments.amountCents}), 0)` })
      .from(payments)
      .where(eq(payments.status, 'succeeded'))
      .get();

    const blockedIpsCount = Number(
      conn.db
        .select({ count: sql<number>`count(*)` })
        .from(blockedIps)
        .where(eq(blockedIps.isActive, true))
        .get()?.count ?? 0,
    );

    const recentRegistrations = conn.db
      .select({
        id: users.id,
        email: users.email,
        name: users.name,
        role: users.role,
        status: users.status,
        createdAt: users.createdAt,
      })
      .from(users)
      .orderBy(desc(users.createdAt))
      .limit(8)
      .all();

    const recentSecurityEvents = conn.db
      .select()
      .from(securityEvents)
      .orderBy(desc(securityEvents.createdAt))
      .limit(10)
      .all();

    res.json({
      metrics: {
        totalUsers,
        activeUsers,
        suspendedUsers,
        totalSubscriptions,
        activeSubscriptions,
        expiredSubscriptions,
        totalCampaigns,
        totalRevenueCents: Number(revenueRow?.total ?? 0),
        activeBlockedIps: blockedIpsCount,
      },
      recentRegistrations,
      recentSecurityEvents,
    });
  });

  router.get('/users', (req, res) => {
    const conn = getDatabase();
    const search = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    const page = Math.max(1, Number(req.query.page || 1));
    const pageSize = Math.min(50, Math.max(1, Number(req.query.pageSize || 20)));
    const offset = (page - 1) * pageSize;

    const whereClause = search
      ? or(like(users.email, `%${search}%`), like(users.name, `%${search}%`))
      : undefined;

    const rows = whereClause
      ? conn.db
          .select()
          .from(users)
          .where(whereClause)
          .orderBy(desc(users.createdAt))
          .limit(pageSize)
          .offset(offset)
          .all()
      : conn.db
          .select()
          .from(users)
          .orderBy(desc(users.createdAt))
          .limit(pageSize)
          .offset(offset)
          .all();

    const enriched = rows.map((u) => ({
      ...u,
      subscription: getUserSubscriptionSummary(conn, u.id),
    }));

    const countRow = whereClause
      ? conn.db
          .select({ count: sql<number>`count(*)` })
          .from(users)
          .where(whereClause)
          .get()
      : conn.db.select({ count: sql<number>`count(*)` }).from(users).get();

    res.json({
      users: enriched,
      pagination: {
        page,
        pageSize,
        total: Number(countRow?.count ?? 0),
      },
    });
  });

  router.get('/users/:id', (req, res) => {
    const conn = getDatabase();
    const user = conn.db
      .select()
      .from(users)
      .where(eq(users.id, paramStr(req.params.id)))
      .get();

    if (!user) {
      res.status(404).json({ error: 'User not found.' });
      return;
    }

    const subscription = getUserSubscriptionSummary(conn, user.id);
    const activity = conn.db
      .select()
      .from(auditLogs)
      .where(eq(auditLogs.actorUserId, user.id))
      .orderBy(desc(auditLogs.createdAt))
      .limit(20)
      .all();

    res.json({ user, subscription, activity });
  });

  router.patch('/users/:id/status', (req: RequestWithAuth, res) => {
    const status = req.body?.status;
    if (status !== 'active' && status !== 'suspended') {
      res.status(400).json({ error: 'Status must be active or suspended.' });
      return;
    }
    const targetId = paramStr(req.params.id);
    if (targetId === req.authUser!.id && status === 'suspended') {
      res.status(400).json({ error: 'Administrators cannot suspend their own account.' });
      return;
    }

    const conn = getDatabase();
    const target = conn.db
      .select()
      .from(users)
      .where(eq(users.id, targetId))
      .get();

    if (!target) {
      res.status(404).json({ error: 'User not found.' });
      return;
    }

    conn.db
      .update(users)
      .set({ status, updatedAt: Date.now() })
      .where(eq(users.id, target.id))
      .run();

    logAudit(conn, {
      actorUserId: req.authUser!.id,
      action: status === 'suspended' ? 'suspend_user' : 'reactivate_user',
      resourceType: 'user',
      resourceId: target.id,
      ipAddress: getClientIp(req),
    });

    res.json({ ok: true, status });
  });

  router.post('/users/:id/subscription', async (req: RequestWithAuth, res) => {
    const parsed = assignSubscriptionSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid subscription update payload.' });
      return;
    }

    const conn = getDatabase();
    const cfg = loadConfig();
    const user = conn.db
      .select()
      .from(users)
      .where(eq(users.id, paramStr(req.params.id)))
      .get();
    if (!user) {
      res.status(404).json({ error: 'User not found.' });
      return;
    }

    const plan = conn.db
      .select()
      .from(subscriptionPlans)
      .where(eq(subscriptionPlans.id, parsed.data.planId))
      .get();
    if (!plan) {
      res.status(404).json({ error: 'Subscription plan not found.' });
      return;
    }

    const now = Date.now();
    const existingSub = conn.db
      .select()
      .from(subscriptions)
      .where(eq(subscriptions.userId, user.id))
      .orderBy(desc(subscriptions.createdAt))
      .limit(1)
      .get();

    let nextExpiresAt = now + 30 * 24 * 60 * 60 * 1000;
    if (parsed.data.expiresAt) {
      nextExpiresAt = parsed.data.expiresAt;
    } else if (parsed.data.extendDays) {
      const base =
        existingSub && existingSub.expiresAt > now ? existingSub.expiresAt : now;
      nextExpiresAt = base + parsed.data.extendDays * 24 * 60 * 60 * 1000;
    } else if (existingSub && existingSub.expiresAt > now) {
      nextExpiresAt = existingSub.expiresAt;
    }

    const customLimitsJson = parsed.data.customLimits
      ? JSON.stringify(parsed.data.customLimits)
      : existingSub?.customLimitsJson ?? null;

    if (existingSub) {
      conn.db
        .update(subscriptions)
        .set({
          planId: plan.id,
          status: parsed.data.status,
          paymentStatus: parsed.data.paymentStatus,
          expiresAt: nextExpiresAt,
          customLimitsJson,
          assignedByAdminId: req.authUser!.id,
          notes: parsed.data.notes ?? existingSub.notes,
          updatedAt: now,
        })
        .where(eq(subscriptions.id, existingSub.id))
        .run();
    } else {
      conn.db
        .insert(subscriptions)
        .values({
          id: generateId('sub'),
          userId: user.id,
          planId: plan.id,
          status: parsed.data.status,
          paymentStatus: parsed.data.paymentStatus,
          startDate: now,
          expiresAt: nextExpiresAt,
          customLimitsJson,
          assignedByAdminId: req.authUser!.id,
          notes: parsed.data.notes ?? null,
          createdAt: now,
          updatedAt: now,
        })
        .run();
    }

    logAudit(conn, {
      actorUserId: req.authUser!.id,
      action: 'update_user_subscription',
      resourceType: 'subscription',
      resourceId: user.id,
      ipAddress: getClientIp(req),
      details: { planId: plan.id, status: parsed.data.status },
    });

    const platform = conn.db
      .select()
      .from(platformSettings)
      .where(eq(platformSettings.id, 'default'))
      .get();

    const smtpOverride = platform?.smtpHost
      ? {
          host: platform.smtpHost,
          port: platform.smtpPort,
          user: platform.smtpUser,
          pass: decryptSecret(platform.smtpPassEnc, cfg.encryptionKey),
          from: platform.smtpFrom,
        }
      : undefined;

    void sendSubscriptionNotificationEmail(
      {
        platformName: platform?.platformName || 'TeleBridge',
        to: user.email,
        userName: user.name,
        planName: plan.name,
        expiresAtIso: new Date(nextExpiresAt).toISOString().slice(0, 10),
        actionLabel: `${parsed.data.status.toUpperCase()} (${plan.name})`,
      },
      smtpOverride,
    );

    const updated = getUserSubscriptionSummary(conn, user.id);
    res.json({ subscription: updated });
  });

  router.get('/plans', (_req, res) => {
    const conn = getDatabase();
    const plans = conn.db
      .select()
      .from(subscriptionPlans)
      .orderBy(subscriptionPlans.sortOrder)
      .all()
      .map((p) => {
        let features: string[] = [];
        try {
          features = JSON.parse(p.featuresJson) as string[];
        } catch {
          features = [];
        }
        return { ...p, features };
      });
    res.json({ plans });
  });

  router.post('/plans', (req: RequestWithAuth, res) => {
    const parsed = planSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid subscription plan fields.' });
      return;
    }
    const conn = getDatabase();
    const now = Date.now();
    const id = generateId('plan');
    const data = parsed.data;

    try {
      conn.db
        .insert(subscriptionPlans)
        .values({
          id,
          slug: data.slug,
          name: data.name,
          tagline: data.tagline,
          priceMonthlyCents: data.priceMonthlyCents,
          currency: data.currency.toUpperCase(),
          maxImportedIdsPerMonth: data.maxImportedIdsPerMonth,
          maxCampaignsPerMonth: data.maxCampaignsPerMonth,
          maxCampaignSize: data.maxCampaignSize,
          maxChannelLookupsPerDay: data.maxChannelLookupsPerDay,
          featuresJson: JSON.stringify(data.features),
          isActive: data.isActive,
          sortOrder: data.sortOrder,
          createdAt: now,
          updatedAt: now,
        })
        .run();

      logAudit(conn, {
        actorUserId: req.authUser!.id,
        action: 'create_plan',
        resourceType: 'subscription_plan',
        resourceId: id,
        ipAddress: getClientIp(req),
      });

      const created = conn.db
        .select()
        .from(subscriptionPlans)
        .where(eq(subscriptionPlans.id, id))
        .get();
      res.status(201).json({ plan: created });
    } catch {
      res.status(409).json({ error: 'Plan slug already exists.' });
    }
  });

  router.patch('/plans/:id', (req: RequestWithAuth, res) => {
    const parsed = planSchema.partial().safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid subscription plan update.' });
      return;
    }

    const conn = getDatabase();
    const existing = conn.db
      .select()
      .from(subscriptionPlans)
      .where(eq(subscriptionPlans.id, paramStr(req.params.id)))
      .get();

    if (!existing) {
      res.status(404).json({ error: 'Subscription plan not found.' });
      return;
    }

    const d = parsed.data;
    conn.db
      .update(subscriptionPlans)
      .set({
        slug: d.slug ?? existing.slug,
        name: d.name ?? existing.name,
        tagline: d.tagline ?? existing.tagline,
        priceMonthlyCents: d.priceMonthlyCents ?? existing.priceMonthlyCents,
        currency: d.currency ? d.currency.toUpperCase() : existing.currency,
        maxImportedIdsPerMonth:
          d.maxImportedIdsPerMonth ?? existing.maxImportedIdsPerMonth,
        maxCampaignsPerMonth:
          d.maxCampaignsPerMonth ?? existing.maxCampaignsPerMonth,
        maxCampaignSize: d.maxCampaignSize ?? existing.maxCampaignSize,
        maxChannelLookupsPerDay:
          d.maxChannelLookupsPerDay ?? existing.maxChannelLookupsPerDay,
        featuresJson: d.features
          ? JSON.stringify(d.features)
          : existing.featuresJson,
        isActive: d.isActive ?? existing.isActive,
        sortOrder: d.sortOrder ?? existing.sortOrder,
        updatedAt: Date.now(),
      })
      .where(eq(subscriptionPlans.id, existing.id))
      .run();

    logAudit(conn, {
      actorUserId: req.authUser!.id,
      action: 'update_plan',
      resourceType: 'subscription_plan',
      resourceId: existing.id,
      ipAddress: getClientIp(req),
    });

    const updated = conn.db
      .select()
      .from(subscriptionPlans)
      .where(eq(subscriptionPlans.id, existing.id))
      .get();
    res.json({ plan: updated });
  });

  router.delete('/plans/:id', (req: RequestWithAuth, res) => {
    const conn = getDatabase();
    const planId = paramStr(req.params.id);
    const inUse = conn.db
      .select()
      .from(subscriptions)
      .where(eq(subscriptions.planId, planId))
      .limit(1)
      .get();

    if (inUse) {
      res.status(409).json({
        error:
          'Cannot delete a plan currently assigned to users. Disable it instead.',
      });
      return;
    }

    const deleted = conn.db
      .delete(subscriptionPlans)
      .where(eq(subscriptionPlans.id, planId))
      .run();
    if (deleted.changes === 0) {
      res.status(404).json({ error: 'Plan not found.' });
      return;
    }

    logAudit(conn, {
      actorUserId: req.authUser!.id,
      action: 'delete_plan',
      resourceType: 'subscription_plan',
      resourceId: planId,
      ipAddress: getClientIp(req),
    });

    res.json({ ok: true });
  });

  router.get('/campaigns', (_req, res) => {
    const conn = getDatabase();
    const rows = conn.db
      .select({
        campaign: invitationCampaigns,
        userEmail: users.email,
        userName: users.name,
        communityUsername: telegramCommunities.username,
        communityTitle: telegramCommunities.title,
        fileName: importedFiles.originalFilename,
      })
      .from(invitationCampaigns)
      .innerJoin(users, eq(invitationCampaigns.userId, users.id))
      .innerJoin(
        telegramCommunities,
        eq(invitationCampaigns.communityId, telegramCommunities.id),
      )
      .innerJoin(importedFiles, eq(invitationCampaigns.fileId, importedFiles.id))
      .orderBy(desc(invitationCampaigns.createdAt))
      .limit(100)
      .all();

    res.json({
      campaigns: rows.map((r) => ({
        ...r.campaign,
        userEmail: r.userEmail,
        userName: r.userName,
        communityUsername: r.communityUsername,
        communityTitle: r.communityTitle,
        fileName: r.fileName,
      })),
    });
  });

  router.get('/security', (_req, res) => {
    const conn = getDatabase();
    const blocked = conn.db
      .select()
      .from(blockedIps)
      .orderBy(desc(blockedIps.blockedAt))
      .limit(100)
      .all();

    const attempts = conn.db
      .select()
      .from(loginAttempts)
      .orderBy(desc(loginAttempts.createdAt))
      .limit(100)
      .all();

    const events = conn.db
      .select()
      .from(securityEvents)
      .orderBy(desc(securityEvents.createdAt))
      .limit(100)
      .all();

    const audits = conn.db
      .select()
      .from(auditLogs)
      .orderBy(desc(auditLogs.createdAt))
      .limit(100)
      .all();

    res.json({
      blockedIps: blocked,
      loginAttempts: attempts,
      securityEvents: events,
      auditLogs: audits,
    });
  });

  router.post('/security/unblock/:id', (req: RequestWithAuth, res) => {
    const conn = getDatabase();
    const ok = unblockIpAddress(
      conn,
      paramStr(req.params.id),
      req.authUser!.id,
      getClientIp(req),
    );
    if (!ok) {
      res.status(404).json({ error: 'Blocked IP record not found.' });
      return;
    }
    res.json({ ok: true });
  });

  router.get('/settings', (_req, res) => {
    const conn = getDatabase();
    const cfg = loadConfig();
    const integrations = getIntegrationStatus(cfg);
    const settings = conn.db
      .select()
      .from(platformSettings)
      .where(eq(platformSettings.id, 'default'))
      .get();

    res.json({
      settings: {
        platformName: settings?.platformName || 'TeleBridge',
        logoUrl: settings?.logoUrl || '',
        faviconUrl: settings?.faviconUrl || '',
        heroHeadline: settings?.heroHeadline || '',
        heroSubheadline: settings?.heroSubheadline || '',
        maintenanceMode: Boolean(settings?.maintenanceMode),
        allowRegistrations: settings?.allowRegistrations ?? true,
        smtpHost: settings?.smtpHost || cfg.smtpHost || '',
        smtpPort: settings?.smtpPort || cfg.smtpPort || 587,
        smtpUser: settings?.smtpUser || cfg.smtpUser || '',
        smtpFrom: settings?.smtpFrom || cfg.smtpFrom || '',
        hasTelegramBotToken: Boolean(
          cfg.telegramBotToken || settings?.telegramBotTokenEnc,
        ),
        hasTelegramWebhookSecret: Boolean(
          cfg.telegramWebhookSecret || settings?.telegramWebhookSecretEnc,
        ),
        hasSmtpPass: Boolean(cfg.smtpPass || settings?.smtpPassEnc),
      },
      integrations,
    });
  });

  router.patch('/settings', (req: RequestWithAuth, res) => {
    const parsed = platformSettingsSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid platform settings payload.' });
      return;
    }

    const conn = getDatabase();
    const cfg = loadConfig();
    const existing = conn.db
      .select()
      .from(platformSettings)
      .where(eq(platformSettings.id, 'default'))
      .get();

    const d = parsed.data;
    conn.db
      .update(platformSettings)
      .set({
        platformName: d.platformName,
        logoUrl: d.logoUrl,
        faviconUrl: d.faviconUrl,
        heroHeadline: d.heroHeadline,
        heroSubheadline: d.heroSubheadline,
        maintenanceMode: d.maintenanceMode,
        allowRegistrations: d.allowRegistrations,
        telegramBotTokenEnc: d.telegramBotToken
          ? encryptSecret(d.telegramBotToken, cfg.encryptionKey)
          : existing?.telegramBotTokenEnc,
        telegramWebhookSecretEnc: d.telegramWebhookSecret
          ? encryptSecret(d.telegramWebhookSecret, cfg.encryptionKey)
          : existing?.telegramWebhookSecretEnc,
        smtpHost: d.smtpHost ?? existing?.smtpHost,
        smtpPort: d.smtpPort ?? existing?.smtpPort,
        smtpUser: d.smtpUser ?? existing?.smtpUser,
        smtpPassEnc: d.smtpPass
          ? encryptSecret(d.smtpPass, cfg.encryptionKey)
          : existing?.smtpPassEnc,
        smtpFrom: d.smtpFrom ?? existing?.smtpFrom,
        updatedAt: Date.now(),
      })
      .where(eq(platformSettings.id, 'default'))
      .run();

    logAudit(conn, {
      actorUserId: req.authUser!.id,
      action: 'update_platform_settings',
      resourceType: 'platform_settings',
      resourceId: 'default',
      ipAddress: getClientIp(req),
    });

    res.json({ ok: true });
  });

  router.post(
    '/settings/logo',
    logoUpload.single('logo'),
    (req: RequestWithAuth, res) => {
      if (!req.file || !req.file.buffer) {
        res.status(400).json({ error: 'Select a PNG, JPG, WebP, or GIF image file.' });
        return;
      }

      const ext = detectImageExtension(req.file.buffer);
      if (!ext) {
        res.status(400).json({ error: 'Only valid PNG, JPG, WebP, or GIF logo images are supported.' });
        return;
      }

      const uploadDir = path.resolve(process.cwd(), 'data/uploads');
      fs.mkdirSync(uploadDir, { recursive: true });
      const filename = `site-logo-${Date.now()}-${crypto.randomBytes(6).toString('hex')}.${ext}`;
      fs.writeFileSync(path.join(uploadDir, filename), req.file.buffer);

      const logoUrl = `/uploads/${filename}`;
      const conn = getDatabase();
      conn.db
        .update(platformSettings)
        .set({
          logoUrl,
          updatedAt: Date.now(),
        })
        .where(eq(platformSettings.id, 'default'))
        .run();

      logAudit(conn, {
        actorUserId: req.authUser!.id,
        action: 'upload_platform_logo',
        resourceType: 'platform_settings',
        resourceId: 'default',
        ipAddress: getClientIp(req),
      });

      res.json({ ok: true, logoUrl });
    },
  );

  router.post('/telegram/test', async (req: RequestWithAuth, res) => {
    const conn = getDatabase();
    const client = new TelegramBotClient(conn);
    try {
      const bot = await client.getMe(req.authUser!.id);
      res.json({ ok: true, bot });
    } catch (err) {
      if (err instanceof TelegramServiceError) {
        res.status(err.statusCode).json({ error: err.message });
        return;
      }
      res.status(502).json({ error: 'Unable to connect to Telegram Bot API.' });
    }
  });

  router.get('/mtproto/accounts', (_req, res) => {
    const conn = getDatabase();
    const accounts = listAdminTelegramAccounts(conn);
    res.json({ accounts });
  });

  router.post('/mtproto/accounts/:id/revoke', async (req: RequestWithAuth, res) => {
    const conn = getDatabase();
    const manager = getMtprotoManager(conn);
    const revoked = await manager.revokeAccount({
      accountId: paramStr(req.params.id),
      actorUserId: req.authUser!.id,
      reason: 'Revoked by platform administrator',
      ipAddress: getClientIp(req),
    });
    if (!revoked) {
      res.status(404).json({ error: 'Telegram MTProto account not found.' });
      return;
    }
    res.json({ ok: true });
  });

  router.get('/support', (_req, res) => {
    const conn = getDatabase();
    const rows = conn.db
      .select({
        ticket: supportTickets,
        userEmail: users.email,
        userName: users.name,
      })
      .from(supportTickets)
      .innerJoin(users, eq(supportTickets.userId, users.id))
      .orderBy(desc(supportTickets.createdAt))
      .limit(100)
      .all();

    res.json({
      tickets: rows.map((r) => ({
        ...r.ticket,
        userEmail: r.userEmail,
        userName: r.userName,
      })),
    });
  });

  router.patch('/support/:id', (req: RequestWithAuth, res) => {
    const parsed = supportReplySchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid ticket response payload.' });
      return;
    }

    const conn = getDatabase();
    const existing = conn.db
      .select()
      .from(supportTickets)
      .where(eq(supportTickets.id, paramStr(req.params.id)))
      .get();

    if (!existing) {
      res.status(404).json({ error: 'Ticket not found.' });
      return;
    }

    conn.db
      .update(supportTickets)
      .set({
        status: parsed.data.status,
        adminReply: parsed.data.adminReply,
        updatedAt: Date.now(),
      })
      .where(eq(supportTickets.id, existing.id))
      .run();

    logAudit(conn, {
      actorUserId: req.authUser!.id,
      action: 'reply_support_ticket',
      resourceType: 'support_ticket',
      resourceId: existing.id,
      ipAddress: getClientIp(req),
    });

    res.json({ ok: true });
  });

  return router;
}
