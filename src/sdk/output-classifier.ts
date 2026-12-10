export type ObserverOutputClass = 'xml' | 'idle' | 'prose';

const PREVIEW_LENGTH = 200;

export function previewOutput(raw: unknown, maxLength: number = PREVIEW_LENGTH): string {
  if (typeof raw !== 'string') {
    return `(non-string output: ${typeof raw})`;
  }
  const collapsed = raw.replace(/\s+/g, ' ').trim();
  if (collapsed.length <= maxLength) {
    return collapsed;
  }
  return `${collapsed.slice(0, maxLength)}…(+${collapsed.length - maxLength} chars)`;
}

const KNOWN_BLOCK_KINDS = new Set([
  'text', 'thinking', 'redacted_thinking', 'tool_use', 'tool_result',
  'image', 'document', 'server_tool_use', 'web_search_tool_result',
]);

export type ObserverOutputShape =
  | 'text'
  | 'blank-text'
  | 'non-text-blocks-only'
  | 'no-content-blocks'
  | 'unrecognized-content';

export interface ObserverOutputShapeReport {
  shape: ObserverOutputShape;
  blockKinds: string[];
}

export function describeObserverOutputShape(content: unknown): ObserverOutputShapeReport {
  if (content == null) {
    return { shape: 'no-content-blocks', blockKinds: [] };
  }

  if (typeof content === 'string') {
    return {
      shape: content.trim() !== '' ? 'text' : 'blank-text',
      blockKinds: [],
    };
  }

  if (Array.isArray(content)) {
    if (content.length === 0) {
      return { shape: 'no-content-blocks', blockKinds: [] };
    }

    const kindsSet = new Set<string>();
    let hasTextBlock = false;
    let joined = '';

    for (const element of content) {
      let kind = 'other';
      try {
        const t = element != null ? (element as any).type : undefined;
        if (typeof t === 'string' && KNOWN_BLOCK_KINDS.has(t)) {
          kind = t;
        }
      } catch {
        kind = 'other';
      }
      kindsSet.add(kind);
      if (kind === 'text') {
        hasTextBlock = true;
        try {
          const txt = (element as any).text;
          if (typeof txt === 'string') {
            joined += (joined ? '\n' : '') + txt;
          }
        } catch { }
      }
    }

    const blockKinds = [...kindsSet].sort();

    if (!hasTextBlock) {
      return { shape: 'non-text-blocks-only', blockKinds };
    }

    return {
      shape: joined.trim() !== '' ? 'text' : 'blank-text',
      blockKinds,
    };
  }

  return { shape: 'unrecognized-content', blockKinds: [] };
}

export function formatEmptyOutputReason(report: ObserverOutputShapeReport): string | undefined {
  if (report.shape === 'text') {
    return undefined;
  }
  if (report.shape === 'non-text-blocks-only') {
    return `non-text-blocks-only(${report.blockKinds.join(',')})`;
  }
  return report.shape;
}

export function classifyObserverOutput(raw: unknown): ObserverOutputClass {
  if (typeof raw !== 'string' || raw.trim() === '') {
    return 'idle';
  }

  if (/<(observation|summary)\b/i.test(raw) || /<skip_summary\b/i.test(raw)) {
    return 'xml';
  }

  return 'prose';
}

export function isQuotaLimitedObserverOutput(raw: unknown): boolean {
  if (typeof raw !== 'string' || raw.trim() === '') {
    return false;
  }

  if (/<(observation|summary)\b/i.test(raw) || /<skip_summary\b/i.test(raw)) {
    return false;
  }

  const text = raw.toLowerCase().replace(/\s+/g, ' ').trim();

  return (
    /\byou'?ve (?:hit|reached) your\b.{0,40}\blimit\b/.test(text) ||
    /^(?:your )?credit balance is too low\b/.test(text) ||
    // Anchored so normal prose like "The application session limit is
    // configurable." does not pause capture under a quota cooldown.
    /^session limit reached\b/.test(text) ||
    /^you'?re out of (?:usage )?credits\b/.test(text) ||
    /\/usage-credits\b/.test(text) ||
    /\bclaude\b.*\busage\b.*\blimit\b.*\b(reached|exceeded|exhausted|reset|resets|try again)\b/.test(text) ||
    /\b(reached|exceeded|exhausted)\b.*\bclaude\b.*\busage\b.*\blimit\b/.test(text) ||
    /\bweekly\b.*\b(limit|quota)\b.*\b(reached|exceeded|exhausted|reset|resets|try again)\b/.test(text) ||
    /\b(reached|exceeded|exhausted)\b.*\bweekly\b.*\b(limit|quota)\b/.test(text) ||
    /\bsubscription\b.*\b(limit|quota)\b.*\b(reached|exceeded|exhausted|reset|resets|try again)\b/.test(text) ||
    /\b(rate limit|quota)\b.*\b(subscription|weekly|claude usage)\b.*\b(reached|exceeded|exhausted|reset|resets|try again)\b/.test(text)
  );
}

export function isRateLimitedObserverOutput(raw: unknown): boolean {
  if (typeof raw !== 'string' || raw.trim() === '') return false;
  if (/<(observation|summary)\b/i.test(raw) || /<skip_summary\b/i.test(raw)) return false;
  const text = raw.toLowerCase().replace(/\s+/g, ' ').trim();
  return /^api error:?\s*(?:request rejected\s*)?\(?429\)?(?=$|[\s·:{.,])/.test(text)
    || /^the request was rate limited\. its source could not be identified\. retry after the indicated delay\.?$/.test(text);
}

export function isAnthropicVerificationHoldObserverOutput(raw: unknown): boolean {
  if (typeof raw !== 'string' || raw.trim() === '') return false;
  if (/<(observation|summary)\b/i.test(raw) || /<skip_summary\b/i.test(raw)) return false;
  const text = raw.toLowerCase().replace(/\s+/g, ' ').trim();
  return /^api error:\s*your account can(?:not|'t|’t) receive replies from claude right now[.!]?\s+you can find the next step in the anthropic verification portal:\s*https:\/\/portal\.anthropic\.com\/verify\?org=[^\s]+[.!]?$/.test(text);
}

export function isContextOverflowObserverOutput(raw: unknown): boolean {
  if (typeof raw !== 'string' || raw.trim() === '') {
    return false;
  }

  if (/<(observation|summary)\b/i.test(raw) || /<skip_summary\b/i.test(raw)) {
    return false;
  }

  const text = raw.toLowerCase().replace(/\s+/g, ' ').trim();

  return (
    /\b(?:prompt|input|conversation|request) is too long\b/.test(text) ||
    /\bmaximum context length\b/.test(text) ||
    /\bcontext (?:window|length|limit)\b.{0,30}\b(?:exceeded|too (?:long|large)|overflow)\b/.test(text) ||
    /\bexceeds?\b.{0,30}\bcontext (?:window|length|limit)\b/.test(text) ||
    /\b(?:too many|exceeds the maximum number of) (?:input )?tokens\b/.test(text) ||
    /\breduce the length of the messages\b/.test(text)
  );
}

export function isOrgDisabledSubscriptionObserverOutput(raw: unknown): boolean {
  if (typeof raw !== 'string' || raw.trim() === '') {
    return false;
  }

  const text = raw.toLowerCase().replace(/\s+/g, ' ').trim();

  return /^your organization has disabled claude (?:[a-z]+ )?subscription access for claude code\s*(?:[.!]|[·|:\-–—]\s*use an anthropic api key instead,? or ask your admin to enable access\s*[.!]?)?\s*$/.test(text);
}

export function isAuthFailureObserverOutput(raw: unknown): boolean {
  if (typeof raw !== 'string' || raw.trim() === '') {
    return false;
  }

  if (/<(observation|summary)\b/i.test(raw) || /<skip_summary\b/i.test(raw)) {
    return false;
  }

  const text = raw.toLowerCase().replace(/\s+/g, ' ').trim();

  return (
    /^not logged in\b\s*[.!]?\s*$/.test(text) ||
    /^not logged in\b\s*[·|:\-–—]\s*(?:please\s+)?run\s+\/login\b\s*[.!]?\s*$/.test(text) ||
    isOrgDisabledSubscriptionObserverOutput(raw) ||
    /(?:^|[·|]\s*)please run \/login\b\s*[.!]?\s*$/.test(text) ||
    /\bfailed to authenticate\b/.test(text) ||
    /\bauthentication (?:failed|failure|error)\b/.test(text) ||
    /\b(?:authentication|auth)\b.{0,20}\b(?:required|expired|invalid|again)\b.{0,20}\/login\b/.test(text) ||
    /\b(?:api|http)\s*(?:error\s*)?:?\s*(?:401|403)\b/.test(text) ||
    /\b(?:(?:401|403)\s+(?:unauthorized|forbidden)|status\s*[:=]?\s*(?:401|403)|request failed with\s+(?:401|403))\b/.test(text) ||
    /\/login\b.{0,40}\b(?:to\s+authenticate|again|to\s+continue|and\s+retry|reauthenticate|credentials|provider|claude)\b/.test(text)
  );
}

const NETWORK_CONDITION =
  /\b(?:connect|connection|network|socket|dns|proxy|tls|ssl|certificate|unreachable|econnrefused|econnreset|etimedout|enotfound|enetunreach|ehostunreach|epipe|econnaborted|eai_again|eproto)\b|\bfetch failed\b|\bsocket hang up\b/;

const STREAM_CUT = /\bclosed mid-response\b|\bpremature close\b|\bended unexpectedly\b/;

const ENVELOPE_IS_A_REPORT = {
  fetchNetworkConnection: /^(?:fetch|network|connection)\s*error\b\s*(?::|-|–|—|$)\s*/,
  apiHttpRequest: /^(?:api|http|request)\s*error\b\s*(?::|-|–|—|$)\s*/,
  bareError: /^error\s*:\s*/,
};

const DETAIL_IS_A_CLAUSE = /\b(?:is|are|was|were|be|been|being|has|have|had)\b/;

const CONCRETE_FAILURE =
  /\b(?:econnrefused|econnreset|etimedout|enotfound|enetunreach|ehostunreach|epipe|econnaborted|eai_again|eproto|unreachable|refused|timed out)\b|\bfetch failed\b|\bsocket hang up\b|\breset by peer\b/;

function envelopeReportsAFailure(
  envelope: RegExp,
  text: string,
  requireCondition: boolean
): boolean {
  const match = envelope.exec(text);
  if (match === null) {
    return false;
  }

  const detail = text.slice(match[0].length).trim();

  if (requireCondition && !NETWORK_CONDITION.test(detail) && !STREAM_CUT.test(detail)) {
    return false;
  }

  if (detail === '' || !DETAIL_IS_A_CLAUSE.test(detail)) {
    return true;
  }

  return CONCRETE_FAILURE.test(detail) || STREAM_CUT.test(detail);
}

export function isTransportFailureObserverOutput(raw: unknown): boolean {
  if (typeof raw !== 'string' || raw.trim() === '') {
    return false;
  }

  if (/<(observation|summary)\b/i.test(raw) || /<skip_summary\b/i.test(raw)) {
    return false;
  }

  if (isAuthFailureObserverOutput(raw)) {
    return false;
  }

  const text = raw.toLowerCase().replace(/\s+/g, ' ').trim();

  return (
    envelopeReportsAFailure(ENVELOPE_IS_A_REPORT.fetchNetworkConnection, text, false) ||
    envelopeReportsAFailure(ENVELOPE_IS_A_REPORT.apiHttpRequest, text, true) ||
    envelopeReportsAFailure(ENVELOPE_IS_A_REPORT.bareError, text, true) ||
    /^(?:connect|getaddrinfo|read|write|socket)\b.*\b(?:econnrefused|econnreset|etimedout|enotfound|enetunreach|ehostunreach|epipe|econnaborted|eai_again|eproto)\b/.test(text) ||
    /^(?:econnrefused|econnreset|etimedout|enotfound|enetunreach|ehostunreach|epipe|econnaborted|eai_again|eproto)\b/.test(text) ||
    /^(?:fetch failed|socket hang up|connectionrefused)\b/.test(text) ||
    /^(?:api error:\s*)?connection closed mid-response\.?(?:\s*the response above may be incomplete\.?)?$/.test(text) ||
    /^(?:api|request) error:\s*request timed out\.?$/.test(text) ||
    /^(?:api|http|request)\s*(?:error\s*)?:?\s*5\d{2}\b/.test(text) ||
    /^request failed with\s+5\d{2}\b/.test(text) ||
    /^status\s*[:=]?\s*5\d{2}\b/.test(text) ||
    /^5\d{2}\s+(?:internal server error|bad gateway|service unavailable|gateway timeout)\b/.test(text)
  );
}
