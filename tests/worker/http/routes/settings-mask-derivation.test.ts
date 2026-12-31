// SPDX-License-Identifier: Apache-2.0
//
// GET /api/settings is unauthenticated. The mask list was hand-maintained in
// SettingsRoutes beside the file-only key set. The mask now derives every
// credential-shaped file-only key, and this test pins the derivation so the
// sets cannot drift apart.

import { describe, expect, it } from 'bun:test';
import { FILE_ONLY_SETTING_KEYS, SECRET_SETTING_KEYS } from '../../../../src/services/worker/http/routes/SettingsRoutes.js';

describe('settings secret masking derivation', () => {
  it('masks every file-only credential-shaped key', () => {
    // File-only keys that are not credentials (worker host, base URLs, etc.)
    // are configuration, shown as-is by design; anything credential-shaped must
    // be in the mask set.
    const credentialShaped = [...FILE_ONLY_SETTING_KEYS].filter((key) =>
      /TOKEN|SECRET|API_KEY|_KEYS$|PASSWORD|PROFILE/.test(key));
    for (const key of credentialShaped) {
      expect(SECRET_SETTING_KEYS.has(key), key).toBe(true);
    }
  });

  it('still masks the known credential keys', () => {
    for (const key of [
      'MEMINDEX_WORKER_INGEST_TOKEN',
      'MEMINDEX_LOCAL_API_TOKEN',
      'MEMINDEX_CLOUD_SYNC_TOKEN',
      'MEMINDEX_GEMINI_API_KEYS',
      'MEMINDEX_OPENAI_COMPAT_PROFILES',
    ]) {
      expect(SECRET_SETTING_KEYS.has(key), key).toBe(true);
    }
  });

  it('does not mask display tokens or plain configuration', () => {
    for (const key of [
      'MEMINDEX_CONTEXT_SHOW_READ_TOKENS',
      'MEMINDEX_WORKER_HOST',
      'MEMINDEX_OPENAI_COMPAT_BASE_URL',
      'MEMINDEX_MODEL',
    ]) {
      expect(SECRET_SETTING_KEYS.has(key), key).toBe(false);
    }
  });
});
