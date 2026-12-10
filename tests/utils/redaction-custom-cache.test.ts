import { afterEach, describe, expect, it, spyOn } from 'bun:test';
import { _resetRedactionConfigCache, redactSensitive, type RedactionConfig } from '../../src/utils/redaction.js';
import { logger } from '../../src/utils/logger.js';

describe('redactSensitive custom pattern compilation cache and warn-once', () => {
  afterEach(() => {
    _resetRedactionConfigCache();
  });

  it('warns only once across repeated calls for an invalid custom regex or nameless pattern', () => {
    _resetRedactionConfigCache();
    const warnSpy = spyOn(logger, 'warn').mockImplementation(() => {});
    try {
      const config: RedactionConfig = {
        enabled: true,
        disabledBuiltinPatterns: [],
        customPatterns: [
          { name: 'broken', regex: '[' },
          { name: '', regex: 'SECRET-[0-9]+' },
          { name: 'valid', regex: 'CORP-[0-9]{4}' },
        ],
        logMatches: false,
      };

      for (let i = 0; i < 5; i++) {
        const res = redactSensitive(`value CORP-123${i}`, config);
        expect(res.redacted).toBe("value <redacted type='valid'/>");
      }

      // One warning for the invalid regex + one warning for the nameless pattern, not 5 each.
      expect(warnSpy).toHaveBeenCalledTimes(2);
    } finally {
      warnSpy.mockRestore();
    }
  });
});
