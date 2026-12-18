import { describe, expect, it } from 'bun:test';
import { unwrapLeadingFieldLabel } from '../../src/shared/semantic-context.js';
import { unwrapLeadingFieldLabel as unwrapViewerFieldLabel } from '../../src/ui/viewer/utils/field-label.js';

describe('unwrapLeadingFieldLabel', () => {
  it('unwraps the complete label wrapper for the emitting field', () => {
    expect(unwrapLeadingFieldLabel('[**title**: Example]', 'title', true)).toBe('Example');
    expect(unwrapLeadingFieldLabel('[**title**: Example]', 'title', false)).toBe('Example');
  });
  it('strips the partial label echo only when partial is allowed', () => {
    expect(unwrapLeadingFieldLabel('**title**: Example', 'title', true)).toBe('Example');
    expect(unwrapLeadingFieldLabel('**title**: Example', 'title', false)).toBe('**title**: Example');
  });
  it('unwraps a multiline complete wrapper', () => {
    expect(unwrapLeadingFieldLabel('[**title**: line1\nline2]', 'title', true)).toBe('line1\nline2');
  });
  it('strips at most one echo', () => {
    expect(unwrapLeadingFieldLabel('**title**: **title**: Example', 'title', true)).toBe('**title**: Example');
  });
  it('heals a leading-space legacy value at render time', () => {
    expect(unwrapLeadingFieldLabel('  **title**: Example', 'title', true)).toBe('Example');
  });
  it('leaves other-field labels, bare brackets, mid-sentence mentions and case variants untouched', () => {
    expect(unwrapLeadingFieldLabel('[**subtitle**: x]', 'title', true)).toBe('[**subtitle**: x]');
    expect(unwrapLeadingFieldLabel('**subtitle**: x', 'title', true)).toBe('**subtitle**: x');
    expect(unwrapLeadingFieldLabel('[Example]', 'title', true)).toBe('[Example]');
    expect(unwrapLeadingFieldLabel('About **title**: x things', 'title', true)).toBe('About **title**: x things');
    expect(unwrapLeadingFieldLabel('**Title**: Example', 'title', true)).toBe('**Title**: Example');
  });
  it('empty inner or label alone leaves the value unchanged; nullish becomes empty', () => {
    expect(unwrapLeadingFieldLabel('[**title**: ]', 'title', true)).toBe('[**title**: ]');
    expect(unwrapLeadingFieldLabel('**title**:', 'title', true)).toBe('**title**:');
    expect(unwrapLeadingFieldLabel('**title**:   ', 'title', true)).toBe('**title**:   ');
    expect(unwrapLeadingFieldLabel(null, 'title', true)).toBe('');
    expect(unwrapLeadingFieldLabel(undefined, 'title', true)).toBe('');
  });
  it('handles malformed unclosed wrappers with long whitespace runs in linear time', () => {
    const malformed = '[**narrative**: ' + ' '.repeat(3200) + 'x';
    for (const helper of [unwrapLeadingFieldLabel, unwrapViewerFieldLabel]) {
      const start = performance.now();
      expect(helper(malformed, 'narrative', false)).toBe(malformed);
      expect(performance.now() - start).toBeLessThan(100);
    }
  });
});
