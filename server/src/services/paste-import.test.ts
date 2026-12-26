import { describe, expect, it } from 'vitest';
import { parseDarkbloomBundle, parseBusBundle } from './paste-import.js';
import { parseCloudflareBundle } from './cloudflare-import.js';

describe('parseBusBundle', () => {
  const bundle = [
    'MiMo / hermes-aibus — bus credentials',
    '',
    'Bus key     aibus_2f1c9d4e7b6a8c3f5d2e1a0b',
    'Health      http://127.0.0.1:8787/health   (no auth)',
    '',
    'Endpoint (this box)     http://127.0.0.1:8787',
    'Endpoint (LAN / other AI) http://172.24.214.47:8787',
  ].join('\n');

  it('extracts the bus key', () => {
    expect(parseBusBundle(bundle).CONNECTURE_BUS_KEY).toBe('aibus_2f1c9d4e7b6a8c3f5d2e1a0b');
  });

  it('prefers the loopback endpoint over the LAN address', () => {
    // The LAN address goes stale when DHCP moves; loopback always means "here".
    expect(parseBusBundle(bundle).CONNECTURE_BUS_URL).toBe('http://127.0.0.1:8787');
  });

  it('falls back to any URL when no loopback endpoint is listed', () => {
    const lanOnly = 'Bus key aibus_abc123\nEndpoint http://10.0.0.5:8787';
    expect(parseBusBundle(lanOnly).CONNECTURE_BUS_URL).toBe('http://10.0.0.5:8787');
  });

  it('returns nothing rather than guessing when the file is unrelated', () => {
    expect(parseBusBundle('no credentials in here')).toEqual({});
  });
});

describe('parseDarkbloomBundle', () => {
  it('extracts the key and the /v1 base URL', () => {
    const parsed = parseDarkbloomBundle(
      'Darkbloom\nKey: sk-db-9a8b7c6d5e4f\nBase: https://api.darkbloom.dev/v1',
    );
    expect(parsed.DARKBLOOM_API_KEY).toBe('sk-db-9a8b7c6d5e4f');
    expect(parsed.DARKBLOOM_BASE_URL).toBe('https://api.darkbloom.dev/v1');
  });

  it('keys on the sk-db- prefix and ignores other keys in the file', () => {
    const parsed = parseDarkbloomBundle('openai sk-proj-nope\ndarkbloom sk-db-realkey');
    expect(parsed.DARKBLOOM_API_KEY).toBe('sk-db-realkey');
  });

  it('does not invent a base URL when none is present', () => {
    expect(parseDarkbloomBundle('sk-db-onlykey').DARKBLOOM_BASE_URL).toBeUndefined();
  });
});

describe('parseCloudflareBundle', () => {
  it('reads label-then-value pairs', () => {
    const parsed = parseCloudflareBundle(
      ['Account ID', '55ea94c97776ee32025441aadbe89322', 'API Token', 'cfat_abcdef123456'].join(
        '\n',
      ),
    );
    expect(parsed.CLOUDFLARE_ACCOUNT_ID).toBe('55ea94c97776ee32025441aadbe89322');
    expect(parsed.CLOUDFLARE_API_TOKEN).toBe('cfat_abcdef123456');
  });

  it('prefers a scoped token over a global key', () => {
    const parsed = parseCloudflareBundle(
      ['Account ID', '55ea94c97776ee32025441aadbe89322', 'token cfat_scoped123'].join('\n'),
    );
    expect(parsed.CLOUDFLARE_API_TOKEN).toBe('cfat_scoped123');
  });

  it('falls back to a bare 32-hex line for the account id', () => {
    const parsed = parseCloudflareBundle('55ea94c97776ee32025441aadbe89322');
    expect(parsed.CLOUDFLARE_ACCOUNT_ID).toBe('55ea94c97776ee32025441aadbe89322');
  });

  it('distinguishes the R2 access key id from its secret', () => {
    const parsed = parseCloudflareBundle(
      [
        'Access Key ID',
        'abcdef0123456789abcdef',
        'Secret Access Key',
        'z'.repeat(64),
        'Endpoint',
        'https://55ea94c9.r2.cloudflarestorage.com',
      ].join('\n'),
    );
    expect(parsed.R2_ACCESS_KEY_ID).toBe('abcdef0123456789abcdef');
    expect(parsed.R2_SECRET_ACCESS_KEY).toBe('z'.repeat(64));
    expect(parsed.R2_ENDPOINT).toBe('https://55ea94c9.r2.cloudflarestorage.com');
  });

  it('does not mistake a short secret line for an access key id', () => {
    const parsed = parseCloudflareBundle('Access Key ID\nshort');
    expect(parsed.R2_ACCESS_KEY_ID).toBeUndefined();
  });

  it('returns nothing on an unrelated file', () => {
    expect(parseCloudflareBundle('just some notes')).toEqual({});
  });
});
