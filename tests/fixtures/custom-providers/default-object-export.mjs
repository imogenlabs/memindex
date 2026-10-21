export default {
  createProvider() {
    return {
      providerLabel: 'claude',
      async generate() {
        return { rawText: 'default-object-export', providerLabel: 'claude' };
      },
    };
  },
};
