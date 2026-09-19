import { randomBytes } from 'node:crypto';

/**
 * The MSP command-id handle is specified as UUIDv7 (time-ordered), and the
 * server is strict about it, so `crypto.randomUUID()` (v4) is not a substitute.
 *
 * Layout: 48-bit big-endian millisecond timestamp, 4-bit version (7),
 * 12 random bits, 2-bit variant (10), 62 random bits.
 */
export function uuidv7(): string {
  const now = BigInt(Date.now());
  const bytes = randomBytes(16);

  // 48-bit timestamp in the first 6 bytes.
  bytes[0] = Number((now >> 40n) & 0xffn);
  bytes[1] = Number((now >> 32n) & 0xffn);
  bytes[2] = Number((now >> 24n) & 0xffn);
  bytes[3] = Number((now >> 16n) & 0xffn);
  bytes[4] = Number((now >> 8n) & 0xffn);
  bytes[5] = Number(now & 0xffn);

  // Version 7 in the high nibble of byte 6.
  bytes[6] = (bytes[6] & 0x0f) | 0x70;
  // Variant 10xx in the high bits of byte 8.
  bytes[8] = (bytes[8] & 0x3f) | 0x80;

  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
