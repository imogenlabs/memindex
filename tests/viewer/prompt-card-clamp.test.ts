import { describe, it, expect } from 'bun:test';
import { readFileSync } from 'fs';
import { join } from 'path';
import { renderToStaticMarkup } from 'react-dom/server';
import React from 'react';
import { PromptCard } from '../../src/ui/viewer/components/PromptCard';
import type { UserPrompt } from '../../src/ui/viewer/types';

const viewerTemplate = readFileSync(join(import.meta.dir, '../../src/ui/viewer-template.html'), 'utf-8');

function makePrompt(text: string): UserPrompt {
  return {
    id: 1,
    content_session_id: 'sess',
    project: 'proj',
    platform_source: 'claude',
    prompt_number: 1,
    prompt_text: text,
    created_at_epoch: Date.UTC(2026, 9, 13, 12, 0, 0),
  };
}

const LONG_TEXT = Array.from({ length: 16 }, (_, i) =>
  `Run orchestration loop step ${String(i + 1).padStart(2, '0')}: inspect the staged diff, reconcile it against pending queue entries, note results.`
    .slice(0, 121)
    .padEnd(121, ' ')
).join('\n');
const SHORT_TEXT = 'two short lines\nof plain prompt text';

describe('prompt card clamp (#4757)', () => {
  it('renders a long prompt clamped, with a collapsed Show more disclosure', () => {
    const html = renderToStaticMarkup(React.createElement(PromptCard, { prompt: makePrompt(LONG_TEXT) }));
    expect(html).toContain('card-content-clamped');
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain('Show more');
  });

  it('leaves a short prompt unclamped with no disclosure', () => {
    const html = renderToStaticMarkup(React.createElement(PromptCard, { prompt: makePrompt(SHORT_TEXT) }));
    expect(html).not.toContain('card-content-clamped');
    expect(html).not.toContain('aria-expanded');
    expect(html).not.toContain('Show more');
  });

  it('bounds the clamped prompt content with a line clamp in the stylesheet', () => {
    const body = viewerTemplate.match(/\.prompt-card \.card-content-clamped\s*\{([^}]*)\}/)?.[1] ?? '';
    expect(body).toContain('-webkit-line-clamp');
    expect(body).toMatch(/overflow\s*:\s*hidden/);
  });
});
