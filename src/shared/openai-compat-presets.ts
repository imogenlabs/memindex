export interface OpenAICompatPreset {
  id: string;
  label: string;
  baseUrl: string;
  defaultModel: string;
  requiresApiKey: boolean;
  hint: string;
  sessionHeader?: string;
  plainBody?: boolean;
}

export const OPENAI_COMPAT_PRESETS: readonly OpenAICompatPreset[] = [
  {
    id: 'nvidia-nim',
    label: 'NVIDIA NIM (build.nvidia.com)',
    baseUrl: 'https://integrate.api.nvidia.com/v1',
    defaultModel: 'nvidia/nemotron-3.5-lightning-30b-a3b',
    requiresApiKey: true,
    hint: 'Free hosted inference across NVIDIA-served models. Key starts with nvapi- from build.nvidia.com.',
  },
  {
    id: 'orcarouter',
    label: 'OrcaRouter (orcarouter.ai)',
    baseUrl: 'https://api.orcarouter.ai/v1',
    defaultModel: 'openai/gpt-4o-mini',
    requiresApiKey: true,
    hint: 'One sk-orca- key for provider-scoped model ids such as anthropic/claude-haiku-4.5.',
  },
  {
    id: 'api-route',
    label: 'API Route (api-route.com)',
    baseUrl: 'https://global.api-route.com/v1',
    defaultModel: '',
    requiresApiKey: true,
    hint: 'API Route key; select a chat-completions model from your account catalog. Model ids are passed verbatim.',
  },
  {
    id: 'opper',
    label: 'Opper (opper.ai)',
    baseUrl: 'https://api.opper.ai/v3/compat',
    defaultModel: 'gpt-5.4-mini',
    requiresApiKey: true,
    hint: 'EU-hosted gateway. One Opper key for pooled model ids such as claude-haiku-4-5; a provider/model id pins one route.',
  },
  {
    id: 'atlascloud',
    label: 'Atlas Cloud (atlascloud.ai)',
    baseUrl: 'https://api.atlascloud.ai/v1',
    defaultModel: 'deepseek-ai/deepseek-v4-flash',
    requiresApiKey: true,
    hint: 'One Atlas Cloud key for vendor-prefixed model ids such as deepseek-ai/deepseek-v4-flash or zai-org/glm-5.3.',
  },
  {
    id: 'deepseek',
    label: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com/v1',
    defaultModel: 'deepseek-chat',
    requiresApiKey: true,
    hint: 'Answers the case #2622 raised, without borrowing the OpenRouter settings keys.',
  },
  {
    id: 'opencode-go',
    label: 'OpenCode Go (opencode.ai)',
    baseUrl: 'https://opencode.ai/zen/go/v1',
    defaultModel: 'kimi-k3',
    requiresApiKey: true,
    hint: 'OpenCode Go subscription key; model ids from opencode.ai/zen/go/v1/models.',
    sessionHeader: 'x-opencode-session',
  },
  {
    id: 'opencode-zen',
    label: 'OpenCode Zen (opencode.ai)',
    baseUrl: 'https://opencode.ai/zen/v1',
    defaultModel: '',
    requiresApiKey: true,
    hint: 'Zen key. Only models Zen serves on /chat/completions work here.',
  },
  {
    id: 'groq',
    label: 'Groq',
    baseUrl: 'https://api.groq.com/openai/v1',
    defaultModel: '',
    requiresApiKey: true,
    hint: 'Very fast; pick a model id from console.groq.com.',
  },
  {
    id: 'together',
    label: 'Together AI',
    baseUrl: 'https://api.together.xyz/v1',
    defaultModel: '',
    requiresApiKey: true,
    hint: 'Pick a model id from api.together.ai/models.',
  },
  {
    id: 'minimax',
    label: 'MiniMax (global)',
    baseUrl: 'https://api.minimax.io/v1',
    defaultModel: 'MiniMax-M3',
    requiresApiKey: true,
    plainBody: true,
    hint: 'Key from platform.minimax.io; the model id is passed verbatim (e.g. MiniMax-M2.7).',
  },
  {
    id: 'minimax-cn',
    label: 'MiniMax (China)',
    baseUrl: 'https://api.minimaxi.com/v1',
    defaultModel: 'MiniMax-M3',
    requiresApiKey: true,
    plainBody: true,
    hint: 'Mainland-China accounts (platform.minimaxi.com).',
  },
  {
    id: 'iflytek',
    label: 'iFlytek Spark (Astron MaaS)',
    baseUrl: 'https://maas-api.cn-huabei-1.xf-yun.com/v2',
    defaultModel: 'spark-x2.5',
    requiresApiKey: true,
    plainBody: true,
    hint: 'Pay-as-you-go MaaS key. Token Plan keys only work on https://maas-token-api.cn-huabei-1.xf-yun.com/v2.',
  },
  {
    id: 'ollama',
    label: 'Ollama (local)',
    baseUrl: 'http://localhost:11434/v1',
    defaultModel: '',
    requiresApiKey: false,
    hint: 'Local and free. Set the model to whatever `ollama list` shows.',
  },
  {
    id: 'lmstudio',
    label: 'LM Studio (local)',
    baseUrl: 'http://localhost:1234/v1',
    defaultModel: '',
    requiresApiKey: false,
    hint: 'Local and free. Ships no default model, so nothing is auto-loaded that the user did not ask for (#2393).',
  },
  {
    id: 'vllm',
    label: 'vLLM (self-hosted)',
    baseUrl: 'http://localhost:8000/v1',
    defaultModel: '',
    requiresApiKey: false,
    hint: 'Self-hosted OpenAI-compatible server.',
  },
  {
    id: 'custom',
    label: 'Custom OpenAI-compatible endpoint',
    baseUrl: '',
    defaultModel: '',
    requiresApiKey: false,
    hint: 'Set MEMINDEX_OPENAI_COMPAT_BASE_URL and _MODEL by hand.',
  },
] as const;

export const DEFAULT_OPENAI_COMPAT_PRESET_ID = 'custom';

export function resolveOpenAICompatPreset(id: unknown): OpenAICompatPreset {
  const wanted = typeof id === 'string' ? id.trim().toLowerCase() : '';
  if (!wanted) return getPreset(DEFAULT_OPENAI_COMPAT_PRESET_ID);
  return OPENAI_COMPAT_PRESETS.find(preset => preset.id === wanted)
    ?? getPreset(DEFAULT_OPENAI_COMPAT_PRESET_ID);
}

function getPreset(id: string): OpenAICompatPreset {
  const preset = OPENAI_COMPAT_PRESETS.find(entry => entry.id === id);
  if (!preset) throw new Error(`Unknown openai-compatible preset "${id}"`);
  return preset;
}
