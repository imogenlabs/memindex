import type { PlatformAdapter } from '../types.js';
import { antigravityCliAdapter } from './antigravity-cli.js';
import { claudeCodeAdapter } from './claude-code.js';
import { copilotCliAdapter } from './copilot-cli.js';
import { codexAdapter } from './codex.js';
import { devinAdapter } from './devin.js';
import { cursorAdapter } from './cursor.js';
import { kimiAdapter } from './kimi.js';
import { museAdapter } from './muse.js';
import { geminiAdapter } from './gemini.js';
import { grokAdapter } from './grok.js';
import { rawAdapter } from './raw.js';
import { windsurfAdapter } from './windsurf.js';

export function getPlatformAdapter(platform: string): PlatformAdapter {
  switch (platform) {
    case 'claude':
    case 'claude-code': return claudeCodeAdapter;
    case 'codex': return codexAdapter;
    case 'copilot-cli': return copilotCliAdapter;
    case 'cursor': return cursorAdapter;
    case 'devin': return devinAdapter;
    case 'kimi': return kimiAdapter;
    case 'muse': return museAdapter;
    case 'gemini': return geminiAdapter;
    case 'grok': return grokAdapter;
    case 'windsurf': return windsurfAdapter;
    case 'antigravity': case 'antigravity-cli': return antigravityCliAdapter;
    case 'raw': return rawAdapter;
    default: return rawAdapter;
  }
}

export { devinAdapter, antigravityCliAdapter, claudeCodeAdapter, codexAdapter, copilotCliAdapter, cursorAdapter, kimiAdapter, geminiAdapter, grokAdapter, museAdapter, rawAdapter, windsurfAdapter };
