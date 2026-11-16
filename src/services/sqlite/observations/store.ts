
import { createHash } from 'crypto';
import { encodeHashTuple } from '../../../shared/hash-tuple.js';
import { logger } from '../../../utils/logger.js';

export function hasStorableTitle(title: string | null | undefined): title is string {
  return typeof title === 'string' && title.trim() !== '';
}

export function computeObservationContentHash(
  memorySessionId: string,
  title: string | null,
  narrative: string | null
): string {
  return createHash('sha256')
    .update(encodeHashTuple([memorySessionId || '', title || '', narrative || '']))
    .digest('hex')
    .slice(0, 16);
}
