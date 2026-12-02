import { Router } from 'express';
import multer from 'multer';
import { and, asc, desc, eq, gte, sql } from 'drizzle-orm';
import { z } from 'zod';
import { generateId, getDatabase } from '../database/index.ts';
import {
  auditLogs,
  importedFiles,
  importRecords,
  invitationCampaigns,
  invitationEvents,
  joinRequests,
  subscriptionPlans,
  supportTickets,
  telegramApiLogs,
  telegramCommunities,
  users,
} from '../database/schema.ts';
import { getPaymentProvider } from '../integrations/paymentProvider.ts';
import {
  TelegramBotClient,
  TelegramServiceError,
} from '../integrations/telegram.ts';
import {
  getClientIp,
  requireAuth,
  type RequestWithAuth,
} from '../middleware/security.ts';
import { logAudit } from '../services/securityService.ts';
import {
  checkSubscriptionAllowance,
  getUserSubscriptionSummary,
  getUserUsageMetrics,
} from '../services/subscriptionService.ts';
import {
  formatIdsCsv,
  parseCsvIdentifiers,
  sanitizeTelegramUsername,
} from '../utils/csv.ts';

function paramStr(val: string | string[] | undefined): string {
  return Array.isArray(val) ? (val[0] ?? '') : (val ?? '');
}

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 2 * 1024 * 1024, // 2MB max
    files: 1,
  },
  fileFilter: (_req, file, cb) => {
    const allowedName = /\.(csv|txt)$/i.test(file.originalname);
    const allowedMime =
      file.mimetype === 'text/csv' ||
      file.mimetype === 'text/plain' ||
      file.mimetype === 'application/csv' ||
      file.mimetype === 'application/vnd.ms-excel' ||
      file.mimetype === 'application/octet-stream';
    if (!allowedName && !allowedMime) {
      cb(new Error('Only .csv or .txt UTF-8 files are permitted.'));
      return;
    }
    cb(null, true);
  },
});

const inspectChannelSchema = z.object({
  username: z.string().trim().min(2).max(120),
  includeAdmins: z.boolean().optional().default(false),
});

const exportIdsSchema = z.object({
  ids: z.array(z.union([z.string(), z.number()])).min(1).max(100000),
  limit: z.number().int().min(1).max(100000).optional(),
});

const createCampaignSchema = z.object({
  communityId: z.string().trim().min(1),
  fileId: z.string().trim().min(1),
  name: z.string().trim().min(2).max(100),
  messageTemplate: z.string().trim().min(5).max(1000),
  delaySeconds: z.number().int().min(2).max(3600),
  maxSize: z.number().int().min(1).max(50000),
  createsJoinRequest: z.boolean().default(true),
});

const supportTicketSchema = z.object({
  subject: z.string().trim().min(3).max(160),
  category: z.enum(['general', 'telegram', 'billing', 'security']),
  priority: z.enum(['low', 'normal', 'high']).default('normal'),
  message: z.string().trim().min(10).max(4000),
});

const profileUpdateSchema = z.object({
  name: z.string().trim().min(2).max(100),
});

export function createUserRouter(): Router {
  const router = Router();
  router.use(requireAuth);

  router.get('/dash/overview', (req: RequestWithAuth, res) => {
    const conn = getDatabase();
    const userId = req.authUser!.id;

    const subscription = getUserSubscriptionSummary(conn, userId);
    const usage = getUserUsageMetrics(conn, userId);

    const totalImportedRow = conn.db
      .select({ count: sql<number>`count(*)` })
      .from(importRecords)
      .where(
        and(
          eq(importRecords.userId, userId),
          eq(importRecords.isValid, true),
          eq(importRecords.isDuplicate, false),
        ),
      )
      .get();

    const completedCampaignsRow = conn.db
      .select({ count: sql<number>`count(*)` })
      .from(invitationCampaigns)
      .where(
        and(
          eq(invitationCampaigns.userId, userId),
          eq(invitationCampaigns.status, 'completed'),
        ),
      )
      .get();

    const pendingJoinRequestsRow = conn.db
      .select({ count: sql<number>`count(*)` })
      .from(joinRequests)
      .innerJoin(
        telegramCommunities,
        eq(joinRequests.communityId, telegramCommunities.id),
      )
      .where(
        and(
          eq(telegramCommunities.userId, userId),
          eq(joinRequests.status, 'pending'),
        ),
      )
      .get();

    const recentActivity = conn.db
      .select()
      .from(auditLogs)
      .where(eq(auditLogs.actorUserId, userId))
      .orderBy(desc(auditLogs.createdAt))
      .limit(8)
      .all();

    // Build 7-day real activity chart from DB records
    const days: Array<{ date: string; imports: number; invitations: number }> = [];
    const now = new Date();
    for (let i = 6; i >= 0; i -= 1) {
      const dayStart = new Date(
        Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - i),
      );
      const dayEnd = dayStart.getTime() + 24 * 60 * 60 * 1000;
      const label = dayStart.toISOString().slice(5, 10);

      const impRow = conn.db
        .select({ count: sql<number>`count(*)` })
        .from(importRecords)
        .where(
          and(
            eq(importRecords.userId, userId),
            eq(importRecords.isValid, true),
            gte(importRecords.createdAt, dayStart.getTime()),
            sql`${importRecords.createdAt} < ${dayEnd}`,
          ),
        )
        .get();

      const invRow = conn.db
        .select({ count: sql<number>`count(*)` })
        .from(invitationEvents)
        .innerJoin(
          invitationCampaigns,
          eq(invitationEvents.campaignId, invitationCampaigns.id),
        )
        .where(
          and(
            eq(invitationCampaigns.userId, userId),
            gte(invitationEvents.createdAt, dayStart.getTime()),
            sql`${invitationEvents.createdAt} < ${dayEnd}`,
          ),
        )
        .get();

      days.push({
        date: label,
        imports: Number(impRow?.count ?? 0),
        invitations: Number(invRow?.count ?? 0),
      });
    }

    res.json({
      user: req.authUser,
      subscription,
      usage,
      stats: {
        totalImportedIds: Number(totalImportedRow?.count ?? 0),
        completedCampaigns: Number(completedCampaignsRow?.count ?? 0),
        pendingJoinRequests: Number(pendingJoinRequestsRow?.count ?? 0),
      },
      chartSeries: days,
      recentActivity,
    });
  });

  router.post('/telegram/inspect', async (req: RequestWithAuth, res) => {
    const parsed = inspectChannelSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Provide a valid Telegram channel or group username.' });
      return;
    }

    const sanitizedUsername = sanitizeTelegramUsername(parsed.data.username);
    if (!sanitizedUsername) {
      res.status(400).json({
        error: 'Username must be 4-32 characters (letters, numbers, underscores) such as @channelname.',
      });
      return;
    }

    const conn = getDatabase();
    const userId = req.authUser!.id;
    const quota = checkSubscriptionAllowance(conn, userId, 'channel_lookup');
    if (!quota.allowed) {
      res.status(403).json({ error: quota.reason });
      return;
    }

    try {
      const client = new TelegramBotClient(conn);
      const info = await client.inspectPublicCommunity(sanitizedUsername, {
        userId,
        includeAdmins: parsed.data.includeAdmins,
      });

      const now = Date.now();
      const existing = conn.db
        .select()
        .from(telegramCommunities)
        .where(
          and(
            eq(telegramCommunities.userId, userId),
            eq(telegramCommunities.telegramChatId, info.telegramChatId),
          ),
        )
        .get();

      let communityId: string;
      if (existing) {
        communityId = existing.id;
        conn.db
          .update(telegramCommunities)
          .set({
            username: info.username,
            title: info.title,
            type: info.type,
            description: info.description,
            memberCount: info.memberCount,
            photoFileId: info.photoFileId,
            botIsAdmin: info.botIsAdmin,
            canInviteUsers: info.canInviteUsers,
            rawMetaJson: JSON.stringify(info),
            lastSyncedAt: now,
          })
          .where(eq(telegramCommunities.id, existing.id))
          .run();
      } else {
        communityId = generateId('com');
        conn.db
          .insert(telegramCommunities)
          .values({
            id: communityId,
            userId,
            telegramChatId: info.telegramChatId,
            username: info.username,
            title: info.title,
            type: info.type,
            description: info.description,
            memberCount: info.memberCount,
            photoFileId: info.photoFileId,
            botIsAdmin: info.botIsAdmin,
            canInviteUsers: info.canInviteUsers,
            rawMetaJson: JSON.stringify(info),
            lastSyncedAt: now,
            createdAt: now,
          })
          .run();
      }

      logAudit(conn, {
        actorUserId: userId,
        action: 'inspect_telegram_community',
        resourceType: 'telegram_community',
        resourceId: communityId,
        ipAddress: getClientIp(req),
        details: { username: info.username },
      });

      res.json({
        community: {
          id: communityId,
          ...info,
          photoUrl: info.photoFileId
            ? `/api/telegram/photo/${encodeURIComponent(info.photoFileId)}`
            : null,
        },
      });
    } catch (err) {
      if (err instanceof TelegramServiceError) {
        res.status(err.statusCode).json({ error: err.message });
        return;
      }
      res.status(502).json({ error: 'Unable to retrieve Telegram community information.' });
    }
  });

  router.get('/telegram/communities', (req: RequestWithAuth, res) => {
    const conn = getDatabase();
    const list = conn.db
      .select()
      .from(telegramCommunities)
      .where(eq(telegramCommunities.userId, req.authUser!.id))
      .orderBy(desc(telegramCommunities.lastSyncedAt))
      .limit(50)
      .all()
      .map((c) => ({
        ...c,
        photoUrl: c.photoFileId
          ? `/api/telegram/photo/${encodeURIComponent(c.photoFileId)}`
          : null,
      }));
    res.json({ communities: list });
  });

  router.get('/telegram/photo/:fileId', async (req: RequestWithAuth, res) => {
    const fileId = paramStr(req.params.fileId);
    if (!fileId || !/^[a-zA-Z0-9_-]{8,200}$/.test(fileId)) {
      res.status(400).json({ error: 'Invalid media identifier.' });
      return;
    }
    const conn = getDatabase();
    try {
      const client = new TelegramBotClient(conn);
      const { buffer, contentType } = await client.getFileBytes(fileId);
      res.setHeader('Content-Type', contentType);
      res.setHeader('Cache-Control', 'private, max-age=3600');
      res.send(buffer);
    } catch {
      res.status(404).end();
    }
  });

  router.post('/export/ids', (req: RequestWithAuth, res) => {
    const parsed = exportIdsSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Provide at least one valid numeric ID to export.' });
      return;
    }

    const slice = parsed.data.limit
      ? parsed.data.ids.slice(0, parsed.data.limit)
      : parsed.data.ids;
    const { csv, exportedCount } = formatIdsCsv(slice);

    if (exportedCount === 0) {
      res.status(400).json({ error: 'No valid numeric Telegram IDs remained after validation.' });
      return;
    }

    const conn = getDatabase();
    logAudit(conn, {
      actorUserId: req.authUser!.id,
      action: 'export_ids_csv',
      resourceType: 'csv_export',
      ipAddress: getClientIp(req),
      details: { exportedCount },
    });

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="ids.csv"');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'no-store');
    res.status(200).send(csv);
  });

  router.get('/export/file/:fileId', (req: RequestWithAuth, res) => {
    const conn = getDatabase();
    const userId = req.authUser!.id;
    const file = conn.db
      .select()
      .from(importedFiles)
      .where(
        and(eq(importedFiles.id, paramStr(req.params.fileId)), eq(importedFiles.userId, userId)),
      )
      .get();

    if (!file) {
      res.status(404).json({ error: 'File not found.' });
      return;
    }

    const maxLimit = req.query.limit ? Number(req.query.limit) : undefined;
    const rows = conn.db
      .select({ normalizedId: importRecords.normalizedId })
      .from(importRecords)
      .where(
        and(
          eq(importRecords.fileId, file.id),
          eq(importRecords.isValid, true),
          eq(importRecords.isDuplicate, false),
        ),
      )
      .orderBy(asc(importRecords.rowNumber))
      .all();

    const ids = rows
      .map((r) => r.normalizedId)
      .filter((id): id is string => Boolean(id));
    const sliced =
      maxLimit && Number.isFinite(maxLimit) && maxLimit > 0
        ? ids.slice(0, maxLimit)
        : ids;

    const { csv, exportedCount } = formatIdsCsv(sliced);
    if (exportedCount === 0) {
      res.status(400).json({ error: 'No valid numeric IDs available to export.' });
      return;
    }

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="ids.csv"');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'no-store');
    res.status(200).send(csv);
  });

  router.get('/files', (req: RequestWithAuth, res) => {
    const conn = getDatabase();
    const page = Math.max(1, Number(req.query.page || 1));
    const pageSize = Math.min(50, Math.max(1, Number(req.query.pageSize || 20)));
    const offset = (page - 1) * pageSize;

    const files = conn.db
      .select()
      .from(importedFiles)
      .where(eq(importedFiles.userId, req.authUser!.id))
      .orderBy(desc(importedFiles.createdAt))
      .limit(pageSize)
      .offset(offset)
      .all();

    const totalRow = conn.db
      .select({ count: sql<number>`count(*)` })
      .from(importedFiles)
      .where(eq(importedFiles.userId, req.authUser!.id))
      .get();

    res.json({
      files,
      pagination: {
        page,
        pageSize,
        total: Number(totalRow?.count ?? 0),
      },
    });
  });

  router.post(
    '/files/import',
    upload.single('file'),
    (req: RequestWithAuth, res) => {
      const conn = getDatabase();
      const userId = req.authUser!.id;

      let content = '';
      let originalFilename = 'ids.csv';

      if (req.file) {
        content = req.file.buffer.toString('utf8');
        originalFilename = req.file.originalname.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 120);
      } else if (typeof req.body?.content === 'string') {
        content = req.body.content;
        originalFilename =
          typeof req.body.filename === 'string'
            ? req.body.filename.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 120)
            : 'pasted_ids.csv';
      } else {
        res.status(400).json({ error: 'Upload a UTF-8 CSV file containing numeric IDs.' });
        return;
      }

      const report = parseCsvIdentifiers(content);
      if (report.totalRows === 0) {
        res.status(400).json({ error: 'The uploaded CSV contains no data rows.' });
        return;
      }

      const quota = checkSubscriptionAllowance(
        conn,
        userId,
        'import_ids',
        report.validRows,
      );
      if (!quota.allowed) {
        res.status(403).json({ error: quota.reason });
        return;
      }

      const now = Date.now();
      const fileId = generateId('file');

      conn.sqlite.transaction(() => {
        conn.db
          .insert(importedFiles)
          .values({
            id: fileId,
            userId,
            originalFilename,
            totalRows: report.totalRows,
            validRows: report.validRows,
            invalidRows: report.invalidRows,
            duplicateRows: report.duplicateRows,
            status: 'ready',
            createdAt: now,
          })
          .run();

        const chunkSize = 250;
        for (let i = 0; i < report.rows.length; i += chunkSize) {
          const batch = report.rows.slice(i, i + chunkSize).map((row) => ({
            id: generateId('rec'),
            fileId,
            userId,
            rowNumber: row.rowNumber,
            rawValue: row.rawValue,
            normalizedId: row.normalizedId,
            isValid: row.isValid,
            isDuplicate: row.isDuplicate,
            validationError: row.validationError,
            createdAt: now,
          }));
          conn.db.insert(importRecords).values(batch).run();
        }

        logAudit(conn, {
          actorUserId: userId,
          action: 'import_csv_file',
          resourceType: 'imported_file',
          resourceId: fileId,
          ipAddress: getClientIp(req),
          details: {
            originalFilename,
            totalRows: report.totalRows,
            validRows: report.validRows,
          },
        });
      })();

      res.status(201).json({
        file: {
          id: fileId,
          originalFilename,
          totalRows: report.totalRows,
          validRows: report.validRows,
          invalidRows: report.invalidRows,
          duplicateRows: report.duplicateRows,
          createdAt: now,
        },
        previewRows: report.rows.slice(0, 100),
      });
    },
  );

  router.get('/files/:id/preview', (req: RequestWithAuth, res) => {
    const conn = getDatabase();
    const userId = req.authUser!.id;
    const file = conn.db
      .select()
      .from(importedFiles)
      .where(
        and(eq(importedFiles.id, paramStr(req.params.id)), eq(importedFiles.userId, userId)),
      )
      .get();

    if (!file) {
      res.status(404).json({ error: 'Imported file not found.' });
      return;
    }

    const page = Math.max(1, Number(req.query.page || 1));
    const pageSize = Math.min(100, Math.max(1, Number(req.query.pageSize || 50)));
    const offset = (page - 1) * pageSize;

    const rows = conn.db
      .select()
      .from(importRecords)
      .where(eq(importRecords.fileId, file.id))
      .orderBy(asc(importRecords.rowNumber))
      .limit(pageSize)
      .offset(offset)
      .all();

    res.json({ file, rows, pagination: { page, pageSize, total: file.totalRows } });
  });

  router.post('/files/:id/remove-invalid', (req: RequestWithAuth, res) => {
    const conn = getDatabase();
    const userId = req.authUser!.id;
    const file = conn.db
      .select()
      .from(importedFiles)
      .where(
        and(eq(importedFiles.id, paramStr(req.params.id)), eq(importedFiles.userId, userId)),
      )
      .get();

    if (!file) {
      res.status(404).json({ error: 'Imported file not found.' });
      return;
    }

    const updatedFile = conn.sqlite.transaction(() => {
      conn.sqlite
        .prepare(
          'DELETE FROM import_records WHERE file_id = ? AND (is_valid = 0 OR is_duplicate = 1)',
        )
        .run(file.id);

      const remaining = conn.db
        .select({ count: sql<number>`count(*)` })
        .from(importRecords)
        .where(eq(importRecords.fileId, file.id))
        .get();

      const validCount = Number(remaining?.count ?? 0);
      conn.db
        .update(importedFiles)
        .set({
          totalRows: validCount,
          validRows: validCount,
          invalidRows: 0,
          duplicateRows: 0,
        })
        .where(eq(importedFiles.id, file.id))
        .run();

      return conn.db
        .select()
        .from(importedFiles)
        .where(eq(importedFiles.id, file.id))
        .get()!;
    })();

    const previewRows = conn.db
      .select()
      .from(importRecords)
      .where(eq(importRecords.fileId, file.id))
      .orderBy(asc(importRecords.rowNumber))
      .limit(100)
      .all();

    res.json({ file: updatedFile, previewRows });
  });

  router.delete('/files/:id', (req: RequestWithAuth, res) => {
    const conn = getDatabase();
    const userId = req.authUser!.id;
    const file = conn.db
      .select()
      .from(importedFiles)
      .where(
        and(eq(importedFiles.id, paramStr(req.params.id)), eq(importedFiles.userId, userId)),
      )
      .get();

    if (!file) {
      res.status(404).json({ error: 'File not found.' });
      return;
    }

    const linkedCampaign = conn.db
      .select()
      .from(invitationCampaigns)
      .where(eq(invitationCampaigns.fileId, file.id))
      .limit(1)
      .get();

    if (linkedCampaign) {
      res.status(409).json({
        error: 'Cannot delete a file referenced by an existing invitation campaign.',
      });
      return;
    }

    conn.db.delete(importedFiles).where(eq(importedFiles.id, file.id)).run();
    res.json({ ok: true });
  });

  router.get('/campaigns', (req: RequestWithAuth, res) => {
    const conn = getDatabase();
    const userId = req.authUser!.id;

    const rows = conn.db
      .select({
        campaign: invitationCampaigns,
        communityTitle: telegramCommunities.title,
        communityUsername: telegramCommunities.username,
        fileName: importedFiles.originalFilename,
      })
      .from(invitationCampaigns)
      .innerJoin(
        telegramCommunities,
        eq(invitationCampaigns.communityId, telegramCommunities.id),
      )
      .innerJoin(importedFiles, eq(invitationCampaigns.fileId, importedFiles.id))
      .where(eq(invitationCampaigns.userId, userId))
      .orderBy(desc(invitationCampaigns.createdAt))
      .limit(50)
      .all();

    res.json({
      campaigns: rows.map((r) => ({
        ...r.campaign,
        communityTitle: r.communityTitle,
        communityUsername: r.communityUsername,
        fileName: r.fileName,
      })),
    });
  });

  router.post('/campaigns', (req: RequestWithAuth, res) => {
    const parsed = createCampaignSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid campaign configuration.' });
      return;
    }

    const conn = getDatabase();
    const userId = req.authUser!.id;
    const data = parsed.data;

    const community = conn.db
      .select()
      .from(telegramCommunities)
      .where(
        and(
          eq(telegramCommunities.id, data.communityId),
          eq(telegramCommunities.userId, userId),
        ),
      )
      .get();

    if (!community) {
      res.status(404).json({ error: 'Destination community not found.' });
      return;
    }

    const file = conn.db
      .select()
      .from(importedFiles)
      .where(
        and(eq(importedFiles.id, data.fileId), eq(importedFiles.userId, userId)),
      )
      .get();

    if (!file || file.validRows === 0) {
      res.status(400).json({ error: 'Select a valid CSV file with at least 1 valid record.' });
      return;
    }

    const effectiveSize = Math.min(data.maxSize, file.validRows);
    const quota = checkSubscriptionAllowance(
      conn,
      userId,
      'create_campaign',
      effectiveSize,
    );
    if (!quota.allowed) {
      res.status(403).json({ error: quota.reason });
      return;
    }

    const now = Date.now();
    const campaignId = generateId('cmp');
    conn.db
      .insert(invitationCampaigns)
      .values({
        id: campaignId,
        userId,
        communityId: community.id,
        fileId: file.id,
        name: data.name,
        messageTemplate: data.messageTemplate,
        delaySeconds: Math.max(2, data.delaySeconds),
        maxSize: effectiveSize,
        createsJoinRequest: data.createsJoinRequest,
        status: 'draft',
        totalEligible: file.validRows,
        createdAt: now,
        updatedAt: now,
      })
      .run();

    logAudit(conn, {
      actorUserId: userId,
      action: 'create_campaign',
      resourceType: 'invitation_campaign',
      resourceId: campaignId,
      ipAddress: getClientIp(req),
      details: { name: data.name, effectiveSize },
    });

    const created = conn.db
      .select()
      .from(invitationCampaigns)
      .where(eq(invitationCampaigns.id, campaignId))
      .get();

    res.status(201).json({ campaign: created });
  });

  router.get('/campaigns/:id', (req: RequestWithAuth, res) => {
    const conn = getDatabase();
    const userId = req.authUser!.id;
    const campaign = conn.db
      .select()
      .from(invitationCampaigns)
      .where(
        and(
          eq(invitationCampaigns.id, paramStr(req.params.id)),
          eq(invitationCampaigns.userId, userId),
        ),
      )
      .get();

    if (!campaign) {
      res.status(404).json({ error: 'Campaign not found.' });
      return;
    }

    const events = conn.db
      .select()
      .from(invitationEvents)
      .where(eq(invitationEvents.campaignId, campaign.id))
      .orderBy(desc(invitationEvents.createdAt))
      .limit(100)
      .all();

    const requests = conn.db
      .select()
      .from(joinRequests)
      .where(eq(joinRequests.communityId, campaign.communityId))
      .orderBy(desc(joinRequests.requestedAt))
      .limit(100)
      .all();

    res.json({ campaign, events, joinRequests: requests });
  });

  router.post('/campaigns/:id/:action', (req: RequestWithAuth, res) => {
    const action = paramStr(req.params.action);
    if (!['start', 'pause', 'resume', 'cancel'].includes(action)) {
      res.status(400).json({ error: 'Unsupported campaign action.' });
      return;
    }

    const conn = getDatabase();
    const userId = req.authUser!.id;
    const campaign = conn.db
      .select()
      .from(invitationCampaigns)
      .where(
        and(
          eq(invitationCampaigns.id, paramStr(req.params.id)),
          eq(invitationCampaigns.userId, userId),
        ),
      )
      .get();

    if (!campaign) {
      res.status(404).json({ error: 'Campaign not found.' });
      return;
    }

    const now = Date.now();
    let nextStatus = campaign.status;
    let nextProcessAt = campaign.nextProcessAt;
    let startedAt = campaign.startedAt;
    let completedAt = campaign.completedAt;

    if (action === 'start' || action === 'resume') {
      const sub = getUserSubscriptionSummary(conn, userId);
      if (!sub || !sub.isActive) {
        res.status(403).json({ error: 'An active subscription is required to run campaigns.' });
        return;
      }
      if (campaign.status === 'completed' || campaign.status === 'canceled') {
        res.status(409).json({ error: `Cannot ${action} a ${campaign.status} campaign.` });
        return;
      }
      nextStatus = 'running';
      nextProcessAt = now;
      startedAt = startedAt || now;
    } else if (action === 'pause') {
      if (campaign.status !== 'running') {
        res.status(409).json({ error: 'Only running campaigns can be paused.' });
        return;
      }
      nextStatus = 'paused';
      nextProcessAt = null;
    } else if (action === 'cancel') {
      nextStatus = 'canceled';
      nextProcessAt = null;
      completedAt = now;
    }

    conn.db
      .update(invitationCampaigns)
      .set({
        status: nextStatus,
        nextProcessAt,
        startedAt,
        completedAt,
        updatedAt: now,
      })
      .where(eq(invitationCampaigns.id, campaign.id))
      .run();

    logAudit(conn, {
      actorUserId: userId,
      action: `campaign_${action}`,
      resourceType: 'invitation_campaign',
      resourceId: campaign.id,
      ipAddress: getClientIp(req),
    });

    const updated = conn.db
      .select()
      .from(invitationCampaigns)
      .where(eq(invitationCampaigns.id, campaign.id))
      .get();
    res.json({ campaign: updated });
  });

  router.get('/join-requests', (req: RequestWithAuth, res) => {
    const conn = getDatabase();
    const userId = req.authUser!.id;
    const rows = conn.db
      .select({
        request: joinRequests,
        communityTitle: telegramCommunities.title,
        communityUsername: telegramCommunities.username,
      })
      .from(joinRequests)
      .innerJoin(
        telegramCommunities,
        eq(joinRequests.communityId, telegramCommunities.id),
      )
      .where(eq(telegramCommunities.userId, userId))
      .orderBy(desc(joinRequests.requestedAt))
      .limit(100)
      .all();

    res.json({
      joinRequests: rows.map((r) => ({
        ...r.request,
        communityTitle: r.communityTitle,
        communityUsername: r.communityUsername,
      })),
    });
  });

  router.post('/join-requests/:id/:decision', async (req: RequestWithAuth, res) => {
    const decision = paramStr(req.params.decision);
    if (decision !== 'approve' && decision !== 'decline') {
      res.status(400).json({ error: 'Invalid join request action.' });
      return;
    }

    const conn = getDatabase();
    const userId = req.authUser!.id;
    const row = conn.db
      .select({
        jr: joinRequests,
        community: telegramCommunities,
      })
      .from(joinRequests)
      .innerJoin(
        telegramCommunities,
        eq(joinRequests.communityId, telegramCommunities.id),
      )
      .where(
        and(eq(joinRequests.id, paramStr(req.params.id)), eq(telegramCommunities.userId, userId)),
      )
      .get();

    if (!row) {
      res.status(404).json({ error: 'Join request not found.' });
      return;
    }
    if (row.jr.status !== 'pending') {
      res.status(409).json({ error: 'Join request has already been processed.' });
      return;
    }

    const client = new TelegramBotClient(conn);
    try {
      if (decision === 'approve') {
        await client.approveJoinRequest(
          row.community.telegramChatId,
          Number(row.jr.telegramUserId),
          userId,
        );
      } else {
        await client.declineJoinRequest(
          row.community.telegramChatId,
          Number(row.jr.telegramUserId),
          userId,
        );
      }

      const now = Date.now();
      const newStatus = decision === 'approve' ? 'approved' : 'declined';

      conn.sqlite.transaction(() => {
        conn.db
          .update(joinRequests)
          .set({
            status: newStatus,
            reviewedByUserId: userId,
            reviewedAt: now,
          })
          .where(eq(joinRequests.id, row.jr.id))
          .run();

        if (row.jr.campaignId) {
          conn.db
            .update(invitationCampaigns)
            .set(
              decision === 'approve'
                ? {
                    approvedRequests: sql`${invitationCampaigns.approvedRequests} + 1`,
                    updatedAt: now,
                  }
                : {
                    declinedRequests: sql`${invitationCampaigns.declinedRequests} + 1`,
                    updatedAt: now,
                  },
            )
            .where(eq(invitationCampaigns.id, row.jr.campaignId))
            .run();
        }
      })();

      res.json({ ok: true, status: newStatus });
    } catch (err) {
      if (err instanceof TelegramServiceError) {
        res.status(err.statusCode).json({ error: err.message });
        return;
      }
      res.status(502).json({ error: 'Failed to update join request with Telegram.' });
    }
  });

  router.get('/subscription', (req: RequestWithAuth, res) => {
    const conn = getDatabase();
    const userId = req.authUser!.id;
    const subscription = getUserSubscriptionSummary(conn, userId);
    const usage = getUserUsageMetrics(conn, userId);
    const plans = conn.db
      .select()
      .from(subscriptionPlans)
      .where(eq(subscriptionPlans.isActive, true))
      .orderBy(asc(subscriptionPlans.sortOrder))
      .all()
      .map((p) => {
        let features: string[] = [];
        try {
          features = JSON.parse(p.featuresJson) as string[];
        } catch {
          features = [];
        }
        return { ...p, features };
      });

    const provider = getPaymentProvider();
    res.json({
      subscription,
      usage,
      plans,
      paymentGatewayConfigured: provider.isConfigured(),
    });
  });

  router.post('/subscription/checkout', async (req: RequestWithAuth, res) => {
    const planId = typeof req.body?.planId === 'string' ? req.body.planId : '';
    const conn = getDatabase();
    const plan = conn.db
      .select()
      .from(subscriptionPlans)
      .where(and(eq(subscriptionPlans.id, planId), eq(subscriptionPlans.isActive, true)))
      .get();

    if (!plan) {
      res.status(404).json({ error: 'Selected plan not found.' });
      return;
    }

    const provider = getPaymentProvider();
    const checkout = await provider.createCheckoutSession({
      userId: req.authUser!.id,
      userEmail: req.authUser!.email,
      planId: plan.id,
      planName: plan.name,
      amountCents: plan.priceMonthlyCents,
      currency: plan.currency,
      successUrl: '/dash?billing=success',
      cancelUrl: '/dash?billing=canceled',
    });

    if (!checkout.configured) {
      res.status(501).json({
        configured: false,
        error: checkout.message,
      });
      return;
    }

    res.json(checkout);
  });

  router.get('/activity', (req: RequestWithAuth, res) => {
    const conn = getDatabase();
    const userId = req.authUser!.id;
    const audit = conn.db
      .select()
      .from(auditLogs)
      .where(eq(auditLogs.actorUserId, userId))
      .orderBy(desc(auditLogs.createdAt))
      .limit(50)
      .all();

    const apiCalls = conn.db
      .select()
      .from(telegramApiLogs)
      .where(eq(telegramApiLogs.userId, userId))
      .orderBy(desc(telegramApiLogs.createdAt))
      .limit(50)
      .all();

    res.json({ auditLogs: audit, telegramApiLogs: apiCalls });
  });

  router.patch('/settings/profile', (req: RequestWithAuth, res) => {
    const parsed = profileUpdateSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Display name must be 2 to 100 characters.' });
      return;
    }
    const conn = getDatabase();
    conn.db
      .update(users)
      .set({ name: parsed.data.name, updatedAt: Date.now() })
      .where(eq(users.id, req.authUser!.id))
      .run();

    res.json({ ok: true, name: parsed.data.name });
  });

  router.get('/support', (req: RequestWithAuth, res) => {
    const conn = getDatabase();
    const tickets = conn.db
      .select()
      .from(supportTickets)
      .where(eq(supportTickets.userId, req.authUser!.id))
      .orderBy(desc(supportTickets.createdAt))
      .limit(50)
      .all();
    res.json({ tickets });
  });

  router.post('/support', (req: RequestWithAuth, res) => {
    const parsed = supportTicketSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Complete subject, category, and message (min 10 chars).' });
      return;
    }

    const conn = getDatabase();
    const now = Date.now();
    const id = generateId('tkt');
    conn.db
      .insert(supportTickets)
      .values({
        id,
        userId: req.authUser!.id,
        subject: parsed.data.subject,
        category: parsed.data.category,
        priority: parsed.data.priority,
        message: parsed.data.message,
        status: 'open',
        createdAt: now,
        updatedAt: now,
      })
      .run();

    const ticket = conn.db
      .select()
      .from(supportTickets)
      .where(eq(supportTickets.id, id))
      .get();

    res.status(201).json({ ticket });
  });

  return router;
}
