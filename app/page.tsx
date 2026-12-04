import { asc, eq } from 'drizzle-orm';
import { getIntegrationStatus, loadConfig } from '@/server/src/config/env.ts';
import { getDatabase } from '@/server/src/database/index.ts';
import { platformSettings, subscriptionPlans } from '@/server/src/database/schema.ts';
import {
  LandingView,
  type PublicLandingData,
} from '@/components/landing/LandingView';

export const dynamic = 'force-dynamic';

export default async function HomePage() {
  const conn = await getDatabase();
  const cfg = loadConfig();
  const integrations = getIntegrationStatus(cfg);

  const [settings] = await conn.db
    .select()
    .from(platformSettings)
    .where(eq(platformSettings.id, 'default'))
    .limit(1);

  const planRows = await conn.db
    .select()
    .from(subscriptionPlans)
    .where(eq(subscriptionPlans.isActive, true))
    .orderBy(asc(subscriptionPlans.sortOrder));

  const plans = planRows.map((p) => {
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

  const initialData: PublicLandingData = {
    platformName: settings?.platformName || 'TeleBridge',
    logoUrl: settings?.logoUrl || '',
    heroHeadline:
      settings?.heroHeadline ||
      'Structured Telegram community operations without guesswork',
    heroSubheadline:
      settings?.heroSubheadline ||
      'Inspect public channels, validate and export clean numeric member lists, and coordinate opt-in invitation links with join-request approvals.',
    maintenanceMode: Boolean(settings?.maintenanceMode),
    allowRegistrations: settings?.allowRegistrations ?? true,
    googleOAuthConfigured: integrations.googleOAuthConfigured,
    plans,
  };

  return <LandingView initialData={initialData} />;
}
