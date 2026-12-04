import { sanitizeTelegramUsername } from '../../utils/csv.ts';
import { TelegramServiceError } from './telegramErrors.ts';

export type CommunityEntityType = 'channel' | 'supergroup' | 'group' | 'unsupported';

export type CommunityAccessStatus =
  | 'accessible'
  | 'restricted'
  | 'inaccessible'
  | 'unsupported';

export type ParticipantVisibilityStatus =
  | 'visible'
  | 'admins_only'
  | 'hidden'
  | 'restricted'
  | 'unknown';

export interface ResolvedTelegramTarget {
  rawInput: string;
  normalizedUsername: string; // @handle
  lookupHandle: string; // without @
  sourceKind: 'username' | 'public_link';
}

/**
 * Resolves and validates public Telegram usernames and public t.me/telegram.me links.
 * Explicitly rejects private invite links (+hash, joinchat), numeric t.me/c links, and malformed usernames.
 */
export function resolveTelegramCommunityTarget(rawInput: string): ResolvedTelegramTarget {
  const trimmed = rawInput.trim();
  if (!trimmed) {
    throw new TelegramServiceError(
      'Provide a public Telegram username (e.g. @channelname) or public t.me link.',
      400,
      undefined,
      'INVALID_USERNAME',
    );
  }

  if (/^(?:https?:\/\/)?(?:www\.)?(?:t|telegram)\.me\/(?:\+|joinchat\/)/i.test(trimmed)) {
    throw new TelegramServiceError(
      'Private invite links (t.me/+... or joinchat) cannot be inspected directly. Enter a public @username or public t.me link.',
      400,
      undefined,
      'UNSUPPORTED_INVITE_LINK',
    );
  }

  if (/^(?:https?:\/\/)?(?:www\.)?(?:t|telegram)\.me\/c\//i.test(trimmed)) {
    throw new TelegramServiceError(
      'Private channel links (t.me/c/...) are not publicly resolvable. Enter a public @username.',
      400,
      undefined,
      'PRIVATE_LINK_UNSUPPORTED',
    );
  }

  const isUrl = /^(?:https?:\/\/)?(?:www\.)?(?:t|telegram)\.me\//i.test(trimmed);
  const sanitized = sanitizeTelegramUsername(trimmed);
  if (!sanitized) {
    throw new TelegramServiceError(
      'Username must be 4-32 characters starting with a letter (letters, numbers, underscores), such as @channelname or https://t.me/channelname.',
      400,
      undefined,
      'INVALID_USERNAME',
    );
  }

  return {
    rawInput: trimmed,
    normalizedUsername: sanitized,
    lookupHandle: sanitized.slice(1),
    sourceKind: isUrl ? 'public_link' : 'username',
  };
}

export function classifyCommunityVisibility(params: {
  entityType: CommunityEntityType;
  botIsAdmin: boolean;
  hasAdminRecords: boolean;
  canViewParticipantsMtproto?: boolean | null;
  participantsHiddenMtproto?: boolean | null;
  participantCountReported?: number | null;
  mtprotoConnected: boolean;
  errorCode?: string | null;
}): {
  accessStatus: CommunityAccessStatus;
  participantVisibility: ParticipantVisibilityStatus;
  restrictions: string[];
} {
  const restrictions: string[] = [];

  if (params.entityType === 'unsupported') {
    restrictions.push('Private user chats and unsupported entities cannot be inspected.');
    return {
      accessStatus: 'unsupported',
      participantVisibility: 'restricted',
      restrictions,
    };
  }

  if (params.errorCode === 'CHANNEL_PRIVATE') {
    restrictions.push('This community is private or requires membership.');
    return {
      accessStatus: 'inaccessible',
      participantVisibility: 'restricted',
      restrictions,
    };
  }

  if (params.participantsHiddenMtproto === true) {
    restrictions.push('Group administrators have enabled Telegram hidden-members protection.');
  }

  if (params.entityType === 'channel') {
    restrictions.push(
      'Telegram Bot API does not expose full channel subscriber lists; only metadata and authorized administrators (when permitted) are available.',
    );
  }

  if (!params.mtprotoConnected) {
    restrictions.push(
      'Bot API inspections cannot retrieve non-admin member lists. Link an authorized Telegram account for officially permitted participant queries.',
    );
  }

  if (params.canViewParticipantsMtproto === false || params.errorCode === 'CHAT_ADMIN_REQUIRED') {
    restrictions.push(
      'Telegram requires administrator privileges in this community to view participant lists.',
    );
  }

  if (params.participantsHiddenMtproto === true) {
    return {
      accessStatus: params.botIsAdmin ? 'accessible' : 'restricted',
      participantVisibility: 'hidden',
      restrictions,
    };
  }

  if (params.canViewParticipantsMtproto === true) {
    return {
      accessStatus: 'accessible',
      participantVisibility: 'visible',
      restrictions,
    };
  }

  if (params.canViewParticipantsMtproto === false || params.errorCode === 'CHAT_ADMIN_REQUIRED') {
    return {
      accessStatus: params.hasAdminRecords ? 'restricted' : 'restricted',
      participantVisibility: params.hasAdminRecords ? 'admins_only' : 'restricted',
      restrictions,
    };
  }

  if (params.hasAdminRecords) {
    return {
      accessStatus: 'accessible',
      participantVisibility: 'admins_only',
      restrictions,
    };
  }

  return {
    accessStatus: 'accessible',
    participantVisibility:
      params.participantCountReported !== null ? 'admins_only' : 'unknown',
    restrictions,
  };
}
