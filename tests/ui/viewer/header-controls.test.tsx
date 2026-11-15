import { afterEach, describe, expect, it } from 'bun:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ExportButton } from '../../../src/ui/viewer/components/ExportButton.js';
import { GitHubStarsButton } from '../../../src/ui/viewer/components/GitHubStarsButton.js';
import { Header } from '../../../src/ui/viewer/components/Header.js';
import { ThemeToggle } from '../../../src/ui/viewer/components/ThemeToggle.js';
import { PUBLIC_REPO_URL } from '../../../src/ui/viewer/constants/links.js';
import { useTheme, type ThemePreference } from '../../../src/ui/viewer/hooks/useTheme.js';
import { countExportFile, describeExportCounts, exportFileName } from '../../../src/ui/viewer/utils/export-file.js';
import { installViewerGlobals, screenText } from '../../helpers/viewer-render.js';

const none = () => {};
let restoreGlobals: (() => void) | null = null;
afterEach(() => { restoreGlobals?.(); restoreGlobals = null; });

describe('header', () => {
  const props = { projects: ['billing-api', 'web-app'], currentFilter: '', onFilterChange: none, isProcessing: false,
    queueDepth: 0, themePreference: 'system' as ThemePreference, onThemeChange: none, onContextPreviewToggle: none };

  it('shows the name and a project picker listing every project', () => {
    const html = renderToStaticMarkup(<Header {...props} />);
    expect(screenText(<Header {...props} />)).toBe('MemIndex . All Projects billing-api web-app');
    expect(html).toContain('aria-label="Export your memory (all projects)"');
    expect(html).toContain('title="Documentation"');
    expect(html).toContain('title="Show welcome card"');
  });

  it('renders the site owl and the wordmark with its accent period', () => {
    const html = renderToStaticMarkup(<Header {...props} />);
    expect(html).toContain('class="wordmark-owl" aria-hidden="true" focusable="false" viewBox="0 0 24 24"');
    expect(html).toContain('fill-rule="evenodd"');
    expect(html).toContain('d="m4.2.8 3 1.8');
    expect(html).toContain('MemIndex<span class="wordmark-period" aria-hidden="true">.</span>');
  });

  it('shows the queue depth while memories are being processed', () => {
    const html = renderToStaticMarkup(<Header {...props} isProcessing queueDepth={4} />);
    expect(screenText(<Header {...props} isProcessing queueDepth={4} />)).toStartWith('MemIndex . 4 All Projects');
    expect(html).toContain('class="logo-text processing"');
  });

  it('exports the project picked in the header, and shows no GitHub link while no public repo is set', () => {
    const html = renderToStaticMarkup(<Header {...props} currentFilter="web-app" />);
    expect(html).toContain('aria-label="Export your memory (the web-app project)"');
    expect(PUBLIC_REPO_URL).toBe('');
    expect(html).not.toContain('github');
  });
});

describe('theme toggle and the stored theme', () => {
  function themeButton(storage: Record<string, string> = {}) {
    restoreGlobals = installViewerGlobals({ storage });
    let theme: ReturnType<typeof useTheme> | undefined;
    function Probe() {
      theme = useTheme();
      return <ThemeToggle preference={theme.preference} onThemeChange={theme.setThemePreference} />;
    }
    return { html: renderToStaticMarkup(<Probe />), theme: () => theme! };
  }

  it('says which theme is on and which comes next', () => {
    for (const [preference, title] of [
      ['system', 'Theme: System (click for Light)'], ['light', 'Theme: Light (click for Dark)'], ['dark', 'Theme: Dark (click for System)'],
    ] as const) {
      expect(renderToStaticMarkup(<ThemeToggle preference={preference} onThemeChange={none} />)).toContain(`aria-label="${title}"`);
    }
  });

  it('cycles system, light, dark and back', () => {
    const next: ThemePreference[] = [];
    for (const preference of ['system', 'light', 'dark'] as const) {
      ThemeToggle({ preference, onThemeChange: theme => next.push(theme) }).props.onClick();
    }
    expect(next).toEqual(['light', 'dark', 'system']);
  });

  it('starts from the saved theme, and from System when nothing valid was saved', () => {
    expect(themeButton({ 'memindex-theme': 'dark' }).html).toContain('Theme: Dark (click for System)');
    restoreGlobals?.();
    expect(themeButton({ 'memindex-theme': 'purple' }).html).toContain('Theme: System (click for Light)');
    restoreGlobals?.();
    expect(themeButton().html).toContain('Theme: System (click for Light)');
  });

  it('saves the theme a person picks', () => {
    const { theme } = themeButton();
    theme().setThemePreference('light');
    expect(localStorage.getItem('memindex-theme')).toBe('light');
  });
});

describe('GitHub stars button', () => {
  it('links to the repository and shows a placeholder until the star count arrives', () => {
    const html = renderToStaticMarkup(<GitHubStarsButton repoUrl="https://github.com/example/repo" />);
    expect(html).toContain('href="https://github.com/example/repo"');
    expect(html).toContain('title="Star us on GitHub"');
    expect(screenText(<GitHubStarsButton repoUrl="https://github.com/example/repo" />)).toBe('...');
  });
});

describe('export button', () => {
  it('names the scope it will export', () => {
    expect(renderToStaticMarkup(<ExportButton project="" />)).toContain('title="Export your memory (all projects)"');
    expect(renderToStaticMarkup(<ExportButton project="billing-api" />)).toContain('title="Export your memory (the billing-api project)"');
    expect(screenText(<ExportButton project="" />)).toBe('');
  });
});

describe('export file helpers', () => {
  const file = [
    JSON.stringify({ format: 'memindex-export', version: 1, counts: { sessions: 1, prompts: 2, observations: 1, summaries: 0 } }),
    JSON.stringify({ kind: 'session', row: {} }),
    JSON.stringify({ kind: 'prompt', row: {} }),
    JSON.stringify({ kind: 'prompt', row: {} }),
    JSON.stringify({ kind: 'observation', row: {} }),
    '',
  ].join('\n');

  it('counts a complete export and describes it the way the status line reads', () => {
    const { counts, complete } = countExportFile(file);
    expect(complete).toBe(true);
    expect(describeExportCounts(counts)).toBe('1 session, 2 prompts, 1 observation, 0 summaries');
    expect(describeExportCounts({ sessions: 1200, prompts: 0, observations: 0, summaries: 1 })).toBe(`${(1200).toLocaleString()} sessions, 0 prompts, 0 observations, 1 summary`);
  });

  it('calls an export cut short, or with no header, incomplete', () => {
    expect(countExportFile(file.split('\n').slice(0, 3).join('\n')).complete).toBe(false);
    expect(countExportFile('').complete).toBe(false);
  });

  it('takes the file name from the download header, or falls back', () => {
    expect(exportFileName('attachment; filename="memindex-2026-10-26.memindex.jsonl"', 'x.jsonl')).toBe('memindex-2026-10-26.memindex.jsonl');
    expect(exportFileName(null, 'memindex-export.memindex.jsonl')).toBe('memindex-export.memindex.jsonl');
  });
});
