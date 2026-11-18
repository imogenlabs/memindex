import React, { useState } from 'react';
import { UserPrompt } from '../types';
import { formatDate } from '../utils/formatters';
import { platformSourceLabel } from '../utils/platform-source-label';

interface PromptCardProps {
  prompt: UserPrompt;
  expanded?: boolean;
  onExpandedChange?: (expanded: boolean) => void;
}

const CLAMP_LINES = 8;
const CLAMP_MIN_CHARS = 600;

export function PromptCard({ prompt, expanded: controlledExpanded, onExpandedChange }: PromptCardProps) {
  const [localExpanded, setLocalExpanded] = useState(false);
  const expanded = controlledExpanded ?? localExpanded;
  const setExpanded = (next: boolean) => {
    if (controlledExpanded === undefined) setLocalExpanded(next);
    onExpandedChange?.(next);
  };
  const date = formatDate(prompt.created_at_epoch);
  const isLong =
    prompt.prompt_text.split('\n').length > CLAMP_LINES ||
    prompt.prompt_text.length > CLAMP_MIN_CHARS;
  const clamped = isLong && !expanded;

  return (
    <div className="card prompt-card">
      <div className="card-header">
        <div className="card-header-left">
          <span className="card-type">Prompt</span>
          <span className={`card-source source-${prompt.platform_source || 'claude'}`}>
            {platformSourceLabel(prompt.platform_source)}
          </span>
          <span className="card-project">{prompt.project}</span>
        </div>
      </div>
      <div className={`card-content${clamped ? ' card-content-clamped' : ''}`}>
        {prompt.prompt_text}
      </div>
      {isLong && (
        <button
          type="button"
          className="prompt-show-more"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? 'Show less' : 'Show more'}
        </button>
      )}
      <div className="card-meta">
        <span className="meta-date">#{prompt.id} • {date}</span>
      </div>
    </div>
  );
}
