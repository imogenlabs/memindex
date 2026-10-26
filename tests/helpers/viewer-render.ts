import type React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

// The viewer has no DOM in bun tests, so screens are rendered to HTML on the
// server side: effects never run, which means each render shows the first
// paint a person sees, before any fetch or stream has answered.

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', '#x27': "'", '#39': "'", nbsp: ' ' };

/** The words a person reads on the rendered screen, tags dropped and spacing collapsed. */
export function screenText(element: React.ReactElement): string {
  return renderToStaticMarkup(element)
    .replace(/<[^>]+>/g, ' ')
    .replace(/&(#x27|#39|amp|lt|gt|quot|nbsp);/g, (_, name: string) => ENTITIES[name])
    .replace(/\s+/g, ' ')
    .trim();
}

class MemoryStorage {
  private data = new Map<string, string>();
  getItem(key: string): string | null { return this.data.get(key) ?? null; }
  setItem(key: string, value: string): void { this.data.set(key, String(value)); }
  removeItem(key: string): void { this.data.delete(key); }
  clear(): void { this.data.clear(); }
  get length(): number { return this.data.size; }
  key(index: number): string | null { return [...this.data.keys()][index] ?? null; }
}

/**
 * Gives the render the few browser globals the viewer reads while rendering:
 * the page hash, localStorage and the dark-mode media query. Returns a function
 * that puts back whatever was there before (all test files share one process).
 */
export function installViewerGlobals(options: { hash?: string; storage?: Record<string, string>; prefersDark?: boolean } = {}): () => void {
  const scope = globalThis as Record<string, unknown>;
  const previous = { window: Object.getOwnPropertyDescriptor(scope, 'window'), localStorage: Object.getOwnPropertyDescriptor(scope, 'localStorage') };
  const storage = new MemoryStorage();
  for (const [key, value] of Object.entries(options.storage ?? {})) storage.setItem(key, value);
  const noop = () => {};
  Object.defineProperty(scope, 'localStorage', { value: storage, configurable: true, writable: true });
  Object.defineProperty(scope, 'window', {
    configurable: true, writable: true,
    value: {
      location: { hash: options.hash ?? '' },
      matchMedia: () => ({ matches: options.prefersDark ?? true, addEventListener: noop, removeEventListener: noop }),
      addEventListener: noop, removeEventListener: noop,
    },
  });
  return () => {
    for (const [name, descriptor] of Object.entries(previous)) {
      if (descriptor) Object.defineProperty(scope, name, descriptor);
      else delete scope[name];
    }
  };
}
