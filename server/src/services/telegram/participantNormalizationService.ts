import type {
  ParticipantRetrievalSource,
  ParticipantRole,
  UpsertParticipantInput,
} from '../../repositories/participantRepository.ts';
import { normalizeTelegramUserId } from '../../utils/telegramId.ts';

export interface RawTelegramParticipantInput {
  id: unknown;
  username?: string | null;
  firstName?: string | null;
  role?: string | null;
}

export interface NormalizedParticipantBatch {
  validRecords: UpsertParticipantInput[];
  returnedCount: number;
  uniqueInBatchCount: number;
  duplicateInBatchCount: number;
  invalidCount: number;
}

function normalizeParticipantRole(rawRole: string | null | undefined): ParticipantRole {
  const lower = (rawRole || '').trim().toLowerCase();
  if (lower === 'creator' || lower === 'owner') return 'creator';
  if (lower === 'administrator' || lower === 'admin') return 'administrator';
  return 'member';
}

function normalizeDisplayUsername(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const cleaned = raw.trim().replace(/^@+/, '');
  if (!cleaned) return null;
  return `@${cleaned.slice(0, 128)}`;
}

function normalizeDisplayFirstName(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const cleaned = raw.replace(/[\u0000-\u001F\u007F]/g, '').trim();
  return cleaned ? cleaned.slice(0, 180) : null;
}

export function normalizeParticipantBatch(
  rawList: RawTelegramParticipantInput[],
  source: ParticipantRetrievalSource,
  alreadySeenIds?: Set<string>,
): NormalizedParticipantBatch {
  const validRecords: UpsertParticipantInput[] = [];
  const batchSeen = new Set<string>();
  let duplicateInBatchCount = 0;
  let invalidCount = 0;

  for (const item of rawList) {
    const normalizedId = normalizeTelegramUserId(item?.id);
    if (!normalizedId) {
      invalidCount += 1;
      continue;
    }

    if (batchSeen.has(normalizedId) || alreadySeenIds?.has(normalizedId)) {
      duplicateInBatchCount += 1;
      continue;
    }

    batchSeen.add(normalizedId);
    validRecords.push({
      telegramUserId: normalizedId,
      username: normalizeDisplayUsername(item.username),
      firstName: normalizeDisplayFirstName(item.firstName),
      role: normalizeParticipantRole(item.role),
      retrievalSource: source,
      isExportable: true,
    });
  }

  return {
    validRecords,
    returnedCount: rawList.length,
    uniqueInBatchCount: validRecords.length,
    duplicateInBatchCount,
    invalidCount,
  };
}
