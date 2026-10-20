
import path from 'path';
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'fs';
import { toBmpSafe } from './bmp-safe.js';
import { isMemIndexSourcePath } from './repository-context-guard.js';

export const CONTEXT_TAG_OPEN = '<memindex-context>';
export const CONTEXT_TAG_CLOSE = '</memindex-context>';

// Blocks written under the earlier Agent Mem name or by the upstream plugin are still found,
// and replaced in place by the new tag.
const LEGACY_CONTEXT_TAGS = ['agent-mem-context', 'claude-mem-context'].map(name => ({
  open: `<${name}>`,
  close: `</${name}>`,
}));

/**
 * Where the managed context block sits in `content`, from its opening tag
 * through its closing tag, or null when there is no complete block.
 *
 * The closing tag is the first one after an opening tag, so a stray closing
 * tag earlier in the file (a tag mentioned in prose) is never taken for the end
 * of the block. Taking it duplicated the text between it and the block and left
 * the old block in place, on every refresh. The opening tag is the nearest one
 * before that closing tag, so a dangling opening tag earlier in the file can't
 * swallow the user's text between it and the block.
 */
export function findContextBlockRange(content: string): { start: number; end: number } | null {
  return [{ open: CONTEXT_TAG_OPEN, close: CONTEXT_TAG_CLOSE }, ...LEGACY_CONTEXT_TAGS]
    .reduce<{ start: number; end: number } | null>(
      (found, tag) => found ?? findBlockRange(content, tag.open, tag.close),
      null,
    );
}

function findBlockRange(content: string, open: string, closeTag: string): { start: number; end: number } | null {
  const firstOpen = content.indexOf(open);
  if (firstOpen === -1) return null;
  const close = content.indexOf(closeTag, firstOpen + open.length);
  if (close === -1) return null;
  return { start: content.lastIndexOf(open, close), end: close + closeTag.length };
}

export function injectContextIntoMarkdownFile(
  filePath: string,
  contextContent: string,
  headerLine?: string,
): void {
  if (isMemIndexSourcePath(filePath)) return;
  const parentDirectory = path.dirname(filePath);
  mkdirSync(parentDirectory, { recursive: true });

  // #2787: strip astral (surrogate-pair) code points so a Claude Code context
  // truncation can't split a pair into a lone surrogate and brick the session.
  const wrappedContent = `${CONTEXT_TAG_OPEN}\n${toBmpSafe(contextContent)}\n${CONTEXT_TAG_CLOSE}`;

  if (existsSync(filePath)) {
    let existingContent = readFileSync(filePath, 'utf-8');

    const block = findContextBlockRange(existingContent);

    if (block) {
      existingContent =
        existingContent.slice(0, block.start) +
        wrappedContent +
        existingContent.slice(block.end);
    } else {
      existingContent = existingContent.trimEnd() + '\n\n' + wrappedContent + '\n';
    }

    writeFileSync(filePath, existingContent, 'utf-8');
  } else {
    if (headerLine) {
      writeFileSync(filePath, `${headerLine}\n\n${wrappedContent}\n`, 'utf-8');
    } else {
      writeFileSync(filePath, wrappedContent + '\n', 'utf-8');
    }
  }
}
