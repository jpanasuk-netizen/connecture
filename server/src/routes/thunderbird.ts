import { Router } from 'express';
import { store } from '../store.js';
import {
  collectContacts,
  discoverThunderbird,
  planBatches,
  writeMailingLists,
  type ThunderbirdDiscovery,
} from '../services/thunderbird.js';
import {
  confirmationPhrase,
  looksLikeAppPassword,
  missingMailSettings,
  recipientsSentToday,
  sendBatch,
  sendTestEmail,
  verifySmtp,
} from '../services/mailer.js';

export const thunderbirdRouter: Router = Router();

function config() {
  const creds = store.get('thunderbird').credentials;
  return {
    user: creds['GMAIL_USER'] ?? '',
    appPassword: creds['GMAIL_APP_PASSWORD'] ?? '',
    batchSize: Number(creds['MAIL_BATCH_SIZE']) || 499,
    dailyCap: Number(creds['MAIL_DAILY_CAP']) || 500,
    footer: creds['MAIL_FOOTER'] || '',
  };
}

/** Full discovery: profiles, books, and the pooled plan on top of them. */
thunderbirdRouter.get('/discovery', async (req, res) => {
  try {
    const discovery: ThunderbirdDiscovery = await discoverThunderbird();
    const includeSynced = req.query.includeSynced !== 'false';
    const { contacts, perBook } = await collectContacts(discovery, { includeSynced });
    const cfg = config();
    const plan = planBatches(contacts, {
      batchSize: Number(req.query.batchSize) || cfg.batchSize,
    });

    res.json({
      root: discovery.root,
      notes: discovery.notes,
      profiles: discovery.profiles,
      perBook,
      plan: {
        totalRecipients: plan.totalRecipients,
        duplicatesRemoved: plan.duplicatesRemoved,
        invalid: plan.invalid.length,
        batchSize: plan.batchSize,
        batchCount: plan.batches.length,
        overDailyCap: plan.overDailyCap,
        daysNeeded: plan.daysNeeded,
        warnings: plan.warnings,
      },
      sending: {
        configured: missingMailSettings(cfg).length === 0,
        user: cfg.user || null,
        // Named individually: "an app password is required" is wrong when the
        // password is set and the address is what is actually missing.
        missing: missingMailSettings(cfg),
        appPasswordLooksRight: cfg.appPassword ? looksLikeAppPassword(cfg.appPassword) : null,
        batchSize: cfg.batchSize,
        dailyCap: cfg.dailyCap,
        usedLast24h: recipientsSentToday(),
        remainingToday: Math.max(0, cfg.dailyCap - recipientsSentToday()),
      },
    });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

/** The batches themselves, including who is in each one. */
thunderbirdRouter.get('/plan', async (req, res) => {
  try {
    const discovery = await discoverThunderbird();
    const { contacts, perBook } = await collectContacts(discovery);
    const cfg = config();
    const plan = planBatches(contacts, {
      batchSize: Number(req.query.batchSize) || cfg.batchSize,
    });
    res.json({ perBook, ...plan });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

/** Verify the Gmail app password without sending mail. */
thunderbirdRouter.post('/verify-smtp', async (_req, res) => {
  res.json(await verifySmtp(config()));
});

/**
 * Send a single message to the account owner.
 *
 * The only honest way to answer "does sending work?" without putting real
 * contacts on the wire, so it is deliberately separate from `/send`, which only
 * ever mails a planned batch.
 */
thunderbirdRouter.post('/send-test', async (req, res) => {
  const body = (req.body ?? {}) as { subject?: string; body?: string; confirm?: boolean };
  if (body.confirm !== true) {
    res.status(400).json({ error: 'set confirm: true to send a test message to yourself' });
    return;
  }
  res.json(
    await sendTestEmail(config(), {
      ...(body.subject ? { subject: body.subject } : {}),
      ...(body.body ? { body: body.body } : {}),
    }),
  );
});

/**
 * Create real Thunderbird mailing lists from the planned batches.
 *
 * Refuses on synced books, and refuses while Thunderbird is open unless the
 * caller sets `allowWhileRunning` — the write is then attempted, the backup
 * still taken, and the response says to restart Thunderbird before trusting it.
 */
thunderbirdRouter.post('/lists', async (req, res) => {
  try {
    const body = (req.body ?? {}) as {
      profilePath?: string;
      book?: string;
      confirm?: boolean;
      allowWhileRunning?: boolean;
    };
    if (body.confirm !== true) {
      res.status(400).json({ error: 'set confirm: true to create lists' });
      return;
    }

    const discovery = await discoverThunderbird();
    if (discovery.profiles.length === 0) {
      res.status(404).json({ error: 'no Thunderbird profile with an address book found' });
      return;
    }

    const target =
      discovery.profiles.find((p) => p.path === body.profilePath) ??
      discovery.profiles.find((p) => p.isDefault) ??
      discovery.profiles[0];

    const { contacts } = await collectContacts(discovery);
    const plan = planBatches(contacts, { batchSize: config().batchSize });

    const groups = plan.batches.map((batch) => ({
      name: batch.label,
      nickName: `b${String(batch.index).padStart(3, '0')}`,
      description: `Connecture batch ${batch.index} of ${plan.batches.length} — ${batch.count} recipients`,
      recipients: batch.recipients,
    }));

    const result = await writeMailingLists(target.path, groups, {
      book: body.book,
      allowWhileRunning: body.allowWhileRunning === true,
    });
    res.json({ ok: true, profile: target.name, ...result });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

/**
 * Send one batch. Dry-run unless `dryRun: false` AND the confirmation phrase
 * matches exactly.
 */
thunderbirdRouter.post('/send', async (req, res) => {
  try {
    const body = (req.body ?? {}) as {
      batchIndex?: number;
      subject?: string;
      body?: string;
      dryRun?: boolean;
      confirm?: string;
    };
    // A dry run transmits nothing, so it does not need a composed message.
    // Only a real send does.
    const dryRun = body.dryRun !== false;
    if (!dryRun && (!body.subject || !body.body)) {
      res.status(400).json({ error: 'subject and body are required to actually send' });
      return;
    }

    const discovery = await discoverThunderbird();
    const { contacts } = await collectContacts(discovery);
    const cfg = config();

    // Refuse before doing any work: a real send with no sending address would
    // be handed a confirmation phrase ending in "TO " with nothing after it.
    if (!dryRun) {
      const missing = missingMailSettings(cfg);
      if (missing.length > 0) {
        res.status(400).json({
          error: `cannot send yet — set these on the Thunderbird connector: ${missing.join(', ')}`,
          missing,
        });
        return;
      }
    }
    const plan = planBatches(contacts, { batchSize: cfg.batchSize });

    const batch = plan.batches.find((b) => b.index === Number(body.batchIndex ?? 1));
    if (!batch) {
      res.status(404).json({
        error: `no batch ${body.batchIndex ?? 1}; there are ${plan.batches.length}`,
      });
      return;
    }

    const result = await sendBatch(cfg, {
      subject: body.subject ?? '',
      body: body.body ?? '',
      recipients: batch.recipients,
      dryRun: body.dryRun,
      confirm: body.confirm,
    });

    res.json({
      batch: { index: batch.index, label: batch.label, count: batch.count },
      result,
      ...(result.dryRun
        ? {
            // Only quote a phrase when there is an address to build it from;
            // otherwise point at the setting that is actually missing.
            hint: cfg.user
              ? `to actually send, post again with dryRun:false and confirm:"${confirmationPhrase(batch.count, cfg.user)}"`
              : 'dry run only — set GMAIL_USER (the sending address) on the Thunderbird connector before a real send',
          }
        : {}),
    });
  } catch (err) {
    res.status(502).json({ error: err instanceof Error ? err.message : String(err) });
  }
});
