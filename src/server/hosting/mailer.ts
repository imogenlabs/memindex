// SPDX-License-Identifier: Apache-2.0
//
// Sending the buyer their key. The mailer is an interface so the route can be
// tested with a recording double and so the provider can change without
// touching the webhook. send() never throws: a failure is a value.

export interface MailMessage {
  to: string;
  subject: string;
  text: string;
}

export type MailResult =
  | { sent: true }
  | { sent: false; outcome: 'unconfigured' | 'failed'; reason: string };

export interface Mailer {
  send(message: MailMessage): Promise<MailResult>;
}

/** Used when no mail provider is configured. Says so, sends nothing. */
export class UnconfiguredMailer implements Mailer {
  async send(): Promise<MailResult> {
    return { sent: false, outcome: 'unconfigured', reason: 'MEMINDEX_RESEND_API_KEY is not set' };
  }
}

export class ResendMailer implements Mailer {
  constructor(
    private readonly apiKey: string,
    private readonly from: string,
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly timeoutMs = 10_000,
  ) {}

  async send(message: MailMessage): Promise<MailResult> {
    try {
      const res = await this.fetchImpl('https://api.resend.com/emails', {
        method: 'POST',
        headers: { Authorization: `Bearer ${this.apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ from: this.from, to: [message.to], subject: message.subject, text: message.text }),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
      if (res.ok) return { sent: true };
      return { sent: false, outcome: 'failed', reason: `Resend answered HTTP ${res.status}` };
    } catch (error) {
      return { sent: false, outcome: 'failed', reason: error instanceof Error ? error.message : String(error) };
    }
  }
}

/** Test double: remembers what it was asked to send. */
export class RecordingMailer implements Mailer {
  readonly sent: MailMessage[] = [];
  constructor(private result: MailResult = { sent: true }) {}
  setResult(result: MailResult): void { this.result = result; }
  async send(message: MailMessage): Promise<MailResult> {
    if (this.result.sent) this.sent.push(message);
    return this.result;
  }
}

export function createMailerFromEnv(env: NodeJS.ProcessEnv = process.env): Mailer {
  const apiKey = (env.MEMINDEX_RESEND_API_KEY ?? '').trim();
  const from = (env.MEMINDEX_MAIL_FROM ?? '').trim();
  if (!apiKey || !from) return new UnconfiguredMailer();
  return new ResendMailer(apiKey, from);
}

/**
 * The welcome email. Plain words, no internal names. The setup steps are the
 * ones in docs/server.md ("Connect Claude Code, Codex or any MCP client").
 */
export function buildWelcomeEmail(input: { key: string; publicUrl: string; teamId: string; projectId: string; retentionDays: number }): { subject: string; text: string } {
  const { key, publicUrl, teamId, projectId, retentionDays } = input;
  const mcpUrl = `${publicUrl}/v1/mcp`;
  return {
    subject: 'Your MemIndex hosting is ready',
    text: [
      'Thanks for choosing MemIndex hosting. Your memory server is ready.',
      '',
      'Your API key (shown once, keep it somewhere safe):',
      '',
      `    ${key}`,
      '',
      'Connect Claude Code:',
      '',
      `    claude mcp add --transport http memindex ${mcpUrl} --header "Authorization: Bearer ${key}"`,
      '',
      'Connect Codex, in ~/.codex/config.toml:',
      '',
      '    [mcp_servers.memindex]',
      `    url = "${mcpUrl}"`,
      `    http_headers = { Authorization = "Bearer ${key}" }`,
      '',
      'Any other MCP client: use the same address and send the same Authorization header.',
      '',
      'Your project id (the search tools ask for it):',
      '',
      `    ${projectId}`,
      '',
      'This key can save and search memory. The client gets three tools: search, context and recent.',
      '',
      'If you cancel, your key stops working when the paid period ends, and your data is',
      `kept for ${retentionDays} days, then deleted. To have it deleted sooner, run this command (it`,
      'cannot be undone) or reply to this email and we will do it:',
      '',
      `    curl -X POST ${publicUrl}/v1/account/delete -H "Authorization: Bearer ${key}" \\`,
      `      -H "Content-Type: application/json" -d '{"confirm": "${teamId}"}'`,
      '',
      'If anything does not work, reply to this email and a person will help.',
    ].join('\n'),
  };
}
