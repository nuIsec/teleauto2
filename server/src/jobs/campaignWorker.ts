import { and, asc, eq, isNull, lte, notInArray } from 'drizzle-orm';
import { generateId, type DatabaseConnection } from '../database/index.ts';
import {
  importRecords,
  invitationCampaigns,
  invitationEvents,
  telegramCommunities,
} from '../database/schema.ts';
import {
  TelegramBotClient,
  TelegramServiceError,
} from '../integrations/telegram.ts';
import { logStructured } from '../utils/logger.ts';

export class CampaignWorker {
  private readonly conn: DatabaseConnection;
  private timer: NodeJS.Timeout | null = null;
  private isTicking = false;
  private shuttingDown = false;
  private readonly botClientFactory?: (conn: DatabaseConnection) => TelegramBotClient;

  constructor(
    conn: DatabaseConnection,
    options?: {
      botClientFactory?: (conn: DatabaseConnection) => TelegramBotClient;
    },
  ) {
    this.conn = conn;
    this.botClientFactory = options?.botClientFactory;
  }

  start(pollIntervalMs = 1500): void {
    if (this.timer) return;
    this.recoverInterruptedCampaigns();
    this.timer = setInterval(() => {
      void this.tick();
    }, pollIntervalMs);
    logStructured('info', 'campaign_worker_started', { pollIntervalMs });
  }

  async stop(): Promise<void> {
    this.shuttingDown = true;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    const deadline = Date.now() + 5000;
    while (this.isTicking && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 100));
    }
    logStructured('info', 'campaign_worker_stopped');
  }

  recoverInterruptedCampaigns(): number {
    const now = Date.now();
    const res = this.conn.db
      .update(invitationCampaigns)
      .set({
        nextProcessAt: now,
        updatedAt: now,
      })
      .where(
        and(
          eq(invitationCampaigns.status, 'running'),
          isNull(invitationCampaigns.completedAt),
        ),
      )
      .run();
    return res.changes;
  }

  async tick(): Promise<void> {
    if (this.isTicking || this.shuttingDown) return;
    this.isTicking = true;
    try {
      const now = Date.now();
      const dueCampaigns = this.conn.db
        .select()
        .from(invitationCampaigns)
        .where(
          and(
            eq(invitationCampaigns.status, 'running'),
            lte(invitationCampaigns.nextProcessAt, now),
          ),
        )
        .orderBy(asc(invitationCampaigns.nextProcessAt))
        .limit(3)
        .all();

      for (const campaign of dueCampaigns) {
        if (this.shuttingDown) break;
        await this.processNextRecordForCampaign(campaign.id);
      }
    } catch (err) {
      logStructured('error', 'campaign_worker_tick_error', {
        error: err instanceof Error ? err.message : String(err),
      });
    } finally {
      this.isTicking = false;
    }
  }

  async processNextRecordForCampaign(campaignId: string): Promise<boolean> {
    const now = Date.now();
    const campaign = this.conn.db
      .select()
      .from(invitationCampaigns)
      .where(eq(invitationCampaigns.id, campaignId))
      .get();

    if (!campaign || campaign.status !== 'running') {
      return false;
    }

    if (campaign.processedCount >= campaign.maxSize) {
      this.conn.db
        .update(invitationCampaigns)
        .set({
          status: 'completed',
          completedAt: now,
          nextProcessAt: null,
          updatedAt: now,
        })
        .where(eq(invitationCampaigns.id, campaign.id))
        .run();
      return false;
    }

    const processedRows = this.conn.db
      .select({ targetIdentifier: invitationEvents.targetIdentifier })
      .from(invitationEvents)
      .where(eq(invitationEvents.campaignId, campaign.id))
      .all();

    const processedSet = processedRows.map((r) => r.targetIdentifier);

    const nextRecordQuery = processedSet.length > 0
      ? this.conn.db
          .select()
          .from(importRecords)
          .where(
            and(
              eq(importRecords.fileId, campaign.fileId),
              eq(importRecords.isValid, true),
              eq(importRecords.isDuplicate, false),
              notInArray(importRecords.normalizedId, processedSet),
            ),
          )
          .orderBy(asc(importRecords.rowNumber))
          .limit(1)
          .get()
      : this.conn.db
          .select()
          .from(importRecords)
          .where(
            and(
              eq(importRecords.fileId, campaign.fileId),
              eq(importRecords.isValid, true),
              eq(importRecords.isDuplicate, false),
            ),
          )
          .orderBy(asc(importRecords.rowNumber))
          .limit(1)
          .get();

    if (!nextRecordQuery || !nextRecordQuery.normalizedId) {
      this.conn.db
        .update(invitationCampaigns)
        .set({
          status: 'completed',
          completedAt: now,
          nextProcessAt: null,
          updatedAt: now,
        })
        .where(eq(invitationCampaigns.id, campaign.id))
        .run();
      return false;
    }

    const community = this.conn.db
      .select()
      .from(telegramCommunities)
      .where(eq(telegramCommunities.id, campaign.communityId))
      .get();

    if (!community) {
      this.conn.db
        .update(invitationCampaigns)
        .set({
          status: 'failed',
          lastError: 'Destination community record no longer exists.',
          nextProcessAt: null,
          updatedAt: now,
        })
        .where(eq(invitationCampaigns.id, campaign.id))
        .run();
      return false;
    }

    const client = this.botClientFactory
      ? this.botClientFactory(this.conn)
      : new TelegramBotClient(this.conn);

    const delayMs = Math.max(2, campaign.delaySeconds) * 1000;
    const targetId = nextRecordQuery.normalizedId;

    try {
      const linkResult = await client.createInviteLink({
        chatId: community.telegramChatId,
        name: `${campaign.name.slice(0, 18)} #${campaign.processedCount + 1}`,
        createsJoinRequest: campaign.createsJoinRequest,
        memberLimit: campaign.createsJoinRequest ? undefined : 1,
        userId: campaign.userId,
      });

      this.conn.sqlite.transaction(() => {
        this.conn.db
          .insert(invitationEvents)
          .values({
            id: generateId('ievt'),
            campaignId: campaign.id,
            targetIdentifier: targetId,
            inviteLink: linkResult.invite_link,
            status: 'link_created',
            processedAt: Date.now(),
            createdAt: Date.now(),
          })
          .run();

        const newProcessed = campaign.processedCount + 1;
        const reachedLimit = newProcessed >= campaign.maxSize;

        this.conn.db
          .update(invitationCampaigns)
          .set({
            processedCount: newProcessed,
            invitationsGenerated: campaign.invitationsGenerated + 1,
            status: reachedLimit ? 'completed' : 'running',
            completedAt: reachedLimit ? Date.now() : null,
            nextProcessAt: reachedLimit ? null : Date.now() + delayMs,
            lastError: null,
            updatedAt: Date.now(),
          })
          .where(eq(invitationCampaigns.id, campaign.id))
          .run();
      })();
      return true;
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Telegram invite link error';
      const retryAfterSec =
        err instanceof TelegramServiceError ? err.retryAfterSeconds : undefined;

      if (retryAfterSec && retryAfterSec > 0) {
        this.conn.db
          .update(invitationCampaigns)
          .set({
            lastError: `Telegram rate limit: waiting ${retryAfterSec}s`,
            nextProcessAt: Date.now() + retryAfterSec * 1000,
            updatedAt: Date.now(),
          })
          .where(eq(invitationCampaigns.id, campaign.id))
          .run();
        return false;
      }

      this.conn.sqlite.transaction(() => {
        this.conn.db
          .insert(invitationEvents)
          .values({
            id: generateId('ievt'),
            campaignId: campaign.id,
            targetIdentifier: targetId,
            inviteLink: null,
            status: 'failed',
            errorMessage: message,
            processedAt: Date.now(),
            createdAt: Date.now(),
          })
          .run();

        const newProcessed = campaign.processedCount + 1;
        const shouldPause = err instanceof TelegramServiceError && (err.statusCode === 401 || err.statusCode === 403 || err.statusCode === 503);
        const reachedLimit = newProcessed >= campaign.maxSize;

        this.conn.db
          .update(invitationCampaigns)
          .set({
            processedCount: newProcessed,
            failedOperations: campaign.failedOperations + 1,
            status: shouldPause ? 'paused' : reachedLimit ? 'completed' : 'running',
            completedAt: !shouldPause && reachedLimit ? Date.now() : null,
            nextProcessAt: shouldPause || reachedLimit ? null : Date.now() + delayMs,
            lastError: message,
            updatedAt: Date.now(),
          })
          .where(eq(invitationCampaigns.id, campaign.id))
          .run();
      })();
      return false;
    }
  }
}
