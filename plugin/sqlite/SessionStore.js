var __CM_FILENAME__ = typeof __filename !== "undefined" ? __filename : require("node:path").resolve(process.argv[1] || "");
var __CM_DIRNAME__ = typeof __dirname !== "undefined" ? __dirname : require("node:path").dirname(__CM_FILENAME__);
var __IMPORT_META_URL__ = require("node:url").pathToFileURL(__CM_FILENAME__).href;
"use strict";var Ni=Object.create;var ht=Object.defineProperty;var bi=Object.getOwnPropertyDescriptor;var Ri=Object.getOwnPropertyNames;var Ii=Object.getPrototypeOf,Oi=Object.prototype.hasOwnProperty;var S=(n,e,t)=>()=>{if(t)throw t[0];try{return n&&(e=n(n=0)),e}catch(r){throw t=[r],r}};var Ai=(n,e)=>{for(var t in e)ht(n,t,{get:e[t],enumerable:!0})},mn=(n,e,t,r)=>{if(e&&typeof e=="object"||typeof e=="function")for(let s of Ri(e))!Oi.call(n,s)&&s!==t&&ht(n,s,{get:()=>e[s],enumerable:!(r=bi(e,s))||r.enumerable});return n};var rr=(n,e,t)=>(t=n!=null?Ni(Ii(n)):{},mn(e||!n||!n.__esModule?ht(t,"default",{value:n,enumerable:!0}):t,n)),yi=n=>mn(ht({},"__esModule",{value:!0}),n);function oe(n,e=process.platform,t=(0,fn.homedir)()){return typeof n!="string"||n.length===0?n:n==="~"?t:n.startsWith("~/")||e==="win32"&&n.startsWith("~\\")?(0,gn.join)(t,n.slice(2)):n}var fn,gn,De=S(()=>{"use strict";fn=require("os"),gn=require("path")});function vi(n){return(Di??process.stderr.write.bind(process.stderr))(n)}function ve(n){vi(n)}var Di,Bc,nr=S(()=>{"use strict";Di=null;Bc=Promise.resolve()});function Li(n,e,t=M.renameSync,r=Tn){for(let s=0;;s++)try{t(n,e);return}catch(o){if(!r||s>=hn.length||!Ci.has(o.code??""))throw o;Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,hn[s])}}function Be(n){return n.replace(/^\uFEFF/,"")}function sr(n){return JSON.parse(Be(n))}function me(n){return sr((0,M.readFileSync)(n,"utf-8"))}function Mi(n){(0,M.existsSync)(n)||(0,M.mkdirSync)(n,{recursive:!0})}function Nn(n){try{return(0,M.realpathSync)(n)}catch(e){if(e.code!=="ENOENT")throw e;let t=(0,G.dirname)(n);return t===n?n:(0,G.join)(Nn(t),(0,G.basename)(n))}}function wi(n){let e=n,t=new Set;try{for(;(0,M.lstatSync)(e).isSymbolicLink();){let r=(0,G.resolve)(e);if(t.has(r))throw Object.assign(new Error(`Symlink loop at ${e}`),{code:"ELOOP"});t.add(r);try{return(0,M.realpathSync)(e)}catch(s){if(s.code!=="ENOENT")throw s;let o=s instanceof Error?s:new Error(String(s));ve(`memindex: realpathSync failed for ${e}, resolving symlink manually: ${o.message}
`);let i=(0,M.readlinkSync)(e);e=(0,G.resolve)(Nn((0,G.dirname)((0,G.resolve)(e))),i)}}}catch(r){if(r.code!=="ENOENT")throw r}return e}function J(n,e,t={}){ki(n,JSON.stringify(e,null,2)+`
`,t)}function ki(n,e,t={}){let r=wi(n);Mi((0,G.dirname)(r));let s=(0,G.dirname)(r),o=(0,G.basename)(r),i=(0,G.join)(s,`.${o}.${process.pid}.${(0,Sn.randomBytes)(6).toString("hex")}.tmp`),a=Buffer.from(e,"utf-8"),c=t.mode;if(c===void 0)try{c=(0,M.statSync)(r).mode&511}catch{}let l;try{l=c!==void 0?(0,M.openSync)(i,"wx",c):(0,M.openSync)(i,"wx");let d=0;for(;d<a.length;){let u=(0,M.writeSync)(l,a,d,a.length-d);if(u===0)throw new Error(`writeSync stalled at ${d}/${a.length} bytes`);d+=u}if((0,M.fsyncSync)(l),(0,M.closeSync)(l),l=void 0,Li(i,r),!Tn){let u;try{u=(0,M.openSync)(s,"r"),(0,M.fsyncSync)(u)}catch(m){let p=m instanceof Error?m:new Error(String(m));ve(`memindex: directory fsync failed for ${s}: ${p.message}
`)}finally{if(u!==void 0)try{(0,M.closeSync)(u)}catch{}}}}catch(d){if(l!==void 0)try{(0,M.closeSync)(l)}catch{}try{(0,M.unlinkSync)(i)}catch{}throw d}}var M,Sn,G,Tn,Ci,hn,ie=S(()=>{"use strict";M=require("fs"),Sn=require("crypto"),G=require("path");nr();Tn=process.platform==="win32",Ci=new Set(["EPERM","EBUSY","EACCES"]),hn=[10,20,40,80,160,320]});function or(n){return n.startsWith(St)||Tt.some(e=>n.startsWith(e))}function xi(n=process.env){for(let e of Tt)for(let t of Object.keys(n)){if(!t.startsWith(e))continue;let r=St+t.slice(e.length);n[r]===void 0&&(n[r]=n[t])}}function je(n){let e=null;for(let t of Tt)for(let r of Object.keys(n)){if(!r.startsWith(t))continue;let s=St+r.slice(t.length);(e??n)[s]===void 0&&(e??={...n},e[s]=n[r])}return e??n}var St,Pi,Tt,We=S(()=>{"use strict";St="MEMINDEX_",Pi="AGENT_MEM_",Tt=[Pi];xi()});function bn(n){let e=n.env;return Ui(e)&&Object.keys(e).some(or)?"nested":"flat"}function Ne(n){return bn(n)==="nested"?n.env:n}function Rn(n){return bn(n)!=="nested"?n:Object.fromEntries(Object.entries(n).filter(([e])=>!or(e)))}var Ui,Ge=S(()=>{"use strict";ie();We();Ui=n=>n!==null&&typeof n=="object"&&!Array.isArray(n)});function Ce(n=process.env,e=(0,On.homedir)()){if(n.MEMINDEX_DATA_DIR)return oe(n.MEMINDEX_DATA_DIR,process.platform,e);let t=(0,ir.join)(e,".memindex"),r=(0,ir.join)(t,"settings.json");try{if((0,In.existsSync)(r)){let s=me(r);if(s===null||typeof s!="object"||Array.isArray(s))return t;let o=je(Ne(s));if(typeof o.MEMINDEX_DATA_DIR=="string"&&o.MEMINDEX_DATA_DIR)return oe(o.MEMINDEX_DATA_DIR,process.platform,e)}}catch{}return t}var In,On,ir,ar=S(()=>{"use strict";In=require("fs"),On=require("os"),ir=require("path");ie();We();De();Ge()});function Fi(){return typeof __CM_DIRNAME__<"u"?__CM_DIRNAME__:(0,x.dirname)((0,yn.fileURLToPath)(__IMPORT_META_URL__))}function Xi(n){let e=process.env.MEMINDEX_TEST_FORBIDDEN_DATA_DIR;if(e&&n===e)throw new Error(`A test resolved the real data folder ${n}. Point MEMINDEX_DATA_DIR at a temporary directory (and pass env: process.env to any child process the test starts).`);return n}function qe(){return Xi(Ce())}function Rt(n){if((0,Nt.mkdirSync)(n,{recursive:!0,mode:448}),process.platform!=="win32")try{(0,Nt.chmodSync)(n,448)}catch{}}var x,An,Nt,yn,sl,F,Hi,$i,ol,Bi,fe,Le,bt,Dn,Ye,ee,z=S(()=>{"use strict";x=require("path"),An=require("os"),Nt=require("fs"),yn=require("url");De();ar();De();sl=Fi();F=qe(),Hi=(0,x.join)((0,An.homedir)(),".claude"),$i=process.env.CLAUDE_CONFIG_DIR||Hi,ol=(0,x.join)($i,"plugins","marketplaces","memindex"),Bi=(0,x.join)(F,"logs"),fe=(0,x.join)(F,"settings.json"),Le="memindex.db",bt=(0,x.join)(F,Le),Dn=(0,x.join)(F,"observer-sessions"),Ye=(0,x.basename)(Dn);ee={dataDir:()=>F,workerPid:()=>(0,x.join)(F,"worker.pid"),workerHeartbeat:()=>(0,x.join)(F,"worker-heartbeat.json"),serverPid:()=>(0,x.join)(F,".server-beta.pid"),serverPort:()=>(0,x.join)(F,".server-beta.port"),serverRuntime:()=>(0,x.join)(F,".server-beta.runtime.json"),settings:()=>(0,x.join)(F,"settings.json"),database:()=>(0,x.join)(F,Le),chroma:()=>(0,x.join)(F,"chroma"),combinedCerts:()=>(0,x.join)(F,"combined_certs.pem"),transcriptsConfig:()=>(0,x.join)(F,"transcript-watch.json"),transcriptsState:()=>(0,x.join)(F,"transcript-watch-state.json"),corpora:()=>(0,x.join)(F,"corpora"),supervisorRegistry:()=>(0,x.join)(F,"supervisor.json"),envFile:()=>(0,x.join)(F,".env"),logsDir:()=>Bi}});function ji(n=process.platform){return n==="win32"?8e3:5e3}function vn(n=process.platform){return It.SESSION_INIT_HOOK_CAP-ji(n)}function Cn(n){return process.platform==="win32"?Math.round(n*It.WINDOWS_MULTIPLIER):n}var It,Ln=S(()=>{"use strict";It={HEALTH_CHECK:3e3,API_REQUEST:3e4,SESSION_INIT_HOOK_CAP:15e3,SESSION_INIT_REQUEST:1e4,SESSION_INIT_REQUEST_MAX:14e3,HOOK_READINESS_WAIT:1e4,POST_SPAWN_WAIT:15e3,READINESS_WAIT:3e4,PORT_IN_USE_WAIT:3e3,WINDOWS_MULTIPLIER:1.5}});function Mn(n){try{return new URL(n).hostname.toLowerCase()==="openrouter.ai"}catch{return!1}}var wn=S(()=>{"use strict";w()});function Ke(n){let e=(0,Y.resolve)(n),t=[],r=e;for(;;)try{return(0,Y.join)(kn.realpathSync.native(r),...t.reverse())}catch{let s=(0,Y.dirname)(r);if(s===r)return e;t.push((0,Y.basename)(r)),r=s}}function Yi(n,e){let t=Ke(e);return n===t||n.startsWith(t.endsWith(Y.sep)?t:t+Y.sep)}function Ki(n,e=(0,te.homedir)()){let t=Ke(n),r=Ke(e);return(process.platform==="win32"?[(0,te.tmpdir)()]:[(0,te.tmpdir)(),...qi]).some(o=>Ke(o)!==r&&Yi(t,o))}function ge(n=process.env,e=(0,te.homedir)()){return n.MEMINDEX_TEST_FORBIDDEN_DATA_DIR?!0:Ki(Ce(n,e),e)}function Un(n){return(0,cr.createHash)("sha256").update(Y.win32.resolve(n).toLowerCase()).digest().readUInt32BE(0)%Vi}function zi(n=process.platform,e=(0,te.homedir)(),t=process.env){return n==="win32"?Zi(t,e)?.port??Ot(e):38700+(process.getuid?.()??77)%100}function lr(n=process.platform,e=(0,te.homedir)()){return n==="win32"?xn+Ji+Un(e):38877+(process.getuid?.()??77)%100}function Qi(n){let e=(0,cr.createHash)("sha256").update(Ke(n)).digest();return Wi+e.readUInt32BE(0)%Gi}function Ot(n=(0,te.homedir)()){return xn+Un(n)}function Zi(n=process.env,e=(0,te.homedir)()){if(ge(n,e))return null;try{let t=me((0,Y.join)(Ce(n,e),"state","worker-port.json"));return t&&Number.isInteger(t.port)&&t.port>=49e3&&t.port<=65535&&t.defaultPort===Ot(e)?t:null}catch{return null}}function At(n=process.env,e=(0,te.homedir)(),t=process.platform){return ge(n,e)?Qi(Ce(n,e)):zi(t,e,n)}var cr,kn,te,Y,Wi,Gi,qi,Pn,xn,Vi,Ji,dr=S(()=>{"use strict";cr=require("crypto"),kn=require("fs"),te=require("os"),Y=require("path");ar();ie();Ge();We();Wi=4e4,Gi=9e3,qi=["/tmp","/private/tmp","/var/folders","/private/var/folders"],Pn="60";xn=39e3,Vi=500,Ji=500});function Fn(n){return typeof n=="boolean"?String(n):n}function na(n){let e=process.env.MEMINDEX_ENV_FILE??(0,re.join)((0,re.dirname)(n),".env");try{return(0,ue.existsSync)(e)?!!(0,Bn.parseEnv)(Be((0,ue.readFileSync)(e,"utf-8"))).ANTHROPIC_BASE_URL:!1}catch{return!0}}function sa(n,e){let t=n.MEMINDEX_MODEL;if(typeof t!="string")return null;let r=t.trim(),s=ta.has(r)?"haiku":ra.has(r)?"sonnet":null;return s===null?null:(typeof n.MEMINDEX_CLAUDE_AUTH_METHOD=="string"?n.MEMINDEX_CLAUDE_AUTH_METHOD.trim():"")!=="gateway"&&!process.env.ANTHROPIC_BASE_URL&&!na(e)?s:null}function oa(n){let e=n.MEMINDEX_OPENROUTER_MODEL;if(typeof e!="string"||!ea.has(e.trim()))return!1;let t=typeof n.MEMINDEX_OPENROUTER_BASE_URL=="string"?n.MEMINDEX_OPENROUTER_BASE_URL.trim():"";return t===""||Mn(t)}function jn(n,e){return(0,re.join)((0,re.dirname)(n),`.${(0,re.basename)(n)}.${e.markerTag}`)}function ur(n,e){try{(0,ue.writeFileSync)(jn(n,e),new Date().toISOString(),{encoding:"utf-8",mode:384})}catch{}}var Bn,ue,re,Ve,ea,ta,ra,Xn,Hn,$n,Q,be=S(()=>{"use strict";Bn=require("util"),ue=require("fs"),re=require("path"),Ve=require("os");Ln();ie();wn();We();De();Ge();dr();ea=new Set(["xiaomi/mimo-v2-flash:free"]);ta=new Set(["claude-haiku-4-5-20251001","claude-haiku-4-5"]),ra=new Set(["claude-sonnet-4-5","claude-sonnet-4-6"]);Xn=18e4,Hn=[{key:"MEMINDEX_OBSERVER_MAX_CONVERSATION_CHARS",legacy:"400000",markerTag:"observer-conversation-budget-migrated-v1"},{key:"MEMINDEX_REDACT_ENABLED",legacy:"false",markerTag:"redaction-default-migrated-v1"},{key:"MEMINDEX_LLM_TIMEOUT_MS",legacy:"30000",markerTag:"llm-timeout-migrated-v1"},{key:"MEMINDEX_FIELD_OPTIMIZE_TIMEOUT_MS",legacy:"30000",markerTag:"field-optimize-timeout-migrated-v1"}];$n=new Set,Q=class{static DEFAULTS={MEMINDEX_MEMORY_SEARCH_HOOK_ENABLED:"true",MEMINDEX_MEMORY_INSTRUCTIONS_ENABLED:"true",MEMINDEX_MEMORY_WATCH_ROOTS:"",MEMINDEX_MODEL:"haiku",MEMINDEX_CONTEXT_OBSERVATIONS:"50",MEMINDEX_SESSION_START_INCLUDE_ALL_SOURCES:"false",MEMINDEX_CONTEXT_PROJECTS:"current",MEMINDEX_WORKER_PORT:String(At()),MEMINDEX_WORKER_HOST:"127.0.0.1",MEMINDEX_QUEUE_ENGINE:"sqlite",MEMINDEX_REDIS_URL:"",MEMINDEX_REDIS_HOST:"127.0.0.1",MEMINDEX_REDIS_PORT:"6379",MEMINDEX_REDIS_MODE:"external",MEMINDEX_QUEUE_REDIS_PREFIX:`memindex_${process.env.MEMINDEX_WORKER_PORT??(process.platform==="win32"&&!ge()?Ot():38700+(process.getuid?.()??77)%100)}`,MEMINDEX_WORKER_HEARTBEAT_STALE_MS:"120000",MEMINDEX_ALLOWED_ORIGINS:"",MEMINDEX_PUBLIC_URL:"",MEMINDEX_API_TIMEOUT_MS:String(Cn(It.API_REQUEST)),MEMINDEX_SESSION_INIT_TIMEOUT_MS:String(vn()),MEMINDEX_IDLE_EXIT_SEC:ge()?Pn:"0",MEMINDEX_SKIP_TOOLS:"ListMcpResourcesTool,SlashCommand,Skill,TodoWrite,AskUserQuestion",MEMINDEX_SKIP_BASH_PATTERNS:"",MEMINDEX_SKIP_SUBAGENT_OBSERVATIONS:"false",MEMINDEX_SKIP_AGENT_TYPES:"",MEMINDEX_CAPTURE_ADVISOR_CALLS:"false",MEMINDEX_PROVIDER:"claude",MEMINDEX_PROVIDER_BY_SOURCE:"",MEMINDEX_OBSERVER_ENABLED:"true",MEMINDEX_DISABLE_SUMMARY:"false",MEMINDEX_CODEX_MODEL:"",MEMINDEX_CODEX_PATH:"codex",MEMINDEX_CODEX_REASONING_EFFORT:"low",MEMINDEX_CODEX_MAX_CONCURRENT_AGENTS:"2",MEMINDEX_CODEX_OBSERVATION_BATCH_SIZE:"8",MEMINDEX_CODEX_OBSERVATION_BATCH_MAX_CHARS:"32000",MEMINDEX_CLAUDE_AUTH_METHOD:"subscription",MEMINDEX_GEMINI_API_KEY:"",MEMINDEX_GEMINI_API_KEYS:"",MEMINDEX_GEMINI_MODEL:"gemini-flash-latest",MEMINDEX_GEMINI_RATE_LIMITING_ENABLED:"true",MEMINDEX_OPENROUTER_API_KEY:"",MEMINDEX_OPENROUTER_API_KEYS:"",MEMINDEX_OPENROUTER_MODEL:"cohere/north-mini-code:free",MEMINDEX_OPENROUTER_BASE_URL:"",MEMINDEX_OPENROUTER_TEMPERATURE:"",MEMINDEX_OPENROUTER_SITE_URL:"",MEMINDEX_OPENROUTER_APP_NAME:"memindex",MEMINDEX_OPENROUTER_EXTRA_BODY:"",MEMINDEX_OPENROUTER_REASONING_EFFORT:"",MEMINDEX_OPENAI_COMPAT_PRESET:"",MEMINDEX_OPENAI_COMPAT_API_KEY:"",MEMINDEX_OPENAI_COMPAT_API_KEYS:"",MEMINDEX_OPENAI_COMPAT_BASE_URL:"",MEMINDEX_OPENAI_COMPAT_MODEL:"",MEMINDEX_QUOTA_FALLBACK_PROVIDER:"claude",MEMINDEX_QUOTA_FALLBACK_MODEL:"",MEMINDEX_QUOTA_ALLOW_EXTRA_USAGE:"false",MEMINDEX_QUOTA_THRESHOLD_FIVE_HOUR:"0.95",MEMINDEX_QUOTA_THRESHOLD_SEVEN_DAY:"0.93",MEMINDEX_QUOTA_THRESHOLD_SEVEN_DAY_OPUS:"0.93",MEMINDEX_QUOTA_THRESHOLD_SEVEN_DAY_SONNET:"0.92",MEMINDEX_QUOTA_THRESHOLD_OVERAGE:"0.95",MEMINDEX_DATA_DIR:(0,re.join)((0,Ve.homedir)(),".memindex"),MEMINDEX_SNAPSHOT_ENABLED:"true",MEMINDEX_SNAPSHOT_INTERVAL_HOURS:"24",MEMINDEX_SNAPSHOT_KEEP:"3",MEMINDEX_LOG_LEVEL:"INFO",MEMINDEX_LOG_RETENTION_DAYS:"30",MEMINDEX_PYTHON_VERSION:"3.13",CLAUDE_CODE_PATH:"",MEMINDEX_CLAUDE_CONFIG_DIR:"",MEMINDEX_OBSERVER_CLAUDE_CONFIG_DIR:"",MEMINDEX_MODE:"code",MEMINDEX_CONTEXT_SHOW_READ_TOKENS:"false",MEMINDEX_CONTEXT_SHOW_WORK_TOKENS:"false",MEMINDEX_CONTEXT_SHOW_SAVINGS_AMOUNT:"false",MEMINDEX_CONTEXT_SHOW_SAVINGS_PERCENT:"true",MEMINDEX_CONTEXT_OBSERVATION_TYPES:"",MEMINDEX_CONTEXT_OBSERVATION_CONCEPTS:"",MEMINDEX_CONTEXT_FULL_COUNT:"0",MEMINDEX_CONTEXT_FULL_FIELD:"narrative",MEMINDEX_CONTEXT_SESSION_COUNT:"10",MEMINDEX_CONTEXT_SHOW_LAST_SUMMARY:"true",MEMINDEX_CONTEXT_SHOW_LAST_MESSAGE:"false",MEMINDEX_CONTEXT_MAIN_AGENT_ONLY:"true",MEMINDEX_BRANCH_MEMORY_ENABLED:"true",MEMINDEX_BRANCH_ACTIVE_DAYS:"14",MEMINDEX_SEND_BRANCH_TO_HOSTING:"true",MEMINDEX_REINFORCE_ALPHA:"0",MEMINDEX_CONTEXT_SHOW_TERMINAL_OUTPUT:"true",MEMINDEX_WELCOME_HINT_ENABLED:"true",MEMINDEX_WORK_STATE_ENABLED:"true",MEMINDEX_FILE_READ_GATE_ENABLED:"true",MEMINDEX_ENDLESS_MODE_ENABLED:"true",MEMINDEX_PI_TOOL_HINT_ENABLED:"false",MEMINDEX_FOLDER_CLAUDEMD_ENABLED:"false",MEMINDEX_FOLDER_USE_LOCAL_MD:"false",MEMINDEX_TRANSCRIPTS_ENABLED:"true",MEMINDEX_TRANSCRIPTS_CONFIG_PATH:(0,re.join)((0,Ve.homedir)(),".memindex","transcript-watch.json"),MEMINDEX_CODEX_TRANSCRIPT_INGESTION:"false",MEMINDEX_CODEX_SUBAGENT_INGESTION:"false",MEMINDEX_MAX_CONCURRENT_AGENTS:"2",MEMINDEX_SKILLS_DISABLED:"",MEMINDEX_OBSERVER_MAX_CONVERSATION_CHARS:"100000",MEMINDEX_OBSERVER_CONTEXT_WINDOW:"",MEMINDEX_OBSERVER_MAX_OUTPUT_TOKENS:"4096",MEMINDEX_OBSERVE_BARE_PROMPTS:"false",MEMINDEX_HOOK_FAIL_LOUD_THRESHOLD:"3",MEMINDEX_REDACT_ENABLED:"true",MEMINDEX_REDACT_DISABLED_BUILTINS:"",MEMINDEX_REDACT_CUSTOM_PATTERNS:"[]",MEMINDEX_REDACT_LOG_MATCHES:"false",MEMINDEX_EXCLUDED_PROJECTS:"",MEMINDEX_PROJECT_ENVIRONMENTS:"[]",MEMINDEX_FOLDER_MD_EXCLUDE:"[]",MEMINDEX_FOLDER_MD_SKELETON_DENYLIST:"[]",MEMINDEX_SEMANTIC_INJECT:"auto",MEMINDEX_SEMANTIC_INJECT_LIMIT:"5",MEMINDEX_SEMANTIC_INJECT_FORMAT:"narrative",MEMINDEX_TIER_ROUTING_ENABLED:"true",MEMINDEX_TIER_SIMPLE_MODEL:"haiku",MEMINDEX_TIER_SUMMARY_MODEL:"",MEMINDEX_TIER_FAST_MODEL:"haiku",MEMINDEX_TIER_SMART_MODEL:"sonnet",MEMINDEX_CHROMA_ENABLED:"true",MEMINDEX_CHROMA_MODE:"local",MEMINDEX_CHROMA_HOST:"127.0.0.1",MEMINDEX_CHROMA_PORT:"8000",MEMINDEX_CHROMA_SSL:"false",MEMINDEX_CHROMA_API_KEY:"",MEMINDEX_CHROMA_TENANT:"default_tenant",MEMINDEX_CHROMA_DATABASE:"default_database",MEMINDEX_CHROMA_PREWARM_TIMEOUT_MS:"120000",MEMINDEX_CHROMA_MUTATION_TIMEOUT_MS:"600000",MEMINDEX_CHROMA_MAX_PENDING_MUTATIONS:"5000",MEMINDEX_CHROMA_BACKFILL_PAUSE_RATIO:"1",MEMINDEX_CHROMA_PROCESS_NICE:"10",MEMINDEX_CHROMA_EXCLUDE_NEWER:"default",MEMINDEX_CHROMA_MEMORY_LIMIT_MB:"2048",MEMINDEX_CHROMA_EMBEDDING_FUNCTION:"default",MEMINDEX_CHROMA_FACT_MODE:"separate",MEMINDEX_CHROMA_UVX_PATH:"",MEMINDEX_SEARCH_RECENCY_DAYS:"90",MEMINDEX_HOSTING_OFFER:"true",MEMINDEX_CLAUDE_AUTO_MEMORY_DISABLED:"",MEMINDEX_CLOUD_SYNC_TOKEN:"",MEMINDEX_CLOUD_SYNC_USER_ID:"",MEMINDEX_CLOUD_SYNC_HUB_URL:"",MEMINDEX_CLOUD_SYNC_DEVICE_ID:"",MEMINDEX_CLOUD_SYNC_DEVICE_NAME:(0,Ve.hostname)(),MEMINDEX_CLOUD_SYNC_WS:"true",MEMINDEX_CLOUD_SYNC_CONTENT_BATCH_SIZE:"40",MEMINDEX_CLOUD_SYNC_REQUEST_TIMEOUT_MS:"90000",MEMINDEX_LLM_TIMEOUT_MS:String(Xn),MEMINDEX_LLM_STREAM_IDLE_TIMEOUT_MS:"90000",MEMINDEX_FIELD_OPTIMIZE_TIMEOUT_MS:String(Xn),MEMINDEX_FIELD_CONDENSE_MAX_THINKING_TOKENS:"",MEMINDEX_FIELD_CONDENSE_MAX_REPLY_CHARS:"",MEMINDEX_TV_TOKEN:"",MEMINDEX_AUTH_MODE:"api-key",MEMINDEX_RUNTIME:"worker",MEMINDEX_SERVER_URL:`http://127.0.0.1:${process.env.MEMINDEX_SERVER_PORT??String(lr())}`,MEMINDEX_SERVER_API_KEY:"",MEMINDEX_SERVER_PROJECT_ID:"",MEMINDEX_SERVER_BETA_URL:`http://127.0.0.1:${process.env.MEMINDEX_SERVER_PORT??String(lr())}`,MEMINDEX_SERVER_BETA_API_KEY:"",MEMINDEX_SERVER_BETA_PROJECT_ID:"",MEMINDEX_JIRA_BASE_URL:"",MEMINDEX_JIRA_EMAIL:"",MEMINDEX_JIRA_API_TOKEN:"",MEMINDEX_DEDUP_ENABLED:"false",MEMINDEX_DEDUP_COSINE_THRESHOLD:"0.80",MEMINDEX_DEDUP_IDF_VETO_DF:"10",MEMINDEX_DEDUP_MIN_SHARED_TOKENS:"2",MEMINDEX_DEDUP_MIN_PROJECT_DOCS:"10",MEMINDEX_DEDUP_MAX_SCAN:"2000",MEMINDEX_DEDUP_MAX_BACKFILL_ROWS:"50000",MEMINDEX_TOOL_USES_RETENTION_DAYS:"0",MEMINDEX_WORKER_AUTOSTART:"true",MEMINDEX_PROJECT_NAME_SOURCE:"path"};static getAllDefaults(){if(process.platform!=="win32"||ge())return{...this.DEFAULTS};let e=String(At());return{...this.DEFAULTS,MEMINDEX_WORKER_PORT:e}}static get(e){let t=process.platform==="win32"&&e==="MEMINDEX_WORKER_PORT",r=process.env[e]??(t?this.getAllDefaults()[e]:this.DEFAULTS[e]);return e==="MEMINDEX_WORKER_HOST"?this.normalizeWorkerHost(r):e==="MEMINDEX_DATA_DIR"?oe(r):r}static normalizeWorkerHost(e){return e==="localhost"?"127.0.0.1":e}static finalizeSettings(e,t){let r=t?this.applyEnvOverrides(e):e;r.MEMINDEX_WORKER_HOST=this.normalizeWorkerHost(r.MEMINDEX_WORKER_HOST);let s=r.MEMINDEX_DATA_DIR?.trim();return s&&r.MEMINDEX_TRANSCRIPTS_CONFIG_PATH===this.DEFAULTS.MEMINDEX_TRANSCRIPTS_CONFIG_PATH&&(r.MEMINDEX_TRANSCRIPTS_CONFIG_PATH=(0,re.join)(oe(s),"transcript-watch.json")),r}static getInt(e){let t=this.get(e);return parseInt(t,10)}static applyEnvOverrides(e){let t={...e};for(let r of Object.keys(this.DEFAULTS))process.env[r]!==void 0&&(t[r]=process.env[r]);return t}static loadFromFile(e,t=!0,r={}){try{if(!(0,ue.existsSync)(e)){let p=this.getAllDefaults();if(!r.readOnly)try{let _={...p};process.platform==="win32"&&!ge()&&(delete _.MEMINDEX_WORKER_PORT,delete _.MEMINDEX_QUEUE_REDIS_PREFIX),J(e,_,{mode:384});for(let f of Hn)ur(e,f);console.warn("[SETTINGS] Created settings file with defaults:",e)}catch(_){console.warn("[SETTINGS] Failed to create settings file, using in-memory defaults:",e,_ instanceof Error?_.message:String(_))}return this.finalizeSettings(p,t)}let s=(0,ue.readFileSync)(e,"utf-8"),o=sr(s),i=Ne(o),a=i!==o,c=je(i),l=Rn(o),d=a&&Object.keys(l).some(p=>p!=="env");if(a&&!d&&!r.readOnly)try{J(e,c,{mode:384}),console.warn("[SETTINGS] Migrated settings file from nested to flat schema:",e)}catch(p){console.warn("[SETTINGS] Failed to auto-migrate settings file:",e,p instanceof Error?p.message:String(p))}let u=sa(c,e);if(u!==null){let p=String(c.MEMINDEX_MODEL).trim();if(c={...c,MEMINDEX_MODEL:u},!r.readOnly)try{J(e,d?{...l,env:c}:c,{mode:384}),console.warn(`[SETTINGS] Migrated Claude model off the pinned ${p} to ${u}:`,e)}catch(_){console.warn("[SETTINGS] Failed to migrate the pinned Claude model:",e,_ instanceof Error?_.message:String(_))}}if(oa(c)){let p=String(c.MEMINDEX_OPENROUTER_MODEL).trim();if(c={...c,MEMINDEX_OPENROUTER_MODEL:this.DEFAULTS.MEMINDEX_OPENROUTER_MODEL},!r.readOnly)try{J(e,d?{...l,env:c}:c,{mode:384}),console.warn(`[SETTINGS] Migrated OpenRouter model off the retired default ${p} to ${this.DEFAULTS.MEMINDEX_OPENROUTER_MODEL}:`,e)}catch(_){console.warn("[SETTINGS] Failed to migrate the retired OpenRouter model:",e,_ instanceof Error?_.message:String(_))}}for(let p of Hn)if(!(0,ue.existsSync)(jn(e,p))){if(Fn(c[p.key])!==p.legacy){r.readOnly||ur(e,p);continue}if(c={...c,[p.key]:this.DEFAULTS[p.key]},!r.readOnly)try{J(e,d?{...l,env:c}:c,{mode:384}),ur(e,p);let _=p.key.endsWith("_MS")?"ms":"";console.warn(`[SETTINGS] Migrated ${p.key} off the old ${p.legacy}${_} default to ${this.DEFAULTS[p.key]}${_}:`,e)}catch(_){let f=`${p.key}\0${e}`;$n.has(f)||($n.add(f),console.warn(`[SETTINGS] Failed to migrate ${p.key}; using the new default in memory (reported once per process):`,e,_ instanceof Error?_.message:String(_)))}}let m=this.getAllDefaults();for(let p of Object.keys(this.DEFAULTS))c[p]!==void 0&&(m[p]=Fn(c[p]));return this.finalizeSettings(m,t)}catch(s){console.warn("[SETTINGS] Failed to load settings, using defaults:",e,s instanceof Error?s.message:String(s));let o=this.getAllDefaults();return this.finalizeSettings(o,t)}}}});function _r(n){return new RegExp(`${n}${Re}`,"gi")}function pr(n){let e=String.raw`(?:(?<=\\[nrt])|\b)`,t=n.regex.source.replace(/(^|\||\(\?:|\(\?<=)\\b/g,`$1${e}`);return{...n,regex:new RegExp(t,n.regex.flags)}}function Je(n){return`(?<=${n}${Qe}${Me}[=:]${Me}${Qe})`}function Yn(n,e){Gn.has(n)||(Gn.add(n),e())}function ua(n,e,t){let r=Wn.get(e);if(r!==void 0)return r;let s=null;try{s=new RegExp(e,"g")}catch(o){Yn(`invalid\0${e}`,()=>t.warn("REDACT",`custom pattern skipped: invalid regex ("${n}"), so nothing is being redacted for it`,{name:n},o instanceof Error?o:new Error(String(o))))}return Wn.set(e,s),s}function _a(n,e){let t=0;e.lastIndex=0;for(let r of n.matchAll(e))t=r.index+r[0].length;return t}function Kn(n,e,t=ia,r=we){if(!e.enabled||n.length===0)return{redacted:n,counts:{},oversize:!1};if(n.length>mr)return t.warn("REDACT","field exceeds the 1M-char redaction cap; replaced by an oversize marker",void 0,{inputLength:n.length}),{redacted:qn,counts:{oversize:1},oversize:!0};let s=new Set(e.disabledBuiltinPatterns??[]),o={},i=n;if(!s.has("cookie")&&/cookie/i.test(n)){let l=!1;try{JSON.parse(n),l=!0}catch{}if(l){let d="<redacted type='cookie'/>",u=we.find(f=>f.name==="cookie").regex,m=()=>(o.cookie=(o.cookie??0)+1,d),p=[],_=!1;i=n.replace(/"(?:\\.|[^"\\])*"|[{}\[\],]/g,(f,O)=>{if(f==="{"||f==="[")return p.push(f==="["&&(_||p.at(-1)===!0)),_=!1,f;if((f==="}"||f==="]")&&p.pop(),f===","||f==="}"||f==="]")return _=!1,f;let I=JSON.parse(f);if(/^\s*:/.test(n.slice(O+f.length)))return _=/^(?:set-)?cookie$/i.test(I),f;let N=_||p.at(-1)===!0;if(_=!1,N&&I.length>=4)return I===d?f:'"'+m()+'"';u.lastIndex=0;let v=[...I.matchAll(u)];if(v.length===0)return f;let h=[];for(let T=1;T<f.length-1;)h.push(T),T+=f[T]==="\\"?f[T+1]==="u"?6:2:1;h.push(f.length-1);let g=f;for(let T of v.reverse()){let A=h[T.index],R=h[T.index+T[0].length];g=g.slice(0,A)+m()+g.slice(R)}return g})}}let a=[];for(let l of e.customPatterns??[]){if(!l.name||l.name.length===0){Yn(`nameless\0${l.regex}`,()=>t.warn("REDACT","custom pattern skipped: missing name, so nothing is being redacted for it",void 0,{pattern:l}));continue}let d=ua(l.name,l.regex,t);d&&a.push({name:l.name,regex:d})}let c=[...a,...r];for(let l of c){if(s.has(l.name))continue;let d=l.endMarker?_a(i,l.endMarker):i.length;d!==0&&(l.regex.lastIndex=0,i=i.slice(0,d).replace(l.regex,u=>l.name==="generic_token"&&/^\$[A-Za-z_][A-Za-z0-9_]*$/.test(u)?u:(o[l.name]=(o[l.name]??0)+1,`<redacted type='${l.name}'/>`))+i.slice(d))}return e.logMatches&&Object.keys(o).length>0&&t.debug("REDACT","patterns matched",void 0,{counts:o}),{redacted:i,counts:o,oversize:!1}}var ia,ze,Re,Me,Qe,yt,Dt,Er,aa,ca,la,da,we,mr,qn,Wn,Gn,Il,Ol,fr=S(()=>{"use strict";ia={warn(){},debug(){}},ze=String.raw`[A-Za-z0-9_.\-+/=~@#$%^*!?]`,Re=`(?=${ze}{8})${ze}*[A-Za-z]${ze}*`;Me=String.raw`\s{0,8}`,Qe=String.raw`\\{0,3}["']?`;yt=String.raw`(?:token|secret|api_key)`,Dt=String.raw`\\{0,3}["']`,Er=String.raw`(?<!\\)"`,aa=String.raw`(?:^|[\s?&]|\\[nrt]|${Er})`,ca=String.raw`(?:^|\n|\\n|${Er})[ \t]{0,8}(?:-[ \t]{1,8})?`,la=String.raw`(?:${Dt})?[ \t]{0,8}(?:$|\r?\n|\\{1,3}[rn]|#|${Er})`,da=new RegExp([`${Je(String.raw`\b\w*_${yt}`)}${Re}`,`(?<=${Dt}${yt}${Dt}${Me}:${Me}${Dt})${Re}`,`(?<=${aa}${yt}=${Qe})${Re}(?!\\(|${ze})`,String.raw`(?<=--(?:token|secret|api[-_]key)(?:=|[ \t]{1,8})${Qe})${Re}`,`(?<=${ca}${yt}:[ \\t]{1,8}${Qe})${Re}(?=${la})`].join("|"),"gi"),we=[{name:"url_password",regex:/(?<=\b[a-z][a-z0-9+.-]*:\/\/[^\s:\/@'\"<>]*:)(?!(?:\$\{?[A-Za-z_][A-Za-z0-9_]*\}?|<[^\s<>@]+>)@)[^\s\/@'\"<>]+(?=@)/gi},{name:"cookie",regex:/(?<=(?:^|[\r\n])[ \t]*(?:[<>][ \t]*)?(?:set-)?cookie[ \t]*:[ \t]*)(?![ \t])[^\r\n<]{4,}|(?<='(?:set-)?cookie[ \t]*:[ \t]*)(?![ \t])[^'\r\n<]{4,}|(?<="(?:set-)?cookie[ \t]*:[ \t]*)(?![ \t])(?:\\.|[^"\\\r\n<]){4,}|(?<=\b(?:set-)?cookie\\{0,2}["']?\s*:\s*\\{0,2}["']?)(?![ \t])[^\\\r\n"'`<]{4,}/gi},{name:"aws_access_key",regex:/AKIA[0-9A-Z]{16}/g},{name:"aws_secret_key",regex:new RegExp(`${Je(String.raw`(?:aws_secret_access_key|\bSecretAccessKey)`)}[A-Za-z0-9/+=]{40}`,"gi")},{name:"github_pat",regex:/\bgh[oprsu]_[A-Za-z0-9]{36}\b|\bgithub_pat_[A-Za-z0-9_]{82}\b/g},{name:"openai_key",regex:/\bsk-(?!ant-)[A-Za-z0-9_-]{20,}(?!\w)/g},{name:"anthropic_key",regex:/\bsk-ant-[A-Za-z0-9_-]{20,}(?!\w)/g},{name:"slack_token",regex:/\b(?:xox[abeprs]|xapp)-[A-Za-z0-9-]{10,}(?!\w)/g},{name:"jwt",regex:/\beyJ[A-Za-z0-9_-]+\.eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+(?!\w)/g},{name:"private_key_pem",regex:/-----BEGIN (?:RSA |DSA |EC |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY(?: BLOCK)?-----[\s\S]*?-----END (?:RSA |DSA |EC |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY(?: BLOCK)?-----/g,endMarker:/-----END (?:RSA |DSA |EC |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY(?: BLOCK)?-----/g},{name:"stripe_key",regex:/\b(?:sk|pk|rk)_(?:live|test)_[A-Za-z0-9]{24,}\b/g},{name:"google_api_key",regex:/\bAIza[0-9A-Za-z_-]{35}(?!\w)/g},{name:"google_oauth_secret",regex:/\bGOCSPX-[A-Za-z0-9_-]{28}(?![\w-])/g},{name:"google_oauth_token",regex:/\bya29\.(?:c\.)?[0-9A-Za-z_-]{20,}(?![\w-])/g},{name:"databricks_token",regex:/\bdapi[a-f0-9]{32}(?:-\d)?(?!\w)/g},{name:"vault_token",regex:/\b(?:hvs\.[\w-]{24,}|hvb\.[\w-]{138,})(?![\w-])/g},{name:"supabase_token",regex:/\bsbp_[a-f0-9]{40}(?!\w)/g},{name:"sentry_token",regex:/\b(?:sntryu_[a-f0-9]{64}(?!\w)|sntrys_[A-Za-z0-9+/]{20,}={0,2}_[A-Za-z0-9+/]{43}(?![\w+/]))/g},{name:"linear_key",regex:/\blin_api_[A-Za-z0-9]{40}(?!\w)/g},{name:"notion_token",regex:/\b(?:ntn_[A-Za-z0-9]{46}|secret_[A-Za-z0-9]{43})(?!\w)/g},{name:"runcrate_key",regex:/\brc_live_[A-Za-z0-9_-]{24,}(?!\w)/g},{name:"nvidia_key",regex:/\bnvapi-[A-Za-z0-9_-]{32,}(?![\w-])/g},{name:"perplexity_key",regex:/\bpplx-[A-Za-z0-9]{32,}(?!\w)/g},{name:"gitlab_token",regex:/\bgl(?:pat|ptt|rt|dt|cbt|ft|imt|agent|oas|soat)-[A-Za-z0-9_-]{20,}(?![\w-])/g},{name:"huggingface_token",regex:/\bhf_[A-Za-z0-9]{34,}(?!\w)/g},{name:"npm_token",regex:/\bnpm_[A-Za-z0-9]{36}(?!\w)/g},{name:"groq_key",regex:/\bgsk_[A-Za-z0-9]{40,}(?!\w)/g},{name:"xai_key",regex:/\bxai-[A-Za-z0-9]{40,}(?![\w-])/g},{name:"atlassian_token",regex:/\bATATT3[A-Za-z0-9_=-]{186}(?![\w=-])/g},{name:"heroku_token",regex:/\bHRKU-AA[A-Za-z0-9_-]{58}(?![\w-])/g},{name:"grafana_token",regex:/\b(?:glsa_[A-Za-z0-9]{32}_[A-Fa-f0-9]{8}(?!\w)|glc_[A-Za-z0-9+/]{32,400}={0,2}(?![\w+/=]))/g},{name:"postman_token",regex:/\bPMAK-[a-f0-9]{24}-[a-f0-9]{34}(?!\w)/g},{name:"pulumi_token",regex:/\bpul-[a-f0-9]{40}(?!\w)/g},{name:"doppler_token",regex:/\bdp\.(?:pt|st|ct)\.[A-Za-z0-9_-]{43,}(?![\w-])/g},{name:"slack_webhook",regex:/https:\/\/hooks\.slack\.com\/(?:services|workflows|triggers)\/[A-Za-z0-9\/_-]{20,}/g},{name:"discord_webhook",regex:/https:\/\/(?:ptb\.|canary\.)?discord(?:app)?\.com\/api\/(?:v\d+\/)?webhooks\/\d{15,}\/[A-Za-z0-9_-]{40,}/g},{name:"stripe_webhook_secret",regex:/\bwhsec_[A-Za-z0-9]{24,}(?!\w)/g},{name:"pypi_token",regex:/\bpypi-AgEIcHlwaS5vcmc[A-Za-z0-9_-]{50,}(?![\w-])/g},{name:"sendgrid_key",regex:/\bSG\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}(?![\w-])/g},{name:"digitalocean_token",regex:/\bdo[opr]_v1_[a-f0-9]{64}(?!\w)/g},{name:"shopify_token",regex:/\bshp(?:at|ca|pa|ss)_[a-fA-F0-9]{32}(?!\w)/g},{name:"docker_hub_token",regex:/\bdckr_pat_[A-Za-z0-9_-]{20,}(?![\w-])/g},{name:"aws_temp_access_key",regex:/\bASIA[0-9A-Z]{16}\b/g},{name:"aws_session_token",regex:new RegExp(`${Je(String.raw`\b(?:aws_(?:session|security)_token|SessionToken)`)}[A-Za-z0-9/+=]{100,}`,"gi")},{name:"memindex_key",regex:new RegExp("\\bmi_[A-Za-z0-9_-]{32,}","g")},{name:"generic_password",regex:_r(Je(String.raw`\b(?:\w*_?(?:password|passwd)|\w+_pwd)`))},{name:"generic_token",regex:da},{name:"bearer_token",regex:_r(String.raw`(?<=\bAuthorization\s*:\s*Bearer\s*)`)},{name:"basic_auth",regex:new RegExp(String.raw`(?<=\bAuthorization\s*:\s*Basic\s+)[A-Za-z0-9+/_-]{8,}={0,2}`,"gi")},{name:"cli_flag_secret",regex:new RegExp(String.raw`(?<=(?:^|\s)--(?:auth[-_]?token|access[-_]?token|api[-_]?key|client[-_]?secret|token|password|passwd|secret)(?:=|\s+)["']?)[^\s"'<>$%]{8,}`,"gi")},{name:"bare_secret",regex:_r(Je(String.raw`\b(?:api-key|apikey)`))}].map(pr),mr=1024*1024,qn="<redacted type='oversize'/>",Wn=new Map,Gn=new Set;Il=new RegExp(`^(${Me}Bearer${Me})${Re}`,"i"),Ol=new RegExp(`^${ze}{8,}$`)});function et(n,e){return Kn(n,e,E,Qn)}function Ea(n){let e=n;if(typeof n=="string"){if(n.trim()==="")return[];try{e=JSON.parse(n)}catch(t){return E.warn("REDACT","failed to parse MEMINDEX_REDACT_CUSTOM_PATTERNS as JSON",void 0,t instanceof Error?t:new Error(String(t))),[]}}return Array.isArray(e)?e.filter(t=>t&&typeof t.name=="string"&&typeof t.regex=="string"):(E.warn("REDACT","MEMINDEX_REDACT_CUSTOM_PATTERNS is not a JSON array, ignoring"),[])}function Zn(n){return{enabled:(n.MEMINDEX_REDACT_ENABLED??Q.get("MEMINDEX_REDACT_ENABLED"))==="true",disabledBuiltinPatterns:(n.MEMINDEX_REDACT_DISABLED_BUILTINS??"").split(",").map(e=>e.trim()).filter(Boolean),customPatterns:Ea(n.MEMINDEX_REDACT_CUSTOM_PATTERNS??"[]"),logMatches:n.MEMINDEX_REDACT_LOG_MATCHES==="true"}}function fa(n){if(!(0,tt.existsSync)(n))return null;try{return(0,tt.readFileSync)(n,"utf-8")}catch{return""}}function ga(n){if(n===null)return!1;try{let e=JSON.parse(Be(n));return e===null||typeof e!="object"||Array.isArray(e)}catch{return!0}}function ha(n,e){return process.env.MEMINDEX_REDACT_ENABLED==="false"?e:(zn||(zn=!0,E.warn("REDACT","settings.json could not be read; secret redaction stays on until it is repaired",{settingsPath:n,using:vt?.enabled?"the last configuration that loaded":"the built-in patterns"})),vt?.enabled?vt:es)}function Ct(n=fe){let e=Date.now();if(Ze&&e-Jn<ma)return Ze;let t=ke;ke=!0;try{let r=Q.loadFromFile(n),s=Zn(r),o=fa(n);return ga(o)?Ze=ha(n,s):(Ze=s,vt=s),Jn=e,Ze}finally{ke=t}}function gr(n){let e=et(n,es).redacted;if(ke)return e;ke=!0;try{let t=(0,tt.existsSync)(fe)?Ct():Zn(process.env);return et(e,{...t,logMatches:!1}).redacted}finally{ke=!1}}var tt,pa,Vn,Qn,Ze,Jn,ma,vt,zn,ke,es,Lt=S(()=>{"use strict";tt=require("fs");w();be();z();ie();fr();fr();pa=pr({name:"memindex_worker_secret",regex:/(?<=\bworker-secret=|\bX-Memindex-Secret\s*:\s*)[a-f0-9]{64}(?![a-f0-9])/gi}),Vn=we.findIndex(n=>n.name==="memindex_key"),Qn=[...we.slice(0,Vn),pa,...we.slice(Vn)];Ze=null,Jn=0,ma=5e3,vt=null,zn=!1,ke=!1,es={enabled:!0,disabledBuiltinPatterns:[],customPatterns:[],logMatches:!1}});function _e(n){return n.replace(/\r/g,"\\r").replace(/\n/g,"\\n")}function Sa(n){return"  "+n.replace(/\r/g,"\\r").replace(/\n(?![ \t]+at )/g,"\\n")}var $,ts,Sr,hr,Tr,E,w=S(()=>{"use strict";$=require("fs"),ts=require("path");z();nr();ie();Ge();Lt();Sr=(o=>(o[o.DEBUG=0]="DEBUG",o[o.INFO=1]="INFO",o[o.WARN=2]="WARN",o[o.ERROR=3]="ERROR",o[o.SILENT=4]="SILENT",o))(Sr||{}),hr=null;Tr=class{level=null;useColor;logFilePath=null;logFileInitialized=!1;logFileDate=null;logFd=null;constructor(){this.useColor=process.stdout.isTTY??!1}ensureLogFileInitialized(){let e=new Date().toISOString().split("T")[0];if(this.logFileInitialized&&this.logFileDate===e)return;let t=this.logFileDate!==e;this.closeLogFd(),this.logFileInitialized=!1,this.logFileDate=e;try{let r=ee.logsDir();(0,$.mkdirSync)(ee.dataDir(),{recursive:!0,mode:448}),(0,$.chmodSync)(ee.dataDir(),448),(0,$.mkdirSync)(r,{recursive:!0,mode:448}),(0,$.chmodSync)(r,448),this.logFilePath=(0,ts.join)(r,`memindex-${e}.log`),this.logFd=(0,$.openSync)(this.logFilePath,"a",384),(0,$.chmodSync)(this.logFilePath,384),this.logFileInitialized=!0}catch(r){t&&console.error("[LOGGER] Failed to initialize log file:",r instanceof Error?r.message:String(r)),this.logFilePath=null}}closeLogFd(){if(this.logFd!==null){try{(0,$.closeSync)(this.logFd)}catch{}this.logFd=null}}appendLine(e,t){if(this.logFd!==null){let r=!1;try{let s=(0,$.fstatSync)(this.logFd),o=(0,$.statSync)(e);r=s.ino===o.ino&&s.dev===o.dev}catch{}r||this.closeLogFd()}this.logFd===null&&(this.logFd=(0,$.openSync)(e,"a",384));try{let r=Buffer.from(t,"utf8");for(;r.length>0;){let s=(0,$.writeSync)(this.logFd,r);if(s<=0)throw new Error("log write accepted 0 bytes");r=r.subarray(s)}}catch(r){throw this.closeLogFd(),r}}getLevel(){if(this.level===null)try{let e=ee.settings();if((0,$.existsSync)(e)){let t=Ne(me(e)),r=(t.MEMINDEX_LOG_LEVEL||t.AGENT_MEM_LOG_LEVEL||"INFO").toString().toUpperCase();this.level=Sr[r]??1}else this.level=1}catch(e){console.error("[LOGGER] Failed to load log level from settings:",e instanceof Error?e.message:String(e)),this.level=1}return this.level}safeStringify(e,t,r=6){let s=new WeakSet,o=(i,a)=>{if(typeof i=="bigint")return`${i}n`;if(i===null||typeof i!="object")return i;let c=i.toJSON,l=typeof c=="function"?c.call(i):i;if(typeof l=="bigint")return`${l}n`;if(l===null||typeof l!="object")return l;if(s.has(l))return"[Circular]";if(a>=r)return Array.isArray(l)?"[Array]":"[Object]";s.add(l);try{if(Array.isArray(l))return l.map(u=>o(u,a+1));let d={};for(let u of Object.keys(l))try{d[u]=o(l[u],a+1)}catch{d[u]="[unreadable]"}return d}finally{s.delete(l)}};try{return JSON.stringify(o(e,0),null,t)??String(e)}catch{return Array.isArray(e)?`[${e.length} items]`:"[unserializable]"}}formatData(e){if(e==null)return"";if(typeof e=="string")return e;if(typeof e=="number"||typeof e=="boolean")return e.toString();if(typeof e=="object"){if(e instanceof Error)return this.getLevel()===0?`${e.message}
${e.stack}`:e.message;if(Array.isArray(e))return`[${e.length} items]`;let t=Object.keys(e);return t.length===0?"{}":t.length<=3?this.safeStringify(e):`{${t.length} keys: ${t.slice(0,3).join(", ")}...}`}return String(e)}formatTool(e,t){if(!t)return e;let r=t;if(typeof t=="string")try{r=JSON.parse(t)}catch{r=t}if(r===null)return e;if(e==="Bash"&&r.command)return`${e}(${r.command})`;if(r.file_path)return`${e}(${r.file_path})`;if(r.notebook_path)return`${e}(${r.notebook_path})`;if(e==="Glob"&&r.pattern)return`${e}(${r.pattern})`;if(e==="Grep"&&r.pattern)return`${e}(${r.pattern})`;if(r.url)return`${e}(${r.url})`;if(r.query)return`${e}(${r.query})`;if(e==="Task"){if(r.subagent_type)return`${e}(${r.subagent_type})`;if(r.description)return`${e}(${r.description})`}return e==="Skill"&&r.skill?`${e}(${r.skill})`:e==="LSP"&&r.operation?`${e}(${r.operation})`:e}formatTimestamp(e){let t=e.getFullYear(),r=String(e.getMonth()+1).padStart(2,"0"),s=String(e.getDate()).padStart(2,"0"),o=String(e.getHours()).padStart(2,"0"),i=String(e.getMinutes()).padStart(2,"0"),a=String(e.getSeconds()).padStart(2,"0"),c=String(e.getMilliseconds()).padStart(3,"0");return`${t}-${r}-${s} ${o}:${i}:${a}.${c}`}log(e,t,r,s,o){if(e<this.getLevel())return;this.ensureLogFileInitialized();let i=this.formatTimestamp(new Date),a=Sr[e].padEnd(5),c=t.padEnd(6),l="";s?.correlationId?l=`[${_e(String(s.correlationId))}] `:s?.sessionId&&(l=`[session-${_e(String(s.sessionId))}] `);let d="";o!=null&&(o instanceof Error?(d=` ${_e(o.message)}`,this.getLevel()===0&&o.stack&&(d+=`
${Sa(o.stack)}`)):this.getLevel()===0&&typeof o=="object"?d=`
`+this.safeStringify(o,2):d=" "+_e(this.formatData(o)));let u="";if(s){let{sessionId:p,memorySessionId:_,correlationId:f,...O}=s;Object.keys(O).length>0&&(u=` {${Object.entries(O).map(([N,v])=>typeof v!="object"||v===null||v instanceof Error||v instanceof Date?`${_e(N)}=${_e(String(v))}`:`${_e(N)}=${_e(Array.isArray(v)?this.safeStringify(v):this.formatData(v))}`).join(", ")}}`)}let m=gr(`[${i}] [${a}] [${c}] ${l}${_e(r)}${u}${d}`);if(this.logFilePath)try{this.appendLine(this.logFilePath,m+`
`)}catch(p){let _=p instanceof Error?p:new Error(String(p));ve(`[LOGGER] Failed to write to log file: ${_.message}
${_.stack??""}
`)}else ve(m+`
`)}debug(e,t,r,s){this.log(0,e,t,r,s)}info(e,t,r,s){this.log(1,e,t,r,s)}warn(e,t,r,s){this.log(2,e,t,r,s)}setErrorSink(e){hr=e}error(e,t,r,s){this.log(3,e,t,r,s),this.routeErrorToSink(t,r,s)}routeErrorToSink(e,t,r){try{if(!hr||!(r instanceof Error))return;hr(r)}catch{}}dataIn(e,t,r,s){this.info(e,`\u2192 ${t}`,r,s)}dataOut(e,t,r,s){this.info(e,`\u2190 ${t}`,r,s)}success(e,t,r,s){this.info(e,`\u2713 ${t}`,r,s)}failure(e,t,r,s){this.error(e,`\u2717 ${t}`,r,s)}},E=new Tr});function Mt(n){return`CASE WHEN ${n} < ${Ta} THEN ${n} * 1000 ELSE ${n} END`}var Ta,rs=S(()=>{"use strict";w();Ta=1e12});function ne(n,e,t="additive",r){for(let s of Na)s({scope:n,reason:e,kind:t,...r?{changes:r}:{}})}var Na,Pe=S(()=>{"use strict";Na=new Set});function br(n,e,t){return(0,Nr.spawn)(n,e??[],{...t,windowsHide:!0})}var Nr,ba,Ra,Kl,Rr=S(()=>{"use strict";Nr=require("node:child_process");ba=new Set([".cmd",".bat"]),Ra=new Set([".exe",".com"]),Kl=new Set([...Ra,...ba])});function rt(n){let e=(0,X.resolve)(n);try{return(0,pe.lstatSync)(e).isSymbolicLink()?(0,X.join)(rt((0,X.dirname)(e)),(0,X.basename)(e)):(0,pe.realpathSync)(e)}catch{let t=(0,X.dirname)(e);return t===e?e:(0,X.join)(rt(t),(0,X.basename)(e))}}function os(n){try{return(0,pe.realpathSync)((0,X.resolve)(n))}catch{return rt(n)}}function Ia(n){let e=[];for(let t of[".memindex",".agent-mem"])try{let r=JSON.parse((0,pe.readFileSync)((0,X.join)(n,t,"settings.json"),"utf8").replace(/^\uFEFF/,""));for(let s of[r,r?.env])if(!(!s||typeof s!="object"))for(let o of is)typeof s[o]=="string"&&s[o]&&e.push(s[o])}catch{}return e}function Oa(){let n=(0,ss.homedir)(),e=[X.sep,n,(0,X.join)(n,".memindex"),(0,X.join)(n,".agent-mem")];try{e.push(ee.dataDir())}catch{}for(let t of is){let r=process.env[t];r&&e.push(r)}return e.push(...Ia(n).map(t=>oe(t))),[...new Set(e.flatMap(t=>[(0,X.resolve)(t),rt(t),os(t)]))]}function Aa(n,e){let t=(0,X.resolve)(n),r=rt(n);if(!ns(r,os(e)))throw new wt(`Refused to remove ${t}: it is not inside ${(0,X.resolve)(e)}.`);for(let s of Oa())for(let o of[t,r])if(o===s||ns(s,o))throw new wt(`Refused to remove ${t}: it is or holds ${s}.`);return t}function Ir(n,e){(0,pe.rmSync)(Aa(n,e),{recursive:!0,force:!0})}var pe,ss,X,wt,is,ns,Or=S(()=>{"use strict";pe=require("fs"),ss=require("os"),X=require("path");De();z();wt=class extends Error{};is=["MEMINDEX_DATA_DIR","AGENT_MEM_DATA_DIR"];ns=(n,e)=>n.startsWith(e.endsWith(X.sep)?e:e+X.sep)});function he(n=process.env){let e={};for(let[t,r]of Object.entries(n))if(r!==void 0){if(Ca.has(t)){e[t]=r;continue}Da.has(t)||ya.some(s=>t.startsWith(s))||(e[t]=r)}return e}var ya,Da,va,Ca,kt=S(()=>{"use strict";ya=["CLAUDECODE_","CLAUDE_CODE_"],Da=new Set(["CLAUDECODE","CLAUDE_CODE_SESSION","CLAUDE_CODE_ENTRYPOINT","MCP_SESSION_ID"]),va=new Set(["NODE_USE_ENV_PROXY","HTTP_PROXY","HTTPS_PROXY","ALL_PROXY","NO_PROXY","http_proxy","https_proxy","all_proxy","no_proxy","npm_config_proxy","npm_config_https_proxy","npm_config_noproxy","NODE_EXTRA_CA_CERTS"]),Ca=new Set(["CLAUDE_CODE_OAUTH_TOKEN","CLAUDE_CODE_GIT_BASH_PATH","CLAUDE_CODE_TMPDIR","CLAUDE_CODE_PATH","CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS","CLAUDE_CODE_USE_BEDROCK","CLAUDE_CODE_USE_VERTEX","CLAUDE_CODE_USE_FOUNDRY","CLAUDE_CODE_SKIP_BEDROCK_AUTH","CLAUDE_CODE_SKIP_VERTEX_AUTH","CLAUDE_CODE_SKIP_FOUNDRY_AUTH","ANTHROPIC_BEDROCK_BASE_URL","AWS_REGION","AWS_PROFILE","AWS_ACCESS_KEY_ID","AWS_SECRET_ACCESS_KEY","AWS_SESSION_TOKEN","ANTHROPIC_VERTEX_PROJECT_ID","CLOUD_ML_REGION","GOOGLE_APPLICATION_CREDENTIALS",...va])});function ls(n){return`${Ar}${n}`}function Dr(n,e,t){if(t.status!==0)return null;if(typeof t.stdout!="string")return E.warn("SYSTEM","captureProcessStartToken: start-token probe returned no stdout",{pid:e,source:n,status:t.status}),null;let r=t.stdout.trim();return r.length>0?r:null}function Ma(n){yr+=1;let e=(0,Pt.spawnSync)("powershell.exe",["-NoProfile","-NonInteractive","-Command",`(Get-CimInstance Win32_Process -Filter "ProcessId=${n}").CreationDate.ToString('yyyyMMddHHmmss.ffffff')`],{encoding:"utf-8",timeout:5e3,windowsHide:!0,env:{...he(process.env),LC_ALL:"C",LANG:"C",TZ:"UTC"}});return Dr("powershell-cim",n,e)}function wa(n,e=!1){if(!e){let r=as.get(n);if(r&&(n===process.pid||Date.now()-r.capturedAtMs<La))return r.token}let t=null;try{t=Ma(n)}catch(r){E.debug("SYSTEM","captureProcessStartToken: powershell CIM lookup failed",{pid:n,error:r instanceof Error?r.message:String(r)}),t=null}return(t!==null||n!==process.pid)&&as.set(n,{token:t,capturedAtMs:Date.now()}),t}function ka(n,e){if(!Number.isInteger(n)||n<=0)return null;if(process.platform==="linux"){yr+=1;try{let t=(0,cs.readFileSync)(`/proc/${n}/stat`,"utf-8"),r=t.lastIndexOf(") ");if(r<0)return null;let o=t.slice(r+2).split(" ")[19];return o&&/^\d+$/.test(o)?o:null}catch(t){return E.debug("SYSTEM","captureProcessStartToken: /proc read failed",{pid:n,error:t instanceof Error?t.message:String(t)}),null}}if(process.platform==="win32")return wa(n,e);yr+=1;try{let t=(0,Pt.spawnSync)("ps",["-p",String(n),"-o","lstart="],{encoding:"utf-8",timeout:2e3,env:{...he(process.env),LC_ALL:"C",LANG:"C",TZ:"UTC"}}),r=Dr("ps-lstart",n,t);return r===null?null:ls(r)}catch(t){return E.debug("SYSTEM","captureProcessStartToken: ps exec failed",{pid:n,error:t instanceof Error?t.message:String(t)}),null}}function Pa(n,e){let t=ka(n,!0);if(t===null||!t.startsWith(Ar)||e.startsWith(Ar))return t;try{let r=(0,Pt.spawnSync)("ps",["-p",String(n),"-o","lstart="],{encoding:"utf-8",timeout:2e3,env:{...he(process.env),LC_ALL:"C",LANG:"C"}});return Dr("ps-lstart",n,r)}catch{return null}}function vr(n,e){if(e===null)return!0;let t=Pa(n,e);return t===null?!0:t===e}var Pt,cs,Ar,La,as,yr,Cr=S(()=>{"use strict";Pt=require("child_process"),cs=require("fs");w();kt();Ar="utc:";La=5e3,as=new Map,yr=0});var ds,us,od,_s=S(()=>{"use strict";ds=require("child_process"),us=require("util");w();Cr();od=(0,us.promisify)(ds.execFile)});function Ua(n){if(!Number.isInteger(n)||n<0||n===0)return!1;try{return process.kill(n,0),!0}catch(e){if(e instanceof Error){let t=e.code;return t==="EPERM"?!0:(E.debug("SYSTEM","PID check failed",{pid:n,code:t}),!1)}return E.warn("SYSTEM","PID check threw non-Error",{pid:n,error:String(e)}),!1}}function Fa(n){if(!n||!Ua(n.pid))return!1;if(!n.startToken)return!0;let e=vr(n.pid,n.startToken);return e||E.debug("SYSTEM","verifyPidFileOwnership: start-token mismatch (PID reused)",{pid:n.pid,stored:n.startToken}),e}function Es(n,e=Xa){if(!Fa(n))return!1;if(n.startToken||e.platform!=="linux")return!0;let t;try{t=e.readCommandLine(n.pid)}catch(s){return E.debug("SYSTEM","Could not read the command line of a token-less worker PID; trusting the live PID",{pid:n.pid,error:s instanceof Error?s.message:String(s)}),!0}let r=t.split("\0").some(s=>ps.default.basename(s)==="worker-service.cjs");return r||E.debug("SYSTEM","Token-less worker PID now belongs to another program (PID reused)",{pid:n.pid}),r}var Lr,ps,Nd,Xa,bd,ms=S(()=>{"use strict";Rr();Lr=require("fs"),ps=rr(require("path"),1);w();ie();kt();z();Cr();_s();Nd=ee.supervisorRegistry();Xa={platform:process.platform,readCommandLine:n=>(0,Lr.readFileSync)(`/proc/${n}/cmdline`,"utf-8")};bd=180*1e3});var fs=S(()=>{"use strict"});var gs,hs=S(()=>{"use strict";ie();be();w();z();fs();gs=".chroma-restore-pending"});function Ts(n){let e=n.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'snapshot_sync_recovery'");try{if(!e.get())return null}finally{e.finalize()}let t=n.prepare("SELECT device_id FROM snapshot_sync_recovery WHERE id = 1");try{return t.get()?.device_id??null}finally{t.finalize()}}function Ns(n){if(Ts(n)!==null)throw new Error("Snapshot cloud recovery is pending. Start MemIndex to recover cloud notes before writing new memories.")}function K(n){let e=n.prepare("PRAGMA user_version");try{return e.get().user_version}finally{e.finalize()}}function Ue(n,e){n.run(`PRAGMA busy_timeout = ${Ss}`);let t=K(n);if(!(t<=e))throw new nt(`Your memory database is newer than this MemIndex (schema v${t}, this plugin knows v${e}), so memory is not being saved. Update the plugin: ${Ba}`)}function ja(n,e,t){Ue(n,e),K(n)<t&&n.run(`PRAGMA user_version = ${t}`)}function bs(n,e,t){Ue(n,e);let r=t;try{let s=n.prepare("SELECT MAX(version) AS newest FROM schema_versions");try{let o=s.get();o?.newest&&(r=Math.max(t,Math.min(o.newest,e)))}finally{s.finalize()}}catch{}K(n)<r&&n.run(`PRAGMA user_version = ${r}`)}function Rs(n,e,t){n.transaction(()=>ja(n,e,t)).immediate()}function Wa(n){let e=n.prepare(`
    SELECT name
    FROM sqlite_master
    WHERE type = 'table'
      AND name NOT LIKE 'sqlite_%'
    LIMIT 1
  `);try{return e.get()!=null}finally{e.finalize()}}function xe(n,e,t){try{n.run(e)}catch(r){let s=r instanceof Error?r:new Error(String(r));throw E.warn("DB",`Failed to apply SQLite pragma ${t}`,{sql:e},s),r}}function Ut(n,e={}){let{busyTimeoutMs:t=Ss,enableWal:r=!0,enableIncrementalAutoVacuum:s=!0}=e;xe(n,`PRAGMA busy_timeout = ${t}`,"busy_timeout"),xe(n,"PRAGMA foreign_keys = ON","foreign_keys"),xe(n,"PRAGMA synchronous = NORMAL","synchronous"),xe(n,`PRAGMA journal_size_limit = ${$a}`,"journal_size_limit"),s&&!Wa(n)&&xe(n,"PRAGMA auto_vacuum = INCREMENTAL","auto_vacuum"),r&&xe(n,"PRAGMA journal_mode = WAL","journal_mode")}var Ha,Ss,$a,ae,Ba,xt,nt,st=S(()=>{"use strict";Ha=require("bun:sqlite");w();Ss=5e3,$a=4194304,ae=73,Ba="npx memindex@latest update";xt=66;nt=class extends Error{reason="schema_newer_than_binary";constructor(e){super(e),this.name="SchemaNewerThanBinaryError"}}});function Ga(n){return n.trim().toLowerCase().replace(/\s+/g,"-")}function C(n){if(!n)return b;let e=Ga(n);return e?e==="transcript"||e.includes("codex")?"codex":e.includes("cursor")?"cursor":e.includes("claude")?"claude":e.includes("kimi")?"kimi":e==="pi-mono"?"pi":e==="agy"||e==="antigravity"||e.startsWith("antigravity-")?"antigravity-cli":e:b}function Is(n){let e=["claude","codex","antigravity-cli","cursor","kimi"];return[...n].sort((t,r)=>{let s=e.indexOf(t),o=e.indexOf(r);return s!==-1||o!==-1?s===-1?1:o===-1?-1:s-o:t.localeCompare(r)})}var b,Se=S(()=>{"use strict";b="claude"});function j(n){throw E.debug("CLOUD_SYNC","Rejected invalid canonical content",{reason:n}),new Error(`canonical content: ${n}`)}function Ie(n,e={}){return typeof n!="string"||!Ya.test(n)?j("decimal values must be unsigned base-10 strings without leading zeroes"):(BigInt(n)>As&&j("decimal value exceeds uint64"),e.positive&&n==="0"&&j("decimal value must be positive"),n)}function it(n){let e=Ie(n);return BigInt(e)===As&&j("uint64 sequence overflow"),(BigInt(e)+1n).toString(10)}function Ka(n){(n===null||typeof n!="object"||Array.isArray(n))&&j("mutation must be an object");let e=n;if((typeof e.op!="string"||!qa.has(e.op))&&j("unsupported mutation op"),e.op==="set_title"){let o=ot(e,["fields","op","target"],"set_title"),i=Ft(o.target,["content_session_id","memory_session_id","platform_source"],"set_title.target");i.memory_session_id===void 0&&i.content_session_id===void 0&&j("set_title target requires a session identifier");for(let c of["memory_session_id","content_session_id","platform_source"])i[c]!==void 0&&Te(i[c],c);let a=ot(o.fields,["custom_title"],"set_title.fields");Te(a.custom_title,"custom_title");return}if(e.op==="set_prompt_session"){let o=ot(e,["fields","op","target"],"set_prompt_session"),i=ot(o.target,["origin_device_id","origin_local_id"],"set_prompt_session.target");Va(i.origin_device_id),Ie(i.origin_local_id);let a=Ft(o.fields,["content_session_id","memory_session_id","platform_source","project"],"set_prompt_session.fields");Te(a.memory_session_id,"memory_session_id");for(let c of["content_session_id","platform_source","project"])a[c]!==void 0&&Te(a[c],c);return}let t=ot(e,["fields","op","where"],"remap_project"),r=Ft(t.where,["memory_session_id","merged_into_project_is_null","project"],"remap_project.where");r.project!==void 0&&Te(r.project,"project"),r.memory_session_id!==void 0&&Te(r.memory_session_id,"memory_session_id"),r.merged_into_project_is_null!==void 0&&r.merged_into_project_is_null!==!0&&j("merged_into_project_is_null may only be true"),Object.keys(r).length===0&&j("remap_project where is empty");let s=Ft(t.fields,["merged_into_project","project"],"remap_project.fields");s.project!==void 0&&Te(s.project,"project"),s.merged_into_project!==void 0&&Te(s.merged_into_project,"merged_into_project"),Object.keys(s).length===0&&j("remap_project fields are empty")}function Xt(n){Ka(n)}function Va(n){return typeof n!="string"||n.length===0||Buffer.byteLength(n,"utf8")>128?j("origin_device_id must be a non-empty string of at most 128 UTF-8 bytes"):n}function Te(n,e){return typeof n!="string"||n.length===0||n.trim().length===0||Buffer.byteLength(n,"utf8")>Os?j(`${e} must be a non-blank string of at most ${Os} UTF-8 bytes`):n}function ot(n,e,t){if(n===null||typeof n!="object"||Array.isArray(n))return j(`${t} must be an object`);let r=n,s=Object.keys(r).sort(),o=[...e].sort();return(s.length!==o.length||s.some((i,a)=>i!==o[a]))&&j(`${t} must contain exactly: ${o.join(", ")}`),r}function Ft(n,e,t){if(n===null||typeof n!="object"||Array.isArray(n))return j(`${t} must be an object`);let r=n,s=new Set(e),o=Object.keys(r).find(i=>!s.has(i));return o&&j(`${t} contains unknown field ${o}`),r}var Os,qa,Ya,As,Fe=S(()=>{"use strict";w();Os=4096,qa=new Set(["set_title","set_prompt_session","remap_project"]),Ya=/^(?:0|[1-9][0-9]*)$/,As=18446744073709551615n});function ys(n){n.run(`
    CREATE TABLE IF NOT EXISTS deleted_sessions (
      content_session_id TEXT NOT NULL,
      platform_source TEXT NOT NULL,
      memory_session_id TEXT,
      project TEXT NOT NULL,
      deleted_at_epoch INTEGER NOT NULL,
      reason TEXT NOT NULL,
      PRIMARY KEY (platform_source, content_session_id)
    )
  `),n.run("CREATE INDEX IF NOT EXISTS idx_deleted_sessions_content ON deleted_sessions(content_session_id)"),n.run("CREATE INDEX IF NOT EXISTS idx_deleted_sessions_memory ON deleted_sessions(memory_session_id)"),n.run(`CREATE TRIGGER IF NOT EXISTS prevent_deleted_sdk_sessions_insert
    BEFORE INSERT ON sdk_sessions
    WHEN EXISTS (SELECT 1 FROM deleted_sessions d WHERE (d.content_session_id = NEW.content_session_id AND d.platform_source = COALESCE(NULLIF(NEW.platform_source, ''), 'claude')) OR (d.memory_session_id IS NOT NULL AND d.memory_session_id = NEW.memory_session_id))
    BEGIN SELECT RAISE(ABORT, 'session_deleted'); END`),n.run(`CREATE TRIGGER IF NOT EXISTS prevent_deleted_sdk_sessions_update
    BEFORE UPDATE ON sdk_sessions
    WHEN EXISTS (SELECT 1 FROM deleted_sessions d WHERE (d.content_session_id = NEW.content_session_id AND d.platform_source = COALESCE(NULLIF(NEW.platform_source, ''), 'claude')) OR (d.memory_session_id IS NOT NULL AND d.memory_session_id = NEW.memory_session_id))
    BEGIN SELECT RAISE(ABORT, 'session_deleted'); END`),n.run(`CREATE TRIGGER IF NOT EXISTS prevent_deleted_tool_uses_insert
    BEFORE INSERT ON tool_uses
    WHEN EXISTS (SELECT 1 FROM deleted_sessions d WHERE (d.content_session_id = NEW.content_session_id AND d.platform_source = COALESCE(NULLIF(NEW.platform_source, ''), 'claude')))
    BEGIN SELECT RAISE(ABORT, 'session_deleted'); END`),n.run(`CREATE TRIGGER IF NOT EXISTS prevent_deleted_tool_uses_update
    BEFORE UPDATE ON tool_uses
    WHEN EXISTS (SELECT 1 FROM deleted_sessions d WHERE (d.content_session_id = NEW.content_session_id AND d.platform_source = COALESCE(NULLIF(NEW.platform_source, ''), 'claude')))
    BEGIN SELECT RAISE(ABORT, 'session_deleted'); END`)}function Ht(n,e,t,r){let s=!!n.prepare(`
    SELECT 1 FROM deleted_sessions
    WHERE (content_session_id = ? AND (? IS NULL OR platform_source = ?))
      OR (memory_session_id IS NOT NULL AND memory_session_id = ?)
    LIMIT 1
  `).get(e,t===null?null:C(t),C(t),r??null);return s&&E.debug("DB","Kept a deleted session deleted",{contentSessionId:e,memorySessionId:r??void 0}),s}var $t=S(()=>{"use strict";Se();w();Fe()});var Ds=S(()=>{"use strict"});var at,Mr=S(()=>{"use strict";w();at=class extends Error{constructor(t,r=500,s,o){super(t);this.statusCode=r;this.code=s;this.details=o;this.name="AppError"}statusCode;code;details}});var vs=S(()=>{"use strict";w();Mr()});function Cs(n){if(!n)return[];try{let e=JSON.parse(n);return Array.isArray(e)?e.filter(t=>typeof t=="string"&&t.length>0):[]}catch{return[]}}function wr(n,e,t,r){n.prepare("DELETE FROM observation_files WHERE observation_id = ?").run(e);let s=new Set([...Cs(t),...Cs(r)]);if(s.size===0)return;let o=n.prepare("INSERT OR IGNORE INTO observation_files(path, observation_id) VALUES (?, ?)");for(let i of s)o.run(i,e)}var kr=S(()=>{"use strict";w()});var Ls=S(()=>{"use strict";w()});var Ja,za,Qa,Za,ec,pu,Eu,ws=S(()=>{"use strict";$t();Ds();Pe();w();vs();Se();kr();Fe();Ls();Lt();Ja=["text","title","subtitle","narrative"],za=["facts","concepts","metadata"],Qa=["request","investigated","learned","completed","next_steps","notes"],Za=["prompt_text"],ec=["fields"],pu=[...Ja,...Qa,...Za,"custom_title"],Eu=[...za,...ec]});var ks=S(()=>{"use strict"});var Ps=S(()=>{"use strict";be();z()});var xs=S(()=>{"use strict"});var Us=S(()=>{"use strict"});var ku,Fs=S(()=>{"use strict";z();dr();Ps();xs();Us();w();Pe();ku=30*6e4});var Bu,Xs=S(()=>{"use strict";z();Fs();w();Pe();Bu=900*1e3});var Hs=S(()=>{"use strict";ks();w();Xs();Fe()});function $s(n,e){n.transaction(()=>{n.exec("CREATE TABLE IF NOT EXISTS snapshot_sync_recovery (id INTEGER PRIMARY KEY CHECK (id = 1), device_id TEXT NOT NULL)"),n.query("INSERT OR REPLACE INTO snapshot_sync_recovery (id, device_id) VALUES (1, ?)").run(e)})()}var Bs=S(()=>{"use strict";Or();w();st();$t();Fe();ws();Hs()});async function Ws(n,e,t){if(n!=="gzip"&&n!=="gunzip")throw new Error("Unknown snapshot compression mode");await(0,js.pipeline)((0,ce.createReadStream)(e),n==="gzip"?(0,Bt.createGzip)():(0,Bt.createGunzip)(),(0,ce.createWriteStream)(t,{flags:"wx",mode:384}));let r=(0,ce.openSync)(t,"r+");try{(0,ce.fsyncSync)(r)}finally{(0,ce.closeSync)(r)}}var ce,js,Bt,Gs=S(()=>{"use strict";ce=require("node:fs"),js=require("node:stream/promises"),Bt=require("node:zlib")});function Js(n){let e=(0,Ur.fileURLToPath)(__IMPORT_META_URL__),t=e.endsWith(".ts")?(0,Ur.fileURLToPath)(new URL("../worker-service.ts",__IMPORT_META_URL__)):e;return/[\\/](?:\$bunfs|~BUN)[\\/]/.test(e)?n:[t,...n]}function qs(n,e,t){let r=(0,Ks.spawnSync)(process.execPath,Js(["snapshot-stream",n,e,t]),{env:he(process.env),stdio:["ignore","ignore","pipe"],encoding:"utf8",windowsHide:!0});if(r.error)throw r.error;if(r.status!==0)throw new Error(`Snapshot compression failed: ${r.stderr.trim()}`)}function ct(n=Date.now()){return new Date(n).toISOString().replace(/[:.]/g,"-")}function Pr(n,e){return Number.isFinite(n)&&n>0?n:e}function oc(n){return Object.fromEntries(Vs.map(e=>{let t=n.query(`SELECT COUNT(*) AS count FROM ${e}`).get();return[e,t.count]}))}function jt(n,e){let t=new Oe.Database(n,{readonly:!0});try{let r=t.query("PRAGMA integrity_check").all();if(r.length!==1||r[0].integrity_check!=="ok")throw new Error(`Snapshot failed its integrity check: ${n}`);let s=K(t);if(s>ae)throw new Error(`Snapshot comes from a newer MemIndex (schema ${s}); this version understands up to ${ae}`);let o=oc(t);for(let i of Vs)if(e&&o[i]!==e[i])throw new Error(`Snapshot row count differs for ${i}`);return o}finally{t.close()}}function Ys(n,e){let t=new Oe.Database(n,{readonly:!0});try{t.exec("PRAGMA busy_timeout=5000; PRAGMA synchronous=FULL"),t.query("VACUUM INTO ?").run(e),(0,y.chmodSync)(e,384)}finally{t.close()}}function xr(n=qe()){(0,y.mkdirSync)(n,{recursive:!0,mode:448});let e=new Oe.Database((0,H.join)(n,".snapshot-lifecycle.db"),{create:!0});try{e.exec("PRAGMA busy_timeout=0; BEGIN EXCLUSIVE")}catch{throw e.close(),new Error("A snapshot, restore or worker startup is in progress. Try again when it finishes.")}return()=>e.close()}function ic(n=qe(),e=0){(0,y.mkdirSync)(n,{recursive:!0,mode:448});let t=new Oe.Database((0,H.join)(n,".worker-database-lifecycle.db"),{create:!0});try{t.exec(`PRAGMA busy_timeout=${e}; BEGIN EXCLUSIVE`)}catch{throw t.close(),new Error("The worker database is still open. Wait for worker shutdown to finish before restoring.")}return()=>t.close()}var Oe,y,H,Wt,Ur,Ks,Vs,rc,nc,sc,Fr,Gt,zs=S(()=>{"use strict";Oe=require("bun:sqlite"),y=require("fs"),H=require("path"),Wt=require("crypto"),Ur=require("url"),Ks=require("child_process");z();be();Rr();Or();ie();ms();hs();Bs();w();kt();st();Gs();Vs=["sdk_sessions","observations","session_summaries","user_prompts"],rc=/^memindex-(\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z)\.db(?:\.gz)?$/,nc=2147483647,sc=1e9,Fr=class extends Error{};Gt=class{dataDir;dbPath;directory;enabled;intervalMs;keep;timer=null;stopped=!0;scheduledWork=null;snapshotChild=null;constructor(e={}){this.dataDir=(0,H.resolve)(e.dataDir??qe()),this.dbPath=(0,H.join)(this.dataDir,Le),this.directory=(0,H.join)(this.dataDir,"snapshots");let t=Q.loadFromFile((0,H.join)(this.dataDir,"settings.json"),!0,{readOnly:!0});this.enabled=e.enabled??t.MEMINDEX_SNAPSHOT_ENABLED!=="false";let r=Pr(Number(t.MEMINDEX_SNAPSHOT_INTERVAL_HOURS),24);r<1&&e.intervalHours===void 0&&E.warn("DB","Snapshot interval is below one hour; using one hour to limit full database copies"),this.intervalMs=Pr(e.intervalHours??Math.max(1,r),24)*36e5,this.keep=Math.max(1,Math.floor(Pr(e.keep??Number(t.MEMINDEX_SNAPSHOT_KEEP),3)))}list(){return(0,y.existsSync)(this.directory)?(0,y.readdirSync)(this.directory,{withFileTypes:!0}).flatMap(e=>{let t=rc.exec(e.name);if(!e.isFile()||!t)return[];let r=t[1].replace(/T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z$/,"T$1:$2:$3.$4Z");return!Number.isFinite(Date.parse(r))||ct(Date.parse(r))!==t[1]?[]:[{path:(0,H.join)(this.directory,e.name),timestamp:r}]}).sort((e,t)=>t.timestamp.localeCompare(e.timestamp)):[]}takeSnapshot(){let e=xr(this.dataDir),t=this.saveSnapshot();try{let r=t.next();for(;!r.done;)qs("gzip",...r.value),r=t.next();return r.value}catch(r){throw t.throw(r),r}finally{e()}}async takeSnapshotAsync(){let e=xr(this.dataDir),t=this.saveSnapshot();try{let r=t.next();for(;!r.done;)await Ws("gzip",...r.value),r=t.next();return r.value}catch(r){throw t.throw(r),r}finally{e()}}*saveSnapshot(){let e=new Oe.Database(this.dbPath,{readonly:!0}),t;try{let{page_count:m}=e.query("PRAGMA page_count").get(),{page_size:p}=e.query("PRAGMA page_size").get();t=m*p}finally{e.close()}let r=(0,y.statfsSync)(this.dataDir),s=r.bavail*r.bsize;if(!Number.isFinite(s)||r.bavail<0||r.bsize<=0)throw new Error("Could not check free disk space before taking a snapshot.");let o=Math.max(0,...this.list().slice(0,this.keep-1).filter(m=>!m.path.endsWith(".gz")).map(m=>(0,y.lstatSync)(m.path).size)),i=o?o+Math.ceil(o/1e3)+64:0,a=t+i+sc,c=(0,H.join)(this.dataDir,"snapshot-skip.json");if(s<a){let m=`Snapshot skipped: not enough free disk space (${s} bytes free; need ${a} bytes for the snapshot, compression and 1 GB of free space). Free some space; the next scheduled snapshot will try again.`;throw E.warn("DB",m),J(c,{skippedAt:new Date().toISOString(),reason:m,availableBytes:s,requiredBytes:a},{mode:384}),new Fr(m)}(0,y.mkdirSync)(this.directory,{recursive:!0,mode:448});let l=process.env.MEMINDEX_SNAPSHOT_JOB_ID,d=l&&/^[0-9a-f-]{36}$/.test(l)?l:(0,Wt.randomUUID)(),u=(0,H.join)(this.directory,`.snapshot-${d}.partial`);try{Ys(this.dbPath,u);let m=jt(u),p=Date.now();for(;[".db",".db.gz"].some(f=>(0,y.existsSync)((0,H.join)(this.directory,`memindex-${ct(p)}${f}`)));)p++;let _=(0,H.join)(this.directory,`memindex-${ct(p)}.db`);for(let f of this.list().slice(0,this.keep-1)){if(f.path.endsWith(".gz"))continue;let O=f.path+".gz",I=`${u}.gz`;try{yield[f.path,I],(0,y.renameSync)(I,O),(0,y.unlinkSync)(f.path)}finally{(0,y.existsSync)(I)&&(0,y.unlinkSync)(I)}}(0,y.renameSync)(u,_);for(let f of this.list().slice(this.keep))(0,y.unlinkSync)(f.path);return(0,y.existsSync)(c)&&(0,y.unlinkSync)(c),E.info("DB","Memory snapshot saved",{path:_,counts:m}),{path:_,counts:m}}finally{(0,y.existsSync)(u)&&(0,y.unlinkSync)(u)}}assertWorkerStopped(){let e=(0,H.join)(this.dataDir,"worker.pid");if(!(0,y.existsSync)(e))return;let t;try{if(t=JSON.parse((0,y.readFileSync)(e,"utf8")),!Number.isInteger(t?.pid)||t.pid<=0)throw new Error("Invalid worker PID")}catch{throw new Error("Cannot check whether the worker is running. Stop the worker before restoring.")}if(Es(t))throw new Error("The worker is running. Stop the worker before restoring.")}restore(e){let t=xr(this.dataDir),r;try{return this.assertWorkerStopped(),r=ic(this.dataDir,15e3),this.restoreSnapshot(e)}finally{r?.(),t()}}restoreSnapshot(e){this.assertWorkerStopped();let t=e==="latest"?this.list()[0]?.path:(0,H.resolve)(e);if(!t)throw new Error("No local snapshots are available.");if(!(0,y.existsSync)(t)&&this.list().some(o=>o.path===t+".gz")&&(t+=".gz"),(0,H.resolve)(t)===this.dbPath||!(0,y.lstatSync)(t).isFile())throw new Error("Choose a snapshot file, rather than the current database.");(0,y.mkdirSync)(this.dataDir,{recursive:!0,mode:448});let r=(0,H.join)(this.dataDir,`.restore-${(0,Wt.randomUUID)()}.partial`),s=[];try{let o;t.endsWith(".gz")?(qs("gunzip",t,r),o=jt(r)):(o=jt(t),Ys(t,r)),jt(r,o);let i=Q.loadFromFile((0,H.join)(this.dataDir,"settings.json"),!0,{readOnly:!0});if(i.MEMINDEX_CLOUD_SYNC_DEVICE_ID||i.MEMINDEX_CLOUD_SYNC_TOKEN){let d=new Oe.Database(r);try{$s(d,i.MEMINDEX_CLOUD_SYNC_DEVICE_ID)}finally{d.close()}}this.assertWorkerStopped(),J((0,H.join)(this.dataDir,gs),{pending:!0}),J((0,H.join)(this.dataDir,"chroma-sync-state.json"),{});let a=(0,H.join)(this.dataDir,"state","context-cache");(0,y.existsSync)(a)&&Ir(a,this.dataDir);let c=null,l=["","-wal","-shm","-journal"];if(l.some(d=>(0,y.existsSync)(this.dbPath+d))){let d=Date.now();for(;l.some(u=>(0,y.existsSync)(`${this.dbPath}.before-restore-${ct(d)}${u}`));)d++;c=`${this.dbPath}.before-restore-${ct(d)}`;for(let u of l){let m=this.dbPath+u,p=c+u;(0,y.existsSync)(m)&&((0,y.renameSync)(m,p),s.push([m,p]))}}return(0,y.renameSync)(r,this.dbPath),{path:this.dbPath,previousPath:c}}catch(o){for(let[i,a]of s.reverse())(0,y.renameSync)(a,i);throw o}finally{(0,y.existsSync)(r)&&(0,y.unlinkSync)(r)}}start(){!this.enabled||!this.stopped||(this.stopped=!1,this.scheduledWork=this.runScheduled())}async stop(){this.stopped=!0,this.timer&&clearTimeout(this.timer),this.timer=null;let e=this.snapshotChild,t;e&&e.exitCode===null&&e.signalCode===null&&(e.kill("SIGTERM"),t=setTimeout(()=>e.kill("SIGKILL"),1e3),t.unref?.());try{await this.scheduledWork}finally{t&&clearTimeout(t)}}async runScheduled(){if(this.stopped)return;let e=this.intervalMs;try{let t=this.list()[0],r=t?Date.now()-Date.parse(t.timestamp):1/0;r>=this.intervalMs?await this.takeSnapshotInChild():e=this.intervalMs-r}catch(t){this.stopped||E.warn("DB","Memory snapshot failed; the worker will keep running",{},t instanceof Error?t:new Error(String(t)))}this.stopped||(this.timer=setTimeout(()=>{this.scheduledWork=this.runScheduled()},Math.min(e,nc)),this.timer.unref?.())}takeSnapshotInChild(){let e=(0,Wt.randomUUID)(),t=(0,H.join)(this.directory,`.snapshot-${e}.partial`);return new Promise((r,s)=>{let o=br(process.execPath,Js(["snapshot"]),{env:{...he(process.env),MEMINDEX_DATA_DIR:this.dataDir,MEMINDEX_SNAPSHOT_KEEP:String(this.keep),MEMINDEX_SNAPSHOT_JOB_ID:e},stdio:["ignore","ignore","pipe"]});this.snapshotChild=o;let i="";o.stderr?.on("data",a=>{i=(i+String(a)).slice(-4096)}),o.once("error",s),o.once("close",a=>{this.snapshotChild===o&&(this.snapshotChild=null);try{for(let c of[t,t+".gz"])(0,y.existsSync)(c)&&(0,y.unlinkSync)(c)}catch(c){s(c);return}a===0?r():s(new Error(`Snapshot subprocess failed (${a}): ${i.trim()}`))})})}}});function le(n){let e=n.projects?.length?n.projects:n.project?[n.project]:[];return[...new Set(e.filter(t=>t.trim().length>0))]}function se(n,e,t){let r=e.map(()=>"?").join(",");return t.includeMerged?{sql:`(${n}.project COLLATE NOCASE IN (${r}) OR ${n}.merged_into_project COLLATE NOCASE IN (${r}))`,params:[...e,...e]}:{sql:`${n}.project COLLATE NOCASE IN (${r})`,params:[...e]}}function ac(n,e){if(e.length===0)return e;let t=e.map(s=>s.toLowerCase());if(t.some(s=>t.some(o=>o.startsWith(`${s}/`))))return e;let r=n.prepare(["sdk_sessions","observations","session_summaries"].map(s=>`SELECT DISTINCT project AS key FROM ${s}
     WHERE project COLLATE NOCASE >= ? AND project COLLATE NOCASE < ?`).join(" UNION "));try{let s=new Set(e);for(let o of e){let i=[`${o}/`,`${o}0`],a=r.all(...i,...i,...i);for(let c of a)s.add(c.key)}return[...s]}finally{r.finalize()}}function lt(n){return n.replace(/[A-Z]/g,e=>e.toLowerCase())}function qt(n,e,{includeStoredSpellings:t=!0}={}){let r=ac(n,le({projects:e}));return r.length===0?[]:n.transaction(()=>{let s=new Set(r),o=new Set(r.map(lt));for(;;){let i=!1;for(let a of cc(n,[...s],t)){let c=lt(a);(t||!o.has(c))&&s.add(a),o.has(c)||(o.add(c),i=!0)}if(!i)return[...s]}})()}function cc(n,e,t){let r=e.map((i,a)=>`?${a+1}`).join(","),s=t?[`SELECT project AS key FROM sdk_sessions WHERE project COLLATE NOCASE IN (${r})`,`SELECT project FROM observations WHERE project COLLATE NOCASE IN (${r})`,`SELECT merged_into_project FROM observations WHERE merged_into_project COLLATE NOCASE IN (${r})`,`SELECT project FROM session_summaries WHERE project COLLATE NOCASE IN (${r})`,`SELECT merged_into_project FROM session_summaries WHERE merged_into_project COLLATE NOCASE IN (${r})`]:[];s.push(`SELECT candidates.key FROM (
        SELECT project AS key FROM observations WHERE merged_into_project COLLATE NOCASE IN (${r})
        UNION
        SELECT project AS key FROM session_summaries WHERE merged_into_project COLLATE NOCASE IN (${r})
      ) candidates
      WHERE candidates.key COLLATE NOCASE NOT IN (${r})
        AND NOT EXISTS (
        SELECT 1 FROM observations
        WHERE project COLLATE NOCASE = candidates.key AND rowid NOT IN (
          SELECT rowid FROM observations WHERE merged_into_project COLLATE NOCASE IN (${r})
        )
      ) AND NOT EXISTS (
        SELECT 1 FROM session_summaries
        WHERE project COLLATE NOCASE = candidates.key AND rowid NOT IN (
          SELECT rowid FROM session_summaries WHERE merged_into_project COLLATE NOCASE IN (${r})
        )
      )`);let o=n.prepare(s.join(" UNION "));try{return o.all(...e).map(a=>a.key)}finally{o.finalize()}}var Yt=S(()=>{"use strict"});function de(n,e){if(typeof n=="number")return Qs(n,n,e);let t=n.trim(),r=Qs(/^\d+$/.test(t)?Number(t):pc(t)?new Date(t).getTime():Number.NaN,n,e);return e==="end"&&lc.test(t)?r+uc-1:r}function pc(n){let e=dc.exec(n);if(!e)return!0;let[t,r,s]=e.slice(1).map(Number),o=new Date(0);return o.setUTCFullYear(t,r-1,s),o.getUTCFullYear()===t&&o.getUTCMonth()===r-1&&o.getUTCDate()===s}function Qs(n,e,t){if(!Number.isFinite(n)||Math.abs(n)>_c)throw new at(`Invalid date for the ${t} of the range: ${JSON.stringify(e)}. Use an ISO date such as 2025-01-31.`,400,"INVALID_DATE");return n}var lc,dc,uc,_c,Xr=S(()=>{"use strict";Mr();lc=/^\d{4}-\d{2}-\d{2}$/,dc=/^(\d{4})-(\d{2})-(\d{2})/,uc=1440*60*1e3,_c=864e13});function Xe(n){return n.some(e=>e.includes("\0"))?JSON.stringify(n):n.join("\0")}var Kt=S(()=>{"use strict"});function $r(n){return typeof n=="string"&&n.trim()!==""}function eo(n,e,t){return(0,Hr.createHash)("sha256").update(Xe([n||"",e||"",t||""])).digest("hex").slice(0,16)}function Zs(n){if(typeof n!="string")return n??[];try{return JSON.parse(n)}catch{return n}}function Vt(n,e){return"details-"+(0,Hr.createHash)("sha256").update(JSON.stringify([n,e.type,e.subtitle??null,Zs(e.facts),Zs(e.concepts)])).digest("hex")}var Hr,to=S(()=>{"use strict";Hr=require("crypto");Kt()});function ro(n){if(!n)return[];try{let e=JSON.parse(n);return Array.isArray(e)?e.filter(t=>typeof t=="string"&&t.length>0):[]}catch{return[]}}function Br(n=new Date){return n.toISOString().slice(0,10)}function no(n,e=new Date,t=10){let r=Br(e);if(n.includes(r))return n;let s=[...n,r];return s.length>t?s.slice(s.length-t):s}var so=S(()=>{"use strict"});function oo(n){let e=Br(new Date(n));return{dates:JSON.stringify([e]),lastReinforced:e}}function dt(n,e,t=new Date){let r=n.prepare("SELECT reinforcement_dates FROM observations WHERE id = ?").get(e);if(!r)return!1;let s=ro(r.reinforcement_dates),o=no(s,t);return o===s?!1:(n.prepare("UPDATE observations SET reinforcement_dates = ?, last_reinforced = ? WHERE id = ?").run(JSON.stringify(o),o[o.length-1],e),!0)}var io=S(()=>{"use strict";so()});function mc(n){if(!n.startsWith("mcp__"))return null;let e=n.split("__");if(e.length<3)return null;let t=e[1].toLowerCase();return!t.includes("memindex")&&!t.includes("agent-mem")&&!t.includes("agent_mem")&&!t.includes("mcp-search")&&!t.includes("mcp_search")?null:e.slice(2).join("__")}function jr(n){if(!n)return!1;if(n.startsWith("memory_")||n==="mem_search"||n==="get_summaries")return!0;let e=mc(n);return e!==null&&Ec.has(e)}var Ec,Wr=S(()=>{"use strict";Ec=new Set(["mem_search","search","timeline","get_observations","get_summaries","get_tool_uses","session_start_context","observation_search","observation_context","memory_search","memory_context"])});var ao=S(()=>{"use strict"});function co(n,e=fc){let t=Buffer.byteLength(n,"utf8");if(t<=e)return n;let r=Buffer.allocUnsafe(e),s=r.write(n,"utf8");return`${r.subarray(0,s).toString("utf8")}\u2026[truncated: ${t} bytes]`}function gc(n,e,t){let r=[n||"",e||"",t||""],s=(0,lo.createHash)("sha256");return r.some(o=>o.includes("\0"))?s.update(Xe(r)):s.update(r[0]).update("\0").update(r[1]).update("\0").update(r[2]),s.digest("hex").slice(0,16)}function Gr(n){n.run(`
    CREATE TABLE IF NOT EXISTS tool_uses (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      tool_use_id TEXT NOT NULL,
      content_session_id TEXT NOT NULL,
      memory_session_id TEXT,
      session_db_id INTEGER,
      project TEXT NOT NULL,
      platform_source TEXT NOT NULL DEFAULT '${b}',
      tool_name TEXT NOT NULL,
      tool_input TEXT,
      tool_response TEXT,
      cwd TEXT,
      prompt_number INTEGER,
      agent_type TEXT,
      agent_id TEXT,
      observation_id INTEGER,
      or_generation_id TEXT,
      or_session_id TEXT,
      content_hash TEXT,
      created_at TEXT NOT NULL,
      created_at_epoch INTEGER NOT NULL,
      UNIQUE(platform_source, content_session_id, tool_use_id)
    )
  `),n.transaction(()=>{let e=n.query("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'tool_uses'").get(),t=/UNIQUE\s*\(\s*content_session_id\s*,\s*tool_use_id\s*\)/i;if(!t.test(e.sql))return;let r=n.query(`SELECT sql FROM sqlite_master
      WHERE tbl_name = 'tool_uses' AND type IN ('index', 'trigger') AND sql IS NOT NULL`).all(),s=n.query("SELECT seq FROM sqlite_sequence WHERE name = 'tool_uses'").get();n.run(e.sql.replace(/^CREATE TABLE\s+(?:"tool_uses"|tool_uses)\s*\(/i,"CREATE TABLE tool_uses_platform_new (").replace(t,"UNIQUE(platform_source, content_session_id, tool_use_id)")),n.run("INSERT INTO tool_uses_platform_new SELECT * FROM tool_uses"),n.run("DROP TABLE tool_uses"),n.run("ALTER TABLE tool_uses_platform_new RENAME TO tool_uses");for(let o of r)n.run(o.sql);s&&n.run("UPDATE sqlite_sequence SET seq = MAX(seq, ?) WHERE name = 'tool_uses'",[s.seq])}).immediate(),n.run("CREATE INDEX IF NOT EXISTS idx_tool_uses_project ON tool_uses(project)"),n.run("CREATE INDEX IF NOT EXISTS idx_tool_uses_project_nocase_created ON tool_uses(project COLLATE NOCASE, created_at_epoch DESC, id DESC)"),n.run("CREATE INDEX IF NOT EXISTS idx_tool_uses_memory_session ON tool_uses(memory_session_id)"),n.run("CREATE INDEX IF NOT EXISTS idx_tool_uses_content_session ON tool_uses(content_session_id)"),n.run("CREATE INDEX IF NOT EXISTS idx_tool_uses_session_db_id ON tool_uses(session_db_id)"),n.run("CREATE INDEX IF NOT EXISTS idx_tool_uses_tool_name ON tool_uses(tool_name)"),n.run("CREATE INDEX IF NOT EXISTS idx_tool_uses_created_at_epoch ON tool_uses(created_at_epoch)"),n.run("CREATE INDEX IF NOT EXISTS idx_tool_uses_observation_id ON tool_uses(observation_id)"),n.run("CREATE INDEX IF NOT EXISTS idx_tool_uses_or_generation_id ON tool_uses(or_generation_id)")}function uo(n){let e=new Set(n.query("PRAGMA table_info(tool_uses)").all().map(t=>t.name));e.has("disposition")||n.run("ALTER TABLE tool_uses ADD COLUMN disposition TEXT"),e.has("disposition_at_epoch")||n.run("ALTER TABLE tool_uses ADD COLUMN disposition_at_epoch INTEGER"),n.run("CREATE INDEX IF NOT EXISTS idx_tool_uses_pending_replay ON tool_uses(disposition, session_db_id) WHERE disposition = 'pending'")}function _o(n,e){let t=e.toolUseIds.filter(i=>typeof i=="string"&&i.length>0);if(t.length===0||e.from.length===0)return 0;let r=e.from.filter(i=>i!==null),s=[...e.from.includes(null)?["disposition IS NULL"]:[],...r.length>0?[`disposition IN (${r.map(()=>"?").join(",")})`]:[]].join(" OR "),o=n.prepare(`
    UPDATE tool_uses
    SET disposition = ?, disposition_at_epoch = ?
    WHERE content_session_id = ?
      AND platform_source = ?
      AND tool_use_id IN (${t.map(()=>"?").join(",")})
      AND (${s})
      AND (disposition IS NULL OR disposition != 'done')
  `).run(e.to,e.atEpoch??Date.now(),e.contentSessionId,C(e.platformSource),...t,...r);return Number(o.changes??0)}function po(n,e){return n.prepare(`
    SELECT session_db_id, content_session_id, COUNT(*) AS pending_count
    FROM tool_uses
    WHERE disposition = 'pending' AND session_db_id IS NOT NULL
    GROUP BY session_db_id, content_session_id
    ORDER BY MIN(created_at_epoch) ASC, session_db_id ASC
    LIMIT ?
  `).all(Math.max(1,Math.floor(e)))}function Eo(n,e,t){return n.prepare(`
    SELECT * FROM tool_uses
    WHERE content_session_id = ? AND disposition = 'pending'
      AND (? IS NULL OR session_db_id = ?)
    ORDER BY created_at_epoch ASC, id ASC
  `).all(e,t??null,t??null)}function mo(n,e){if(!e.toolUseId||!e.contentSessionId||!e.toolName||jr(e.toolName))return null;let t=e.createdAtEpoch??Date.now(),r=new Date(t).toISOString(),s=gc(e.toolName,e.toolInput,e.toolResponse),o=e.toolInput!=null?co(e.toolInput):null,i=e.toolResponse!=null?co(e.toolResponse):null,a=n.prepare(`
    INSERT INTO tool_uses (
      tool_use_id, content_session_id, memory_session_id, session_db_id, project,
      platform_source, tool_name, tool_input, tool_response, cwd, prompt_number,
      agent_type, agent_id, or_generation_id, or_session_id, content_hash,
      created_at, created_at_epoch
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(platform_source, content_session_id, tool_use_id) DO UPDATE SET
      memory_session_id = CASE WHEN tool_uses.observation_id IS NULL
        THEN COALESCE(excluded.memory_session_id, tool_uses.memory_session_id)
        ELSE tool_uses.memory_session_id END,
      session_db_id     = COALESCE(excluded.session_db_id, tool_uses.session_db_id),
      project           = CASE WHEN excluded.project != '' THEN excluded.project ELSE tool_uses.project END,
      platform_source   = excluded.platform_source,
      tool_input        = COALESCE(excluded.tool_input, tool_uses.tool_input),
      tool_response     = COALESCE(excluded.tool_response, tool_uses.tool_response),
      cwd               = COALESCE(excluded.cwd, tool_uses.cwd),
      prompt_number     = COALESCE(excluded.prompt_number, tool_uses.prompt_number),
      agent_type        = COALESCE(excluded.agent_type, tool_uses.agent_type),
      agent_id          = COALESCE(excluded.agent_id, tool_uses.agent_id),
      or_generation_id  = COALESCE(excluded.or_generation_id, tool_uses.or_generation_id),
      or_session_id     = COALESCE(excluded.or_session_id, tool_uses.or_session_id),
      content_hash      = excluded.content_hash
    RETURNING id
  `).all(e.toolUseId,e.contentSessionId,e.memorySessionId??null,e.sessionDbId??null,e.project??"",C(e.platformSource),e.toolName,o,i,e.cwd??null,e.promptNumber??null,e.agentType??null,e.agentId??null,e.orGenerationId??null,e.orSessionId??null,s,r,t)[0];return a?a.id:null}function fo(n,e){let t=e.toolUseIds.filter(o=>typeof o=="string"&&o.length>0);if(t.length===0)return 0;let r=t.map(()=>"?").join(","),s=n.prepare(`
    UPDATE tool_uses
    SET observation_id = COALESCE(observation_id, ?),
        memory_session_id = CASE WHEN observation_id IS NULL
          THEN COALESCE(?, memory_session_id)
          ELSE COALESCE(memory_session_id, ?)
        END
    WHERE content_session_id = ?
      AND platform_source = ?
      AND tool_use_id IN (${r})
      AND (observation_id IS NULL OR observation_id = ?)
  `).run(e.observationId,e.memorySessionId??null,e.memorySessionId??null,e.contentSessionId,C(e.platformSource),...t,e.observationId);return Number(s.changes??0)}function go(n){return n?{clause:`COALESCE(NULLIF(platform_source, ''), '${b}') = ?`,param:C(n)}:null}function ho(n,e,t={}){let r=[],s=[];for(let d of e){if(typeof d=="number"&&Number.isInteger(d)){r.push(d);continue}if(typeof d=="string"&&d.trim().length>0){let u=Number(d);Number.isInteger(u)&&String(u)===d.trim()&&r.push(u),s.push(d.trim())}}if(r.length===0&&s.length===0)return[];let o=[],i=[];r.length>0&&(o.push(`id IN (${r.map(()=>"?").join(",")})`),i.push(...r)),s.length>0&&(o.push(`tool_use_id IN (${s.map(()=>"?").join(",")})`),i.push(...s));let a=[`(${o.join(" OR ")})`];t.project&&(a.push("project COLLATE NOCASE = ?"),i.push(t.project)),t.contentSessionId&&(a.push("content_session_id = ?"),i.push(t.contentSessionId));let c=go(t.platformSource);c&&(a.push(c.clause),i.push(c.param));let l=t.limit&&t.limit>0?Math.floor(t.limit):hc;return n.prepare(`
    SELECT * FROM tool_uses
    WHERE ${a.join(" AND ")}
    ORDER BY created_at_epoch DESC
    LIMIT ${l}
  `).all(...i)}function So(n,e={}){return No(n,e,"*")}function To(n,e={}){return No(n,e,`
    id, tool_use_id, tool_name, project, content_session_id, memory_session_id,
    platform_source, agent_id, agent_type, observation_id, or_generation_id,
    or_session_id, prompt_number, created_at, created_at_epoch,
    COALESCE(length(CAST(tool_input AS BLOB)), 0) AS tool_input_bytes,
    COALESCE(length(CAST(tool_response AS BLOB)), 0) AS tool_response_bytes
  `)}function No(n,e,t){let r=[],s=[];if(e.project&&(r.push("project COLLATE NOCASE = ?"),s.push(e.project)),e.contentSessionId&&(r.push("content_session_id = ?"),s.push(e.contentSessionId)),e.memorySessionId&&(r.push("memory_session_id = ?"),s.push(e.memorySessionId)),typeof e.sessionDbId=="number"&&(r.push("session_db_id = ?"),s.push(e.sessionDbId)),e.toolName){let d=Array.isArray(e.toolName)?e.toolName:[e.toolName];d.length>0&&(r.push(`tool_name IN (${d.map(()=>"?").join(",")})`),s.push(...d))}e.agentId&&(r.push("agent_id = ?"),s.push(e.agentId));let o=go(e.platformSource);o&&(r.push(o.clause),s.push(o.param)),typeof e.dateStart=="number"&&(r.push("created_at_epoch >= ?"),s.push(e.dateStart)),typeof e.dateEnd=="number"&&(r.push("created_at_epoch <= ?"),s.push(e.dateEnd));let i=r.length>0?`WHERE ${r.join(" AND ")}`:"",a=e.orderBy==="date_asc"?"ASC":"DESC",c=Math.min(Math.max(Math.floor(e.limit??50),1),500),l=Math.max(Math.floor(e.offset??0),0);return n.prepare(`
    SELECT ${t} FROM tool_uses
    ${i}
    ORDER BY created_at_epoch ${a}, id ${a}
    LIMIT ${c} OFFSET ${l}
  `).all(...s)}function bo(n,e={}){let t=[],r=[];e.project&&(t.push("project COLLATE NOCASE = ?"),r.push(e.project)),e.contentSessionId&&(t.push("content_session_id = ?"),r.push(e.contentSessionId)),e.agentId&&(t.push("agent_id = ?"),r.push(e.agentId)),typeof e.dateStart=="number"&&(t.push("created_at_epoch >= ?"),r.push(e.dateStart)),typeof e.dateEnd=="number"&&(t.push("created_at_epoch <= ?"),r.push(e.dateEnd));let s=t.length>0?`WHERE ${t.join(" AND ")}`:"";return n.prepare(`
    SELECT tool_name, COUNT(DISTINCT tool_use_id) AS uses
    FROM tool_uses
    ${s}
    GROUP BY tool_name
    ORDER BY uses DESC, tool_name ASC
  `).all(...r)}var lo,fc,hc,Ro=S(()=>{"use strict";lo=require("crypto");Kt();w();Se();Wr();Wr();ao();fc=64*1024;hc=100});function Io(n,e){let t=o=>o.replace(/[A-Z]/g,i=>i.toLowerCase()),r=new Set(e.map(t)),s=e.at(-1);return n.map(o=>s&&r.has(t(o.project))?{...o,scope_project:s}:o)}function Oo(n){n.run(`
    CREATE TABLE IF NOT EXISTS work_state_entries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project TEXT NOT NULL,
      list_name TEXT NOT NULL,
      fields TEXT NOT NULL,
      created_at TEXT NOT NULL,
      created_at_epoch INTEGER NOT NULL
    )
  `),n.run("CREATE INDEX IF NOT EXISTS idx_work_state_entries_project ON work_state_entries(project COLLATE NOCASE, list_name, id)")}function Ao(n,e){let t=e.createdAtEpoch??Date.now(),r=n.prepare(`
    INSERT INTO work_state_entries (project, list_name, fields, created_at, created_at_epoch)
    VALUES (?, ?, ?, ?, ?)
  `).run(e.project,e.listName,JSON.stringify(e.fields),new Date(t).toISOString(),t),s=Number(r.lastInsertRowid);return E.debug("DB","Work state entry appended",{id:s,project:e.project,listName:e.listName}),s}function yo(n,e,t){if(e.length===0)return[];let r=e.map(()=>"?").join(", "),s=t===void 0?"":" AND list_name = ?",o=n.prepare(`
    SELECT id, project, list_name, fields, created_at_epoch
    FROM work_state_entries
    WHERE project COLLATE NOCASE IN (${r})${s}
    ORDER BY id
  `);try{return o.all(...e,...t===void 0?[]:[t]).map(a=>({...a,fields:JSON.parse(a.fields)}))}finally{o.finalize()}}var Do=S(()=>{"use strict";w()});function vo(n){return n.error?.name==="ETIMEDOUT"}function Yr(n,e,t=Sc,r=!1){let s=`git -C ${n} ${e.join(" ")}`,o=Date.now();return new Promise(i=>{let a=!1,c=!1,l="",d="",u=_=>{if(a)return;a=!0,clearTimeout(p);let f=Date.now()-o;f>1e3&&E.debug("GIT",`Slow git operation: ${s} took ${f}ms`),i(_)},m=(0,qr.spawn)("git",["-C",n,...e],{stdio:["ignore","pipe","pipe"],windowsHide:!0}),p=setTimeout(()=>{c=!0,m.kill("SIGTERM"),m.stdout?.destroy(),m.stderr?.destroy();let _=Object.assign(new Error(`git timed out after ${t}ms`),{name:"ETIMEDOUT"});E.warn("GIT",`Git operation failed: ${s}`,{error:_.message,timedOut:!0}),u({status:null,stdout:"",error:_})},t);m.stdout?.setEncoding("utf8"),m.stderr?.setEncoding("utf8"),m.stdout?.on("data",_=>{l+=_}),m.stderr?.on("data",_=>{d+=_}),m.once("error",_=>{E.warn("GIT",`Git operation failed: ${s}`,{error:_.message,timedOut:!1}),u({status:null,stdout:"",error:_})}),m.once("close",(_,f)=>{if(!c){if(_!==0){E.debug("GIT",`Git returned non-zero exit code ${_??f}: ${s}`,{stderr:d.trim()}),u({status:_,stdout:"",error:void 0});return}u({status:_,stdout:r?l.replace(/\n$/,""):l.trim(),error:void 0})}})}).catch(i=>({status:null,stdout:"",error:i instanceof Error?i:new Error(String(i))}))}var qr,Sc,Co=S(()=>{"use strict";qr=require("child_process");w();Sc=5e3});function bc(n){let e=ut.default.resolve(n);for(let t=0;t<Nc;t++){let r=ut.default.join(e,".git");if((0,Z.existsSync)(r)){try{if((0,Z.statSync)(r).isDirectory())return r;let o=(0,Z.readFileSync)(r,"utf8").match(/^gitdir:\s*(.+)$/m);if(o)return ut.default.resolve(e,o[1].trim())}catch{return null}return null}let s=ut.default.dirname(e);if(s===e)return null;e=s}return null}function Lo(n){return Ic.test(n)?null:n}function Ac(n){let e=[];for(let t of n.split(`
`).reverse()){let r=t.indexOf("|");if(r===-1)continue;let s=Oc.exec(t.slice(0,r)),o=Rc.exec(t.slice(r+1).trim());!s||!o||e.push({atEpochSeconds:Number.parseInt(s[1],10),fromBranch:Lo(o[1]),toBranch:Lo(o[2])})}return e.sort((t,r)=>t.atEpochSeconds-r.atEpochSeconds)}function yc(){return Kr??=Yr(process.cwd(),["--version"],Tc*3).then(n=>(n.error&&vo(n)&&(Kr=null),n.status===0&&!n.error)),Kr}async function Mo(n){if(!bc(n)||!await yc())return null;let e=await Yr(n,["reflog","show","HEAD","--date=unix","--pretty=format:%gd|%gs"],15e3);return e.status!==0||e.error?null:Ac(e.stdout)}var Z,ut,Tc,Nc,Rc,Ic,Oc,Kr,wo=S(()=>{"use strict";Z=require("fs"),ut=rr(require("path"),1);Co();be();z();Tc=1e3,Nc=64;Rc=/^checkout: moving from (.+) to (.+)$/,Ic=/^[0-9a-f]{7,64}$/;Oc=/@\{(\d+)\}/;Kr=null});var ko=S(()=>{"use strict"});function xo(n){n.query("PRAGMA table_info(observations)").all().some(t=>t.name==="branch")||n.run("ALTER TABLE observations ADD COLUMN branch TEXT"),n.run("CREATE INDEX IF NOT EXISTS idx_observations_project_branch ON observations(project COLLATE NOCASE, branch, created_at_epoch DESC)")}function Uo(n){n.run(`
    CREATE TABLE IF NOT EXISTS memory_pins (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project TEXT NOT NULL,
      observation_id INTEGER NOT NULL,
      branch TEXT,
      why TEXT,
      created_at_epoch INTEGER NOT NULL
    )
  `),n.run("CREATE UNIQUE INDEX IF NOT EXISTS uq_memory_pins_scope ON memory_pins(project COLLATE NOCASE, observation_id, COALESCE(branch, ''))"),n.run("CREATE INDEX IF NOT EXISTS idx_memory_pins_observation ON memory_pins(observation_id)");let e=n.query("PRAGMA table_info(memory_pins)").all();for(let[t,r]of[["repo_id","ALTER TABLE memory_pins ADD COLUMN repo_id TEXT"],["promoted","ALTER TABLE memory_pins ADD COLUMN promoted INTEGER NOT NULL DEFAULT 0"],["orphaned","ALTER TABLE memory_pins ADD COLUMN orphaned INTEGER NOT NULL DEFAULT 0"],["keep_on_branch","ALTER TABLE memory_pins ADD COLUMN keep_on_branch INTEGER NOT NULL DEFAULT 0"]])e.some(s=>s.name===t)||n.run(r);n.run(`
    CREATE TABLE IF NOT EXISTS branch_backfill_checkouts (
      project TEXT NOT NULL COLLATE NOCASE,
      cwd TEXT NOT NULL,
      completed_at_epoch INTEGER NOT NULL,
      tagged INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (project, cwd)
    )
  `),Dc(n)}function Dc(n){n.run("CREATE TABLE IF NOT EXISTS pin_generation (id INTEGER PRIMARY KEY CHECK (id = 1), n INTEGER NOT NULL)"),n.run("INSERT OR IGNORE INTO pin_generation (id, n) VALUES (1, 0)");for(let e of["INSERT","UPDATE","DELETE"])n.run(`CREATE TRIGGER IF NOT EXISTS memory_pins_generation_${e.toLowerCase()} AFTER ${e} ON memory_pins BEGIN UPDATE pin_generation SET n = n + 1 WHERE id = 1; END`)}var Po,cp,Fo=S(()=>{"use strict";Po=require("fs");w();Pe();wo();Yt();ko();cp={readReflog:Mo,directoryExists:Po.existsSync,now:Date.now}});function He(n,...e){return typeof n.iterate=="function"?n.iterate(...e):(Xo||(Xo=!0,E.warn("DB","bun:sqlite lacks Statement.iterate(); falling back to .all()",{bunVersion:typeof Bun<"u"?Bun.version:"unknown",requiredBunVersion:">=1.1.31",impact:"rows are materialized in memory; upgrade Bun to restore streaming"})),n.all(...e))}function Vr(n,e,t,r){try{let s=Number(r.limit);if(!Number.isInteger(s)||s<0)throw new Error("Page limit must be a non-negative integer");let o=Number(r.offset??0);if(!Number.isInteger(o))throw new Error("Page offset must be an integer");let i=[];if(s===0)return i;let a=Math.max(0,o);for(let c of He(n,...e))if(t(c)){if(a>0){a--;continue}if(i.push(c),i.length===s)break}return i}finally{n.finalize()}}var Xo,Jt=S(()=>{"use strict";w();Xo=!1});function Jr(n){let e=(n??"").normalize("NFC").toLowerCase().replace(/[^\p{L}\p{N}\p{M}\s]/gu," ").replace(/\s+/g," ").trim();return/[\p{L}\p{N}]/u.test(e)?e:""}function zt(n){let e=Jr(n);if(!e)return"";let t=(n??"").normalize("NFC").toLowerCase(),r=[],s=0,o=0,i=a=>Jr(a).split(" ").filter(Boolean).length;for(let a of t.matchAll(/[$_][\p{L}\p{N}\p{M}_]+|[\p{L}\p{N}\p{M}]+(?:[._/:\\#-]+[\p{L}\p{N}\p{M}]+)+|[\p{L}\p{N}\p{M}]+(?:\+\+|#)/gu))o+=i(t.slice(s,a.index)),r.push([o,a[0]]),o+=i(a[0]),s=a.index+a[0].length;return r.length?JSON.stringify([e,r]):e}function Qt(n,e){let t=zt(n);if(!t||t!==zt(e))return!1;let r=s=>{let o=(s??"").normalize("NFC").toLowerCase().replace(/^(?:\s*>+\s+)+/,""),i=[],a=d=>Jr(d).split(" ").filter(Boolean).length,c=0,l=0;for(let d of o.matchAll(/!==?|[\p{L}\p{N}\p{M}._/\\:@#=<>+~-]+/gu)){l+=a(o.slice(c,d.index));let u=l;l+=a(d[0]),c=d.index+d[0].length;let m=/^(?:\.+)$|[/\\]\.+$/u.test(d[0])?d[0]:d[0].replace(/\.+$/u,"");(/^(?:\.+|[<>=]+|!==?)$/u.test(m)||/[/\\]/.test(m)||/[\p{L}\p{N}]/u.test(m)&&(/[._@#=<>+~]/.test(m)||/[\p{L}\p{N}\p{M}]:+[\p{L}\p{N}\p{M}]/u.test(m)||/^[a-z]:$/u.test(m)))&&i.push([u,m])}return i};return JSON.stringify(r(n))===JSON.stringify(r(e))}function Ee(n){return(n??"").toLowerCase().trim().split(/\s+/).filter(Boolean)}var zr=S(()=>{"use strict"});function Qr(n,e){return Math.log(1+e/(n+.5))}function Ho(n,e){return t=>Qr(n(t),e)}var $o=S(()=>{"use strict"});function Bo(n,e){let t=new Map;for(let r of new Set(n))t.set(r,e(r));return t}function jo(n,e,t){let r=Bo(n,t),s=Bo(e,t),o=0,i=0,a=0;for(let[c,l]of r){i+=l*l;let d=s.get(c);d!==void 0&&(o+=l*d)}for(let[,c]of s)a+=c*c;return i===0||a===0?0:o/Math.sqrt(i*a)}var Wo=S(()=>{"use strict"});function Go(n,e,t,r){let s=new Set(n),o=new Set(e);for(let i of s)if(!o.has(i)&&t(i)>r)return!0;for(let i of o)if(!s.has(i)&&t(i)>r)return!0;return!1}var qo=S(()=>{"use strict"});function Zr(n,e,t,r){if(Qt(n,e))return{tier:"exact",method:"exact",score:1};let s=Ee(n),o=Ee(e),i=r.minSharedTokens??2,a=new Set(o),c=0;for(let d of new Set(s))a.has(d)&&c++;if(c<i)return{tier:"none",method:"none",score:0};let l=jo(s,o,t);return l>=r.cosineThreshold&&!Go(s,o,t,r.vetoThetaIdf)?{tier:"candidate",method:"idf_cosine",score:l}:{tier:"none",method:"none",score:l}}var Yo=S(()=>{"use strict";zr();Wo();qo()});function $e(n,e){return!!n&&!!e}var en=S(()=>{"use strict"});function _t(n,e,t,r=!1){let s=zt(t);if(s==="")return null;let o=C(e),i=r?"subagent":"main";return(0,Ko.createHash)("sha256").update(Xe([n,o,i,s])).digest("hex").slice(0,32)}function Vo(n,e,t,r){if(t===null)return null;let s=n.prepare("SELECT id, occurrence_count, created_at_epoch, title FROM observations WHERE project = ? AND title_norm_key = ? ORDER BY created_at_epoch ASC, id ASC");try{for(let o of He(s,e,t)){let i=o;if(r===void 0||Qt(r,i.title))return i}return null}finally{s.finalize()}}function Jo(n,e,t){let r=[...new Set(Ee(t))],s=n.prepare("INSERT INTO token_df (project, token, df) VALUES (?, ?, 1) ON CONFLICT(project, token) DO UPDATE SET df = df + 1");for(let o of r)s.run(e,o);n.prepare("INSERT INTO dedup_meta (project, doc_count) VALUES (?, 1) ON CONFLICT(project) DO UPDATE SET doc_count = doc_count + 1").run(e)}function zo(n,e){return Qr(n+1,e)}function Qo(n,e){return n.prepare("SELECT doc_count FROM dedup_meta WHERE project = ?").get(e)?.doc_count??0}function Zo(n,e,t){let r=Qo(n,e),s=t===void 0?n.prepare("SELECT token, df FROM token_df WHERE project = ?").all(e):n.prepare("SELECT token, df FROM token_df WHERE project = ? AND token IN (SELECT value FROM json_each(?))").all(e,JSON.stringify([...new Set(t)])),o=new Map(s.map(i=>[i.token,i.df]));return{idfFn:Ho(i=>o.get(i)??0,r),docCount:r}}function ei(n){return n.prepare("INSERT OR IGNORE INTO observation_dedup_candidates (observation_id, duplicate_of_id, project, method, score, status, created_at, created_at_epoch) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")}function ti(n,e,t){return Qo(n,e)>=t}function vc(n,e,t=Number.POSITIVE_INFINITY){return n.transaction(()=>{let r=n.prepare("SELECT COUNT(*) c FROM observations WHERE project = ?").get(e).c;if(r>t)return E.warn("DEDUP",`Skipping dedup backfill for project ${e}: ${r} rows exceeds cap ${t} (MEMINDEX_DEDUP_MAX_BACKFILL_ROWS)`),0;let s=n.prepare("SELECT o.id, o.title, o.agent_id, o.agent_type, s.platform_source FROM observations o LEFT JOIN sdk_sessions s ON s.memory_session_id = o.memory_session_id WHERE o.project = ?").all(e),o=n.prepare("UPDATE observations SET title_norm_key = ? WHERE id = ?"),i=n.prepare("INSERT INTO token_df (project, token, df) VALUES (?, ?, ?)"),a=new Map;for(let c of s){o.run(_t(e,c.platform_source,c.title,$e(c.agent_id,c.agent_type)),c.id);for(let l of new Set(Ee(c.title)))a.set(l,(a.get(l)??0)+1)}n.prepare("DELETE FROM token_df WHERE project = ?").run(e);for(let[c,l]of a)i.run(e,c,l);return n.prepare("INSERT INTO dedup_meta (project, doc_count, last_rebuild_doc_count, deleted_since_rebuild) VALUES (?, ?, ?, 0) ON CONFLICT(project) DO UPDATE SET doc_count = excluded.doc_count, last_rebuild_doc_count = excluded.last_rebuild_doc_count, deleted_since_rebuild = 0").run(e,s.length,s.length),s.length}).immediate()}function Cc(n,e,t){let r=Math.trunc(t.maxBackfillRows),s=Number.isSafeInteger(r)&&r<Number.MAX_SAFE_INTEGER?Math.max(0,r)+1:-1,o=n.prepare("SELECT id, title FROM observations WHERE project = ? AND title IS NOT NULL ORDER BY id ASC LIMIT ?").all(e,s);if(o.length<2)return 0;if(o.length>t.maxBackfillRows)return E.warn("DEDUP",`Skipping dedup sweep for project ${e}: more than ${t.maxBackfillRows} rows`),0;let{idfFn:i,docCount:a}=Zo(n,e),c={cosineThreshold:t.cosineThreshold,vetoThetaIdf:zo(t.idfVetoDf,a),minSharedTokens:t.minSharedTokens},l=o.map(N=>new Set(Ee(N.title))),d=new Map;for(let N of l)for(let v of N)d.set(v,(d.get(v)??0)+1);let u=Math.max(2,Math.ceil(Math.sqrt(o.length))*4),m=new Map;l.forEach((N,v)=>{for(let h of N){let g=d.get(h);if(g<2||g>u)continue;let T=m.get(h);T||(T=[],m.set(h,T)),T.push(v)}});let p=ei(n),_=new Date().toISOString(),f=Date.now(),O=0,I=new Map;for(let N=0;N<o.length;N++){I.clear();for(let v of l[N]){let h=m.get(v);if(h)for(let g of h)g>N&&I.set(g,(I.get(g)??0)+1)}for(let[v,h]of I){if(h<t.minSharedTokens)continue;let g=Zr(o[N].title,o[v].title,i,c);g.tier==="candidate"&&(O+=p.run(o[v].id,o[N].id,e,g.method,g.score,"pending",_,f).changes)}}return O}function ri(n,e){return n.prepare("SELECT DISTINCT project FROM observations").all().map(r=>r.project).map(r=>{let s=vc(n,r,e.maxBackfillRows),o=Cc(n,r,e);return{project:r,docs:s,candidates:o}})}function ni(n,e,t,r,s){if(!r)return 0;let o=n.prepare("SELECT id, title FROM observations WHERE project = ? AND id != ? AND title IS NOT NULL ORDER BY created_at_epoch DESC, id DESC LIMIT ?").all(e,t,s.maxScan);if(o.length===0)return 0;let i=new Set(Ee(r));for(let _ of o)for(let f of Ee(_.title))i.add(f);let{idfFn:a,docCount:c}=Zo(n,e,i),l={cosineThreshold:s.cosineThreshold,vetoThetaIdf:zo(s.idfVetoDf,c),minSharedTokens:s.minSharedTokens};o.length===s.maxScan&&E.debug("DEDUP",`Tier-1 scan hit MAX_SCAN=${s.maxScan} for project ${e}; older rows covered by dedup-scan`);let d=ei(n),u=new Date().toISOString(),m=Date.now(),p=0;for(let _ of o){let f=Zr(r,_.title,a,l);f.tier==="candidate"&&(p+=d.run(t,_.id,e,f.method,f.score,"pending",u,m).changes)}return p}var Ko,si=S(()=>{"use strict";Ko=require("crypto");Kt();Jt();zr();$o();Yo();w();Se();en()});function oi(n,e,t,r,s,o=Date.now()){let i=o-r,a=s!==void 0?"up.session_db_id = ?":"up.content_session_id = ?",c=s??e;return n.prepare(`
    SELECT
      up.*,
      s.memory_session_id,
      s.project,
      COALESCE(s.platform_source, '${b}') as platform_source
    FROM user_prompts up
    JOIN sdk_sessions s ON up.session_db_id = s.id
    WHERE ${a}
      AND up.prompt_text = ?
      AND up.created_at_epoch >= ?
    ORDER BY up.created_at_epoch DESC
    LIMIT 1
  `).get(c,t,i)??void 0}var ii=S(()=>{"use strict";Se()});function li(n,e={}){e.escaped&&(n=n.replace(/&lt;(\/?private\b.*?)&gt;/gis,(p,_)=>`<${_}>`));let t=p=>e.anyCase?p.toLowerCase():p,r=Object.fromEntries(tn.map(p=>[p,0]));if(!n.includes("<"))return{text:n,counts:r,total:0};let s=n.length,o=-1,i=new Map,a=[],c=0,l=0;for(;l<s;){if(n.charCodeAt(l)!==60){l+=1;continue}ci.lastIndex=l;let p=ci.exec(n);if(p){let f=t(p[1]),O=i.get(f),I=O&&O.head<O.items.length?O.items[O.head]:void 0;I&&l>=I.attrEnd&&(O.head+=1,a.push([I.start,l+p[0].length]),r[f]+=1,c+=1),l+=p[0].length;continue}ai.lastIndex=l;let _=ai.exec(n);if(_&&Lc.has(t(_[1]))){let f=t(_[1]),O=l+_[0].length;if(O>o){let v=n.indexOf(">",O);o=v===-1?s:v}let I={start:l,attrEnd:o},N=i.get(f);N?N.items.push(I):i.set(f,{items:[I],head:0}),l=O;continue}l+=1}if(e.failClosed){let p=i.get("private");for(let _ of p?.items.slice(p.head)??[])a.push([_.start,s]),r.private+=1,c+=1}a.sort((p,_)=>p[0]-_[0]);let d=e.replacement??"",u="",m=0;for(let[p,_]of a)p>m&&(u+=n.slice(m,p)),_>m&&(d&&(u+=d),m=_);return u+=n.slice(m),{text:u,counts:r,total:c}}var tn,Lc,ai,ci,di=S(()=>{"use strict";tn=["private","memindex-context","agent-mem-context","system_instruction","system-instruction","persisted-output","system-reminder"],Lc=new Set(tn),ai=/<([A-Za-z_][A-Za-z0-9_-]*)/y,ci=/<\/([A-Za-z_][A-Za-z0-9_-]*)\s*>/y});function Mc(n,e={}){let{text:t,counts:r,total:s}=li(n);return s>ui&&E.warn("SYSTEM","tag count exceeds limit",void 0,{tagCount:s,maxAllowed:ui,contentLength:n.length}),{stripped:e.redact===!1?t.trim():et(t.trim(),Ct()).redacted,counts:r}}function Zt(n){return Mc(n).stripped}var ui,wc,xp,Up,rn=S(()=>{"use strict";w();Lt();di();ui=100;wc=["task-notification"],xp=new RegExp(`^\\s*<(${wc.join("|")})\\b[^>]*>(?:(?!<\\1\\b|</\\1\\b)[\\s\\S])*</\\1>\\s*$`),Up=256*1024});function pt(n){let e=Zt(n).trim();return e.length<=nn?e:(E.debug("DB","Truncated stored prompt text to the configured cap",{originalLength:e.length,storedLength:nn}),`${e.slice(0,nn-1)}\u2026`)}var nn,sn,_i=S(()=>{"use strict";rn();w();nn=4e3,sn="[media prompt]"});function Ae(n){return n.replace(/\\/g,"/").replace(/\/+/g,"/").replace(/\/+$/,"").replace(/^\.\//,"")}function on(n,e){let t=Ae(n),r=Ae(e);if(t.startsWith(r+"/"))return!t.slice(r.length+1).includes("/");let s=r.split("/"),o=t.split("/");if(o.length<2)return r===""||r===".";let i=o.slice(0,-1).join("/"),a=o[o.length-1],c=/^([A-Za-z]:)?\//;if(!c.test(r)&&c.test(t)&&r!==""&&i.endsWith("/"+r))return a!=="";if(r.endsWith("/"+i)||r===i)return!a.includes("/");for(let l=0;l<s.length;l++)if(s.slice(l).join("/")===i)return!0;return!1}var pi=S(()=>{"use strict"});var ln,an,cn,Ei,mi,Et,mt,fi,gi=S(()=>{"use strict";ln=require("bun:sqlite");z();w();pi();Se();Xr();st();Yt();Jt();an="\\p{Script=Han}\\u31F0-\\u31FF\\uFF66-\\uFF9F\\u0E00-\\u0EFF\\u1000-\\u109F\\u1780-\\u17FF\\u3040-\\u30FF\\u3100-\\u318F\\u3400-\\u4DBF\\u4E00-\\u9FFF\\uAC00-\\uD7AF\\uF900-\\uFAFF",cn="unicode61",Ei=["observations_ai","observations_ad","observations_au"],mi=["session_summaries_ai","session_summaries_ad","session_summaries_au"],Et=`
  CREATE TRIGGER IF NOT EXISTS observations_ai AFTER INSERT ON observations BEGIN
    INSERT INTO observations_fts(rowid, title, subtitle, narrative, text, facts, concepts)
    VALUES (new.id, new.title, new.subtitle, new.narrative, new.text, new.facts, new.concepts);
  END;

  CREATE TRIGGER IF NOT EXISTS observations_ad AFTER DELETE ON observations BEGIN
    INSERT INTO observations_fts(observations_fts, rowid, title, subtitle, narrative, text, facts, concepts)
    VALUES('delete', old.id, old.title, old.subtitle, old.narrative, old.text, old.facts, old.concepts);
  END;

  CREATE TRIGGER IF NOT EXISTS observations_au
  AFTER UPDATE OF title, subtitle, narrative, text, facts, concepts ON observations BEGIN
    INSERT INTO observations_fts(observations_fts, rowid, title, subtitle, narrative, text, facts, concepts)
    VALUES('delete', old.id, old.title, old.subtitle, old.narrative, old.text, old.facts, old.concepts);
    INSERT INTO observations_fts(rowid, title, subtitle, narrative, text, facts, concepts)
    VALUES (new.id, new.title, new.subtitle, new.narrative, new.text, new.facts, new.concepts);
  END;
`,mt=`
  CREATE TRIGGER IF NOT EXISTS session_summaries_ai AFTER INSERT ON session_summaries BEGIN
    INSERT INTO session_summaries_fts(rowid, request, investigated, learned, completed, next_steps, notes)
    VALUES (new.id, new.request, new.investigated, new.learned, new.completed, new.next_steps, new.notes);
  END;

  CREATE TRIGGER IF NOT EXISTS session_summaries_ad AFTER DELETE ON session_summaries BEGIN
    INSERT INTO session_summaries_fts(session_summaries_fts, rowid, request, investigated, learned, completed, next_steps, notes)
    VALUES('delete', old.id, old.request, old.investigated, old.learned, old.completed, old.next_steps, old.notes);
  END;

  CREATE TRIGGER IF NOT EXISTS session_summaries_au
  AFTER UPDATE OF request, investigated, learned, completed, next_steps, notes ON session_summaries BEGIN
    INSERT INTO session_summaries_fts(session_summaries_fts, rowid, request, investigated, learned, completed, next_steps, notes)
    VALUES('delete', old.id, old.request, old.investigated, old.learned, old.completed, old.next_steps, old.notes);
    INSERT INTO session_summaries_fts(rowid, request, investigated, learned, completed, next_steps, notes)
    VALUES (new.id, new.request, new.investigated, new.learned, new.completed, new.next_steps, new.notes);
  END;
`,fi=class n{db;constructor(e=bt,t={}){e instanceof ln.Database?this.db=e:(Rt(F),this.db=new ln.Database(e)),Ue(this.db,ae),t.readOnly||Ut(this.db),this._fts5Available=this.isFts5Available(),t.readOnly||this.ensureFTSTables()}_fts5Available;ensureFTSTables(){let e=this.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE '%_fts'").all(),t=e.some(o=>o.name==="observations_fts"),r=e.some(o=>o.name==="session_summaries_fts");if(t&&r&&this.hasAllFtsTriggers(Ei)&&this.hasAllFtsTriggers(mi))return;if(!this.isFts5Available()){E.warn("DB","FTS5 not available on this platform \u2014 skipping FTS table creation (search uses ChromaDB)");return}let s=t&&r;E.info("DB",s?"Converging FTS5 indexes and recreating missing sync triggers":"Creating FTS5 tables");try{this.db.transaction(()=>{bs(this.db,ae,xt);let o=this.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE '%_fts'").all(),i=!o.some(d=>d.name==="observations_fts"),a=!o.some(d=>d.name==="session_summaries_fts"),c=!i&&!this.hasAllFtsTriggers(Ei),l=!a&&!this.hasAllFtsTriggers(mi);this.createFTSTablesAndTriggers(i,a),c&&(this.rebuildFtsIndex("observations_fts"),this.db.run(Et)),l&&(this.rebuildFtsIndex("session_summaries_fts"),this.db.run(mt))}).immediate(),E.info("DB",s?"FTS5 indexes converged and sync triggers recreated":"FTS5 tables created successfully")}catch(o){if(o instanceof nt)throw o;this._fts5Available=!1,E.warn("DB","FTS5 table creation failed \u2014 search will use ChromaDB and LIKE queries",{},o instanceof Error?o:void 0)}}hasAllFtsTriggers(e){let t=e.map(()=>"?").join(", ");return this.db.prepare(`SELECT name FROM sqlite_master WHERE type='trigger' AND name IN (${t})`).all(...e).length===e.length}rebuildFtsIndex(e){this.db.run(`INSERT INTO ${e}(${e}) VALUES('rebuild')`)}isFts5Available(){try{return this.db.run("CREATE VIRTUAL TABLE temp._fts5_probe USING fts5(test_column)"),this.db.run("DROP TABLE temp._fts5_probe"),!0}catch(e){return E.debug("DB","FTS5 probe failed \u2014 FTS5 unavailable on this platform",void 0,e instanceof Error?e:new Error(String(e))),!1}}canReadFtsIndex(e){try{return this.db.prepare(`SELECT rowid FROM ${e} WHERE ${e} MATCH ? LIMIT 0`).all('"fts_read_probe"'),!0}catch{return!1}}createFTSTablesAndTriggers(e,t){e&&(this.db.run(`
        CREATE VIRTUAL TABLE IF NOT EXISTS observations_fts USING fts5(
          title,
          subtitle,
          narrative,
          text,
          facts,
          concepts,
          content='observations',
          content_rowid='id',
          tokenize='${cn}'
        );
      `),this.db.run(`
        INSERT INTO observations_fts(rowid, title, subtitle, narrative, text, facts, concepts)
        SELECT id, title, subtitle, narrative, text, facts, concepts
        FROM observations;
      `),this.db.run(Et)),t&&(this.db.run(`
        CREATE VIRTUAL TABLE IF NOT EXISTS session_summaries_fts USING fts5(
          request,
          investigated,
          learned,
          completed,
          next_steps,
          notes,
          content='session_summaries',
          content_rowid='id',
          tokenize='${cn}'
        );
      `),this.db.run(`
        INSERT INTO session_summaries_fts(rowid, request, investigated, learned, completed, next_steps, notes)
        SELECT id, request, investigated, learned, completed, next_steps, notes
        FROM session_summaries;
      `),this.db.run(mt))}buildFilterClause(e,t,r="o"){let s=[],o=le(e);if(o.length>0){let i=se(r,o,{includeMerged:!0});s.push(i.sql),t.push(...i.params)}if(e.platformSource&&(s.push(`COALESCE(NULLIF((SELECT s2.platform_source FROM sdk_sessions s2 WHERE s2.memory_session_id = ${r}.memory_session_id), ''), '${b}') = ?`),t.push(C(e.platformSource))),e.type)if(Array.isArray(e.type)){let i=e.type.map(()=>"?").join(",");s.push(`${r}.type IN (${i})`),t.push(...e.type)}else s.push(`${r}.type = ?`),t.push(e.type);if(e.dateRange){let{start:i,end:a}=e.dateRange;i!=null&&i!==""&&(s.push(`${r}.created_at_epoch >= ?`),t.push(de(i,"start"))),a!=null&&a!==""&&(s.push(`${r}.created_at_epoch <= ?`),t.push(de(a,"end")))}if(e.concepts){let i=Array.isArray(e.concepts)?e.concepts:[e.concepts],a=`${r}.concepts`,c=`CASE WHEN json_valid(${a}) THEN CASE
        WHEN json_type(${a}) = 'array' THEN ${a}
        WHEN json_type(${a}) = 'text' THEN json_array(json_extract(${a}, '$'))
        ELSE json_array(${a}) END ELSE json_array(${a}) END`,l=i.map(()=>`EXISTS (SELECT 1 FROM json_each(${c}) WHERE type = 'text' AND value = ?)`);l.length>0&&(s.push(`(${l.join(" OR ")})`),t.push(...i))}if(e.files){let i=Array.isArray(e.files)?e.files:[e.files],a=r==="s"?"files_edited":"files_modified",c=i.map(()=>`(
          EXISTS (SELECT 1 FROM json_each(${n.fileArrayJson(`${r}.files_read`)}) WHERE type = 'text' AND replace(value, '\\', '/') LIKE ? ESCAPE '\\')
          OR EXISTS (SELECT 1 FROM json_each(${n.fileArrayJson(`${r}.${a}`)}) WHERE type = 'text' AND replace(value, '\\', '/') LIKE ? ESCAPE '\\')
        )`);c.length>0&&(s.push(`(${c.join(" OR ")})`),i.forEach(l=>{let d=l.replace(/\\/g,"/").replace(/[\\%_]/g,"\\$&");t.push(`%${d}%`,`%${d}%`)}))}return s.length>0?s.join(" AND "):""}static UNSEGMENTED_SCRIPT=new RegExp(`[${an}]`,"u");static UNSEGMENTED_RUN=new RegExp(`[${an}]+|[^\\s${an}]+`,"gu");static MAX_SUBSTRING_TERMS=500;static substringTerms(e){let t=new Set;for(let r of e.matchAll(n.UNSEGMENTED_RUN))if(t.add(r[0]),t.size>=n.MAX_SUBSTRING_TERMS)break;return[...t]}static buildSubstringClause(e,t,r="AND"){let s=n.substringTerms(e);s.length===0&&s.push(e);let o=[];return{clause:`(${s.map(a=>{let c=`%${a.replace(/[\\%_]/g,"\\$&")}%`;for(let l=0;l<t.length;l+=1)o.push(c);return`(${t.map(l=>`${l} LIKE ? ESCAPE '\\'`).join(" OR ")})`}).join(` ${r} `)})`,params:o,termCount:s.length}}static MIN_ANY_TERM_TOKENS=3;static buildFTSMatchQuery(e){let t=(e.match(/\S+/g)??[]).filter(r=>/[\p{L}\p{N}]/u.test(r));return t.length===0?`"${e.replace(/"/g,'""')}"`:t.map(r=>`"${r.replace(/"/g,'""')}"`).join(" AND ")}vocabLookups=new Map;buildFTSAnyTermQuery(e,t){let r=(e.match(/\S+/g)??[]).filter(l=>/[\p{L}\p{N}]/u.test(l));if(r.length<n.MIN_ANY_TERM_TOKENS)return null;let s=new Set,o=r.filter(l=>{let d=l.toLowerCase();return s.has(d)?!1:(s.add(d),!0)}),i=this.termDocFrequency(t),a=[...e].length,c;if(!i)c=o.slice(0,40);else if(a<600){let l=a<200?40:60,d=Math.max(i.total*.3,2),u=o.map(_=>{let f=_.match(/[\p{L}\p{N}]+/gu)??[];return{token:_,rows:f.length?Math.min(...f.map(O=>i.rows(O.toLowerCase().normalize("NFD").replace(new RegExp("\\p{Mn}","gu"),"")))):0}}),m=u.filter(_=>_.rows<d);m.length>l&&m.sort((_,f)=>_.rows-f.rows);let p=m.slice(0,l);if(c=p.map(_=>_.token),!p.some(_=>_.rows>0)){let _=0;for(let{token:f,rows:O}of u.filter(I=>I.rows>=d).sort((I,N)=>I.rows-N.rows)){if(c.length===l)break;let I=/[^\x00-\x7F]/.test(f)?i.total:O;_+I>1024||(c.push(f),_+=I)}}}else{let l=Math.max(i.total*.02,2),d=this.indexedQueryWords(e);if(c=d===null?o.slice(0,40):[],d!==null){let u=new Set(d.filter(m=>[...m].length>=3));for(let m of u){let p=i.rows(m);if(p>0&&p<l&&(c.push(m),c.length===40))break}}}return c.length===0?null:c.map(l=>`"${l.replace(/"/g,'""')}"`).join(" OR ")}termDocFrequency(e){if(!this.vocabLookups.has(e)){let r=null;try{this.db.run(`CREATE VIRTUAL TABLE IF NOT EXISTS temp.${e}_vocab USING fts5vocab(main, '${e}', 'row')`),r=this.db.prepare(`SELECT doc FROM temp.${e}_vocab WHERE term = ?`)}catch(s){E.debug("DB","FTS vocabulary unavailable; capping fallback terms without frequencies",{ftsTable:e},s instanceof Error?s:void 0)}this.vocabLookups.set(e,r)}let t=this.vocabLookups.get(e);if(!t)return null;try{let r=e==="observations_fts"?"observations":"session_summaries",s=this.db.prepare(`SELECT count(*) AS n FROM ${r}`).get().n,o=new Map;return{total:s,rows:i=>{let a=o.get(i);return a===void 0&&(a=t.get(i)?.doc??0,o.set(i,a)),a}}}catch(r){return E.debug("DB","FTS vocabulary lookup failed; capping fallback terms without frequencies",{ftsTable:e},r instanceof Error?r:void 0),this.vocabLookups.set(e,null),null}}queryWordReader;indexedQueryWords(e){try{this.queryWordReader===void 0&&(this.db.run(`CREATE VIRTUAL TABLE IF NOT EXISTS temp._any_term_words
          USING fts5(text, content='', tokenize='${cn}')`),this.db.run(`CREATE VIRTUAL TABLE IF NOT EXISTS temp._any_term_words_vocab
          USING fts5vocab(temp, '_any_term_words', 'instance')`),this.queryWordReader={clear:this.db.prepare("INSERT INTO temp._any_term_words(_any_term_words) VALUES ('delete-all')"),insert:this.db.prepare("INSERT INTO temp._any_term_words(rowid, text) VALUES (1, ?)"),read:this.db.prepare("SELECT term FROM temp._any_term_words_vocab ORDER BY offset")});let t=this.queryWordReader;return t?this.db.transaction(()=>{t.insert.run(e);let r=t.read.all().map(s=>s.term);return t.clear.run(),r})():null}catch(t){return this.queryWordReader=null,E.debug("DB","FTS5 query tokenizer unavailable; any-term queries are capped without frequencies",{},t instanceof Error?t:void 0),null}}buildOrderClause(e="relevance",t=!0,r="observations_fts"){switch(e){case"relevance":return t?`ORDER BY ${r}.rank ASC`:"ORDER BY o.created_at_epoch DESC";case"date_desc":return"ORDER BY o.created_at_epoch DESC, o.id DESC";case"date_asc":return"ORDER BY o.created_at_epoch ASC, o.id ASC";default:return"ORDER BY o.created_at_epoch DESC"}}searchObservationsBySubstring(e,t,r,s,o){let i=n.buildSubstringClause(e,["o.title","o.subtitle","o.narrative","o.text","o.facts","o.concepts"]),a=[],c=this.buildFilterClause(t,a,"o"),l=`
      SELECT o.*, o.discovery_tokens
      FROM observations o
      WHERE ${i.clause}
      ${c?"AND "+c:""}
      ${this.buildOrderClause(r,!1)}
      LIMIT ? OFFSET ?
    `;return this.db.prepare(l).all(...i.params,...a,s,o)}searchSessionsBySubstring(e,t,r,s,o){let i=n.buildSubstringClause(e,["s.request","s.investigated","s.learned","s.completed","s.next_steps","s.notes"]),a={...t};delete a.type,delete a.concepts;let c=[],l=this.buildFilterClause(a,c,"s"),d=r==="date_asc"?"ORDER BY s.created_at_epoch ASC, s.id ASC":"ORDER BY s.created_at_epoch DESC, s.id DESC",u=`
      SELECT s.*, s.discovery_tokens
      FROM session_summaries s
      WHERE ${i.clause}
      ${l?"AND "+l:""}
      ${d}
      LIMIT ? OFFSET ?
    `;return this.db.prepare(u).all(...i.params,...c,s,o)}searchObservations(e,t={}){let r=[],{limit:s=50,offset:o=0,orderBy:i="relevance",skipSubstringFallback:a=!1,...c}=t;if(!e){let l=this.buildFilterClause(c,r,"o");if(!l)return[];let d=this.buildOrderClause(i,!1),u=`
        SELECT o.*, o.discovery_tokens
        FROM observations o
        WHERE ${l}
        ${d}
        LIMIT ? OFFSET ?
      `;return r.push(s,o),this.db.prepare(u).all(...r)}if(n.UNSEGMENTED_SCRIPT.test(e))return this.searchObservationsBySubstring(e,c,i,s,o);if(this._fts5Available||this.canReadFtsIndex("observations_fts")){let l=this.buildFilterClause(c,r,"o"),d=this.buildOrderClause(i,!0,"observations_fts"),u=`
        SELECT o.*, o.discovery_tokens
        FROM observations o
        JOIN observations_fts ON observations_fts.rowid = o.id
        WHERE observations_fts MATCH ?
        ${l?"AND "+l:""}
        ${d}
        LIMIT ? OFFSET ?
      `;r.unshift(n.buildFTSMatchQuery(e));let m;try{m=this.db.prepare(u).all(...r,s,o)}catch(p){throw E.warn("DB","FTS5 observation search failed",{},p instanceof Error?p:void 0),p}if(m.length>0||o>0&&this.db.prepare(u).all(...r,1,0).length>0)return m;if(!a){let p=this.searchObservationsBySubstring(e,c,i,s,o);return p.length>0||o>0&&this.searchObservationsBySubstring(e,c,i,1,0).length>0?p:this.searchFtsAnyTerm(u,e,r,s,o,"observations_fts")??p}return this.searchFtsAnyTerm(u,e,r,s,o,"observations_fts")??[]}return this.searchObservationsBySubstring(e,c,i,s,o)}searchSessions(e,t={}){let r=[],{limit:s=50,offset:o=0,orderBy:i="relevance",skipSubstringFallback:a=!1,...c}=t;if(!e){let l={...c};delete l.type,delete l.concepts;let d=this.buildFilterClause(l,r,"s");if(!d)return[];let m=`
        SELECT s.*, s.discovery_tokens
        FROM session_summaries s
        WHERE ${d}
        ${i==="date_asc"?"ORDER BY s.created_at_epoch ASC, s.id ASC":"ORDER BY s.created_at_epoch DESC, s.id DESC"}
        LIMIT ? OFFSET ?
      `;return r.push(s,o),this.db.prepare(m).all(...r)}if(n.UNSEGMENTED_SCRIPT.test(e))return this.searchSessionsBySubstring(e,c,i,s,o);if(this._fts5Available||this.canReadFtsIndex("session_summaries_fts")){let l={...c};delete l.type,delete l.concepts;let d=this.buildFilterClause(l,r,"s"),u=i==="date_asc"?"ORDER BY s.created_at_epoch ASC, s.id ASC":i==="date_desc"?"ORDER BY s.created_at_epoch DESC, s.id DESC":"ORDER BY session_summaries_fts.rank ASC",m=`
        SELECT s.*, s.discovery_tokens
        FROM session_summaries s
        JOIN session_summaries_fts ON session_summaries_fts.rowid = s.id
        WHERE session_summaries_fts MATCH ?
        ${d?"AND "+d:""}
        ${u}
        LIMIT ? OFFSET ?
      `;r.unshift(n.buildFTSMatchQuery(e));let p;try{p=this.db.prepare(m).all(...r,s,o)}catch(_){throw E.warn("DB","FTS5 session search failed",{},_ instanceof Error?_:void 0),_}if(p.length>0||o>0&&this.db.prepare(m).all(...r,1,0).length>0)return p;if(!a){let _=this.searchSessionsBySubstring(e,c,i,s,o);return _.length>0||o>0&&this.searchSessionsBySubstring(e,c,i,1,0).length>0?_:this.searchFtsAnyTerm(m,e,r,s,o,"session_summaries_fts")??_}return this.searchFtsAnyTerm(m,e,r,s,o,"session_summaries_fts")??[]}return this.searchSessionsBySubstring(e,c,i,s,o)}searchFtsAnyTerm(e,t,r,s,o,i){let a=this.buildFTSAnyTermQuery(t,i);if(!a)return null;let c=[a,...r.slice(1)],l=this.db.prepare(e).all(...c,s,o);return l.length>0||o>0&&this.db.prepare(e).all(...c,1,0).length>0?l:null}findByConcept(e,t={}){let r=[],{limit:s=50,offset:o=0,orderBy:i="date_desc",...a}=t,c={...a,concepts:e},l=this.buildFilterClause(c,r,"o"),d=this.buildOrderClause(i,!1),u=`
      SELECT o.*, o.discovery_tokens
      FROM observations o
      WHERE ${l}
      ${d}
      LIMIT ? OFFSET ?
    `;return r.push(s,o),this.db.prepare(u).all(...r)}hasDirectChildFile(e,t){let r=s=>{if(!s)return!1;try{let o=JSON.parse(s);if(Array.isArray(o))return o.some(i=>typeof i=="string"&&on(i,t))}catch(o){E.debug("DB",`Failed to parse files JSON for observation ${e.id}`,void 0,o instanceof Error?o:void 0)}return!1};return r(e.files_modified)||r(e.files_read)}hasDirectChildFileSession(e,t){let r=s=>{if(!s)return!1;try{let o=JSON.parse(s);if(Array.isArray(o))return o.some(i=>typeof i=="string"&&on(i,t))}catch(o){E.debug("DB",`Failed to parse files JSON for session summary ${e.id}`,void 0,o instanceof Error?o:void 0)}return!1};return r(e.files_read)||r(e.files_edited)}static filePathPatterns(e,t){if(t&&Ae(e)===".")return["%"];let r=c=>c.replace(/[\\%_]/g,"\\$&"),s=[e,Ae(e),Ae(e).replaceAll("/","\\")],o=[...new Set(s)].map(c=>`%${r(c)}%`);if(!t||!/^([A-Za-z]:)?[\\/]/.test(e))return o;let i=Ae(e).split("/").filter(c=>c.length>0),a=/^[A-Za-z]:$/.test(i[0]??"")?1:0;for(let c=a;c<i.length;c+=1){let l=i.slice(c);for(let d of["/","\\"]){let u=l.join(d)+d;o.push(`${r(u)}%`,`${r("."+d+u)}%`)}}return o}static fileArrayJson(e){return`CASE WHEN json_valid(${e}) THEN CASE WHEN json_type(${e}) = 'array' THEN ${e} ELSE '[]' END ELSE '[]' END`}static jsonArrayLikeClause(e,t){let r=Array.from({length:t},()=>"type = 'text' AND value LIKE ? ESCAPE '\\'").join(" OR ");return`(${e.map(s=>`EXISTS (SELECT 1 FROM json_each(${n.fileArrayJson(s)}) WHERE ${r})`).join(" OR ")})`}findByFile(e,t={},r){let s=r?.includeIds,o=s!==void 0;if(o&&s.length===0)return{observations:[],sessions:[]};let i=r?.excludeIds,a=i!==void 0&&i.length>0,c=r!==void 0,l=[],{limit:d=50,offset:u=0,orderBy:m="date_desc",isFolder:p=!1,..._}=t;delete _.files;let f=p||o?"":"LIMIT ? OFFSET ?",O=n.filePathPatterns(e,p),I=this.buildFilterClause(_,l,"o"),N=[];o&&(N.push("o.id IN (SELECT value FROM json_each(?))"),l.push(JSON.stringify(s))),a&&(N.push("o.id NOT IN (SELECT value FROM json_each(?))"),l.push(JSON.stringify(i))),l.push(...O,...O);let v=[I,...N,n.jsonArrayLikeClause(["o.files_read","o.files_modified"],O.length)].filter(Boolean).join(" AND "),h=`${this.buildOrderClause(m,!1)}, o.id ${m==="date_asc"?"ASC":"DESC"}`,g=`
      SELECT o.*, o.discovery_tokens
      FROM observations o
      WHERE ${v}
      ${h}
      ${f}
    `;!p&&!o&&l.push(d,u);let T=this.db.prepare(g);if(o)return{observations:T.all(...l).filter(W=>!p||this.hasDirectChildFile(W,e)),sessions:[]};let A=p?Vr(T,l,P=>this.hasDirectChildFile(P,e),{limit:d,offset:u}):T.all(...l);if(c)return{observations:A,sessions:[]};let R=[],U={..._};delete U.type;let D=[],k=le(U);if(k.length>0){let P=se("s",k,{includeMerged:!0});D.push(P.sql),R.push(...P.params)}if(U.platformSource&&(D.push(`COALESCE(NULLIF((SELECT s2.platform_source FROM sdk_sessions s2 WHERE s2.memory_session_id = s.memory_session_id), ''), '${b}') = ?`),R.push(C(U.platformSource))),U.dateRange){let{start:P,end:W}=U.dateRange;P!=null&&P!==""&&(D.push("s.created_at_epoch >= ?"),R.push(de(P,"start"))),W!=null&&W!==""&&(D.push("s.created_at_epoch <= ?"),R.push(de(W,"end")))}D.push(n.jsonArrayLikeClause(["s.files_read","s.files_edited"],O.length)),R.push(...O,...O);let q=`
      SELECT s.*, s.discovery_tokens
      FROM session_summaries s
      WHERE ${D.join(" AND ")}
      ORDER BY s.created_at_epoch ${m==="date_asc"?"ASC":"DESC"}
      ${f}
    `;p||R.push(d,u);let V=this.db.prepare(q),B=p?Vr(V,R,P=>this.hasDirectChildFileSession(P,e),{limit:d,offset:u}):V.all(...R);return{observations:A,sessions:B}}findByType(e,t={}){let r=[],{limit:s=50,offset:o=0,orderBy:i="date_desc",...a}=t,c={...a,type:e},l=this.buildFilterClause(c,r,"o"),d=this.buildOrderClause(i,!1),u=`
      SELECT o.*, o.discovery_tokens
      FROM observations o
      WHERE ${l}
      ${d}
      LIMIT ? OFFSET ?
    `;return r.push(s,o),this.db.prepare(u).all(...r)}searchUserPrompts(e,t={}){let r=[],{limit:s=20,offset:o=0,orderBy:i="relevance",...a}=t,c=[],l=le(a);if(l.length>0){let p=se("s",l,{includeMerged:!1});c.push(p.sql),r.push(...p.params)}if(a.platformSource&&(c.push(`COALESCE(NULLIF(s.platform_source, ''), '${b}') = ?`),r.push(C(a.platformSource))),a.dateRange){let{start:p,end:_}=a.dateRange;p!=null&&p!==""&&(c.push("up.created_at_epoch >= ?"),r.push(de(p,"start"))),_!=null&&_!==""&&(c.push("up.created_at_epoch <= ?"),r.push(de(_,"end")))}if(!e){if(c.length===0)return[];let p=`WHERE ${c.join(" AND ")}`,f=`
        SELECT
          up.*,
          s.project,
          s.memory_session_id,
          COALESCE(NULLIF(s.platform_source, ''), '${b}') as platform_source
        FROM user_prompts up
        JOIN sdk_sessions s ON up.session_db_id = s.id
        ${p}
        ${i==="date_asc"?"ORDER BY up.created_at_epoch ASC, up.id ASC":"ORDER BY up.created_at_epoch DESC, up.id DESC"}
        LIMIT ? OFFSET ?
      `;return r.push(s,o),this.db.prepare(f).all(...r)}if(i!=="date_asc"&&i!=="date_desc")return this.searchUserPromptsByRelevance(e,c,r,s,o);let d=i==="date_asc"?"ORDER BY up.created_at_epoch ASC, up.id ASC":"ORDER BY up.created_at_epoch DESC, up.id DESC",u=(p,_,f)=>{let O=n.buildSubstringClause(e,["up.prompt_text"],p),I=[...c,O.clause],N=[...r,...O.params,_,f],v=`WHERE ${I.join(" AND ")}`,h=`
        SELECT
          up.*,
          s.project,
          s.memory_session_id,
          COALESCE(NULLIF(s.platform_source, ''), '${b}') as platform_source
        FROM user_prompts up
        JOIN sdk_sessions s ON up.session_db_id = s.id
        ${v}
        ${d}
        LIMIT ? OFFSET ?
      `;return{rows:this.db.prepare(h).all(...N),termCount:O.termCount}},m=u("AND",s,o);return m.rows.length>0||m.termCount<n.MIN_ANY_TERM_TOKENS||o>0&&u("AND",1,0).rows.length>0?m.rows:u("OR",s,o).rows}searchUserPromptsByRelevance(e,t,r,s,o){let i=n.substringTerms(e);i.length===0&&(i=[e]);let a=i.map(h=>`%${h.replace(/[\\%_]/g,"\\$&")}%`),c=t.length>0?`WHERE ${t.join(" AND ")}`:"",l=i.map((h,g)=>g),d=Math.max(0,Number(o)||0),u=Math.max(0,Number(s)||0),m=d+u;if(u===0)return[];let p=h=>this.db.prepare(`
      WITH scope AS MATERIALIZED (
        SELECT up.id, up.created_at_epoch, length(up.prompt_text) AS len,
          ${l.map(g=>`(up.prompt_text LIKE ? ESCAPE '\\') AS m${g}`).join(", ")}
        FROM user_prompts up
        JOIN sdk_sessions s ON up.session_db_id = s.id
        ${c}
      ),
      stats AS (
        SELECT COUNT(*) AS n, AVG(len) AS avg_len, ${l.map(g=>`SUM(m${g}) AS df${g}`).join(", ")}
        FROM scope
      )
      SELECT scope.id, scope.created_at_epoch, scope.len, stats.*,
        ${l.map(g=>`length(up.prompt_text) - length(replace(lower(up.prompt_text), lower(?), '')) AS c${g}`).join(", ")}
      FROM scope
      CROSS JOIN stats
      JOIN user_prompts up ON up.id = scope.id
      WHERE ${l.map(g=>`scope.m${g}`).join(` ${h} `)}
    `).iterate(...a,...r,...i),_=1.2,f=.75,O=i.map(h=>Array.from(h).length),I=(h,g)=>h.score!==g.score?h.score>g.score:h.createdAt!==g.createdAt?h.createdAt>g.createdAt:h.id>g.id,N=h=>{let g=[],T=1,A=null,R=D=>{for(;D>0;){let k=D-1>>1;if(!I(g[k],g[D]))break;[g[k],g[D]]=[g[D],g[k]],D=k}},U=D=>{let k=g.length;for(;;){let q=D*2+1,V=q+1,B=D;if(q<k&&I(g[B],g[q])&&(B=q),V<k&&I(g[B],g[V])&&(B=V),B===D)break;[g[D],g[B]]=[g[B],g[D]],D=B}};for(let D of p(h)){if(!A){let B=D.n;T=D.avg_len||1,A=l.map(P=>Math.log(1+(B-D[`df${P}`]+.5)/(D[`df${P}`]+.5)))}let k=_*(1-f+f*D.len/T),q=l.reduce((B,P)=>{let W=D[`c${P}`]/O[P];return B+A[P]*W*(_+1)/(W+k)},0),V={id:D.id,createdAt:D.created_at_epoch,score:q};g.length<m?(g.push(V),R(g.length-1)):I(V,g[0])&&(g[0]=V,U(0))}return g.sort((D,k)=>k.score-D.score||k.createdAt-D.createdAt||k.id-D.id)},v=()=>{let h=N("AND");h.length===0&&i.length>=n.MIN_ANY_TERM_TOKENS&&(h=N("OR"));let g=h.slice(d,d+u);if(g.length===0)return[];let T=new Map(this.db.prepare(`
        SELECT
          up.*,
          s.project,
          s.memory_session_id,
          COALESCE(NULLIF(s.platform_source, ''), '${b}') as platform_source
        FROM user_prompts up
        JOIN sdk_sessions s ON up.session_db_id = s.id
        WHERE up.id IN (${g.map(()=>"?").join(", ")})
      `).all(...g.map(A=>A.id)).map(A=>[A.id,A]));return g.flatMap(A=>T.get(A.id)??[])};if(this.db.inTransaction)return v();this.db.exec("BEGIN");try{let h=v();return this.db.exec("COMMIT"),h}catch(h){throw this.db.inTransaction&&this.db.exec("ROLLBACK"),h}}close(){this.db.close()}}});var hi,Si=S(()=>{"use strict";hi=`CASE WHEN json_valid(o.concepts) THEN CASE
    WHEN json_type(o.concepts) = 'array' THEN o.concepts
    WHEN json_type(o.concepts) = 'text' THEN json_array(json_extract(o.concepts, '$'))
    ELSE json_array(o.concepts) END ELSE json_array(o.concepts) END`});var Fc={};Ai(Fc,{SessionStore:()=>En,rollupObservationFileLists:()=>Ti,splitTurnDiscoveryTokens:()=>pn});module.exports=yi(Fc);function Ti(n){let e=[],t=[],r=new Set,s=new Set;for(let o of n){for(let i of o.files_read??[])!i||r.has(i)||(r.add(i),e.push(i));for(let i of o.files_modified??[])!i||s.has(i)||(s.add(i),t.push(i))}return{files_read:e,files_edited:t}}function dn(n,e,t,r){n?.start!==void 0&&(t.push(`${e} >= ?`),r.push(de(n.start,"start"))),n?.end!==void 0&&(t.push(`${e} <= ?`),r.push(de(n.end,"end")))}function un(n){let e=Number(n);return Number.isSafeInteger(e)&&e>0?e:void 0}function _n(n){return typeof n.merged_into_project=="string"&&n.merged_into_project?[n.project,n.merged_into_project]:[n.project]}function pn(n,e){return e<=0?[]:Array.from({length:e},(t,r)=>r===0?n:0)}var er,ft,tr,L,kc,Pc,xc,Uc,En,Xc=S(()=>{rs();Pe();er=require("bun:sqlite"),ft=require("crypto"),tr=rr(require("path"),1);zs();z();w();Yt();Xr();to();kr();io();Ro();Do();$t();Fo();be();si();Se();en();ii();_i();rn();st();Jt();gi();Fe();Si();L=n=>typeof n=="object"&&n!==null?JSON.stringify(n):n??null;kc=200,Pc=1e3,xc=56,Uc=57;En=class{db;syncOpsEnabled;statementCache=new Map;constructor(e=bt,t={}){if(this.syncOpsEnabled=t.syncOpsEnabled??!0,e instanceof er.Database?this.db=e:(e!==":memory:"&&Rt(F),this.db=new er.Database(e)),!t.allowSnapshotRecovery)try{Ns(this.db)}catch(s){throw e instanceof er.Database||this.db.close(),s}Ue(this.db,ae),Ut(this.db),K(this.db)<ae&&this.snapshotBeforeBranchSchema(),Rs(this.db,ae,xt),this.initializeSchema(),this.ensureWorkerPortColumn(),this.ensurePromptTrackingColumns(),this.removeSessionSummariesUniqueConstraint(),this.addObservationHierarchicalFields(),this.makeObservationsTextNullable(),this.createUserPromptsTable(),this.ensureDiscoveryTokensColumn(),this.createPendingMessagesTable(),this.renameSessionIdColumns(),this.addFailedAtEpochColumn(),this.addOnUpdateCascadeToForeignKeys(),this.addObservationContentHashColumn(),this.addSessionCustomTitleColumn(),this.addSessionPlatformSourceColumn(),this.addObservationModelColumns(),this.ensureMergedIntoProjectColumns(),this.addObservationSubagentColumns(),this.addObservationsUniqueContentHashIndex(),this.addObservationsMetadataColumn(),this.dropDeadPendingMessagesColumns(),this.ensurePendingMessagesToolUseIdColumn(),this.dropWorkerPidColumn(),this.ensureSDKSessionsPlatformContentIdentity(),this.ensureUserPromptsSessionDbId(),this.ensurePendingMessagesSessionToolUniqueIndex(),this.ensureSyncedAtColumns(),this.ensureSyncOriginColumns(),this.ensureSyncOutbox(),this.ensureSyncEntityLedger(),this.ensureSyncRevisionTextAffinity(),this.initializeSyncHubLaunchBaseline(),this.normalizeConceptTags(),this.ensureSDKSessionsObservedColumns(),this.ensureToolUsesTable(),this.ensureToolUseDisposition(),this.ensureTelegramWrapupsTable(),this.addDedupTables(),this.refreshUnicodeTitleNormKeys(),this.ensureReinforcementColumns(),this.ensureSessionCwdColumn(),this.dropWriteOnlyUserPromptsFtsAndScopeFtsUpdateTriggers(),this.ensureProjectNocaseIndexes(),this.ensureAdvisorCallsTable(),this.ensureSessionProjectKeySourceColumn(),this.requeuePromptsDeadLetteredForSize(),this.ensureWorkStateTable(),this.ensureHookSpoolConsumedTable(),this.ensureProjectRecencyIndexes(),this.ensureSessionCatalogRecencyIndex(),this.ensureMergedIntoProjectCoveringIndexes(),this.ensureNativePromptIdentity(),this.migrateBranchSchema(),this.migrateDeletedSessionsSchema(),this.db.transaction(()=>this.ensureCommittedToolUsesTable()).immediate(),this.migrateToolUsePlatformIdentity(),this.ensureObservationFileIndex(),this.ensurePrivatePromptTurnsTable()}ensurePrivatePromptTurnsTable(){this.db.transaction(()=>{this.db.run(`CREATE TABLE IF NOT EXISTS private_prompt_turns (
        session_db_id INTEGER NOT NULL,
        prompt_number INTEGER NOT NULL,
        created_at_epoch INTEGER NOT NULL,
        native_prompt_id TEXT,
        PRIMARY KEY (session_db_id, prompt_number)
      )`),this.db.query("PRAGMA table_info(private_prompt_turns)").all().some(t=>t.name==="native_prompt_id")||this.db.run("ALTER TABLE private_prompt_turns ADD COLUMN native_prompt_id TEXT"),this.db.run(`CREATE UNIQUE INDEX IF NOT EXISTS idx_private_prompt_turns_native_identity
        ON private_prompt_turns(session_db_id, native_prompt_id) WHERE native_prompt_id IS NOT NULL`),this.db.run(`CREATE TRIGGER IF NOT EXISTS forget_private_prompt_turns AFTER DELETE ON sdk_sessions
        BEGIN
          DELETE FROM private_prompt_turns WHERE session_db_id = OLD.id;
        END`),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(73,new Date().toISOString()),K(this.db)<73&&this.db.run("PRAGMA user_version = 73")}).immediate()}ensureObservationFileIndex(){this.db.transaction(()=>{if(this.db.query("SELECT version FROM schema_versions WHERE version = 72").get()){K(this.db)<72&&this.db.run("PRAGMA user_version = 72");return}this.db.run(`CREATE TABLE IF NOT EXISTS observation_files (
        path TEXT NOT NULL,
        observation_id INTEGER NOT NULL REFERENCES observations(id) ON DELETE CASCADE,
        PRIMARY KEY (path, observation_id)
      )`),this.db.run("CREATE INDEX IF NOT EXISTS idx_observation_files_observation ON observation_files(observation_id)");let e=t=>`SELECT o.id, je.value FROM observations o, json_each(o.${t}) je
         WHERE json_valid(o.${t}) AND json_type(o.${t}) = 'array' AND je.type = 'text'`;this.db.run(`INSERT OR IGNORE INTO observation_files(observation_id, path)
        ${e("files_read")} UNION ${e("files_modified")}`),this.db.prepare("INSERT INTO schema_versions (version, applied_at) VALUES (?, ?)").run(72,new Date().toISOString()),K(this.db)<72&&this.db.run("PRAGMA user_version = 72")}).immediate()}indexObservationFiles(e,t,r){let s=new Set;for(let i of[...t,...r])typeof i=="string"&&i.length>0&&s.add(i);if(s.size===0)return;let o=this.cachedStatement("INSERT OR IGNORE INTO observation_files(path, observation_id) VALUES (?, ?)");for(let i of s)o.run(i,e)}ensureNativePromptIdentity(){this.db.transaction(()=>{let e=this.db.query("PRAGMA table_info(user_prompts)").all();for(let t of["native_prompt_id","native_prompt_hash"])e.some(r=>r.name===t)||this.db.run(`ALTER TABLE user_prompts ADD COLUMN ${t} TEXT`);this.db.run(`CREATE UNIQUE INDEX IF NOT EXISTS idx_user_prompts_native_identity
        ON user_prompts(session_db_id, native_prompt_id) WHERE native_prompt_id IS NOT NULL`),this.db.run(`CREATE INDEX IF NOT EXISTS idx_user_prompts_legacy_window
        ON user_prompts(session_db_id, created_at_epoch) WHERE native_prompt_id IS NULL`)}).immediate()}refreshUnicodeTitleNormKeys(){this.db.transaction(()=>{if(this.db.query("SELECT version FROM schema_versions WHERE version = 65").get())return;let e=this.db.prepare(`SELECT o.id, o.project, o.title, o.agent_id, o.agent_type,
        s.platform_source FROM observations o LEFT JOIN sdk_sessions s
        ON s.memory_session_id = o.memory_session_id ORDER BY o.id`),t=this.db.prepare("UPDATE observations SET title_norm_key = ? WHERE id = ?");try{for(let r of He(e)){let s=r;t.run(_t(s.project,s.platform_source,s.title,$e(s.agent_id,s.agent_type)),s.id)}this.db.prepare("INSERT INTO schema_versions (version, applied_at) VALUES (?, ?)").run(65,new Date().toISOString())}finally{e.finalize(),t.finalize()}}).immediate()}getIndexColumns(e){return this.db.query(`PRAGMA index_info(${JSON.stringify(e)})`).all().map(t=>t.name)}hasUniqueIndexOnColumns(e,t){return this.db.query(`PRAGMA index_list(${e})`).all().some(s=>{if(s.unique!==1)return!1;let o=this.getIndexColumns(s.name);return o.length===t.length&&o.every((i,a)=>i===t[a])})}resolvePromptSessionDbId(e,t,r){if(t!==void 0)return t;let s=r?C(r):void 0;return s?this.db.prepare(`
        SELECT id
        FROM sdk_sessions
        WHERE COALESCE(NULLIF(platform_source, ''), ?) = ?
          AND content_session_id = ?
        LIMIT 1
      `).get(b,s,e)?.id??null:this.db.prepare(`
      SELECT id
      FROM sdk_sessions
      WHERE content_session_id = ?
      ORDER BY CASE COALESCE(NULLIF(platform_source, ''), '${b}')
        WHEN '${b}' THEN 0
        ELSE 1
      END, id
      LIMIT 1
    `).get(e)?.id??null}addDedupTables(){let e=this.db.query("PRAGMA table_info(observations)").all();e.some(t=>t.name==="occurrence_count")||this.db.run("ALTER TABLE observations ADD COLUMN occurrence_count INTEGER NOT NULL DEFAULT 1"),e.some(t=>t.name==="title_norm_key")||this.db.run("ALTER TABLE observations ADD COLUMN title_norm_key TEXT"),this.db.run("CREATE INDEX IF NOT EXISTS idx_observations_title_norm ON observations(project, title_norm_key)"),this.db.run(`
      CREATE TABLE IF NOT EXISTS token_df (
        project TEXT    NOT NULL,
        token   TEXT    NOT NULL,
        df      INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (project, token)
      )
    `),this.db.run(`
      CREATE TABLE IF NOT EXISTS dedup_meta (
        project                TEXT    PRIMARY KEY,
        doc_count              INTEGER NOT NULL DEFAULT 0,
        last_rebuild_doc_count INTEGER NOT NULL DEFAULT 0,
        deleted_since_rebuild  INTEGER NOT NULL DEFAULT 0
      )
    `),this.db.run(`
      CREATE TABLE IF NOT EXISTS observation_dedup_candidates (
        id               INTEGER PRIMARY KEY AUTOINCREMENT,
        observation_id   INTEGER NOT NULL,
        duplicate_of_id  INTEGER NOT NULL,
        project          TEXT    NOT NULL,
        method           TEXT    NOT NULL CHECK(method IN ('exact', 'idf_cosine')),
        score            REAL    NOT NULL,
        status           TEXT    NOT NULL DEFAULT 'pending'
                                 CHECK(status IN ('pending', 'merged', 'distinct', 'dismissed')),
        created_at       TEXT    NOT NULL,
        created_at_epoch INTEGER NOT NULL,
        metadata         TEXT,
        FOREIGN KEY (observation_id)  REFERENCES observations(id) ON DELETE CASCADE,
        FOREIGN KEY (duplicate_of_id) REFERENCES observations(id) ON DELETE CASCADE,
        UNIQUE(observation_id, duplicate_of_id)
      )
    `),this.db.run("CREATE INDEX IF NOT EXISTS idx_token_df_project ON token_df(project)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_dedup_candidates_project ON observation_dedup_candidates(project, status)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_dedup_candidates_obs ON observation_dedup_candidates(observation_id)"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(xc,new Date().toISOString())}dropWorkerPidColumn(){let e=this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(32),r=this.db.query("PRAGMA table_info(pending_messages)").all().some(s=>s.name==="worker_pid");if(!(e&&!r)){if(r)try{this.db.run("DROP INDEX IF EXISTS idx_pending_messages_worker_pid"),this.db.run("ALTER TABLE pending_messages DROP COLUMN worker_pid"),E.debug("DB","Dropped worker_pid column and its index from pending_messages")}catch(s){E.warn("DB","Failed to drop worker_pid column from pending_messages",{},s instanceof Error?s:new Error(String(s)));return}e||this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(32,new Date().toISOString())}}ensureSDKSessionsPlatformContentIdentity(){let e=this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(33),t=this.hasUniqueIndexOnColumns("sdk_sessions",["content_session_id"]),r=this.hasUniqueIndexOnColumns("sdk_sessions",["platform_source","content_session_id"]),o=this.db.query("PRAGMA table_info(sdk_sessions)").all().some(i=>i.name==="platform_source");if(!(e&&!t&&r&&o)){if(o||this.db.run(`ALTER TABLE sdk_sessions ADD COLUMN platform_source TEXT NOT NULL DEFAULT '${b}'`),this.db.run(`
      UPDATE sdk_sessions
      SET platform_source = '${b}'
      WHERE platform_source IS NULL OR platform_source = ''
    `),t){this.db.run("PRAGMA foreign_keys = OFF"),this.db.run("BEGIN TRANSACTION");try{this.rebuildSdkSessionsWithCompositeIdentity(e),this.db.run("COMMIT")}catch(i){this.db.run("ROLLBACK");let a=i instanceof Error?i:new Error(String(i));throw E.error("DB","Failed to rebuild sdk_sessions with composite identity, rolled back",{},a),i}finally{this.db.run("PRAGMA foreign_keys = ON")}return}this.db.run("CREATE UNIQUE INDEX IF NOT EXISTS ux_sdk_sessions_platform_content ON sdk_sessions(platform_source, content_session_id)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_sdk_sessions_platform_source ON sdk_sessions(platform_source)"),e||this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(33,new Date().toISOString())}}rebuildSdkSessionsWithCompositeIdentity(e){this.db.run("DROP TABLE IF EXISTS sdk_sessions_new"),this.db.run(`
      CREATE TABLE sdk_sessions_new (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        content_session_id TEXT NOT NULL,
        memory_session_id TEXT UNIQUE,
        project TEXT NOT NULL,
        platform_source TEXT NOT NULL DEFAULT '${b}',
        user_prompt TEXT,
        started_at TEXT NOT NULL,
        started_at_epoch INTEGER NOT NULL,
        completed_at TEXT,
        completed_at_epoch INTEGER,
        status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'completed', 'failed')),
        worker_port INTEGER,
        prompt_counter INTEGER DEFAULT 0,
        custom_title TEXT
      )
    `),this.db.run(`
      INSERT INTO sdk_sessions_new (
        id, content_session_id, memory_session_id, project, platform_source,
        user_prompt, started_at, started_at_epoch, completed_at, completed_at_epoch,
        status, worker_port, prompt_counter, custom_title
      )
      SELECT
        id, content_session_id, memory_session_id, project,
        COALESCE(NULLIF(platform_source, ''), '${b}'),
        user_prompt, started_at, started_at_epoch, completed_at, completed_at_epoch,
        status, worker_port, prompt_counter, custom_title
      FROM sdk_sessions
    `),this.db.run("DROP TABLE sdk_sessions"),this.db.run("ALTER TABLE sdk_sessions_new RENAME TO sdk_sessions"),this.db.run("CREATE INDEX IF NOT EXISTS idx_sdk_sessions_claude_id ON sdk_sessions(content_session_id)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_sdk_sessions_sdk_id ON sdk_sessions(memory_session_id)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_sdk_sessions_project ON sdk_sessions(project)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_sdk_sessions_status ON sdk_sessions(status)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_sdk_sessions_started ON sdk_sessions(started_at_epoch DESC)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_sdk_sessions_platform_source ON sdk_sessions(platform_source)"),this.db.run("CREATE UNIQUE INDEX IF NOT EXISTS ux_sdk_sessions_platform_content ON sdk_sessions(platform_source, content_session_id)"),e||this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(33,new Date().toISOString())}ensureUserPromptsSessionDbId(){let e=this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(34);if(this.db.query("SELECT name FROM sqlite_master WHERE type='table' AND name='user_prompts'").all().length===0){this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(34,new Date().toISOString());return}let s=this.db.query("PRAGMA table_info(user_prompts)").all().some(c=>c.name==="session_db_id"),i=this.db.query("PRAGMA foreign_key_list(user_prompts)").all().some(c=>c.table==="sdk_sessions"&&c.from==="content_session_id");if(e&&s&&!i)return;let a=s?`COALESCE(up.session_db_id, (
          SELECT s.id FROM sdk_sessions s
          WHERE s.content_session_id = up.content_session_id
          ORDER BY CASE COALESCE(NULLIF(s.platform_source, ''), '${b}')
            WHEN '${b}' THEN 0
            ELSE 1
          END, s.id
          LIMIT 1
        ))`:`(
          SELECT s.id FROM sdk_sessions s
          WHERE s.content_session_id = up.content_session_id
          ORDER BY CASE COALESCE(NULLIF(s.platform_source, ''), '${b}')
            WHEN '${b}' THEN 0
            ELSE 1
          END, s.id
          LIMIT 1
        )`;this.db.run("PRAGMA foreign_keys = OFF"),this.db.run("BEGIN TRANSACTION");try{this.rebuildUserPromptsWithSessionDbId(e,a),this.db.run("COMMIT")}catch(c){this.db.run("ROLLBACK");let l=c instanceof Error?c:new Error(String(c));throw E.error("DB","Failed to rebuild user_prompts with session_db_id, rolled back",{},l),c}finally{this.db.run("PRAGMA foreign_keys = ON")}}rebuildUserPromptsWithSessionDbId(e,t){this.db.run("DROP TRIGGER IF EXISTS user_prompts_ai"),this.db.run("DROP TRIGGER IF EXISTS user_prompts_ad"),this.db.run("DROP TRIGGER IF EXISTS user_prompts_au"),this.db.run("DROP TABLE IF EXISTS user_prompts_new"),this.db.run(`
      CREATE TABLE user_prompts_new (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        session_db_id INTEGER,
        content_session_id TEXT NOT NULL,
        prompt_number INTEGER NOT NULL,
        prompt_text TEXT NOT NULL,
        created_at TEXT NOT NULL,
        created_at_epoch INTEGER NOT NULL,
        FOREIGN KEY(session_db_id) REFERENCES sdk_sessions(id) ON DELETE CASCADE
      )
    `),this.db.run(`
      INSERT INTO user_prompts_new (
        id, session_db_id, content_session_id, prompt_number,
        prompt_text, created_at, created_at_epoch
      )
      SELECT
        up.id,
        ${t},
        up.content_session_id,
        up.prompt_number,
        up.prompt_text,
        up.created_at,
        up.created_at_epoch
      FROM user_prompts up
    `),this.db.run("DROP TABLE user_prompts"),this.db.run("ALTER TABLE user_prompts_new RENAME TO user_prompts"),this.db.run("CREATE INDEX IF NOT EXISTS idx_user_prompts_session ON user_prompts(session_db_id)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_user_prompts_claude_session ON user_prompts(content_session_id)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_user_prompts_created ON user_prompts(created_at_epoch DESC)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_user_prompts_prompt_number ON user_prompts(prompt_number)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_user_prompts_lookup ON user_prompts(session_db_id, prompt_number)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_user_prompts_content_lookup ON user_prompts(content_session_id, prompt_number)"),e||this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(34,new Date().toISOString())}ensurePendingMessagesSessionToolUniqueIndex(){let e=this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(35);if(this.db.query("SELECT name FROM sqlite_master WHERE type='table' AND name='pending_messages'").all().length===0){this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(35,new Date().toISOString());return}let r=this.hasUniqueIndexOnColumns("pending_messages",["session_db_id","tool_use_id"]);if(!(e&&r)){this.db.run("BEGIN TRANSACTION");try{this.recreatePendingSessionToolUniqueIndex(e),this.db.run("COMMIT")}catch(s){this.db.run("ROLLBACK");let o=s instanceof Error?s:new Error(String(s));throw E.error("DB","Failed to recreate ux_pending_session_tool index, rolled back",{},o),s}}}recreatePendingSessionToolUniqueIndex(e){this.db.run("DROP INDEX IF EXISTS ux_pending_session_tool"),this.db.run(`
      DELETE FROM pending_messages
       WHERE id IN (
         SELECT id
           FROM (
             SELECT id,
                    ROW_NUMBER() OVER (
                      PARTITION BY session_db_id, tool_use_id
                      ORDER BY CASE status
                        WHEN 'processing' THEN 0
                        WHEN 'pending' THEN 1
                        ELSE 2
                      END, id
                    ) AS duplicate_rank
               FROM pending_messages
              WHERE tool_use_id IS NOT NULL
           )
          WHERE duplicate_rank > 1
         )
    `),this.db.run(`
      CREATE UNIQUE INDEX IF NOT EXISTS ux_pending_session_tool
      ON pending_messages(session_db_id, tool_use_id)
      WHERE tool_use_id IS NOT NULL
    `),e||this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(35,new Date().toISOString())}ensureSyncedAtColumns(){for(let e of["observations","session_summaries","user_prompts"])this.db.query(`PRAGMA table_info(${e})`).all().some(s=>s.name==="synced_at")||(this.db.run(`ALTER TABLE ${e} ADD COLUMN synced_at INTEGER`),E.debug("DB",`Added synced_at column to ${e} table`)),this.db.run(`CREATE INDEX IF NOT EXISTS idx_${e}_unsynced ON ${e}(id) WHERE synced_at IS NULL`);this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(39,new Date().toISOString())}ensureSyncOriginColumns(){for(let e of["observations","session_summaries","user_prompts"]){let t=this.db.query(`PRAGMA table_info(${e})`).all(),r=new Set(t.map(s=>s.name));r.has("origin_device_id")||(this.db.run(`ALTER TABLE ${e} ADD COLUMN origin_device_id TEXT`),E.debug("DB",`Added origin_device_id column to ${e} table`)),r.has("origin_local_id")||(this.db.run(`ALTER TABLE ${e} ADD COLUMN origin_local_id TEXT`),E.debug("DB",`Added origin_local_id column to ${e} table`)),r.has("sync_rev")||(this.db.run(`ALTER TABLE ${e} ADD COLUMN sync_rev TEXT NOT NULL DEFAULT '1'`),E.debug("DB",`Added sync_rev column to ${e} table`)),this.db.run(`
        CREATE UNIQUE INDEX IF NOT EXISTS ux_${e}_origin
        ON ${e}(origin_device_id, origin_local_id)
        WHERE origin_device_id IS NOT NULL
      `)}this.db.run(`
      CREATE TABLE IF NOT EXISTS sync_state (
        k TEXT PRIMARY KEY,
        v TEXT
      )
    `),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(41,new Date().toISOString())}ensureSyncOutbox(){this.db.run(`
      CREATE TABLE IF NOT EXISTS sync_outbox (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        op_uuid TEXT NOT NULL UNIQUE,
        rev TEXT NOT NULL DEFAULT '1',
        body TEXT NOT NULL,
        canonical_body TEXT,
        operation_sha256 TEXT,
        created_at_epoch INTEGER NOT NULL
      )
    `);let e=new Set(this.db.query("PRAGMA table_info(sync_outbox)").all().map(t=>t.name));e.has("canonical_body")||this.db.run("ALTER TABLE sync_outbox ADD COLUMN canonical_body TEXT"),e.has("operation_sha256")||this.db.run("ALTER TABLE sync_outbox ADD COLUMN operation_sha256 TEXT"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(42,new Date().toISOString())}ensureSyncRevisionTextAffinity(){let e=[{table:"observations",column:"sync_rev",temporary:"sync_rev_text_v46"},{table:"session_summaries",column:"sync_rev",temporary:"sync_rev_text_v46"},{table:"user_prompts",column:"sync_rev",temporary:"sync_rev_text_v46"},{table:"sync_outbox",column:"rev",temporary:"rev_text_v46"}],t=(i,a)=>this.db.query(`PRAGMA table_info(${i})`).all().find(c=>c.name===a),r=i=>i?.type.trim().toUpperCase()==="TEXT";if(this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(46)&&e.every(i=>r(t(i.table,i.column))))return;this.db.transaction(()=>{for(let i of e){let a=this.db.query(`PRAGMA table_info(${i.table})`).all(),c=a.find(d=>d.name===i.column);if(!c)throw new Error(`schema v46: missing ${i.table}.${i.column}`);for(let d of He(this.db.query(`
          SELECT CAST(id AS TEXT) AS row_id,
                 typeof(${i.column}) AS storage_type,
                 CAST(${i.column} AS TEXT) AS revision
          FROM ${i.table}
        `))){let u=d;if(u.storage_type==="real")throw new Error(`schema v46: ${i.table}.${i.column} row ${u.row_id} is REAL and unrecoverably rounded`);if(u.storage_type!=="integer"&&u.storage_type!=="text")throw new Error(`schema v46: ${i.table}.${i.column} row ${u.row_id} has unsupported ${u.storage_type} storage`);try{Ie(u.revision,{positive:!0})}catch{throw new Error(`schema v46: ${i.table}.${i.column} row ${u.row_id} is not a positive canonical uint64 revision`)}}if(r(c))continue;if(a.some(d=>d.name===i.temporary))throw new Error(`schema v46: unexpected temporary column ${i.table}.${i.temporary}`);this.db.run(`ALTER TABLE ${i.table} ADD COLUMN ${i.temporary} TEXT NOT NULL DEFAULT '1'`),this.db.run(`UPDATE ${i.table} SET ${i.temporary} = CAST(${i.column} AS TEXT)`);let l=this.db.prepare(`
          SELECT CAST(id AS TEXT) AS row_id
          FROM ${i.table}
          WHERE ${i.temporary} <> CAST(${i.column} AS TEXT)
          LIMIT 1
        `).get();if(l)throw new Error(`schema v46: failed to copy ${i.table}.${i.column} row ${l.row_id} exactly`);this.db.run(`ALTER TABLE ${i.table} DROP COLUMN ${i.column}`),this.db.run(`ALTER TABLE ${i.table} RENAME COLUMN ${i.temporary} TO ${i.column}`)}this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(46,new Date().toISOString())})()}ensureSyncEntityLedger(){this.db.run(`
      CREATE TABLE IF NOT EXISTS sync_entity_heads (
        entity_id TEXT PRIMARY KEY,
        kind TEXT NOT NULL CHECK (kind IN ('observation', 'summary', 'prompt')),
        origin_device_id TEXT NOT NULL,
        origin_local_id TEXT NOT NULL,
        entity_rev TEXT NOT NULL,
        operation_sha256 TEXT NOT NULL,
        deleted INTEGER NOT NULL CHECK (deleted IN (0, 1)),
        updated_at_epoch INTEGER NOT NULL
      )
    `),this.db.run(`
      CREATE TABLE IF NOT EXISTS sync_content_outbox (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        entity_id TEXT NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('observation', 'summary', 'prompt')),
        origin_local_id TEXT NOT NULL,
        entity_rev TEXT NOT NULL,
        body TEXT NOT NULL,
        operation_sha256 TEXT NOT NULL,
        deleted INTEGER NOT NULL DEFAULT 0 CHECK (deleted IN (0, 1)),
        created_at_epoch INTEGER NOT NULL,
        UNIQUE(entity_id, entity_rev)
      )
    `),this.db.run("CREATE INDEX IF NOT EXISTS idx_sync_content_outbox_kind_pending ON sync_content_outbox(kind, deleted DESC, id)"),new Set(this.db.query("PRAGMA table_info(sync_content_outbox)").all().map(t=>t.name)).has("deleted")||(this.db.run("ALTER TABLE sync_content_outbox ADD COLUMN deleted INTEGER NOT NULL DEFAULT 0"),this.db.run(`
        UPDATE sync_content_outbox
        SET deleted = CASE WHEN json_extract(body, '$.deleted') = 1 THEN 1 ELSE 0 END
      `)),this.db.run(`
      CREATE TABLE IF NOT EXISTS sync_dead_letter (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        lane TEXT NOT NULL CHECK (lane IN ('content', 'mutation')),
        queue_key TEXT NOT NULL,
        kind TEXT,
        origin_local_id TEXT,
        entity_rev TEXT,
        reason TEXT NOT NULL,
        raw_body TEXT,
        created_at_epoch INTEGER NOT NULL,
        UNIQUE(lane, queue_key, entity_rev, reason)
      )
    `),this.db.run(`
      CREATE TABLE IF NOT EXISTS sync_pull_quarantine (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        epoch TEXT NOT NULL,
        seq TEXT NOT NULL,
        kind TEXT,
        entity_id TEXT,
        origin_device_id TEXT,
        origin_local_id TEXT,
        entity_rev TEXT,
        operation_sha256 TEXT,
        reason TEXT NOT NULL,
        raw_body TEXT NOT NULL,
        retryable INTEGER NOT NULL DEFAULT 0 CHECK (retryable IN (0, 1)),
        created_at_epoch INTEGER NOT NULL,
        UNIQUE(epoch, seq)
      )
    `),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(44,new Date().toISOString()),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(45,new Date().toISOString())}initializeSyncHubLaunchBaseline(){let e=[{table:"observations",kind:"observation"},{table:"session_summaries",kind:"summary"},{table:"user_prompts",kind:"prompt"}],t=this.db.prepare(`
      SELECT 1 AS present FROM sqlite_master
      WHERE type = 'table' AND name = 'sync_launch_exclusions'
    `).get()!=null;this.db.run(`
      CREATE TABLE IF NOT EXISTS sync_launch_exclusions (
        kind TEXT NOT NULL CHECK (kind IN ('observation', 'summary', 'prompt')),
        origin_local_id TEXT NOT NULL,
        through_rev TEXT NOT NULL,
        PRIMARY KEY (kind, origin_local_id)
      )
    `);let r=this.db.prepare("SELECT version, applied_at FROM schema_versions WHERE version = ?").get(47);if(!r){let a=Date.now();this.db.transaction(()=>{this.db.run("DELETE FROM sync_launch_exclusions");for(let{table:d,kind:u}of e)this.db.prepare(`
            INSERT INTO sync_launch_exclusions (kind, origin_local_id, through_rev)
            SELECT ?, CAST(id AS TEXT), CAST(sync_rev AS TEXT)
            FROM ${d}
            WHERE origin_device_id IS NULL
          `).run(u),this.db.prepare(`
            UPDATE ${d} SET synced_at = ?
            WHERE synced_at IS NULL AND origin_device_id IS NULL
          `).run(a);this.db.run("DELETE FROM sync_outbox"),this.db.run("DELETE FROM sync_content_outbox"),this.db.run("DELETE FROM sync_dead_letter"),this.db.run("DELETE FROM sync_state");let l=new Date(a).toISOString();this.db.prepare("INSERT INTO schema_versions (version, applied_at) VALUES (?, ?)").run(47,l),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(48,l)})();return}if(this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(48)&&t)return;let o=Date.parse(r.applied_at);if(!Number.isSafeInteger(o)||o<0)throw new Error(`schema v48: invalid v47 applied_at ${r.applied_at}`);this.db.transaction(()=>{for(let{table:a,kind:c}of e)this.db.prepare(`
          INSERT OR IGNORE INTO sync_launch_exclusions (kind, origin_local_id, through_rev)
          SELECT ?, CAST(id AS TEXT), CAST(sync_rev AS TEXT)
          FROM ${a}
          WHERE origin_device_id IS NULL
            AND synced_at > 0
            AND synced_at <= ?
        `).run(c,o);this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(48,new Date().toISOString())})()}normalizeConceptTags(){if(this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(49))return;let t=0;this.db.transaction(()=>{let s=this.db.prepare(`
        SELECT CAST(id AS TEXT) AS id, origin_device_id, CAST(sync_rev AS TEXT) AS sync_rev
        FROM observations
        WHERE concepts LIKE '%:%' AND json_valid(concepts)
      `).all();t=s.length,this.db.run(`
        UPDATE observations
        SET concepts = (
          SELECT json_group_array(
            CASE WHEN instr(value, ':') > 0
                 THEN trim(substr(value, 1, instr(value, ':') - 1))
                 ELSE value END)
          FROM json_each(observations.concepts))
        WHERE concepts LIKE '%:%' AND json_valid(concepts)
      `);for(let o of s){if(o.origin_device_id!==null)continue;let i=it(o.sync_rev);this.db.prepare(`
          UPDATE observations SET sync_rev = ?, synced_at = NULL
          WHERE id = ? AND origin_device_id IS NULL
        `).run(i,o.id)}this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(49,new Date().toISOString())})(),E.debug("DB",`Normalized prefixed concept tags in ${t} observations (v49)`)}dropDeadPendingMessagesColumns(){let e=this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(31),t=this.db.query("PRAGMA table_info(pending_messages)").all(),r=new Set(t.map(i=>i.name)),o=["retry_count","failed_at_epoch","completed_at_epoch"].filter(i=>r.has(i));if(!(e&&o.length===0)){if(o.length>0){this.db.run("BEGIN TRANSACTION");try{this.db.run("DELETE FROM pending_messages WHERE status NOT IN ('pending', 'processing')");for(let i of o)this.db.run(`ALTER TABLE pending_messages DROP COLUMN ${i}`),E.debug("DB",`Dropped dead column ${i} from pending_messages`);e||this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(31,new Date().toISOString()),this.db.run("COMMIT")}catch(i){this.db.run("ROLLBACK"),E.warn("DB","Failed to drop dead columns from pending_messages",{},i instanceof Error?i:new Error(String(i)));return}return}e||this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(31,new Date().toISOString())}}initializeSchema(){this.db.run(`
      CREATE TABLE IF NOT EXISTS schema_versions (
        id INTEGER PRIMARY KEY,
        version INTEGER UNIQUE NOT NULL,
        applied_at TEXT NOT NULL
      )
    `),this.db.run(`
      CREATE TABLE IF NOT EXISTS sdk_sessions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        content_session_id TEXT NOT NULL,
        memory_session_id TEXT UNIQUE,
        project TEXT NOT NULL,
        platform_source TEXT NOT NULL DEFAULT 'claude',
        user_prompt TEXT,
        started_at TEXT NOT NULL,
        started_at_epoch INTEGER NOT NULL,
        completed_at TEXT,
        completed_at_epoch INTEGER,
        status TEXT CHECK(status IN ('active', 'completed', 'failed')) NOT NULL DEFAULT 'active'
      );

      CREATE INDEX IF NOT EXISTS idx_sdk_sessions_claude_id ON sdk_sessions(content_session_id);
      CREATE INDEX IF NOT EXISTS idx_sdk_sessions_sdk_id ON sdk_sessions(memory_session_id);
      CREATE INDEX IF NOT EXISTS idx_sdk_sessions_project ON sdk_sessions(project);
      CREATE INDEX IF NOT EXISTS idx_sdk_sessions_status ON sdk_sessions(status);
      CREATE INDEX IF NOT EXISTS idx_sdk_sessions_started ON sdk_sessions(started_at_epoch DESC);

      CREATE TABLE IF NOT EXISTS observations (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        memory_session_id TEXT NOT NULL,
        project TEXT NOT NULL,
        text TEXT NOT NULL,
        type TEXT NOT NULL,
        created_at TEXT NOT NULL,
        created_at_epoch INTEGER NOT NULL,
        FOREIGN KEY(memory_session_id) REFERENCES sdk_sessions(memory_session_id) ON DELETE CASCADE ON UPDATE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_observations_sdk_session ON observations(memory_session_id);
      CREATE INDEX IF NOT EXISTS idx_observations_project ON observations(project);
      CREATE INDEX IF NOT EXISTS idx_observations_type ON observations(type);
      CREATE INDEX IF NOT EXISTS idx_observations_created ON observations(created_at_epoch DESC);

      CREATE TABLE IF NOT EXISTS session_summaries (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        memory_session_id TEXT UNIQUE NOT NULL,
        project TEXT NOT NULL,
        request TEXT,
        investigated TEXT,
        learned TEXT,
        completed TEXT,
        next_steps TEXT,
        files_read TEXT,
        files_edited TEXT,
        notes TEXT,
        created_at TEXT NOT NULL,
        created_at_epoch INTEGER NOT NULL,
        FOREIGN KEY(memory_session_id) REFERENCES sdk_sessions(memory_session_id) ON DELETE CASCADE ON UPDATE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_session_summaries_sdk_session ON session_summaries(memory_session_id);
      CREATE INDEX IF NOT EXISTS idx_session_summaries_project ON session_summaries(project);
      CREATE INDEX IF NOT EXISTS idx_session_summaries_created ON session_summaries(created_at_epoch DESC);
    `),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(4,new Date().toISOString())}ensureWorkerPortColumn(){this.db.query("PRAGMA table_info(sdk_sessions)").all().some(r=>r.name==="worker_port")||(this.db.run("ALTER TABLE sdk_sessions ADD COLUMN worker_port INTEGER"),E.debug("DB","Added worker_port column to sdk_sessions table")),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(5,new Date().toISOString())}ensurePromptTrackingColumns(){this.db.query("PRAGMA table_info(sdk_sessions)").all().some(a=>a.name==="prompt_counter")||(this.db.run("ALTER TABLE sdk_sessions ADD COLUMN prompt_counter INTEGER DEFAULT 0"),E.debug("DB","Added prompt_counter column to sdk_sessions table")),this.db.query("PRAGMA table_info(observations)").all().some(a=>a.name==="prompt_number")||(this.db.run("ALTER TABLE observations ADD COLUMN prompt_number INTEGER"),E.debug("DB","Added prompt_number column to observations table")),this.db.query("PRAGMA table_info(session_summaries)").all().some(a=>a.name==="prompt_number")||(this.db.run("ALTER TABLE session_summaries ADD COLUMN prompt_number INTEGER"),E.debug("DB","Added prompt_number column to session_summaries table")),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(6,new Date().toISOString())}repairOrphanedSessionParents(e){let t=this.db.prepare(`
      SELECT COUNT(DISTINCT c.memory_session_id) AS n
      FROM ${e} c
      WHERE c.memory_session_id IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM sdk_sessions s WHERE s.memory_session_id = c.memory_session_id)
    `).get().n;t!==0&&(this.db.run(`
      INSERT INTO sdk_sessions
        (content_session_id, memory_session_id, project, started_at, started_at_epoch, status)
      SELECT
        c.memory_session_id,
        c.memory_session_id,
        MIN(c.project),
        MIN(c.created_at),
        MIN(c.created_at_epoch),
        'completed'
      FROM ${e} c
      WHERE c.memory_session_id IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM sdk_sessions s WHERE s.memory_session_id = c.memory_session_id)
      GROUP BY c.memory_session_id
      ON CONFLICT DO NOTHING
    `),E.warn("DB",`Created ${t} stub sdk_sessions parent(s) for orphaned ${e} rows before rebuild (#3378)`))}hasMemorySessionIdOnUpdateCascade(e){return this.db.query(`PRAGMA foreign_key_list(${e})`).all().some(r=>r.table==="sdk_sessions"&&r.from==="memory_session_id"&&r.on_update==="CASCADE")}carryLiveColumnsOntoNewTable(e,t,r){let s=this.db.query(`PRAGMA table_info(${e})`).all(),o=s.filter(i=>!r.includes(i.name));for(let i of o){let a=i.type?` ${i.type}`:"",c=i.dflt_value===null||i.dflt_value===void 0?"":` DEFAULT ${i.dflt_value}`;this.db.run(`ALTER TABLE ${t} ADD COLUMN "${i.name}"${a}${c}`),E.debug("DB",`Carried ${i.name} over the ${e} rebuild (#3849)`)}return s.map(i=>i.name)}removeSessionSummariesUniqueConstraint(){if(!this.db.query("PRAGMA index_list(session_summaries)").all().some(a=>a.unique===1&&a.origin==="u")){this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(7,new Date().toISOString());return}E.debug("DB","Removing UNIQUE constraint from session_summaries.memory_session_id"),this.db.run("BEGIN TRANSACTION"),this.repairOrphanedSessionParents("session_summaries");let r=["id","memory_session_id","project","request","investigated","learned","completed","next_steps","files_read","files_edited","notes","prompt_number","created_at","created_at_epoch"],o=this.db.query("PRAGMA table_info(session_summaries)").all().filter(a=>!r.includes(a.name));this.db.run("DROP TABLE IF EXISTS session_summaries_new"),this.db.run(`
      CREATE TABLE session_summaries_new (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        memory_session_id TEXT NOT NULL,
        project TEXT NOT NULL,
        request TEXT,
        investigated TEXT,
        learned TEXT,
        completed TEXT,
        next_steps TEXT,
        files_read TEXT,
        files_edited TEXT,
        notes TEXT,
        prompt_number INTEGER,
        created_at TEXT NOT NULL,
        created_at_epoch INTEGER NOT NULL,
        FOREIGN KEY(memory_session_id) REFERENCES sdk_sessions(memory_session_id) ON DELETE CASCADE ON UPDATE CASCADE
      )
    `);for(let a of o){let c=a.type?` ${a.type}`:"",l=a.dflt_value===null||a.dflt_value===void 0?"":` DEFAULT ${a.dflt_value}`;this.db.run(`ALTER TABLE session_summaries_new ADD COLUMN "${a.name}"${c}${l}`),E.debug("DB",`Carried ${a.name} over the session_summaries UNIQUE-constraint rebuild (#3890)`)}let i=[...r,...o.map(a=>a.name)].map(a=>`"${a}"`).join(", ");this.db.run(`
      INSERT INTO session_summaries_new (${i})
      SELECT ${i}
      FROM session_summaries
    `),this.db.run("DROP TABLE session_summaries"),this.db.run("ALTER TABLE session_summaries_new RENAME TO session_summaries"),this.db.run(`
      CREATE INDEX idx_session_summaries_sdk_session ON session_summaries(memory_session_id);
      CREATE INDEX idx_session_summaries_project ON session_summaries(project);
      CREATE INDEX idx_session_summaries_created ON session_summaries(created_at_epoch DESC);
    `),this.recreateFtsTriggersIfIndexed("session_summaries"),this.db.run("COMMIT"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(7,new Date().toISOString()),E.debug("DB","Successfully removed UNIQUE constraint from session_summaries.memory_session_id")}addObservationHierarchicalFields(){if(this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(8))return;if(this.db.query("PRAGMA table_info(observations)").all().some(s=>s.name==="title")){this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(8,new Date().toISOString());return}E.debug("DB","Adding hierarchical fields to observations table"),this.db.run(`
      ALTER TABLE observations ADD COLUMN title TEXT;
      ALTER TABLE observations ADD COLUMN subtitle TEXT;
      ALTER TABLE observations ADD COLUMN facts TEXT;
      ALTER TABLE observations ADD COLUMN narrative TEXT;
      ALTER TABLE observations ADD COLUMN concepts TEXT;
      ALTER TABLE observations ADD COLUMN files_read TEXT;
      ALTER TABLE observations ADD COLUMN files_modified TEXT;
    `),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(8,new Date().toISOString()),E.debug("DB","Successfully added hierarchical fields to observations table")}makeObservationsTextNullable(){if(this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(9))return;let r=this.db.query("PRAGMA table_info(observations)").all().find(s=>s.name==="text");if(!r||r.notnull===0){this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(9,new Date().toISOString());return}E.debug("DB","Making observations.text nullable"),this.db.run("BEGIN TRANSACTION"),this.repairOrphanedSessionParents("observations"),this.db.run("DROP TABLE IF EXISTS observations_new"),this.db.run(`
      CREATE TABLE observations_new (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        memory_session_id TEXT NOT NULL,
        project TEXT NOT NULL,
        text TEXT,
        type TEXT NOT NULL,
        title TEXT,
        subtitle TEXT,
        facts TEXT,
        narrative TEXT,
        concepts TEXT,
        files_read TEXT,
        files_modified TEXT,
        prompt_number INTEGER,
        created_at TEXT NOT NULL,
        created_at_epoch INTEGER NOT NULL,
        FOREIGN KEY(memory_session_id) REFERENCES sdk_sessions(memory_session_id) ON DELETE CASCADE ON UPDATE CASCADE
      )
    `),this.db.run(`
      INSERT INTO observations_new
      SELECT id, memory_session_id, project, text, type, title, subtitle, facts,
             narrative, concepts, files_read, files_modified, prompt_number,
             created_at, created_at_epoch
      FROM observations
    `),this.db.run("DROP TABLE observations"),this.db.run("ALTER TABLE observations_new RENAME TO observations"),this.db.run(`
      CREATE INDEX idx_observations_sdk_session ON observations(memory_session_id);
      CREATE INDEX idx_observations_project ON observations(project);
      CREATE INDEX idx_observations_type ON observations(type);
      CREATE INDEX idx_observations_created ON observations(created_at_epoch DESC);
    `),this.recreateFtsTriggersIfIndexed("observations"),this.db.run("COMMIT"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(9,new Date().toISOString()),E.debug("DB","Successfully made observations.text nullable")}recreateFtsTriggersIfIndexed(e){let t=`${e}_fts`;this.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name = ?").all(t).length>0&&(this.db.run(`INSERT INTO ${t}(${t}) VALUES('rebuild')`),this.db.run(e==="observations"?Et:mt))}createUserPromptsTable(){if(this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(10))return;if(this.db.query("PRAGMA table_info(user_prompts)").all().length>0){this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(10,new Date().toISOString());return}E.debug("DB","Creating user_prompts table"),this.db.run("BEGIN TRANSACTION"),this.db.run(`
      CREATE TABLE user_prompts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        session_db_id INTEGER,
        content_session_id TEXT NOT NULL,
        prompt_number INTEGER NOT NULL,
        prompt_text TEXT NOT NULL,
        created_at TEXT NOT NULL,
        created_at_epoch INTEGER NOT NULL,
        FOREIGN KEY(session_db_id) REFERENCES sdk_sessions(id) ON DELETE CASCADE
      );

      CREATE INDEX idx_user_prompts_session ON user_prompts(session_db_id);
      CREATE INDEX idx_user_prompts_claude_session ON user_prompts(content_session_id);
      CREATE INDEX idx_user_prompts_created ON user_prompts(created_at_epoch DESC);
      CREATE INDEX idx_user_prompts_prompt_number ON user_prompts(prompt_number);
      CREATE INDEX idx_user_prompts_lookup ON user_prompts(session_db_id, prompt_number);
      CREATE INDEX idx_user_prompts_content_lookup ON user_prompts(content_session_id, prompt_number);
    `),this.db.run("COMMIT"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(10,new Date().toISOString()),E.debug("DB","Successfully created user_prompts table")}ensureDiscoveryTokensColumn(){this.db.query("PRAGMA table_info(observations)").all().some(o=>o.name==="discovery_tokens")||(this.db.run("ALTER TABLE observations ADD COLUMN discovery_tokens INTEGER DEFAULT 0"),E.debug("DB","Added discovery_tokens column to observations table")),this.db.query("PRAGMA table_info(session_summaries)").all().some(o=>o.name==="discovery_tokens")||(this.db.run("ALTER TABLE session_summaries ADD COLUMN discovery_tokens INTEGER DEFAULT 0"),E.debug("DB","Added discovery_tokens column to session_summaries table")),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(11,new Date().toISOString())}createPendingMessagesTable(){if(this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(16))return;if(this.db.query("SELECT name FROM sqlite_master WHERE type='table' AND name='pending_messages'").all().length>0){this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(16,new Date().toISOString());return}E.debug("DB","Creating pending_messages table"),this.db.run(`
      CREATE TABLE pending_messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        session_db_id INTEGER NOT NULL,
        content_session_id TEXT NOT NULL,
        message_type TEXT NOT NULL CHECK(message_type IN ('observation', 'summarize')),
        tool_name TEXT,
        tool_input TEXT,
        tool_response TEXT,
        cwd TEXT,
        last_user_message TEXT,
        last_assistant_message TEXT,
        prompt_number INTEGER,
        status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'processing')),
        created_at_epoch INTEGER NOT NULL,
        FOREIGN KEY (session_db_id) REFERENCES sdk_sessions(id) ON DELETE CASCADE
      )
    `),this.db.run("CREATE INDEX IF NOT EXISTS idx_pending_messages_session ON pending_messages(session_db_id)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_pending_messages_status ON pending_messages(status)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_pending_messages_claude_session ON pending_messages(content_session_id)"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(16,new Date().toISOString()),E.debug("DB","pending_messages table created successfully")}renameSessionIdColumns(){if(this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(17))return;E.debug("DB","Checking session ID columns for semantic clarity rename");let t=0,r=(s,o,i)=>{let a=this.db.query(`PRAGMA table_info(${s})`).all(),c=a.some(d=>d.name===o);return a.some(d=>d.name===i)?!1:c?(this.db.run(`ALTER TABLE ${s} RENAME COLUMN ${o} TO ${i}`),E.debug("DB",`Renamed ${s}.${o} to ${i}`),!0):(E.warn("DB",`Column ${o} not found in ${s}, skipping rename`),!1)};r("sdk_sessions","claude_session_id","content_session_id")&&t++,r("sdk_sessions","sdk_session_id","memory_session_id")&&t++,r("pending_messages","claude_session_id","content_session_id")&&t++,r("observations","sdk_session_id","memory_session_id")&&t++,r("session_summaries","sdk_session_id","memory_session_id")&&t++,r("user_prompts","claude_session_id","content_session_id")&&t++,this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(17,new Date().toISOString()),t>0?E.debug("DB",`Successfully renamed ${t} session ID columns`):E.debug("DB","No session ID column renames needed (already up to date)")}addFailedAtEpochColumn(){if(this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(20))return;this.db.query("PRAGMA table_info(pending_messages)").all().some(s=>s.name==="failed_at_epoch")||(this.db.run("ALTER TABLE pending_messages ADD COLUMN failed_at_epoch INTEGER"),E.debug("DB","Added failed_at_epoch column to pending_messages table")),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(20,new Date().toISOString())}addOnUpdateCascadeToForeignKeys(){let e=!this.hasMemorySessionIdOnUpdateCascade("observations"),t=!this.hasMemorySessionIdOnUpdateCascade("session_summaries");if(!e&&!t){this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(21,new Date().toISOString());return}E.debug("DB","Adding ON UPDATE CASCADE to FK constraints on observations and session_summaries"),this.db.run("PRAGMA foreign_keys = OFF"),this.db.run("BEGIN TRANSACTION");let r=["id","memory_session_id","project","text","type","title","subtitle","facts","narrative","concepts","files_read","files_modified","prompt_number","discovery_tokens","created_at","created_at_epoch"],s=`
      CREATE TABLE observations_new (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        memory_session_id TEXT NOT NULL,
        project TEXT NOT NULL,
        text TEXT,
        type TEXT NOT NULL,
        title TEXT,
        subtitle TEXT,
        facts TEXT,
        narrative TEXT,
        concepts TEXT,
        files_read TEXT,
        files_modified TEXT,
        prompt_number INTEGER,
        discovery_tokens INTEGER DEFAULT 0,
        created_at TEXT NOT NULL,
        created_at_epoch INTEGER NOT NULL,
        FOREIGN KEY(memory_session_id) REFERENCES sdk_sessions(memory_session_id) ON DELETE CASCADE ON UPDATE CASCADE
      )
    `,o=`
      CREATE INDEX idx_observations_sdk_session ON observations(memory_session_id);
      CREATE INDEX idx_observations_project ON observations(project);
      CREATE INDEX idx_observations_type ON observations(type);
      CREATE INDEX idx_observations_created ON observations(created_at_epoch DESC);
    `,i=["id","memory_session_id","project","request","investigated","learned","completed","next_steps","files_read","files_edited","notes","prompt_number","discovery_tokens","created_at","created_at_epoch"],a=`
      CREATE TABLE session_summaries_new (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        memory_session_id TEXT NOT NULL,
        project TEXT NOT NULL,
        request TEXT,
        investigated TEXT,
        learned TEXT,
        completed TEXT,
        next_steps TEXT,
        files_read TEXT,
        files_edited TEXT,
        notes TEXT,
        prompt_number INTEGER,
        discovery_tokens INTEGER DEFAULT 0,
        created_at TEXT NOT NULL,
        created_at_epoch INTEGER NOT NULL,
        FOREIGN KEY(memory_session_id) REFERENCES sdk_sessions(memory_session_id) ON DELETE CASCADE ON UPDATE CASCADE
      )
    `,c=`
      CREATE INDEX idx_session_summaries_sdk_session ON session_summaries(memory_session_id);
      CREATE INDEX idx_session_summaries_project ON session_summaries(project);
      CREATE INDEX idx_session_summaries_created ON session_summaries(created_at_epoch DESC);
    `;try{e&&(this.db.run("DROP TRIGGER IF EXISTS observations_ai"),this.db.run("DROP TRIGGER IF EXISTS observations_ad"),this.db.run("DROP TRIGGER IF EXISTS observations_au"),this.db.run("DROP TABLE IF EXISTS observations_new"),this.recreateObservationsWithCascade(s,r,o)),t&&(this.db.run("DROP TRIGGER IF EXISTS session_summaries_ai"),this.db.run("DROP TRIGGER IF EXISTS session_summaries_ad"),this.db.run("DROP TRIGGER IF EXISTS session_summaries_au"),this.db.run("DROP TABLE IF EXISTS session_summaries_new"),this.recreateSessionSummariesWithCascade(a,i,c)),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(21,new Date().toISOString()),this.db.run("COMMIT"),this.db.run("PRAGMA foreign_keys = ON"),E.debug("DB","Successfully added ON UPDATE CASCADE to FK constraints")}catch(l){throw this.db.run("ROLLBACK"),this.db.run("PRAGMA foreign_keys = ON"),l instanceof Error?l:new Error(String(l))}}recreateObservationsWithCascade(e,t,r){this.db.run(e);let o=this.carryLiveColumnsOntoNewTable("observations","observations_new",t).map(i=>`"${i}"`).join(", ");this.db.run(`INSERT INTO observations_new (${o}) SELECT ${o} FROM observations`),this.db.run("DROP TABLE observations"),this.db.run("ALTER TABLE observations_new RENAME TO observations"),this.db.run(r),this.recreateFtsTriggersIfIndexed("observations")}recreateSessionSummariesWithCascade(e,t,r){this.db.run(e);let o=this.carryLiveColumnsOntoNewTable("session_summaries","session_summaries_new",t).map(i=>`"${i}"`).join(", ");this.db.run(`INSERT INTO session_summaries_new (${o}) SELECT ${o} FROM session_summaries`),this.db.run("DROP TABLE session_summaries"),this.db.run("ALTER TABLE session_summaries_new RENAME TO session_summaries"),this.db.run(r),this.recreateFtsTriggersIfIndexed("session_summaries")}addObservationContentHashColumn(){if(this.db.query("PRAGMA table_info(observations)").all().some(r=>r.name==="content_hash")){this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(22,new Date().toISOString());return}this.db.run("ALTER TABLE observations ADD COLUMN content_hash TEXT"),this.db.run("UPDATE observations SET content_hash = substr(hex(randomblob(8)), 1, 16) WHERE content_hash IS NULL"),this.db.run("CREATE INDEX IF NOT EXISTS idx_observations_content_hash ON observations(content_hash, created_at_epoch)"),E.debug("DB","Added content_hash column to observations table with backfill and index"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(22,new Date().toISOString())}addSessionCustomTitleColumn(){let e=this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(23),r=this.db.query("PRAGMA table_info(sdk_sessions)").all().some(s=>s.name==="custom_title");e&&r||(r||(this.db.run("ALTER TABLE sdk_sessions ADD COLUMN custom_title TEXT"),E.debug("DB","Added custom_title column to sdk_sessions table")),e||this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(23,new Date().toISOString()))}addSessionPlatformSourceColumn(){let t=this.db.query("PRAGMA table_info(sdk_sessions)").all().some(i=>i.name==="platform_source"),s=this.db.query("PRAGMA index_list(sdk_sessions)").all().some(i=>i.name==="idx_sdk_sessions_platform_source");this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(24)&&t&&s||(t||(this.db.run(`ALTER TABLE sdk_sessions ADD COLUMN platform_source TEXT NOT NULL DEFAULT '${b}'`),E.debug("DB","Added platform_source column to sdk_sessions table")),this.db.run(`
      UPDATE sdk_sessions
      SET platform_source = '${b}'
      WHERE platform_source IS NULL OR platform_source = ''
    `),s||this.db.run("CREATE INDEX IF NOT EXISTS idx_sdk_sessions_platform_source ON sdk_sessions(platform_source)"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(24,new Date().toISOString()))}addObservationModelColumns(){let e=this.db.query("PRAGMA table_info(observations)").all(),t=e.some(s=>s.name==="generated_by_model"),r=e.some(s=>s.name==="relevance_count");t&&r||(t||this.db.run("ALTER TABLE observations ADD COLUMN generated_by_model TEXT"),r||this.db.run("ALTER TABLE observations ADD COLUMN relevance_count INTEGER DEFAULT 0"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(26,new Date().toISOString()))}ensureSDKSessionsObservedColumns(){let e=this.db.query("PRAGMA table_info(sdk_sessions)").all(),t=e.some(s=>s.name==="observed_model"),r=e.some(s=>s.name==="observed_billing");t&&r||(t||this.db.run("ALTER TABLE sdk_sessions ADD COLUMN observed_model TEXT"),r||this.db.run("ALTER TABLE sdk_sessions ADD COLUMN observed_billing TEXT"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(50,new Date().toISOString()))}migrateToolUsePlatformIdentity(){this.db.transaction(()=>{Gr(this.db),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(71,new Date().toISOString()),K(this.db)<71&&this.db.run("PRAGMA user_version = 71")}).immediate()}ensureToolUsesTable(){Gr(this.db),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(51,new Date().toISOString())}ensureToolUseDisposition(){uo(this.db),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(66,new Date().toISOString())}ensureWorkStateTable(){Oo(this.db),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(61,new Date().toISOString())}migrateBranchSchema(){this.db.transaction(()=>{xo(this.db),Uo(this.db);let e=this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)");try{let t=new Date().toISOString();e.run(67,t),e.run(68,t)}finally{e.finalize()}K(this.db)<68&&this.db.run("PRAGMA user_version = 68")}).immediate()}migrateDeletedSessionsSchema(){this.db.transaction(()=>{ys(this.db),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(69,new Date().toISOString()),K(this.db)<69&&this.db.run("PRAGMA user_version = 69")}).immediate()}snapshotBeforeBranchSchema(){try{if(!this.db.query("SELECT 1 AS present FROM sqlite_master WHERE type = 'table' AND name = 'observations'").get())return;let r=this.db.query("PRAGMA database_list").all().find(s=>s.name==="main")?.file;if(!r||tr.default.basename(r)!==Le)return;new Gt({dataDir:tr.default.dirname(tr.default.resolve(r)),enabled:!0}).takeSnapshot()}catch(e){E.warn("DB","Could not snapshot memory before the branch schema migration; continuing",{},e instanceof Error?e:new Error(String(e)))}}ensureProjectRecencyIndexes(){this.db.run("CREATE INDEX IF NOT EXISTS idx_observations_project_nocase_recent ON observations(project COLLATE NOCASE, created_at_epoch DESC)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_observations_merged_into_nocase_recent ON observations(merged_into_project COLLATE NOCASE, created_at_epoch DESC)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_summaries_project_nocase_recent ON session_summaries(project COLLATE NOCASE, created_at_epoch DESC)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_summaries_merged_into_nocase_recent ON session_summaries(merged_into_project COLLATE NOCASE, created_at_epoch DESC)"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(63,new Date().toISOString())}ensureSessionCatalogRecencyIndex(){this.db.run(`CREATE INDEX IF NOT EXISTS idx_sdk_sessions_project_nocase_recent
      ON sdk_sessions(project COLLATE NOCASE, started_at_epoch DESC, id DESC)`)}ensureMergedIntoProjectCoveringIndexes(){this.db.run("CREATE INDEX IF NOT EXISTS idx_observations_merged_into_nocase_project ON observations(merged_into_project COLLATE NOCASE, project)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_summaries_merged_into_nocase_project ON session_summaries(merged_into_project COLLATE NOCASE, project)"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(64,new Date().toISOString())}ensureHookSpoolConsumedTable(){this.db.run(`
      CREATE TABLE IF NOT EXISTS hook_spool_consumed (
        entry_key TEXT PRIMARY KEY,
        consumed_at_epoch_ms INTEGER NOT NULL
      )
    `),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(62,new Date().toISOString())}ensureCommittedToolUsesTable(){this.db.run(`
      CREATE TABLE IF NOT EXISTS committed_observation_tool_uses (
        platform_source TEXT NOT NULL,
        content_session_id TEXT NOT NULL,
        tool_use_id TEXT NOT NULL,
        committed_at_epoch_ms INTEGER NOT NULL,
        PRIMARY KEY (platform_source, content_session_id, tool_use_id)
      )
    `),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(70,new Date().toISOString()),K(this.db)<70&&this.db.run("PRAGMA user_version = 70")}hasCommittedToolUse(e,t,r){return!t||!r?!1:this.db.prepare(`SELECT 1 FROM committed_observation_tool_uses
      WHERE platform_source = ? AND content_session_id = ? AND tool_use_id = ?`).get(C(e),t,r)!=null}markCommittedToolUses(e){if(!e.contentSessionId)throw new Error("Committed tool uses require a content session");let t=this.cachedStatement(`
      INSERT OR IGNORE INTO committed_observation_tool_uses
      (platform_source, content_session_id, tool_use_id, committed_at_epoch_ms)
      VALUES (?, ?, ?, ?)
    `),r=C(e.platformSource),s=Date.now();this.db.transaction(()=>{for(let o of new Set(e.toolUseIds))o&&t.run(r,e.contentSessionId,o,s)})()}isHookSpoolEntryConsumed(e){return this.db.prepare("SELECT 1 FROM hook_spool_consumed WHERE entry_key = ?").get(e)!=null}markHookSpoolEntryConsumed(e,t){this.db.prepare("INSERT INTO hook_spool_consumed (entry_key, consumed_at_epoch_ms) VALUES (?, ?) ON CONFLICT(entry_key) DO UPDATE SET consumed_at_epoch_ms = excluded.consumed_at_epoch_ms").run(e,t)}clearHookSpoolEntryConsumed(e){this.db.prepare("DELETE FROM hook_spool_consumed WHERE entry_key = ?").run(e)}pruneHookSpoolConsumedMarkersBefore(e){this.db.prepare("DELETE FROM hook_spool_consumed WHERE consumed_at_epoch_ms < ?").run(e)}ensureTelegramWrapupsTable(){this.db.run(`
      CREATE TABLE IF NOT EXISTS telegram_wrapups (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        platform_source TEXT NOT NULL,
        content_session_id TEXT NOT NULL,
        project TEXT NOT NULL,
        route_key TEXT NOT NULL,
        summary_created_at_epoch INTEGER NOT NULL,
        status TEXT NOT NULL CHECK(status IN ('claimed', 'sent')),
        claimed_at_epoch INTEGER NOT NULL,
        sent_at_epoch INTEGER,
        UNIQUE(platform_source, content_session_id, project, route_key)
      )
    `),this.db.run("CREATE INDEX IF NOT EXISTS idx_telegram_wrapups_platform_content ON telegram_wrapups(platform_source, content_session_id)"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(52,new Date().toISOString())}ensureReinforcementColumns(){let e=this.db.query("PRAGMA table_info(observations)").all();e.some(t=>t.name==="reinforcement_dates")||this.db.run("ALTER TABLE observations ADD COLUMN reinforcement_dates TEXT"),e.some(t=>t.name==="last_reinforced")||this.db.run("ALTER TABLE observations ADD COLUMN last_reinforced TEXT"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(Uc,new Date().toISOString())}dropWriteOnlyUserPromptsFtsAndScopeFtsUpdateTriggers(){let e=this.db.prepare(`
      SELECT name FROM sqlite_master
      WHERE type = 'trigger'
        AND name IN ('observations_au', 'session_summaries_au')
        AND sql NOT LIKE '%UPDATE OF%'
    `).all().map(r=>r.name),t=this.db.prepare(`
      SELECT name FROM sqlite_master
      WHERE name IN ('user_prompts_fts', 'user_prompts_ai', 'user_prompts_ad', 'user_prompts_au')
    `).all();if(e.length>0||t.length>0){this.db.run("BEGIN TRANSACTION");try{e.includes("observations_au")&&(this.db.run("DROP TRIGGER observations_au"),this.db.run(Et)),e.includes("session_summaries_au")&&(this.db.run("DROP TRIGGER session_summaries_au"),this.db.run(mt)),this.db.run("DROP TRIGGER IF EXISTS user_prompts_ai"),this.db.run("DROP TRIGGER IF EXISTS user_prompts_ad"),this.db.run("DROP TRIGGER IF EXISTS user_prompts_au"),this.db.run("DROP TABLE IF EXISTS user_prompts_fts"),this.db.run("COMMIT")}catch(r){throw this.db.run("ROLLBACK"),E.error("DB","Failed to scope FTS update triggers / drop user_prompts_fts, rolled back",{},r instanceof Error?r:new Error(String(r))),r}E.info("DB","Scoped FTS update triggers to indexed columns and dropped the write-only user_prompts_fts",{rescopedTriggers:e,droppedUserPromptsFts:t.length>0})}this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(54,new Date().toISOString())}ensureMergedIntoProjectColumns(){this.db.query("PRAGMA table_info(observations)").all().some(r=>r.name==="merged_into_project")||this.db.run("ALTER TABLE observations ADD COLUMN merged_into_project TEXT"),this.db.run("CREATE INDEX IF NOT EXISTS idx_observations_merged_into ON observations(merged_into_project)"),this.db.query("PRAGMA table_info(session_summaries)").all().some(r=>r.name==="merged_into_project")||this.db.run("ALTER TABLE session_summaries ADD COLUMN merged_into_project TEXT"),this.db.run("CREATE INDEX IF NOT EXISTS idx_summaries_merged_into ON session_summaries(merged_into_project)")}requeuePromptsDeadLetteredForSize(){if(this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(60))return;let t="canonical content: body exceeds % UTF-8 bytes";this.db.transaction(()=>{let r=this.db.prepare(`
        UPDATE user_prompts SET synced_at = NULL
        WHERE synced_at = -1 AND origin_device_id IS NULL
          AND CAST(id AS TEXT) IN (
            SELECT origin_local_id FROM sync_dead_letter
            WHERE lane = 'content' AND kind = 'prompt' AND reason LIKE ?
          )
      `).run(t);this.db.prepare(`
        DELETE FROM sync_dead_letter WHERE lane = 'content' AND kind = 'prompt' AND reason LIKE ?
      `).run(t),r.changes>0&&E.info("DB","Re-queued prompts quarantined for size before the cloud-sync prompt clamp",{prompts:r.changes}),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(60,new Date().toISOString())})()}ensureSessionProjectKeySourceColumn(){this.db.query("PRAGMA table_info(sdk_sessions)").all().some(t=>t.name==="project_key_source")||(this.db.run("ALTER TABLE sdk_sessions ADD COLUMN project_key_source TEXT"),E.debug("DB","Added project_key_source column to sdk_sessions table")),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(59,new Date().toISOString())}ensureSessionCwdColumn(){this.db.query("PRAGMA table_info(sdk_sessions)").all().some(t=>t.name==="cwd")||(this.db.run("ALTER TABLE sdk_sessions ADD COLUMN cwd TEXT"),E.debug("DB","Added cwd column to sdk_sessions table (#2864)")),this.db.run("CREATE INDEX IF NOT EXISTS idx_sdk_sessions_cwd ON sdk_sessions(cwd)"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(53,new Date().toISOString())}ensureProjectNocaseIndexes(){this.db.run("CREATE INDEX IF NOT EXISTS idx_observations_project_nocase ON observations(project COLLATE NOCASE)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_observations_merged_into_nocase ON observations(merged_into_project COLLATE NOCASE)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_summaries_project_nocase ON session_summaries(project COLLATE NOCASE)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_summaries_merged_into_nocase ON session_summaries(merged_into_project COLLATE NOCASE)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_sdk_sessions_project_nocase ON sdk_sessions(project COLLATE NOCASE)"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(55,new Date().toISOString())}ensureAdvisorCallsTable(){this.db.run(`
      CREATE TABLE IF NOT EXISTS advisor_calls (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        session_db_id INTEGER NOT NULL,
        content_session_id TEXT NOT NULL,
        project TEXT NOT NULL,
        platform_source TEXT NOT NULL,
        tool_use_id TEXT NOT NULL,
        advisor_model TEXT,
        cwd TEXT,
        last_user_message TEXT,
        transcript_path TEXT,
        transcript_byte_offset INTEGER,
        advice TEXT NOT NULL,
        occurred_at_epoch INTEGER NOT NULL,
        created_at TEXT NOT NULL,
        created_at_epoch INTEGER NOT NULL,
        FOREIGN KEY (session_db_id) REFERENCES sdk_sessions(id) ON DELETE CASCADE
      )
    `),this.db.run("CREATE UNIQUE INDEX IF NOT EXISTS idx_advisor_calls_tool_use ON advisor_calls(tool_use_id)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_advisor_calls_session ON advisor_calls(session_db_id)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_advisor_calls_project ON advisor_calls(project)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_advisor_calls_project_nocase ON advisor_calls(project COLLATE NOCASE)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_advisor_calls_occurred ON advisor_calls(occurred_at_epoch DESC)"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(58,new Date().toISOString())}recordAdvisorCall(e){let t=new Date,r=this.db.prepare(`
      INSERT OR IGNORE INTO advisor_calls
      (session_db_id, content_session_id, project, platform_source, tool_use_id, advisor_model, cwd, last_user_message, transcript_path, transcript_byte_offset, advice, occurred_at_epoch, created_at, created_at_epoch)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(e.sessionDbId,e.contentSessionId,e.project,e.platformSource,e.toolUseId,e.advisorModel??null,e.cwd??null,e.lastUserMessage??null,e.transcriptPath??null,e.transcriptByteOffset??null,e.advice,e.occurredAtEpoch,t.toISOString(),t.getTime());return r.changes>0?{id:Number(r.lastInsertRowid),inserted:!0}:{id:this.db.prepare("SELECT id FROM advisor_calls WHERE tool_use_id = ?").get(e.toolUseId)?.id??0,inserted:!1}}getAdvisorCalls(e,t,r,s){let o="SELECT * FROM advisor_calls",i=[],a=[];r?(a.push("project COLLATE NOCASE = ?"),i.push(r)):(a.push("project != ?"),i.push(Ye)),s&&(a.push("platform_source = ?"),i.push(s)),o+=` WHERE ${a.join(" AND ")}`,o+=" ORDER BY occurred_at_epoch DESC LIMIT ? OFFSET ?",i.push(t+1,e);let c=this.db.prepare(o).all(...i);return{items:c.slice(0,t),hasMore:c.length>t,offset:e,limit:t}}getAdvisorCallById(e){return this.db.prepare("SELECT * FROM advisor_calls WHERE id = ?").get(e)??null}addObservationSubagentColumns(){let e=this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(27),t=this.db.query("PRAGMA table_info(observations)").all(),r=t.some(i=>i.name==="agent_type"),s=t.some(i=>i.name==="agent_id");r||this.db.run("ALTER TABLE observations ADD COLUMN agent_type TEXT"),s||this.db.run("ALTER TABLE observations ADD COLUMN agent_id TEXT"),this.db.run("CREATE INDEX IF NOT EXISTS idx_observations_agent_type ON observations(agent_type)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_observations_agent_id ON observations(agent_id)");let o=this.db.query("PRAGMA table_info(pending_messages)").all();if(o.length>0){let i=o.some(c=>c.name==="agent_type"),a=o.some(c=>c.name==="agent_id");i||this.db.run("ALTER TABLE pending_messages ADD COLUMN agent_type TEXT"),a||this.db.run("ALTER TABLE pending_messages ADD COLUMN agent_id TEXT")}e||this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(27,new Date().toISOString())}ensurePendingMessagesToolUseIdColumn(){if(this.db.query("SELECT name FROM sqlite_master WHERE type='table' AND name='pending_messages'").all().length===0){this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(28,new Date().toISOString());return}this.db.query("PRAGMA table_info(pending_messages)").all().some(s=>s.name==="tool_use_id")||this.db.run("ALTER TABLE pending_messages ADD COLUMN tool_use_id TEXT"),this.db.run("BEGIN TRANSACTION");try{this.dedupePendingMessagesByToolUseId(),this.db.run("COMMIT")}catch(s){this.db.run("ROLLBACK");let o=s instanceof Error?s:new Error(String(s));throw E.error("DB","Failed to de-dupe pending_messages by tool_use_id, rolled back",{},o),s}}dedupePendingMessagesByToolUseId(){this.db.run(`
      DELETE FROM pending_messages
       WHERE id IN (
         SELECT id
           FROM (
             SELECT id,
                    ROW_NUMBER() OVER (
                      PARTITION BY session_db_id, tool_use_id
                      ORDER BY CASE status
                        WHEN 'processing' THEN 0
                        WHEN 'pending' THEN 1
                        ELSE 2
                      END, id
                    ) AS duplicate_rank
               FROM pending_messages
              WHERE tool_use_id IS NOT NULL
           )
          WHERE duplicate_rank > 1
         )
    `),this.db.run(`
      -- tool_use_id is optional for summaries and legacy rows; enforce de-dupe
      -- only for rows that came from a concrete tool-use event.
      CREATE UNIQUE INDEX IF NOT EXISTS ux_pending_session_tool
      ON pending_messages(session_db_id, tool_use_id)
      WHERE tool_use_id IS NOT NULL
    `),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(28,new Date().toISOString())}addObservationsUniqueContentHashIndex(){if(this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(29))return;let t=this.db.query("PRAGMA table_info(observations)").all(),r=t.some(o=>o.name==="memory_session_id"),s=t.some(o=>o.name==="content_hash");if(!r||!s){this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(29,new Date().toISOString());return}this.db.run("BEGIN TRANSACTION");try{this.dedupeObservationsByContentHash(),this.db.run("COMMIT")}catch(o){this.db.run("ROLLBACK");let i=o instanceof Error?o:new Error(String(o));throw E.error("DB","Failed to de-dupe observations by content_hash, rolled back",{},i),o}}dedupeObservationsByContentHash(){this.db.run(`
      UPDATE observations
         SET content_hash = '__null_migration_' || id || '__'
       WHERE content_hash IS NULL
    `),this.db.run(`
      DELETE FROM observations
       WHERE id IN (
         SELECT id
           FROM (
             SELECT id,
                    ROW_NUMBER() OVER (
                      PARTITION BY memory_session_id, content_hash
                      ORDER BY id
                    ) AS duplicate_rank
               FROM observations
           )
          WHERE duplicate_rank > 1
       )
    `),this.db.run(`
      CREATE UNIQUE INDEX IF NOT EXISTS ux_observations_session_hash
      ON observations(memory_session_id, content_hash)
    `),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(29,new Date().toISOString())}addObservationsMetadataColumn(){this.db.query("PRAGMA table_info(observations)").all().some(r=>r.name==="metadata")||(this.db.run("ALTER TABLE observations ADD COLUMN metadata TEXT"),E.debug("DB","Added metadata column to observations table (#2116)")),this.db.run(`
      CREATE INDEX IF NOT EXISTS idx_observations_source_fingerprint ON observations(
        project,
        CASE WHEN json_valid(metadata) THEN json_extract(metadata, '$.sourceFingerprint') END,
        id DESC
      ) WHERE CASE WHEN json_valid(metadata) THEN json_extract(metadata, '$.sourceFingerprint') END IS NOT NULL
    `),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(30,new Date().toISOString())}updateMemorySessionId(e,t){let r=this.db.prepare(`
      SELECT memory_session_id
      FROM sdk_sessions
      WHERE id = ?
    `).get(e);!r||r.memory_session_id===t||this.db.transaction(()=>{this.db.prepare(`
        UPDATE sdk_sessions
        SET memory_session_id = ?
        WHERE id = ?
      `).run(t,e),this.db.prepare(`
        UPDATE tool_uses
        SET memory_session_id = ?
        WHERE session_db_id = ?
      `).run(t,e),t&&this.requeuePromptSync(e)})()}enqueueMutationOp(e,t){if(!this.syncOpsEnabled)return;let r=JSON.parse(JSON.stringify(t));if(r.op==="set_prompt_session"){let s=r.target;s?.origin_device_id===null&&(s.origin_device_id="self")}Xt(r),t.op==="set_prompt_session"&&this.cachedStatement(`
        DELETE FROM sync_outbox
        WHERE json_valid(body)
          AND json_extract(body, '$.op') = 'set_prompt_session'
          AND json_extract(body, '$.target.origin_device_id') IS ?
          AND json_extract(body, '$.target.origin_local_id') = ?
      `).run(t.target?.origin_device_id??null,String(t.target?.origin_local_id??"")),this.cachedStatement(`
      INSERT INTO sync_outbox (op_uuid, rev, body, created_at_epoch)
      VALUES (?, ?, ?, ?)
    `).run((0,ft.randomUUID)(),String(e),JSON.stringify(t),Date.now())}requeuePromptSync(e){if(!this.syncOpsEnabled)return;let t=this.cachedStatement(`
      SELECT memory_session_id, project, content_session_id, platform_source
      FROM sdk_sessions WHERE id = ?
    `).get(e);if(!t?.memory_session_id)return;this.db.transaction(()=>{let s=this.cachedStatement(`
        SELECT CAST(id AS TEXT) AS id, CAST(sync_rev AS TEXT) AS sync_rev FROM user_prompts
        WHERE session_db_id = ? AND origin_device_id IS NULL
      `).all(e);if(s.length===0)return;let o=this.cachedStatement(`
        UPDATE user_prompts SET sync_rev = ?, synced_at = NULL
        WHERE id = ? AND origin_device_id IS NULL
      `);for(let i of s){let a=it(i.sync_rev);o.run(a,i.id),this.enqueueMutationOp(a,{op:"set_prompt_session",target:{origin_device_id:null,origin_local_id:i.id},fields:{memory_session_id:t.memory_session_id,project:t.project,content_session_id:t.content_session_id,platform_source:t.platform_source}})}})()}markSessionCompleted(e){let t=Date.now(),r=new Date(t).toISOString();this.db.prepare(`
      UPDATE sdk_sessions
      SET status = 'completed', completed_at = ?, completed_at_epoch = ?
      WHERE id = ?
    `).run(r,t,e)}reopenCompletedSession(e){this.db.prepare(`
      UPDATE sdk_sessions
      SET status = 'active', completed_at = NULL, completed_at_epoch = NULL
      WHERE id = ? AND status = 'completed'
    `).run(e)}ensureMemorySessionIdRegistered(e,t,r){let s=this.db.prepare(`
      SELECT id, memory_session_id, worker_port FROM sdk_sessions WHERE id = ?
    `).get(e);if(!s)throw new Error(`Session ${e} not found in sdk_sessions`);return s.memory_session_id===null?(this.db.transaction(()=>{this.db.prepare(`
          UPDATE sdk_sessions SET memory_session_id = ? WHERE id = ?
        `).run(t,e),this.requeuePromptSync(e)})(),E.info("DB","Registered memory_session_id before storage (FK fix)",{sessionDbId:e,newId:t})):s.memory_session_id!==t&&E.debug("DB","Keeping the registered memory_session_id",{sessionDbId:e,registered:s.memory_session_id,offered:t}),typeof r=="number"&&s.worker_port!==r&&this.db.prepare(`
        UPDATE sdk_sessions SET worker_port = ? WHERE id = ?
      `).run(r,e),s.memory_session_id??t}getProjectReadKeys(e){return qt(this.db,e)}getAllProjects(e){let t=e?C(e):void 0,r=`
      SELECT DISTINCT project
      FROM sdk_sessions
      WHERE project IS NOT NULL AND project != ''
        AND project != ?
    `,s=[Ye];return t&&(r+=" AND COALESCE(platform_source, ?) = ?",s.push(b,t)),r+=" ORDER BY project ASC",this.db.prepare(r).all(...s).map(i=>i.project)}getProjectCatalog(){let e=this.db.prepare(`
      SELECT
        COALESCE(platform_source, '${b}') as platform_source,
        project,
        MAX(started_at_epoch) as latest_epoch
      FROM sdk_sessions
      WHERE project IS NOT NULL AND project != ''
        AND project != ?
      GROUP BY COALESCE(platform_source, '${b}'), project
      ORDER BY latest_epoch DESC
    `).all(Ye),t=[],r=new Set,s=new Map;for(let i of e){let a=C(i.platform_source),c=s.get(a);c||s.set(a,c=new Set),c.add(i.project),r.has(i.project)||(r.add(i.project),t.push(i.project))}let o=Is([...s.keys()]);return{projects:t,sources:o,projectsBySource:Object.fromEntries(o.map(i=>[i,[...s.get(i)??[]]]))}}getSessionCatalog(e={}){let t=Math.min(Math.max(Math.trunc(e.limit??kc),1),Pc),r=Math.max(Math.trunc(e.offset??0),0),s=`
      SELECT
        s.content_session_id,
        s.project,
        COALESCE(s.platform_source, '${b}') as platform_source,
        s.custom_title,
        s.started_at_epoch,
        (
          (SELECT COUNT(*) FROM observations o WHERE o.memory_session_id = s.memory_session_id)
          + (SELECT COUNT(*) FROM session_summaries ss WHERE ss.memory_session_id = s.memory_session_id)
          + (SELECT COUNT(*) FROM user_prompts up WHERE up.session_db_id = s.id)
        ) as item_count
      FROM sdk_sessions s
      WHERE s.project IS NOT NULL AND s.project != ''
        AND s.project != ?
    `,o=[Ye],i="";e.platformSource&&(i=` AND COALESCE(s.platform_source, '${b}') = ?`,o.push(C(e.platformSource)));let a=e.project,c=()=>{let d=a?qt(this.db,[a],{includeStoredSpellings:!1}):[],u=a?se("s",d.length?d:[a],{includeMerged:!1}):null,m=this.db.prepare(`${s}${i}${u?` AND ${u.sql}`:""}
        ORDER BY s.started_at_epoch DESC, s.id DESC LIMIT ? OFFSET ?
      `).all(...o,...u?.params??[],t+1,r);if(a&&d.length>1){let p=lt(a);for(let _ of m)lt(_.project)!==p&&(_.merged_into_project=a)}return m},l=a?this.db.transaction(c)():c();return{sessions:l.slice(0,t),hasMore:l.length>t}}getUserPromptById(e){return this.db.prepare(`
      SELECT
        up.*,
        s.memory_session_id,
        s.project,
        COALESCE(s.platform_source, '${b}') as platform_source
      FROM user_prompts up
      JOIN sdk_sessions s ON up.session_db_id = s.id
      WHERE up.id = ?
    `).get(e)}findRecentDuplicateUserPrompt(e,t,r,s,o){return oi(this.db,e,pt(t),r,this.resolvePromptSessionDbId(e,s)??void 0,o)}getRecentSessionsWithStatus(e,t=3,r){let s=this.getProjectReadKeys([e]),o=se("s",s.length?s:[e],{includeMerged:!1}),i=[...o.params],a="";return r&&(a=`AND COALESCE(NULLIF(s.platform_source, ''), '${b}') = ?`,i.push(C(r))),i.push(t),this.db.prepare(`
      SELECT * FROM (
        SELECT
          s.memory_session_id,
          s.status,
          s.started_at,
          s.started_at_epoch,
          s.user_prompt,
          EXISTS (SELECT 1 FROM session_summaries sum
            WHERE sum.memory_session_id = s.memory_session_id) as has_summary
        FROM sdk_sessions s
        WHERE ${o.sql} AND s.memory_session_id IS NOT NULL
        ${a}
        ORDER BY s.started_at_epoch DESC
        LIMIT ?
      )
      ORDER BY started_at_epoch ASC
    `).all(...i)}getObservationsForSession(e,t){let r=[e],s="";return t&&(s=`
        AND EXISTS (
          SELECT 1
          FROM sdk_sessions s
          WHERE s.memory_session_id = observations.memory_session_id
            AND COALESCE(NULLIF(s.platform_source, ''), '${b}') = ?
        )
      `,r.push(C(t))),this.db.prepare(`
      SELECT title, subtitle, type, prompt_number
      FROM observations
      WHERE memory_session_id = ?
      ${s}
      ORDER BY created_at_epoch ASC
    `).all(...r)}getObservationById(e,t){return t?this.db.prepare(`
      SELECT o.*
      FROM observations o
      LEFT JOIN sdk_sessions s ON s.memory_session_id = o.memory_session_id
      WHERE o.id = ?
        AND COALESCE(NULLIF(s.platform_source, ''), '${b}') = ?
    `).get(e,C(t))||null:this.db.prepare(`
        SELECT *
        FROM observations
        WHERE id = ?
      `).get(e)||null}upsertToolUse(e){return mo(this.db,e)}linkToolUsesToObservation(e){return fo(this.db,e)}setToolUseDisposition(e){return _o(this.db,e)}findSessionsWithPendingToolUses(e){return po(this.db,e)}getPendingToolUses(e,t){return Eo(this.db,e,t)}getToolUsesByIds(e,t={}){return ho(this.db,e,t)}queryToolUseIndex(e={}){return To(this.db,e)}queryToolUses(e={}){return So(this.db,e)}appendWorkStateEntry(e){let t=Ao(this.db,e);return ne({projects:[e.project]},"appendWorkStateEntry"),t}getWorkStateEntries(e,t){return Io(yo(this.db,this.getProjectReadKeys(e),t),e)}countToolUses(e={}){return bo(this.db,e)}getObservationsByIds(e,t={}){if(e.length===0)return[];let{orderBy:r="date_desc",platformSource:s,type:o,concepts:i,files:a}=t,c=un(t.limit),l=le(t),d=r==="relevance",u=r==="date_asc"?"ASC":"DESC",m=d?"":`ORDER BY ${Mt("o.created_at_epoch")} ${u}, o.id ${u}`,p=c&&!d?"LIMIT ?":"",_=[JSON.stringify(e)],f=[];if(dn(t.dateRange,"o.created_at_epoch",f,_),l.length>0){let g=se("o",l,{includeMerged:!0});f.push(g.sql),_.push(...g.params)}if(s&&(f.push(`COALESCE(NULLIF(s.platform_source, ''), '${b}') = ?`),_.push(C(s))),o)if(Array.isArray(o)){let g=o.map(()=>"?").join(",");f.push(`o.type IN (${g})`),_.push(...o)}else f.push("o.type = ?"),_.push(o);if(i){let g=Array.isArray(i)?i:[i],T=g.map(()=>`EXISTS (SELECT 1 FROM json_each(${hi}) WHERE type = 'text' AND value = ?)`);T.length>0&&(_.push(...g),f.push(`(${T.join(" OR ")})`))}if(a){let g=Array.isArray(a)?a:[a],T=R=>`CASE WHEN json_valid(${R}) THEN CASE WHEN json_type(${R}) = 'array' THEN ${R} ELSE '[]' END ELSE '[]' END`,A=g.map(()=>`(EXISTS (SELECT 1 FROM json_each(${T("o.files_read")}) WHERE type = 'text' AND replace(value, '\\', '/') LIKE ? ESCAPE '\\') OR EXISTS (SELECT 1 FROM json_each(${T("o.files_modified")}) WHERE type = 'text' AND replace(value, '\\', '/') LIKE ? ESCAPE '\\'))`);A.length>0&&(g.forEach(R=>{let U=R.replace(/\\/g,"/").replace(/[\\%_]/g,"\\$&");_.push(`%${U}%`,`%${U}%`)}),f.push(`(${A.join(" OR ")})`))}let O=f.length>0?`WHERE o.id IN (SELECT value FROM json_each(?)) AND ${f.join(" AND ")}`:"WHERE o.id IN (SELECT value FROM json_each(?))";p&&_.push(c);let N=this.db.prepare(`
      SELECT o.*
      FROM observations o
      LEFT JOIN sdk_sessions s ON s.memory_session_id = o.memory_session_id
      ${O}
      ${m}
      ${p}
    `).all(..._);if(!d)return N;let v=new Map(N.map(g=>[g.id,g])),h=e.map(g=>v.get(g)).filter(g=>!!g);return c?h.slice(0,c):h}getSummaryForSession(e,t){let r=[e],s="";return t&&(s=`
        AND EXISTS (
          SELECT 1
          FROM sdk_sessions sdk
          WHERE sdk.memory_session_id = session_summaries.memory_session_id
            AND COALESCE(NULLIF(sdk.platform_source, ''), '${b}') = ?
        )
      `,r.push(C(t))),this.db.prepare(`
      SELECT
        request, investigated, learned, completed, next_steps,
        files_read, files_edited, notes, prompt_number, created_at,
        created_at_epoch
      FROM session_summaries
      WHERE memory_session_id = ?
      ${s}
      ORDER BY created_at_epoch DESC, id DESC
      LIMIT 1
    `).get(...r)||null}getSessionById(e){return this.db.prepare(`
      SELECT id, content_session_id, memory_session_id, project,
             COALESCE(platform_source, '${b}') as platform_source,
             user_prompt, custom_title, status,
             observed_model, observed_billing
      FROM sdk_sessions
      WHERE id = ?
      LIMIT 1
    `).get(e)||null}findSessionDbIdByContentSessionId(e,t){return this.db.prepare(`
      SELECT id
      FROM sdk_sessions
      WHERE COALESCE(NULLIF(platform_source, ''), ?) = ?
        AND content_session_id = ?
      LIMIT 1
    `).get(b,C(t),e)?.id??null}setSessionObservedMetadata(e,t,r){this.db.prepare(`
      UPDATE sdk_sessions
      SET observed_model = COALESCE(?, observed_model),
          observed_billing = COALESCE(?, observed_billing)
      WHERE id = ?
    `).run(t||null,r||null,e)}getSdkSessionsBySessionIds(e,t=[]){if(e.length===0&&t.length===0)return[];let r=[...new Set(e),...new Set(t)],s=new Map;for(let o=0;o<r.length;o+=500){let i=r.slice(o,o+500),a=i.filter(u=>typeof u=="string"),c=i.filter(u=>typeof u=="number"),l=[];a.length&&l.push(`memory_session_id IN (${a.map(()=>"?").join(",")})`),c.length&&l.push(`id IN (SELECT session_db_id FROM user_prompts WHERE id IN (${c.map(()=>"?").join(",")}))`);let d=this.db.prepare(`
        SELECT id, content_session_id, memory_session_id, project,
               COALESCE(platform_source, '${b}') as platform_source,
               user_prompt, custom_title,
               started_at, started_at_epoch, completed_at, completed_at_epoch, status
        FROM sdk_sessions
        WHERE ${l.join(" OR ")}
        ORDER BY started_at_epoch DESC
      `);for(let u of d.all(...i))s.set(u.id,u)}return[...s.values()].sort((o,i)=>i.started_at_epoch-o.started_at_epoch)}getPromptNumberFromUserPrompts(e,t,r,s={}){let o=this.resolvePromptSessionDbId(e,t),i=o!==null?"session_db_id = ?":"content_session_id = ?",a=o!==null?o:e;if(r!==void 0)return this.getPromptBoundaryAtTime(e,t,r,s.includePrivateTurns!==!1)?.promptNumber??0;let l=this.db.prepare(`
      SELECT COALESCE(MAX(prompt_number), 0) as count FROM user_prompts WHERE ${i}
    `).get(a).count;if(o!==null&&s.includePrivateTurns!==!1){let d=this.db.prepare("SELECT COALESCE(MAX(prompt_number), 0) as count FROM private_prompt_turns WHERE session_db_id = ?").get(o);l=Math.max(l,d.count)}return l}getPromptBoundaryAtTime(e,t,r,s=!0){let o=this.resolvePromptSessionDbId(e,t),i=o!==null?"session_db_id = ?":"content_session_id = ?";return this.db.prepare(`
      SELECT id, kind, prompt_number AS promptNumber, prompt_text AS promptText FROM (
        SELECT id, 'public' AS kind, prompt_number, prompt_text, created_at_epoch
        FROM user_prompts WHERE ${i}
        UNION ALL
        SELECT prompt_number AS id, 'private' AS kind, prompt_number, '' AS prompt_text, created_at_epoch
        FROM private_prompt_turns WHERE session_db_id = ? AND ?
      ) WHERE created_at_epoch <= ?
      ORDER BY created_at_epoch DESC, prompt_number DESC, kind ASC, id DESC LIMIT 1
    `).get(o??e,o,s?1:0,r)}savePrivatePromptTurn(e,t,r,s){return this.db.transaction(()=>{let o=r!=null&&Number.isSafeInteger(r)&&r>0?r:Date.now(),i=s?this.db.prepare("SELECT prompt_number FROM private_prompt_turns WHERE session_db_id = ? AND native_prompt_id = ?").get(t,s):this.db.prepare("SELECT prompt_number FROM private_prompt_turns WHERE session_db_id = ? AND created_at_epoch = ? AND native_prompt_id IS NULL").get(t,o);if(i)return i.prompt_number;let a=this.getPromptNumberFromUserPrompts(e,t)+1;return this.db.prepare("INSERT INTO private_prompt_turns(session_db_id, prompt_number, created_at_epoch, native_prompt_id) VALUES (?, ?, ?, ?)").run(t,a,o,s??null),this.db.prepare("SELECT COALESCE(MAX(prompt_number), 0) as n FROM private_prompt_turns WHERE session_db_id = ?").get(t).n}).immediate()}hasPrivatePromptTurnAfter(e,t){return this.db.prepare("SELECT 1 FROM private_prompt_turns WHERE session_db_id = ? AND prompt_number > ? LIMIT 1").get(e,t)!==null}latestPromptTurnBoundaryAt(e){return this.db.prepare(`
      SELECT MAX(at) AS at FROM (
        SELECT MAX(created_at_epoch) AS at FROM user_prompts WHERE session_db_id = ?
        UNION ALL
        SELECT MAX(created_at_epoch) AS at FROM private_prompt_turns WHERE session_db_id = ?
      )
    `).get(e,e)?.at??null}getLatestPromptTextFromUserPrompts(e,t){let r=this.resolvePromptSessionDbId(e,t),s=r!==null?"session_db_id = ?":"content_session_id = ?",o=r!==null?r:e;return this.db.prepare(`
      SELECT prompt_text
      FROM user_prompts
      WHERE ${s}
        AND prompt_text IS NOT NULL
        AND length(trim(prompt_text)) > 0
      ORDER BY prompt_number DESC, created_at_epoch DESC
      LIMIT 1
    `).get(o)?.prompt_text??null}getPromptTextByNumber(e,t){return this.db.prepare(`
      SELECT prompt_text
      FROM user_prompts
      WHERE session_db_id = ? AND prompt_number = ?
        AND prompt_text IS NOT NULL
        AND length(trim(prompt_text)) > 0
      ORDER BY created_at_epoch DESC
      LIMIT 1
    `).get(e,t)?.prompt_text??null}isSessionDeleted(e,t,r){return Ht(this.db,e,t,r)}restoreDeletedSession(e,t){return this.db.prepare("DELETE FROM deleted_sessions WHERE content_session_id = ? AND platform_source = ?").run(e,C(t)).changes>0}createSDKSession(e,t,r,s,o){let i=new Date,a=i.getTime(),c=o?C(o):b;if(this.isSessionDeleted(e,c))return 0;let l=pt(r);return s&&this.validateSetTitleMutation(e,c,s),this.db.transaction(()=>{let d=this.db.prepare(`
        SELECT id, platform_source
        FROM sdk_sessions
        WHERE COALESCE(NULLIF(platform_source, ''), ?) = ?
          AND content_session_id = ?
      `).get(b,c,e);if(d){if(t&&this.db.prepare(`
            UPDATE sdk_sessions SET project = ?
            WHERE id = ? AND (project IS NULL OR project = '' OR (project = 'unknown' AND cwd IS NULL))
          `).run(t,d.id),l&&l!==sn&&this.db.prepare(`
            UPDATE sdk_sessions SET user_prompt = ?
            WHERE id = ? AND (user_prompt IS NULL OR user_prompt = '' OR user_prompt = ?)
          `).run(l,d.id,sn),s){let m=this.db.prepare("SELECT custom_title FROM sdk_sessions WHERE id = ?").get(d.id);m&&m.custom_title===null&&(this.db.prepare(`
              UPDATE sdk_sessions SET custom_title = ?
              WHERE id = ? AND custom_title IS NULL
            `).run(s,d.id),this.enqueueSetTitleOp(e,c,s))}return d.id}let u=this.db.prepare(`
        INSERT INTO sdk_sessions
        (content_session_id, memory_session_id, project, platform_source, user_prompt, custom_title, started_at, started_at_epoch, status)
        VALUES (?, NULL, ?, ?, ?, ?, ?, ?, 'active')
      `).run(e,t,c,l,s||null,i.toISOString(),a);return s&&this.enqueueSetTitleOp(e,c,s),Number(u.lastInsertRowid)}).immediate()}setSessionCwd(e,t,r){t.trim()&&this.db.prepare("UPDATE sdk_sessions SET cwd = ?, project_key_source = ? WHERE id = ? AND cwd IS NULL").run(t,r??null,e)}getSessionCwd(e){return this.db.prepare("SELECT cwd FROM sdk_sessions WHERE id = ?").get(e)?.cwd??null}enqueueSetTitleOp(e,t,r){let s=this.validateSetTitleMutation(e,t,r);this.enqueueMutationOp("1",s)}validateSetTitleMutation(e,t,r){let s={op:"set_title",target:{content_session_id:e,platform_source:t},fields:{custom_title:r}};return Xt(s),s}saveUserPrompt(e,t,r,s,o,i,a){let c=a!==void 0&&Number.isSafeInteger(a)&&a>0&&a<=864e13?a:Date.now(),l=new Date(c),d=pt(r),u=this.resolvePromptSessionDbId(e,s);return this.db.prepare(`
      INSERT INTO user_prompts
      (session_db_id, content_session_id, prompt_number, prompt_text, created_at, created_at_epoch, native_prompt_id, native_prompt_hash)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(u,e,t,d,l.toISOString(),c,o??null,i??null).lastInsertRowid}saveNativeUserPrompt(e,t,r,s,o=s,i){if(!r||r.length>256||/[\s\x00-\x1f\x7f]/.test(r))throw new Error("Invalid native prompt identity");let a=pt(s),c=(0,ft.createHash)("sha256").update(Zt(o).trim()).digest("hex");return this.db.transaction(()=>{let l=this.db.prepare(`SELECT id, prompt_number, native_prompt_hash FROM user_prompts
        WHERE session_db_id = ? AND native_prompt_id = ?`).get(t,r);if(l){if(l.native_prompt_hash!==c)throw new Error("Native prompt identity was reused with different text");return{id:l.id,promptNumber:l.prompt_number,duplicate:!0}}let d=this.getPromptNumberFromUserPrompts(e,t)+1;return this.reopenCompletedSession(t),{id:this.saveUserPrompt(e,d,a,t,r,c,i),promptNumber:d,duplicate:!1}}).immediate()}getUserPrompt(e,t,r,s){if(s!==void 0){let c=this.getPromptBoundaryAtTime(e,r,s);return c?.kind==="private"?"":c?.promptText??null}let o=this.resolvePromptSessionDbId(e,r);if(o!==null){let c=this.db.prepare(`
        SELECT prompt_text
        FROM user_prompts
        WHERE session_db_id = ? AND prompt_number = ?
        LIMIT 1
      `).get(o,t);return c?c.prompt_text:this.db.prepare("SELECT 1 FROM private_prompt_turns WHERE session_db_id = ? AND prompt_number = ?").get(o,t)?"":null}let a=this.db.prepare(`
      SELECT prompt_text
      FROM user_prompts
      WHERE content_session_id = ? AND prompt_number = ?
      LIMIT 1
    `).get(e,t);return a?a.prompt_text:null}dedupConfig(){let e=Q.loadFromFile(fe),t=(s,o)=>{let i=Number(e[s]);return Number.isFinite(i)?i:o},r=(s,o)=>Math.trunc(t(s,o));return{enabled:e.MEMINDEX_DEDUP_ENABLED==="true",cosineThreshold:t("MEMINDEX_DEDUP_COSINE_THRESHOLD",.8),idfVetoDf:r("MEMINDEX_DEDUP_IDF_VETO_DF",10),minSharedTokens:r("MEMINDEX_DEDUP_MIN_SHARED_TOKENS",2),maxScan:r("MEMINDEX_DEDUP_MAX_SCAN",2e3),maxBackfillRows:r("MEMINDEX_DEDUP_MAX_BACKFILL_ROWS",5e4),minProjectDocs:r("MEMINDEX_DEDUP_MIN_PROJECT_DOCS",10)}}listDedupCandidates(e,t=100,r){let s="SELECT c.id, c.project, c.method, c.score, c.status, c.created_at_epoch, c.observation_id, o1.title AS observation_title, c.duplicate_of_id, o2.title AS duplicate_of_title FROM observation_dedup_candidates c JOIN observations o1 ON o1.id = c.observation_id JOIN observations o2 ON o2.id = c.duplicate_of_id ",o="(? IS NULL OR c.status = ?) ",i="ORDER BY c.score DESC, c.id DESC LIMIT ?",a=r??null,c=Number.isFinite(t)?Math.max(1,Math.trunc(t)):100;return e?this.db.prepare(`${s}WHERE c.project = ? AND ${o}${i}`).all(e,a,a,c):this.db.prepare(`${s}WHERE ${o}${i}`).all(a,a,c)}resolveDedupCandidate(e,t){return this.db.prepare("UPDATE observation_dedup_candidates SET status = ? WHERE id = ?").run(t,e).changes>0}isDedupEnabled(){return this.dedupConfig().enabled}runDedupScan(){return ri(this.db,this.dedupConfig())}maintainDedupOnInsert(e,t,r,s){Jo(this.db,e,r),ti(this.db,e,s.minProjectDocs)&&ni(this.db,e,t,r,s)}storeObservation(e,t,r,s,o=0,i,a,c={}){if(!$r(r.title))throw new Error("storeObservation requires a non-empty title");let l=this.storeObservations(e,t,[r],null,s,o,i,a,c);return{id:l.observationIds[0],createdAtEpoch:l.createdAtEpoch,mergedIntoExisting:l.mergedIntoExisting[0]??!1}}storeSummary(e,t,r,s,o=0,i){let a=i??Date.now(),c=new Date(a).toISOString(),d=this.db.prepare(`
      INSERT INTO session_summaries
      (memory_session_id, project, request, investigated, learned, completed,
       next_steps, files_read, files_edited, notes, prompt_number, discovery_tokens, created_at, created_at_epoch)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(e,t,r.request,r.investigated,r.learned,r.completed,r.next_steps,JSON.stringify(r.files_read??[]),JSON.stringify(r.files_edited??[]),r.notes,s||null,o,c,a);return ne({projects:[t]},"storeSummary"),{id:Number(d.lastInsertRowid),createdAtEpoch:a}}storeObservations(e,t,r,s,o,i=0,a,c,l={}){let d=a??Date.now(),u=new Date(d).toISOString(),m=oo(d),p=new Date(d),_=this.dedupConfig(),f=C(this.cachedStatement("SELECT platform_source FROM sdk_sessions WHERE memory_session_id = ? LIMIT 1").get(e)?.platform_source),I=this.db.transaction(()=>{let N=[],v=[],h=[],g=this.cachedStatement(`
        INSERT INTO observations
        (memory_session_id, project, type, title, subtitle, facts, narrative, concepts,
         files_read, files_modified, prompt_number, discovery_tokens, agent_type, agent_id, content_hash, created_at, created_at_epoch,
         generated_by_model, metadata, title_norm_key, reinforcement_dates, last_reinforced, branch)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(memory_session_id, content_hash) DO NOTHING
        RETURNING id
      `),T=this.cachedStatement("SELECT id, type, subtitle, facts, concepts FROM observations WHERE memory_session_id = ? AND content_hash = ?");for(let R of r){if(!$r(R.title)){E.debug("DB","Skipping observation with empty title");continue}let U=eo(e,R.title,R.narrative),D=Vt(U,R),k=U,q=T.get(e,D);if(q){dt(this.db,q.id,p),N.push(q.id),v.push(!1);continue}let V=_t(t,f,R.title,$e(R.agent_id,R.agent_type));if(_.enabled){let ye=T.get(e,k);if(ye&&Vt(U,ye)!==D&&(k=D,ye=null),ye){dt(this.db,ye.id,p),N.push(ye.id),v.push(!1);continue}let gt=l.skipTitleDedup?null:Vo(this.db,t,V,R.title);if(gt){this.cachedStatement("UPDATE observations SET occurrence_count = occurrence_count + 1 WHERE id = ?").run(gt.id),dt(this.db,gt.id,p),N.push(gt.id),v.push(!0);continue}}let B=()=>g.all(e,t,R.type,R.title,R.subtitle,JSON.stringify(R.facts),R.narrative,JSON.stringify(R.concepts),JSON.stringify(R.files_read),JSON.stringify(R.files_modified),o||null,i,R.agent_type??null,R.agent_id??null,k,u,d,c||null,R.metadata??null,V,m.dates,m.lastReinforced,l.branch??null)[0],P=B(),W=P?null:T.get(e,k);if(W&&k===U&&Vt(U,W)!==D&&(k=D,P=B(),W=P?null:T.get(e,k)),P){_.enabled&&this.maintainDedupOnInsert(t,P.id,R.title,_),this.indexObservationFiles(P.id,R.files_read,R.files_modified),N.push(P.id),v.push(!1),h.push(P.id);continue}if(!W)throw new Error(`storeObservations: ON CONFLICT without existing row for content_hash=${k}`);dt(this.db,W.id,p),N.push(W.id),v.push(!1)}if(h.length>1){let R=this.cachedStatement("UPDATE observations SET discovery_tokens = ? WHERE id = ?"),U=pn(i,h.length);h.forEach((D,k)=>R.run(U[k],D))}let A=null;if(s){let R=Ti(r),U=s.files_read??R.files_read,D=s.files_edited??R.files_edited,q=this.cachedStatement(`
          INSERT INTO session_summaries
          (memory_session_id, project, request, investigated, learned, completed,
           next_steps, files_read, files_edited, notes, prompt_number, discovery_tokens, created_at, created_at_epoch)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(e,t,s.request,s.investigated,s.learned,s.completed,s.next_steps,JSON.stringify(U),JSON.stringify(D),s.notes,o||null,i,u,d);A=Number(q.lastInsertRowid)}return l.committedToolUses?.toolUseIds.length&&this.markCommittedToolUses(l.committedToolUses),{observationIds:N,mergedIntoExisting:v,insertedObservationIds:h,summaryId:A,createdAtEpoch:d}}).immediate();return ne({projects:[t]},"storeObservations"),I}updateDiscoveryTokens(e,t,r){if(e.length===0&&t===null)return;let s=new Set;this.db.transaction(()=>{let o=this.cachedStatement(`UPDATE observations SET discovery_tokens = ?,
        synced_at = CASE WHEN discovery_tokens IS NOT ? THEN NULL ELSE synced_at END
        WHERE id = ? AND discovery_tokens IS NOT ? RETURNING project, merged_into_project`),i=this.cachedStatement("SELECT 1 FROM observations WHERE id = ?"),a=[...new Set(e)].filter(l=>i.get(l)!=null),c=pn(r,a.length);for(let[l,d]of a.entries()){let u=c[l],m=o.all(u,u,d,u);for(let p of m)for(let _ of _n(p))s.add(_)}t!==null&&this.cachedStatement(`UPDATE session_summaries SET discovery_tokens = ?,
          synced_at = CASE WHEN discovery_tokens IS NOT ? THEN NULL ELSE synced_at END WHERE id = ?`).run(r,r,t)})(),s.size>0&&ne({projects:[...s]},"updateDiscoveryTokens")}getSessionSummariesByIds(e,t={}){if(e.length===0)return[];let{orderBy:r="date_desc",platformSource:s}=t,o=un(t.limit),i=le(t),a=r==="relevance",c=r==="date_asc"?"ASC":"DESC",l=a?"":`ORDER BY ${Mt("ss.created_at_epoch")} ${c}, ss.id ${c}`,d=o&&!a?"LIMIT ?":"",u=[JSON.stringify(e)],m=[];if(dn(t.dateRange,"ss.created_at_epoch",m,u),i.length>0){let N=se("ss",i,{includeMerged:!0});m.push(N.sql),u.push(...N.params)}s&&(m.push(`COALESCE(NULLIF(s.platform_source, ''), '${b}') = ?`),u.push(C(s)));let p=m.length>0?`AND ${m.join(" AND ")}`:"";d&&u.push(o);let f=this.db.prepare(`
      SELECT ss.*
      FROM session_summaries ss
      LEFT JOIN sdk_sessions s ON s.memory_session_id = ss.memory_session_id
      WHERE ss.id IN (SELECT value FROM json_each(?)) ${p}
      ${l}
      ${d}
    `).all(...u);if(!a)return f;let O=new Map(f.map(N=>[N.id,N])),I=e.map(N=>O.get(N)).filter(N=>!!N);return o?I.slice(0,o):I}getUserPromptsByIds(e,t={}){if(e.length===0)return[];let{orderBy:r="date_desc",platformSource:s}=t,o=un(t.limit),i=le(t),a=r==="relevance",c=r==="date_asc"?"ASC":"DESC",l=a?"":`ORDER BY ${Mt("up.created_at_epoch")} ${c}, up.id ${c}`,d=o&&!a?"LIMIT ?":"",u=[JSON.stringify(e)],m=[];if(dn(t.dateRange,"up.created_at_epoch",m,u),i.length>0){let N=se("s",i,{includeMerged:!1});m.push(N.sql),u.push(...N.params)}s&&(m.push(`COALESCE(NULLIF(s.platform_source, ''), '${b}') = ?`),u.push(C(s)));let p=m.length>0?`AND ${m.join(" AND ")}`:"";d&&u.push(o);let f=this.db.prepare(`
      SELECT
        up.*,
        s.project,
        s.memory_session_id,
        COALESCE(NULLIF(s.platform_source, ''), '${b}') as platform_source
      FROM user_prompts up
      JOIN sdk_sessions s ON up.session_db_id = s.id
      WHERE up.id IN (SELECT value FROM json_each(?)) ${p}
      ${l}
      ${d}
    `).all(...u);if(!a)return f;let O=new Map(f.map(N=>[N.id,N])),I=e.map(N=>O.get(N)).filter(N=>!!N);return o?I.slice(0,o):I}getTimelineAroundTimestamp(e,t=10,r=10,s,o,i){return this.getTimelineAroundObservation(null,e,t,r,s,o,i)}getTimelineAroundObservation(e,t,r=10,s=10,o,i,a){let c=le({project:o,projects:a}),l=i?C(i):void 0,d=(h,g,T=!1)=>{let A=[],R=[];if(c.length>0){let U=se(h,c,{includeMerged:T});A.push(U.sql),R.push(...U.params)}return l&&(A.push(`COALESCE(NULLIF(${g}.platform_source, ''), '${b}') = ?`),R.push(l)),{clause:A.length>0?`AND ${A.join(" AND ")}`:"",params:R}},u=d("o","src",!0),m=d("ss","src",!0),p=d("s","s"),_,f;if(e!==null){let h=`
        SELECT o.id, o.created_at_epoch
        FROM observations o
        LEFT JOIN sdk_sessions src ON src.memory_session_id = o.memory_session_id
        WHERE (o.created_at_epoch, o.id) <= (?, ?) ${u.clause}
        ORDER BY o.created_at_epoch DESC
        LIMIT ?
      `,g=`
        SELECT o.id, o.created_at_epoch
        FROM observations o
        LEFT JOIN sdk_sessions src ON src.memory_session_id = o.memory_session_id
        WHERE (o.created_at_epoch, o.id) >= (?, ?) ${u.clause}
        ORDER BY o.created_at_epoch ASC
        LIMIT ?
      `;try{let T=this.db.prepare(h).all(t,e,...u.params,r+1),A=this.db.prepare(g).all(t,e,...u.params,s+1);if(T.length===0&&A.length===0)return{observations:[],sessions:[],prompts:[]};_=T.length>0?T[T.length-1].created_at_epoch:t,f=A.length>0?A[A.length-1].created_at_epoch:t}catch(T){return T instanceof Error?E.error("DB","Error getting boundary observations",{project:o},T):E.error("DB","Error getting boundary observations with non-Error",{},new Error(String(T))),{observations:[],sessions:[],prompts:[]}}}else{let h=`
        SELECT o.created_at_epoch
        FROM observations o
        LEFT JOIN sdk_sessions src ON src.memory_session_id = o.memory_session_id
        WHERE o.created_at_epoch < ? ${u.clause}
        ORDER BY o.created_at_epoch DESC
        LIMIT ?
      `,g=`
        SELECT o.created_at_epoch
        FROM observations o
        LEFT JOIN sdk_sessions src ON src.memory_session_id = o.memory_session_id
        WHERE o.created_at_epoch > ? ${u.clause}
        ORDER BY o.created_at_epoch ASC
        LIMIT ?
      `;try{let T=this.db.prepare(h).all(t,...u.params,r),A=this.db.prepare(g).all(t,...u.params,s);_=T.length>0?T[T.length-1].created_at_epoch:t,f=A.length>0?A[A.length-1].created_at_epoch:t}catch(T){return T instanceof Error?E.error("DB","Error getting boundary timestamps",{project:o},T):E.error("DB","Error getting boundary timestamps with non-Error",{},new Error(String(T))),{observations:[],sessions:[],prompts:[]}}}for(let h of[{alias:"ss",from:"session_summaries ss LEFT JOIN sdk_sessions src ON src.memory_session_id = ss.memory_session_id",scope:m},{alias:"up",from:"user_prompts up JOIN sdk_sessions s ON up.session_db_id = s.id",scope:p}])for(let g of[{comparison:"<",order:"DESC",depth:r},{comparison:">",order:"ASC",depth:s}]){if(g.depth===0)continue;let A=this.db.prepare(`
          SELECT ${h.alias}.created_at_epoch
          FROM ${h.from}
          WHERE ${h.alias}.created_at_epoch ${g.comparison} ? ${h.scope.clause}
          ORDER BY ${h.alias}.created_at_epoch ${g.order}
          LIMIT ?
        `).all(t,...h.scope.params,g.depth).at(-1)?.created_at_epoch??t;_=Math.min(_,A),f=Math.max(f,A)}let O=(h,g,T,A)=>this.db.prepare(`
      SELECT * FROM (
        SELECT ${h} FROM ${g}
        WHERE ${T}.created_at_epoch >= ? AND ${T}.created_at_epoch < ? ${A.clause}
        ORDER BY ${T}.created_at_epoch DESC, ${T}.id DESC LIMIT ?
      )
      UNION ALL
      SELECT ${h} FROM ${g}
      WHERE ${T}.created_at_epoch = ? ${A.clause}
      UNION ALL
      SELECT * FROM (
        SELECT ${h} FROM ${g}
        WHERE ${T}.created_at_epoch > ? AND ${T}.created_at_epoch <= ? ${A.clause}
        ORDER BY ${T}.created_at_epoch ASC, ${T}.id ASC LIMIT ?
      )
      ORDER BY created_at_epoch ASC, id ASC
    `).all(_,t,...A.params,r,t,...A.params,t,f,...A.params,s),I=O("o.*","observations o LEFT JOIN sdk_sessions src ON src.memory_session_id = o.memory_session_id","o",u),N=O("ss.*","session_summaries ss LEFT JOIN sdk_sessions src ON src.memory_session_id = ss.memory_session_id","ss",m),v=O(`up.*, s.project, s.memory_session_id, COALESCE(NULLIF(s.platform_source, ''), '${b}') as platform_source`,"user_prompts up JOIN sdk_sessions s ON up.session_db_id = s.id","up",p);return{observations:I,sessions:N.map(h=>({id:h.id,memory_session_id:h.memory_session_id,project:h.project,request:h.request,completed:h.completed,next_steps:h.next_steps,created_at:h.created_at,created_at_epoch:h.created_at_epoch})),prompts:v.map(h=>({id:h.id,content_session_id:h.content_session_id,prompt_number:h.prompt_number,prompt_text:h.prompt_text,project:h.project,platform_source:h.platform_source,created_at:h.created_at,created_at_epoch:h.created_at_epoch}))}}getOrCreateManualSession(e,t=b){let r=C(t),s=`manual-${e}-${r}`,o=`manual-content-${e}-${r}`,i=this.db.prepare(`SELECT memory_session_id FROM sdk_sessions
      WHERE content_session_id = ? AND project = ? AND platform_source = ?`).get(o,e,r);if(i)return i.memory_session_id;let a=this.db.prepare("SELECT memory_session_id, project, platform_source FROM sdk_sessions WHERE memory_session_id = ?").get(s);if(a?.project===e&&C(a.platform_source)===r)return a.memory_session_id;let c=a?`${s}-${(0,ft.randomUUID)()}`:s,l=new Date;return this.db.prepare(`
      INSERT INTO sdk_sessions (memory_session_id, content_session_id, project, platform_source, started_at, started_at_epoch, status)
      VALUES (?, ?, ?, ?, ?, ?, 'active')
    `).run(c,o,e,r,l.toISOString(),l.getTime()),E.info("SESSION","Created manual session",{memorySessionId:c,project:e,platformSource:r}),c}close(){for(let e of this.statementCache.values())e.finalize();this.statementCache.clear();try{this.db.close(!0)}catch(e){E.warn("DB","Strict close refused (statements outstanding on this Bun); falling back to lazy close",{},e),this.db.close(!1)}}cachedStatement(e){let t=this.statementCache.get(e);return t||(t=this.db.prepare(e),this.statementCache.set(e,t)),t}importSdkSession(e){let t=C(e.platform_source);if(this.isSessionDeleted(e.content_session_id,t,e.memory_session_id))return{imported:!1,id:0};let r=this.db.prepare(`SELECT id FROM sdk_sessions
       WHERE platform_source = ? AND content_session_id = ?`).get(t,e.content_session_id);if(r)return{imported:!1,id:r.id};let s=e.custom_title??null;if(s!==null&&typeof s!="string")throw new TypeError("Imported custom_title must be a string or null");let o=this.db.prepare(`
      INSERT INTO sdk_sessions (
        content_session_id, memory_session_id, project, platform_source, user_prompt, custom_title,
        started_at, started_at_epoch, completed_at, completed_at_epoch, status
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);return this.db.transaction(()=>({imported:!0,id:o.run(e.content_session_id,e.memory_session_id,e.project,t,e.user_prompt,s,e.started_at,e.started_at_epoch,e.completed_at,e.completed_at_epoch,e.status).lastInsertRowid}))()}importSessionSummary(e){if(typeof e?.memory_session_id!="string"||e.memory_session_id.trim()==="")return E.warn("DB","Skipping imported session summary without memory_session_id",{project:typeof e?.project=="string"?e.project:null}),{imported:!1,id:0};if(this.isSessionDeleted(null,void 0,e.memory_session_id))return{imported:!1,id:0};let t=this.db.prepare(`SELECT id FROM session_summaries WHERE memory_session_id = ?
        AND request IS ? AND investigated IS ? AND learned IS ? AND completed IS ?
        AND next_steps IS ? AND files_read IS ? AND files_edited IS ? AND notes IS ?
        AND prompt_number IS ? AND created_at_epoch = ?`).get(e.memory_session_id,L(e.request),L(e.investigated),L(e.learned),L(e.completed),L(e.next_steps),L(e.files_read),L(e.files_edited),L(e.notes),e.prompt_number??null,e.created_at_epoch);if(t)return{imported:!1,id:t.id};let s=this.db.prepare(`
      INSERT INTO session_summaries (
        memory_session_id, project, request, investigated, learned,
        completed, next_steps, files_read, files_edited, notes,
        prompt_number, discovery_tokens, created_at, created_at_epoch, merged_into_project
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(e.memory_session_id,e.project,L(e.request),L(e.investigated),L(e.learned),L(e.completed),L(e.next_steps),L(e.files_read),L(e.files_edited),L(e.notes),e.prompt_number,e.discovery_tokens||0,e.created_at,e.created_at_epoch,typeof e.merged_into_project=="string"?e.merged_into_project:null);return ne({projects:_n(e)},"importSessionSummary"),{imported:!0,id:s.lastInsertRowid}}importObservation(e){if(typeof e?.memory_session_id!="string"||e.memory_session_id.trim()==="")return E.warn("DB","Skipping imported observation without memory_session_id",{title:typeof e?.title=="string"?e.title:null,type:typeof e?.type=="string"?e.type:null}),{imported:!1,id:0};if(this.isSessionDeleted(null,void 0,e.memory_session_id))return{imported:!1,id:0};let t=this.db.prepare(`
      SELECT id FROM observations
      WHERE memory_session_id = ? AND text IS ? AND type = ?
        AND title IS ? AND subtitle IS ? AND facts IS ? AND narrative IS ?
        AND concepts IS ? AND files_read IS ? AND files_modified IS ?
        AND prompt_number IS ? AND agent_type IS ?
        AND agent_id IS ? AND created_at_epoch = ?
    `).get(e.memory_session_id,L(e.text),e.type,L(e.title),L(e.subtitle),L(e.facts),L(e.narrative),L(e.concepts),L(e.files_read),L(e.files_modified),e.prompt_number??null,e.agent_type??null,e.agent_id??null,e.created_at_epoch);if(t)return{imported:!1,id:t.id};for(let i of["metadata","generated_by_model","reinforcement_dates","last_reinforced"])if(e[i]!=null&&typeof e[i]!="string")throw new TypeError(`Imported ${i} must be a string or null`);let r=e.occurrence_count??1;if(!Number.isSafeInteger(r)||r<1)throw new TypeError("Imported occurrence_count must be a positive safe integer");let s=this.db.prepare(`
      INSERT INTO observations (
        memory_session_id, project, text, type, title, subtitle,
        facts, narrative, concepts, files_read, files_modified,
        prompt_number, discovery_tokens, agent_type, agent_id,
        created_at, created_at_epoch, merged_into_project,
        metadata, generated_by_model, occurrence_count, reinforcement_dates, last_reinforced
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `),o=this.db.transaction(()=>{let a=s.run(e.memory_session_id,e.project,L(e.text),e.type,L(e.title),L(e.subtitle),L(e.facts),L(e.narrative),L(e.concepts),L(e.files_read),L(e.files_modified),e.prompt_number,e.discovery_tokens||0,e.agent_type??null,e.agent_id??null,e.created_at,e.created_at_epoch,e.merged_into_project??null,e.metadata??null,e.generated_by_model??null,r,e.reinforcement_dates??null,e.last_reinforced??null).lastInsertRowid;wr(this.db,a,e.files_read,e.files_modified);let c=this.db.prepare(`SELECT o.title, o.agent_id, o.agent_type, s.platform_source
        FROM observations o LEFT JOIN sdk_sessions s ON s.memory_session_id = o.memory_session_id
        WHERE o.id = ?`).get(a);this.db.prepare("UPDATE observations SET title_norm_key = ? WHERE id = ?").run(_t(e.project,c.platform_source,c.title,$e(c.agent_id,c.agent_type)),a);let l=this.dedupConfig();return l.enabled&&this.maintainDedupOnInsert(e.project,a,c.title,l),a})();return ne({projects:_n(e)},"importObservation"),{imported:!0,id:o}}rebuildObservationsFTSIndex(){this.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='observations_fts'").all().length>0&&this.db.run("INSERT INTO observations_fts(observations_fts) VALUES('rebuild')")}importUserPrompt(e){let t=null,r=e.platform_source?C(e.platform_source):void 0;if(typeof e.session_db_id=="number"){let m=this.db.prepare(`
        SELECT id, content_session_id, COALESCE(NULLIF(platform_source, ''), '${b}') as platform_source
        FROM sdk_sessions
        WHERE id = ?
        LIMIT 1
      `).get(e.session_db_id);m&&m.content_session_id===e.content_session_id&&(!r||C(m.platform_source)===r)&&(t=m.id)}t===null&&(t=this.resolvePromptSessionDbId(e.content_session_id,void 0,r));let s=t===null?r:this.db.prepare("SELECT platform_source FROM sdk_sessions WHERE id = ?").get(t).platform_source;if(this.isSessionDeleted(e.content_session_id,s??null))return{imported:!1,id:0};let o=t!==null?"session_db_id = ?":"content_session_id = ?",i=t??e.content_session_id,a=e.native_prompt_id??null,l=(a===null?void 0:this.db.prepare(`
      SELECT id FROM user_prompts WHERE ${o} AND native_prompt_id = ?
    `).get(i,a))??this.db.prepare(`
      SELECT id FROM user_prompts
      WHERE ${o} AND prompt_number = ? AND prompt_text IS ? AND created_at_epoch = ?
        ${a===null?"":"AND native_prompt_id IS NULL"}
    `).get(i,e.prompt_number,L(e.prompt_text),e.created_at_epoch);return l?{imported:!1,id:l.id}:{imported:!0,id:this.db.prepare(`
      INSERT INTO user_prompts (
        session_db_id, content_session_id, prompt_number, prompt_text,
        created_at, created_at_epoch, native_prompt_id, native_prompt_hash
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(t,e.content_session_id,e.prompt_number,L(e.prompt_text),e.created_at,e.created_at_epoch,e.native_prompt_id??null,e.native_prompt_hash??null).lastInsertRowid}}}});Xc();0&&(module.exports={SessionStore,rollupObservationFileLists,splitTurnDiscoveryTokens});
//# sourceMappingURL=SessionStore.js.map
