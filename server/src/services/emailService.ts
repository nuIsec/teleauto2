import nodemailer from 'nodemailer';
import { loadConfig } from '../config/env.ts';
import { logStructured } from '../utils/logger.ts';

export interface SmtpSettingsOverride {
  host?: string | null;
  port?: number | null;
  user?: string | null;
  pass?: string | null;
  from?: string | null;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function wrapEmailLayout(
  platformName: string,
  heading: string,
  bodyHtml: string,
): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(heading)}</title>
</head>
<body style="margin:0;padding:0;background-color:#09090b;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#f4f4f5;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#09090b;padding:40px 16px;">
    <tr>
      <td align="center">
        <table role="presentation" width="560" cellspacing="0" cellpadding="0" style="max-width:560px;width:100%;background-color:#111114;border:1px solid #27272a;border-radius:12px;overflow:hidden;">
          <tr>
            <td style="padding:28px 32px 20px 32px;border-bottom:1px solid #27272a;">
              <div style="font-size:16px;font-weight:700;letter-spacing:-0.02em;color:#ffffff;">${escapeHtml(platformName)}</div>
            </td>
          </tr>
          <tr>
            <td style="padding:32px;">
              <h1 style="margin:0 0 16px 0;font-size:20px;line-height:28px;font-weight:600;color:#ffffff;">${escapeHtml(heading)}</h1>
              ${bodyHtml}
            </td>
          </tr>
          <tr>
            <td style="padding:20px 32px;border-top:1px solid #27272a;font-size:12px;color:#71717a;">
              This automated message was sent by ${escapeHtml(platformName)}. Do not forward single-use sign-in links.
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

export interface EmailDispatchResult {
  sent: boolean;
  error?: string;
}

export async function sendMail(
  params: {
    to: string;
    subject: string;
    html: string;
    text: string;
  },
  override?: SmtpSettingsOverride,
): Promise<EmailDispatchResult> {
  const cfg = loadConfig();
  const host = override?.host || cfg.smtpHost;
  const port = override?.port || cfg.smtpPort || 587;
  const user = override?.user || cfg.smtpUser;
  const pass = override?.pass || cfg.smtpPass;
  const from = override?.from || cfg.smtpFrom;

  if (!host || !from) {
    logStructured('warn', 'smtp_not_configured', { subject: params.subject });
    return { sent: false, error: 'SMTP settings are not configured.' };
  }

  try {
    const transporter = nodemailer.createTransport({
      host,
      port,
      secure: port === 465,
      auth: user && pass ? { user, pass } : undefined,
    });

    await transporter.sendMail({
      from,
      to: params.to,
      subject: params.subject,
      html: params.html,
      text: params.text,
    });
    return { sent: true };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'SMTP delivery failed';
    logStructured('error', 'smtp_delivery_failed', { error: message });
    return { sent: false, error: message };
  }
}

export async function sendAdminMagicLinkEmail(
  params: {
    platformName: string;
    to: string;
    magicUrl: string;
    expiresMinutes: number;
    requestIp: string;
  },
  override?: SmtpSettingsOverride,
): Promise<EmailDispatchResult> {
  const safeUrl = escapeHtml(params.magicUrl);
  const bodyHtml = `
    <p style="margin:0 0 16px 0;font-size:14px;line-height:22px;color:#d4d4d8;">
      A single-use administrator sign-in request was initiated from IP address <strong style="color:#ffffff;">${escapeHtml(params.requestIp)}</strong>.
    </p>
    <p style="margin:0 0 24px 0;font-size:14px;line-height:22px;color:#d4d4d8;">
      This link expires in <strong>${params.expiresMinutes} minutes</strong> and can only be used once.
    </p>
    <a href="${safeUrl}" style="display:inline-block;padding:12px 24px;background-color:#3b82f6;color:#ffffff;font-size:14px;font-weight:600;text-decoration:none;border-radius:8px;">
      Verify Administrator Session
    </a>
    <p style="margin:24px 0 0 0;font-size:12px;line-height:18px;color:#71717a;">
      If you did not request this link, you can safely ignore this message.
    </p>
  `;
  return sendMail(
    {
      to: params.to,
      subject: `${params.platformName} — Administrator Sign-In Verification`,
      html: wrapEmailLayout(params.platformName, 'Administrator Sign-In', bodyHtml),
      text: `Verify your ${params.platformName} administrator session (expires in ${params.expiresMinutes} minutes): ${params.magicUrl}`,
    },
    override,
  );
}

export async function sendSubscriptionNotificationEmail(
  params: {
    platformName: string;
    to: string;
    userName: string;
    planName: string;
    expiresAtIso: string;
    actionLabel: string;
  },
  override?: SmtpSettingsOverride,
): Promise<EmailDispatchResult> {
  const bodyHtml = `
    <p style="margin:0 0 16px 0;font-size:14px;line-height:22px;color:#d4d4d8;">
      Hello ${escapeHtml(params.userName)},
    </p>
    <p style="margin:0 0 16px 0;font-size:14px;line-height:22px;color:#d4d4d8;">
      Your subscription status has been updated: <strong>${escapeHtml(params.actionLabel)}</strong>.
    </p>
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#18181b;border:1px solid #27272a;border-radius:8px;padding:16px;margin-bottom:20px;">
      <tr><td style="font-size:13px;color:#a1a1aa;padding:4px 16px;">Plan: <strong style="color:#ffffff;">${escapeHtml(params.planName)}</strong></td></tr>
      <tr><td style="font-size:13px;color:#a1a1aa;padding:4px 16px;">Expiration Date: <strong style="color:#ffffff;">${escapeHtml(params.expiresAtIso)}</strong></td></tr>
    </table>
  `;
  return sendMail(
    {
      to: params.to,
      subject: `${params.platformName} — Subscription Update (${params.planName})`,
      html: wrapEmailLayout(params.platformName, 'Subscription Update', bodyHtml),
      text: `Your ${params.platformName} subscription (${params.planName}) has been updated (${params.actionLabel}). Expires: ${params.expiresAtIso}.`,
    },
    override,
  );
}

export async function sendExpirationReminderEmail(
  params: {
    platformName: string;
    to: string;
    userName: string;
    planName: string;
    daysRemaining: number;
  },
  override?: SmtpSettingsOverride,
): Promise<EmailDispatchResult> {
  const bodyHtml = `
    <p style="margin:0 0 16px 0;font-size:14px;line-height:22px;color:#d4d4d8;">
      Hello ${escapeHtml(params.userName)}, your <strong>${escapeHtml(params.planName)}</strong> subscription expires in <strong>${params.daysRemaining} day(s)</strong>.
    </p>
    <p style="margin:0;font-size:14px;line-height:22px;color:#a1a1aa;">
      Renew or contact your workspace administrator to prevent interruption to paid limits.
    </p>
  `;
  return sendMail(
    {
      to: params.to,
      subject: `${params.platformName} — Subscription Expiring Soon`,
      html: wrapEmailLayout(params.platformName, 'Subscription Reminder', bodyHtml),
      text: `Your ${params.platformName} ${params.planName} subscription expires in ${params.daysRemaining} day(s).`,
    },
    override,
  );
}

export async function sendSecurityAlertEmail(
  params: {
    platformName: string;
    to: string;
    eventTitle: string;
    details: string;
    ipAddress: string;
  },
  override?: SmtpSettingsOverride,
): Promise<EmailDispatchResult> {
  const bodyHtml = `
    <p style="margin:0 0 16px 0;font-size:14px;line-height:22px;color:#fca5a5;">
      Security Alert: <strong>${escapeHtml(params.eventTitle)}</strong>
    </p>
    <p style="margin:0 0 12px 0;font-size:14px;line-height:22px;color:#d4d4d8;">
      ${escapeHtml(params.details)}
    </p>
    <p style="margin:0;font-size:13px;color:#a1a1aa;">Source IP: <strong style="color:#ffffff;">${escapeHtml(params.ipAddress)}</strong></p>
  `;
  return sendMail(
    {
      to: params.to,
      subject: `${params.platformName} — Security Alert: ${params.eventTitle}`,
      html: wrapEmailLayout(params.platformName, 'Security Alert', bodyHtml),
      text: `Security Alert: ${params.eventTitle} from ${params.ipAddress}. ${params.details}`,
    },
    override,
  );
}
