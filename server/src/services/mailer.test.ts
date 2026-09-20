import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import {
  confirmationPhrase,
  looksLikeAppPassword,
  missingMailSettings,
  normaliseAppPassword,
  recipientsSentToday,
  sendBatch,
  sendTestEmail,
  smtpFailureMessage,
  verifySmtp,
  type MailerConfig,
} from './mailer.js';

/**
 * Every test writes under a throwaway CONNECTURE_HOME, so the real
 * `~/.connecture/mail-log.json` is never touched. The log path is resolved per
 * call precisely so this works.
 */
const home = mkdtempSync(join(tmpdir(), 'connecture-mailer-'));
process.env.CONNECTURE_HOME = home;

afterAll(() => {
  rmSync(home, { recursive: true, force: true });
});

/**
 * Stands in for an account password: the shape that produced a 535, and the
 * reason the app-password hint exists. Deliberately not a real value — test
 * fixtures must never contain a live credential.
 */
const ACCOUNT_PASSWORD = 'ExampleAcc0unt!';

function config(over: Partial<MailerConfig> = {}): MailerConfig {
  return {
    user: 'jpanasuk@gmail.com',
    appPassword: 'abcdefghijklmnop',
    batchSize: 499,
    dailyCap: 500,
    ...over,
  };
}

function logEntries(): { kind: string; reason?: string }[] {
  try {
    return JSON.parse(readFileSync(join(home, 'mail-log.json'), 'utf8'));
  } catch {
    return [];
  }
}

beforeEach(() => {
  rmSync(join(home, 'mail-log.json'), { force: true });
});

describe('app password shape', () => {
  it('accepts 16 lowercase letters', () => {
    expect(looksLikeAppPassword('abcdefghijklmnop')).toBe(true);
  });

  it('accepts the grouped form Google displays', () => {
    expect(normaliseAppPassword('abcd efgh ijkl mnop')).toBe('abcdefghijklmnop');
    expect(looksLikeAppPassword('abcd efgh ijkl mnop')).toBe(true);
  });

  it('rejects an account password', () => {
    expect(looksLikeAppPassword(ACCOUNT_PASSWORD)).toBe(false);
  });

  it('rejects the wrong length or case', () => {
    expect(looksLikeAppPassword('abc')).toBe(false);
    expect(looksLikeAppPassword('ABCDEFGHIJKLMNOP')).toBe(false);
    expect(looksLikeAppPassword('abcdefghijklmnopq')).toBe(false);
  });
});

describe('missingMailSettings', () => {
  it('names only the address when that is what is absent', () => {
    const missing = missingMailSettings(config({ user: '' }));
    expect(missing).toHaveLength(1);
    expect(missing[0]).toMatch(/GMAIL_USER/);
  });

  it('names only the password when that is what is absent', () => {
    const missing = missingMailSettings(config({ appPassword: '' }));
    expect(missing).toHaveLength(1);
    expect(missing[0]).toMatch(/GMAIL_APP_PASSWORD/);
  });

  it('treats whitespace as absent', () => {
    expect(missingMailSettings(config({ user: '   ' }))).toHaveLength(1);
  });

  it('is empty when both are set', () => {
    expect(missingMailSettings(config())).toEqual([]);
  });
});

describe('confirmationPhrase', () => {
  it('includes the address, which is what makes it meaningful', () => {
    expect(confirmationPhrase(339, 'jpanasuk@gmail.com')).toBe('SEND 339 TO jpanasuk@gmail.com');
  });
});

describe('sendBatch guards', () => {
  const recipients = [{ email: 'a@example.com', name: 'A' }];

  it('never transmits on a dry run', async () => {
    const result = await sendBatch(config(), { subject: 's', body: 'b', recipients, dryRun: true });
    expect(result.dryRun).toBe(true);
    expect(result.sent).toBe(0);
    expect(result.attempted).toBe(1);
  });

  it('defaults to a dry run when dryRun is not set at all', async () => {
    const result = await sendBatch(config(), { subject: 's', body: 'b', recipients });
    expect(result.dryRun).toBe(true);
    expect(result.sent).toBe(0);
  });

  it('refuses a real send with no address, naming the setting instead of demanding a nonsense phrase', async () => {
    const result = await sendBatch(config({ user: '' }), {
      subject: 's',
      body: 'b',
      recipients,
      dryRun: false,
      // Deliberately the phrase the old code would have demanded.
      confirm: 'SEND 1 TO ',
    });
    expect(result.sent).toBe(0);
    expect(result.refused).toBe(1);
    expect(result.refusedReason).toMatch(/GMAIL_USER/);
    expect(result.refusedReason).not.toMatch(/confirmation mismatch/);
  });

  it('refuses a real send with no app password', async () => {
    const result = await sendBatch(config({ appPassword: '' }), {
      subject: 's',
      body: 'b',
      recipients,
      dryRun: false,
      confirm: confirmationPhrase(1, 'jpanasuk@gmail.com'),
    });
    expect(result.refusedReason).toMatch(/GMAIL_APP_PASSWORD/);
  });

  it('still refuses a mismatched confirmation, without reaching the network', async () => {
    const result = await sendBatch(config(), {
      subject: 's',
      body: 'b',
      recipients,
      dryRun: false,
      confirm: 'SEND 1 TO someone-else@example.com',
    });
    expect(result.refused).toBe(1);
    expect(result.refusedReason).toMatch(/confirmation mismatch/);
    expect(result.refusedReason).toMatch(/SEND 1 TO jpanasuk@gmail\.com/);
  });

  it('refuses more recipients than one message allows', async () => {
    const many = Array.from({ length: 5 }, (_, i) => ({ email: `a${i}@example.com`, name: '' }));
    const result = await sendBatch(config({ batchSize: 2 }), {
      subject: 's',
      body: 'b',
      recipients: many,
      dryRun: true,
    });
    expect(result.refused).toBe(5);
    expect(result.refusedReason).toMatch(/exceeds the 2 per-message limit/);
  });

  it('refuses more recipients than the daily allowance leaves', async () => {
    const many = Array.from({ length: 3 }, (_, i) => ({ email: `b${i}@example.com`, name: '' }));
    const result = await sendBatch(config({ dailyCap: 2 }), {
      subject: 's',
      body: 'b',
      recipients: many,
      dryRun: true,
    });
    expect(result.refusedReason).toMatch(/remaining daily allowance/);
  });
});

describe('the send log', () => {
  it('records refusals, so a failed attempt is auditable', async () => {
    await sendBatch(config({ user: '' }), {
      subject: 's',
      body: 'b',
      recipients: [{ email: 'a@example.com', name: '' }],
      dryRun: false,
      confirm: 'SEND 1 TO ',
    });
    const entries = logEntries();
    expect(entries).toHaveLength(1);
    expect(entries[0].kind).toBe('refused');
    expect(entries[0].reason).toMatch(/GMAIL_USER/);
  });

  it('counts nothing towards the daily budget when nothing was sent', async () => {
    await sendBatch(config(), {
      subject: 's',
      body: 'b',
      recipients: [{ email: 'a@example.com', name: '' }],
      dryRun: true,
    });
    expect(recipientsSentToday()).toBe(0);
  });
});

describe('verifySmtp', () => {
  it('names exactly which setting is missing, without contacting Gmail', async () => {
    const result = await verifySmtp(config({ user: '' }));
    expect(result.ok).toBe(false);
    expect(result.message).toMatch(/still needed: .*GMAIL_USER/);
    expect(result.message).not.toMatch(/GMAIL_APP_PASSWORD/);
  });

  it('reports both when both are missing', async () => {
    const result = await verifySmtp(config({ user: '', appPassword: '' }));
    expect(result.message).toMatch(/GMAIL_USER/);
    expect(result.message).toMatch(/GMAIL_APP_PASSWORD/);
  });
});

describe('sendTestEmail', () => {
  it('refuses before touching the network when nothing is configured', async () => {
    const res = await sendTestEmail(config({ user: '', appPassword: '' }));
    expect(res.ok).toBe(false);
    expect(res.message).toMatch(/GMAIL_USER/);
    expect(res.message).toMatch(/GMAIL_APP_PASSWORD/);
  });

  it('names only the address when the password is set', async () => {
    const res = await sendTestEmail(config({ user: '' }));
    expect(res.message).toMatch(/GMAIL_USER/);
    expect(res.message).not.toMatch(/GMAIL_APP_PASSWORD/);
  });

  it('addresses the account owner, never a contact', async () => {
    // No recipients are passed in at all; the only address it can use is the
    // configured account, which is what makes this safe to press.
    const res = await sendTestEmail(config({ appPassword: '' }));
    expect(res.to).toBe('jpanasuk@gmail.com');
    expect(recipientsSentToday()).toBe(0);
  });

  it('never counts a failed attempt against the daily allowance', async () => {
    await sendTestEmail(config({ appPassword: '' }));
    expect(recipientsSentToday()).toBe(0);
  });

  it('logs the refusal with the real reason', async () => {
    await sendTestEmail(config({ user: '' }));
    const entries = logEntries();
    expect(entries.at(-1)?.kind).toBe('refused');
  });
});

describe('smtpFailureMessage', () => {
  const REAL_534 =
    'Invalid login: 534-5.7.9 Application-specific password required. For more information, go to\n534 5.7.9  https://support.google.com/mail/?p=AppsPasswd gsmtp';
  const REAL_535 =
    'Invalid login: 535-5.7.8 Username and Password not accepted. For more information, go to\n535 5.7.8  https://support.google.com/mail/?p=BadCredentials gsmtp';

  it('says the password was accepted when Gmail asks for an app password', () => {
    const message = smtpFailureMessage(REAL_534, ACCOUNT_PASSWORD);
    expect(message).toMatch(/account password was accepted/);
    expect(message).toMatch(/not to change the password/);
    expect(message).toMatch(/apppasswords/);
  });

  it('says the credential was rejected when Gmail says bad credentials', () => {
    const message = smtpFailureMessage(REAL_535, ACCOUNT_PASSWORD);
    expect(message).toMatch(/rejected the stored value/);
    expect(message).not.toMatch(/was accepted/);
  });

  it('leaves a correctly-shaped app password alone', () => {
    // Nothing to add: the value is right and something else went wrong.
    expect(smtpFailureMessage(REAL_535, 'abcdefghijklmnop')).toBe(REAL_535);
  });

  it('appends rather than replaces, so the server detail survives', () => {
    expect(smtpFailureMessage(REAL_534, ACCOUNT_PASSWORD)).toContain(REAL_534);
  });
});
