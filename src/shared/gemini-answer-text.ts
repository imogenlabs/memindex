export interface GeminiPart {
  text?: string;
  thought?: boolean;
}

export function readGeminiAnswerText(parts: GeminiPart[] | undefined): string {
  if (!Array.isArray(parts)) return '';
  return parts
    .filter((part): part is GeminiPart & { text: string } =>
      part !== null && typeof part === 'object' && part.thought !== true && typeof part.text === 'string')
    .map(part => part.text)
    .join('');
}
