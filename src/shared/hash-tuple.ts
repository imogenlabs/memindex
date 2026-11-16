export function encodeHashTuple(parts: string[]): string {
  // Keep existing identities for ordinary fields; JSON frames embedded separators.
  return parts.some(part => part.includes('\0')) ? JSON.stringify(parts) : parts.join('\0');
}
