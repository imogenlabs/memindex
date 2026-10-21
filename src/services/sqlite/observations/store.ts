
import { createHash } from 'crypto';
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
    .update([memorySessionId || '', title || '', narrative || ''].join('\x00'))
    .digest('hex')
    .slice(0, 16);
}
