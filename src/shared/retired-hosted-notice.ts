// SPDX-License-Identifier: Apache-2.0

/**
 * Remembers that SessionStart already told the user their settings point at
 * the retired hosted service (RETIRED_HOSTED_NOTICE), so it is said once, not
 * at the top of every session. A marker file in the data dir, the same idea as
 * oauth-stale.marker: present means the notice was shown.
 */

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

/**
 * Forget the notice once the settings are clean again, so a user who later
 * points memindex back at the retired service is told again.
 */
export function clearRetiredHostedNoticeMarker(dataDir: string = paths.dataDir()): void {
  try {
    unlinkSync(join(dataDir, RETIRED_HOSTED_NOTICE_MARKER));
  } catch {
    // No marker, nothing to forget.
  }
}
