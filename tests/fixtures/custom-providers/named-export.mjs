export function createProvider(helpers) {
  return {
    providerLabel: 'claude',
    async generate() {
      return {
        rawText: `apiVersion:${helpers.apiVersion} maxOutputTokens:${helpers.maxOutputTokens} buildServerGenerationPrompt:${typeof helpers.buildServerGenerationPrompt} ClaudeObservationProvider:${typeof helpers.ClaudeObservationProvider} ServerClassifiedProviderError:${typeof helpers.ServerClassifiedProviderError}`,
        providerLabel: 'claude',
      };
    },
  };
}
