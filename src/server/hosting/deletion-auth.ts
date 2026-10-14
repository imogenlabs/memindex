// SPDX-License-Identifier: Apache-2.0
//
// Who may call POST /v1/account/delete.
//
// Normal API-key auth refuses a revoked key. That is right for everything else,
// but when a subscription ends we revoke the team's keys, and the buyer must
// still be able to delete the data we are keeping for 30 days. So this check
// accepts a key that was revoked BY THE ENDING OF ITS ACCOUNT (the revocation
// time equals the account's ended_at) and nothing else revoked: a key the
// customer revoked on purpose, or that an operator revoked for another reason,
// stays refused. The key is good for this one route only; every other route
// still uses normal auth and refuses it.

import { createHash } from 'node:crypto';
import type { PostgresPool } from '../../storage/postgres/pool.js';

/** The key's team id if the key may delete that team, otherwise null. */
export async function verifyKeyForDeletion(pool: PostgresPool, rawKey: string): Promise<string | null> {
  const keyHash = createHash('sha256').update(rawKey).digest('hex');
  const res = await pool.query(
    `SELECT k.team_id, k.project_id, k.scopes, k.revoked_at, k.expires_at,
            a.status AS account_status, a.ended_at
       FROM api_keys k
       LEFT JOIN hosting_accounts a ON a.team_id = k.team_id
      WHERE k.key_hash = $1`,
    [keyHash],
  );
  const row = res.rows[0] as {
    team_id: string | null;
    project_id: string | null;
    scopes: unknown;
    revoked_at: Date | null;
    expires_at: Date | null;
    account_status: string | null;
    ended_at: Date | null;
  } | undefined;
  if (!row?.team_id || row.project_id !== null) return null;
  if (row.expires_at && row.expires_at.getTime() <= Date.now()) return null;
  const scopes = Array.isArray(row.scopes) ? row.scopes : [];
  if (!scopes.includes('memories:write') && !scopes.includes('*')) return null;
  if (row.revoked_at) {
    const revokedByEnding = row.account_status === 'ended'
      && row.ended_at !== null
      && row.ended_at.getTime() === row.revoked_at.getTime();
    if (!revokedByEnding) return null;
  }
  return row.team_id;
}
