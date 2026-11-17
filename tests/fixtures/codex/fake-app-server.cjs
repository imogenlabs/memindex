const { appendFileSync, readFileSync, writeFileSync } = require('node:fs');
const { createInterface } = require('node:readline');

// Every file this fake touches is supplied by the test in its temporary directory.
const [statePath, tracePath, mode = 'normal'] = process.argv.slice(2);
const record = value => appendFileSync(tracePath, JSON.stringify(value) + '\n');
const send = value => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...value }) + '\n');
record({ method: 'process/start', pid: process.pid });

createInterface({ input: process.stdin }).on('line', line => {
  const message = JSON.parse(line);
  record(message);
  if (message.id === undefined) return;
  if (mode === 'hang') return;
  if (mode === 'exit') return process.exit(1);
  if (mode === 'malformed') return process.stdout.write('{not json}\n');
  if (message.method === 'initialize') {
    if (mode === 'initialize-error') {
      return send({ id: message.id, error: { code: -32601, message: 'Method not found' } });
    }
    return send({ id: message.id, result: { userAgent: 'fake-codex' } });
  }
  if (message.method === 'hooks/list') {
    if (mode === 'unsupported') {
      return send({ id: message.id, error: { code: -32601, message: 'Method not found' } });
    }
    if (mode === 'list-error') {
      return send({ id: message.id, error: { code: -32000, message: 'Cannot read hooks' } });
    }
    if (mode === 'invalid-list') return send({ id: message.id, result: { data: [{ hooks: null }] } });
    const hooks = JSON.parse(readFileSync(statePath, 'utf8'));
    return send({ id: message.id, result: { data: [{ cwd: message.params.cwds[0], hooks }] } });
  }
  if (message.method === 'config/batchWrite') {
    if (mode === 'write-error') {
      return send({ id: message.id, error: { code: -32000, message: 'Config is read-only' } });
    }
    if (mode !== 'ignore-write') {
      const hooks = JSON.parse(readFileSync(statePath, 'utf8'));
      for (const edit of message.params.edits) {
        for (const [key, value] of Object.entries(edit.value)) {
          const hook = hooks.find(candidate => candidate.key === key);
          if (hook && value.trusted_hash === hook.currentHash) hook.trustStatus = 'trusted';
        }
      }
      writeFileSync(statePath, JSON.stringify(hooks));
    }
    return send({ id: message.id, result: {} });
  }
  send({ id: message.id, error: { code: -32601, message: 'Method not found' } });
});
