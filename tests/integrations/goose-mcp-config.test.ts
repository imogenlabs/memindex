import { expect, it } from 'bun:test';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mergeGooseYamlConfig } from '../../src/services/integrations/McpIntegrations.js';
import { getNodeAbsolutePath } from '../../src/services/integrations/install-paths.js';
import { removeTree } from '../../src/shared/safe-remove.js';

for (const endMarker of ['...', '... # end of settings']) {
  it(`registers before the YAML document end (${endMarker})`, () => {
    const directory = mkdtempSync(join(tmpdir(), 'goose-mcp-config-'));
    try {
      const configPath = join(directory, 'config.yaml');
      const original = `---\nGOOSE_PROVIDER: ollama\nGOOSE_MODE: smart_approve\n${endMarker}\n`;
      writeFileSync(configPath, original);
      mergeGooseYamlConfig(configPath, '/plugin/scripts/mcp-server.cjs');
      expect(Bun.YAML.parse(readFileSync(configPath, 'utf8'))).toEqual({
        GOOSE_PROVIDER: 'ollama', GOOSE_MODE: 'smart_approve',
        mcpServers: { memindex: { command: getNodeAbsolutePath(), args: ['/plugin/scripts/mcp-server.cjs'] } },
      });
      expect(readFileSync(configPath, 'utf8')).toEndWith(endMarker + '\n');
    } finally { removeTree(directory, tmpdir()); }
  });
}
