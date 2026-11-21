import { SAVINGS_ASSUMPTION } from '../../shared/savings-copy.js';
import { calculateTokenEconomics } from '../context/TokenCalculator.js';
import type { Observation } from '../context/types.js';
import { priceForModel, DEFAULT_MODEL_LABEL } from './model-prices.js';

export interface SavingsRow extends Observation {
  observed_model: string | null;
}

export interface SavingsBucket {
  label: string;
  observations: number;
  readTokens: number;
  workTokens: number;
  tokensSaved: number;
  dollarsSaved: number;
}

export interface SavingsReport {
  days: number;
  total: SavingsBucket;
  perDay: SavingsBucket[];
  perProject: SavingsBucket[];
  /** Notes in range that recorded no work tokens, so nothing could be counted for them. */
  unmeasuredObservations: number;
  /** Always true: avoided work and net savings are not measured. */
  isEstimate: boolean;
  explanation: string;
}

export const SAVINGS_EXPLANATION =
  `${SAVINGS_ASSUMPTION} `
  + 'The estimate compares recorded work tokens with estimated note-reading tokens for notes created in the selected period, '
  + 'priced at the input rate of the model that did the work. '
  + 'Reuse and avoided work are not measured; costs of capture, summarizing, retrieval, and injected context are excluded. '
  + 'This is not a measured reduction in spending or a bill.';

function localDay(epochMs: number): string {
  const date = new Date(epochMs);
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${date.getFullYear()}-${month}-${day}`;
}

function emptyBucket(label: string): SavingsBucket {
  return { label, observations: 0, readTokens: 0, workTokens: 0, tokensSaved: 0, dollarsSaved: 0 };
}

function addTo(bucket: SavingsBucket, part: SavingsBucket): void {
  bucket.observations += part.observations;
  bucket.readTokens += part.readTokens;
  bucket.workTokens += part.workTokens;
  bucket.tokensSaved += part.tokensSaved;
  bucket.dollarsSaved += part.dollarsSaved;
}

export function buildSavingsReport(rows: SavingsRow[], days: number): SavingsReport {
  const cells = new Map<string, { day: string; project: string; model: string | null; rows: SavingsRow[] }>();
  let unmeasuredObservations = 0;

  for (const row of rows) {
    if (!row.discovery_tokens || row.discovery_tokens <= 0) {
      unmeasuredObservations++;
      continue;
    }
    const day = localDay(row.created_at_epoch);
    const project = row.project || 'unknown';
    const key = `${day}\u0000${project}\u0000${row.observed_model ?? ''}`;
    const cell = cells.get(key) ?? { day, project, model: row.observed_model, rows: [] };
    cell.rows.push(row);
    cells.set(key, cell);
  }

  const total = emptyBucket('Total');
  const perDay = new Map<string, SavingsBucket>();
  const perProject = new Map<string, SavingsBucket>();
  let usedDefaultPrice = false;

  for (const cell of cells.values()) {
    const economics = calculateTokenEconomics(cell.rows);
    const price = priceForModel(cell.model);
    if (!price.known) usedDefaultPrice = true;
    const part: SavingsBucket = {
      label: '',
      observations: economics.totalObservations,
      readTokens: economics.totalReadTokens,
      workTokens: economics.totalDiscoveryTokens,
      tokensSaved: economics.savings,
      dollarsSaved: (economics.savings * price.inputPerMillion) / 1_000_000,
    };
    addTo(total, part);
    addTo(perDay.get(cell.day) ?? perDay.set(cell.day, emptyBucket(cell.day)).get(cell.day)!, part);
    addTo(perProject.get(cell.project) ?? perProject.set(cell.project, emptyBucket(cell.project)).get(cell.project)!, part);
  }

  return {
    days,
    total,
    perDay: [...perDay.values()].sort((a, b) => b.label.localeCompare(a.label)),
    perProject: [...perProject.values()].sort((a, b) => b.tokensSaved - a.tokensSaved),
    unmeasuredObservations,
    isEstimate: true,
    explanation: usedDefaultPrice
      ? `${SAVINGS_EXPLANATION} Where a note did not record its model, or its price is not known, the price of ${DEFAULT_MODEL_LABEL} is used.`
      : SAVINGS_EXPLANATION,
  };
}
