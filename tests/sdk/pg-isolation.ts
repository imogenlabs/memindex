import pg from 'pg';
import { createHash, randomBytes } from 'crypto';

export function quoteIdentifier(name: string): string {
  return `"${name.replaceAll('"', '""')}"`;
}

export function newApiKey(): { raw: string; hash: string } {
  const raw = `cm_${randomBytes(24).toString('hex')}`;
  const hash = createHash('sha256').update(raw).digest('hex');
  return { raw, hash };
}

export async function createIsolatedSchema(
  connectionString: string,
  prefix: string
): Promise<string> {
  const schemaName = `${prefix}_${crypto.randomUUID().replaceAll('-', '_')}`;
  const client = new pg.Client({ connectionString });
  await client.connect();
  try {
    await client.query(`CREATE SCHEMA ${quoteIdentifier(schemaName)}`);
  } finally {
    await client.end();
  }
  return schemaName;
}

export function poolForSchema(connectionString: string, schemaName: string): pg.Pool {
  return new pg.Pool({ connectionString, options: `-c search_path=${schemaName}` });
}

export async function dropSchema(
  connectionString: string,
  schemaName: string
): Promise<void> {
  const client = new pg.Client({ connectionString });
  await client.connect();
  try {
    await client.query(`DROP SCHEMA IF EXISTS ${quoteIdentifier(schemaName)} CASCADE`);
  } finally {
    await client.end();
  }
}
