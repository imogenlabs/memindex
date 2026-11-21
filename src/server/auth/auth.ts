import type { Database } from 'bun:sqlite';
import { betterAuth } from 'better-auth';
import { apiKey } from '@better-auth/api-key';
import { organization } from 'better-auth/plugins';
import { SettingsDefaultsManager } from '../../shared/SettingsDefaultsManager.js';
import { DATA_DIR, ensurePrivateDir } from '../../shared/paths.js';

export function createAuth(database: Database) {
  ensurePrivateDir(DATA_DIR);
  return betterAuth({
    database,
    baseURL: process.env.BETTER_AUTH_URL ?? process.env.MEMINDEX_SERVER_URL ?? SettingsDefaultsManager.get('MEMINDEX_SERVER_URL'),
    basePath: '/api/auth',
    plugins: [
      apiKey({ defaultPrefix: 'mi_' }),
      organization({
        teams: {
          enabled: true,
        },
      }),
    ],
  });
}
