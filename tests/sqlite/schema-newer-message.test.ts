import { describe, expect, it } from 'bun:test';
import { Database } from 'bun:sqlite';
import {
  LATEST_SCHEMA_VERSION,
  SchemaNewerThanBinaryError,
  assertSchemaWriterCompatible,
} from '../../src/services/sqlite/connection.js';

describe('a database newer than the plugin', () => {
  it('is refused with one plain line that names the update command', () => {
    const db = new Database(':memory:');
    db.run(`PRAGMA user_version = ${LATEST_SCHEMA_VERSION + 2}`);
    let caught: unknown;
    try {
      assertSchemaWriterCompatible(db, LATEST_SCHEMA_VERSION);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(SchemaNewerThanBinaryError);
    const message = (caught as Error).message;
    expect(message).not.toContain('\n');
    expect(message).toContain('npx memindex@latest update');
    expect(message).toContain(`v${LATEST_SCHEMA_VERSION + 2}`);
    expect(message).toContain('not being saved');
  });
});
