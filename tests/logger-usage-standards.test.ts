import { describe, it, expect } from "bun:test";
import { readdir } from "fs/promises";
import { join, relative } from "path";
import { readFileSync } from "fs";

const PROJECT_ROOT = join(import.meta.dir, "..");
const SRC_DIR = join(PROJECT_ROOT, "src");

// Pure calculations and SQL fragment/read helpers have no logging side effects, so they need no
// logger import. They are still scanned for console output like every other background file.
const LOGGER_IMPORT_EXEMPT = [
  /sync\/(SyncScheduling|SyncQueueEvidence|backfill-scheduler|http-body)\.ts$/,
  /worker\/reasoning-budget\.ts$/,
  /worker\/agents\/summary-content\.ts$/,
  /sqlite\/user-prompt-visibility\.ts$/,
];

const EXCLUDED_PATTERNS = [
  /types\//,
  /constants\//,
  /\.d\.ts$/,
  /^ui\//,
  /^bin\//,
  /index\.ts$/,
  /integrations\/opencode-plugin\//,
  /logger\.ts$/,
  /hook-response\.ts$/,
  /hook-constants\.ts$/,
  /paths\.ts$/,
  /bun-path\.ts$/,
  /migrations\.ts$/,
  /worker-service\.ts$/,
  /server\/runtime\/ServerService\.ts$/,
  /integrations\/.*Installer\.ts$/,
  /SettingsDefaultsManager\.ts$/,
  /user-message-hook\.ts$/,
  /cli\/hook-command\.ts$/,
  /shared\/hook-io\.ts$/,
  /cli\/handlers\/user-message\.ts$/,
  /services\/transcripts\/cli\.ts$/,
  /services\/memory\/cli\.ts$/,
  /services\/transcripts\/transcript-watcher-entry\.ts$/,
  /npx-cli\/commands\//,
  /npx-cli\/install\//,
  /npx-cli\/banner\.ts$/,
  /integrations\/McpIntegrations\.ts$/,
  /errors\.ts$/,
  /worker\/provider-errors\.ts$/,
  /worker\/agents\/FallbackErrorHandler\.ts$/,
  /worker\/search\/ResultFormatter\.ts$/,
  /worker\/search\/project-where-filter\.ts$/,
  /worker\/knowledge\/CorpusRenderer\.ts$/,
  /worker\/http\/middleware\/validateBody\.ts$/,
  /worker\/RateLimitStore\.ts$/,
  /worker\/events\/SessionEventBroadcaster\.ts$/,
  /sdk\/output-classifier\.ts$/,
  /build\/hook-shell-template\.ts$/,
  /worker\/model-aliases\.ts$/,
  /worker\/observer-usage\.ts$/,
  /worker\/session\/OutputRecovery\.ts$/,
  /worker\/session\/tier-routing\.ts$/,
  /worker\/session\/abort-reason\.ts$/,
  /worker\/TimelineService\.ts$/,
  /sqlite\/project-read-keys\.ts$/,
  /servers\/checkout-search-scope\.ts$/,
  /sync\/prompt-text-clamp\.ts$/,
  /sync\/native-vector\/(where|backend)\.ts$/,
  /worker\/paid-send-budget\.ts$/,
  /servers\/corpus-worker-stream\.ts$/,
  /servers\/worker-restart\.ts$/,
];

const HIGH_PRIORITY_PATTERNS = [
  /^services\/worker\/(?!.*types\.ts$)/,
  /^services\/sqlite\/(?!types\.ts$|index\.ts$)/,
  /^services\/sync\//,
  /^services\/context-generator\.ts$/,
  /^hooks\/(?!hook-response\.ts$)/,
  /^sdk\/(?!.*types?\.ts$)/,
  /^servers\/(?!.*types?\.ts$)/,
];

const isUIFile = (path: string) => /^ui\//.test(path);

interface FileAnalysis {
  path: string;
  relativePath: string;
  hasLoggerImport: boolean;
  usesConsoleLog: boolean;
  consoleLogLines: number[];
  isHighPriority: boolean;
}

async function findTypeScriptFiles(dir: string): Promise<string[]> {
  const files: string[] = [];
  const entries = await readdir(dir, { withFileTypes: true });

  for (const entry of entries) {
    const fullPath = join(dir, entry.name);

    if (entry.isDirectory()) {
      files.push(...(await findTypeScriptFiles(fullPath)));
    } else if (entry.isFile() && /\.ts$/.test(entry.name)) {
      files.push(fullPath);
    }
  }

  return files;
}

function shouldExclude(filePath: string): boolean {
  const relativePath = relative(SRC_DIR, filePath).replaceAll("\\", "/");
  return EXCLUDED_PATTERNS.some(pattern => pattern.test(relativePath));
}

function isHighPriority(filePath: string): boolean {
  const relativePath = relative(SRC_DIR, filePath).replaceAll("\\", "/");

  if (isUIFile(relativePath)) {
    return false;
  }

  return HIGH_PRIORITY_PATTERNS.some(pattern => pattern.test(relativePath));
}

function analyzeFile(filePath: string): FileAnalysis {
  const content = readFileSync(filePath, "utf-8");
  const lines = content.split("\n");
  const relativePath = relative(PROJECT_ROOT, filePath).replaceAll("\\", "/");

  const hasLoggerImport = /import\s+.*logger.*from\s+['"].*logger(\.(js|ts))?['"]/.test(content);

  const consoleLogLines: number[] = [];
  lines.forEach((line, index) => {
    if (/console\.(log|error|warn|info|debug)/.test(line)) {
      consoleLogLines.push(index + 1);
    }
  });

  return {
    path: filePath,
    relativePath,
    hasLoggerImport,
    usesConsoleLog: consoleLogLines.length > 0,
    consoleLogLines,
    isHighPriority: isHighPriority(filePath),
  };
}

describe("Logger Usage Standards", () => {
  let allFiles: FileAnalysis[] = [];
  let relevantFiles: FileAnalysis[] = [];

  it("should scan all TypeScript files in src/", async () => {
    const files = await findTypeScriptFiles(SRC_DIR);
    allFiles = files.map(analyzeFile);
    relevantFiles = allFiles.filter(f => !shouldExclude(f.path));

    expect(allFiles.length).toBeGreaterThan(0);
    expect(relevantFiles.length).toBeGreaterThan(0);
  });

  it("should NOT use console.log/console.error (these logs are invisible in background services)", () => {
    const filesWithConsole = relevantFiles.filter(f => {
      const isHookFile = /^src\/hooks\//.test(f.relativePath);
      return f.usesConsoleLog && !isHookFile;
    });

    if (filesWithConsole.length > 0) {
      const report = filesWithConsole
        .map(f => `  ${f.relativePath}:${f.consoleLogLines.join(",")}`)
        .join("\n");

      throw new Error(
        `❌ CRITICAL: Found console.log/console.error in ${filesWithConsole.length} background service file(s):\n${report}\n\n` +
        `These logs are INVISIBLE - they run in background processes where console output goes nowhere.\n` +
        `Replace with logger.debug/info/warn/error calls immediately.\n\n` +
        `Only hook files (src/hooks/*) should use console.log for their output response.`
      );
    }
  });

  it("should have logger coverage in high-priority files", () => {
    const highPriorityFiles = relevantFiles.filter(
      f => f.isHighPriority && !LOGGER_IMPORT_EXEMPT.some(pattern => pattern.test(f.relativePath.replace(/^src\//, ""))),
    );
    const withoutLogger = highPriorityFiles.filter(f => !f.hasLoggerImport);

    if (withoutLogger.length > 0) {
      const report = withoutLogger
        .map(f => `  ${f.relativePath}`)
        .join("\n");

      throw new Error(
        `High-priority files missing logger import (${withoutLogger.length}):\n${report}\n\n` +
        `These files should import and use logger for debugging and observability.`
      );
    }
  });
});
