// SPDX-License-Identifier: Apache-2.0
//
// AMEM-14: the webhook route over real HTTP, with a stub store that fails the
// test if it is touched. This is where "unsigned or wrongly signed requests do
// nothing" and "the feature is off" are proven; the database side is in
// hosting-billing.test.ts.

import { afterEach, beforeEach, describe, expect, it, mock, spyOn } from 'bun:test';
import { Server } from '../../../src/services/server/Server.js';
import { HostingWebhookRoutes } from '../../../src/server/hosting/routes.js';
import { readHostingBillingConfig, type HostingBillingConfig } from '../../../src/server/hosting/config.js';
import { RecordingMailer, UnconfiguredMailer, type Mailer, type MailMessage, type MailResult } from '../../../src/server/hosting/mailer.js';
import type { HostingStore, LifecycleInput, ProvisionInput } from '../../../src/server/hosting/store.js';
import { logger } from '../../../src/utils/logger.js';
import {
  encode, generateSecret, hostingEnv, orderCreated, orderRefunded, OTHER_PRODUCT_VARIANT,
  sign, subscriptionEvent, testConfig,
} from './fixtures.js';

class StubStore implements HostingStore {
  provisioned: ProvisionInput[] = [];
  lifecycle: LifecycleInput[] = [];
  lifecycleResult: 'applied' | 'duplicate' | 'unknown_account' = 'applied';
  async provision(input: ProvisionInput) {
    this.provisioned.push(input);
    const mail = await input.deliver({ teamId: 'team-stub', projectId: 'project-stub' });
    if (!mail.sent) return { status: 'delivery_failed' as const, mail };
    return { status: 'created' as const, teamId: 'team-stub', projectId: 'project-stub' };
  }
  async applyLifecycle(input: LifecycleInput) {
    this.lifecycle.push(input);
    if (this.lifecycleResult === 'applied') return { status: 'applied' as const, accountStatus: 'ended' };
    return { status: this.lifecycleResult };
  }
  async sweepDue() { return []; }
  async deleteTeamNow() { return false; }
  get touched(): number { return this.provisioned.length + this.lifecycle.length; }
}

/** Remembers the text it was asked to send, then says mail is not set up. */
class CapturingUnconfiguredMailer implements Mailer {
  texts: string[] = [];
  async send(m: MailMessage): Promise<MailResult> {
    this.texts.push(m.text);
    return new UnconfiguredMailer().send();
  }
}

describe('POST /v1/webhooks/lemonsqueezy', () => {
  let server: Server;
  let base: string;
  let secret: string;
  let store: StubStore;
  let mailer: Mailer;
  let config: () => HostingBillingConfig;
  let now: Date;
  const spies: ReturnType<typeof spyOn>[] = [];

  beforeEach(async () => {
    secret = generateSecret();
    store = new StubStore();
    mailer = new RecordingMailer();
    config = () => testConfig(secret);
    now = new Date('2026-10-14T12:00:00Z');
    for (const level of ['info', 'warn', 'error', 'debug'] as const) {
      spies.push(spyOn(logger, level).mockImplementation(() => {}));
    }
    server = new Server({
      getInitializationComplete: () => true, getMcpReady: () => true,
      onShutdown: mock(() => Promise.resolve()), onRestart: mock(() => Promise.resolve()),
      workerPath: '/test/worker.cjs', runtime: 'server-beta',
      getAiStatus: () => ({ provider: 'disabled', authMethod: 'api-key', lastInteraction: null }),
      preBodyParserRoutes: [new HostingWebhookRoutes({
        readConfig: () => config(), store, mailer: { send: m => mailer.send(m) }, now: () => now,
      })],
    });
    server.finalizeRoutes();
    await server.listen(0, '127.0.0.1');
    const addr = server.getHttpServer()?.address();
    if (!addr || typeof addr === 'string') throw new Error('no port');
    base = `http://127.0.0.1:${addr.port}`;
  });

  afterEach(async () => {
    try { await server.close(); } catch (e: unknown) {
      if ((e as NodeJS.ErrnoException)?.code !== 'ERR_SERVER_NOT_RUNNING') throw e;
    }
    spies.splice(0).forEach(s => s.mockRestore());
  });

  async function post(body: string, signature: string | null | undefined, contentType = 'application/json') {
    const headers: Record<string, string> = { 'Content-Type': contentType };
    if (signature) headers['X-Signature'] = signature;
    const res = await fetch(`${base}/v1/webhooks/lemonsqueezy`, { method: 'POST', headers, body });
    return { status: res.status, json: await res.json().catch(() => null) as Record<string, unknown> | null };
  }
  const signed = (payload: unknown) => {
    const body = encode(payload);
    return post(body, sign(secret, body));
  };

  it('reads the signature over the raw pretty-printed bytes, not a re-stringified copy', async () => {
    const res = await signed(orderCreated({ orderId: '1001' }));
    expect(res.status).toBe(200);
    expect(res.json).toEqual({ outcome: 'created' });
    expect(store.provisioned).toHaveLength(1);
    expect(store.provisioned[0]).toMatchObject({ orderId: '1001', email: 'buyer@example.test', testMode: true, deliveryId: 'order_created:1001' });
  });

  it('refuses a request with a bad signature and does nothing', async () => {
    const body = encode(orderCreated({ orderId: '1002' }));
    const res = await post(body, sign(generateSecret(), body));
    expect(res.status).toBe(401);
    expect(store.touched).toBe(0);
    expect((mailer as RecordingMailer).sent).toHaveLength(0);
  });

  it('refuses an unsigned request, an empty signature, and a signature of a different body', async () => {
    const body = encode(orderCreated({ orderId: '1003' }));
    expect((await post(body, null)).status).toBe(401);
    expect((await post(body, '')).status).toBe(401);
    expect((await post(body, sign(secret, `${body}\n`))).status).toBe(401);
    expect(store.touched).toBe(0);
  });

  it('refuses everything when no secret is configured (it does not fall back to unverified)', async () => {
    config = () => testConfig('');
    const body = encode(orderCreated({ orderId: '1004' }));
    expect((await post(body, sign('', body))).status).toBe(401);
    expect(store.touched).toBe(0);
  });

  it('answers 404 and does nothing when hosting billing is off, even for a correctly signed request', async () => {
    config = () => readHostingBillingConfig({});
    const body = encode(orderCreated({ orderId: '1005' }));
    const res = await post(body, sign(secret, body));
    expect(res.status).toBe(404);
    expect(store.touched).toBe(0);
  });

  it('answers 503 and does nothing when the switch is misconfigured', async () => {
    config = () => readHostingBillingConfig({ MEMINDEX_HOSTING_BILLING: 'live' });
    const body = encode(orderCreated({ orderId: '1006' }));
    expect((await post(body, sign(secret, body))).status).toBe(503);
    expect(store.touched).toBe(0);
  });

  it('refuses a live-mode payload on a test-mode server, and the reverse', async () => {
    expect((await signed(orderCreated({ orderId: '1007', testMode: false }))).status).toBe(400);
    config = () => testConfig(secret, { mode: 'live' });
    expect((await signed(orderCreated({ orderId: '1008', testMode: true }))).status).toBe(400);
    expect(store.touched).toBe(0);
  });

  it('refuses a signed body that is not a LemonSqueezy event', async () => {
    for (const junk of ['not json', '{}', '{"meta":{},"data":{}}']) {
      expect((await post(junk, sign(secret, junk))).status).toBe(400);
    }
    expect(store.touched).toBe(0);
  });

  it('ignores another product from the same store, an unpaid order, and events that need no action', async () => {
    expect((await signed(orderCreated({ orderId: '1009', variantId: OTHER_PRODUCT_VARIANT }))).json).toMatchObject({ outcome: 'ignored' });
    expect((await signed(orderCreated({ orderId: '1010', status: 'pending' }))).json).toMatchObject({ outcome: 'ignored' });
    const paymentFailed = subscriptionEvent({ event: 'subscription_payment_failed', subscriptionId: '55', orderId: '1011' });
    expect((await signed(paymentFailed)).json).toMatchObject({ outcome: 'ignored' });
    expect((await signed(orderRefunded('1011', 'partial_refund'))).json).toMatchObject({ outcome: 'ignored' });
    expect(store.touched).toBe(0);
  });

  it('records a paid order with no buyer email for support instead of making a team nobody can reach', async () => {
    const res = await signed(orderCreated({ orderId: '1012', email: null }));
    expect(res.json).toEqual({ outcome: 'no_buyer_email' });
    expect(store.touched).toBe(0);
  });

  it('with mail unconfigured: 503 so LemonSqueezy retries, says so in the log, and never logs the key', async () => {
    const capture = new CapturingUnconfiguredMailer();
    mailer = capture;
    const res = await signed(orderCreated({ orderId: '1013' }));
    expect(res.status).toBe(503);
    expect(capture.texts).toHaveLength(1);
    const key = capture.texts[0]!.match(/cmem_[0-9a-f]{48}/)![0];
    const logged = spies.flatMap(s => s.mock.calls).map(call => JSON.stringify(call));
    expect(logged.some(line => line.includes('mail is not configured'))).toBe(true);
    expect(logged.some(line => line.includes(key))).toBe(false);
    expect(logged.some(line => line.includes(key.slice(5, 25)))).toBe(false);
  });

  it('emails the key to the buyer, and only the hash goes to the store', async () => {
    const recorder = mailer as RecordingMailer;
    await signed(orderCreated({ orderId: '1014', email: 'who@example.test' }));
    expect(recorder.sent).toHaveLength(1);
    expect(recorder.sent[0]!.to).toBe('who@example.test');
    const key = recorder.sent[0]!.text.match(/cmem_[0-9a-f]{48}/)![0];
    expect(JSON.stringify(store.provisioned[0])).not.toContain(key);
    const { createHash } = await import('node:crypto');
    expect(store.provisioned[0]!.keyHash).toBe(createHash('sha256').update(key).digest('hex'));
  });

  it('routes subscription events: cancelled only records the end date, expired and a full refund end it now', async () => {
    const sub = (event: string, over: Record<string, unknown> = {}) =>
      subscriptionEvent({ event, subscriptionId: '55', orderId: '2001', ...over } as never);
    await signed(sub('subscription_created'));
    await signed(sub('subscription_cancelled', { endsAt: '2026-11-14T12:00:00Z' }));          // in the future
    await signed(sub('subscription_cancelled', { endsAt: '2026-10-01T12:00:00Z', updatedAt: 'x' })); // already past: still only a cancel
    await signed(sub('subscription_resumed', { updatedAt: 'y' }));
    await signed(sub('subscription_expired', { updatedAt: 'z' }));
    await signed(orderRefunded('2001', 'refunded'));
    expect(store.lifecycle.map(l => l.kind)).toEqual(['link', 'cancelled', 'cancelled', 'resumed', 'ended', 'ended']);
    expect(store.lifecycle[1]!.endsAt?.toISOString()).toBe('2026-11-14T12:00:00.000Z');
    expect(store.lifecycle.every(l => l.orderId === '2001')).toBe(true);
    expect(store.lifecycle[0]!.retentionDays).toBe(30);
  });

  it('gives the cancel/resume/cancel again sequence distinct delivery ids but a redelivery the same one', async () => {
    const first = subscriptionEvent({ event: 'subscription_cancelled', subscriptionId: '56', orderId: '2002', endsAt: '2026-11-14T00:00:00Z', updatedAt: 'a' });
    const again = subscriptionEvent({ event: 'subscription_cancelled', subscriptionId: '56', orderId: '2002', endsAt: '2026-12-14T00:00:00Z', updatedAt: 'b' });
    await signed(first);
    await signed(first);
    await signed(again);
    const ids = store.lifecycle.map(l => l.deliveryId);
    expect(ids[0]).toBe(ids[1]);
    expect(ids[2]).not.toBe(ids[0]);
  });

  it('answers 503 for a lifecycle event whose purchase has not arrived, so it is retried', async () => {
    store.lifecycleResult = 'unknown_account';
    expect((await signed(subscriptionEvent({ event: 'subscription_expired', subscriptionId: '57', orderId: '2003' }))).status).toBe(503);
  });

  it('answers 200 "duplicate" when the store has seen the delivery', async () => {
    store.lifecycleResult = 'duplicate';
    expect((await signed(subscriptionEvent({ event: 'subscription_expired', subscriptionId: '58', orderId: '2004' }))).json).toEqual({ outcome: 'duplicate' });
  });
});
