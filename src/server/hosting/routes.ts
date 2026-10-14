// SPDX-License-Identifier: Apache-2.0

import express, { type Application, type Request, type Response } from 'express';
import type { RouteHandler } from '../../services/server/Server.js';
import type { PostgresPool } from '../../storage/postgres/pool.js';
import { logger } from '../../utils/logger.js';
import { parseBearerToken } from '../middleware/request-auth-helpers.js';
import { verifyKeyForDeletion } from './deletion-auth.js';
import { handleLemonWebhook, type WebhookDeps } from './webhook.js';
import type { HostingStore } from './store.js';

/**
 * POST /v1/webhooks/lemonsqueezy. Mounted BEFORE the JSON body parser: the
 * signature covers the exact bytes LemonSqueezy sent, so this route takes the
 * body as a Buffer and parses it itself after the check.
 */
export class HostingWebhookRoutes implements RouteHandler {
  constructor(private readonly deps: WebhookDeps) {}

  setupRoutes(app: Application): void {
    const rawBody = express.raw({ type: () => true, limit: '64kb' });
    app.post('/v1/webhooks/lemonsqueezy', rawBody, async (req: Request, res: Response) => {
      try {
        const result = await handleLemonWebhook(this.deps, {
          rawBody: Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0),
          signature: req.header('x-signature'),
        });
        res.status(result.status).json(result.body);
      } catch (error) {
        logger.error('SYSTEM', 'webhook failed', {}, error instanceof Error ? error : new Error(String(error)));
        res.status(500).json({ error: 'Webhook failed' });
      }
    });
  }
}

export interface HostingAccountRoutesOptions {
  pool: PostgresPool;
  store: HostingStore;
  now?: () => Date;
}

/**
 * POST /v1/account/delete: a customer deletes their own team's data at once.
 * Needs a team-wide key that can write, and the team's own id in the body, so
 * a stolen project key or a stray call cannot do it. Unknown, foreign and
 * wrong ids all get the same answer. It does its own key check (deletion-auth.ts)
 * because a customer whose service has ended has revoked keys, and still has
 * the right to delete what is kept for them.
 */
export class HostingAccountRoutes implements RouteHandler {
  constructor(private readonly options: HostingAccountRoutesOptions) {}

  setupRoutes(app: Application): void {
    app.post('/v1/account/delete', async (req: Request, res: Response) => {
      const refuse = () => res.status(403).json({
        error: 'Forbidden',
        message: 'Deleting an account needs a team-wide key and {"confirm": "<your team id>"}',
      });
      const rawKey = parseBearerToken(req.header('authorization') ?? '') || req.header('x-api-key')?.trim() || null;
      if (!rawKey) {
        res.status(401).json({ error: 'Unauthorized', message: 'Missing API key (Authorization: Bearer <key>)' });
        return;
      }
      try {
        const teamId = await verifyKeyForDeletion(this.options.pool, rawKey);
        const confirm = (req.body as { confirm?: unknown } | undefined)?.confirm;
        if (!teamId || typeof confirm !== 'string' || confirm !== teamId) {
          refuse();
          return;
        }
        const deleted = await this.options.store.deleteTeamNow(teamId, (this.options.now ?? (() => new Date()))());
        if (!deleted) {
          refuse();
          return;
        }
        logger.info('SYSTEM', 'account deleted at the customer\'s request', { teamId });
        res.status(200).json({ deleted: true });
      } catch (error) {
        logger.error('SYSTEM', 'account delete failed', {}, error instanceof Error ? error : new Error(String(error)));
        res.status(500).json({ error: 'Could not delete the account' });
      }
    });
  }
}
