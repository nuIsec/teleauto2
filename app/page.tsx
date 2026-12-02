import { asc, eq } from 'drizzle-orm';
import { getIntegrationStatus, loadConfig } from '@/server/src/config/env.ts';
import { getDatabase } from '@/server/src/database/index.ts';
import { platformSettings, subscriptionPlans } from '@/server/src/database/schema.ts';
import {
  LandingView,
  type PublicLandingData,
} from '@/components/landing/LandingView';

export const dynamic = 'force-dynamic';

export default function HomePage() {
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

  const initialData: PublicLandingData = {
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
  };

  return <LandingView initialData={initialData} />;
}
