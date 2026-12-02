'use client';

import React, { useMemo, useState } from 'react';
import * as Slider from '@radix-ui/react-slider';
import * as Switch from '@radix-ui/react-switch';
import { Download, Loader2, Radio, Search, Users } from 'lucide-react';
import { useToast } from '@/components/providers/ToastProvider';
import { ApiError, apiRequest } from '@/lib/api';
import type { CommunityInfo } from './types';

export function ChannelInspectorSection({
  onCommunityInspected,
}: {
  onCommunityInspected?: (community: CommunityInfo) => void;
}) {
  const { notify } = useToast();
  const [usernameInput, setUsernameInput] = useState('');
  const [includeAdmins, setIncludeAdmins] = useState(false);
  const [loading, setLoading] = useState(false);
  const [community, setCommunity] = useState<CommunityInfo | null>(null);
  const [processAll, setProcessAll] = useState(true);
  const [selectedCount, setSelectedCount] = useState(1);
  const [exporting, setExporting] = useState(false);

  const availableIds = useMemo(() => {
    if (!community) return [];
    const list: string[] = [];
    if (includeAdmins && community.administrators) {
      for (const adm of community.administrators) {
        if (/^\d{5,20}$/.test(adm.id)) {
          list.push(adm.id);
        }
      }
    }
    return list;
  }, [community, includeAdmins]);

  const maxSliderRecords =
    availableIds.length > 0
      ? availableIds.length
      : community?.memberCount && community.memberCount > 0
        ? community.memberCount
        : 1;

  const sliderStep =
    maxSliderRecords <= 100
      ? 1
      : maxSliderRecords <= 1000
        ? 10
        : maxSliderRecords <= 10000
          ? 50
          : 250;

  const handleInspect = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!usernameInput.trim()) return;
    setLoading(true);
    try {
      const res = await apiRequest<{ community: CommunityInfo }>(
        '/api/telegram/inspect',
        {
          method: 'POST',
          body: JSON.stringify({
            username: usernameInput.trim(),
            includeAdmins,
          }),
        },
      );
      setCommunity(res.community);
      const initialMax =
        res.community.administrators?.length ||
        res.community.memberCount ||
        1;
      setSelectedCount(initialMax);
      onCommunityInspected?.(res.community);
      notify({
        variant: 'success',
        title: 'Channel information retrieved',
        description: `Loaded verified metadata for ${res.community.username}.`,
      });
    } catch (err) {
      notify({
        variant: 'error',
        title: 'Inspection failed',
        description:
          err instanceof ApiError
            ? err.message
            : 'Unable to retrieve channel information.',
      });
    } finally {
      setLoading(false);
    }
  };

  const handleExportCsv = async () => {
    if (availableIds.length === 0) {
      notify({
        variant: 'info',
        title: 'No authorized numeric IDs available to export',
        description:
          'Enable "Include administrator information" when inspecting a community where the Bot API exposes administrator IDs, or upload an authorized CSV in Member Data Management.',
      });
      return;
    }

    setExporting(true);
    try {
      const limit = processAll ? availableIds.length : Math.min(selectedCount, availableIds.length);
      const res = await fetch('/api/export/ids', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
        },
        credentials: 'include',
        body: JSON.stringify({
          ids: availableIds,
          limit,
        }),
      });

      if (!res.ok) {
        const errJson = (await res.json()) as { error?: string };
        throw new Error(errJson.error || 'CSV export failed');
      }

      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'ids.csv';
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);

      notify({
        variant: 'success',
        title: 'ids.csv downloaded',
        description: `Streamed ${limit} validated numeric record(s).`,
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

  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-display text-2xl font-semibold tracking-tight text-white">
          Telegram Channel Information
        </h1>
        <p className="mt-1 text-sm text-zinc-400">
          Inspect public channels and groups via the official Telegram Bot API and configure authorized exports.
        </p>
      </div>

      <form
        onSubmit={handleInspect}
        className="rounded-2xl border border-white/[0.08] bg-[#111114] p-6 space-y-5"
      >
        <div className="grid gap-4 sm:grid-cols-12 sm:items-end">
          <div className="sm:col-span-8">
            <label
              htmlFor="channel-username-input"
              className="block text-xs font-medium text-zinc-300"
            >
              Public Telegram Username
            </label>
            <div className="relative mt-1.5">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-zinc-500" />
              <input
                id="channel-username-input"
                type="text"
                required
                value={usernameInput}
                onChange={(e) => setUsernameInput(e.target.value)}
                placeholder="@channelname"
                className="w-full rounded-xl border border-white/10 bg-[#09090B] py-2.5 pl-9 pr-3 text-sm text-white placeholder-zinc-600 focus:border-blue-500 focus:outline-none"
              />
            </div>
          </div>
          <div className="sm:col-span-4">
            <button
              type="submit"
              disabled={loading}
              className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-blue-600 px-4 py-2.5 text-sm font-medium text-white transition-colors hover:bg-blue-500 disabled:opacity-60 whitespace-nowrap"
            >
              {loading ? (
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

        <div className="flex items-center justify-between gap-4 border-t border-white/[0.06] pt-4">
          <div>
            <p className="text-xs font-medium text-zinc-200">
              Include administrator information in authorized export
            </p>
            <p className="mt-0.5 text-xs text-zinc-500">
              Retrieves official administrator IDs when permitted by Telegram for this community.
            </p>
          </div>
          <Switch.Root
            checked={includeAdmins}
            onCheckedChange={setIncludeAdmins}
            aria-label="Include administrator information"
            className="relative h-6 w-11 shrink-0 cursor-pointer rounded-full border border-white/10 bg-zinc-800 transition-colors data-[state=checked]:bg-blue-600"
          >
            <Switch.Thumb className="block h-5 w-5 translate-x-0.5 rounded-full bg-white transition-transform data-[state=checked]:translate-x-5" />
          </Switch.Root>
        </div>
      </form>

      {community ? (
        <div className="space-y-6">
          {/* Information Card */}
          <div className="rounded-2xl border border-white/[0.08] bg-[#111114] p-6">
            <div className="flex flex-col gap-6 sm:flex-row sm:items-start">
              <div className="relative flex h-20 w-20 shrink-0 items-center justify-center overflow-hidden rounded-2xl border border-white/10 bg-zinc-900">
                {community.photoUrl ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={community.photoUrl}
                    alt={community.title}
                    referrerPolicy="no-referrer"
                    className="h-full w-full object-cover"
                  />
                ) : (
                  <span className="font-display text-2xl font-semibold text-zinc-300">
                    {community.title.slice(0, 1).toUpperCase()}
                  </span>
                )}
              </div>

              <div className="min-w-0 flex-1">
                <h2 className="font-display text-xl font-semibold text-white">
                  {community.title}
                </h2>
                <p className="mt-0.5 font-mono-tabular text-sm text-blue-400">
                  {community.username}
                </p>
                {community.description && (
                  <p className="mt-3 text-sm leading-relaxed text-zinc-300">
                    {community.description}
                  </p>
                )}

                <dl className="mt-5 grid grid-cols-2 gap-4 border-t border-white/[0.08] pt-4 sm:grid-cols-4">
                  <div>
                    <dt className="text-xs text-zinc-500">Type</dt>
                    <dd className="mt-1 text-sm font-medium capitalize text-zinc-100">
                      {community.type}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-xs text-zinc-500">Member Count</dt>
                    <dd className="mt-1 font-mono-tabular text-sm font-medium text-zinc-100">
                      {community.memberCount !== null
                        ? community.memberCount.toLocaleString()
                        : 'Unavailable'}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-xs text-zinc-500">Chat ID</dt>
                    <dd className="mt-1 font-mono-tabular text-sm font-medium text-zinc-100">
                      {community.telegramChatId}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-xs text-zinc-500">Bot Invite Access</dt>
                    <dd className="mt-1 text-sm font-medium text-zinc-100">
                      {community.canInviteUsers ? 'Authorized' : 'Public Read Only'}
                    </dd>
                  </div>
                </dl>
              </div>
            </div>
          </div>

          {/* Member Selection Preferences + Fixed-Width Slider + Streaming Export */}
          <div className="rounded-2xl border border-white/[0.08] bg-[#111114] p-6 space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div>
                <h3 className="font-display text-base font-semibold text-white">
                  Export Scope Preferences
                </h3>
                <p className="mt-0.5 text-xs text-zinc-400">
                  Authorized numeric IDs found: <span className="font-mono-tabular text-zinc-200">{availableIds.length}</span>
                </p>
              </div>
              <button
                type="button"
                onClick={handleExportCsv}
                disabled={exporting || availableIds.length === 0}
                className="inline-flex items-center gap-2 rounded-xl bg-emerald-600 px-4 py-2.5 text-xs font-medium text-white transition-colors hover:bg-emerald-500 disabled:opacity-50 whitespace-nowrap"
              >
                {exporting ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Download className="h-3.5 w-3.5" />
                )}
                <span>Download ids.csv</span>
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-6 border-t border-white/[0.06] pt-4">
              <div className="flex items-center gap-3">
                <Switch.Root
                  checked={processAll}
                  onCheckedChange={setProcessAll}
                  aria-label="Process all eligible records"
                  className="relative h-6 w-11 shrink-0 cursor-pointer rounded-full border border-white/10 bg-zinc-800 transition-colors data-[state=checked]:bg-blue-600"
                >
                  <Switch.Thumb className="block h-5 w-5 translate-x-0.5 rounded-full bg-white transition-transform data-[state=checked]:translate-x-5" />
                </Switch.Root>
                <span className="text-xs font-medium text-zinc-200">
                  Process all eligible records
                </span>
              </div>

              {!processAll && (
                <div className="flex flex-wrap items-center gap-4">
                  <div className="w-64 sm:w-72">
                    <Slider.Root
                      value={[Math.min(selectedCount, maxSliderRecords)]}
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
                      aria-label="Desired record count"
                      className="relative flex h-5 w-full touch-none select-none items-center"
                    >
                      <Slider.Track className="relative h-1.5 w-full grow overflow-hidden rounded-full bg-zinc-800">
                        <Slider.Range className="absolute h-full bg-blue-500" />
                      </Slider.Track>
                      <Slider.Thumb className="block h-4 w-4 rounded-full border border-white/20 bg-white shadow focus:outline-none focus:ring-2 focus:ring-blue-500" />
                    </Slider.Root>
                  </div>
                  <span className="font-mono-tabular text-xs text-zinc-200">
                    {Math.min(selectedCount, maxSliderRecords).toLocaleString()} /{' '}
                    {maxSliderRecords.toLocaleString()} records
                  </span>
                </div>
              )}
            </div>
          </div>
        </div>
      ) : (
        <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-white/[0.12] bg-[#111114]/60 px-6 py-14 text-center">
          <Users className="h-8 w-8 text-zinc-500" />
          <p className="mt-3 text-sm font-medium text-zinc-200">
            No community inspected yet
          </p>
          <p className="mt-1 max-w-md text-xs leading-relaxed text-zinc-500">
            Enter any public Telegram @username above to retrieve verified channel metadata via the official Bot API.
          </p>
        </div>
      )}
    </div>
  );
}
