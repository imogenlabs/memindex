// SPDX-License-Identifier: Apache-2.0
//
// LemonSqueezy signs every webhook with an HMAC-SHA256 of the exact bytes it
// sent, under the shared signing secret, hex encoded, in the X-Signature
// header. The check must run over the raw bytes: pretty-printed JSON parsed
// and printed again is a different document and never matches.
//
// Unlike a dev-friendly checker, this one FAILS CLOSED: no secret means every
// delivery is refused.

import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

export type SignatureVerdict =
  | { ok: true }
  | { ok: false; reason: 'no-secret' | 'missing-signature' | 'signature-mismatch' };

/**
 * Constant-time equality that accepts unequal lengths: both sides are hashed
 * to 32 bytes first, so timingSafeEqual cannot throw on attacker input.
 */
export function signaturesMatch(provided: string, expected: string): boolean {
  const a = createHash('sha256').update(provided).digest();
  const b = createHash('sha256').update(expected).digest();
  return timingSafeEqual(a, b);
}

export function verifyLemonSignature(input: {
  secret: string;
  signature: string | undefined;
  rawBody: Buffer;
}): SignatureVerdict {
  if (!input.secret) return { ok: false, reason: 'no-secret' };
  if (typeof input.signature !== 'string' || input.signature === '') {
    return { ok: false, reason: 'missing-signature' };
  }
  const expected = createHmac('sha256', input.secret).update(input.rawBody).digest('hex');
  return signaturesMatch(input.signature, expected) ? { ok: true } : { ok: false, reason: 'signature-mismatch' };
}
