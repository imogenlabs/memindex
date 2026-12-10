// Typecheck shared dependencies, but publish only the provider's public declaration.
import { createRequire } from 'node:module';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// Use the harness's compiler, just as its original npm tsc command did.
const ts = createRequire(new URL('../integrations/eve/provider/package.json', import.meta.url))('typescript');

const entry = fileURLToPath(new URL('../integrations/eve/provider/src/index.ts', import.meta.url));
const output = fileURLToPath(new URL('../integrations/eve/provider/types/index.d.ts', import.meta.url));
const program = ts.createProgram([entry], {
  declaration: true,
  emitDeclarationOnly: true,
  allowImportingTsExtensions: true,
  module: ts.ModuleKind.NodeNext,
  moduleResolution: ts.ModuleResolutionKind.NodeNext,
  target: ts.ScriptTarget.ES2023,
  strict: true,
  skipLibCheck: true,
  types: ['node'],
});
const diagnostics = ts.getPreEmitDiagnostics(program);
if (diagnostics.length) {
  console.error(ts.formatDiagnosticsWithColorAndContext(diagnostics, {
    getCanonicalFileName: name => name,
    getCurrentDirectory: () => process.cwd(),
    getNewLine: () => '\n',
  }));
  process.exit(1);
}
let declaration;
const emitted = program.emit(undefined, (_name, text, _bom, _error, sources) => {
  if (sources?.some(source => source.fileName === entry)) declaration = text;
});
if (emitted.emitSkipped || !declaration) throw new Error('The Eve provider declaration was not emitted.');
writeFileSync(output, declaration);
