// SPDX-License-Identifier: Apache-2.0
//
// AMEM-14: the switch, the signature check and the mailer, with no server and no database.

import { describe, expect, it } from 'bun:test';
import {
  HostingBillingConfigError,
  readHostingBillingConfig,
} from '../../../src/server/hosting/config.js';
import { signaturesMatch, verifyLemonSignature } from '../../../src/server/hosting/signature.js';
import {
  buildWelcomeEmail,
  createMailerFromEnv,
  RecordingMailer,
  ResendMailer,
  UnconfiguredMailer,
} from '../../../src/server/hosting/mailer.js';
import { generateSecret, hostingEnv, sign } from './fixtures.js';

describe('hosting billing switch (AC3)', () => {
  it('is off when nothing is set, and off when set to off', () => {
    expect(readHostingBillingConfig({}).mode).toBe('off');
    expect(readHostingBillingConfig({ MEMINDEX_HOSTING_BILLING: 'off' }).mode).toBe('off');
    expect(readHostingBillingConfig({ MEMINDEX_HOSTING_BILLING: '' }).mode).toBe('off');
  });

  it('turns on in test mode only with the secret, variants and public address', () => {
    const secret = generateSecret();
    expect(readHostingBillingConfig(hostingEnv(secret))).toMatchObject({ mode: 'test', webhookSecret: secret, retentionDays: 30 });
    for (const missing of [
      'MEMINDEX_LEMONSQUEEZY_WEBHOOK_SECRET',
      'MEMINDEX_LEMONSQUEEZY_VARIANT_IDS',
      'MEMINDEX_PUBLIC_URL',
    ]) {
      const env = hostingEnv(secret);
      delete env[missing];
      expect(() => readHostingBillingConfig(env)).toThrow(HostingBillingConfigError);
    }
  });

  it('refuses live unless the second confirmation says yes', () => {
    const secret = generateSecret();
    expect(() => readHostingBillingConfig(hostingEnv(secret, { MEMINDEX_HOSTING_BILLING: 'live' }))).toThrow(/LIVE_CONFIRMED/);
    for (const wrong of ['true', '1', 'YES', 'y', '']) {
      expect(() => readHostingBillingConfig(hostingEnv(secret, {
        MEMINDEX_HOSTING_BILLING: 'live', MEMINDEX_HOSTING_BILLING_LIVE_CONFIRMED: wrong,
      }))).toThrow(HostingBillingConfigError);
    }
    expect(readHostingBillingConfig(hostingEnv(secret, {
      MEMINDEX_HOSTING_BILLING: 'live', MEMINDEX_HOSTING_BILLING_LIVE_CONFIRMED: 'yes',
    })).mode).toBe('live');
  });

  it('treats a misspelt switch as an error, never as off', () => {
    for (const bad of ['on', 'true', '1', 'Test', 'production']) {
      expect(() => readHostingBillingConfig({ MEMINDEX_HOSTING_BILLING: bad })).toThrow(HostingBillingConfigError);
    }
  });

  it('having the live confirmation set does not switch anything on by itself', () => {
    expect(readHostingBillingConfig({ MEMINDEX_HOSTING_BILLING_LIVE_CONFIRMED: 'yes' }).mode).toBe('off');
  });
});

describe('LemonSqueezy signature', () => {
  const body = Buffer.from('{"meta":{"event_name":"order_created"}}');

  it('accepts the HMAC-SHA256 hex of the exact bytes', () => {
    const secret = generateSecret();
    expect(verifyLemonSignature({ secret, signature: sign(secret, body.toString()), rawBody: body })).toEqual({ ok: true });
  });

  it('refuses a wrong secret, a changed body, and a missing or empty header', () => {
    const secret = generateSecret();
    const good = sign(secret, body.toString());
    expect(verifyLemonSignature({ secret, signature: sign(generateSecret(), body.toString()), rawBody: body }).ok).toBe(false);
    expect(verifyLemonSignature({ secret, signature: good, rawBody: Buffer.from(`${body.toString()} `) }).ok).toBe(false);
    expect(verifyLemonSignature({ secret, signature: undefined, rawBody: body })).toEqual({ ok: false, reason: 'missing-signature' });
    expect(verifyLemonSignature({ secret, signature: '', rawBody: body })).toEqual({ ok: false, reason: 'missing-signature' });
  });

  it('fails closed with no secret, even when the "signature" is the empty-secret HMAC', () => {
    expect(verifyLemonSignature({ secret: '', signature: sign('', body.toString()), rawBody: body })).toEqual({ ok: false, reason: 'no-secret' });
  });

  it('compares signatures of any length without throwing', () => {
    expect(signaturesMatch('a', 'abcdef')).toBe(false);
    expect(signaturesMatch('', 'abcdef')).toBe(false);
    expect(signaturesMatch('same', 'same')).toBe(true);
  });
});

describe('welcome email and mailer', () => {
  const email = buildWelcomeEmail({ key: 'cmem_abc', publicUrl: 'https://memory.example.test', teamId: 'team-1', projectId: 'project-9', retentionDays: 30 });

  it('carries the key, the connect steps, the 30-day rule and how to delete now', () => {
    expect(email.text).toContain('cmem_abc');
    expect(email.text).toContain('claude mcp add --transport http memindex https://memory.example.test/v1/mcp');
    expect(email.text).toContain('[mcp_servers.memindex]');
    expect(email.text).toContain('30 days');
    expect(email.text).toContain('/v1/account/delete');
    expect(email.text).toContain('"confirm": "team-1"');
    expect(email.text).toContain('project-9'); // the search tools ask for the project id
  });

  it('is unconfigured without both the Resend key and the from address', () => {
    expect(createMailerFromEnv({})).toBeInstanceOf(UnconfiguredMailer);
    expect(createMailerFromEnv({ MEMINDEX_RESEND_API_KEY: 'x' })).toBeInstanceOf(UnconfiguredMailer);
    expect(createMailerFromEnv({ MEMINDEX_RESEND_API_KEY: 'x', MEMINDEX_MAIL_FROM: 'MemIndex <hello@example.test>' })).toBeInstanceOf(ResendMailer);
  });

  it('Resend mailer posts to Resend, and reports a failure instead of throwing', async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const ok = new ResendMailer('re_test', 'MemIndex <hello@example.test>', (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return new Response('{}', { status: 200 });
    }) as never);
    expect(await ok.send({ to: 'b@example.test', subject: 's', text: 't' })).toEqual({ sent: true });
    expect(calls[0]!.url).toBe('https://api.resend.com/emails');
    expect((calls[0]!.init.headers as Record<string, string>).Authorization).toBe('Bearer re_test');

    const refused = new ResendMailer('re_test', 'f@example.test', (async () => new Response('no', { status: 422 })) as never);
    expect(await refused.send({ to: 'b@example.test', subject: 's', text: 't' })).toMatchObject({ sent: false, outcome: 'failed' });
    const down = new ResendMailer('re_test', 'f@example.test', (async () => { throw new Error('network down'); }) as never);
    expect(await down.send({ to: 'b@example.test', subject: 's', text: 't' })).toMatchObject({ sent: false, reason: 'network down' });
  });

  it('the recording double remembers what it sent', async () => {
    const mailer = new RecordingMailer();
    await mailer.send({ to: 'a@example.test', subject: 's', text: 't' });
    expect(mailer.sent).toHaveLength(1);
  });
});
