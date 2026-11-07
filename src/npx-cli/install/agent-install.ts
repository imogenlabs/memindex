export function wantsNoPrompts(argv: readonly string[]): boolean {
  return argv.some((arg) => arg === '--yes' || arg === '-y' || arg === '--non-interactive');
}

export interface InstallChoices {
  ides: readonly string[];
  provider: string;
  providerSource?: string;
  runtime: string;
  model?: string;
  autoStart: boolean;
}

export function describeInstallChoices(choices: InstallChoices): string[] {
  const source = choices.providerSource === 'flag' ? 'from --provider' : 'default';
  const lines = [
    `Choices made without prompts: agent ${choices.ides.join(', ')}, provider ${choices.provider} (${source}), runtime ${choices.runtime}.`,
  ];
  if (choices.model) lines.push(`Model: ${choices.model}.`);
  lines.push(choices.autoStart ? 'The worker starts when the install finishes.' : 'The worker will not start (--no-auto-start or the server runtime).');
  return lines;
}

export function workerNotReadyMessage(runtimeStartCommand: string): string[] {
  return [
    'The worker did not become ready, so nothing is being recorded yet.',
    `Run: ${runtimeStartCommand}   then check it with: npx memindex doctor`,
  ];
}
