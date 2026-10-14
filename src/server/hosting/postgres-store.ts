// SPDX-License-Identifier: Apache-2.0

import type { PostgresPool, PostgresPoolClient } from '../../storage/postgres/pool.js';
import { withPostgresTransaction } from '../../storage/postgres/pool.js';
import { PostgresAuthRepository } from '../../storage/postgres/auth.js';
import { PostgresProjectsRepository } from '../../storage/postgres/projects.js';
import { PostgresTeamsRepository } from '../../storage/postgres/teams.js';
import { newId } from '../../storage/postgres/utils.js';
import type { MailResult } from './mailer.js';
import type {
  HostingStore, LifecycleInput, LifecycleOutcome, ProvisionInput, ProvisionOutcome,
} from './store.js';

const DAY_MS = 86_400_000;
export const HOSTING_KEY_SCOPES = ['memories:read', 'memories:write'];

class DeliveryFailed extends Error {
  constructor(readonly mail: Extract<MailResult, { sent: false }>) { super('welcome email was not sent'); }
}

interface AccountRow {
  id: string;
  team_id: string | null;
  status: string;
  last_event_at: Date | null;
}

export class PostgresHostingStore implements HostingStore {
  constructor(private readonly pool: PostgresPool) {}

  async provision(input: ProvisionInput): Promise<ProvisionOutcome> {
    try {
      return await withPostgresTransaction(this.pool, async (client) => {
        if (!await claimDelivery(client, input.deliveryId, input.eventName)) {
          return { status: 'duplicate' as const };
        }
        // Two different deliveries for one order (a replayed purchase under a
        // new id) still make one team: order_id is unique.
        const accountId = newId();
        const inserted = await client.query(
          `INSERT INTO hosting_accounts (id, order_id, email, variant_id, test_mode, status)
           VALUES ($1, $2, $3, $4, $5, 'active')
           ON CONFLICT (order_id) DO NOTHING
           RETURNING id`,
          [accountId, input.orderId, input.email, input.variantId, input.testMode],
        );
        if (inserted.rowCount === 0) return { status: 'duplicate' as const };

        const team = await new PostgresTeamsRepository(client).create({
          name: `hosting-${input.orderId}`,
          metadata: { hosting: true, orderId: input.orderId },
        });
        const project = await new PostgresProjectsRepository(client).create({ teamId: team.id, name: 'default' });
        await new PostgresAuthRepository(client).createApiKey({
          keyHash: input.keyHash,
          teamId: team.id,
          scopes: HOSTING_KEY_SCOPES,
          actorId: 'system:hosting-purchase',
        });
        const mail = await input.deliver({ teamId: team.id, projectId: project.id });
        if (!mail.sent) throw new DeliveryFailed(mail);
        await client.query(
          `UPDATE hosting_accounts SET team_id = $2, email_outcome = 'sent', updated_at = now() WHERE id = $1`,
          [accountId, team.id],
        );
        return { status: 'created' as const, teamId: team.id, projectId: project.id };
      });
    } catch (error) {
      if (error instanceof DeliveryFailed) return { status: 'delivery_failed', mail: error.mail };
      throw error;
    }
  }

  async applyLifecycle(input: LifecycleInput): Promise<LifecycleOutcome> {
    return withPostgresTransaction(this.pool, async (client) => {
      const found = await client.query<AccountRow>(
        `SELECT id, team_id, status, last_event_at FROM hosting_accounts
          WHERE order_id = $1 OR ($2::text IS NOT NULL AND subscription_id = $2)
          ORDER BY (order_id = $1) DESC
          LIMIT 1
          FOR UPDATE`,
        [input.orderId, input.subscriptionId],
      );
      const account = found.rows[0];
      // Not recorded as delivered: the purchase may simply not have landed yet.
      if (!account) return { status: 'unknown_account' as const };
      if (!await claimDelivery(client, input.deliveryId, input.eventName)) return { status: 'duplicate' as const };

      // LemonSqueezy can deliver late and out of order. An event older than one
      // already applied (a cancellation arriving after the resume that undid
      // it) must not end a paying customer's service.
      if (input.eventAt && account.last_event_at && input.eventAt.getTime() < account.last_event_at.getTime()) {
        return { status: 'stale' as const };
      }
      if (input.eventAt) {
        await client.query('UPDATE hosting_accounts SET last_event_at = $2 WHERE id = $1', [account.id, input.eventAt]);
      }

      let accountStatus = account.status;
      if (input.kind === 'link') {
        await client.query(
          `UPDATE hosting_accounts SET subscription_id = COALESCE(subscription_id, $2), updated_at = $3 WHERE id = $1`,
          [account.id, input.subscriptionId, input.now],
        );
      } else if (input.kind === 'cancelled' && account.status === 'active') {
        accountStatus = 'cancelling';
        await client.query(
          `UPDATE hosting_accounts SET status = 'cancelling', ends_at = $2, updated_at = $3 WHERE id = $1`,
          [account.id, input.endsAt, input.now],
        );
      } else if (input.kind === 'resumed' && account.status === 'cancelling') {
        accountStatus = 'active';
        await client.query(
          `UPDATE hosting_accounts SET status = 'active', ends_at = NULL, updated_at = $2 WHERE id = $1`,
          [account.id, input.now],
        );
      } else if (input.kind === 'ended' && (account.status === 'active' || account.status === 'cancelling')) {
        accountStatus = 'ended';
        if (account.team_id) {
          await client.query(
            `UPDATE api_keys SET revoked_at = $2, updated_at = $2 WHERE team_id = $1 AND revoked_at IS NULL`,
            [account.team_id, input.now],
          );
        }
        await client.query(
          `UPDATE hosting_accounts
              SET status = 'ended', ended_at = $2, delete_after = $3, updated_at = $2
            WHERE id = $1`,
          [account.id, input.now, new Date(input.now.getTime() + input.retentionDays * DAY_MS)],
        );
      }
      return { status: 'applied' as const, accountStatus };
    });
  }

  async sweepDue(now: Date): Promise<string[]> {
    const due = await this.pool.query<{ team_id: string }>(
      `SELECT team_id FROM hosting_accounts
        WHERE status = 'ended' AND delete_after <= $1 AND team_id IS NOT NULL
        ORDER BY delete_after`,
      [now],
    );
    const deleted: string[] = [];
    for (const row of due.rows) {
      // Re-checked under the lock inside, so a sweep and a delete-now cannot both act.
      if (await this.deleteTeam(row.team_id, now, 'due')) deleted.push(row.team_id);
    }
    return deleted;
  }

  async deleteTeamNow(teamId: string, now: Date): Promise<boolean> {
    return this.deleteTeam(teamId, now, 'any');
  }

  private async deleteTeam(teamId: string, now: Date, when: 'due' | 'any'): Promise<boolean> {
    return withPostgresTransaction(this.pool, async (client) => {
      const team = await client.query('SELECT id FROM teams WHERE id = $1 FOR UPDATE', [teamId]);
      if (team.rowCount === 0) return false;
      if (when === 'due') {
        const still = await client.query(
          `SELECT 1 FROM hosting_accounts WHERE team_id = $1 AND status = 'ended' AND delete_after <= $2`,
          [teamId, now],
        );
        if (still.rowCount === 0) return false;
      }
      await client.query(
        `UPDATE hosting_accounts
            SET status = 'deleted', deleted_at = $2, email = NULL, updated_at = $2
          WHERE team_id = $1`,
        [teamId, now],
      );
      await client.query(
        `DELETE FROM rate_limit_counters WHERE subject_id IN (SELECT id FROM api_keys WHERE team_id = $1)`,
        [teamId],
      );
      // The audit log is not cascaded: its team link is SET NULL, which breaks
      // its own project-needs-a-team check for any entry that names a project,
      // and the entries describe the departing customer anyway.
      await client.query('DELETE FROM audit_log WHERE team_id = $1', [teamId]);
      // Captured content first, in the order purgeProjectMemory uses: a
      // session-summary job needs its session, so letting the cascade delete
      // the session first would break the job's own check and roll this back.
      for (const table of ['observations', 'observation_generation_jobs', 'agent_events', 'server_sessions']) {
        await client.query(`DELETE FROM ${table} WHERE team_id = $1`, [teamId]);
      }
      // Everything else the team owns hangs off teams(id) ON DELETE CASCADE.
      await client.query('DELETE FROM teams WHERE id = $1', [teamId]);
      return true;
    });
  }
}

async function claimDelivery(client: PostgresPoolClient, deliveryId: string, eventName: string): Promise<boolean> {
  const res = await client.query(
    `INSERT INTO hosting_deliveries (delivery_id, event_name) VALUES ($1, $2)
     ON CONFLICT (delivery_id) DO NOTHING`,
    [deliveryId, eventName],
  );
  return (res.rowCount ?? 0) > 0;
}
