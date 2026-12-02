import { Router } from 'express';
import { asc, eq } from 'drizzle-orm';
import { getIntegrationStatus, loadConfig } from '../config/env.ts';
import { getDatabase } from '../database/index.ts';
import { platformSettings, subscriptionPlans } from '../database/schema.ts';

export function createPublicRouter(): Router {
  const router = Router();

  router.get('/health', (_req, res) => {
    try {
      const conn = getDatabase();
      conn.sqlite.prepare('SELECT 1').get();
      const cfg = loadConfig();
      const integrations = getIntegrationStatus(cfg);
      res.json({
        status: 'ok',
        database: 'connected',
        uptimeSeconds: Math.floor(process.uptime()),
        integrations,
      });
    } catch {
      res.status(503).json({
        status: 'error',
        database: 'unavailable',
      });
    }
  });

  router.get('/public/landing', (_req, res) => {
    const conn = getDatabase();
    const cfg = loadConfig();
    const integrations = getIntegrationStatus(cfg);

    const settings = conn.db
      .select()
      .from(platformSettings)
      .where(eq(platformSettings.id, 'default'))
      .get();

    const plans = conn.db
      .select()
      .from(subscriptionPlans)
      .where(eq(subscriptionPlans.isActive, true))
      .orderBy(asc(subscriptionPlans.sortOrder))
      .all()
      .map((p) => {
        let features: string[] = [];
        try {
          features = JSON.parse(p.featuresJson) as string[];
        } catch {
          features = [];
        }
        return {
          id: p.id,
          slug: p.slug,
          name: p.name,
          tagline: p.tagline,
          priceMonthlyCents: p.priceMonthlyCents,
          currency: p.currency,
          maxImportedIdsPerMonth: p.maxImportedIdsPerMonth,
          maxCampaignsPerMonth: p.maxCampaignsPerMonth,
          maxCampaignSize: p.maxCampaignSize,
          maxChannelLookupsPerDay: p.maxChannelLookupsPerDay,
          features,
        };
      });

    res.json({
      platformName: settings?.platformName || 'TeleBridge',
      logoUrl: settings?.logoUrl || '',
      heroHeadline:
        settings?.heroHeadline ||
        'Structured Telegram community operations without guesswork',
      heroSubheadline:
        settings?.heroSubheadline ||
        'Inspect public channels via the official Bot API, validate and export clean numeric member lists, and coordinate opt-in invitation links with join-request approvals.',
      maintenanceMode: Boolean(settings?.maintenanceMode),
      allowRegistrations: settings?.allowRegistrations ?? true,
      googleOAuthConfigured: integrations.googleOAuthConfigured,
      plans,
    });
  });

  return router;
}
