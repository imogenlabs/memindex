import { expect, test, spyOn } from 'bun:test';
import { Database } from 'bun:sqlite';
import { ProjectsRepository, ServerSessionsRepository } from '../../../src/storage/sqlite/index.js';
import { SettingsDefaultsManager } from '../../../src/shared/SettingsDefaultsManager.js';
import { _resetRedactionConfigCache } from '../../../src/utils/redaction.js';

for (const enabled of [true, false]) {
  test(`SQLite session metadata honors redaction=${enabled}`, () => {
    const db = new Database(':memory:');
    const settings = spyOn(SettingsDefaultsManager, 'loadFromFile').mockImplementation(() => ({
      ...SettingsDefaultsManager.getAllDefaults(), MEMINDEX_REDACT_ENABLED: String(enabled),
    }));
    _resetRedactionConfigCache();
    try {
      const project = new ProjectsRepository(db).create({ name: 'Capture privacy' });
      const secret = `sk-${'FixtureKey123'.repeat(3)}`;
      const session = new ServerSessionsRepository(db).create({ projectId: project.id,
        metadata: { nested: { value: secret }, private: '<private>hidden</private>', ordinary: ' keep this ' } });
      expect(session.metadata.nested).toEqual({ value: enabled ? "<redacted type='openai_key'/>" : secret });
      expect(session.metadata.private).toBe('');
      expect(session.metadata.ordinary).toBe(' keep this ');
    } finally { db.close(); settings.mockRestore(); _resetRedactionConfigCache(); }
  });
}
