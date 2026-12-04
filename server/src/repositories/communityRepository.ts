import { and, desc, eq } from 'drizzle-orm';
import { generateId, type DatabaseConnection } from '../database/index.ts';
import { telegramCommunities } from '../database/schema.ts';

export interface UpsertCommunityInput {
  userId: string;
  telegramChatId: string;
  username: string;
  title: string;
  type: string;
  description: string | null;
  memberCount: number | null;
  photoFileId: string | null;
  botIsAdmin: boolean;
  canInviteUsers: boolean;
  accessStatus: string;
  participantVisibility: string;
  dataSource: string;
  restrictions: string[];
  rawMetaJson: string;
}

export class CommunityRepository {
  private readonly conn: DatabaseConnection;

  constructor(conn: DatabaseConnection) {
    this.conn = conn;
  }

  async findOwnedById(
    communityId: string,
    userId: string,
  ): Promise<typeof telegramCommunities.$inferSelect | null> {
    const [row] = await this.conn.db
      .select()
      .from(telegramCommunities)
      .where(
        and(
          eq(telegramCommunities.id, communityId),
          eq(telegramCommunities.userId, userId),
        ),
      )
      .limit(1);
    return row ?? null;
  }

  async listByUser(
    userId: string,
    limit = 50,
  ): Promise<Array<typeof telegramCommunities.$inferSelect>> {
    return this.conn.db
      .select()
      .from(telegramCommunities)
      .where(eq(telegramCommunities.userId, userId))
      .orderBy(desc(telegramCommunities.lastSyncedAt))
      .limit(limit);
  }

  async upsertCommunity(
    input: UpsertCommunityInput,
  ): Promise<typeof telegramCommunities.$inferSelect> {
    const now = Date.now();
    const [existing] = await this.conn.db
      .select()
      .from(telegramCommunities)
      .where(
        and(
          eq(telegramCommunities.userId, input.userId),
          eq(telegramCommunities.telegramChatId, input.telegramChatId),
        ),
      )
      .limit(1);

    const restrictionsJson = JSON.stringify(input.restrictions);

    if (existing) {
      await this.conn.db
        .update(telegramCommunities)
        .set({
          username: input.username,
          title: input.title,
          type: input.type,
          description: input.description,
          memberCount: input.memberCount,
          photoFileId: input.photoFileId,
          botIsAdmin: input.botIsAdmin,
          canInviteUsers: input.canInviteUsers,
          accessStatus: input.accessStatus,
          participantVisibility: input.participantVisibility,
          dataSource: input.dataSource,
          restrictionsJson,
          rawMetaJson: input.rawMetaJson,
          lastSyncedAt: now,
        })
        .where(eq(telegramCommunities.id, existing.id));

      const [reloaded] = await this.conn.db
        .select()
        .from(telegramCommunities)
        .where(eq(telegramCommunities.id, existing.id))
        .limit(1);
      return reloaded!;
    }

    const id = generateId('com');
    await this.conn.db.insert(telegramCommunities).values({
      id,
      userId: input.userId,
      telegramChatId: input.telegramChatId,
      username: input.username,
      title: input.title,
      type: input.type,
      description: input.description,
      memberCount: input.memberCount,
      photoFileId: input.photoFileId,
      botIsAdmin: input.botIsAdmin,
      canInviteUsers: input.canInviteUsers,
      accessStatus: input.accessStatus,
      participantVisibility: input.participantVisibility,
      dataSource: input.dataSource,
      restrictionsJson,
      rawMetaJson: input.rawMetaJson,
      lastSyncedAt: now,
      createdAt: now,
    });

    const [created] = await this.conn.db
      .select()
      .from(telegramCommunities)
      .where(eq(telegramCommunities.id, id))
      .limit(1);
    return created!;
  }

  async updateVisibilityStatus(params: {
    communityId: string;
    userId: string;
    accessStatus: string;
    participantVisibility: string;
    restrictions: string[];
  }): Promise<void> {
    await this.conn.db
      .update(telegramCommunities)
      .set({
        accessStatus: params.accessStatus,
        participantVisibility: params.participantVisibility,
        restrictionsJson: JSON.stringify(params.restrictions),
        lastSyncedAt: Date.now(),
      })
      .where(
        and(
          eq(telegramCommunities.id, params.communityId),
          eq(telegramCommunities.userId, params.userId),
        ),
      );
  }
}
