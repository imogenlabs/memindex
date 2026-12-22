import { mkdirSync, rmSync, writeFileSync } from 'fs';
import { join } from 'path';
import {
  classifyError,
  ErrorSeverity,
  type ErrorCategory,
} from './error-taxonomy.js';
import { resolveDataDir } from '../../shared/paths.js';

export class InstallAbortError extends Error {
  readonly category: ErrorCategory;
  readonly remediation: string;

  constructor(message: string, options: {
    category: ErrorCategory;
    remediation: string;
    cause: unknown;
  }) {
    super(message, { cause: options.cause });
    this.name = 'InstallAbortError';
    this.category = options.category;
    this.remediation = options.remediation;
  }
}

export interface ErrorContext {
  component: string;
  phase: string;
  cause: unknown;
  remediation?: string;
  details?: string;
  ide?: string;
}

export interface InstallWarning {
  component: string;
  message: string;
  remediation: string;
}

export interface InstallSummary {
  warnings: InstallWarning[];
  failedIDEs: string[];
  /** Setup stopped a running worker and has not started it again yet. */
  workerStopped?: boolean;
}

export function createInstallSummary(): InstallSummary {
  return { warnings: [], failedIDEs: [] };
}

function causeMessage(cause: unknown): string {
  if (cause instanceof Error) return cause.message;
  if (typeof cause === 'string') return cause;
  return String(cause ?? '');
}

function writeLastInstallError(
  category: ErrorCategory,
  ctx: ErrorContext,
  remediation: string,
  dataDir: string,
): void {
  const payload = {
    severity: category.severity,
    categoryId: category.id,
    component: ctx.component,
    phase: ctx.phase,
    cause: causeMessage(ctx.cause),
    remediation,
    details: ctx.details ?? null,
    timestamp: new Date().toISOString(),
  };
  try {
    mkdirSync(dataDir, { recursive: true });
    writeFileSync(join(dataDir, 'last-install-error.json'), JSON.stringify(payload, null, 2));
  } catch {
  }
}

export function clearLastInstallError(dataDir: string = resolveDataDir()): void {
  const recordPath = join(dataDir, 'last-install-error.json');
  try {
    rmSync(recordPath, { force: true });
  } catch (error: unknown) {
    console.warn(
      `Could not remove ${recordPath} (${causeMessage(error)}); \`memindex doctor\` may still show an earlier install error. Delete the file to clear it.`,
    );
  }
}

export function installerError(
  severity: ErrorSeverity,
  ctx: ErrorContext,
  summary: InstallSummary,
): void {
  const dataDir = resolveDataDir();
  const category = classifyError(ctx.cause, { component: ctx.component, phase: ctx.phase });
  const remediation =
    ctx.remediation ??
    category.remediation({ platform: process.platform, dataDir });

  switch (severity) {
    case ErrorSeverity.ABORT: {
      writeLastInstallError(category, ctx, remediation, dataDir);
      throw new InstallAbortError(
        `${ctx.component} failed during ${ctx.phase}: ${causeMessage(ctx.cause)}`,
        { category, remediation, cause: ctx.cause },
      );
    }
    case ErrorSeverity.FAIL_LOUD_PER_IDE: {
      const ide = ctx.ide ?? ctx.component;
      if (!summary.failedIDEs.includes(ide)) summary.failedIDEs.push(ide);
      summary.warnings.push({
        component: ide,
        message: ctx.details ? `${causeMessage(ctx.cause)}\n${ctx.details}` : causeMessage(ctx.cause),
        remediation,
      });
      return;
    }
    case ErrorSeverity.WARN_CONTINUE: {
      summary.warnings.push({
        component: ctx.component,
        message: ctx.details ? `${causeMessage(ctx.cause)}\n${ctx.details}` : causeMessage(ctx.cause),
        remediation,
      });
      return;
    }
  }
}

export function flushSummary(
  summary: InstallSummary,
  emit: (line: string) => void,
): void {
  if (summary.warnings.length === 0) return;
  emit('');
  emit('Warnings & remediation:');
  for (const warning of summary.warnings) {
    emit(`  • [${warning.component}] ${warning.message}`);
    if (warning.remediation && warning.remediation !== 'No action required.') {
      emit(`    → ${warning.remediation}`);
    }
  }
}
