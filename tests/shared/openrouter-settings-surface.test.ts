import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'fs';
import {
  OPENAI_COMPAT_PRESET_OPTIONS,
  openAICompatPresetOption,
} from '../../src/ui/viewer/constants/openai-compat-presets.js';
import { OPENAI_COMPAT_PRESETS } from '../../src/shared/openai-compat-presets.js';

const OPENROUTER_BASE_URL_KEY = 'MEMINDEX_OPENROUTER_BASE_URL';

describe('OpenRouter custom endpoint settings surface (#3188)', () => {
  it('exposes the base URL in viewer defaults and types', () => {
    const defaultsSource = readFileSync('src/ui/viewer/constants/settings.ts', 'utf-8');
    const typesSource = readFileSync('src/ui/viewer/types.ts', 'utf-8');

    expect(defaultsSource).toContain(`${OPENROUTER_BASE_URL_KEY}: ''`);
    expect(typesSource).toContain(`${OPENROUTER_BASE_URL_KEY}?: string`);
  });

  it('renders the base URL field in the OpenRouter settings panel', () => {
    const modalSource = readFileSync('src/ui/viewer/components/ContextSettingsModal.tsx', 'utf-8');

    expect(modalSource).toContain('OpenRouter Base URL');
    expect(modalSource).toContain(`formState.${OPENROUTER_BASE_URL_KEY}`);
    expect(modalSource).not.toContain(`updateSetting('${OPENROUTER_BASE_URL_KEY}'`);
    expect(modalSource).toContain('placeholder="https://openrouter.ai/api/v1"');
  });

  it('names the provider plainly', () => {
    const modalSource = readFileSync('src/ui/viewer/components/ContextSettingsModal.tsx', 'utf-8');
    expect(modalSource).toContain('<option value="openrouter">OpenRouter</option>');
    expect(modalSource).not.toContain('memindex observer');
  });

  it('keeps the provider destination outside viewer control', () => {
    const modalSource = readFileSync('src/ui/viewer/components/ContextSettingsModal.tsx', 'utf-8');
    const field = modalSource.slice(
      modalSource.indexOf('label="OpenRouter Base URL"'),
      modalSource.indexOf('</FormField>', modalSource.indexOf('label="OpenRouter Base URL"')),
    );
    expect(field).not.toContain("updateSetting('MEMINDEX_OPENROUTER_BASE_URL'");
    expect(field).toContain('readOnly');
  });

  it('keeps the worker settings API from persisting the base URL', () => {
    const routeSource = readFileSync('src/services/worker/http/routes/SettingsRoutes.ts', 'utf-8');

    expect(routeSource).toContain(`'${OPENROUTER_BASE_URL_KEY}'`);
    expect(routeSource).not.toContain(`${OPENROUTER_BASE_URL_KEY} must be an HTTP(S) URL`);
  });
});

describe('openai-compatible settings surface', () => {
  const modalSource = () => readFileSync('src/ui/viewer/components/ContextSettingsModal.tsx', 'utf-8');

  it('lists the provider after OpenRouter, never ahead of it', () => {
    const source = modalSource();
    const observer = source.indexOf('<option value="openrouter">OpenRouter</option>');
    const compat = source.indexOf('<option value="openai-compatible">');
    expect(observer).toBeGreaterThan(-1);
    expect(compat).toBeGreaterThan(observer);
  });

  it('lists Codex after OpenRouter too, keeping the pre-sweep order ahead of it', () => {
    const source = modalSource();
    const position = (value: string) => source.indexOf(`<option value="${value}">`);
    expect(position('claude')).toBeGreaterThan(-1);
    expect(position('gemini')).toBeGreaterThan(position('claude'));
    expect(position('openrouter')).toBeGreaterThan(position('gemini'));
    expect(position('codex')).toBeGreaterThan(position('openrouter'));
  });

  it('edits the model while endpoint, preset and key stay outside the viewer', () => {
    const source = modalSource();
    expect(source).toContain("updateSetting('MEMINDEX_OPENAI_COMPAT_MODEL'");
    for (const key of ['MEMINDEX_OPENROUTER_BASE_URL', 'MEMINDEX_OPENAI_COMPAT_PRESET', 'MEMINDEX_OPENAI_COMPAT_BASE_URL', 'MEMINDEX_OPENAI_COMPAT_API_KEY']) {
      expect(source).not.toContain(`updateSetting('${key}'`);
    }
    for (const key of ['MEMINDEX_OPENROUTER_BASE_URL', 'MEMINDEX_OPENAI_COMPAT_BASE_URL']) {
      expect(source.match(new RegExp(`<input[^>]*value=\\{formState\\.${key}[^>]*>`, 's'))?.[0]).toContain('readOnly');
    }
    expect(source.match(/<select[^>]*value=\{openAICompatPresetOption[^>]*>/s)?.[0]).toContain('disabled');

    const routeSource = readFileSync('src/services/worker/http/routes/SettingsRoutes.ts', 'utf-8');
    const writeList = routeSource.slice(routeSource.indexOf('const settingKeys = ['), routeSource.indexOf('];', routeSource.indexOf('const settingKeys = [')));
    expect(writeList).toContain("'MEMINDEX_OPENAI_COMPAT_MODEL'");
    for (const key of ['MEMINDEX_OPENROUTER_BASE_URL', 'MEMINDEX_OPENAI_COMPAT_PRESET', 'MEMINDEX_OPENAI_COMPAT_BASE_URL']) {
      expect(writeList).not.toContain(`'${key}'`);
    }
    expect(writeList).not.toContain("'MEMINDEX_OPENAI_COMPAT_API_KEY'");
    expect(writeList).not.toContain("'MEMINDEX_OPENAI_COMPAT_API_KEYS'");
  });

  it('offers exactly the worker\'s presets, in the same order', () => {
    expect(OPENAI_COMPAT_PRESET_OPTIONS.map(({ id, label, baseUrl, defaultModel }) => ({ id, label, baseUrl, defaultModel })))
      .toEqual(OPENAI_COMPAT_PRESETS.map(({ id, label, baseUrl, defaultModel }) => ({ id, label, baseUrl, defaultModel })));
  });

  it('reads an unknown or blank stored preset as custom, like the worker', () => {
    expect(openAICompatPresetOption('nvidia-nimm').id).toBe('custom');
    expect(openAICompatPresetOption('').id).toBe('custom');
    expect(openAICompatPresetOption(' NVIDIA-NIM ').id).toBe('nvidia-nim');
  });
});
