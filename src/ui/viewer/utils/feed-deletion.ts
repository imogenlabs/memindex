import type { FeedItemType, StreamEvent } from '../types';
import { viewerWriteHeaders } from './worker-auth';

export type DeletableItemType = Exclude<FeedItemType, 'prompt'>;

const DELETE_ENDPOINTS: Record<DeletableItemType, string> = {
  observation: '/api/observation',
  summary: '/api/summary',
};

const FEED_ITEM_TYPES: readonly FeedItemType[] = ['observation', 'summary', 'prompt'];

export function describeDeleteFailure(status: number): string {
  if (status === 404) {
    return 'Not deleted: this memory was synced from another device (delete it there), or it is already gone.';
  }
  if (status === 503) {
    return 'Not deleted: cloud sync is unavailable, so the delete could not be recorded for your other devices. Try again once sync reconnects.';
  }
  return `Not deleted: the worker answered HTTP ${status}.`;
}

export async function deleteFeedItem(
  itemType: DeletableItemType,
  id: number,
  fetchImpl: typeof fetch = fetch,
): Promise<void> {
  const response = await fetchImpl(`${DELETE_ENDPOINTS[itemType]}/${id}`, {
    method: 'DELETE', headers: viewerWriteHeaders(),
  }).catch(() => {
    throw new Error('Not deleted: the memindex worker could not be reached.');
  });
  if (!response.ok) {
    throw new Error(describeDeleteFailure(response.status));
  }
}

export function itemDeletedTarget(event: StreamEvent): { itemType: FeedItemType; id: number } | null {
  if (event.type !== 'item_deleted') return null;
  const itemType = event.itemType;
  if (!itemType || !FEED_ITEM_TYPES.includes(itemType)) return null;
  if (typeof event.id !== 'number' || !Number.isSafeInteger(event.id)) return null;
  return { itemType, id: event.id };
}

export function removeLoadedRow<T extends { id: number }>(rows: T[], id: number): { rows: T[]; wasLoaded: boolean } {
  const remaining = rows.filter(row => row.id !== id);
  return { rows: remaining, wasLoaded: remaining.length !== rows.length };
}
