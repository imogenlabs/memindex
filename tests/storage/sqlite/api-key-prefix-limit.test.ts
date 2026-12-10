import { describe, expect, it } from 'bun:test';
import { Database } from 'bun:sqlite';
import { AuthRepository, ensureServerStorageSchema } from '../../../src/storage/sqlite/index.js';

describe('AuthRepository.listActiveApiKeysByPrefix', () => {
  it('bounds active API key candidates by prefix to the 8 newest keys', () => {
    const db = new Database(':memory:');
    db.run('PRAGMA foreign_keys = ON');
    try {
      ensureServerStorageSchema(db);
      const auth = new AuthRepository(db);
      const sharedPrefix = 'mi_shared_';

      for (let i = 1; i <= 12; i++) {
        const created = auth.createApiKey({
          name: `key-${i}`,
          prefix: sharedPrefix,
          keyHash: `hash-${i}`,
          scopes: ['read'],
        });
        db.prepare('UPDATE api_keys SET created_at_epoch = ? WHERE id = ?').run(1_000 + i, created.id);
      }

      const candidates = auth.listActiveApiKeysByPrefix(sharedPrefix);
      expect(candidates).toHaveLength(8);
      expect(candidates.map(k => k.name)).toEqual([
        'key-12', 'key-11', 'key-10', 'key-9', 'key-8', 'key-7', 'key-6', 'key-5',
      ]);
    } finally {
      db.close();
    }
  });
});
