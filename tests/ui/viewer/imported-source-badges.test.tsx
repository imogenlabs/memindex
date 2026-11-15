import { describe, expect, it } from 'bun:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ObservationCard } from '../../../src/ui/viewer/components/ObservationCard.js';
import { PromptCard } from '../../../src/ui/viewer/components/PromptCard.js';
import { SummaryCard } from '../../../src/ui/viewer/components/SummaryCard.js';
import { SessionCard } from '../../../src/ui/viewer/components/SessionCard.js';
import type { Observation } from '../../../src/ui/viewer/types.js';

describe('imported note source badges', () => {
  for (const [source, label] of [
    ['jira', 'Jira'],
    ['github-review', 'GitHub review'],
    ['chatgpt', 'ChatGPT'],
    ['chat-import', 'Chat import'],
    ['gemini-cli', 'Gemini CLI'],
  ]) {
    it(`shows ${label} consistently in notes, prompts, summaries and sessions`, () => {
      const shared = { id: 1, project: 'example', platform_source: source, created_at_epoch: 1 };
      const cards = [
        <ObservationCard observation={{ ...shared, type: 'discovery', title: 'Keep the useful context',
          subtitle: 'Remember the review decision.' } as Observation} onDeleted={() => {}} />,
        <PromptCard prompt={{ ...shared, content_session_id: 'imported-session', prompt_number: 1,
          prompt_text: 'Keep the useful context' }} />,
        <SummaryCard summary={{ ...shared, session_id: 'imported-session', notes: 'Keep the useful context' }} onDeleted={() => {}} />,
        <SessionCard session={{ ...shared, content_session_id: 'imported-session', custom_title: null,
          started_at_epoch: 1, item_count: 1 }} onOpen={() => {}} onDelete={async () => {}} />,
      ];
      for (const card of cards) {
        const html = renderToStaticMarkup(card);
        expect(html).toContain(`>${label}</span>`);
        expect(html).not.toContain('source-claude');
      }
    });
  }
});
