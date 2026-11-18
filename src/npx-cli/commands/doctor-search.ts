import { existsSync } from 'fs';
import { createRequire } from 'module';
import { join } from 'path';
import type { MeaningSearchStatus } from '../../services/sync/native-vector/embedder.js';
import type { CheckResult } from './doctor.js';

export interface WorkerMeaningSearchStatus extends MeaningSearchStatus {
  pluginRoot: string;
}

export function readMeaningSearchStatus(value: unknown): WorkerMeaningSearchStatus | null {
  if (!value || typeof value !== 'object') return null;
  const report = value as Partial<WorkerMeaningSearchStatus>;
  return typeof report.pluginRoot === 'string' && typeof report.modelLoaded === 'boolean'
    && typeof report.libraryAvailable === 'boolean'
    && ['not_started', 'loading', 'loaded', 'idle', 'unavailable'].includes(report.state ?? '')
    ? report as WorkerMeaningSearchStatus : null;
}

export function runningMeaningSearchCheck(report: WorkerMeaningSearchStatus | null): CheckResult {
  const name = 'Search by meaning';
  if (!report) return {
    name, status: 'warn', required: false,
    detail: 'the running worker cannot report whether its model loaded; run `npx memindex restart`, then check again',
  };
  if (!report.libraryAvailable) return {
    name, status: 'warn', required: false,
    detail: `off: the running worker started from a folder without its search libraries (${report.pluginRoot}). Fix: npx memindex restart; if it stays off, run npx memindex repair`,
  };
  if (report.state === 'unavailable') return {
    name, status: 'warn', required: false,
    detail: 'off: the running worker could not load its model; word search still works. Run `npx memindex restart`; if it stays off, run `npx memindex repair`',
  };
  const detail = report.modelLoaded ? 'ready in the running worker'
    : report.state === 'idle' ? 'ready; the running worker reloads its model when needed'
    : report.state === 'loading' ? 'the running worker is loading its model; check again shortly'
    : 'the running worker has its search libraries; its model loads when first needed';
  return { name, status: 'ok', required: false, detail };
}

export function builtInSearchCheck(pluginRoot: string, dataDir: string): CheckResult {
  const name = 'Search by meaning';
  try {
    createRequire(join(pluginRoot, 'package.json')).resolve('@huggingface/transformers');
  } catch {
    return { name, status: 'warn', detail: 'search model library missing — word search only; run `npx memindex repair`', required: false };
  }
  const modelFile = join(dataDir, 'models', 'Xenova', 'all-MiniLM-L6-v2', 'onnx', 'model_quantized.onnx');
  return existsSync(modelFile)
    ? { name, status: 'ok', detail: 'built in, model cached; no Python or uv needed', required: false }
    : { name, status: 'ok', detail: 'built in; the 23 MB model downloads once, the first time the worker needs it', required: false };
}
