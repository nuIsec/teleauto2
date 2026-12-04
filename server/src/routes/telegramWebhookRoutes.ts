import { Router } from 'express';
import { eq, sql } from 'drizzle-orm';
import { generateId, getDatabase } from '../database/index.ts';
import {
  invitationCampaigns,
  invitationEvents,
  joinRequests,
  telegramCommunities,
} from '../database/schema.ts';
import { resolveTelegramCredentials } from '../integrations/telegram.ts';
import { timingSafeEqualStr } from '../utils/crypto.ts';
import { logStructured } from '../utils/logger.ts';

import { bigIntLikeToString, normalizeTelegramChatId, normalizeTelegramUserId } from '../utils/telegramId.ts';

interface TelegramWebhookUpdate {
  update_id?: number;
  chat_join_request?: {
    chat: {
      id: number | string;
      title?: string;
      username?: string;
    };
    from: {
      id: number | string;
      first_name?: string;
      last_name?: string;
      username?: string;
    };
    date: number;
    invite_link?: {
      invite_link?: string;
      name?: string;
    };
  };
  chat_member?: {
    chat: {
      id: number | string;
    };
    new_chat_member?: {
      status?: string;
      user?: {
        id: number | string;
      };
    };
  };
}

export function createTelegramWebhookRouter(): Router {
  const router = Router();

  router.post('/telegram/webhook', async (req, res) => {
    const conn = await getDatabase();
    const { webhookSecret } = await resolveTelegramCredentials(conn);

    if (!webhookSecret) {
      res.status(503).json({ error: 'Telegram webhook secret is not configured.' });
      return;
    }

    const incomingSecret = req.headers['x-telegram-bot-api-secret-token'];
    if (
      typeof incomingSecret !== 'string' ||
      !timingSafeEqualStr(incomingSecret, webhookSecret)
    ) {
      res.status(401).json({ error: 'Invalid webhook secret.' });
      return;
    }

    const update = req.body as TelegramWebhookUpdate;
    const now = Date.now();

    try {
      if (update.chat_join_request) {
        const jr = update.chat_join_request;
        const chatIdStr =
          normalizeTelegramChatId(jr.chat.id) || bigIntLikeToString(jr.chat.id) || '';
        const fromUserId =
          normalizeTelegramUserId(jr.from.id) || bigIntLikeToString(jr.from.id) || '';

        const [community] = chatIdStr
          ? await conn.db
              .select()
              .from(telegramCommunities)
              .where(eq(telegramCommunities.telegramChatId, chatIdStr))
              .limit(1)
          : [];

        if (community && fromUserId) {
          let matchedCampaignId: string | null = null;
          if (jr.invite_link?.invite_link) {
            const [eventRow] = await conn.db
              .select({ campaignId: invitationEvents.campaignId })
              .from(invitationEvents)
              .where(eq(invitationEvents.inviteLink, jr.invite_link.invite_link))
              .limit(1);
            if (eventRow) {
              matchedCampaignId = eventRow.campaignId;
            }
          }

          await conn.db.transaction(async (tx) => {
            await tx.insert(joinRequests).values({
              id: generateId('jr'),
              campaignId: matchedCampaignId,
              communityId: community.id,
              telegramUserId: fromUserId,
              username: jr.from.username ? `@${jr.from.username}` : null,
              firstName: jr.from.first_name ?? null,
              lastName: jr.from.last_name ?? null,
              inviteLink: jr.invite_link?.invite_link ?? null,
              status: 'pending',
              requestedAt: jr.date * 1000,
              createdAt: now,
            });

            if (matchedCampaignId) {
              await tx
                .update(invitationCampaigns)
                .set({
                  joinRequestsReceived: sql`${invitationCampaigns.joinRequestsReceived} + 1`,
                  linksDelivered: sql`${invitationCampaigns.linksDelivered} + 1`,
                  updatedAt: now,
                })
                .where(eq(invitationCampaigns.id, matchedCampaignId));
            }
          });
        }
      }

      if (update.chat_member?.new_chat_member?.status === 'member') {
        logStructured('info', 'telegram_member_joined_confirmed', {
          chatId: bigIntLikeToString(update.chat_member.chat.id) || '',
          userId: bigIntLikeToString(update.chat_member.new_chat_member.user?.id) || '',
        });
      }

      res.json({ ok: true });
    } catch (err) {
      logStructured('error', 'telegram_webhook_error', {
        error: err instanceof Error ? err.message : String(err),
      });
      res.status(500).json({ error: 'Webhook processing error' });
    }
  });

  return router;
}
