/**
 * Outbound mail over Gmail SMTP.
 *
 * Design commitments, all deliberate:
 *
 *  - **BCC only.** Recipients go in `bcc`; the `to` header is the sender. A
 *    499-recipient `To:` would disclose every contact to every other one.
 *  - **Caps are enforced, never evaded.** The per-message cap is clamped and a
 *    rolling 24-hour recipient budget is tracked and refused past, rather than
 *    queued. No rotation, no retry storm.
 *  - **Dry-run is the default.** A real send needs `dryRun: false` *and* a
 *    matching confirmation string, so a mis-wired call cannot spray mail.
 *  - **Every attempt is logged** to `~/.connecture/mail-log.json` (addresses
 *    hashed, never stored in the clear) so usage is auditable.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import nodemailer from 'nodemailer';
import type { TbContact } from './thunderbird.js';

export interface MailerConfig {
  user: string;
  appPassword: string;
  batchSize: number;
  dailyCap: number;
  footer?: string;
}

export interface SendRequest {
  subject: string;
  body: string;
  recipients: TbContact[];
  /** Must be explicitly false; anything falsy means nothing is transmitted. */
  dryRun?: boolean;
  /** Must equal `SEND <n> TO <user>` when dryRun is false. */
  confirm?: string;
}

export interface SendResult {
  dryRun: boolean;
  attempted: number;
  sent: number;
  refused: number;
  refusedReason?: string;
  batchSize: number;
  dailyCap: number;
  usedToday: number;
  remainingToday: number;
  messageId?: string;
  logPath: string;
}

const LOG_PATH = () => join(homedir(), '.connecture', 'mail-log.json');

interface LogEntry {
  at: string;
  kind: 'send' | 'refused';
  subject?: string;
  recipients: number;
  recipientHashes: string[];
  batchLabel?: string;
  messageId?: string;
  reason?: string;
}

function readLog(): LogEntry[] {
  const path = LOG_PATH();
  if (!existsSync(path)) return [];
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as unknown;
    return Array.isArray(parsed) ? (parsed as LogEntry[]) : [];
  } catch {
    return [];
  }
}

function appendLog(entry: LogEntry): string {
  const path = LOG_PATH();
  try {
    mkdirSync(dirname(path), { recursive: true });
    const all = readLog();
    all.push(entry);
    // Keep the file bounded.
    writeFileSync(path, JSON.stringify(all.slice(-2000), null, 2), { mode: 0o600 });
  } catch {
    /* logging must never break a send */
  }
  return path;
}

/** Recipients sent in the last rolling 24 hours. */
export function recipientsSentToday(now = Date.now()): number {
  const cutoff = now - 24 * 60 * 60 * 1000;
  return readLog()
    .filter((e) => e.kind === 'send' && Date.parse(e.at) >= cutoff)
    .reduce((sum, e) => sum + e.recipients, 0);
}

function hashAddress(email: string): string {
  return createHash('sha256').update(email.trim().toLowerCase()).digest('hex').slice(0, 16);
}

/** The exact string a caller must echo back to authorise a real send. */
export function confirmationPhrase(recipientCount: number, user: string): string {
  return `SEND ${recipientCount} TO ${user}`;
}

/**
 * Send one batch. Returns what it did, and refuses rather than truncating
 * silently when a cap would be exceeded.
 */
export async function sendBatch(
  config: MailerConfig,
  request: SendRequest,
): Promise<SendResult> {
  const recipients = request.recipients.filter((r) => r.email.trim());
  const batchSize = Math.max(1, config.batchSize);
  const dryRun = request.dryRun !== false;

  const usedToday = recipientsSentToday();
  const remainingToday = Math.max(0, config.dailyCap - usedToday);

  const base: SendResult = {
    dryRun,
    attempted: recipients.length,
    sent: 0,
    refused: 0,
    batchSize,
    dailyCap: config.dailyCap,
    usedToday,
    remainingToday,
    logPath: LOG_PATH(),
  };

  if (recipients.length > batchSize) {
    const reason = `${recipients.length} recipients exceeds the ${batchSize} per-message limit; split into smaller batches`;
    appendLog({
      at: new Date().toISOString(),
      kind: 'refused',
      subject: request.subject,
      recipients: 0,
      recipientHashes: [],
      reason,
    });
    return { ...base, refused: recipients.length, refusedReason: reason };
  }

  if (recipients.length > remainingToday) {
    const reason = `${recipients.length} recipients would exceed the remaining daily allowance (${remainingToday} of ${config.dailyCap} left in the last 24h)`;
    appendLog({
      at: new Date().toISOString(),
      kind: 'refused',
      subject: request.subject,
      recipients: 0,
      recipientHashes: [],
      reason,
    });
    return { ...base, refused: recipients.length, refusedReason: reason };
  }

  if (dryRun) {
    return { ...base, sent: 0 };
  }

  // Real send: both switches must be set.
  const expected = confirmationPhrase(recipients.length, config.user);
  if (request.confirm !== expected) {
    const reason = `confirmation mismatch — expected exactly "${expected}"`;
    appendLog({
      at: new Date().toISOString(),
      kind: 'refused',
      subject: request.subject,
      recipients: 0,
      recipientHashes: [],
      reason,
    });
    return { ...base, refused: recipients.length, refusedReason: reason };
  }
  if (!config.appPassword) {
    const reason = 'no Gmail app password configured';
    appendLog({
      at: new Date().toISOString(),
      kind: 'refused',
      subject: request.subject,
      recipients: 0,
      recipientHashes: [],
      reason,
    });
    return { ...base, refused: recipients.length, refusedReason: reason };
  }

  const transport = nodemailer.createTransport({
    host: 'smtp.gmail.com',
    port: 465,
    secure: true,
    auth: { user: config.user, pass: config.appPassword },
  });

  const text = config.footer ? `${request.body}\n\n${config.footer}` : request.body;

  const info = await transport.sendMail({
    from: config.user,
    to: config.user,
    bcc: recipients.map((r) => (r.name ? `${r.name} <${r.email}>` : r.email)),
    subject: request.subject,
    text,
  });

  appendLog({
    at: new Date().toISOString(),
    kind: 'send',
    subject: request.subject,
    recipients: recipients.length,
    recipientHashes: recipients.map((r) => hashAddress(r.email)),
    messageId: info.messageId,
  });

  return { ...base, sent: recipients.length, messageId: info.messageId };
}

/** Verify the SMTP credentials without sending anything. */
export async function verifySmtp(config: MailerConfig): Promise<{ ok: boolean; message: string }> {
  if (!config.user || !config.appPassword) {
    return { ok: false, message: 'GMAIL_USER and GMAIL_APP_PASSWORD are both required' };
  }
  const transport = nodemailer.createTransport({
    host: 'smtp.gmail.com',
    port: 465,
    secure: true,
    auth: { user: config.user, pass: config.appPassword },
  });
  try {
    await transport.verify();
    return { ok: true, message: `smtp.gmail.com accepted ${config.user}` };
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : String(err) };
  } finally {
    transport.close();
  }
}
