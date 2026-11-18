import React from 'react';
import { ThemeToggle } from './ThemeToggle';
import { ThemePreference } from '../hooks/useTheme';
import { GitHubStarsButton } from './GitHubStarsButton';
import { ExportButton } from './ExportButton';
import { PUBLIC_REPO_URL } from '../constants/links';
import type { SyncPresentation } from '../utils/sync-presentation';

interface HeaderProps {
  projects: string[];
  currentFilter: string;
  onFilterChange: (filter: string) => void;
  isProcessing: boolean;
  queueDepth: number;
  isConnected?: boolean;
  syncStatus?: SyncPresentation;
  themePreference: ThemePreference;
  onThemeChange: (theme: ThemePreference) => void;
  onContextPreviewToggle: () => void;
  onShowHelp?: () => void;
}

export function Header({
  projects,
  currentFilter,
  onFilterChange,
  isProcessing,
  queueDepth,
  isConnected = false,
  syncStatus,
  themePreference,
  onThemeChange,
  onContextPreviewToggle,
  onShowHelp
}: HeaderProps) {
  return (
    <div className="header">
      <div className="header-main">
        <h1>
          <div style={{ position: 'relative', display: 'inline-block' }}>
            <span className={`logo-text ${isProcessing ? 'processing' : ''}`}>
              <svg
                className="wordmark-owl"
                aria-hidden="true"
                focusable="false"
                viewBox="0 0 24 24"
                fill="currentColor"
              >
                <path
                  fillRule="evenodd"
                  d="m4.2.8 3 1.8c2.6-1 6.5-1 9.2 0l3-1.8-.3 4c.7 1.1 1 2.2 1 3.4 0 1.1-.3 2.2-.8 3.1 1.2 2 1.7 3.7 1.4 5.3-.4 2.6-2.6 4.2-5.9 4.9l-.9 1.8-3.3-1-3.1 1-.6-2.4c-2.7-1.5-4.3-3.8-4.3-6.7 0-1.6.5-3 1.3-4.3a6.8 6.8 0 0 1-.4-5.1L4.2.8Zm1.7 3.9c-.5 3.1.5 5 2.6 5 2 0 3-1.9 2.4-4.3-1.4-.7-3.1-1-5-.7Zm11.9 0c-1.9-.3-3.6 0-5 .7-.6 2.4.4 4.3 2.4 4.3 2.1 0 3.1-1.9 2.6-5ZM10.5 10l1.3 1.9 1.3-1.9h-2.6Zm6.9 1.5c-1 1.2-1.4 2.3-1.9 3.5-.8 1.9-1.7 3.2-3.2 4.6 4.5-.4 6.7-3.6 5.1-8.1Z"
                />
                <path d="M9.4 7.1a.95.95 0 1 1-1.9 0 .95.95 0 0 1 1.9 0Zm6.7 0a.95.95 0 1 1-1.9 0 .95.95 0 0 1 1.9 0Z" />
              </svg>
              MemIndex<span className="wordmark-period" aria-hidden="true">.</span>
            </span>
            {queueDepth > 0 && (
              <div className="queue-bubble">
                {queueDepth}
              </div>
            )}
          </div>
        </h1>
      </div>
      <div className="status">
        {syncStatus && <span data-sync-state={syncStatus.state} title={`${isConnected ? 'Feed connected.' : 'Feed disconnected.'} ${syncStatus.detail}`} style={{ fontSize: 12, color: syncStatus.tone === 'warning' ? 'var(--warning-color, #b86b15)' : 'var(--text-secondary)' }}>
          {isConnected ? 'Feed connected' : 'Feed disconnected'} · {syncStatus.label}
        </span>}
        <a
          href="https://memindex.ai"
          target="_blank"
          rel="noopener noreferrer"
          className="icon-link"
          title="Documentation"
        >
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"></path>
            <path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"></path>
          </svg>
        </a>
        {PUBLIC_REPO_URL && <GitHubStarsButton repoUrl={PUBLIC_REPO_URL} />}
        <select
          aria-label="Filter memories by project"
          value={currentFilter}
          onChange={e => onFilterChange(e.target.value)}
        >
          <option value="">All Projects</option>
          {projects.map(project => (
            <option key={project} value={project}>{project}</option>
          ))}
        </select>
        <ExportButton project={currentFilter} />
        <ThemeToggle
          preference={themePreference}
          onThemeChange={onThemeChange}
        />
        <button
          className="settings-btn"
          onClick={() => onShowHelp?.()}
          title="Show welcome card"
          aria-label="Show welcome card"
        >
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <circle cx="12" cy="12" r="10"></circle>
            <path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3"></path>
            <line x1="12" y1="17" x2="12.01" y2="17"></line>
          </svg>
        </button>
        <button
          className="settings-btn"
          onClick={onContextPreviewToggle}
          title="Settings"
        >
          <svg className="settings-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"></path>
            <circle cx="12" cy="12" r="3"></circle>
          </svg>
        </button>
      </div>
    </div>
  );
}
