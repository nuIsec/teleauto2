import type { DatabaseConnection } from '../../database/index.ts';
import { getMtprotoManager } from '../../integrations/telegram/mtprotoClient.ts';
import {
  listUserTelegramAccounts,
  type SafeTelegramAccountSummary,
} from './telegramSessionService.ts';

export class TelegramAccountService {
  private readonly conn: DatabaseConnection;

  constructor(conn: DatabaseConnection) {
    this.conn = conn;
  }

  async listAccounts(userId: string): Promise<SafeTelegramAccountSummary[]> {
    return listUserTelegramAccounts(this.conn, userId);
  }

  async verifyConnection(params: {
    userId: string;
    accountId: string;
    ipAddress?: string;
  }): Promise<SafeTelegramAccountSummary> {
    return getMtprotoManager(this.conn).verifyAccountConnection(params);
  }

  async revokeAccount(params: {
    accountId: string;
    userId: string;
    ipAddress?: string;
  }): Promise<boolean> {
    return getMtprotoManager(this.conn).revokeAccount({
      accountId: params.accountId,
      userId: params.userId,
      actorUserId: params.userId,
      reason: 'Revoked by account owner',
      ipAddress: params.ipAddress,
    });
  }

  async disconnectAccount(params: {
    userId: string;
    accountId: string;
    ipAddress?: string;
  }): Promise<boolean> {
    return getMtprotoManager(this.conn).disconnectAccount(params);
  }
}
