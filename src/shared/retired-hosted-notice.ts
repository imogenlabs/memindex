import { existsSync, mkdirSync, unlinkSync, writeFileSync } from 'fs';
import { join } from 'path';
import { paths } from './paths.js';

export const RETIRED_HOSTED_NOTICE_MARKER = 'retired-hosted-notice.marker';

export function hasShownRetiredHostedNotice(dataDir: string = paths.dataDir()): boolean {
  return existsSync(join(dataDir, RETIRED_HOSTED_NOTICE_MARKER));
}

export function markRetiredHostedNoticeShown(dataDir: string = paths.dataDir()): void {
  if (!existsSync(dataDir)) mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  writeFileSync(join(dataDir, RETIRED_HOSTED_NOTICE_MARKER), new Date().toISOString(), {
    encoding: 'utf-8',
    mode: 0o600,
  });
}

export function clearRetiredHostedNoticeMarker(dataDir: string = paths.dataDir()): void {
  try {
    unlinkSync(join(dataDir, RETIRED_HOSTED_NOTICE_MARKER));
  } catch {
  }
}
