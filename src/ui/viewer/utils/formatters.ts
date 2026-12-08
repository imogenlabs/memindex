import { epochMs } from '../../epoch-ms.js';

export function formatDate(epoch: number): string {
  return new Date(epochMs(epoch)).toLocaleString();
}

export function formatDollars(dollars: number): string {
  if (dollars > 0 && dollars < 0.01) return '<$0.01';
  return `$${dollars.toFixed(2)}`;
}

export function formatTokens(tokens: number): string {
  return Math.round(tokens).toLocaleString('en-US');
}
