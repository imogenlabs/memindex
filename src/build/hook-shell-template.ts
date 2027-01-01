export type ShellTemplateHost = 'claude-code' | 'claude-code-setup' | 'codex-cli' | 'mcp';

export interface ShellTemplateOptions {
  host: ShellTemplateHost;
  requireFile: string;
  requireFileSecondary?: string;
  trailingCommand?: string[];
  extraEnv?: Record<string, string>;
  trailingJson?: object;
  notFoundMessage: string;
  failOpen?: boolean;
  mcpExtraCacheRoots?: string[];
  // Searched last, and only with MEMINDEX_DEV_HOOK_SOURCE=1: a cloned repository in the current
  // folder must never supply the MCP server that a session starts.
  mcpDevCandidates?: string[];
}

import { legacyNamesOf } from '../shared/env-compat.js';

const CLAUDE_CODE_HOOK_PATH_PRELUDE =
  'export PATH="$HOME/.local/bin:/usr/local/bin:/opt/homebrew/bin:$PATH"; ' +
  'if [ -d "$HOME/.nvm/versions/node" ]; then export PATH="$HOME/.nvm/versions/node/v$(ls "$HOME/.nvm/versions/node" 2>/dev/null | ' +
  "sed 's/^v//' | sort -t. -k1,1n -k2,2n -k3,3n | tail -1)/bin:$PATH\"; fi;";

const CODEX_CLI_PATH_PRELUDE =
  `_HP=$(printenv PATH 2>/dev/null || true); ` +
  `if [ -z "$_HP" ] && [ -n "\${SHELL:-}" ]; then _HP=$("$SHELL" -lc 'printf %s "$PATH"' 2>/dev/null || true); fi; ` +
  `_HP=$(printf '%s' "$_HP" | tr ' ' ':'); export PATH="\${_HP:+$_HP:}$PATH"; `;

function pathPrelude(host: ShellTemplateHost): string {
  switch (host) {
    case 'claude-code':
    case 'claude-code-setup':
      return CLAUDE_CODE_HOOK_PATH_PRELUDE;
    case 'codex-cli':
      return CODEX_CLI_PATH_PRELUDE;
    case 'mcp':
      return '';
  }
}

function fileExistsClause(options: ShellTemplateOptions): string {
  let clause = `[ -f "$_Q/scripts/${options.requireFile}" ]`;
  if (options.requireFileSecondary) {
    clause += ` && [ -f "$_Q/scripts/${options.requireFileSecondary}" ]`;
  }
  if (options.host === 'codex-cli') {
    clause += ` && [ -d "$_Q/node_modules/zod" ]`;
  }
  return clause;
}

function candidateBlock(options: ShellTemplateOptions): string {
  const isMcp = options.host === 'mcp';

  const lines: string[] = [];

  if (isMcp) {
    lines.push(`[ -n "$_E" ] && printf '%s\\n' "$_E";`);
  }

  const extraCacheRoots = isMcp && options.mcpExtraCacheRoots ? [...options.mcpExtraCacheRoots] : [];
  // Codex's hooks live in a plugin of their own (integrations/codex-hooks); MemIndex itself is the
  // plugin beside it in the same Codex cache, whichever Codex home that is.
  if (options.host === 'codex-cli') extraCacheRoots.push('${_A:-/nonexistent}/memindex');
  const allGlobs = [...extraCacheRoots, '$_C/plugins/cache/memindex/memindex']
    .map((root) => `"${root}"/[0-9]*/`)
    .join(' ');
  lines.push(
    `for _V in ${allGlobs}; do ` +
    `[ -d "$_V" ] || continue; [ -e "\${_V}.orphaned_at" ] && continue; ` +
    `_B=\${_V%/}; _B=\${_B##*/}; ` +
    `case "$_B" in (*-*) _G=0;; (*) _G=1;; esac; ` +
    `_N=\${_B%%-*}; _M1=\${_N%%.*}; ` +
    `case "$_N" in (*.*) _T=\${_N#*.};; (*) _T=0;; esac; _M2=\${_T%%.*}; ` +
    `case "$_T" in (*.*) _U=\${_T#*.};; (*) _U=0;; esac; _M3=\${_U%%.*}; ` +
    `_M1=\${_M1%%[!0-9]*}; _M2=\${_M2%%[!0-9]*}; _M3=\${_M3%%[!0-9]*}; ` +
    `printf '%08d%08d%08d%d %s\\n' "\${_M1:-0}" "\${_M2:-0}" "\${_M3:-0}" "$_G" "$_V"; ` +
    `done 2>/dev/null | sort -r | sed 's/^[^ ]* //';`
  );
  lines.push(`printf '%s\\n' "$_C/plugins/marketplaces/memindex/plugin";`);

  const trimAssignment = isMcp ? '' : ' _R="${_R%/}";';
  const fileClause = fileExistsClause(options);

  const fallbackBlock = (
    `_F=; _P=$({ ${lines.join(' ')} } | while IFS= read -r _R; do` +
    `${trimAssignment} [ -d "$_R/plugin/scripts" ] && _Q="$_R/plugin" || _Q="$_R"; ` +
    `${fileClause} && [ -z "$_F" ] && { _F=1; printf '%s\\n' "$_Q"; }; done);`
  );

  if (isMcp) {
    return fallbackBlock;
  }

  return (
    `_P=; if [ -n "$_E" ]; then _R="\${_E%/}"; ` +
    `[ -d "$_R/plugin/scripts" ] && _Q="$_R/plugin" || _Q="$_R"; ` +
    `${fileClause} && _P="$_Q"; fi; ` +
    `if [ -z "$_P" ]; then ${fallbackBlock} fi;`
  );
}

const CYGPATH_CLAUSE =
  `command -v cygpath >/dev/null 2>&1 && { _W=$(cygpath -w "$_P" 2>/dev/null); [ -n "$_W" ] && _P="$_W"; };`;
const FAIL_OPEN_EXIT_STATUS_VAR = '_S';
const FAIL_OPEN_COMMAND_MESSAGE = 'memindex: hook command failed';
const FAIL_OPEN_EXIT_CODE = '0';
const FAIL_LOUD_EXIT_CODE = '1';

function shTokenToNode(token: string): string {
  if (token === '$PWD') return 'd';
  const map: Array<[string, string]> = [
    ['$PWD/', 'd'],
    ['$HOME/', 'h'],
    ['$_C/', 'C'],
  ];
  for (const [prefix, base] of map) {
    if (token.startsWith(prefix)) {
      return `p.join(${base},${JSON.stringify(token.slice(prefix.length))})`;
    }
  }
  return JSON.stringify(token);
}

function buildMcpNodeLauncher(options: ShellTemplateOptions): string {
  const devCandidates = (options.mcpDevCandidates ?? []).map(shTokenToNode);
  const cacheRoots = [
    ...(options.mcpExtraCacheRoots ?? []),
    '$_C/plugins/cache/memindex/memindex',
  ].map(shTokenToNode);
  const marketplace = shTokenToNode('$_C/plugins/marketplaces/memindex/plugin');
  const require = JSON.stringify(options.requireFile);
  const notFound = JSON.stringify(`${options.notFoundMessage}\n`);

  const kParts = [
    'E',
    ...cacheRoots.map((root) => `...L(${root})`),
    marketplace,
    ...(devCandidates.length > 0
      ? [`...(process.env.MEMINDEX_DEV_HOOK_SOURCE==='1'?[${devCandidates.join(',')}]:[])`]
      : []),
  ].join(',');

  return (
    `const f=require('fs'),p=require('path'),o=require('os');` +
    `const h=o.homedir();` +
    `const C=process.env.CLAUDE_CONFIG_DIR||p.join(h,'.claude');` +
    `const E=process.env.CLAUDE_PLUGIN_ROOT||process.env.PLUGIN_ROOT||'';` +
    `const d=process.cwd();` +
    `const S=n=>{const q=n.split('-')[0].split('.');return[parseInt(q[0],10)||0,parseInt(q[1],10)||0,parseInt(q[2],10)||0]};` +
    `const W=(a,b)=>{const x=S(a),y=S(b);return(y[0]-x[0])||(y[1]-x[1])||(y[2]-x[2])||((a.indexOf('-')<0?0:1)-(b.indexOf('-')<0?0:1))||(a<b?1:a>b?-1:0)};` +
    `const L=x=>{try{return f.readdirSync(x).filter(n=>/^\\d/.test(n)).map(n=>p.join(x,n)).filter(z=>{try{return f.statSync(z).isDirectory()&&!f.existsSync(p.join(z,'.orphaned_at'))}catch{return false}}).sort((a,b)=>W(p.basename(a),p.basename(b)))}catch{return[]}};` +
    `const K=[${kParts}].filter(Boolean);` +
    `let R=null;` +
    `for(const k of K){const r=f.existsSync(p.join(k,'plugin','scripts'))?p.join(k,'plugin'):k;if(f.existsSync(p.join(r,'scripts',${require}))){R=r;break}}` +
    `if(!R){process.stderr.write(${notFound});process.exit(1)}` +
    `require(p.resolve(R,'scripts',${require}))`
  );
}

function jsSingleQuoted(value: string): string {
  return `'${value.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
}

function jsArray(values: string[]): string {
  return `[${values.map(jsSingleQuoted).join(',')}]`;
}

function withLegacyNames(variable: string): string[] {
  return [variable, ...legacyNamesOf(variable)];
}

function toolHookOptOutVariable(args: string[] | undefined): string | undefined {
  if (!args || args.at(-3) !== 'hook') return undefined;
  const event = args.at(-1);
  return event === 'observation' ? 'MEMINDEX_DISABLE_OBSERVATION'
    : event === 'file-context' ? 'MEMINDEX_DISABLE_FILE_CONTEXT' : undefined;
}


export function buildCodexWindowsCommand(
  workerArgs: string[],
): string {
  const optOutVariable = toolHookOptOutVariable(workerArgs);
  const parts = [
    ...(optOutVariable ? [`if(${['MEMINDEX_DISABLE_TOOL_HOOKS', optOutVariable].map((name) => `(${withLegacyNames(name).map((n) => `process.env.${n}`).join('??')})==='1'`).join('||')})process.exit(0);`] : []),
    "const fs=require('fs'),p=require('path'),o=require('os'),c=require('child_process');",
    "const h=o.homedir();",
    "const C=process.env.CLAUDE_CONFIG_DIR||p.join(h,'.claude');",
    "const roots=[];",
    "const caches=[p.join(C,'plugins','cache','memindex','memindex')];",
    "for(const v of [process.env.CLAUDE_PLUGIN_ROOT,process.env.PLUGIN_ROOT])if(v){roots.push(v);caches.push(p.join(v,'..','..','memindex'))}",
    "const S=n=>{const q=n.split('-')[0].split('.');return[parseInt(q[0],10)||0,parseInt(q[1],10)||0,parseInt(q[2],10)||0]};",
    "const W=(a,b)=>{const x=S(a),y=S(b);return(y[0]-x[0])||(y[1]-x[1])||(y[2]-x[2])||((a.indexOf('-')<0?0:1)-(b.indexOf('-')<0?0:1))||(a<b?1:a>b?-1:0)};",
    "for(const cache of caches){try{roots.push(...fs.readdirSync(cache).filter(n=>{const ch=n.charAt(0);return ch>='0'&&ch<='9'}).map(n=>p.join(cache,n)).filter(r=>{try{return fs.statSync(r).isDirectory()&&!fs.existsSync(p.join(r,'.orphaned_at'))}catch{return false}}).sort((a,b)=>W(p.basename(a),p.basename(b))))}catch{}}",
    "roots.push(p.join(C,'plugins','marketplaces', 'memindex','plugin'));",
    "const hasZod=r=>fs.existsSync(p.join(r,'node_modules','zod','package.json'));",
    "const hasModel=r=>fs.existsSync(p.join(r,'node_modules','@huggingface','transformers','package.json'));",
    "const V=r=>{const d=p.basename(r)==='plugin'?p.dirname(r):r;for(const q of [r,d]){try{const v=JSON.parse(fs.readFileSync(p.join(q,'package.json'),'utf8')).version;if(typeof v==='string')return v}catch{}}const n=p.basename(d);return /^[0-9]/.test(n)?n:null};",
    "const available=roots.map(k=>fs.existsSync(p.join(k,'plugin','scripts'))?p.join(k,'plugin'):k).map(r=>({r,v:V(r)})).sort((a,b)=>a.v===null?(b.v===null?0:1):b.v===null?-1:W(a.v,b.v));",
    "let R=null,D=null;",
    "for(const {r} of available){if(fs.existsSync(p.join(r,'scripts','bun-runner.js'))&&fs.existsSync(p.join(r,'scripts','hook-runner.cjs'))&&hasZod(r)){D??=r;if(hasModel(r)){R=r;break}}}R??=D;",
    "if(!R){process.stderr.write('memindex: plugin scripts not found\\n');process.exit(1)}",
    "const env={...process.env,CLAUDE_PLUGIN_ROOT:R,PLUGIN_ROOT:R,MEMINDEX_CODEX_HOOK:'1'};",
  ];

  parts.push(
    `const workerArgs=${jsArray(workerArgs)};`,
    "const args=[p.join(R,'scripts','bun-runner.js'),p.join(R,'scripts','hook-runner.cjs'),...workerArgs];",
    "const res=c.spawnSync(process.execPath,args,{stdio:'inherit',env});",
    "if(res.error){process.stderr.write(String(res.error.message||res.error)+'\\n');process.exit(1)}",
    "process.exit(res.status==null?0:res.status)",
  );

  return `node -e "${parts.join('')}"`;
}

/**
 * An extraEnv value is a shell word: anything with a space, quote, or
 * metacharacter would split the assignment or run as a separate command.
 * Values that are already safe stay bare so the generated commands for the
 * shipped hosts do not churn; everything else is single-quoted.
 */
function shellEnvValue(value: string): string {
  if (/^[A-Za-z0-9_@%+=:,./-]*$/.test(value)) return value;
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

export function buildShellCommand(options: ShellTemplateOptions): string {
  if (options.host === 'mcp') {
    return buildMcpNodeLauncher(options);
  }

  const parts: string[] = [];
  const optOutVariable = toolHookOptOutVariable(options.trailingCommand);
  if (optOutVariable) {
    const tests = ['MEMINDEX_DISABLE_TOOL_HOOKS', optOutVariable].map((name) => `[ "${withLegacyNames(name).reduceRight((rest, n) => `\${${n}:-${rest}}`, '')}" = 1 ]`);
    parts.push(`if ${tests.join(' || ')}; then exit 0; fi;`);
  }

  const prelude = pathPrelude(options.host);
  if (prelude) parts.push(prelude);

  parts.push('_C="${CLAUDE_CONFIG_DIR:-$HOME/.claude}";');
  parts.push('_E="${CLAUDE_PLUGIN_ROOT:-${PLUGIN_ROOT:-}}";');
  if (options.host === 'codex-cli') parts.push('_A="${_E%/}"; _A="${_A%/*/*}";');
  parts.push(candidateBlock(options));
  const notFoundExitCode = options.failOpen ? FAIL_OPEN_EXIT_CODE : FAIL_LOUD_EXIT_CODE;
  parts.push(`[ -n "$_P" ] || { echo "${options.notFoundMessage}" >&2; exit ${notFoundExitCode}; };`);

  parts.push(CYGPATH_CLAUSE);
  // The host names the small hooks plugin as the root; MemIndex's own scripts need MemIndex's folder.
  if (options.host === 'codex-cli') parts.push('export CLAUDE_PLUGIN_ROOT="$_P" PLUGIN_ROOT="$_P";');

  const envPrefix = options.extraEnv
    ? Object.entries(options.extraEnv)
        .map(([key, value]) => `${key}=${shellEnvValue(value)} `)
        .join('')
    : '';

  if (!options.trailingCommand) {
    throw new Error(`buildShellCommand: host '${options.host}' requires trailingCommand`);
  }
  let command = `${envPrefix}${options.trailingCommand.join(' ')}`;
  if (options.trailingJson) {
    command += `; echo '${JSON.stringify(options.trailingJson)}'`;
  }
  if (options.failOpen) {
    command = `{ ${command}; } || { ${FAIL_OPEN_EXIT_STATUS_VAR}=$?; echo "${FAIL_OPEN_COMMAND_MESSAGE} (exit $${FAIL_OPEN_EXIT_STATUS_VAR})" >&2; exit ${FAIL_OPEN_EXIT_CODE}; }`;
  }
  parts.push(command);

  // Inside single quotes Fish treats only `\\` and `\'` as escapes, so a
  // backslash is moved outside the quotes only when the next character is a
  // backslash or a quote (or it ends the body). Every other backslash, like
  // the `\n` in the cache scan's printf formats, stays inside the quotes as
  // is: Git Bash's runtime collapses `\\` to `\` when it re-parses its Windows
  // command line, so a hook body must not contain backslash pairs it can avoid.
  const quotedCommand = parts.join(' ').replace(/'|\\(?=[\\']|$)/g, char => `'\\${char}'`);
  return `/bin/sh -c '${quotedCommand}'`;
}
