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

/**
 * Resolved per call, not at import, so it honours CONNECTURE_HOME.
 *
 * The rest of the app keeps its state under that directory; a send log that
 * ignored it would be the one file that landed somewhere else, and it would be
 * untestable without writing into the real one.
 */
function stateDir(): string {
  return process.env.CONNECTURE_HOME ?? join(homedir(), '.connecture');
}

const LOG_PATH = () => join(stateDir(), 'mail-log.json');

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
 * Gmail app passwords are 16 lowercase letters, shown in four groups of four.
 *
 * They are accepted with or without the grouping spaces, so those are stripped
 * before use: a pasted "abcd efgh ijkl mnop" authenticates fine in the Gmail
 * web UI and fails here, which is a confusing way to lose an hour.
 */
export function normaliseAppPassword(value: string): string {
  return value.replace(/\s+/g, '');
}

/** Whether a value has the shape Google issues for an app password. */
export function looksLikeAppPassword(value: string): boolean {
  return /^[a-z]{16}$/.test(normaliseAppPassword(value));
}

/**
 * Which of the two required settings are absent, so a failure can name them
 * rather than reporting the pair as if both were missing.
 */
export function missingMailSettings(config: MailerConfig): string[] {
  const missing: string[] = [];
  if (!config.user.trim()) missing.push('GMAIL_USER (the sending address)');
  if (!config.appPassword.trim()) missing.push('GMAIL_APP_PASSWORD (a Gmail app password)');
  return missing;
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
  // Both halves are required, and the confirmation phrase above is built from
  // `user` — so an unset address would otherwise demand a phrase ending in
  // "TO " with nothing after it. Name the setting instead.
  const missing = missingMailSettings(config);
  if (missing.length > 0) {
    const reason = `cannot send mail until these are set on the Thunderbird connector: ${missing.join(', ')}`;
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

  const transport = createTransport(config);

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

/** Build the Gmail transport, with the app password normalised. */
function createTransport(config: MailerConfig) {
  return nodemailer.createTransport({
    host: 'smtp.gmail.com',
    port: 465,
    secure: true,
    auth: { user: config.user, pass: normaliseAppPassword(config.appPassword) },
  });
}

const APP_PASSWORD_URL = 'https://myaccount.google.com/apppasswords';

/**
 * Turn a raw SMTP rejection into the thing the user should actually do next.
 *
 * Gmail distinguishes two failures that look alike and need opposite responses:
 *
 *   535 5.7.8 Username and Password not accepted — the credential is wrong.
 *   534 5.7.9 Application-specific password required — the credential is
 *          *right*, but the account has 2-step verification on, so only an app
 *          password is accepted.
 *
 * Reporting the second as "bad credentials" sends someone off to reset a
 * password that was never the problem, so it is called out separately.
 */
export function smtpFailureMessage(detail: string, appPassword: string): string {
  if (looksLikeAppPassword(appPassword)) return detail;

  const needsAppPassword = /534[-\s]?5\.7\.9|Application-specific password required/i.test(detail);
  if (needsAppPassword) {
    return (
      `${detail}\nYour Google account password was accepted, but this account requires an ` +
      'app password for mail clients — so the fix is not to change the password, it is to ' +
      `create one at ${APP_PASSWORD_URL} and use those 16 letters here. ` +
      '(2-step verification is already on, which is what that page needs.)'
    );
  }

  return (
    `${detail}\nGmail rejected the stored value. App passwords are 16 lowercase letters, ` +
    `and the stored value is not shaped like one — create one at ${APP_PASSWORD_URL} ` +
    '(it requires 2-step verification on the account).'
  );
}

export interface TestSendResult {
  ok: boolean;
  to: string;
  message: string;
  messageId?: string;
  logPath: string;
}

/**
 * Send one message to the account owner and nobody else.
 *
 * This exists so "does sending work?" can be answered without putting real
 * contacts on the wire. It still counts against the daily allowance, because
 * Gmail counts it, and it is still logged — a transmission that left no trace
 * would be the wrong kind of convenient.
 */
export async function sendTestEmail(
  config: MailerConfig,
  opts: { subject?: string; body?: string } = {},
): Promise<TestSendResult> {
  const logPath = LOG_PATH();
  const missing = missingMailSettings(config);
  if (missing.length > 0) {
    const reason = `test send refused — these are not set: ${missing.join(', ')}`;
    // Logged like any other refusal: an attempt that could not start is still
    // an attempt, and "every attempt is logged" is the promise this file makes.
    appendLog({
      at: new Date().toISOString(),
      kind: 'refused',
      subject: opts.subject?.trim() || 'Connecture test message',
      recipients: 0,
      recipientHashes: [],
      reason,
    });
    return {
      ok: false,
      to: config.user,
      message: `not configured — still needed: ${missing.join(', ')}`,
      logPath,
    };
  }

  const subject = opts.subject?.trim() || 'Connecture test message';
  const text =
    opts.body?.trim() ||
    'This is a one-recipient test from Connecture.\n\n' +
      'If you are reading it, Gmail SMTP is working and batches can be sent.\n' +
      'No mailing list was touched and no contacts were included.';

  try {
    const info = await createTransport(config).sendMail({
      from: config.user,
      to: config.user,
      subject,
      text,
    });

    appendLog({
      at: new Date().toISOString(),
      kind: 'send',
      subject,
      recipients: 1,
      recipientHashes: [hashAddress(config.user)],
      messageId: info.messageId,
    });

    return {
      ok: true,
      to: config.user,
      message: `Gmail accepted a test message for ${config.user}`,
      messageId: info.messageId,
      logPath,
    };
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    appendLog({
      at: new Date().toISOString(),
      kind: 'refused',
      subject,
      recipients: 0,
      recipientHashes: [],
      reason: `test send failed: ${detail}`,
    });
    return {
      ok: false,
      to: config.user,
      message: smtpFailureMessage(detail, config.appPassword),
      logPath,
    };
  }
}

/** Verify the SMTP credentials without sending anything. */
export async function verifySmtp(config: MailerConfig): Promise<{ ok: boolean; message: string }> {
  const missing = missingMailSettings(config);
  if (missing.length > 0) {
    return {
      ok: false,
      message: `not configured — still needed: ${missing.join(', ')}`,
    };
  }

  const transport = createTransport(config);
  try {
    await transport.verify();
    return { ok: true, message: `smtp.gmail.com accepted ${config.user}` };
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    return { ok: false, message: smtpFailureMessage(detail, config.appPassword) };
  } finally {
    transport.close();
  }
}
