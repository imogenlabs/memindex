import { describe, expect, it } from 'bun:test';
import { loadRedactionConfig, redactSensitive } from '../../src/utils/redaction.js';

describe('loadRedactionConfig custom patterns saved as a JSON array', () => {
  it('accepts MEMINDEX_REDACT_CUSTOM_PATTERNS stored directly as a JSON array in settings.json', () => {
    const config = loadRedactionConfig({
      MEMINDEX_REDACT_ENABLED: 'true',
      MEMINDEX_REDACT_CUSTOM_PATTERNS: [
        { name: 'corp_secret', regex: 'CORP-[0-9]{6}' },
      ] as unknown as string,
    });

    expect(config.customPatterns).toEqual([{ name: 'corp_secret', regex: 'CORP-[0-9]{6}' }]);
    const result = redactSensitive('token=CORP-123456', config);
    expect(result.redacted).toBe("token=<redacted type='corp_secret'/>");
  });

  it('continues to accept MEMINDEX_REDACT_CUSTOM_PATTERNS stored as a JSON string', () => {
    const config = loadRedactionConfig({
      MEMINDEX_REDACT_ENABLED: 'true',
      MEMINDEX_REDACT_CUSTOM_PATTERNS: JSON.stringify([
        { name: 'corp_secret', regex: 'CORP-[0-9]{6}' },
      ]),
    });

    expect(config.customPatterns).toEqual([{ name: 'corp_secret', regex: 'CORP-[0-9]{6}' }]);
  });
});
