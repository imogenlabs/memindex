const SOURCE_LABELS = new Map([
  ['jira', 'Jira'],
  ['github-review', 'GitHub review'],
  ['chat-import', 'Chat import'],
  ['chatgpt', 'ChatGPT'],
  ['gemini', 'Gemini'],
  ['gemini-cli', 'Gemini CLI'],
  ['grok', 'Grok'],
]);

export function platformSourceLabel(source?: string | null): string {
  const key = source || 'claude';
  return SOURCE_LABELS.get(key) ?? key;
}
