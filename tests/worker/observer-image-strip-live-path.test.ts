import { describe, test, expect } from 'bun:test';
import { createServer } from 'node:http';

import { buildObservationPrompt } from '../../src/sdk/prompts.js';
import { optimizeObservationFields } from '../../src/services/worker/field-optimizer.js';
import { ingestObservation, setIngestContext } from '../../src/services/worker/http/shared.js';

const BASE64 = 'iVBORw0KGgoAAAANSUhEUg' + 'A'.repeat(300_000);

async function ingest(toolName: string, toolInput: unknown, toolResponse: unknown) {
  let queued: any;
  setIngestContext({
    dbManager: { getSessionStore: () => ({ createSDKSession: () => 1, setSessionCwd: () => {},
      getPromptNumberFromUserPrompts: () => 1, getUserPrompt: () => 'public fixture',
      isSessionDeleted: () => false, hasCommittedToolUse: () => false }) } as any,
    sessionManager: { queueObservation: async (_id: number, observation: any) => { queued = observation; } } as any,
    eventBroadcaster: { broadcastObservationQueued: () => {} } as any,
    ensureGeneratorRunning: async () => {},
  });
  const server = createServer(async (req, res) => {
    let body = ''; for await (const chunk of req) body += chunk;
    res.end(JSON.stringify(await ingestObservation(JSON.parse(body))));
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const port = (server.address() as { port: number }).port;
    const response = await fetch(`http://127.0.0.1:${port}/observation`, { method: 'POST',
      body: JSON.stringify({ contentSessionId: `image-strip-${toolName}`, toolName, toolInput, toolResponse, cwd: '/fixture' }) });
    expect((await response.json() as any).ok).toBe(true);
    return queued;
  } finally {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
}

async function observe(queued: any) {
  const compressed: string[] = [];
  const optimized = await optimizeObservationFields(
    { toolInput: queued.tool_input, toolOutput: queued.tool_response },
    async (text: string) => { compressed.push(text); return null; },
    { sessionDbId: 1, toolName: queued.tool_name },
  );
  const prompt = buildObservationPrompt({
    id: 0,
    tool_name: queued.tool_name,
    tool_input: JSON.stringify(optimized.toolInput),
    tool_output: JSON.stringify(optimized.toolOutput),
    created_at_epoch: Date.now(),
    cwd: queued.cwd,
  });
  return { prompt, compressed };
}

describe('observer image stripping on the real ingest path (#3606)', () => {
  test('a Read of an image file sends no base64 to the compressor or the prompt', async () => {
    const queued = await ingest('Read', { file_path: '/frames/0001.png' },
      { type: 'image', file: { base64: BASE64, media_type: 'image/png' } });
    const { prompt, compressed } = await observe(queued);

    expect(compressed).toEqual([]);
    expect(prompt).not.toContain('iVBORw0KGgo');
    expect(/A{200,}/.test(prompt)).toBe(false);
  });

  test('an Anthropic image block sends no base64 to the compressor or the prompt', async () => {
    const queued = await ingest('mcp__claude-in-chrome__computer', { action: 'screenshot' },
      { content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: BASE64 } }] });
    const { prompt, compressed } = await observe(queued);

    expect(compressed).toEqual([]);
    expect(prompt).not.toContain('iVBORw0KGgo');
    expect(/A{200,}/.test(prompt)).toBe(false);
  });

  test('says what it withheld, and keeps the text beside the image', async () => {
    const queued = await ingest('mcp__claude-in-chrome__computer', { action: 'screenshot' },
      { content: [
        { type: 'text', text: 'Took a screenshot of the viewport at 1280x720.' },
        { type: 'image', source: { type: 'base64', media_type: 'image/png', data: BASE64 } },
      ] });
    const { prompt } = await observe(queued);

    expect(prompt).toContain('Took a screenshot of the viewport at 1280x720.');
    expect(prompt).toContain('image data withheld from the observer');
    expect(prompt).toContain(String(BASE64.length));
    expect(prompt).toContain('image/png');
  });

  test('the observation still fits without being truncated', async () => {
    const queued = await ingest('Read', { file_path: '/frames/0001.png' },
      { type: 'image', file: { base64: BASE64 } });
    const { prompt } = await observe(queued);

    expect(prompt).not.toContain('reason="oversize"');
    expect(prompt.length).toBeLessThan(4_000);
  });

  test('oversized text still goes to the compressor — the condense pass is untouched', async () => {
    const wall = 'error: cannot open file\n'.repeat(8_000);
    const queued = await ingest('Bash', { command: 'make' }, { stdout: wall });
    const { compressed } = await observe(queued);

    expect(compressed.length).toBe(1);
    expect(compressed[0]).toContain('error: cannot open file');
  });

  test('a url-backed image is left alone — it is short and it carries signal', async () => {
    const queued = await ingest('Read', { file_path: '/frames/0001.png' },
      { type: 'image', source: { type: 'url', url: 'https://example.test/frame.png' } });
    const { prompt } = await observe(queued);

    expect(prompt).toContain('https://example.test/frame.png');
    expect(prompt).not.toContain('image data withheld from the observer');
  });

  test('a provider that runs no condense pass still strips', async () => {
    const queued = await ingest('Read', { file_path: '/frames/0001.png' },
      { type: 'image', file: { base64: BASE64 } });
    const prompt = buildObservationPrompt({
      id: 0,
      tool_name: queued.tool_name,
      tool_input: JSON.stringify(queued.tool_input),
      tool_output: JSON.stringify(queued.tool_response),
      created_at_epoch: Date.now(),
      cwd: queued.cwd,
    });

    expect(prompt).not.toContain('iVBORw0KGgo');
    expect(/A{200,}/.test(prompt)).toBe(false);
    expect(prompt).toContain('image data withheld from the observer');
  });

  test('a payload with no image keeps the encoding it arrived with', async () => {
    const queued = await ingest('Bash', { command: 'git status' }, { stdout: 'nothing to commit' });
    const optimized = await optimizeObservationFields(
      { toolInput: queued.tool_input, toolOutput: queued.tool_response },
      async () => null, { sessionDbId: 1, toolName: queued.tool_name },
    );

    expect(optimized.toolInput).toBe(queued.tool_input);
    expect(optimized.toolOutput).toBe(queued.tool_response);
  });

  test('a browser-automation result sends no base64 to the compressor or the prompt', async () => {
    const response = JSON.stringify({
      content: [
        { type: 'text', text: 'Browser tab: 1, Title: "katalog"' },
        { type: 'image', data: BASE64, mimeType: 'image/png', _meta: { 'codex/imageDetail': 'original' } },
      ],
      isError: false,
      _meta: { 'codex/toolSurface': { screenshot: {
        pageUrl: 'http://127.0.0.1:8765/', tabId: '1', url: 'data:image/jpeg;base64,' + BASE64,
      } } },
    });
    const queued = await ingest('mcp__cua_repl__js', { code: 'await tab.screenshot()' }, response);
    const { prompt, compressed } = await observe(queued);

    expect(compressed).toEqual([]);
    expect(prompt).not.toContain('iVBORw0KGgo');
    expect(/A{200,}/.test(prompt)).toBe(false);
    expect(prompt).toContain('Browser tab: 1');
    expect(prompt).toContain('http://127.0.0.1:8765/');
    expect(prompt).not.toContain('reason="oversize"');
  });

  test('an image block with no inlined bytes is left alone', async () => {
    const queued = await ingest('Read', { file_path: '/frames/0001.png' },
      { type: 'image', file: { path: '/frames/0001.png' } });
    const { prompt } = await observe(queued);

    expect(prompt).toContain('/frames/0001.png');
    expect(prompt).not.toContain('image data withheld from the observer');
  });
});
