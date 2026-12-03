'use client';

import React, { useEffect, useState } from 'react';
import Image from 'next/image';
import Link from 'next/link';
import * as Accordion from '@radix-ui/react-accordion';
import { motion } from 'motion/react';
import {
  ArrowRight,
  ChevronDown,
  FileSpreadsheet,
  GitPullRequest,
  Radio,
  ShieldCheck,
} from 'lucide-react';
import heroWorkspaceImg from '@/src/assets/images/hero_telegram_workspace_1796229717119.jpg';
import featureInspectorImg from '@/src/assets/images/feature_channel_inspector_1796229718393.jpg';
import featureWorkflowImg from '@/src/assets/images/feature_invite_workflow_1796229717043.jpg';
import { BrandMark } from '@/components/ui/BrandMark';
import { GoogleSignInButton } from '@/components/ui/GoogleButton';
import { ThemeToggle } from '@/components/ui/ThemeToggle';
import { useToast } from '@/components/providers/ToastProvider';
import { apiRequest, formatCurrency } from '@/lib/api';

export interface PublicPlan {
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

export interface PublicLandingData {
  platformName: string;
  logoUrl: string;
  heroHeadline: string;
  heroSubheadline: string;
  maintenanceMode: boolean;
  allowRegistrations: boolean;
  googleOAuthConfigured: boolean;
  plans: PublicPlan[];
}

const FAQ_ITEMS = [
  {
    q: 'How does channel and group inspection work?',
    a: 'Enter any public @username to view its title, description, member count when available, and community type.',
  },
  {
    q: 'What format do CSV exports and imports use?',
    a: 'Exports download clean ids.csv files directly to your device containing one validated numeric Telegram ID per line with duplicates removed. Imports check every row before campaign creation.',
  },
  {
    q: 'How are community invitations delivered?',
    a: 'Campaigns create opt-in invitation links with join-request approvals where supported, spacing invitations at least 2 seconds apart so prospective members opt in directly.',
  },
  {
    q: 'Can administrators review incoming join requests?',
    a: 'Yes. Incoming join requests appear directly in your campaign queue where authorized community managers can approve or decline each request.',
  },
];

export function LandingView({
  initialData,
}: {
  initialData: PublicLandingData;
}) {
  const { notify } = useToast();
  const [data] = useState<PublicLandingData>(initialData);
  const [isAuthenticated, setIsAuthenticated] = useState(false);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const authErr = params.get('auth_error');
    if (authErr) {
      notify({
        variant: 'error',
        title: 'Sign-in could not be completed',
        description:
          authErr === 'oauth_unconfigured'
            ? 'Google sign-in is temporarily unavailable. Please try again later.'
            : 'Please try signing in with Google again.',
      });
    }

    apiRequest<{ authenticated: boolean }>('/api/auth/me')
      .then((res) => {
        if (res.authenticated) {
          setIsAuthenticated(true);
        }
      })
      .catch(() => {
        // ignore unauthenticated probe
      });
  }, [notify]);

  return (
    <div className="min-h-screen bg-[#F8FAFC] text-zinc-900 dark:bg-[#09090B] dark:text-zinc-100">
      {/* 3-Zone Top Bar Contract */}
      <header className="sticky top-0 z-30 border-b border-zinc-200/80 bg-[#F8FAFC]/90 backdrop-blur-md dark:border-white/[0.08] dark:bg-[#09090B]/90">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-8 px-6 py-4">
          <Link href="/" className="whitespace-nowrap shrink-0">
            <BrandMark name={data.platformName} logoUrl={data.logoUrl} />
          </Link>

          <nav
            aria-label="Primary navigation"
            className="hidden items-center gap-7 text-sm font-medium text-zinc-600 dark:text-zinc-400 md:flex"
          >
            <a
              href="#capabilities"
              className="whitespace-nowrap shrink-0 transition-colors hover:text-zinc-950 dark:hover:text-white"
            >
              Capabilities
            </a>
            <a
              href="#workflow"
              className="whitespace-nowrap shrink-0 transition-colors hover:text-zinc-950 dark:hover:text-white"
            >
              Workflow
            </a>
            <a
              href="#pricing"
              className="whitespace-nowrap shrink-0 transition-colors hover:text-zinc-950 dark:hover:text-white"
            >
              Pricing
            </a>
            <a
              href="#faq"
              className="whitespace-nowrap shrink-0 transition-colors hover:text-zinc-950 dark:hover:text-white"
            >
              FAQ
            </a>
          </nav>

          <div className="flex items-center gap-3 shrink-0">
            {isAuthenticated && (
              <Link
                href="/dash"
                className="inline-flex items-center gap-2 rounded-xl bg-blue-600 px-4 py-2 text-xs font-medium text-white transition-colors hover:bg-blue-500 whitespace-nowrap shrink-0"
              >
                <span>Open Dashboard</span>
                <ArrowRight className="h-3.5 w-3.5" />
              </Link>
            )}
            <ThemeToggle />
          </div>
        </div>
      </header>

      <main>
        {/* Hero Section */}
        <section className="mx-auto max-w-6xl px-6 pb-20 pt-16 lg:pt-24">
          <div className="grid items-stretch gap-10 lg:grid-cols-12">
            <motion.div
              initial={{ opacity: 0, y: 12 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.35, ease: [0.16, 1, 0.3, 1] }}
              className="flex flex-col justify-center lg:col-span-6"
            >
              <p className="text-xs font-medium tracking-wide text-blue-600 dark:text-blue-400">
                Telegram Community Operations
              </p>
              <h1
                style={{ fontSize: 'clamp(2.25rem, 4vw, 3.5rem)' }}
                className="mt-3 font-display font-semibold leading-[1.08] tracking-tight text-zinc-950 dark:text-white [text-wrap:balance]"
              >
                {data.heroHeadline}
              </h1>
              <p className="mt-5 max-w-xl text-base leading-relaxed text-zinc-600 dark:text-zinc-400">
                {data.heroSubheadline}
              </p>

              <div className="mt-8 flex flex-wrap items-center gap-4">
                {isAuthenticated ? (
                  <Link
                    href="/dash"
                    className="inline-flex items-center gap-2 rounded-xl bg-blue-600 px-6 py-3 text-sm font-medium text-white transition-colors hover:bg-blue-500 whitespace-nowrap shrink-0"
                  >
                    <span>Go to Workspace</span>
                    <ArrowRight className="h-4 w-4" />
                  </Link>
                ) : (
                  <GoogleSignInButton
                    configured={data.googleOAuthConfigured}
                    label="Continue with Google"
                  />
                )}
                <a
                  href="#workflow"
                  className="inline-flex items-center gap-2 rounded-xl border border-zinc-200 bg-white px-5 py-2.5 text-sm font-medium text-zinc-800 shadow-xs transition-colors hover:bg-zinc-100 dark:border-white/10 dark:bg-[#111114] dark:text-zinc-200 dark:shadow-none dark:hover:bg-[#18181D] whitespace-nowrap shrink-0"
                >
                  Explore workflow
                </a>
              </div>

              <div className="mt-8 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-zinc-500">
                <span>Channel Inspection</span>
                <span aria-hidden="true">·</span>
                <span>Clean CSV Exports</span>
                <span aria-hidden="true">·</span>
                <span>Join-Request Approvals</span>
              </div>
            </motion.div>

            <motion.div
              initial={{ opacity: 0, scale: 0.98 }}
              animate={{ opacity: 1, scale: 1 }}
              transition={{ duration: 0.4, ease: [0.16, 1, 0.3, 1] }}
              className="lg:col-span-6"
            >
              <div className="relative h-full min-h-[280px] overflow-hidden rounded-2xl border border-zinc-200/80 bg-zinc-950 shadow-sm dark:border-white/[0.08] dark:bg-[#111114] dark:shadow-none">
                <Image
                  src={heroWorkspaceImg}
                  alt="Structured community telemetry and invitation workflow panels"
                  fill
                  priority
                  sizes="(max-width: 1024px) 100vw, 50vw"
                  referrerPolicy="no-referrer"
                  className="object-cover"
                />
                <div className="absolute inset-0 bg-gradient-to-t from-[#09090B]/90 via-[#09090B]/25 to-transparent" />
                <div className="absolute bottom-5 left-5 right-5 flex items-end justify-between gap-4">
                  <div>
                    <p className="text-xs font-medium text-zinc-200">
                      Unified Operator Workspace
                    </p>
                    <p className="mt-1 text-xs text-zinc-300">
                      Channel inspection, CSV validation, and invitation scheduling in one console.
                    </p>
                  </div>
                </div>
              </div>
            </motion.div>
          </div>
        </section>

        {/* Capabilities Bento Grid */}
        <section
          id="capabilities"
          className="border-t border-zinc-200/80 py-20 dark:border-white/[0.08]"
        >
          <div className="mx-auto max-w-6xl px-6">
            <div className="max-w-2xl">
              <h2 className="font-display text-2xl font-semibold tracking-tight text-zinc-950 dark:text-white sm:text-3xl [text-wrap:balance]">
                01. Purpose-built tooling for verified Telegram workflows
              </h2>
              <p className="mt-3 text-sm leading-relaxed text-zinc-600 dark:text-zinc-400">
                Manage public channel lookups, member CSV preparation, and opt-in invitation workflows in one organized workspace.
              </p>
            </div>

            <div className="mt-10 grid gap-6 lg:grid-cols-3">
              {/* Feature 1 (2-col span) */}
              <div className="overflow-hidden rounded-2xl border border-zinc-200 bg-white shadow-xs dark:border-white/[0.08] dark:bg-[#111114] dark:shadow-none lg:col-span-2">
                <div className="grid h-full sm:grid-cols-2">
                  <div className="flex flex-col justify-between p-7">
                    <div>
                      <Radio className="h-5 w-5 text-blue-600 dark:text-blue-400" />
                      <h3 className="mt-4 font-display text-lg font-semibold text-zinc-950 dark:text-white">
                        Public Channel & Group Inspector
                      </h3>
                      <p className="mt-2 text-sm leading-relaxed text-zinc-600 dark:text-zinc-400">
                        Check public @usernames, preview profile imagery, view live member counts when available, and choose your export range with a precision slider.
                      </p>
                    </div>
                    <div className="mt-6 flex items-center gap-2 text-xs text-zinc-500">
                      <span>Verified details</span>
                      <span aria-hidden="true">·</span>
                      <span>Live counts</span>
                    </div>
                  </div>
                  <div className="relative min-h-[220px] border-t border-zinc-200 dark:border-white/[0.08] sm:border-l sm:border-t-0">
                    <Image
                      src={featureInspectorImg}
                      alt="Channel details and structured metrics"
                      fill
                      sizes="(max-width: 1024px) 100vw, 33vw"
                      referrerPolicy="no-referrer"
                      className="object-cover"
                    />
                  </div>
                </div>
              </div>

              {/* Feature 2 */}
              <div className="flex flex-col justify-between rounded-2xl border border-zinc-200 bg-white p-7 shadow-xs dark:border-white/[0.08] dark:bg-[#111114] dark:shadow-none">
                <div>
                  <FileSpreadsheet className="h-5 w-5 text-emerald-600 dark:text-emerald-400" />
                  <h3 className="mt-4 font-display text-lg font-semibold text-zinc-950 dark:text-white">
                    Strict Numeric CSV Pipeline
                  </h3>
                  <p className="mt-2 text-sm leading-relaxed text-zinc-600 dark:text-zinc-400">
                    Upload lists for instant row checks, duplicate cleanup, and one-click removal of invalid entries. Download clean ids.csv files directly to your device.
                  </p>
                </div>
                <pre className="mt-6 overflow-hidden rounded-lg border border-zinc-200 bg-zinc-50 p-3 font-mono-tabular text-xs leading-relaxed text-zinc-800 dark:border-white/[0.08] dark:bg-[#09090B] dark:text-zinc-300">
                  {`8042749507\n3972539151\n5396815149\n1573503790`}
                </pre>
              </div>

              {/* Feature 3 */}
              <div className="flex flex-col justify-between rounded-2xl border border-zinc-200 bg-white p-7 shadow-xs dark:border-white/[0.08] dark:bg-[#111114] dark:shadow-none">
                <div>
                  <ShieldCheck className="h-5 w-5 text-blue-600 dark:text-blue-400" />
                  <h3 className="mt-4 font-display text-lg font-semibold text-zinc-950 dark:text-white">
                    Flexible Plan Allowances
                  </h3>
                  <p className="mt-2 text-sm leading-relaxed text-zinc-600 dark:text-zinc-400">
                    Monthly import allowances, daily lookup caps, and campaign size limits stay synchronized with your active subscription plan.
                  </p>
                </div>
                <div className="mt-6 rounded-lg border border-zinc-200 bg-zinc-50 p-3.5 text-xs text-zinc-600 dark:border-white/[0.08] dark:bg-[#09090B] dark:text-zinc-400">
                  <div className="flex items-center justify-between">
                    <span>Minimum task delay</span>
                    <span className="font-mono-tabular text-zinc-900 dark:text-zinc-200">2 seconds</span>
                  </div>
                  <div className="mt-2 flex items-center justify-between">
                    <span>Campaign progress</span>
                    <span className="font-mono-tabular text-zinc-900 dark:text-zinc-200">Saved automatically</span>
                  </div>
                </div>
              </div>

              {/* Feature 4 (2-col span) */}
              <div className="overflow-hidden rounded-2xl border border-zinc-200 bg-white shadow-xs dark:border-white/[0.08] dark:bg-[#111114] dark:shadow-none lg:col-span-2">
                <div className="grid h-full sm:grid-cols-2">
                  <div className="flex flex-col justify-between p-7">
                    <div>
                      <GitPullRequest className="h-5 w-5 text-blue-600 dark:text-blue-400" />
                      <h3 className="mt-4 font-display text-lg font-semibold text-zinc-950 dark:text-white">
                        Opt-In Invitation Campaigns & Join Gates
                      </h3>
                      <p className="mt-2 text-sm leading-relaxed text-zinc-600 dark:text-zinc-400">
                        Create opt-in invite links with join-request approvals enabled. Pause, resume, or cancel scheduled campaigns and review incoming requests in real time.
                      </p>
                    </div>
                    <div className="mt-6 flex items-center gap-2 text-xs text-zinc-500">
                      <span>Opt-in invite links</span>
                      <span aria-hidden="true">·</span>
                      <span>Real-time join approvals</span>
                    </div>
                  </div>
                  <div className="relative min-h-[220px] border-t border-zinc-200 dark:border-white/[0.08] sm:border-l sm:border-t-0">
                    <Image
                      src={featureWorkflowImg}
                      alt="Opt-in invitation routing and approval gates"
                      fill
                      sizes="(max-width: 1024px) 100vw, 33vw"
                      referrerPolicy="no-referrer"
                      className="object-cover"
                    />
                  </div>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* Workflow Steps */}
        <section id="workflow" className="border-t border-zinc-200/80 py-20 dark:border-white/[0.08]">
          <div className="mx-auto max-w-6xl px-6">
            <h2 className="font-display text-2xl font-semibold tracking-tight text-zinc-950 dark:text-white sm:text-3xl">
              02. Four-step community campaign workflow
            </h2>
            <div className="mt-10 grid gap-6 sm:grid-cols-2 lg:grid-cols-4">
              {[
                {
                  step: '01. Destination',
                  title: 'Validate community',
                  desc: 'Enter your @mychannel target to load channel details and verify invite readiness.',
                },
                {
                  step: '02. Dataset',
                  title: 'Upload & clean CSV',
                  desc: 'Inspect total, valid, invalid, and duplicate counts before removing invalid entries.',
                },
                {
                  step: '03. Schedule',
                  title: 'Configure pacing',
                  desc: 'Set campaign name, invite message context, size limit, and 2s+ processing delay.',
                },
                {
                  step: '04. Review',
                  title: 'Approve join requests',
                  desc: 'Track generated links and approve or decline incoming member join requests.',
                },
              ].map((item) => (
                <div
                  key={item.step}
                  className="rounded-xl border border-zinc-200 bg-white p-6 shadow-xs dark:border-white/[0.08] dark:bg-[#111114] dark:shadow-none"
                >
                  <p className="font-mono-tabular text-xs text-blue-600 dark:text-blue-400">
                    {item.step}
                  </p>
                  <h3 className="mt-2 font-display text-base font-semibold text-zinc-950 dark:text-white">
                    {item.title}
                  </h3>
                  <p className="mt-2 text-sm leading-relaxed text-zinc-600 dark:text-zinc-400">
                    {item.desc}
                  </p>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* Subscription Plans */}
        <section id="pricing" className="border-t border-zinc-200/80 py-20 dark:border-white/[0.08]">
          <div className="mx-auto max-w-6xl px-6">
            <div className="max-w-2xl">
              <h2 className="font-display text-2xl font-semibold tracking-tight text-zinc-950 dark:text-white sm:text-3xl">
                03. Transparent subscription tiers
              </h2>
              <p className="mt-3 text-sm text-zinc-600 dark:text-zinc-400">
                Every account starts on the Free plan. Upgrade capacity anytime as your community operations scale.
              </p>
            </div>

            <div className="mt-10 grid gap-6 md:grid-cols-2 lg:grid-cols-4">
              {data.plans.map((plan) => (
                <div
                  key={plan.id}
                  className={`flex flex-col justify-between rounded-2xl border p-6 shadow-xs dark:shadow-none ${
                    plan.slug === 'professional'
                      ? 'border-blue-500/40 bg-blue-50/40 dark:bg-[#12141B]'
                      : 'border-zinc-200 bg-white dark:border-white/[0.08] dark:bg-[#111114]'
                  }`}
                >
                  <div>
                    <div className="flex items-baseline justify-between gap-2">
                      <h3 className="font-display text-lg font-semibold text-zinc-950 dark:text-white">
                        {plan.name}
                      </h3>
                      <span className="font-mono-tabular text-xl font-semibold text-zinc-950 dark:text-white">
                        {formatCurrency(plan.priceMonthlyCents, plan.currency)}
                        <span className="text-xs font-normal text-zinc-500">
                          /mo
                        </span>
                      </span>
                    </div>
                    <p className="mt-2 text-xs leading-relaxed text-zinc-600 dark:text-zinc-400">
                      {plan.tagline}
                    </p>

                    <dl className="mt-5 space-y-2 border-t border-zinc-200 pt-4 text-xs dark:border-white/[0.08]">
                      <div className="flex justify-between">
                        <dt className="text-zinc-500 dark:text-zinc-400">Monthly IDs</dt>
                        <dd className="font-mono-tabular text-zinc-900 dark:text-zinc-100">
                          {plan.maxImportedIdsPerMonth.toLocaleString()}
                        </dd>
                      </div>
                      <div className="flex justify-between">
                        <dt className="text-zinc-500 dark:text-zinc-400">Campaigns / mo</dt>
                        <dd className="font-mono-tabular text-zinc-900 dark:text-zinc-100">
                          {plan.maxCampaignsPerMonth.toLocaleString()}
                        </dd>
                      </div>
                      <div className="flex justify-between">
                        <dt className="text-zinc-500 dark:text-zinc-400">Max campaign size</dt>
                        <dd className="font-mono-tabular text-zinc-900 dark:text-zinc-100">
                          {plan.maxCampaignSize.toLocaleString()}
                        </dd>
                      </div>
                      <div className="flex justify-between">
                        <dt className="text-zinc-500 dark:text-zinc-400">Lookups / day</dt>
                        <dd className="font-mono-tabular text-zinc-900 dark:text-zinc-100">
                          {plan.maxChannelLookupsPerDay.toLocaleString()}
                        </dd>
                      </div>
                    </dl>

                    <ul className="mt-5 space-y-2 border-t border-zinc-200 pt-4 text-xs text-zinc-700 dark:border-white/[0.08] dark:text-zinc-300">
                      {plan.features.map((feat) => (
                        <li key={feat} className="leading-relaxed">
                          {feat}
                        </li>
                      ))}
                    </ul>
                  </div>

                  <div className="mt-6 pt-2">
                    {isAuthenticated ? (
                      <Link
                        href="/dash"
                        className="flex w-full items-center justify-center rounded-xl border border-zinc-200 bg-zinc-100 px-4 py-2.5 text-xs font-medium text-zinc-900 transition-colors hover:bg-zinc-200 dark:border-white/10 dark:bg-white/[0.04] dark:text-white dark:hover:bg-white/[0.08]"
                      >
                        Manage in Dashboard
                      </Link>
                    ) : (
                      <GoogleSignInButton
                        configured={data.googleOAuthConfigured}
                        label="Get Started"
                        variant={
                          plan.slug === 'professional' ? 'primary' : 'secondary'
                        }
                      />
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* FAQ Section */}
        <section id="faq" className="border-t border-zinc-200/80 py-20 dark:border-white/[0.08]">
          <div className="mx-auto max-w-3xl px-6">
            <h2 className="font-display text-2xl font-semibold tracking-tight text-zinc-950 dark:text-white sm:text-3xl">
              04. Frequently asked questions
            </h2>
            <Accordion.Root type="single" collapsible className="mt-8 space-y-3">
              {FAQ_ITEMS.map((item, idx) => (
                <Accordion.Item
                  key={item.q}
                  value={`faq-${idx}`}
                  className="overflow-hidden rounded-xl border border-zinc-200 bg-white shadow-xs dark:border-white/[0.08] dark:bg-[#111114] dark:shadow-none"
                >
                  <Accordion.Header>
                    <Accordion.Trigger className="group flex w-full items-center justify-between gap-4 px-5 py-4 text-left text-sm font-medium text-zinc-900 transition-colors hover:text-zinc-950 dark:text-zinc-100 dark:hover:text-white">
                      <span>{item.q}</span>
                      <ChevronDown className="h-4 w-4 shrink-0 text-zinc-500 transition-transform duration-200 group-data-[state=open]:rotate-180 dark:text-zinc-400" />
                    </Accordion.Trigger>
                  </Accordion.Header>
                  <Accordion.Content className="px-5 pb-4 text-sm leading-relaxed text-zinc-600 dark:text-zinc-400">
                    {item.a}
                  </Accordion.Content>
                </Accordion.Item>
              ))}
            </Accordion.Root>
          </div>
        </section>
      </main>

      {/* Quiet Footer */}
      <footer className="border-t border-zinc-200/80 bg-[#F8FAFC] py-10 dark:border-white/[0.08] dark:bg-[#09090B]">
        <div className="mx-auto flex max-w-6xl flex-col items-start justify-between gap-6 px-6 sm:flex-row sm:items-center">
          <div className="flex items-center gap-4 text-xs text-zinc-500">
            <BrandMark name={data.platformName} logoUrl={data.logoUrl} />
            <span aria-hidden="true">·</span>
            <span>© {new Date().getFullYear()} {data.platformName}</span>
          </div>
          <div className="flex items-center gap-6 text-xs text-zinc-600 dark:text-zinc-400">
            <Link href="/privacy" className="transition-colors hover:text-zinc-950 dark:hover:text-white">
              Privacy Policy
            </Link>
            <Link href="/terms" className="transition-colors hover:text-zinc-950 dark:hover:text-white">
              Terms of Service
            </Link>
          </div>
        </div>
      </footer>
    </div>
  );
}
