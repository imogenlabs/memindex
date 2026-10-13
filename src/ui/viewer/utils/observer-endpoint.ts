/**
 * Whether a saved OpenRouter base URL is the agent-mem observer's: the cmem.ai
 * gateway that `npx agent-mem install` sets up with its own key. The viewer
 * shows that base URL read-only. The observer key only works there, so moving
 * to another endpoint takes a key for that endpoint too, which the installer
 * swaps in together with the URL.
 */
export function isAgentMemObserverBaseUrl(value: string | undefined): boolean {
  try {
    return new URL((value ?? '').trim()).hostname === 'cmem.ai';
  } catch {
    return false;
  }
}
