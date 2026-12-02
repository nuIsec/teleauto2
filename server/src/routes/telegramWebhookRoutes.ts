import { Router } from 'express';
import { eq, sql } from 'drizzle-orm';
import { generateId, getDatabase } from '../database/index.ts';
import {
  invitationCampaigns,
  joinRequests,
  telegramCommunities,
} from '../database/schema.ts';
import { resolveTelegramCredentials } from '../integrations/telegram.ts';
import { timingSafeEqualStr } from '../utils/crypto.ts';
import { logStructured } from '../utils/logger.ts';

interface TelegramWebhookUpdate {
  update_id?: number;
  chat_join_request?: {
    chat: {
      id: number;
      title?: string;
      username?: string;
    };
    from: {
      id: number;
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
      id: number;
    };
    new_chat_member?: {
      status?: string;
      user?: {
        id: number;
      };
    };
  };
}

export function createTelegramWebhookRouter(): Router {
  const router = Router();

  router.post('/telegram/webhook', (req, res) => {
    const conn = getDatabase();
    const { webhookSecret } = resolveTelegramCredentials(conn);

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
        const chatIdStr = String(jr.chat.id);
        const community = conn.db
          .select()
          .from(telegramCommunities)
          .where(eq(telegramCommunities.telegramChatId, chatIdStr))
          .get();

        if (community) {
          let matchedCampaignId: string | null = null;
          if (jr.invite_link?.invite_link) {
            const eventRow = conn.sqlite
              .prepare(
                'SELECT campaign_id FROM invitation_events WHERE invite_link = ? LIMIT 1',
              )
              .get(jr.invite_link.invite_link) as
              | { campaign_id: string }
              | undefined;
            if (eventRow) {
              matchedCampaignId = eventRow.campaign_id;
            }
          }

          conn.sqlite.transaction(() => {
            conn.db
              .insert(joinRequests)
              .values({
                id: generateId('jr'),
                campaignId: matchedCampaignId,
                communityId: community.id,
                telegramUserId: String(jr.from.id),
                username: jr.from.username ? `@${jr.from.username}` : null,
                firstName: jr.from.first_name ?? null,
                lastName: jr.from.last_name ?? null,
                inviteLink: jr.invite_link?.invite_link ?? null,
                status: 'pending',
                requestedAt: jr.date * 1000,
                createdAt: now,
              })
              .run();

            if (matchedCampaignId) {
              conn.db
                .update(invitationCampaigns)
                .set({
                  joinRequestsReceived: sql`${invitationCampaigns.joinRequestsReceived} + 1`,
                  linksDelivered: sql`${invitationCampaigns.linksDelivered} + 1`,
                  updatedAt: now,
                })
                .where(eq(invitationCampaigns.id, matchedCampaignId))
                .run();
            }
          })();
        }
      }

      if (update.chat_member?.new_chat_member?.status === 'member') {
        logStructured('info', 'telegram_member_joined_confirmed', {
          chatId: String(update.chat_member.chat.id),
          userId: String(update.chat_member.new_chat_member.user?.id || ''),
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
