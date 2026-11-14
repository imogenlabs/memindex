
import path from 'path';
import { existsSync, readFileSync } from 'fs';
import { toBmpSafe } from './bmp-safe.js';
import { isMemIndexSourcePath } from './repository-context-guard.js';
import { prepareContextDirectory, writeContextFileSafely } from './safe-context-file.js';

export const CONTEXT_TAG_OPEN = '<memindex-context>';
export const CONTEXT_TAG_CLOSE = '</memindex-context>';

const LEGACY_CONTEXT_TAGS = ['agent-mem-context'].map(name => ({
  open: `<${name}>`,
  close: `</${name}>`,
}));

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
  rootDirectory = path.dirname(filePath),
): void {
  if (isMemIndexSourcePath(filePath)) return;
  prepareContextDirectory(filePath, rootDirectory);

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

    writeContextFileSafely(filePath, existingContent, rootDirectory);
  } else {
    if (headerLine) {
      writeContextFileSafely(filePath, `${headerLine}\n\n${wrappedContent}\n`, rootDirectory);
    } else {
      writeContextFileSafely(filePath, wrappedContent + '\n', rootDirectory);
    }
  }
}
