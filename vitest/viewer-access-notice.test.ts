import { describe, expect, it } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import * as viewer from '../src/ui/viewer/App';

describe('viewer access notice', () => {
  it('presents the access instructions as an accessible notice with the original words', () => {
    const Notice = (viewer as { AccessNotice?: React.ComponentType }).AccessNotice;
    expect(Notice).toBeDefined();
    const html = renderToStaticMarkup(React.createElement(Notice!));
    expect(html).toContain('class="viewer-access-notice"');
    expect(html).toContain('role="alert"');
    expect(html).toContain('aria-hidden="true"');
    expect(html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()).toBe(
      'MemIndex will not show your notes to a page that did not come from it. Open the viewer with the link MemIndex prints when a session starts.',
    );
    expect(html).not.toContain('card-delete-error');
  });
});
