'use client';

import React, { useEffect, useState } from 'react';
import * as Switch from '@radix-ui/react-switch';
import {
  CheckCircle2,
  Loader2,
  Pause,
  Play,
  RefreshCw,
  Square,
  Trash2,
  Upload,
  UserCheck,
  UserX,
} from 'lucide-react';
import { useToast } from '@/components/providers/ToastProvider';
import { ApiError, apiRequest } from '@/lib/api';
import type {
  CampaignRecord,
  CommunityInfo,
  ImportedFileSummary,
  ImportRowPreview,
  JoinRequestItem,
} from './types';

export function AddMembersSection({
  files,
  onFilesUpdated,
}: {
  files: ImportedFileSummary[];
  onFilesUpdated: () => void;
}) {
  const { notify } = useToast();

  // Step 1: Destination
  const [destUsername, setDestUsername] = useState('');
  const [validatingDest, setValidatingDest] = useState(false);
  const [destination, setDestination] = useState<CommunityInfo | null>(null);

  // Step 2: CSV Upload / Select
  const [selectedFileId, setSelectedFileId] = useState('');
  const [uploadingCsv, setUploadingCsv] = useState(false);
  const [uploadedFile, setUploadedFile] = useState<ImportedFileSummary | null>(
    null,
  );
  const [previewRows, setPreviewRows] = useState<ImportRowPreview[]>([]);

  // Step 3: Campaign Config
  const [campaignName, setCampaignName] = useState('');
  const [messageTemplate, setMessageTemplate] = useState(
    'You are invited to request access to our Telegram community.',
  );
  const [delaySeconds, setDelaySeconds] = useState(3);
  const [maxSize, setMaxSize] = useState(50);
  const [createsJoinRequest, setCreatesJoinRequest] = useState(true);
  const [creatingCampaign, setCreatingCampaign] = useState(false);

  // Step 4: Active Campaigns & Join Requests
  const [campaigns, setCampaigns] = useState<CampaignRecord[]>([]);
  const [joinRequests, setJoinRequests] = useState<JoinRequestItem[]>([]);
  const [loadingWorkflow, setLoadingWorkflow] = useState(true);

  const loadWorkflowData = async () => {
    try {
      const [cmpRes, jrRes] = await Promise.all([
        apiRequest<{ campaigns: CampaignRecord[] }>('/api/campaigns'),
        apiRequest<{ joinRequests: JoinRequestItem[] }>('/api/join-requests'),
      ]);
      setCampaigns(cmpRes.campaigns);
      setJoinRequests(jrRes.joinRequests);
    } catch {
      // handled gracefully
    } finally {
      setLoadingWorkflow(false);
    }
  };

  useEffect(() => {
    let active = true;
    Promise.all([
      apiRequest<{ campaigns: CampaignRecord[] }>('/api/campaigns'),
      apiRequest<{ joinRequests: JoinRequestItem[] }>('/api/join-requests'),
    ])
      .then(([cmpRes, jrRes]) => {
        if (!active) return;
        setCampaigns(cmpRes.campaigns);
        setJoinRequests(jrRes.joinRequests);
      })
      .catch(() => {
        // handled gracefully
      })
      .finally(() => {
        if (active) setLoadingWorkflow(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const handleValidateDestination = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!destUsername.trim()) return;
    setValidatingDest(true);
    try {
      const res = await apiRequest<{ community: CommunityInfo }>(
        '/api/telegram/inspect',
        {
          method: 'POST',
          body: JSON.stringify({ username: destUsername.trim() }),
        },
      );
      setDestination(res.community);
      notify({
        variant: 'success',
        title: 'Destination community validated',
        description: `${res.community.title} (${res.community.username})`,
      });
    } catch (err) {
      notify({
        variant: 'error',
        title: 'Destination validation failed',
        description:
          err instanceof ApiError
            ? err.message
            : 'Unable to validate destination channel.',
      });
    } finally {
      setValidatingDest(false);
    }
  };

  const handleCsvFileChange = async (
    e: React.ChangeEvent<HTMLInputElement>,
  ) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploadingCsv(true);
    try {
      const formData = new FormData();
      formData.append('file', file);
      const res = await apiRequest<{
        file: ImportedFileSummary;
        previewRows: ImportRowPreview[];
      }>('/api/files/import', {
        method: 'POST',
        body: formData,
      });
      setUploadedFile(res.file);
      setSelectedFileId(res.file.id);
      setPreviewRows(res.previewRows);
      setMaxSize(Math.max(1, res.file.validRows));
      onFilesUpdated();
      notify({
        variant: 'success',
        title: 'CSV parsed and validated',
        description: `${res.file.validRows} valid, ${res.file.invalidRows} invalid, ${res.file.duplicateRows} duplicate.`,
      });
    } catch (err) {
      notify({
        variant: 'error',
        title: 'CSV import failed',
        description:
          err instanceof ApiError ? err.message : 'Unable to parse CSV file.',
      });
    } finally {
      setUploadingCsv(false);
    }
  };

  const handleSelectExistingFile = async (fileId: string) => {
    setSelectedFileId(fileId);
    if (!fileId) {
      setUploadedFile(null);
      setPreviewRows([]);
      return;
    }
    try {
      const res = await apiRequest<{
        file: ImportedFileSummary;
        rows: ImportRowPreview[];
      }>(`/api/files/${fileId}/preview?page=1&pageSize=30`);
      setUploadedFile(res.file);
      setPreviewRows(res.rows);
      setMaxSize(Math.max(1, res.file.validRows));
    } catch {
      // ignore
    }
  };

  const handleRemoveInvalid = async () => {
    if (!uploadedFile) return;
    try {
      const res = await apiRequest<{
        file: ImportedFileSummary;
        previewRows: ImportRowPreview[];
      }>(`/api/files/${uploadedFile.id}/remove-invalid`, {
        method: 'POST',
      });
      setUploadedFile(res.file);
      setPreviewRows(res.previewRows);
      onFilesUpdated();
      notify({
        variant: 'success',
        title: 'Invalid and duplicate rows removed',
      });
    } catch (err) {
      notify({
        variant: 'error',
        title: 'Cleanup failed',
        description: err instanceof ApiError ? err.message : 'Error cleaning file.',
      });
    }
  };

  const handleCreateCampaign = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!destination || !selectedFileId) {
      notify({
        variant: 'error',
        title: 'Complete steps 1 and 2 first',
        description: 'Validate a destination community and select a CSV file.',
      });
      return;
    }
    setCreatingCampaign(true);
    try {
      const created = await apiRequest<{ campaign: CampaignRecord }>(
        '/api/campaigns',
        {
          method: 'POST',
          body: JSON.stringify({
            communityId: destination.id,
            fileId: selectedFileId,
            name: campaignName.trim(),
            messageTemplate: messageTemplate.trim(),
            delaySeconds: Math.max(2, delaySeconds),
            maxSize,
            createsJoinRequest,
          }),
        },
      );

      await apiRequest(`/api/campaigns/${created.campaign.id}/start`, {
        method: 'POST',
      });

      setCampaignName('');
      await loadWorkflowData();
      notify({
        variant: 'success',
        title: 'Invitation campaign started',
        description: 'Links are scheduled using the official Bot API.',
      });
    } catch (err) {
      notify({
        variant: 'error',
        title: 'Campaign creation failed',
        description:
          err instanceof ApiError
            ? err.message
            : 'Unable to create campaign.',
      });
    } finally {
      setCreatingCampaign(false);
    }
  };

  const handleCampaignControl = async (
    id: string,
    action: 'start' | 'pause' | 'resume' | 'cancel',
  ) => {
    try {
      await apiRequest(`/api/campaigns/${id}/${action}`, { method: 'POST' });
      await loadWorkflowData();
      notify({
        variant: 'info',
        title: `Campaign ${action}ed`,
      });
    } catch (err) {
      notify({
        variant: 'error',
        title: 'Action failed',
        description: err instanceof ApiError ? err.message : 'Unable to update campaign.',
      });
    }
  };

  const handleJoinRequestDecision = async (
    id: string,
    decision: 'approve' | 'decline',
  ) => {
    try {
      await apiRequest(`/api/join-requests/${id}/${decision}`, {
        method: 'POST',
      });
      await loadWorkflowData();
      notify({
        variant: 'success',
        title:
          decision === 'approve'
            ? 'Join request approved'
            : 'Join request declined',
      });
    } catch (err) {
      notify({
        variant: 'error',
        title: 'Telegram API error',
        description:
          err instanceof ApiError
            ? err.message
            : 'Unable to process join request.',
      });
    }
  };

  return (
    <div className="space-y-8">
      <div>
        <h1 className="font-display text-2xl font-semibold tracking-tight text-white">
          Add Members
        </h1>
        <p className="mt-1 text-sm text-zinc-400">
          Coordinate opt-in Bot API invitation links and manage incoming join requests for your Telegram community.
        </p>
      </div>

      {/* Step 1: Destination Channel */}
      <section className="rounded-2xl border border-white/[0.08] bg-[#111114] p-6">
        <div className="flex items-center justify-between gap-4">
          <h2 className="font-display text-base font-semibold text-white">
            Step 1. Destination Channel or Group
          </h2>
          {destination && (
            <button
              type="button"
              onClick={() => setDestination(null)}
              className="text-xs font-medium text-blue-400 hover:text-blue-300"
            >
              Change destination
            </button>
          )}
        </div>

        {!destination ? (
          <form
            onSubmit={handleValidateDestination}
            className="mt-4 flex flex-col gap-3 sm:flex-row"
          >
            <input
              type="text"
              required
              value={destUsername}
              onChange={(e) => setDestUsername(e.target.value)}
              placeholder="@mychannel"
              aria-label="Destination channel username"
              className="flex-1 rounded-xl border border-white/10 bg-[#09090B] px-3.5 py-2.5 text-sm text-white placeholder-zinc-600 focus:border-blue-500 focus:outline-none"
            />
            <button
              type="submit"
              disabled={validatingDest}
              className="inline-flex items-center justify-center gap-2 rounded-xl bg-blue-600 px-5 py-2.5 text-sm font-medium text-white transition-colors hover:bg-blue-500 disabled:opacity-60 whitespace-nowrap"
            >
              {validatingDest ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <span>Validate Destination</span>
              )}
            </button>
          </form>
        ) : (
          <div className="mt-4 flex items-center gap-4 rounded-xl border border-white/[0.08] bg-[#09090B] p-4">
            <div className="flex h-12 w-12 shrink-0 items-center justify-center overflow-hidden rounded-xl border border-white/10 bg-zinc-900">
              {destination.photoUrl ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={destination.photoUrl}
                  alt={destination.title}
                  referrerPolicy="no-referrer"
                  className="h-full w-full object-cover"
                />
              ) : (
                <span className="font-display text-base font-semibold text-zinc-200">
                  {destination.title.slice(0, 1).toUpperCase()}
                </span>
              )}
            </div>
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-semibold text-white">
                {destination.title}
              </p>
              <p className="font-mono-tabular text-xs text-blue-400">
                {destination.username}
              </p>
            </div>
            <div className="text-right">
              <p className="text-[11px] text-zinc-500">Members</p>
              <p className="font-mono-tabular text-sm font-medium text-zinc-100">
                {destination.memberCount !== null
                  ? destination.memberCount.toLocaleString()
                  : '—'}
              </p>
            </div>
          </div>
        )}
      </section>

      {/* Step 2: CSV Upload */}
      <section className="rounded-2xl border border-white/[0.08] bg-[#111114] p-6 space-y-5">
        <h2 className="font-display text-base font-semibold text-white">
          Step 2. Upload or Select Authorized Member CSV
        </h2>

        <div className="grid gap-4 sm:grid-cols-2">
          <label className="flex cursor-pointer items-center justify-center gap-2.5 rounded-xl border border-dashed border-white/15 bg-[#09090B] px-4 py-4 text-xs font-medium text-zinc-300 transition-colors hover:border-blue-500/50 hover:text-white">
            {uploadingCsv ? (
              <Loader2 className="h-4 w-4 animate-spin text-blue-400" />
            ) : (
              <Upload className="h-4 w-4 text-blue-400" />
            )}
            <span>Upload UTF-8 CSV (ids.csv)</span>
            <input
              type="file"
              accept=".csv,.txt,text/csv,text/plain"
              onChange={handleCsvFileChange}
              className="sr-only"
            />
          </label>

          <div>
            <select
              value={selectedFileId}
              onChange={(e) => handleSelectExistingFile(e.target.value)}
              aria-label="Select existing imported CSV file"
              className="h-full w-full rounded-xl border border-white/10 bg-[#09090B] px-3.5 py-3 text-xs text-zinc-200 focus:border-blue-500 focus:outline-none"
            >
              <option value="">Select a previously uploaded CSV...</option>
              {files.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.originalFilename} ({f.validRows} valid)
                </option>
              ))}
            </select>
          </div>
        </div>

        {uploadedFile && (
          <div className="space-y-4 border-t border-white/[0.06] pt-4">
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <div className="rounded-xl border border-white/[0.06] bg-[#09090B] p-3">
                <p className="text-[11px] text-zinc-500">Total Records</p>
                <p className="mt-1 font-mono-tabular text-lg font-semibold text-white">
                  {uploadedFile.totalRows}
                </p>
              </div>
              <div className="rounded-xl border border-white/[0.06] bg-[#09090B] p-3">
                <p className="text-[11px] text-zinc-500">Valid Records</p>
                <p className="mt-1 font-mono-tabular text-lg font-semibold text-emerald-400">
                  {uploadedFile.validRows}
                </p>
              </div>
              <div className="rounded-xl border border-white/[0.06] bg-[#09090B] p-3">
                <p className="text-[11px] text-zinc-500">Invalid Records</p>
                <p className="mt-1 font-mono-tabular text-lg font-semibold text-rose-400">
                  {uploadedFile.invalidRows}
                </p>
              </div>
              <div className="rounded-xl border border-white/[0.06] bg-[#09090B] p-3">
                <p className="text-[11px] text-zinc-500">Duplicates</p>
                <p className="mt-1 font-mono-tabular text-lg font-semibold text-amber-400">
                  {uploadedFile.duplicateRows}
                </p>
              </div>
            </div>

            {(uploadedFile.invalidRows > 0 || uploadedFile.duplicateRows > 0) && (
              <div className="flex items-center justify-between rounded-xl border border-amber-500/20 bg-amber-500/5 px-4 py-3">
                <p className="text-xs text-amber-200">
                  Remove invalid and duplicate rows before starting a campaign.
                </p>
                <button
                  type="button"
                  onClick={handleRemoveInvalid}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-amber-500/20 px-3 py-1.5 text-xs font-medium text-amber-200 hover:bg-amber-500/30 whitespace-nowrap"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  <span>Remove invalid records</span>
                </button>
              </div>
            )}

            {previewRows.length > 0 && (
              <div className="max-h-56 overflow-auto rounded-xl border border-white/[0.06]">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-white/[0.06] bg-[#0D0D10] text-zinc-400">
                    <tr>
                      <th className="px-3 py-2 font-medium">Row</th>
                      <th className="px-3 py-2 font-medium">Identifier</th>
                      <th className="px-3 py-2 font-medium">Validation Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/[0.04]">
                    {previewRows.slice(0, 20).map((row) => (
                      <tr key={`${row.rowNumber}-${row.rawValue}`} className="hover:bg-white/[0.02]">
                        <td className="px-3 py-2 font-mono-tabular text-zinc-500">
                          {row.rowNumber}
                        </td>
                        <td className="px-3 py-2 font-mono-tabular text-zinc-200">
                          {row.rawValue}
                        </td>
                        <td className="px-3 py-2">
                          {row.isValid && !row.isDuplicate ? (
                            <span className="text-emerald-400">Valid</span>
                          ) : (
                            <span className="text-rose-400">
                              {row.validationError || 'Invalid'}
                            </span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}
      </section>

      {/* Step 3: Invitation Configuration */}
      <form
        onSubmit={handleCreateCampaign}
        className="rounded-2xl border border-white/[0.08] bg-[#111114] p-6 space-y-5"
      >
        <h2 className="font-display text-base font-semibold text-white">
          Step 3. Invitation Configuration
        </h2>

        <div className="grid gap-4 sm:grid-cols-3">
          <div className="sm:col-span-1">
            <label
              htmlFor="cmp-name"
              className="block text-xs font-medium text-zinc-300"
            >
              Campaign Name
            </label>
            <input
              id="cmp-name"
              type="text"
              required
              value={campaignName}
              onChange={(e) => setCampaignName(e.target.value)}
              placeholder="Q4 Community Onboarding"
              className="mt-1.5 w-full rounded-xl border border-white/10 bg-[#09090B] px-3 py-2 text-sm text-white placeholder-zinc-600 focus:border-blue-500 focus:outline-none"
            />
          </div>

          <div>
            <label
              htmlFor="cmp-delay"
              className="block text-xs font-medium text-zinc-300"
            >
              Processing Delay (min 2s)
            </label>
            <input
              id="cmp-delay"
              type="number"
              min={2}
              max={3600}
              required
              value={delaySeconds}
              onChange={(e) => setDelaySeconds(Math.max(2, Number(e.target.value)))}
              className="mt-1.5 w-full rounded-xl border border-white/10 bg-[#09090B] px-3 py-2 font-mono-tabular text-sm text-white focus:border-blue-500 focus:outline-none"
            />
          </div>

          <div>
            <label
              htmlFor="cmp-size"
              className="block text-xs font-medium text-zinc-300"
            >
              Maximum Campaign Size
            </label>
            <input
              id="cmp-size"
              type="number"
              min={1}
              max={50000}
              required
              value={maxSize}
              onChange={(e) => setMaxSize(Math.max(1, Number(e.target.value)))}
              className="mt-1.5 w-full rounded-xl border border-white/10 bg-[#09090B] px-3 py-2 font-mono-tabular text-sm text-white focus:border-blue-500 focus:outline-none"
            />
          </div>
        </div>

        <div>
          <label
            htmlFor="cmp-message"
            className="block text-xs font-medium text-zinc-300"
          >
            Invitation Message Context
          </label>
          <textarea
            id="cmp-message"
            rows={2}
            required
            value={messageTemplate}
            onChange={(e) => setMessageTemplate(e.target.value)}
            className="mt-1.5 w-full rounded-xl border border-white/10 bg-[#09090B] px-3 py-2 text-sm text-white focus:border-blue-500 focus:outline-none"
          />
        </div>

        <div className="flex flex-wrap items-center justify-between gap-4 border-t border-white/[0.06] pt-4">
          <div className="flex items-center gap-3">
            <Switch.Root
              checked={createsJoinRequest}
              onCheckedChange={setCreatesJoinRequest}
              aria-label="Enable join requests"
              className="relative h-6 w-11 shrink-0 cursor-pointer rounded-full border border-white/10 bg-zinc-800 transition-colors data-[state=checked]:bg-blue-600"
            >
              <Switch.Thumb className="block h-5 w-5 translate-x-0.5 rounded-full bg-white transition-transform data-[state=checked]:translate-x-5" />
            </Switch.Root>
            <span className="text-xs text-zinc-300">
              Enable Telegram Join Request approval gate on generated links
            </span>
          </div>

          <button
            type="submit"
            disabled={creatingCampaign}
            className="inline-flex items-center gap-2 rounded-xl bg-blue-600 px-5 py-2.5 text-sm font-medium text-white transition-colors hover:bg-blue-500 disabled:opacity-60 whitespace-nowrap"
          >
            {creatingCampaign ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Play className="h-4 w-4" />
            )}
            <span>Start Invitation Campaign</span>
          </button>
        </div>
      </form>

      {/* Step 4: Active Campaigns & Join Requests */}
      <section className="space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="font-display text-base font-semibold text-white">
            Step 4. Campaign Progress & Join Requests
          </h2>
          <button
            type="button"
            onClick={() => void loadWorkflowData()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-[#111114] px-3 py-1.5 text-xs text-zinc-300 hover:text-white"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            <span>Refresh</span>
          </button>
        </div>

        {loadingWorkflow ? (
          <div className="h-28 animate-pulse rounded-2xl border border-white/[0.08] bg-[#111114]" />
        ) : campaigns.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-white/[0.1] bg-[#111114]/60 p-8 text-center text-xs text-zinc-500">
            No invitation campaigns created yet. Complete steps 1 through 3 above to launch your first campaign.
          </div>
        ) : (
          <div className="space-y-4">
            {campaigns.map((c) => (
              <div
                key={c.id}
                className="rounded-2xl border border-white/[0.08] bg-[#111114] p-5"
              >
                <div className="flex flex-wrap items-start justify-between gap-4">
                  <div>
                    <h3 className="font-display text-sm font-semibold text-white">
                      {c.name}
                    </h3>
                    <p className="mt-0.5 text-xs text-zinc-400">
                      {c.communityUsername} · {c.fileName} · Status:{' '}
                      <span className="font-medium capitalize text-blue-400">
                        {c.status}
                      </span>
                    </p>
                    {c.lastError && (
                      <p className="mt-1.5 text-xs text-rose-400">
                        Last error: {c.lastError}
                      </p>
                    )}
                  </div>
                  <div className="flex items-center gap-2">
                    {c.status === 'running' && (
                      <button
                        type="button"
                        onClick={() => void handleCampaignControl(c.id, 'pause')}
                        className="inline-flex items-center gap-1 rounded-lg border border-white/10 px-3 py-1.5 text-xs text-zinc-200 hover:bg-white/5"
                      >
                        <Pause className="h-3.5 w-3.5" />
                        <span>Pause</span>
                      </button>
                    )}
                    {(c.status === 'paused' || c.status === 'draft') && (
                      <button
                        type="button"
                        onClick={() => void handleCampaignControl(c.id, 'resume')}
                        className="inline-flex items-center gap-1 rounded-lg bg-blue-600 px-3 py-1.5 text-xs text-white hover:bg-blue-500"
                      >
                        <Play className="h-3.5 w-3.5" />
                        <span>Resume</span>
                      </button>
                    )}
                    {c.status !== 'completed' && c.status !== 'canceled' && (
                      <button
                        type="button"
                        onClick={() => void handleCampaignControl(c.id, 'cancel')}
                        className="inline-flex items-center gap-1 rounded-lg border border-rose-500/30 px-3 py-1.5 text-xs text-rose-300 hover:bg-rose-500/10"
                      >
                        <Square className="h-3 w-3" />
                        <span>Cancel</span>
                      </button>
                    )}
                  </div>
                </div>

                <dl className="mt-4 grid grid-cols-2 gap-3 border-t border-white/[0.06] pt-4 text-xs sm:grid-cols-4 lg:grid-cols-7">
                  <div>
                    <dt className="text-zinc-500">Eligible</dt>
                    <dd className="mt-1 font-mono-tabular font-medium text-white">
                      {c.totalEligible}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-zinc-500">Generated</dt>
                    <dd className="mt-1 font-mono-tabular font-medium text-white">
                      {c.invitationsGenerated}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-zinc-500">Delivered</dt>
                    <dd className="mt-1 font-mono-tabular font-medium text-white">
                      {c.linksDelivered}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-zinc-500">Join Requests</dt>
                    <dd className="mt-1 font-mono-tabular font-medium text-blue-400">
                      {c.joinRequestsReceived}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-zinc-500">Approved</dt>
                    <dd className="mt-1 font-mono-tabular font-medium text-emerald-400">
                      {c.approvedRequests}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-zinc-500">Declined</dt>
                    <dd className="mt-1 font-mono-tabular font-medium text-amber-400">
                      {c.declinedRequests}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-zinc-500">Failed</dt>
                    <dd className="mt-1 font-mono-tabular font-medium text-rose-400">
                      {c.failedOperations}
                    </dd>
                  </div>
                </dl>
              </div>
            ))}
          </div>
        )}

        {/* Incoming Join Requests Table */}
        <div className="rounded-2xl border border-white/[0.08] bg-[#111114] p-6">
          <h3 className="font-display text-sm font-semibold text-white">
            Incoming Join Requests
          </h3>
          {joinRequests.length === 0 ? (
            <p className="mt-3 text-xs text-zinc-500">
              No join requests received from Telegram webhook updates yet.
            </p>
          ) : (
            <div className="mt-4 overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-white/[0.08] text-zinc-400">
                  <tr>
                    <th className="py-2 pr-4 font-medium">User</th>
                    <th className="py-2 pr-4 font-medium">Community</th>
                    <th className="py-2 pr-4 font-medium">Status</th>
                    <th className="py-2 text-right font-medium">Review</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/[0.04]">
                  {joinRequests.map((jr) => (
                    <tr key={jr.id}>
                      <td className="py-2.5 pr-4">
                        <span className="font-medium text-zinc-100">
                          {[jr.firstName, jr.lastName].filter(Boolean).join(' ') ||
                            jr.telegramUserId}
                        </span>
                        <span className="ml-2 font-mono-tabular text-zinc-500">
                          {jr.username || jr.telegramUserId}
                        </span>
                      </td>
                      <td className="py-2.5 pr-4 text-zinc-300">
                        {jr.communityUsername}
                      </td>
                      <td className="py-2.5 pr-4 capitalize text-zinc-300">
                        {jr.status}
                      </td>
                      <td className="py-2.5 text-right">
                        {jr.status === 'pending' ? (
                          <div className="inline-flex gap-2">
                            <button
                              type="button"
                              onClick={() =>
                                void handleJoinRequestDecision(jr.id, 'approve')
                              }
                              className="inline-flex items-center gap-1 rounded-lg bg-emerald-600/20 px-2.5 py-1 text-emerald-300 hover:bg-emerald-600/30"
                            >
                              <UserCheck className="h-3.5 w-3.5" />
                              <span>Approve</span>
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                void handleJoinRequestDecision(jr.id, 'decline')
                              }
                              className="inline-flex items-center gap-1 rounded-lg bg-rose-600/20 px-2.5 py-1 text-rose-300 hover:bg-rose-600/30"
                            >
                              <UserX className="h-3.5 w-3.5" />
                              <span>Decline</span>
                            </button>
                          </div>
                        ) : (
                          <span className="inline-flex items-center gap-1 text-zinc-500">
                            <CheckCircle2 className="h-3.5 w-3.5" />
                            <span>Reviewed</span>
                          </span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
