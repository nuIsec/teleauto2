import { and, asc, eq } from 'drizzle-orm';
import type { DatabaseConnection } from '../database/index.ts';
import {
  directMemberCampaigns,
  directMemberTargets,
  telegramAccounts,
  telegramCommunities,
} from '../database/schema.ts';
import {
  getMtprotoManager,
  type MtprotoClientManager,
} from '../integrations/telegram/mtprotoClient.ts';
import { DirectCampaignRepository } from '../repositories/directCampaignRepository.ts';
import { redactSensitiveText } from '../utils/errors.ts';
import { logStructured } from '../utils/logger.ts';

export class DirectMemberWorker {
  private readonly conn: DatabaseConnection;
  private readonly mtprotoManager: MtprotoClientManager;
  private readonly repo: DirectCampaignRepository;
  private timer: NodeJS.Timeout | null = null;
  private isTicking = false;
  private shuttingDown = false;

  constructor(
    conn: DatabaseConnection,
    options?: {
      mtprotoManager?: MtprotoClientManager;
    },
  ) {
    this.conn = conn;
    this.mtprotoManager = options?.mtprotoManager ?? getMtprotoManager(conn);
    this.repo = new DirectCampaignRepository(conn);
  }

  start(pollIntervalMs = 1500): void {
    if (this.timer) return;
    void this.recoverInterruptedCampaigns().catch((err) => {
      logStructured('error', 'direct_worker_recovery_error', {
        error: err instanceof Error ? err.message : String(err),
      });
    });
    this.timer = setInterval(() => {
      void this.tick();
    }, pollIntervalMs);
    logStructured('info', 'direct_worker_started', { pollIntervalMs });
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
    logStructured('info', 'direct_worker_stopped');
  }

  async recoverInterruptedCampaigns(): Promise<number> {
    return this.repo.recoverInterruptedCampaigns(Date.now());
  }

  async tick(): Promise<void> {
    if (this.isTicking || this.shuttingDown) return;
    this.isTicking = true;
    try {
      const dueIds = await this.repo.findDueCampaignIds(Date.now(), 3);
      for (const campaignId of dueIds) {
        if (this.shuttingDown) break;
        await this.processNextTargetForCampaign(campaignId);
      }
    } catch (err) {
      logStructured('error', 'direct_worker_tick_error', {
        error: err instanceof Error ? err.message : String(err),
      });
    } finally {
      this.isTicking = false;
    }
  }

  async processNextTargetForCampaign(campaignId: string): Promise<boolean> {
    const now = Date.now();
    const [campaign] = await this.conn.db
      .select()
      .from(directMemberCampaigns)
      .where(eq(directMemberCampaigns.id, campaignId))
      .limit(1);

    if (!campaign) return false;
    if (campaign.status !== 'running' && campaign.status !== 'rate_limited') {
      return false;
    }
    if (
      campaign.status === 'rate_limited' &&
      typeof campaign.floodWaitUntil === 'number' &&
      campaign.floodWaitUntil > now
    ) {
      return false;
    }

    if (campaign.processedCount >= campaign.maxSize) {
      await this.conn.db
        .update(directMemberCampaigns)
        .set({
          status: 'completed',
          completedAt: now,
          nextProcessAt: null,
          floodWaitUntil: null,
          updatedAt: now,
        })
        .where(eq(directMemberCampaigns.id, campaign.id));
      return false;
    }

    const [nextTarget] = await this.conn.db
      .select()
      .from(directMemberTargets)
      .where(
        and(
          eq(directMemberTargets.campaignId, campaign.id),
          eq(directMemberTargets.status, 'pending'),
        ),
      )
      .orderBy(asc(directMemberTargets.position))
      .limit(1);

    if (!nextTarget) {
      await this.conn.db
        .update(directMemberCampaigns)
        .set({
          status: 'completed',
          completedAt: now,
          nextProcessAt: null,
          floodWaitUntil: null,
          updatedAt: now,
        })
        .where(eq(directMemberCampaigns.id, campaign.id));
      return false;
    }

    const [community] = await this.conn.db
      .select()
      .from(telegramCommunities)
      .where(
        and(
          eq(telegramCommunities.id, campaign.communityId),
          eq(telegramCommunities.userId, campaign.userId),
        ),
      )
      .limit(1);

    if (!community) {
      await this.conn.db
        .update(directMemberCampaigns)
        .set({
          status: 'failed',
          lastError: 'Destination community record no longer exists.',
          nextProcessAt: null,
          updatedAt: now,
        })
        .where(eq(directMemberCampaigns.id, campaign.id));
      return false;
    }

    const [account] = await this.conn.db
      .select({
        id: telegramAccounts.id,
        accountStatus: telegramAccounts.accountStatus,
      })
      .from(telegramAccounts)
      .where(
        and(
          eq(telegramAccounts.id, campaign.telegramAccountId),
          eq(telegramAccounts.userId, campaign.userId),
        ),
      )
      .limit(1);

    if (!account || account.accountStatus !== 'active') {
      await this.conn.db
        .update(directMemberCampaigns)
        .set({
          status: 'paused',
          lastError: 'Selected Telegram account is no longer active.',
          nextProcessAt: null,
          updatedAt: now,
        })
        .where(eq(directMemberCampaigns.id, campaign.id));
      return false;
    }

    const res = await this.mtprotoManager.addMemberToCommunityWithAccount({
      userId: campaign.userId,
      accountId: campaign.telegramAccountId,
      target: community.username,
      telegramUserId: nextTarget.telegramUserId,
    });

    const finishedAt = Date.now();
    const delayMs = Math.max(2, campaign.delaySeconds) * 1000;
    const safeErrorMsg = res.message ? redactSensitiveText(res.message) : null;

    return await this.conn.db.transaction(async (tx) => {
      // Re-check current campaign status inside transaction so pause/cancel during RPC is preserved
      const [latest] = await tx
        .select()
        .from(directMemberCampaigns)
        .where(eq(directMemberCampaigns.id, campaign.id))
        .limit(1);

      if (!latest) return false;
      const adminInterrupted =
        latest.status === 'canceled' || latest.status === 'paused';

      if (res.outcome === 'rate_limited') {
        const waitSec = Math.max(5, res.retryAfterSeconds ?? 60);
        const waitUntil = finishedAt + waitSec * 1000;

        if (res.pauseCampaign) {
          await tx
            .update(directMemberTargets)
            .set({
              status: 'rate_limited',
              errorCode: res.code,
              errorMessage: safeErrorMsg,
              processedAt: finishedAt,
            })
            .where(eq(directMemberTargets.id, nextTarget.id));

          await tx
            .update(directMemberCampaigns)
            .set({
              processedCount: latest.processedCount + 1,
              rateLimitedCount: latest.rateLimitedCount + 1,
              status: adminInterrupted ? latest.status : 'paused',
              floodWaitUntil: waitUntil,
              nextProcessAt: null,
              lastError: safeErrorMsg,
              updatedAt: finishedAt,
            })
            .where(eq(directMemberCampaigns.id, campaign.id));
          return false;
        }

        // Reschedule pending target after Telegram FloodWait window
        await tx
          .update(directMemberTargets)
          .set({
            errorCode: res.code,
            errorMessage: safeErrorMsg,
          })
          .where(eq(directMemberTargets.id, nextTarget.id));

        await tx
          .update(directMemberCampaigns)
          .set({
            status: adminInterrupted ? latest.status : 'rate_limited',
            floodWaitUntil: waitUntil,
            nextProcessAt: adminInterrupted ? null : waitUntil,
            lastError: safeErrorMsg,
            updatedAt: finishedAt,
          })
          .where(eq(directMemberCampaigns.id, campaign.id));
        return false;
      }

      await tx
        .update(directMemberTargets)
        .set({
          status: res.outcome,
          errorCode: res.outcome === 'added' ? null : res.code,
          errorMessage: res.outcome === 'added' ? null : safeErrorMsg,
          processedAt: finishedAt,
        })
        .where(eq(directMemberTargets.id, nextTarget.id));

      const newProcessed = latest.processedCount + 1;
      const reachedLimit = newProcessed >= latest.maxSize;

      let nextStatus = latest.status;
      let nextProcessAt: number | null = latest.nextProcessAt;
      let completedAt = latest.completedAt;

      if (!adminInterrupted) {
        if (res.fatalForCampaign) {
          nextStatus = res.code === 'SESSION_REVOKED' ? 'failed' : 'paused';
          nextProcessAt = null;
        } else if (reachedLimit) {
          nextStatus = 'completed';
          completedAt = finishedAt;
          nextProcessAt = null;
        } else {
          nextStatus = 'running';
          nextProcessAt = finishedAt + delayMs;
        }
      }

      await tx
        .update(directMemberCampaigns)
        .set({
          processedCount: newProcessed,
          addedCount: latest.addedCount + (res.outcome === 'added' ? 1 : 0),
          alreadyMemberCount:
            latest.alreadyMemberCount + (res.outcome === 'already_member' ? 1 : 0),
          skippedPrivacyCount:
            latest.skippedPrivacyCount + (res.outcome === 'skipped_privacy' ? 1 : 0),
          notEligibleCount:
            latest.notEligibleCount + (res.outcome === 'not_eligible' ? 1 : 0),
          failedCount: latest.failedCount + (res.outcome === 'failed' ? 1 : 0),
          status: nextStatus,
          completedAt,
          nextProcessAt,
          floodWaitUntil: null,
          lastError:
            res.outcome === 'failed' || res.fatalForCampaign ? safeErrorMsg : null,
          updatedAt: finishedAt,
        })
        .where(eq(directMemberCampaigns.id, campaign.id));

      return !adminInterrupted && nextStatus === 'running';
    });
  }
}
