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
      username: null,
      firstName: null,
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
