const MASK = '[hidden]';

/** Everything that would give the Jira credentials away if it reached a screen, log or note. */
export function secretsFor(email: string, token: string): string[] {
  const forms = new Set<string>();
  if (token) {
    forms.add(token);
    forms.add(encodeURIComponent(token));
  }
  if (email && token) {
    const pair = Buffer.from(`${email}:${token}`).toString('base64');
    forms.add(pair);
    forms.add(pair.replace(/=+$/, ''));
  }
  return [...forms].filter(form => form.length >= 4).sort((a, b) => b.length - a.length);
}

// Only shapes that are credentials: an Authorization header's value, and Atlassian's own token format.
const AUTHORIZATION_HEADER = /(authorization["']?\s*[:=]\s*["']?)(?:basic|bearer)\s+[A-Za-z0-9+/=_.-]{8,}/gi;
const ATLASSIAN_TOKEN = /\bATATT[A-Za-z0-9_\-=+/]{20,}/g;

export function redact(message: string, secrets: readonly string[]): string {
  let clean = message;
  for (const secret of secrets) clean = clean.split(secret).join(MASK);
  return clean.replace(AUTHORIZATION_HEADER, `$1${MASK}`).replace(ATLASSIAN_TOKEN, MASK);
}
