var __CM_FILENAME__ = typeof __filename !== "undefined" ? __filename : require("node:path").resolve(process.argv[1] || "");
var __CM_DIRNAME__ = typeof __dirname !== "undefined" ? __dirname : require("node:path").dirname(__CM_FILENAME__);
var __IMPORT_META_URL__ = require("node:url").pathToFileURL(__CM_FILENAME__).href;
"use strict";var ia=Object.create;var At=Object.defineProperty;var aa=Object.getOwnPropertyDescriptor;var ca=Object.getOwnPropertyNames;var la=Object.getPrototypeOf,da=Object.prototype.hasOwnProperty;var b=(t,e,n)=>()=>{if(n)throw n[0];try{return t&&(e=t(t=0)),e}catch(r){throw n=[r],r}};var ua=(t,e)=>{for(var n in e)At(t,n,{get:e[n],enumerable:!0})},wr=(t,e,n,r)=>{if(e&&typeof e=="object"||typeof e=="function")for(let s of ca(e))!da.call(t,s)&&s!==n&&At(t,s,{get:()=>e[s],enumerable:!(r=aa(e,s))||r.enumerable});return t};var En=(t,e,n)=>(n=t!=null?ia(la(t)):{},wr(e||!t||!t.__esModule?At(n,"default",{value:t,enumerable:!0}):n,t)),_a=t=>wr(At({},"__esModule",{value:!0}),t);function ue(t,e=process.platform,n=(0,kr.homedir)()){return typeof t!="string"||t.length===0?t:t==="~"?n:t.startsWith("~/")||e==="win32"&&t.startsWith("~\\")?(0,xr.join)(n,t.slice(2)):t}var kr,xr,xe=b(()=>{"use strict";kr=require("os"),xr=require("path")});function Ea(t){return(pa??process.stderr.write.bind(process.stderr))(t)}function Pe(t){Ea(t)}var pa,sd,mn=b(()=>{"use strict";pa=null;sd=Promise.resolve()});function fa(t,e,n=w.renameSync,r=Fr){for(let s=0;;s++)try{n(t,e);return}catch(o){if(!r||s>=Pr.length||!ma.has(o.code??""))throw o;Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,Pr[s])}}function ze(t){return t.replace(/^\uFEFF/,"")}function fn(t){return JSON.parse(ze(t))}function Ne(t){return fn((0,w.readFileSync)(t,"utf-8"))}function ga(t){(0,w.existsSync)(t)||(0,w.mkdirSync)(t,{recursive:!0})}function $r(t){try{return(0,w.realpathSync)(t)}catch(e){if(e.code!=="ENOENT")throw e;let n=(0,V.dirname)(t);return n===t?t:(0,V.join)($r(n),(0,V.basename)(t))}}function ha(t){let e=t,n=new Set;try{for(;(0,w.lstatSync)(e).isSymbolicLink();){let r=(0,V.resolve)(e);if(n.has(r))throw Object.assign(new Error(`Symlink loop at ${e}`),{code:"ELOOP"});n.add(r);try{return(0,w.realpathSync)(e)}catch(s){if(s.code!=="ENOENT")throw s;let o=s instanceof Error?s:new Error(String(s));Pe(`memindex: realpathSync failed for ${e}, resolving symlink manually: ${o.message}
`);let i=(0,w.readlinkSync)(e);e=(0,V.resolve)($r((0,V.dirname)((0,V.resolve)(e))),i)}}}catch(r){if(r.code!=="ENOENT")throw r}return e}function ee(t,e,n={}){Sa(t,JSON.stringify(e,null,2)+`
`,n)}function Sa(t,e,n={}){let r=ha(t);ga((0,V.dirname)(r));let s=(0,V.dirname)(r),o=(0,V.basename)(r),i=(0,V.join)(s,`.${o}.${process.pid}.${(0,Ur.randomBytes)(6).toString("hex")}.tmp`),a=Buffer.from(e,"utf-8"),c=n.mode;if(c===void 0)try{c=(0,w.statSync)(r).mode&511}catch{}let d;try{d=c!==void 0?(0,w.openSync)(i,"wx",c):(0,w.openSync)(i,"wx");let l=0;for(;l<a.length;){let u=(0,w.writeSync)(d,a,l,a.length-l);if(u===0)throw new Error(`writeSync stalled at ${l}/${a.length} bytes`);l+=u}if((0,w.fsyncSync)(d),(0,w.closeSync)(d),d=void 0,fa(i,r),!Fr){let u;try{u=(0,w.openSync)(s,"r"),(0,w.fsyncSync)(u)}catch(m){let _=m instanceof Error?m:new Error(String(m));Pe(`memindex: directory fsync failed for ${s}: ${_.message}
`)}finally{if(u!==void 0)try{(0,w.closeSync)(u)}catch{}}}}catch(l){if(d!==void 0)try{(0,w.closeSync)(d)}catch{}try{(0,w.unlinkSync)(i)}catch{}throw l}}var w,Ur,V,Fr,ma,Pr,_e=b(()=>{"use strict";w=require("fs"),Ur=require("crypto"),V=require("path");mn();Fr=process.platform==="win32",ma=new Set(["EPERM","EBUSY","EACCES"]),Pr=[10,20,40,80,160,320]});function gn(t){return t.startsWith(Ot)||yt.some(e=>t.startsWith(e))}function ba(t=process.env){for(let e of yt)for(let n of Object.keys(t)){if(!n.startsWith(e))continue;let r=Ot+n.slice(e.length);t[r]===void 0&&(t[r]=t[n])}}function Je(t){let e=null;for(let n of yt)for(let r of Object.keys(t)){if(!r.startsWith(n))continue;let s=Ot+r.slice(n.length);(e??t)[s]===void 0&&(e??={...t},e[s]=t[r])}return e??t}var Ot,Ta,yt,Ze=b(()=>{"use strict";Ot="MEMINDEX_",Ta="AGENT_MEM_",yt=[Ta];ba()});function Xr(t){let e=t.env;return Na(e)&&Object.keys(e).some(gn)?"nested":"flat"}function ve(t){return Xr(t)==="nested"?t.env:t}function Hr(t){return Xr(t)!=="nested"?t:Object.fromEntries(Object.entries(t).filter(([e])=>!gn(e)))}var Na,Qe=b(()=>{"use strict";_e();Ze();Na=t=>t!==null&&typeof t=="object"&&!Array.isArray(t)});function Ue(t=process.env,e=(0,jr.homedir)()){if(t.MEMINDEX_DATA_DIR)return ue(t.MEMINDEX_DATA_DIR,process.platform,e);let n=(0,hn.join)(e,".memindex"),r=(0,hn.join)(n,"settings.json");try{if((0,Br.existsSync)(r)){let s=Ne(r);if(s===null||typeof s!="object"||Array.isArray(s))return n;let o=Je(ve(s));if(typeof o.MEMINDEX_DATA_DIR=="string"&&o.MEMINDEX_DATA_DIR)return ue(o.MEMINDEX_DATA_DIR,process.platform,e)}}catch{}return n}var Br,jr,hn,Sn=b(()=>{"use strict";Br=require("fs"),jr=require("os"),hn=require("path");_e();Ze();xe();Qe()});function Ra(){return typeof __CM_DIRNAME__<"u"?__CM_DIRNAME__:(0,$.dirname)((0,Gr.fileURLToPath)(__IMPORT_META_URL__))}function Ia(t){let e=process.env.MEMINDEX_TEST_FORBIDDEN_DATA_DIR;if(e&&t===e)throw new Error(`A test resolved the real data folder ${t}. Point MEMINDEX_DATA_DIR at a temporary directory (and pass env: process.env to any child process the test starts).`);return t}function et(){return Ia(Ue())}function Ct(t){if((0,Dt.mkdirSync)(t,{recursive:!0,mode:448}),process.platform!=="win32")try{(0,Dt.chmodSync)(t,448)}catch{}}var $,Wr,Dt,Gr,Td,X,Aa,Oa,bd,ya,Re,Fe,vt,qr,tt,ie,te=b(()=>{"use strict";$=require("path"),Wr=require("os"),Dt=require("fs"),Gr=require("url");xe();Sn();xe();Td=Ra();X=et(),Aa=(0,$.join)((0,Wr.homedir)(),".claude"),Oa=process.env.CLAUDE_CONFIG_DIR||Aa,bd=(0,$.join)(Oa,"plugins","marketplaces","memindex"),ya=(0,$.join)(X,"logs"),Re=(0,$.join)(X,"settings.json"),Fe="memindex.db",vt=(0,$.join)(X,Fe),qr=(0,$.join)(X,"observer-sessions"),tt=(0,$.basename)(qr);ie={dataDir:()=>X,workerPid:()=>(0,$.join)(X,"worker.pid"),workerHeartbeat:()=>(0,$.join)(X,"worker-heartbeat.json"),serverPid:()=>(0,$.join)(X,".server-beta.pid"),serverPort:()=>(0,$.join)(X,".server-beta.port"),serverRuntime:()=>(0,$.join)(X,".server-beta.runtime.json"),settings:()=>(0,$.join)(X,"settings.json"),database:()=>(0,$.join)(X,Fe),chroma:()=>(0,$.join)(X,"chroma"),combinedCerts:()=>(0,$.join)(X,"combined_certs.pem"),transcriptsConfig:()=>(0,$.join)(X,"transcript-watch.json"),transcriptsState:()=>(0,$.join)(X,"transcript-watch-state.json"),corpora:()=>(0,$.join)(X,"corpora"),supervisorRegistry:()=>(0,$.join)(X,"supervisor.json"),envFile:()=>(0,$.join)(X,".env"),logsDir:()=>ya}});function Da(t=process.platform){return t==="win32"?8e3:5e3}function Kr(t=process.platform){return Lt.SESSION_INIT_HOOK_CAP-Da(t)}function Yr(t){return process.platform==="win32"?Math.round(t*Lt.WINDOWS_MULTIPLIER):t}var Lt,Vr=b(()=>{"use strict";Lt={HEALTH_CHECK:3e3,API_REQUEST:3e4,SESSION_INIT_HOOK_CAP:15e3,SESSION_INIT_REQUEST:1e4,SESSION_INIT_REQUEST_MAX:14e3,HOOK_READINESS_WAIT:1e4,POST_SPAWN_WAIT:15e3,READINESS_WAIT:3e4,PORT_IN_USE_WAIT:3e3,WINDOWS_MULTIPLIER:1.5}});function zr(t){try{return new URL(t).hostname.toLowerCase()==="openrouter.ai"}catch{return!1}}var Jr=b(()=>{"use strict";k()});function nt(t){let e=(0,J.resolve)(t),n=[],r=e;for(;;)try{return(0,J.join)(Zr.realpathSync.native(r),...n.reverse())}catch{let s=(0,J.dirname)(r);if(s===r)return e;n.push((0,J.basename)(r)),r=s}}function Ma(t,e){let n=nt(e);return t===n||t.startsWith(n.endsWith(J.sep)?n:n+J.sep)}function wa(t,e=(0,ae.homedir)()){let n=nt(t),r=nt(e);return(process.platform==="win32"?[(0,ae.tmpdir)()]:[(0,ae.tmpdir)(),...La]).some(o=>nt(o)!==r&&Ma(n,o))}function Ie(t=process.env,e=(0,ae.homedir)()){return t.MEMINDEX_TEST_FORBIDDEN_DATA_DIR?!0:wa(Ue(t,e),e)}function ts(t){return(0,Tn.createHash)("sha256").update(J.win32.resolve(t).toLowerCase()).digest().readUInt32BE(0)%ka}function Pa(t=process.platform,e=(0,ae.homedir)(),n=process.env){return t==="win32"?Fa(n,e)?.port??Mt(e):38700+(process.getuid?.()??77)%100}function bn(t=process.platform,e=(0,ae.homedir)()){return t==="win32"?es+xa+ts(e):38877+(process.getuid?.()??77)%100}function Ua(t){let e=(0,Tn.createHash)("sha256").update(nt(t)).digest();return va+e.readUInt32BE(0)%Ca}function Mt(t=(0,ae.homedir)()){return es+ts(t)}function Fa(t=process.env,e=(0,ae.homedir)()){if(Ie(t,e))return null;try{let n=Ne((0,J.join)(Ue(t,e),"state","worker-port.json"));return n&&Number.isInteger(n.port)&&n.port>=49e3&&n.port<=65535&&n.defaultPort===Mt(e)?n:null}catch{return null}}function wt(t=process.env,e=(0,ae.homedir)(),n=process.platform){return Ie(t,e)?Ua(Ue(t,e)):Pa(n,e,t)}var Tn,Zr,ae,J,va,Ca,La,Qr,es,ka,xa,Nn=b(()=>{"use strict";Tn=require("crypto"),Zr=require("fs"),ae=require("os"),J=require("path");Sn();_e();Qe();Ze();va=4e4,Ca=9e3,La=["/tmp","/private/tmp","/var/folders","/private/var/folders"],Qr="60";es=39e3,ka=500,xa=500});function ns(t){return typeof t=="boolean"?String(t):t}function Ba(t){let e=process.env.MEMINDEX_ENV_FILE??(0,ce.join)((0,ce.dirname)(t),".env");try{return(0,ge.existsSync)(e)?!!(0,is.parseEnv)(ze((0,ge.readFileSync)(e,"utf-8"))).ANTHROPIC_BASE_URL:!1}catch{return!0}}function ja(t,e){let n=t.MEMINDEX_MODEL;if(typeof n!="string")return null;let r=n.trim(),s=Xa.has(r)?"haiku":Ha.has(r)?"sonnet":null;return s===null?null:(typeof t.MEMINDEX_CLAUDE_AUTH_METHOD=="string"?t.MEMINDEX_CLAUDE_AUTH_METHOD.trim():"")!=="gateway"&&!process.env.ANTHROPIC_BASE_URL&&!Ba(e)?s:null}function Wa(t){let e=t.MEMINDEX_OPENROUTER_MODEL;if(typeof e!="string"||!$a.has(e.trim()))return!1;let n=typeof t.MEMINDEX_OPENROUTER_BASE_URL=="string"?t.MEMINDEX_OPENROUTER_BASE_URL.trim():"";return n===""||zr(n)}function as(t,e){return(0,ce.join)((0,ce.dirname)(t),`.${(0,ce.basename)(t)}.${e.markerTag}`)}function Rn(t,e){try{(0,ge.writeFileSync)(as(t,e),new Date().toISOString(),{encoding:"utf-8",mode:384})}catch{}}var is,ge,ce,rt,$a,Xa,Ha,rs,ss,os,ne,Ce=b(()=>{"use strict";is=require("util"),ge=require("fs"),ce=require("path"),rt=require("os");Vr();_e();Jr();Ze();xe();Qe();Nn();$a=new Set(["xiaomi/mimo-v2-flash:free"]);Xa=new Set(["claude-haiku-4-5-20251001","claude-haiku-4-5"]),Ha=new Set(["claude-sonnet-4-5","claude-sonnet-4-6"]);rs=18e4,ss=[{key:"MEMINDEX_OBSERVER_MAX_CONVERSATION_CHARS",legacy:"400000",markerTag:"observer-conversation-budget-migrated-v1"},{key:"MEMINDEX_REDACT_ENABLED",legacy:"false",markerTag:"redaction-default-migrated-v1"},{key:"MEMINDEX_LLM_TIMEOUT_MS",legacy:"30000",markerTag:"llm-timeout-migrated-v1"},{key:"MEMINDEX_FIELD_OPTIMIZE_TIMEOUT_MS",legacy:"30000",markerTag:"field-optimize-timeout-migrated-v1"}];os=new Set,ne=class{static DEFAULTS={MEMINDEX_MEMORY_SEARCH_HOOK_ENABLED:"true",MEMINDEX_MEMORY_INSTRUCTIONS_ENABLED:"true",MEMINDEX_MEMORY_WATCH_ROOTS:"",MEMINDEX_MODEL:"haiku",MEMINDEX_CONTEXT_OBSERVATIONS:"50",MEMINDEX_SESSION_START_INCLUDE_ALL_SOURCES:"false",MEMINDEX_CONTEXT_PROJECTS:"current",MEMINDEX_WORKER_PORT:String(wt()),MEMINDEX_WORKER_HOST:"127.0.0.1",MEMINDEX_QUEUE_ENGINE:"sqlite",MEMINDEX_REDIS_URL:"",MEMINDEX_REDIS_HOST:"127.0.0.1",MEMINDEX_REDIS_PORT:"6379",MEMINDEX_REDIS_MODE:"external",MEMINDEX_QUEUE_REDIS_PREFIX:`memindex_${process.env.MEMINDEX_WORKER_PORT??(process.platform==="win32"&&!Ie()?Mt():38700+(process.getuid?.()??77)%100)}`,MEMINDEX_WORKER_HEARTBEAT_STALE_MS:"120000",MEMINDEX_ALLOWED_ORIGINS:"",MEMINDEX_PUBLIC_URL:"",MEMINDEX_API_TIMEOUT_MS:String(Yr(Lt.API_REQUEST)),MEMINDEX_SESSION_INIT_TIMEOUT_MS:String(Kr()),MEMINDEX_IDLE_EXIT_SEC:Ie()?Qr:"0",MEMINDEX_SKIP_TOOLS:"ListMcpResourcesTool,SlashCommand,Skill,TodoWrite,AskUserQuestion",MEMINDEX_SKIP_BASH_PATTERNS:"",MEMINDEX_SKIP_SUBAGENT_OBSERVATIONS:"false",MEMINDEX_SKIP_AGENT_TYPES:"",MEMINDEX_CAPTURE_ADVISOR_CALLS:"false",MEMINDEX_PROVIDER:"claude",MEMINDEX_PROVIDER_BY_SOURCE:"",MEMINDEX_OBSERVER_ENABLED:"true",MEMINDEX_DISABLE_SUMMARY:"false",MEMINDEX_CODEX_MODEL:"",MEMINDEX_CODEX_PATH:"codex",MEMINDEX_CODEX_REASONING_EFFORT:"low",MEMINDEX_CODEX_MAX_CONCURRENT_AGENTS:"2",MEMINDEX_CODEX_OBSERVATION_BATCH_SIZE:"8",MEMINDEX_CODEX_OBSERVATION_BATCH_MAX_CHARS:"32000",MEMINDEX_CLAUDE_AUTH_METHOD:"subscription",MEMINDEX_GEMINI_API_KEY:"",MEMINDEX_GEMINI_API_KEYS:"",MEMINDEX_GEMINI_MODEL:"gemini-flash-latest",MEMINDEX_GEMINI_RATE_LIMITING_ENABLED:"true",MEMINDEX_OPENROUTER_API_KEY:"",MEMINDEX_OPENROUTER_API_KEYS:"",MEMINDEX_OPENROUTER_MODEL:"cohere/north-mini-code:free",MEMINDEX_OPENROUTER_BASE_URL:"",MEMINDEX_OPENROUTER_TEMPERATURE:"",MEMINDEX_OPENROUTER_SITE_URL:"",MEMINDEX_OPENROUTER_APP_NAME:"memindex",MEMINDEX_OPENROUTER_EXTRA_BODY:"",MEMINDEX_OPENROUTER_REASONING_EFFORT:"",MEMINDEX_OPENAI_COMPAT_PRESET:"",MEMINDEX_OPENAI_COMPAT_API_KEY:"",MEMINDEX_OPENAI_COMPAT_API_KEYS:"",MEMINDEX_OPENAI_COMPAT_BASE_URL:"",MEMINDEX_OPENAI_COMPAT_MODEL:"",MEMINDEX_QUOTA_FALLBACK_PROVIDER:"claude",MEMINDEX_QUOTA_FALLBACK_MODEL:"",MEMINDEX_QUOTA_ALLOW_EXTRA_USAGE:"false",MEMINDEX_QUOTA_THRESHOLD_FIVE_HOUR:"0.95",MEMINDEX_QUOTA_THRESHOLD_SEVEN_DAY:"0.93",MEMINDEX_QUOTA_THRESHOLD_SEVEN_DAY_OPUS:"0.93",MEMINDEX_QUOTA_THRESHOLD_SEVEN_DAY_SONNET:"0.92",MEMINDEX_QUOTA_THRESHOLD_OVERAGE:"0.95",MEMINDEX_DATA_DIR:(0,ce.join)((0,rt.homedir)(),".memindex"),MEMINDEX_SNAPSHOT_ENABLED:"true",MEMINDEX_SNAPSHOT_INTERVAL_HOURS:"24",MEMINDEX_SNAPSHOT_KEEP:"3",MEMINDEX_LOG_LEVEL:"INFO",MEMINDEX_LOG_RETENTION_DAYS:"30",MEMINDEX_PYTHON_VERSION:"3.13",CLAUDE_CODE_PATH:"",MEMINDEX_CLAUDE_CONFIG_DIR:"",MEMINDEX_OBSERVER_CLAUDE_CONFIG_DIR:"",MEMINDEX_MODE:"code",MEMINDEX_CONTEXT_SHOW_READ_TOKENS:"false",MEMINDEX_CONTEXT_SHOW_WORK_TOKENS:"false",MEMINDEX_CONTEXT_SHOW_SAVINGS_AMOUNT:"false",MEMINDEX_CONTEXT_SHOW_SAVINGS_PERCENT:"true",MEMINDEX_CONTEXT_OBSERVATION_TYPES:"",MEMINDEX_CONTEXT_OBSERVATION_CONCEPTS:"",MEMINDEX_CONTEXT_FULL_COUNT:"0",MEMINDEX_CONTEXT_FULL_FIELD:"narrative",MEMINDEX_CONTEXT_SESSION_COUNT:"10",MEMINDEX_CONTEXT_SHOW_LAST_SUMMARY:"true",MEMINDEX_CONTEXT_SHOW_LAST_MESSAGE:"false",MEMINDEX_CONTEXT_MAIN_AGENT_ONLY:"true",MEMINDEX_BRANCH_MEMORY_ENABLED:"true",MEMINDEX_BRANCH_ACTIVE_DAYS:"14",MEMINDEX_SEND_BRANCH_TO_HOSTING:"true",MEMINDEX_REINFORCE_ALPHA:"0",MEMINDEX_CONTEXT_SHOW_TERMINAL_OUTPUT:"true",MEMINDEX_WELCOME_HINT_ENABLED:"true",MEMINDEX_WORK_STATE_ENABLED:"true",MEMINDEX_FILE_READ_GATE_ENABLED:"true",MEMINDEX_ENDLESS_MODE_ENABLED:"true",MEMINDEX_PI_TOOL_HINT_ENABLED:"false",MEMINDEX_FOLDER_CLAUDEMD_ENABLED:"false",MEMINDEX_FOLDER_USE_LOCAL_MD:"false",MEMINDEX_TRANSCRIPTS_ENABLED:"true",MEMINDEX_TRANSCRIPTS_CONFIG_PATH:(0,ce.join)((0,rt.homedir)(),".memindex","transcript-watch.json"),MEMINDEX_CODEX_TRANSCRIPT_INGESTION:"false",MEMINDEX_CODEX_SUBAGENT_INGESTION:"false",MEMINDEX_MAX_CONCURRENT_AGENTS:"2",MEMINDEX_SKILLS_DISABLED:"",MEMINDEX_OBSERVER_MAX_CONVERSATION_CHARS:"100000",MEMINDEX_OBSERVER_CONTEXT_WINDOW:"",MEMINDEX_OBSERVER_MAX_OUTPUT_TOKENS:"4096",MEMINDEX_OBSERVE_BARE_PROMPTS:"false",MEMINDEX_HOOK_FAIL_LOUD_THRESHOLD:"3",MEMINDEX_REDACT_ENABLED:"true",MEMINDEX_REDACT_DISABLED_BUILTINS:"",MEMINDEX_REDACT_CUSTOM_PATTERNS:"[]",MEMINDEX_REDACT_LOG_MATCHES:"false",MEMINDEX_EXCLUDED_PROJECTS:"",MEMINDEX_PROJECT_ENVIRONMENTS:"[]",MEMINDEX_FOLDER_MD_EXCLUDE:"[]",MEMINDEX_FOLDER_MD_SKELETON_DENYLIST:"[]",MEMINDEX_SEMANTIC_INJECT:"auto",MEMINDEX_SEMANTIC_INJECT_LIMIT:"5",MEMINDEX_SEMANTIC_INJECT_FORMAT:"narrative",MEMINDEX_TIER_ROUTING_ENABLED:"true",MEMINDEX_TIER_SIMPLE_MODEL:"haiku",MEMINDEX_TIER_SUMMARY_MODEL:"",MEMINDEX_TIER_FAST_MODEL:"haiku",MEMINDEX_TIER_SMART_MODEL:"sonnet",MEMINDEX_CHROMA_ENABLED:"true",MEMINDEX_CHROMA_MODE:"local",MEMINDEX_CHROMA_HOST:"127.0.0.1",MEMINDEX_CHROMA_PORT:"8000",MEMINDEX_CHROMA_SSL:"false",MEMINDEX_CHROMA_API_KEY:"",MEMINDEX_CHROMA_TENANT:"default_tenant",MEMINDEX_CHROMA_DATABASE:"default_database",MEMINDEX_CHROMA_PREWARM_TIMEOUT_MS:"120000",MEMINDEX_CHROMA_SEARCH_BUDGET_MS:"20000",MEMINDEX_CHROMA_MUTATION_TIMEOUT_MS:"600000",MEMINDEX_CHROMA_MAX_PENDING_MUTATIONS:"5000",MEMINDEX_CHROMA_BACKFILL_PAUSE_RATIO:"1",MEMINDEX_CHROMA_PROCESS_NICE:"10",MEMINDEX_CHROMA_EXCLUDE_NEWER:"default",MEMINDEX_CHROMA_MEMORY_LIMIT_MB:"2048",MEMINDEX_CHROMA_EMBEDDING_FUNCTION:"default",MEMINDEX_CHROMA_FACT_MODE:"separate",MEMINDEX_CHROMA_UVX_PATH:"",MEMINDEX_SEARCH_RECENCY_DAYS:"90",MEMINDEX_HOSTING_OFFER:"true",MEMINDEX_CLAUDE_AUTO_MEMORY_DISABLED:"",MEMINDEX_CLOUD_SYNC_TOKEN:"",MEMINDEX_CLOUD_SYNC_USER_ID:"",MEMINDEX_CLOUD_SYNC_HUB_URL:"",MEMINDEX_CLOUD_SYNC_DEVICE_ID:"",MEMINDEX_CLOUD_SYNC_DEVICE_NAME:(0,rt.hostname)(),MEMINDEX_CLOUD_SYNC_WS:"true",MEMINDEX_CLOUD_SYNC_CONTENT_BATCH_SIZE:"40",MEMINDEX_CLOUD_SYNC_REQUEST_TIMEOUT_MS:"90000",MEMINDEX_LLM_TIMEOUT_MS:String(rs),MEMINDEX_LLM_STREAM_IDLE_TIMEOUT_MS:"90000",MEMINDEX_FIELD_OPTIMIZE_TIMEOUT_MS:String(rs),MEMINDEX_FIELD_CONDENSE_MAX_THINKING_TOKENS:"",MEMINDEX_FIELD_CONDENSE_MAX_REPLY_CHARS:"",MEMINDEX_TV_TOKEN:"",MEMINDEX_AUTH_MODE:"api-key",MEMINDEX_RUNTIME:"worker",MEMINDEX_SERVER_URL:`http://127.0.0.1:${process.env.MEMINDEX_SERVER_PORT??String(bn())}`,MEMINDEX_SERVER_API_KEY:"",MEMINDEX_SERVER_PROJECT_ID:"",MEMINDEX_SERVER_BETA_URL:`http://127.0.0.1:${process.env.MEMINDEX_SERVER_PORT??String(bn())}`,MEMINDEX_SERVER_BETA_API_KEY:"",MEMINDEX_SERVER_BETA_PROJECT_ID:"",MEMINDEX_JIRA_BASE_URL:"",MEMINDEX_JIRA_EMAIL:"",MEMINDEX_JIRA_API_TOKEN:"",MEMINDEX_DEDUP_ENABLED:"false",MEMINDEX_DEDUP_COSINE_THRESHOLD:"0.80",MEMINDEX_DEDUP_IDF_VETO_DF:"10",MEMINDEX_DEDUP_MIN_SHARED_TOKENS:"2",MEMINDEX_DEDUP_MIN_PROJECT_DOCS:"10",MEMINDEX_DEDUP_MAX_SCAN:"2000",MEMINDEX_DEDUP_MAX_BACKFILL_ROWS:"50000",MEMINDEX_TOOL_USES_RETENTION_DAYS:"0",MEMINDEX_WORKER_AUTOSTART:"true",MEMINDEX_PROJECT_NAME_SOURCE:"path"};static getAllDefaults(){if(process.platform!=="win32"||Ie())return{...this.DEFAULTS};let e=String(wt());return{...this.DEFAULTS,MEMINDEX_WORKER_PORT:e}}static get(e){let n=process.platform==="win32"&&e==="MEMINDEX_WORKER_PORT",r=process.env[e]??(n?this.getAllDefaults()[e]:this.DEFAULTS[e]);return e==="MEMINDEX_WORKER_HOST"?this.normalizeWorkerHost(r):e==="MEMINDEX_DATA_DIR"?ue(r):r}static normalizeWorkerHost(e){return e==="localhost"?"127.0.0.1":e}static finalizeSettings(e,n){let r=n?this.applyEnvOverrides(e):e;r.MEMINDEX_WORKER_HOST=this.normalizeWorkerHost(r.MEMINDEX_WORKER_HOST);let s=r.MEMINDEX_DATA_DIR?.trim();return s&&r.MEMINDEX_TRANSCRIPTS_CONFIG_PATH===this.DEFAULTS.MEMINDEX_TRANSCRIPTS_CONFIG_PATH&&(r.MEMINDEX_TRANSCRIPTS_CONFIG_PATH=(0,ce.join)(ue(s),"transcript-watch.json")),r}static getInt(e){let n=this.get(e);return parseInt(n,10)}static applyEnvOverrides(e){let n={...e};for(let r of Object.keys(this.DEFAULTS))process.env[r]!==void 0&&(n[r]=process.env[r]);return n}static loadFromFile(e,n=!0,r={}){try{if(!(0,ge.existsSync)(e)){let _=this.getAllDefaults(),g=process.env.MEMINDEX_WORKER_PORT_FROM_LAUNCHER==="1"?void 0:process.env.MEMINDEX_WORKER_PORT?.trim(),T=g&&/^\d+$/.test(g)?Number(g):NaN,N=T>=1&&T<=65535?String(T):null;if(N&&(_.MEMINDEX_WORKER_PORT=N,_.MEMINDEX_QUEUE_REDIS_PREFIX=`memindex_${N}`),!r.readOnly)try{let h={..._};!N&&process.platform==="win32"&&!Ie()&&(delete h.MEMINDEX_WORKER_PORT,delete h.MEMINDEX_QUEUE_REDIS_PREFIX),ee(e,h,{mode:384});for(let v of ss)Rn(e,v);console.warn("[SETTINGS] Created settings file with defaults:",e)}catch(h){console.warn("[SETTINGS] Failed to create settings file, using in-memory defaults:",e,h instanceof Error?h.message:String(h))}return this.finalizeSettings(_,n)}let s=(0,ge.readFileSync)(e,"utf-8"),o=fn(s),i=ve(o),a=i!==o,c=Je(i),d=Hr(o),l=a&&Object.keys(d).some(_=>_!=="env");if(a&&!l&&!r.readOnly)try{ee(e,c,{mode:384}),console.warn("[SETTINGS] Migrated settings file from nested to flat schema:",e)}catch(_){console.warn("[SETTINGS] Failed to auto-migrate settings file:",e,_ instanceof Error?_.message:String(_))}let u=ja(c,e);if(u!==null){let _=String(c.MEMINDEX_MODEL).trim();if(c={...c,MEMINDEX_MODEL:u},!r.readOnly)try{ee(e,l?{...d,env:c}:c,{mode:384}),console.warn(`[SETTINGS] Migrated Claude model off the pinned ${_} to ${u}:`,e)}catch(p){console.warn("[SETTINGS] Failed to migrate the pinned Claude model:",e,p instanceof Error?p.message:String(p))}}if(Wa(c)){let _=String(c.MEMINDEX_OPENROUTER_MODEL).trim();if(c={...c,MEMINDEX_OPENROUTER_MODEL:this.DEFAULTS.MEMINDEX_OPENROUTER_MODEL},!r.readOnly)try{ee(e,l?{...d,env:c}:c,{mode:384}),console.warn(`[SETTINGS] Migrated OpenRouter model off the retired default ${_} to ${this.DEFAULTS.MEMINDEX_OPENROUTER_MODEL}:`,e)}catch(p){console.warn("[SETTINGS] Failed to migrate the retired OpenRouter model:",e,p instanceof Error?p.message:String(p))}}for(let _ of ss)if(!(0,ge.existsSync)(as(e,_))){if(ns(c[_.key])!==_.legacy){r.readOnly||Rn(e,_);continue}if(c={...c,[_.key]:this.DEFAULTS[_.key]},!r.readOnly)try{ee(e,l?{...d,env:c}:c,{mode:384}),Rn(e,_);let p=_.key.endsWith("_MS")?"ms":"";console.warn(`[SETTINGS] Migrated ${_.key} off the old ${_.legacy}${p} default to ${this.DEFAULTS[_.key]}${p}:`,e)}catch(p){let g=`${_.key}\0${e}`;os.has(g)||(os.add(g),console.warn(`[SETTINGS] Failed to migrate ${_.key}; using the new default in memory (reported once per process):`,e,p instanceof Error?p.message:String(p)))}}let m=this.getAllDefaults();for(let _ of Object.keys(this.DEFAULTS))c[_]!==void 0&&(m[_]=ns(c[_]));return this.finalizeSettings(m,n)}catch(s){console.warn("[SETTINGS] Failed to load settings, using defaults:",e,s instanceof Error?s.message:String(s));let o=this.getAllDefaults();return this.finalizeSettings(o,n)}}}});function bs(t){if(t.length<8||t.length%4!==0)return!1;try{return/^[\x21-\x7e]+:[\x20-\x7e]+$/.test(atob(t))}catch{return!1}}function Ka(t,e,n){return/[0-9=]/.test(t)||t.length>=24||bs(t)||qa.test(e.slice(Math.max(0,n-32),n))}function Ya(t){return t.length>=12&&(/[0-9=]/.test(t)||t.length>=24)||bs(t)}function In(t){return new RegExp(`${t}${he}`,"gi")}function yn(t){let e=String.raw`(?:(?<=\\[nrt])|\b)`,n=t.regex.source.replace(/(^|\||\(\?:|\(\?<=)\\b/g,`$1${e}`);return{...t,regex:new RegExp(n,t.regex.flags)}}function Ut(t){return`(?<=${t}${se}${re}[=:]${re}${se})`}function ms(t){return`(?<=${t}${se}(?:${re}[=:,]${re}|(?:[ \\t]|\\\\{1,3}t){1,8})${se})`}function st(t){let e=t.replace(/\\.|[a-z]/g,n=>n.length===1?`[${n}${n.toUpperCase()}]`:n);return String.raw`(?:^|\/\/|@|[^\w.\/@%-])${e}`}function ys(t,e){hs.has(t)||(hs.add(t),e())}function Oc(t,e,n){let r=gs.get(e);if(r!==void 0)return r;let s=null;try{s=new RegExp(e,"g")}catch(o){ys(`invalid\0${e}`,()=>n.warn("REDACT",`custom pattern skipped: invalid regex ("${t}"), so nothing is being redacted for it`,{name:t},o instanceof Error?o:new Error(String(o))))}return gs.set(e,s),s}function Ds(t,e){let n=0;e.lastIndex=0;for(let r of t.matchAll(e))n=r.index+r[0].length;return n}function vs(t,e,n){let r=Math.max(0,e-128),s=t.slice(r,e+16).lastIndexOf("<redacted type='");if(s===-1)return!1;let o=r+s;Ss.lastIndex=o;let i=Ss.exec(t);return i!==null&&n<=o+i[0].length&&n-e<i[0].length}function On(t,e){let n=[];for(let r=0;r<e.length;r++){let s=e[r];if(s.prefilter&&!s.prefilter(t))continue;let o=s.endMarker?Ds(t,s.endMarker):t.length;if(o===0)continue;let i=o===t.length?t:t.slice(0,o);for(let a of i.matchAll(s.regex))a[0].length===0||vs(t,a.index,a.index+a[0].length)||s.name==="generic_token"&&/^\$[A-Za-z_][A-Za-z0-9_]*$/.test(a[0])||s.validate&&!s.validate(a[0],i,a.index)||n.push({start:a.index,end:a.index+a[0].length,name:s.name,priority:r})}return n}function yc(t,e){let n=t.replace(Ts,l=>"<".repeat(l.length));if(n===t)return[];let r="",s=[],o=0,i=l=>{for(r+=t.slice(o,l);o<l;o++)s.push(o)};for(let l of t.matchAll(Ts))i(l.index),o+=l[0].length;i(t.length);let a=On(n,e),c=[],d=new Uint16Array(t.length).fill(65535);for(let l of a)for(let u=l.start;u<l.end;u++)l.priority<d[u]&&(d[u]=l.priority);for(let l of On(r,e)){let u=!0;for(let m=l.start;m<l.end;m++)if(d[s[m]]>=l.priority){u=!1;break}u||c.push({...l,start:s[l.start],end:s[l.end-1]+1})}return[...a,...c]}function Dc(t,e,n){e.sort((i,a)=>i.start-a.start);let r=[];for(let i of e){let a=r[r.length-1];if(!a||i.start>=a.end){r.push({...i});continue}a.end=Math.max(a.end,i.end),i.priority<a.priority&&(a.name=i.name,a.priority=i.priority)}let s=[],o=0;for(let i of r)s.push(t.slice(o,i.start),n(i.name)),o=i.end;return s.push(t.slice(o)),s.join("")}function Cs(t,e,n=Ga,r=Xe){if(!e.enabled||t.length===0)return{redacted:t,counts:{},oversize:!1};if(t.length>Ln)return n.warn("REDACT","field exceeds the 1M-char redaction cap; replaced by an oversize marker",void 0,{inputLength:t.length}),{redacted:Os,counts:{oversize:1},oversize:!0};let s=e.disabledBuiltinPatterns&&e.disabledBuiltinPatterns.length>0?new Set(e.disabledBuiltinPatterns):null,o={},i=t;if(!s?.has("cookie")&&Is.test(t)){let l=!1;try{JSON.parse(t),l=!0}catch{}if(l){let u="<redacted type='cookie'/>",m=Xe.find(T=>T.name==="cookie").regex,_=()=>(o.cookie=(o.cookie??0)+1,u),p=[],g=!1;i=t.replace(/"(?:\\.|[^"\\])*"|[{}\[\],]/g,(T,N)=>{if(T==="{"||T==="[")return p.push(T==="["&&(g||p.at(-1)===!0)),g=!1,T;if((T==="}"||T==="]")&&p.pop(),T===","||T==="}"||T==="]")return g=!1,T;let h=JSON.parse(T);if(/^\s*:/.test(t.slice(N+T.length)))return g=/^(?:set-)?cookie$/i.test(h),T;let v=g||p.at(-1)===!0;if(g=!1,v&&h.length>=4)return h===u?T:'"'+_()+'"';m.lastIndex=0;let S=[...h.matchAll(m)];if(S.length===0)return T;let f=[];for(let I=1;I<T.length-1;)f.push(I),I+=T[I]==="\\"?T[I+1]==="u"?6:2:1;f.push(T.length-1);let R=T;for(let I of S.reverse()){let O=f[I.index],F=f[I.index+I[0].length];R=R.slice(0,O)+_()+R.slice(F)}return R})}}let a=[];if(e.customPatterns&&e.customPatterns.length>0)for(let l of e.customPatterns){if(!l.name||l.name.length===0){ys(`nameless\0${l.regex}`,()=>n.warn("REDACT","custom pattern skipped: missing name, so nothing is being redacted for it",void 0,{pattern:l}));continue}let u=Oc(l.name,l.regex,n);!u||s?.has(l.name)||a.push({name:l.name,regex:u})}let c=[...a,...r.filter(l=>!s?.has(l.name)).map(l=>({name:l.name,regex:l.regex,prefilter:Es[l.name],endMarker:l.endMarker,validate:l.validate}))],d=yc(i,c);if(d.length>0){let l=u=>(o[u]=(o[u]??0)+1,`<redacted type='${u}'/>`);i=Dc(i,[...On(i,c),...d],l)}for(let l of d.length>0?[]:a)l.regex.lastIndex=0,i=i.replace(l.regex,(u,...m)=>{let _=m.find(p=>typeof p=="number");return vs(i,_,_+u.length)?u:(o[l.name]=(o[l.name]??0)+1,`<redacted type='${l.name}'/>`)});for(let l=0;l<r.length;l++){let u=r[l];if(s?.has(u.name))continue;let m=Es[u.name];if(m&&!m(i))continue;let _=u.endMarker?Ds(i,u.endMarker):i.length;if(_===0)continue;u.regex.lastIndex=0;let p=i.slice(0,_);i=p.replace(u.regex,(g,...T)=>{if(u.name==="generic_token"&&/^\$[A-Za-z_][A-Za-z0-9_]*$/.test(g))return g;if(u.validate){let N=T.find(h=>typeof h=="number");if(!u.validate(g,p,N))return g}return o[u.name]=(o[u.name]??0)+1,`<redacted type='${u.name}'/>`})+i.slice(_)}return e.logMatches&&Object.keys(o).length>0&&n.debug("REDACT","patterns matched",void 0,{counts:o}),{redacted:i,counts:o,oversize:!1}}function x(t,e){return new RegExp(String.raw`^(?:[^\s]*[/\\])?${t}(?:\.exe)?${e}`,"i")}var Ga,qa,Va,ot,he,Dn,Ae,Ft,za,vn,Ja,Za,Ns,cs,$t,ls,Qa,ec,ds,tc,Rs,us,nc,_s,rc,Is,sc,oc,ic,ac,cc,lc,dc,uc,_c,pc,Ec,mc,ps,fc,gc,hc,Sc,Es,re,se,kt,$e,Cn,As,Tc,bc,Nc,fs,Rc,An,xt,Pt,Ic,Ac,Xe,Ln,Os,gs,hs,Ss,Ts,Xd,Hd,Ls,vc,G,y,j,Bd,Mn=b(()=>{"use strict";Ga={warn(){},debug(){}};qa=/\/:_(?:password|auth)\s{0,8}=\s{0,8}(?:\\{0,3}["'])?$/;Va=String.raw`[0-9_.\-+/=~@#$%^*!?]`,ot=String.raw`[A-Za-z0-9_.\-+/=~@#$%^*!?]`,he=`(?=${ot}{8})${Va}*[A-Za-z]${ot}*`;Dn=String.raw`[^\\\n\r"'\`<]`,Ae=String.raw`(?:\s|\\{1,3}[nrt])`,Ft="-[A-Zac-z]{0,8}b",za=String.raw`(?:\\{1,2}|[\^\`])(?:\r?\n|(?:\\r)?\\n)`,vn=String.raw`(?:[ \t]|\\{1,3}t|${za})`,Ja=String.raw`(?:(?<=[\\/].{4})(?:\.[Ee][Xx][Ee])?\\{0,3}["'](?=${Ae}))?`,Za=String.raw`(?:(?<![\\^])[;|&]|(?<![\\^\`](?:\\r|\r)?)(?:\\n|\n))`,Ns=String.raw`(?<=\\)'(?!${Ae})`,cs=String.raw`(?:(?<!\\)'|(?<=\\)'(?=${Ae}))`,$t=`(?!${Ae}${Ft})`,ls=String.raw`(?<=\\\\)'(?=${Ae}(?:[-\\$'"]|https?:|[^\s'"\\]+${Ae}-))`,Qa=String.raw`\$'(?:${$t}(?:[^']|(?<=\\)(?!${ls})'))*(?:(?<!\\)'|${ls})`,ec=String.raw`(?:${Qa}|(?<!\$)${cs}(?:${$t}(?:[^']|${Ns}))*${cs}|"(?:${$t}[^"])*")`,ds=String.raw`(?:${$t}(?!${Za})(?:[^'"]|${Ns}|${ec}))*`,tc=String.raw`\b[Cc][Uu][Rr][Ll]\b${Ja}${ds}(?:${Ae}(?=${Ft})${ds}){0,2}${Ae}${Ft}${vn}{0,8}`,Rs=String.raw`--cookie(?:=|${vn}{1,8})`,us=`(?:${tc}|${Rs})`,nc=String.raw`(?:[^\\\s"'\`<;&|]|(?<=\^)[;&|]|(?:;+[^\s=;&|"'\\<]+)+=)`,_s=String.raw`\\{1,2}[^\\\s"'\`<nrt]`,rc=new RegExp([String.raw`(?<=["'])(?=[^\s=;"'\\<]+=)(?<=${us}[$^]?\\{0,3}["'])(?:${Dn}|${_s}){4,}`,String.raw`(?<=${Ft}${vn}{0,8}|${Rs})(?=[^\s=;"'\\<$^])(?<=${us})(?=[^\s=;"'\\<$^]+=)(?:${nc}|${_s}){4,}`].join("|"),"g"),Is=/cookie/i,sc=/curl|--cookie/i,oc=/aws_secret_access_key|secretaccesskey/i,ic=/aws_(?:session|security)_token|sessiontoken/i,ac=/accountkey|sharedaccesskey/i,cc=/gh[oprsu]_|github_pat_/,lc=/gl(?:pat|dt|rtr?|cbt|jsrt|ptt|ft|imt|agent|wt|soat|ffct|hcat|oas)-/,dc=/st\.[0-9a-f]{8}-[0-9a-f]{4}-/,uc=/hooks\.slack\.com/,_c=/discord(?:app)?\.com/,pc=/worker-secret=|x-memindex-secret/i,Ec=/passw|_pwd/i,mc=/token|secret|api[_-]?key/i,ps=/authorization/i,fc=/bearer/i,gc=/basic/i,hc=/api-?key/i,Sc=/re_[1-9A-HJ-NP-Za-km-z]{8}_/,Es={url_password:t=>t.includes("://")&&t.includes("@"),cookie:t=>Is.test(t),curl_cookie:t=>sc.test(t),aws_access_key:t=>t.includes("AKIA"),aws_secret_key:t=>oc.test(t),aws_bedrock_key:t=>t.includes("ABSK")||t.includes("bedrock-api-key-"),azure_connection_key:t=>ac.test(t),azure_sas_signature:t=>t.includes("sig="),posthog_key:t=>t.includes("phx_"),readme_key:t=>t.includes("rdme_"),azure_client_secret:t=>t.includes("Q~"),github_pat:t=>t.includes("_")&&cc.test(t),openai_key:t=>t.includes("sk-"),resend_key:t=>Sc.test(t),anthropic_key:t=>t.includes("sk-ant-"),slack_token:t=>t.includes("xox")||t.includes("xapp-"),sourcegraph_token:t=>t.includes("sgp_")||t.includes("slk_"),telegram_bot_token:t=>t.includes(":A"),jwt:t=>t.includes("eyJ"),langsmith_key:t=>t.includes("lsv2_"),private_key_pem:t=>t.includes("PRIVATE KEY"),stripe_key:t=>t.includes("_live_")||t.includes("_test_"),square_token:t=>t.includes("EAAA")||t.includes("sq0"),shippo_token:t=>t.includes("shippo_"),google_api_key:t=>t.includes("AIza")||t.includes("AQ.Ab"),pinecone_key:t=>t.includes("pcsk_"),google_oauth_secret:t=>t.includes("GOCSPX-"),duffel_token:t=>t.includes("duffel_"),mapbox_token:t=>t.includes("sk.eyJ")||t.includes("tk.eyJ"),mailgun_key:t=>t.includes("key-"),google_oauth_token:t=>t.includes("ya29."),databricks_token:t=>t.includes("dapi"),openshift_token:t=>t.includes("sha256~"),clojars_token:t=>t.includes("CLOJARS_"),vault_token:t=>t.includes("hvs.")||t.includes("hvb."),private_key_base64:t=>t.includes("LS0tLS1CRUdJTi"),terraform_cloud_token:t=>t.includes(".atlasv1."),supabase_token:t=>t.includes("sbp_")||t.includes("sb_secret_"),sentry_token:t=>t.includes("sntry"),linear_key:t=>t.includes("lin_api_"),notion_token:t=>t.includes("ntn_")||t.includes("secret_"),buildkite_token:t=>t.includes("bkua_"),runcrate_key:t=>t.includes("rc_live_"),infracost_key:t=>t.includes("ico-"),cloudflare_token:t=>t.includes("cfk_")||t.includes("cfut_")||t.includes("cfat_"),netlify_token:t=>t.includes("nfp_")||t.includes("nfc_")||t.includes("nfo_"),vercel_token:t=>t.includes("vc")&&t.includes("_"),tailscale_key:t=>t.includes("tskey-"),fly_token:t=>t.includes("fo1_")||t.includes("fm1")||t.includes("fm2_"),nvidia_key:t=>t.includes("nvapi-"),perplexity_key:t=>t.includes("pplx-"),together_key:t=>t.includes("tgp_v1_"),jina_key:t=>t.includes("jina_"),cursor_key:t=>t.includes("key_"),voyage_key:t=>t.includes("pa-"),wandb_key:t=>t.includes("wandb_v1_"),neon_api_key:t=>t.includes("napi_"),gitlab_token:t=>t.includes("gl")&&lc.test(t),huggingface_token:t=>t.includes("hf_"),replicate_token:t=>t.includes("r8_"),apify_token:t=>t.includes("apify_api_"),planetscale_token:t=>t.includes("pscale_"),contentful_token:t=>t.includes("CFPAT-"),npm_token:t=>t.includes("npm_"),npmrc_auth_token:t=>t.includes(":_authToken"),npmrc_password:t=>t.includes("_password")||t.includes("_auth"),onepassword_token:t=>t.includes("ops_eyJ")||t.includes("A3-"),groq_key:t=>t.includes("gsk_"),xai_key:t=>t.includes("xai-"),atlassian_token:t=>t.includes("ATATT3"),bitbucket_token:t=>t.includes("ATCTT3")||t.includes("ATBB"),elevenlabs_key:t=>t.includes("sk_"),fireworks_key:t=>t.includes("fw_"),tavily_key:t=>t.includes("tvly-"),firecrawl_key:t=>t.includes("fc-"),hubspot_token:t=>t.includes("pat-"),vercel_blob_token:t=>t.includes("vercel_blob_rw_"),dropbox_token:t=>t.includes("sl."),typeform_token:t=>t.includes("tfp_"),jfrog_token:t=>t.includes("AKCp")||t.includes("cmVmdGtu"),mailchimp_key:t=>t.includes("-us"),heroku_token:t=>t.includes("HRKU-AA"),prefect_key:t=>t.includes("pnu_"),grafana_token:t=>t.includes("glsa_")||t.includes("glc_"),postman_token:t=>t.includes("PMAK-"),sonar_token:t=>t.includes("sqa_")||t.includes("sqp_")||t.includes("squ_")||t.includes("sqco_"),new_relic_key:t=>t.includes("NRAK-"),dynatrace_token:t=>t.includes("dt0"),harness_token:t=>t.includes("pat."),easypost_key:t=>t.includes("EZAK")||t.includes("EZTK"),flutterwave_key:t=>t.includes("FLWSECK"),figma_token:t=>t.includes("figd_"),airtable_token:t=>t.includes("pat"),scalingo_token:t=>t.includes("tk-us-"),pulumi_token:t=>t.includes("pul-"),infisical_token:t=>dc.test(t),doppler_token:t=>t.includes("dp."),slack_webhook:t=>uc.test(t),chat_webhook:t=>/hooks\.zapier\.com|feishu\.cn|larksuite\.com|chat\.googleapis\.com|oapi\.dingtalk\.com|qyapi\.weixin\.qq\.com/i.test(t),discord_webhook:t=>_c.test(t),stripe_webhook_secret:t=>t.includes("whsec_"),pypi_token:t=>t.includes("pypi-AgE"),rubygems_key:t=>t.includes("rubygems_"),crates_io_token:t=>t.includes("cio"),nuget_key:t=>t.includes("oy2"),sendgrid_key:t=>t.includes("SG."),docker_config_auth:t=>t.includes("auth"),brevo_key:t=>t.includes("sib-"),frameio_token:t=>t.includes("fio-u-"),age_secret_key:t=>t.includes("AGE-SECRET-KEY-1"),digitalocean_token:t=>t.includes("_v1_"),shopify_token:t=>t.includes("shp")&&t.includes("_"),circleci_token:t=>t.includes("CCIPAT_"),docker_hub_token:t=>t.includes("dckr_"),aws_temp_access_key:t=>t.includes("ASIA"),aws_session_token:t=>ic.test(t),memindex_worker_secret:t=>pc.test(t),memindex_key:t=>t.includes("mi_"),generic_password:t=>Ec.test(t),generic_token:t=>mc.test(t),bearer_token:t=>ps.test(t)&&fc.test(t),basic_auth:t=>ps.test(t)&&gc.test(t),cli_flag_secret:t=>t.includes("--"),bare_secret:t=>hc.test(t)},re=String.raw`\s{0,8}`,se=String.raw`\\{0,3}["']?`;kt=String.raw`(?:token|secret|api_key)`,$e=String.raw`\\{0,3}["']`,Cn=String.raw`(?<!\\)"`,As=String.raw`(?:^|[\s?&]|\\[nrt]|${Cn})`,Tc=String.raw`(?:^|\n|\\n|${Cn})[ \t]{0,8}(?:-[ \t]{1,8})?`,bc=String.raw`(?:${$e})?[ \t]{0,8}(?:$|\r?\n|\\{1,3}[rn]|#|${Cn})`,Nc=new RegExp([`${Ut(String.raw`\b\w*_(?:${kt}|apikey)`)}${he}`,`(?<=${$e}${kt}${$e}${re}:${re}${$e})${he}`,`(?<=${As}${kt}=${se})${he}(?!\\(|${ot})`,String.raw`(?<=--(?:token|secret|api[-_]key)(?:=|[ \t]{1,8})${se})${he}`,`(?<=${Tc}${kt}:[ \\t]{1,8}${se})${he}(?=${bc})`].join("|"),"gi"),fs=String.raw`(?<![A-Za-z0-9_])(?:[A-Za-z][A-Za-z0-9]{0,40}(?:Token|Secret|A(?:pi|PI)Key)|api[Kk]ey)`,Rc=new RegExp([`(?<=${fs}${se}${re}[=:]${re}${$e})${he}(?=${$e})`,`(?<=${As}${fs}=${se})${he}(?!\\(|${ot})`].join("|"),"g"),An=String.raw`[^\s=:;,/"'\`\\<>(){}]`,xt=String.raw`(?:${An}*;[ \t]?)*${An}+(?::${An}+)?=`,Pt=String.raw`${Dn}{0,200}?(?<![\w%+/-])(?=[\w%+/-]*\d)[\w%+/-]{12}`,Ic=String.raw`(?<=cookie=${se})[\w%/.~|-]{4,}[ \t]*(?:$|[\\\n\r"'\`])`,Ac=new RegExp([String.raw`(?<=(?:^|[\r\n])[ \t]*(?:[<>][ \t]*)?(?:set-)?cookie[ \t]*:[ \t]*)(?![ \t])(?=${xt}|${Pt}|[\w%/.~|-]{4,}[ \t]*(?:$|\r?\n))[^\r\n<]{4,}`,String.raw`(?<='(?:set-)?cookie[ \t]*:[ \t]*)(?![ \t])(?=${xt}|${Pt})[^'\r\n<]{4,}`,String.raw`(?<="(?:set-)?cookie[ \t]*:[ \t]*)(?![ \t])(?=${xt}|${Pt})(?:\\.|[^"\\\r\n<]){4,}`,String.raw`(?<=\b(?:set-)?cookie${se}${re}[=:]${re}(?:\[${re})?${se})(?![ \t])(?=${xt}|${Pt}|${Ic})${Dn}{4,}`].join("|"),"gi");Xe=[{name:"url_password",regex:/(?<=\b[a-z][a-z0-9+.-]*:\/\/[^\s:\/@'\"<>]*:)(?!(?:\$\{?[A-Za-z_][A-Za-z0-9_]*\}?|<[^\s<>@]+>)@)(?:[^\s\/@'\"<>]+(?:@[^\s\/@?#\\'\"<>]*)*|(?:@[^\s\/@?#\\'\"<>]*)+)(?=@)/gi},{name:"cookie",regex:Ac},{name:"curl_cookie",regex:rc},{name:"aws_access_key",regex:/AKIA[0-9A-Z]{16}/g},{name:"aws_secret_key",regex:new RegExp(`${ms(String.raw`(?:aws_secret_access_key|\bSecretAccessKey)`)}[A-Za-z0-9/+=]{40}(?![A-Za-z0-9/+=_-]|[.][A-Za-z0-9])`,"gi")},{name:"aws_bedrock_key",regex:/\b(?:ABSK[A-Za-z0-9+\/]{109,269}={0,2}|bedrock-api-key-YmVkcm9jay5hbWF6b25hd3MuY29t[A-Za-z0-9+\/=_-]*)(?![\w+\/=-])/g},{name:"azure_connection_key",regex:new RegExp(`${Ut(String.raw`\b(?:AccountKey|SharedAccessKey)`)}(?:[A-Za-z0-9+/]{86}==|[A-Za-z0-9+/]{43}=)(?![A-Za-z0-9+/=])`,"gi")},{name:"azure_sas_signature",regex:/(?<=(?:[?&;]|\\{1,3}u0026|[ "']|^)sig=)(?:[A-Za-z0-9+\/]|%2[BbFf]){43}(?:=|%3[Dd])|(?<=(?:[?&]|\\{1,3}u0026|&amp;)sv=1\.0(?:&|\\{1,3}u0026|&amp;)sig=)[A-Za-z0-9_-]{43}(?![\w-])/g},{name:"posthog_key",regex:/\bphx_[A-Za-z0-9_]{43,48}(?!\w)/g},{name:"readme_key",regex:/\brdme_[a-z0-9]{70}(?!\w)/g},{name:"azure_client_secret",regex:/(?:(?<=\\[nrt])|(?<![\w~.-]))[A-Za-z0-9_~.]{3}\dQ~[A-Za-z0-9_~.-]{31,34}(?![\w~.-])/g},{name:"github_pat",regex:/\bgh[oprsu]_[A-Za-z0-9]{36,255}\b|\bghs_[A-Za-z0-9._-]{35,}[A-Za-z0-9_-]|\bgithub_pat_[A-Za-z0-9_]{82}\b/g},{name:"openai_key",regex:/\bsk-(?!ant-)[A-Za-z0-9_-]{20,}(?!\w)/g},{name:"resend_key",regex:/\bre_[1-9A-HJ-NP-Za-km-z]{8}_[1-9A-HJ-NP-Za-km-z]{24}(?!\w)/g},{name:"anthropic_key",regex:/\bsk-ant-[A-Za-z0-9_-]{20,}(?!\w)/g},{name:"slack_token",regex:/\b(?:xox[abceprs]|xapp)-[A-Za-z0-9-]{10,}(?!\w)|\bxoxd-[A-Za-z0-9%+\/=_-]{10,}/g},{name:"sourcegraph_token",regex:/\b(?:sgp_(?:[a-fA-F0-9]{16}|local)_[a-fA-F0-9]{40}|sgp_[a-fA-F0-9]{40}|slk_[a-f0-9]{64})(?!\w)/g},{name:"telegram_bot_token",regex:/(?<=\b|\bbot)[0-9]{6,16}:A[A-Za-z0-9_-]{34}(?![\w-])/g},{name:"jwt",regex:/\beyJ[A-Za-z0-9_-]+\.eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+(?!\w)/g},{name:"langsmith_key",regex:/\blsv2_(?:pt|sk)_[a-f0-9]{32}_[a-f0-9]{10}(?!\w)/g},{name:"private_key_pem",regex:/-----BEGIN (?:RSA |DSA |EC |OPENSSH |PGP |ENCRYPTED (?:SIGSTORE |COSIGN )?)?PRIVATE KEY(?: BLOCK)?-----[\s\S]*?-----END (?:RSA |DSA |EC |OPENSSH |PGP |ENCRYPTED (?:SIGSTORE |COSIGN )?)?PRIVATE KEY(?: BLOCK)?-----/g,endMarker:/-----END (?:RSA |DSA |EC |OPENSSH |PGP |ENCRYPTED (?:SIGSTORE |COSIGN )?)?PRIVATE KEY(?: BLOCK)?-----/g},{name:"private_key_pem",regex:/-----BEGIN (?:RSA |DSA |EC |OPENSSH |PGP |ENCRYPTED (?:SIGSTORE |COSIGN )?)?PRIVATE KEY(?: BLOCK)?-----(?:(?:(?!-----BEGIN )[\s\S])*?-----END (?:RSA |DSA |EC |OPENSSH |PGP |ENCRYPTED (?:SIGSTORE |COSIGN )?)?PRIVATE KEY(?: BLOCK)?-----|(?:(?:(?:\\{1,3}r)?\\{1,3}n|\r?\n)+[A-Za-z-]+: [^\r\n\\]*)*(?:(?:(?:(?:\\{1,3}r)?\\{1,3}n|\r?\n)+[A-Za-z0-9+\/]{60,}={0,2}(?=[\s"'\\]|$))+(?:(?:(?:\\{1,3}r)?\\{1,3}n|\r?\n)+[A-Za-z0-9+\/]{16,}={0,2}(?=[\s"'\\]|$))?|(?:(?:\\{1,3}r)?\\{1,3}n|\r?\n)+[A-Za-z0-9+\/]{16,}={0,2}(?=(?:(?:\\{1,3}r)?\\{1,3}n|\r?\n){0,4}(?:\\{0,3}["']|$))))/g},{name:"stripe_key",regex:/\b(?:sk|pk|rk)_(?:live|test)_[A-Za-z0-9]{24,}\b/g},{name:"square_token",regex:/(?<![+/])\bEAAA[A-Za-z0-9_-]{60}(?![\w+/=-])|\bsq0(?:atp-[A-Za-z0-9_-]{22}|cs[bp]-[A-Za-z0-9_-]{43})(?![\w-])/g},{name:"shippo_token",regex:/\bshippo_(?:live|test)_[a-fA-F0-9]{40}(?!\w)/g},{name:"google_api_key",regex:/\b(?:AIza[0-9A-Za-z_-]{35}|AQ\.Ab[0-9A-Za-z_-]{40,})(?!\w)/g},{name:"pinecone_key",regex:/\bpcsk_[A-Za-z0-9]{5,6}_[A-Za-z0-9]{63}(?!\w)/g},{name:"google_oauth_secret",regex:/\bGOCSPX-[A-Za-z0-9_-]{28}(?![\w-])/g},{name:"duffel_token",regex:/\bduffel_(?:test|live)_[A-Za-z0-9_=-]{43}(?![\w=-])/g},{name:"mapbox_token",regex:/\b(?:sk|tk)\.eyJ[A-Za-z0-9_-]{30,}\.[A-Za-z0-9_-]{20,}(?![\w-]|\.[\w-])/g},{name:"mailgun_key",regex:/\bkey-[0-9a-f]{32}(?![\w-])/g},{name:"google_oauth_token",regex:/\bya29\.(?:c\.)?[0-9A-Za-z_-]{20,}(?![\w-])/g},{name:"databricks_token",regex:/\bdapi[a-f0-9]{32}(?:-\d)?(?!\w)/g},{name:"openshift_token",regex:/\bsha256~[A-Za-z0-9_-]{43}(?![\w-])/g},{name:"clojars_token",regex:/\bCLOJARS_[A-Za-z0-9]{60}(?!\w)/g},{name:"vault_token",regex:/\b(?:hvs\.[\w-]{24,}|hvb\.[\w-]{138,})(?![\w-])/g},{name:"private_key_base64",regex:/\bLS0tLS1CRUdJTi(?:BQUklWQVRFIEtF|BSU0EgUFJJVkFURSBL|BFQyBQUklWQVRFIEtF|BEU0EgUFJJVkFURSBL|BPUEVOU1NIIFBSSVZBVEUgS0VZ|BFTkNSWVBURUQgUFJJVkFURSBL|BFTkNSWVBURUQgU0lHU1RPUkUgUFJJVkFURSBL|BFTkNSWVBURUQgQ09TSUdOIFBSSVZBVEUgS0VZ)[A-Za-z0-9+\/]{40,}={0,2}/g},{name:"terraform_cloud_token",regex:/\b[A-Za-z0-9]{14}\.atlasv1\.[A-Za-z0-9]{67}(?!\w)/g},{name:"supabase_token",regex:/\b(?:sbp_[a-f0-9]{40}|sb_secret_[A-Za-z0-9_-]{20,})(?!\w)/g},{name:"sentry_token",regex:/\b(?:sntryu_[a-f0-9]{64}(?!\w)|sntrys_[A-Za-z0-9+/]{20,}={0,2}_[A-Za-z0-9+/]{43}(?![\w+/]))/g},{name:"linear_key",regex:/\blin_api_[A-Za-z0-9]{40}(?!\w)/g},{name:"notion_token",regex:/\b(?:ntn_[A-Za-z0-9]{46}|secret_[A-Za-z0-9]{43})(?!\w)/g},{name:"buildkite_token",regex:/\bbkua_[a-z0-9]{40}(?!\w)/g},{name:"runcrate_key",regex:/\brc_live_[A-Za-z0-9_-]{24,}(?!\w)/g},{name:"infracost_key",regex:/\bico-[A-Za-z0-9]{32}(?![\w-])/g},{name:"cloudflare_token",regex:/\bcf(?:k|ut|at)_[A-Za-z0-9_-]{40,}(?!\w)/g},{name:"netlify_token",regex:/\bnf[cop]_(?=[A-Za-z_]{0,35}\d)[A-Za-z0-9_]{36}(?!\w)/g},{name:"vercel_token",regex:/\bvc[ipark]_[A-Za-z0-9]{24,}(?!\w)/g},{name:"tailscale_key",regex:/\btskey-[a-z]+-[A-Za-z0-9]{6,}-[A-Za-z0-9]{16,}(?!\w)/g},{name:"fly_token",regex:/\b(?:fo1_[A-Za-z0-9_-]{43}|fm(?:1[ar]|2)_[A-Za-z0-9+\/]{100,}={0,3})(?![A-Za-z0-9+\/=_-])/g},{name:"nvidia_key",regex:/\bnvapi-[A-Za-z0-9_-]{32,}(?![\w-])/g},{name:"perplexity_key",regex:/\bpplx-[A-Za-z0-9]{32,}(?!\w)/g},{name:"together_key",regex:/\btgp_v1_[A-Za-z0-9_-]{43}(?![\w-])/g},{name:"jina_key",regex:/\bjina_[A-Za-z0-9]{60}(?!\w)/g},{name:"cursor_key",regex:/\bkey_[0-9a-f]{64}(?!\w)/g},{name:"voyage_key",regex:/\bpa-(?=[A-Za-z_-]{0,42}\d)(?=[a-z0-9_-]{0,42}[A-Z])[A-Za-z0-9_-]{43}(?![\w-])/g},{name:"wandb_key",regex:/\bwandb_v1_[A-Za-z0-9_]{40,200}(?!\w)/g},{name:"neon_api_key",regex:/\bnapi_[A-Za-z0-9]{64}(?!\w)/g},{name:"gitlab_token",regex:/\bgl(?:pat|dt|rtr?|cbt|jsrt|ptt|ft|imt|agent|wt|soat|ffct|hcat|oas)-[A-Za-z0-9_-]{20,}(?:\.[A-Za-z0-9_-]+)*(?![\w-])/g},{name:"huggingface_token",regex:/\bhf_[A-Za-z0-9]{34,}(?!\w)/g},{name:"replicate_token",regex:/\br8_[A-Za-z0-9_-]{37}(?![\w-])/g},{name:"apify_token",regex:/\bapify_api_[A-Za-z0-9]{36}(?!\w)/g},{name:"planetscale_token",regex:/(?<=\b|-p)pscale_(?:tkn|oauth|pw)_[A-Za-z0-9_.=-]{32,}(?!\w)/g},{name:"contentful_token",regex:/\bCFPAT-[A-Za-z0-9_-]{43}(?![\w-])/g},{name:"npm_token",regex:/\bnpm_[A-Za-z0-9]{36}(?!\w)/g},{name:"npmrc_auth_token",regex:/(?<=:_authToken\s{0,8}=\s{0,8}(?:\\{0,3}["'])?)[A-Za-z0-9_.+\/=-]{16,}/g},{name:"npmrc_password",regex:/(?<=(?:^|\\[nr]|\/:|")_(?:password|auth)\s{0,8}=\s{0,8}(?:\\{0,3}["'])?)[A-Za-z0-9+\/]{8,}={0,2}(?=\s*(?:\\|["']|$))/gm,validate:Ka},{name:"onepassword_token",regex:/\bops_eyJ[A-Za-z0-9+/]{250,}={0,3}(?![\w+/=])|\bA3-[A-Z0-9]{6}-(?:[A-Z0-9]{11}|[A-Z0-9]{6}-[A-Z0-9]{5})-[A-Z0-9]{5}-[A-Z0-9]{5}-[A-Z0-9]{5}(?![\w-])/g},{name:"groq_key",regex:/\bgsk_[A-Za-z0-9]{40,}(?!\w)/g},{name:"xai_key",regex:/\bxai-[A-Za-z0-9]{40,}(?![\w-])/g},{name:"atlassian_token",regex:/\bATATT3[A-Za-z0-9_=-]{186}(?![\w=-])/g},{name:"bitbucket_token",regex:/\b(?:ATCTT3[A-Za-z0-9_=-]{100,}|ATBB[A-Za-z0-9]{32})(?![\w=-])/g},{name:"elevenlabs_key",regex:/\bsk_[a-f0-9]{48}(?!\w)/g},{name:"fireworks_key",regex:/\bfw_[A-Za-z0-9]{20,40}(?!\w)/g},{name:"tavily_key",regex:/\btvly-[A-Za-z0-9_-]{20,}(?!\w)/g},{name:"firecrawl_key",regex:/\bfc-[a-f0-9]{32}(?![\w-])/g},{name:"hubspot_token",regex:/\bpat-(?:na|eu|ap)[0-9]-[A-Za-z0-9]{8}-[A-Za-z0-9]{4}-[A-Za-z0-9]{4}-[A-Za-z0-9]{4}-[A-Za-z0-9]{12}(?![\w-])/g},{name:"vercel_blob_token",regex:/\bvercel_blob_rw_[A-Za-z0-9]+_[A-Za-z0-9]{20,}(?!\w)/g},{name:"dropbox_token",regex:/\bsl\.(?:u\.)?[A-Za-z0-9_-]{130,}(?!\w)/g},{name:"typeform_token",regex:/\btfp_[A-Za-z0-9_]{40,59}(?!\w)/g},{name:"jfrog_token",regex:/\b(?:AKCp[A-Za-z0-9]{69}|cmVmdGtu[A-Za-z0-9]{56})(?!\w)/g},{name:"mailchimp_key",regex:/\b[0-9a-f]{32}-us[0-9]{1,2}(?![\w-])/g},{name:"heroku_token",regex:/\bHRKU-AA[A-Za-z0-9_-]{58}(?![\w-])/g},{name:"prefect_key",regex:/\bpnu_[A-Za-z0-9]{36}(?!\w)/g},{name:"grafana_token",regex:/\b(?:glsa_[A-Za-z0-9]{32}_[A-Fa-f0-9]{8}(?!\w)|glc_[A-Za-z0-9+/]{32,400}={0,2}(?![\w+/=]))/g},{name:"postman_token",regex:/\bPMAK-[a-f0-9]{24}-[a-f0-9]{34}(?!\w)/g},{name:"sonar_token",regex:/\b(?:sq[apu]_[0-9a-f]{40}|sqco_[A-Za-z0-9]{59})(?!\w)/g},{name:"new_relic_key",regex:/\bNRAK-[A-Za-z0-9]{27}(?!\w)/g},{name:"dynatrace_token",regex:/\bdt0[a-z]\d{2}\.[A-Z0-9]{24}\.[A-Z0-9]{64}(?!\w)/g},{name:"harness_token",regex:/\bpat\.[A-Za-z0-9_-]{22}\.[0-9a-f]{24}\.[A-Za-z0-9]{20}(?!\w)/g},{name:"easypost_key",regex:/\bEZ[AT]K[A-Za-z0-9]{54}(?!\w)/g},{name:"flutterwave_key",regex:/\bFLWSECK(?:_TEST)?-[0-9a-z]{32}-X(?!\w)/g},{name:"figma_token",regex:/\bfigd_[A-Za-z0-9_-]{40,}(?!\w)/g},{name:"airtable_token",regex:/\bpat[A-Za-z0-9]{14}\.[a-f0-9]{64}(?!\w)/g},{name:"scalingo_token",regex:/\btk-us-[\w-]{48}(?![\w-])/g},{name:"pulumi_token",regex:/\bpul-[a-f0-9]{40}(?!\w)/g},{name:"infisical_token",regex:/\bst\.[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.[0-9a-f]{32}(?:\.[0-9a-f]{32})?(?!\w|\.\w)/g},{name:"doppler_token",regex:/\bdp\.(?:(?:pt|ct|sa|said|scim|audit)\.|st\.(?:[a-z0-9_-]{2,35}\.)?)[A-Za-z0-9]{40,44}(?!\w)/g},{name:"slack_webhook",regex:/https:\/\/hooks\.slack\.com\/(?:services|workflows|triggers)\/[A-Za-z0-9\/_-]{20,}/g},{name:"chat_webhook",regex:new RegExp(String.raw`(?<=${st(String.raw`hooks\.zapier\.com`)}\/hooks\/catch\/[0-9]+\/|${st(String.raw`open\.(?:feishu\.cn|larksuite\.com)`)}\/open-apis\/bot\/(?:v2\/)?hook\/|${st(String.raw`chat\.googleapis\.com`)}\/v1\/spaces\/[\w-]+\/messages\?(?:key=[^&\\]{1,80}(?:&|\\{1,3}u0026))?token=|${st(String.raw`oapi\.dingtalk\.com`)}\/robot\/send\?access_token=|${st(String.raw`qyapi\.weixin\.qq\.com`)}\/cgi-bin\/webhook\/send\?key=)[A-Za-z0-9_-]{5,}(?:%3[Dd])*`,"g")},{name:"discord_webhook",regex:/https:\/\/(?:ptb\.|canary\.)?discord(?:app)?\.com\/api\/(?:v\d+\/)?webhooks\/\d{15,}\/[A-Za-z0-9_-]{40,}/g},{name:"stripe_webhook_secret",regex:/\bwhsec_[A-Za-z0-9]{24,}(?!\w)/g},{name:"pypi_token",regex:/\bpypi-AgEIcHlwaS5vcmc[A-Za-z0-9_-]{50,}(?![\w-])/g},{name:"rubygems_key",regex:/\brubygems_[a-f0-9]{48}(?!\w)/g},{name:"crates_io_token",regex:/\bcio(?=[A-Za-z]{0,31}\d)[A-Za-z0-9]{32}(?!\w)/g},{name:"nuget_key",regex:/\boy2[a-z0-9]{43}(?!\w)/g},{name:"sendgrid_key",regex:/\bSG\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}(?![\w-])/g},{name:"docker_config_auth",regex:/(?<=\\{0,3}"auth\\{0,3}"\s{0,8}:\s{0,8}\\{0,3}")[A-Za-z0-9+\/]{8,}={0,2}(?=\\{0,3}")/g,validate:Ya},{name:"brevo_key",regex:/\bx(?:key|smtp)sib-[a-f0-9]{64}-[A-Za-z0-9]{16}(?!\w)/g},{name:"frameio_token",regex:/\bfio-u-[A-Za-z0-9_=-]{64}(?![\w=-])/g},{name:"age_secret_key",regex:/\bAGE-SECRET-KEY-1[QPZRY9X8GF2TVDW0S3JN54KHCE6MUA7L]{58}(?![\w-])/g},{name:"digitalocean_token",regex:/\bdo[opr]_v1_[a-f0-9]{64}(?!\w)/g},{name:"shopify_token",regex:/\bshp(?:at|ca|pa|ss)_[a-fA-F0-9]{32}(?!\w)/g},{name:"circleci_token",regex:/\bCCIPAT_[A-Za-z0-9]{22}_[a-fA-F0-9]{40}(?!\w)/g},{name:"docker_hub_token",regex:/\bdckr_[po]at_[A-Za-z0-9_-]{20,}(?![\w-])/g},{name:"aws_temp_access_key",regex:/\bASIA[0-9A-Z]{16}\b/g},{name:"aws_session_token",regex:new RegExp(`${ms(String.raw`\b(?:aws_(?:session|security)_token|SessionToken)`)}[A-Za-z0-9/+=]{100,}(?![A-Za-z0-9/+=_-]|[.][A-Za-z0-9])`,"gi")},{name:"memindex_key",regex:new RegExp("\\bmi_[A-Za-z0-9_-]{32,}","g")},{name:"generic_password",regex:In(Ut(String.raw`\b(?:\w*_?(?:password|passwd)|\w+_pwd)`))},{name:"generic_token",regex:Nc},{name:"generic_token",regex:Rc},{name:"bearer_token",regex:In(String.raw`(?<=\bAuthorization\s*:\s*Bearer\s*)`)},{name:"basic_auth",regex:new RegExp(String.raw`(?<=\bAuthorization\s*:\s*Basic\s+)[A-Za-z0-9+/_-]{8,}={0,2}`,"gi")},{name:"cli_flag_secret",regex:new RegExp(String.raw`(?<=(?:^|\s)--(?:auth[-_]?token|access[-_]?token|api[-_]?key|client[-_]?secret|token|password|passwd|secret)(?:=|\s+)["']?)[^\s"'<>$%]{8,}`,"gi")},{name:"bare_secret",regex:In(Ut(String.raw`\b(?:api-key|apikey)`))}].map(yn),Ln=1024*1024,Os="<redacted type='oversize'/>",gs=new Map,hs=new Set;Ss=/<redacted type='[\w-]+'\/>/y,Ts=/(?:\x1b|(?<!\\)\\+u001[bB])\[[0-9;:]*[mK]/g;Xd=new RegExp(`^(${re}Bearer${re})${he}`,"i"),Hd=new RegExp(`^${ot}{8,}$`),Ls="credential_reader_output",vc=`<redacted type='${Ls}'/>`,G=String.raw`[^|;&\n]{0,500}`,y=String.raw`[ \t]+`,j=String.raw`(?:${y}-[^\s|;&]+(?:${y}[^\s|;&-][^\s|;&]*)?){0,20}`;Bd=[x("security",String.raw`${j}${y}find-(?:generic|internet)-password\b(?=${G}\s-[a-z]*[wg]\b)`),x("gh",String.raw`${j}${y}auth${y}token\b`),x("aws",String.raw`\s${G}\bsecretsmanager${y}get-secret-value\b`),x("aws",String.raw`\s${G}\bssm${y}get-parameters?(?:-by-path)?\b(?=${G}--with-decryption\b)`),x("aws",String.raw`\s${G}\bconfigure${y}get\b${G}aws_(?:secret_access_key|session_token)\b`),x("aws",String.raw`\s${G}\becr(?:-public)?${y}get-(?:login-password|authorization-token)\b`),x("aws",String.raw`\s${G}\bcodeartifact${y}get-authorization-token\b`),x("gcloud",String.raw`\s${G}\bsecrets${y}versions${y}access\b`),x("az",String.raw`\s${G}\bkeyvault${y}secret${y}show\b`),x("az",String.raw`\s${G}(?<![\w-])(?:keys${y}list|list-keys|show-connection-string|acr${y}credential${y}show)(?![\w-])`),x("op",String.raw`${j}${y}read\b`),x("op",String.raw`${j}${y}item${y}get\b(?=${G}\s--reveal\b)`),x("bw",String.raw`${j}${y}get${y}(?:item|notes|password|totp)\b`),x("doppler",String.raw`${j}${y}secrets${y}(?:get\b|download\b(?=${G}--no-file\b))`),x("secret-tool",String.raw`${y}lookup\b`),x("vault",String.raw`${j}${y}(?:read|kv${j}${y}get)\b`),x("(?:kubectl|oc)",String.raw`${j}${y}config${y}view\b(?=${G}\s--raw\b)`),x("sops",String.raw`(?:\s${G})?\s(?:decrypt|--decrypt|-d)(?![\w-])`),x("ansible-vault",String.raw`${y}view\b`),x("(?:go|l)?pass",String.raw`${y}show\b`),x("git",String.raw`${j}${y}credential(?:${y}fill|-[\w-]+${y}get)\b`),x("heroku",String.raw`${y}config(?::get)?(?![\w:.-])`),x("infisical",String.raw`${j}${y}(?:export\b|secrets(?:${y}get\b|(?=${j}[ \t]*(?:$|[\n|;&>]))))`),x("railway",String.raw`${j}${y}var(?:s|iables?)?(?:${y}(?:list|ls)\b|(?=${j}[ \t]*(?:$|[\n|;&>]))(?!${G}\s--(?:set|delete)\b))`),x("(?:netlify|ntl)",String.raw`${j}${y}env:(?:get\b|list\b(?=${G}\s--(?:plain|json)\b))`),x("firebase",String.raw`${j}${y}functions:secrets:access\b`),x("chamber",String.raw`${j}${y}(?:read|export|env)\b`),x("dotenvx",String.raw`${j}${y}get\b`),x("pulumi",String.raw`\s(?=${G}--show-secrets\b)`),x("(?:keyring|rbw)",String.raw`${j}${y}get\b`),x("(?:python\\d*(?:\\.\\d+)?|py)",String.raw`${j}${y}-m${y}keyring${j}${y}get\b`)]});function at(t,e){return Cs(t,e,E,xs)}function Lc(t){let e=t;if(typeof t=="string"){if(t.trim()==="")return[];try{e=JSON.parse(t)}catch(n){return E.warn("REDACT","failed to parse MEMINDEX_REDACT_CUSTOM_PATTERNS as JSON",void 0,n instanceof Error?n:new Error(String(n))),[]}}return Array.isArray(e)?e.filter(n=>n&&typeof n.name=="string"&&typeof n.regex=="string"):(E.warn("REDACT","MEMINDEX_REDACT_CUSTOM_PATTERNS is not a JSON array, ignoring"),[])}function Ps(t){return{enabled:(t.MEMINDEX_REDACT_ENABLED??ne.get("MEMINDEX_REDACT_ENABLED"))==="true",disabledBuiltinPatterns:(t.MEMINDEX_REDACT_DISABLED_BUILTINS??"").split(",").map(e=>e.trim()).filter(Boolean),customPatterns:Lc(t.MEMINDEX_REDACT_CUSTOM_PATTERNS??"[]"),logMatches:t.MEMINDEX_REDACT_LOG_MATCHES==="true"}}function wc(t){if(!(0,ct.existsSync)(t))return null;try{return(0,ct.readFileSync)(t,"utf-8")}catch{return""}}function kc(t){if(t===null)return!1;try{let e=JSON.parse(ze(t));return e===null||typeof e!="object"||Array.isArray(e)}catch{return!0}}function xc(t,e){return process.env.MEMINDEX_REDACT_ENABLED==="false"?e:(ks||(ks=!0,E.warn("REDACT","settings.json could not be read; secret redaction stays on until it is repaired",{settingsPath:t,using:Xt?.enabled?"the last configuration that loaded":"the built-in patterns"})),Xt?.enabled?Xt:Us)}function Ht(t=Re){let e=Date.now();if(it&&e-ws<Mc)return it;let n=He;He=!0;try{let r=ne.loadFromFile(t),s=Ps(r),o=wc(t);return kc(o)?it=xc(t,s):(it=s,Xt=s),ws=e,it}finally{He=n}}function wn(t){let e=at(t,Us).redacted;if(He)return e;He=!0;try{let n=(0,ct.existsSync)(Re)?Ht():Ps(process.env);return at(e,{...n,logMatches:!1}).redacted}finally{He=!1}}var ct,Cc,Ms,xs,it,ws,Mc,Xt,ks,He,Us,Bt=b(()=>{"use strict";ct=require("fs");k();Ce();te();_e();Mn();Mn();Cc=yn({name:"memindex_worker_secret",regex:/(?<=\bworker-secret=|\bX-Memindex-Secret\s*:\s*)[a-f0-9]{64}(?![a-f0-9])/gi}),Ms=Xe.findIndex(t=>t.name==="memindex_key"),xs=[...Xe.slice(0,Ms),Cc,...Xe.slice(Ms)];it=null,ws=0,Mc=5e3,Xt=null,ks=!1,He=!1,Us={enabled:!0,disabledBuiltinPatterns:[],customPatterns:[],logMatches:!1}});function Se(t){return t.replace(/\r/g,"\\r").replace(/\n/g,"\\n")}function Pc(t){return"  "+t.replace(/\r/g,"\\r").replace(/\n(?![ \t]+at )/g,"\\n")}var W,Fs,xn,kn,Pn,E,k=b(()=>{"use strict";W=require("fs"),Fs=require("path");te();mn();_e();Qe();Bt();xn=(o=>(o[o.DEBUG=0]="DEBUG",o[o.INFO=1]="INFO",o[o.WARN=2]="WARN",o[o.ERROR=3]="ERROR",o[o.SILENT=4]="SILENT",o))(xn||{}),kn=null;Pn=class{level=null;useColor;logFilePath=null;logFileInitialized=!1;logFileDate=null;logFd=null;constructor(){this.useColor=process.stdout.isTTY??!1}ensureLogFileInitialized(){let e=new Date().toISOString().split("T")[0];if(this.logFileInitialized&&this.logFileDate===e)return;let n=this.logFileDate!==e;this.closeLogFd(),this.logFileInitialized=!1,this.logFileDate=e;try{let r=ie.logsDir();(0,W.mkdirSync)(ie.dataDir(),{recursive:!0,mode:448}),(0,W.chmodSync)(ie.dataDir(),448),(0,W.mkdirSync)(r,{recursive:!0,mode:448}),(0,W.chmodSync)(r,448),this.logFilePath=(0,Fs.join)(r,`memindex-${e}.log`),this.logFd=(0,W.openSync)(this.logFilePath,"a",384),(0,W.chmodSync)(this.logFilePath,384),this.logFileInitialized=!0}catch(r){n&&console.error("[LOGGER] Failed to initialize log file:",r instanceof Error?r.message:String(r)),this.logFilePath=null}}closeLogFd(){if(this.logFd!==null){try{(0,W.closeSync)(this.logFd)}catch{}this.logFd=null}}appendLine(e,n){if(this.logFd!==null){let r=!1;try{let s=(0,W.fstatSync)(this.logFd),o=(0,W.statSync)(e);r=s.ino===o.ino&&s.dev===o.dev}catch{}r||this.closeLogFd()}this.logFd===null&&(this.logFd=(0,W.openSync)(e,"a",384));try{let r=Buffer.from(n,"utf8");for(;r.length>0;){let s=(0,W.writeSync)(this.logFd,r);if(s<=0)throw new Error("log write accepted 0 bytes");r=r.subarray(s)}}catch(r){throw this.closeLogFd(),r}}getLevel(){if(this.level===null)try{let e=ie.settings();if((0,W.existsSync)(e)){let n=ve(Ne(e)),r=(n.MEMINDEX_LOG_LEVEL||n.AGENT_MEM_LOG_LEVEL||"INFO").toString().toUpperCase();this.level=xn[r]??1}else this.level=1}catch(e){console.error("[LOGGER] Failed to load log level from settings:",e instanceof Error?e.message:String(e)),this.level=1}return this.level}safeStringify(e,n,r=6){let s=new WeakSet,o=(i,a)=>{if(typeof i=="bigint")return`${i}n`;if(i===null||typeof i!="object")return i;let c=i.toJSON,d=typeof c=="function"?c.call(i):i;if(typeof d=="bigint")return`${d}n`;if(d===null||typeof d!="object")return d;if(s.has(d))return"[Circular]";if(a>=r)return Array.isArray(d)?"[Array]":"[Object]";s.add(d);try{if(Array.isArray(d))return d.map(u=>o(u,a+1));let l={};for(let u of Object.keys(d))try{l[u]=o(d[u],a+1)}catch{l[u]="[unreadable]"}return l}finally{s.delete(d)}};try{return JSON.stringify(o(e,0),null,n)??String(e)}catch{return Array.isArray(e)?`[${e.length} items]`:"[unserializable]"}}formatData(e){if(e==null)return"";if(typeof e=="string")return e;if(typeof e=="number"||typeof e=="boolean")return e.toString();if(typeof e=="object"){if(e instanceof Error)return this.getLevel()===0?`${e.message}
${e.stack}`:e.message;if(Array.isArray(e))return`[${e.length} items]`;let n=Object.keys(e);return n.length===0?"{}":n.length<=3?this.safeStringify(e):`{${n.length} keys: ${n.slice(0,3).join(", ")}...}`}return String(e)}formatTool(e,n){if(!n)return e;let r=n;if(typeof n=="string")try{r=JSON.parse(n)}catch{r=n}if(r===null)return e;if(e==="Bash"&&r.command)return`${e}(${r.command})`;if(r.file_path)return`${e}(${r.file_path})`;if(r.notebook_path)return`${e}(${r.notebook_path})`;if(e==="Glob"&&r.pattern)return`${e}(${r.pattern})`;if(e==="Grep"&&r.pattern)return`${e}(${r.pattern})`;if(r.url)return`${e}(${r.url})`;if(r.query)return`${e}(${r.query})`;if(e==="Task"){if(r.subagent_type)return`${e}(${r.subagent_type})`;if(r.description)return`${e}(${r.description})`}return e==="Skill"&&r.skill?`${e}(${r.skill})`:e==="LSP"&&r.operation?`${e}(${r.operation})`:e}formatTimestamp(e){let n=e.getFullYear(),r=String(e.getMonth()+1).padStart(2,"0"),s=String(e.getDate()).padStart(2,"0"),o=String(e.getHours()).padStart(2,"0"),i=String(e.getMinutes()).padStart(2,"0"),a=String(e.getSeconds()).padStart(2,"0"),c=String(e.getMilliseconds()).padStart(3,"0");return`${n}-${r}-${s} ${o}:${i}:${a}.${c}`}log(e,n,r,s,o){if(e<this.getLevel())return;this.ensureLogFileInitialized();let i=this.formatTimestamp(new Date),a=xn[e].padEnd(5),c=n.padEnd(6),d="";s?.correlationId?d=`[${Se(String(s.correlationId))}] `:s?.sessionId&&(d=`[session-${Se(String(s.sessionId))}] `);let l="";o!=null&&(o instanceof Error?(l=` ${Se(o.message)}`,this.getLevel()===0&&o.stack&&(l+=`
${Pc(o.stack)}`)):this.getLevel()===0&&typeof o=="object"?l=`
`+this.safeStringify(o,2):l=" "+Se(this.formatData(o)));let u="";if(s){let{sessionId:_,memorySessionId:p,correlationId:g,...T}=s;Object.keys(T).length>0&&(u=` {${Object.entries(T).map(([h,v])=>typeof v!="object"||v===null||v instanceof Error||v instanceof Date?`${Se(h)}=${Se(String(v))}`:`${Se(h)}=${Se(Array.isArray(v)?this.safeStringify(v):this.formatData(v))}`).join(", ")}}`)}let m=wn(`[${i}] [${a}] [${c}] ${d}${Se(r)}${u}${l}`);if(this.logFilePath)try{this.appendLine(this.logFilePath,m+`
`)}catch(_){let p=_ instanceof Error?_:new Error(String(_));Pe(`[LOGGER] Failed to write to log file: ${p.message}
${p.stack??""}
`)}else Pe(m+`
`)}debug(e,n,r,s){this.log(0,e,n,r,s)}info(e,n,r,s){this.log(1,e,n,r,s)}warn(e,n,r,s){this.log(2,e,n,r,s)}setErrorSink(e){kn=e}error(e,n,r,s){this.log(3,e,n,r,s),this.routeErrorToSink(n,r,s)}routeErrorToSink(e,n,r){try{if(!kn||!(r instanceof Error))return;kn(r)}catch{}}dataIn(e,n,r,s){this.info(e,`\u2192 ${n}`,r,s)}dataOut(e,n,r,s){this.info(e,`\u2190 ${n}`,r,s)}success(e,n,r,s){this.info(e,`\u2713 ${n}`,r,s)}failure(e,n,r,s){this.error(e,`\u2717 ${n}`,r,s)}},E=new Pn});function Be(t){return`CASE WHEN ${t} < ${Un} THEN ${t} * 1000 ELSE ${t} END`}var Un,Fn=b(()=>{"use strict";k();Un=1e12});function le(t,e,n="additive",r){for(let s of Uc)s({scope:t,reason:e,kind:n,...r?{changes:r}:{}})}var Uc,je=b(()=>{"use strict";Uc=new Set});function Xn(t,e,n){return(0,$n.spawn)(t,e??[],{...n,windowsHide:!0})}var $n,Fc,$c,pu,Hn=b(()=>{"use strict";$n=require("node:child_process");Fc=new Set([".cmd",".bat"]),$c=new Set([".exe",".com"]),pu=new Set([...$c,...Fc])});function lt(t){let e=(0,H.resolve)(t);try{return(0,Te.lstatSync)(e).isSymbolicLink()?(0,H.join)(lt((0,H.dirname)(e)),(0,H.basename)(e)):(0,Te.realpathSync)(e)}catch{let n=(0,H.dirname)(e);return n===e?e:(0,H.join)(lt(n),(0,H.basename)(e))}}function Hs(t){try{return(0,Te.realpathSync)((0,H.resolve)(t))}catch{return lt(t)}}function Xc(t){let e=[];for(let n of[".memindex",".agent-mem"])try{let r=JSON.parse((0,Te.readFileSync)((0,H.join)(t,n,"settings.json"),"utf8").replace(/^\uFEFF/,""));for(let s of[r,r?.env])if(!(!s||typeof s!="object"))for(let o of Bs)typeof s[o]=="string"&&s[o]&&e.push(s[o])}catch{}return e}function Hc(){let t=(0,Xs.homedir)(),e=[H.sep,t,(0,H.join)(t,".memindex"),(0,H.join)(t,".agent-mem")];try{e.push(ie.dataDir())}catch{}for(let n of Bs){let r=process.env[n];r&&e.push(r)}return e.push(...Xc(t).map(n=>ue(n))),[...new Set(e.flatMap(n=>[(0,H.resolve)(n),lt(n),Hs(n)]))]}function Bc(t,e){let n=(0,H.resolve)(t),r=lt(t);if(!$s(r,Hs(e)))throw new jt(`Refused to remove ${n}: it is not inside ${(0,H.resolve)(e)}.`);for(let s of Hc())for(let o of[n,r])if(o===s||$s(s,o))throw new jt(`Refused to remove ${n}: it is or holds ${s}.`);return n}function Bn(t,e){(0,Te.rmSync)(Bc(t,e),{recursive:!0,force:!0})}var Te,Xs,H,jt,Bs,$s,jn=b(()=>{"use strict";Te=require("fs"),Xs=require("os"),H=require("path");xe();te();jt=class extends Error{};Bs=["MEMINDEX_DATA_DIR","AGENT_MEM_DATA_DIR"];$s=(t,e)=>t.startsWith(e.endsWith(H.sep)?e:e+H.sep)});function Oe(t=process.env){let e={};for(let[n,r]of Object.entries(t))if(r!==void 0){if(qc.has(n)){e[n]=r;continue}Wc.has(n)||jc.some(s=>n.startsWith(s))||(e[n]=r)}return e}var jc,Wc,Gc,qc,Wt=b(()=>{"use strict";jc=["CLAUDECODE_","CLAUDE_CODE_"],Wc=new Set(["CLAUDECODE","CLAUDE_CODE_SESSION","CLAUDE_CODE_ENTRYPOINT","MCP_SESSION_ID"]),Gc=new Set(["NODE_USE_ENV_PROXY","HTTP_PROXY","HTTPS_PROXY","ALL_PROXY","NO_PROXY","http_proxy","https_proxy","all_proxy","no_proxy","npm_config_proxy","npm_config_https_proxy","npm_config_noproxy","NODE_EXTRA_CA_CERTS"]),qc=new Set(["CLAUDE_CODE_OAUTH_TOKEN","CLAUDE_CODE_GIT_BASH_PATH","CLAUDE_CODE_TMPDIR","CLAUDE_CODE_PATH","CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS","CLAUDE_CODE_USE_BEDROCK","CLAUDE_CODE_USE_VERTEX","CLAUDE_CODE_USE_FOUNDRY","CLAUDE_CODE_SKIP_BEDROCK_AUTH","CLAUDE_CODE_SKIP_VERTEX_AUTH","CLAUDE_CODE_SKIP_FOUNDRY_AUTH","ANTHROPIC_BEDROCK_BASE_URL","AWS_REGION","AWS_PROFILE","AWS_ACCESS_KEY_ID","AWS_SECRET_ACCESS_KEY","AWS_SESSION_TOKEN","ANTHROPIC_VERTEX_PROJECT_ID","CLOUD_ML_REGION","GOOGLE_APPLICATION_CREDENTIALS",...Gc])});function Gs(t){return`${Wn}${t}`}function qn(t,e,n){if(n.status!==0)return null;if(typeof n.stdout!="string")return E.warn("SYSTEM","captureProcessStartToken: start-token probe returned no stdout",{pid:e,source:t,status:n.status}),null;let r=n.stdout.trim();return r.length>0?r:null}function Yc(t){Gn+=1;let e=(0,Gt.spawnSync)("powershell.exe",["-NoProfile","-NonInteractive","-Command",`(Get-CimInstance Win32_Process -Filter "ProcessId=${t}").CreationDate.ToString('yyyyMMddHHmmss.ffffff')`],{encoding:"utf-8",timeout:5e3,windowsHide:!0,env:{...Oe(process.env),LC_ALL:"C",LANG:"C",TZ:"UTC"}});return qn("powershell-cim",t,e)}function Vc(t,e=!1){if(!e){let r=js.get(t);if(r&&(t===process.pid||Date.now()-r.capturedAtMs<Kc))return r.token}let n=null;try{n=Yc(t)}catch(r){E.debug("SYSTEM","captureProcessStartToken: powershell CIM lookup failed",{pid:t,error:r instanceof Error?r.message:String(r)}),n=null}return(n!==null||t!==process.pid)&&js.set(t,{token:n,capturedAtMs:Date.now()}),n}function zc(t,e){if(!Number.isInteger(t)||t<=0)return null;if(process.platform==="linux"){Gn+=1;try{let n=(0,Ws.readFileSync)(`/proc/${t}/stat`,"utf-8"),r=n.lastIndexOf(") ");if(r<0)return null;let o=n.slice(r+2).split(" ")[19];return o&&/^\d+$/.test(o)?o:null}catch(n){return E.debug("SYSTEM","captureProcessStartToken: /proc read failed",{pid:t,error:n instanceof Error?n.message:String(n)}),null}}if(process.platform==="win32")return Vc(t,e);Gn+=1;try{let n=(0,Gt.spawnSync)("ps",["-p",String(t),"-o","lstart="],{encoding:"utf-8",timeout:2e3,env:{...Oe(process.env),LC_ALL:"C",LANG:"C",TZ:"UTC"}}),r=qn("ps-lstart",t,n);return r===null?null:Gs(r)}catch(n){return E.debug("SYSTEM","captureProcessStartToken: ps exec failed",{pid:t,error:n instanceof Error?n.message:String(n)}),null}}function Jc(t,e){let n=zc(t,!0);if(n===null||!n.startsWith(Wn)||e.startsWith(Wn))return n;try{let r=(0,Gt.spawnSync)("ps",["-p",String(t),"-o","lstart="],{encoding:"utf-8",timeout:2e3,env:{...Oe(process.env),LC_ALL:"C",LANG:"C"}});return qn("ps-lstart",t,r)}catch{return null}}function Kn(t,e){if(e===null)return!0;let n=Jc(t,e);return n===null?!0:n===e}var Gt,Ws,Wn,Kc,js,Gn,Yn=b(()=>{"use strict";Gt=require("child_process"),Ws=require("fs");k();Wt();Wn="utc:";Kc=5e3,js=new Map,Gn=0});var qs,Ks,Iu,Ys=b(()=>{"use strict";qs=require("child_process"),Ks=require("util");k();Yn();Iu=(0,Ks.promisify)(qs.execFile)});function Qc(t){if(!Number.isInteger(t)||t<0||t===0)return!1;try{return process.kill(t,0),!0}catch(e){if(e instanceof Error){let n=e.code;return n==="EPERM"?!0:(E.debug("SYSTEM","PID check failed",{pid:t,code:n}),!1)}return E.warn("SYSTEM","PID check threw non-Error",{pid:t,error:String(e)}),!1}}function el(t){if(!t||!Qc(t.pid))return!1;if(!t.startToken)return!0;let e=Kn(t.pid,t.startToken);return e||E.debug("SYSTEM","verifyPidFileOwnership: start-token mismatch (PID reused)",{pid:t.pid,stored:t.startToken}),e}function zs(t,e=tl){if(!el(t))return!1;if(t.startToken||e.platform!=="linux")return!0;let n;try{n=e.readCommandLine(t.pid)}catch(s){return E.debug("SYSTEM","Could not read the command line of a token-less worker PID; trusting the live PID",{pid:t.pid,error:s instanceof Error?s.message:String(s)}),!0}let r=n.split("\0").some(s=>Vs.default.basename(s)==="worker-service.cjs");return r||E.debug("SYSTEM","Token-less worker PID now belongs to another program (PID reused)",{pid:t.pid}),r}var Vn,Vs,Xu,tl,Hu,Js=b(()=>{"use strict";Hn();Vn=require("fs"),Vs=En(require("path"),1);k();_e();Wt();te();Yn();Ys();Xu=ie.supervisorRegistry();tl={platform:process.platform,readCommandLine:t=>(0,Vn.readFileSync)(`/proc/${t}/cmdline`,"utf-8")};Hu=180*1e3});var Zs=b(()=>{"use strict"});var Qs,eo=b(()=>{"use strict";_e();Ce();k();te();Zs();Qs=".chroma-restore-pending"});function no(t){let e=t.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'snapshot_sync_recovery'");try{if(!e.get())return null}finally{e.finalize()}let n=t.prepare("SELECT device_id FROM snapshot_sync_recovery WHERE id = 1");try{return n.get()?.device_id??null}finally{n.finalize()}}function ro(t){if(no(t)!==null)throw new Error("Snapshot cloud recovery is pending. Start MemIndex to recover cloud notes before writing new memories.")}function Z(t){let e=t.prepare("PRAGMA user_version");try{return e.get().user_version}finally{e.finalize()}}function Ge(t,e){t.run(`PRAGMA busy_timeout = ${to}`);let n=Z(t);if(!(n<=e))throw new dt(`Your memory database is newer than this MemIndex (schema v${n}, this plugin knows v${e}), so memory is not being saved. Update the plugin: ${sl}`)}function ol(t,e,n){Ge(t,e),Z(t)<n&&t.run(`PRAGMA user_version = ${n}`)}function so(t,e,n){Ge(t,e);let r=n;try{let s=t.prepare("SELECT MAX(version) AS newest FROM schema_versions");try{let o=s.get();o?.newest&&(r=Math.max(n,Math.min(o.newest,e)))}finally{s.finalize()}}catch{}Z(t)<r&&t.run(`PRAGMA user_version = ${r}`)}function oo(t,e,n){t.transaction(()=>ol(t,e,n)).immediate()}function il(t){let e=t.prepare(`
    SELECT name
    FROM sqlite_master
    WHERE type = 'table'
      AND name NOT LIKE 'sqlite_%'
    LIMIT 1
  `);try{return e.get()!=null}finally{e.finalize()}}function We(t,e,n){try{t.run(e)}catch(r){let s=r instanceof Error?r:new Error(String(r));throw E.warn("DB",`Failed to apply SQLite pragma ${n}`,{sql:e},s),r}}function Kt(t,e={}){let{busyTimeoutMs:n=to,enableWal:r=!0,enableIncrementalAutoVacuum:s=!0}=e;We(t,`PRAGMA busy_timeout = ${n}`,"busy_timeout"),We(t,"PRAGMA foreign_keys = ON","foreign_keys"),We(t,"PRAGMA synchronous = NORMAL","synchronous"),We(t,`PRAGMA journal_size_limit = ${rl}`,"journal_size_limit"),s&&!il(t)&&We(t,"PRAGMA auto_vacuum = INCREMENTAL","auto_vacuum"),r&&We(t,"PRAGMA journal_mode = WAL","journal_mode")}var nl,to,rl,pe,sl,qt,dt,ut=b(()=>{"use strict";nl=require("bun:sqlite");k();to=5e3,rl=4194304,pe=73,sl="npx memindex@latest update";qt=66;dt=class extends Error{reason="schema_newer_than_binary";constructor(e){super(e),this.name="SchemaNewerThanBinaryError"}}});function al(t){return t.trim().toLowerCase().replace(/\s+/g,"-")}function L(t){if(!t)return A;let e=al(t);return e?e==="transcript"||e.includes("codex")?"codex":e.includes("cursor")?"cursor":e.includes("claude")?"claude":e.includes("kimi")?"kimi":e==="pi-mono"?"pi":e==="agy"||e==="antigravity"||e.startsWith("antigravity-")?"antigravity-cli":e:A}function io(t){let e=["claude","codex","antigravity-cli","cursor","kimi"];return[...t].sort((n,r)=>{let s=e.indexOf(n),o=e.indexOf(r);return s!==-1||o!==-1?s===-1?1:o===-1?-1:s-o:n.localeCompare(r)})}var A,ye=b(()=>{"use strict";A="claude"});function K(t){throw E.debug("CLOUD_SYNC","Rejected invalid canonical content",{reason:t}),new Error(`canonical content: ${t}`)}function Le(t,e={}){return typeof t!="string"||!ll.test(t)?K("decimal values must be unsigned base-10 strings without leading zeroes"):(BigInt(t)>co&&K("decimal value exceeds uint64"),e.positive&&t==="0"&&K("decimal value must be positive"),t)}function pt(t){let e=Le(t);return BigInt(e)===co&&K("uint64 sequence overflow"),(BigInt(e)+1n).toString(10)}function dl(t){(t===null||typeof t!="object"||Array.isArray(t))&&K("mutation must be an object");let e=t;if((typeof e.op!="string"||!cl.has(e.op))&&K("unsupported mutation op"),e.op==="set_title"){let o=_t(e,["fields","op","target"],"set_title"),i=Yt(o.target,["content_session_id","memory_session_id","platform_source"],"set_title.target");i.memory_session_id===void 0&&i.content_session_id===void 0&&K("set_title target requires a session identifier");for(let c of["memory_session_id","content_session_id","platform_source"])i[c]!==void 0&&De(i[c],c);let a=_t(o.fields,["custom_title"],"set_title.fields");De(a.custom_title,"custom_title");return}if(e.op==="set_prompt_session"){let o=_t(e,["fields","op","target"],"set_prompt_session"),i=_t(o.target,["origin_device_id","origin_local_id"],"set_prompt_session.target");ul(i.origin_device_id),Le(i.origin_local_id);let a=Yt(o.fields,["content_session_id","memory_session_id","platform_source","project"],"set_prompt_session.fields");De(a.memory_session_id,"memory_session_id");for(let c of["content_session_id","platform_source","project"])a[c]!==void 0&&De(a[c],c);return}let n=_t(e,["fields","op","where"],"remap_project"),r=Yt(n.where,["memory_session_id","merged_into_project_is_null","project"],"remap_project.where");r.project!==void 0&&De(r.project,"project"),r.memory_session_id!==void 0&&De(r.memory_session_id,"memory_session_id"),r.merged_into_project_is_null!==void 0&&r.merged_into_project_is_null!==!0&&K("merged_into_project_is_null may only be true"),Object.keys(r).length===0&&K("remap_project where is empty");let s=Yt(n.fields,["merged_into_project","project"],"remap_project.fields");s.project!==void 0&&De(s.project,"project"),s.merged_into_project!==void 0&&De(s.merged_into_project,"merged_into_project"),Object.keys(s).length===0&&K("remap_project fields are empty")}function Vt(t){dl(t)}function ul(t){return typeof t!="string"||t.length===0||Buffer.byteLength(t,"utf8")>128?K("origin_device_id must be a non-empty string of at most 128 UTF-8 bytes"):t}function De(t,e){return typeof t!="string"||t.length===0||t.trim().length===0||Buffer.byteLength(t,"utf8")>ao?K(`${e} must be a non-blank string of at most ${ao} UTF-8 bytes`):t}function _t(t,e,n){if(t===null||typeof t!="object"||Array.isArray(t))return K(`${n} must be an object`);let r=t,s=Object.keys(r).sort(),o=[...e].sort();return(s.length!==o.length||s.some((i,a)=>i!==o[a]))&&K(`${n} must contain exactly: ${o.join(", ")}`),r}function Yt(t,e,n){if(t===null||typeof t!="object"||Array.isArray(t))return K(`${n} must be an object`);let r=t,s=new Set(e),o=Object.keys(r).find(i=>!s.has(i));return o&&K(`${n} contains unknown field ${o}`),r}var ao,cl,ll,co,qe=b(()=>{"use strict";k();ao=4096,cl=new Set(["set_title","set_prompt_session","remap_project"]),ll=/^(?:0|[1-9][0-9]*)$/,co=18446744073709551615n});function lo(t){t.run(`
    CREATE TABLE IF NOT EXISTS deleted_sessions (
      content_session_id TEXT NOT NULL,
      platform_source TEXT NOT NULL,
      memory_session_id TEXT,
      project TEXT NOT NULL,
      deleted_at_epoch INTEGER NOT NULL,
      reason TEXT NOT NULL,
      PRIMARY KEY (platform_source, content_session_id)
    )
  `),t.run("CREATE INDEX IF NOT EXISTS idx_deleted_sessions_content ON deleted_sessions(content_session_id)"),t.run("CREATE INDEX IF NOT EXISTS idx_deleted_sessions_memory ON deleted_sessions(memory_session_id)"),t.run(`CREATE TRIGGER IF NOT EXISTS prevent_deleted_sdk_sessions_insert
    BEFORE INSERT ON sdk_sessions
    WHEN EXISTS (SELECT 1 FROM deleted_sessions d WHERE (d.content_session_id = NEW.content_session_id AND d.platform_source = COALESCE(NULLIF(NEW.platform_source, ''), 'claude')) OR (d.memory_session_id IS NOT NULL AND d.memory_session_id = NEW.memory_session_id))
    BEGIN SELECT RAISE(ABORT, 'session_deleted'); END`),t.run(`CREATE TRIGGER IF NOT EXISTS prevent_deleted_sdk_sessions_update
    BEFORE UPDATE ON sdk_sessions
    WHEN EXISTS (SELECT 1 FROM deleted_sessions d WHERE (d.content_session_id = NEW.content_session_id AND d.platform_source = COALESCE(NULLIF(NEW.platform_source, ''), 'claude')) OR (d.memory_session_id IS NOT NULL AND d.memory_session_id = NEW.memory_session_id))
    BEGIN SELECT RAISE(ABORT, 'session_deleted'); END`),t.run(`CREATE TRIGGER IF NOT EXISTS prevent_deleted_tool_uses_insert
    BEFORE INSERT ON tool_uses
    WHEN EXISTS (SELECT 1 FROM deleted_sessions d WHERE (d.content_session_id = NEW.content_session_id AND d.platform_source = COALESCE(NULLIF(NEW.platform_source, ''), 'claude')))
    BEGIN SELECT RAISE(ABORT, 'session_deleted'); END`),t.run(`CREATE TRIGGER IF NOT EXISTS prevent_deleted_tool_uses_update
    BEFORE UPDATE ON tool_uses
    WHEN EXISTS (SELECT 1 FROM deleted_sessions d WHERE (d.content_session_id = NEW.content_session_id AND d.platform_source = COALESCE(NULLIF(NEW.platform_source, ''), 'claude')))
    BEGIN SELECT RAISE(ABORT, 'session_deleted'); END`)}function zt(t,e,n,r){let s=!!t.prepare(`
    SELECT 1 FROM deleted_sessions
    WHERE (content_session_id = ? AND (? IS NULL OR platform_source = ?))
      OR (memory_session_id IS NOT NULL AND memory_session_id = ?)
    LIMIT 1
  `).get(e,n===null?null:L(n),L(n),r??null);return s&&E.debug("DB","Kept a deleted session deleted",{contentSessionId:e,memorySessionId:r??void 0}),s}var Jt=b(()=>{"use strict";ye();k();qe()});var uo=b(()=>{"use strict"});var Et,zn=b(()=>{"use strict";k();Et=class extends Error{constructor(n,r=500,s,o){super(n);this.statusCode=r;this.code=s;this.details=o;this.name="AppError"}statusCode;code;details}});var _o=b(()=>{"use strict";k();zn()});function po(t){if(!t)return[];try{let e=JSON.parse(t);return Array.isArray(e)?e.filter(n=>typeof n=="string"&&n.length>0):[]}catch{return[]}}function Jn(t,e,n,r){t.prepare("DELETE FROM observation_files WHERE observation_id = ?").run(e);let s=new Set([...po(n),...po(r)]);if(s.size===0)return;let o=t.prepare("INSERT OR IGNORE INTO observation_files(path, observation_id) VALUES (?, ?)");for(let i of s)o.run(i,e)}var Zn=b(()=>{"use strict";k()});var Eo=b(()=>{"use strict";k()});var _l,pl,El,ml,fl,M_,w_,fo=b(()=>{"use strict";Jt();uo();je();k();_o();ye();Zn();qe();Eo();Bt();_l=["text","title","subtitle","narrative"],pl=["facts","concepts","metadata"],El=["request","investigated","learned","completed","next_steps","notes"],ml=["prompt_text"],fl=["fields"],M_=[..._l,...El,...ml,"custom_title"],w_=[...pl,...fl]});var go=b(()=>{"use strict"});var ho=b(()=>{"use strict";Ce();te()});var So=b(()=>{"use strict"});var To=b(()=>{"use strict"});var Q_,bo=b(()=>{"use strict";te();Nn();ho();So();To();k();je();Q_=30*6e4});var ap,No=b(()=>{"use strict";te();bo();k();je();ap=900*1e3});var Qn=b(()=>{"use strict"});var Ep,Ro=b(()=>{"use strict";Qn();Ep=32*1024*1024});var Io=b(()=>{"use strict";go();k();No();Qn();Ro();qe()});function Ao(t,e){t.transaction(()=>{t.exec("CREATE TABLE IF NOT EXISTS snapshot_sync_recovery (id INTEGER PRIMARY KEY CHECK (id = 1), device_id TEXT NOT NULL)"),t.query("INSERT OR REPLACE INTO snapshot_sync_recovery (id, device_id) VALUES (1, ?)").run(e)})()}var Oo=b(()=>{"use strict";jn();k();ut();Jt();qe();fo();Io()});async function Do(t,e,n){if(t!=="gzip"&&t!=="gunzip")throw new Error("Unknown snapshot compression mode");await(0,yo.pipeline)((0,Ee.createReadStream)(e),t==="gzip"?(0,Zt.createGzip)():(0,Zt.createGunzip)(),(0,Ee.createWriteStream)(n,{flags:"wx",mode:384}));let r=(0,Ee.openSync)(n,"r+");try{(0,Ee.fsyncSync)(r)}finally{(0,Ee.closeSync)(r)}}var Ee,yo,Zt,vo=b(()=>{"use strict";Ee=require("node:fs"),yo=require("node:stream/promises"),Zt=require("node:zlib")});function ko(t){let e=(0,nr.fileURLToPath)(__IMPORT_META_URL__),n=e.endsWith(".ts")?(0,nr.fileURLToPath)(new URL("../worker-service.ts",__IMPORT_META_URL__)):e;return/[\\/](?:\$bunfs|~BUN)[\\/]/.test(e)?t:[n,...t]}function Co(t,e,n){let r=(0,Mo.spawnSync)(process.execPath,ko(["snapshot-stream",t,e,n]),{env:Oe(process.env),stdio:["ignore","ignore","pipe"],encoding:"utf8",windowsHide:!0});if(r.error)throw r.error;if(r.status!==0)throw new Error(`Snapshot compression failed: ${r.stderr.trim()}`)}function mt(t=Date.now()){return new Date(t).toISOString().replace(/[:.]/g,"-")}function er(t,e){return Number.isFinite(t)&&t>0?t:e}function bl(t){return Object.fromEntries(wo.map(e=>{let n=t.query(`SELECT COUNT(*) AS count FROM ${e}`).get();return[e,n.count]}))}function Qt(t,e){let n=new Me.Database(t,{readonly:!0});try{let r=n.query("PRAGMA integrity_check").all();if(r.length!==1||r[0].integrity_check!=="ok")throw new Error(`Snapshot failed its integrity check: ${t}`);let s=Z(n);if(s>pe)throw new Error(`Snapshot comes from a newer MemIndex (schema ${s}); this version understands up to ${pe}`);let o=bl(n);for(let i of wo)if(e&&o[i]!==e[i])throw new Error(`Snapshot row count differs for ${i}`);return o}finally{n.close()}}function Lo(t,e){let n=new Me.Database(t,{readonly:!0});try{n.exec("PRAGMA busy_timeout=5000; PRAGMA synchronous=FULL"),n.query("VACUUM INTO ?").run(e),(0,D.chmodSync)(e,384)}finally{n.close()}}function tr(t=et()){(0,D.mkdirSync)(t,{recursive:!0,mode:448});let e=new Me.Database((0,B.join)(t,".snapshot-lifecycle.db"),{create:!0});try{e.exec("PRAGMA busy_timeout=0; BEGIN EXCLUSIVE")}catch{throw e.close(),new Error("A snapshot, restore or worker startup is in progress. Try again when it finishes.")}return()=>e.close()}function Nl(t=et(),e=0){(0,D.mkdirSync)(t,{recursive:!0,mode:448});let n=new Me.Database((0,B.join)(t,".worker-database-lifecycle.db"),{create:!0});try{n.exec(`PRAGMA busy_timeout=${e}; BEGIN EXCLUSIVE`)}catch{throw n.close(),new Error("The worker database is still open. Wait for worker shutdown to finish before restoring.")}return()=>n.close()}var Me,D,B,en,nr,Mo,wo,hl,Sl,Tl,rr,tn,xo=b(()=>{"use strict";Me=require("bun:sqlite"),D=require("fs"),B=require("path"),en=require("crypto"),nr=require("url"),Mo=require("child_process");te();Ce();Hn();jn();_e();Js();eo();Oo();k();Wt();ut();vo();wo=["sdk_sessions","observations","session_summaries","user_prompts"],hl=/^memindex-(\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z)\.db(?:\.gz)?$/,Sl=2147483647,Tl=1e9,rr=class extends Error{};tn=class{dataDir;dbPath;directory;enabled;intervalMs;keep;timer=null;stopped=!0;scheduledWork=null;snapshotChild=null;constructor(e={}){this.dataDir=(0,B.resolve)(e.dataDir??et()),this.dbPath=(0,B.join)(this.dataDir,Fe),this.directory=(0,B.join)(this.dataDir,"snapshots");let n=ne.loadFromFile((0,B.join)(this.dataDir,"settings.json"),!0,{readOnly:!0});this.enabled=e.enabled??n.MEMINDEX_SNAPSHOT_ENABLED!=="false";let r=er(Number(n.MEMINDEX_SNAPSHOT_INTERVAL_HOURS),24);r<1&&e.intervalHours===void 0&&E.warn("DB","Snapshot interval is below one hour; using one hour to limit full database copies"),this.intervalMs=er(e.intervalHours??Math.max(1,r),24)*36e5,this.keep=Math.max(1,Math.floor(er(e.keep??Number(n.MEMINDEX_SNAPSHOT_KEEP),3)))}list(){return(0,D.existsSync)(this.directory)?(0,D.readdirSync)(this.directory,{withFileTypes:!0}).flatMap(e=>{let n=hl.exec(e.name);if(!e.isFile()||!n)return[];let r=n[1].replace(/T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z$/,"T$1:$2:$3.$4Z");return!Number.isFinite(Date.parse(r))||mt(Date.parse(r))!==n[1]?[]:[{path:(0,B.join)(this.directory,e.name),timestamp:r}]}).sort((e,n)=>n.timestamp.localeCompare(e.timestamp)):[]}takeSnapshot(){let e=tr(this.dataDir),n=this.saveSnapshot();try{let r=n.next();for(;!r.done;)Co("gzip",...r.value),r=n.next();return r.value}catch(r){throw n.throw(r),r}finally{e()}}async takeSnapshotAsync(){let e=tr(this.dataDir),n=this.saveSnapshot();try{let r=n.next();for(;!r.done;)await Do("gzip",...r.value),r=n.next();return r.value}catch(r){throw n.throw(r),r}finally{e()}}*saveSnapshot(){let e=new Me.Database(this.dbPath,{readonly:!0}),n;try{e.exec("PRAGMA busy_timeout=5000");let{page_count:m}=e.query("PRAGMA page_count").get(),{page_size:_}=e.query("PRAGMA page_size").get();n=m*_}finally{e.close()}let r=(0,D.statfsSync)(this.dataDir),s=r.bavail*r.bsize;if(!Number.isFinite(s)||r.bavail<0||r.bsize<=0)throw new Error("Could not check free disk space before taking a snapshot.");let o=Math.max(0,...this.list().slice(0,this.keep-1).filter(m=>!m.path.endsWith(".gz")).map(m=>(0,D.lstatSync)(m.path).size)),i=o?o+Math.ceil(o/1e3)+64:0,a=n+i+Tl,c=(0,B.join)(this.dataDir,"snapshot-skip.json");if(s<a){let m=`Snapshot skipped: not enough free disk space (${s} bytes free; need ${a} bytes for the snapshot, compression and 1 GB of free space). Free some space; the next scheduled snapshot will try again.`;throw E.warn("DB",m),ee(c,{skippedAt:new Date().toISOString(),reason:m,availableBytes:s,requiredBytes:a},{mode:384}),new rr(m)}(0,D.mkdirSync)(this.directory,{recursive:!0,mode:448});let d=process.env.MEMINDEX_SNAPSHOT_JOB_ID,l=d&&/^[0-9a-f-]{36}$/.test(d)?d:(0,en.randomUUID)(),u=(0,B.join)(this.directory,`.snapshot-${l}.partial`);try{Lo(this.dbPath,u);let m=Qt(u),_=Date.now();for(;[".db",".db.gz"].some(g=>(0,D.existsSync)((0,B.join)(this.directory,`memindex-${mt(_)}${g}`)));)_++;let p=(0,B.join)(this.directory,`memindex-${mt(_)}.db`);for(let g of this.list().slice(0,this.keep-1)){if(g.path.endsWith(".gz"))continue;let T=g.path+".gz",N=`${u}.gz`;try{yield[g.path,N],(0,D.renameSync)(N,T),(0,D.unlinkSync)(g.path)}finally{(0,D.existsSync)(N)&&(0,D.unlinkSync)(N)}}(0,D.renameSync)(u,p);for(let g of this.list().slice(this.keep))(0,D.unlinkSync)(g.path);return(0,D.existsSync)(c)&&(0,D.unlinkSync)(c),E.info("DB","Memory snapshot saved",{path:p,counts:m}),{path:p,counts:m}}finally{(0,D.existsSync)(u)&&(0,D.unlinkSync)(u)}}assertWorkerStopped(){let e=(0,B.join)(this.dataDir,"worker.pid");if(!(0,D.existsSync)(e))return;let n;try{if(n=JSON.parse((0,D.readFileSync)(e,"utf8")),!Number.isInteger(n?.pid)||n.pid<=0)throw new Error("Invalid worker PID")}catch{throw new Error("Cannot check whether the worker is running. Stop the worker before restoring.")}if(zs(n))throw new Error("The worker is running. Stop the worker before restoring.")}restore(e){let n=tr(this.dataDir),r;try{return this.assertWorkerStopped(),r=Nl(this.dataDir,15e3),this.restoreSnapshot(e)}finally{r?.(),n()}}restoreSnapshot(e){this.assertWorkerStopped();let n=e==="latest"?this.list()[0]?.path:(0,B.resolve)(e);if(!n)throw new Error("No local snapshots are available.");if(!(0,D.existsSync)(n)&&this.list().some(o=>o.path===n+".gz")&&(n+=".gz"),(0,B.resolve)(n)===this.dbPath||!(0,D.lstatSync)(n).isFile())throw new Error("Choose a snapshot file, rather than the current database.");(0,D.mkdirSync)(this.dataDir,{recursive:!0,mode:448});let r=(0,B.join)(this.dataDir,`.restore-${(0,en.randomUUID)()}.partial`),s=[];try{let o;n.endsWith(".gz")?(Co("gunzip",n,r),o=Qt(r)):(o=Qt(n),Lo(n,r)),Qt(r,o);let i=ne.loadFromFile((0,B.join)(this.dataDir,"settings.json"),!0,{readOnly:!0});if(i.MEMINDEX_CLOUD_SYNC_DEVICE_ID||i.MEMINDEX_CLOUD_SYNC_TOKEN){let l=new Me.Database(r);try{Ao(l,i.MEMINDEX_CLOUD_SYNC_DEVICE_ID)}finally{l.close()}}this.assertWorkerStopped(),ee((0,B.join)(this.dataDir,Qs),{pending:!0}),ee((0,B.join)(this.dataDir,"chroma-sync-state.json"),{});let a=(0,B.join)(this.dataDir,"state","context-cache");(0,D.existsSync)(a)&&Bn(a,this.dataDir);let c=null,d=["","-wal","-shm","-journal"];if(d.some(l=>(0,D.existsSync)(this.dbPath+l))){let l=Date.now();for(;d.some(u=>(0,D.existsSync)(`${this.dbPath}.before-restore-${mt(l)}${u}`));)l++;c=`${this.dbPath}.before-restore-${mt(l)}`;for(let u of d){let m=this.dbPath+u,_=c+u;(0,D.existsSync)(m)&&((0,D.renameSync)(m,_),s.push([m,_]))}}return(0,D.renameSync)(r,this.dbPath),{path:this.dbPath,previousPath:c}}catch(o){for(let[i,a]of s.reverse())(0,D.renameSync)(a,i);throw o}finally{(0,D.existsSync)(r)&&(0,D.unlinkSync)(r)}}start(){!this.enabled||!this.stopped||(this.stopped=!1,this.scheduledWork=this.runScheduled())}async stop(){this.stopped=!0,this.timer&&clearTimeout(this.timer),this.timer=null;let e=this.snapshotChild,n;e&&e.exitCode===null&&e.signalCode===null&&(e.kill("SIGTERM"),n=setTimeout(()=>e.kill("SIGKILL"),1e3),n.unref?.());try{await this.scheduledWork}finally{n&&clearTimeout(n)}}async runScheduled(){if(this.stopped)return;let e=this.intervalMs;try{let n=this.list()[0],r=n?Date.now()-Date.parse(n.timestamp):1/0;r>=this.intervalMs?await this.takeSnapshotInChild():e=this.intervalMs-r}catch(n){this.stopped||E.warn("DB","Memory snapshot failed; the worker will keep running",{},n instanceof Error?n:new Error(String(n)))}this.stopped||(this.timer=setTimeout(()=>{this.scheduledWork=this.runScheduled()},Math.min(e,Sl)),this.timer.unref?.())}takeSnapshotInChild(){let e=(0,en.randomUUID)(),n=(0,B.join)(this.directory,`.snapshot-${e}.partial`);return new Promise((r,s)=>{let o=Xn(process.execPath,ko(["snapshot"]),{env:{...Oe(process.env),MEMINDEX_DATA_DIR:this.dataDir,MEMINDEX_SNAPSHOT_KEEP:String(this.keep),MEMINDEX_SNAPSHOT_JOB_ID:e},stdio:["ignore","ignore","pipe"]});this.snapshotChild=o;let i="";o.stderr?.on("data",a=>{i=(i+String(a)).slice(-4096)}),o.once("error",s),o.once("close",a=>{this.snapshotChild===o&&(this.snapshotChild=null);try{for(let c of[n,n+".gz"])(0,D.existsSync)(c)&&(0,D.unlinkSync)(c)}catch(c){s(c);return}a===0?r():s(new Error(`Snapshot subprocess failed (${a}): ${i.trim()}`))})})}}});function me(t){let e=t.projects?.length?t.projects:t.project?[t.project]:[];return[...new Set(e.filter(n=>n.trim().length>0))]}function de(t,e,n){let r=e.map(()=>"?").join(",");return n.includeMerged?{sql:`(${t}.project COLLATE NOCASE IN (${r}) OR ${t}.merged_into_project COLLATE NOCASE IN (${r}))`,params:[...e,...e]}:{sql:`${t}.project COLLATE NOCASE IN (${r})`,params:[...e]}}function Rl(t,e){if(e.length===0)return e;let n=e.map(s=>s.toLowerCase());if(n.some(s=>n.some(o=>o.startsWith(`${s}/`))))return e;let r=t.prepare(["sdk_sessions","observations","session_summaries"].map(s=>`SELECT DISTINCT project AS key FROM ${s}
     WHERE project COLLATE NOCASE >= ? AND project COLLATE NOCASE < ?`).join(" UNION "));try{let s=new Set(e);for(let o of e){let i=[`${o}/`,`${o}0`],a=r.all(...i,...i,...i);for(let c of a)s.add(c.key)}return[...s]}finally{r.finalize()}}function ft(t){return t.replace(/[A-Z]/g,e=>e.toLowerCase())}function nn(t,e,{includeStoredSpellings:n=!0}={}){let r=Rl(t,me({projects:e}));return r.length===0?[]:t.transaction(()=>{let s=new Set(r),o=new Set(r.map(ft));for(;;){let i=!1;for(let a of Il(t,[...s],n)){let c=ft(a);(n||!o.has(c))&&s.add(a),o.has(c)||(o.add(c),i=!0)}if(!i)return[...s]}})()}function Il(t,e,n){let r=e.map((i,a)=>`?${a+1}`).join(","),s=n?[`SELECT DISTINCT project AS key FROM sdk_sessions WHERE project COLLATE NOCASE IN (${r})`,`SELECT DISTINCT project FROM observations WHERE project COLLATE NOCASE IN (${r})`,`SELECT DISTINCT merged_into_project FROM observations WHERE merged_into_project COLLATE NOCASE IN (${r})`,`SELECT DISTINCT project FROM session_summaries WHERE project COLLATE NOCASE IN (${r})`,`SELECT DISTINCT merged_into_project FROM session_summaries WHERE merged_into_project COLLATE NOCASE IN (${r})`]:[];s.push(`SELECT candidates.key FROM (
        SELECT DISTINCT project AS key FROM observations WHERE merged_into_project COLLATE NOCASE IN (${r})
        UNION
        SELECT DISTINCT project AS key FROM session_summaries WHERE merged_into_project COLLATE NOCASE IN (${r})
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
      )`);let o=t.prepare(s.join(" UNION "));try{return o.all(...e).map(a=>a.key)}finally{o.finalize()}}var rn=b(()=>{"use strict"});function fe(t,e){if(typeof t=="number")return Po(t,t,e);let n=t.trim(),r=Po(/^\d+$/.test(n)?Number(n):vl(n)?new Date(n).getTime():Number.NaN,t,e);return e==="end"&&Al.test(n)?r+yl-1:r}function vl(t){let e=Ol.exec(t);if(!e)return!0;let[n,r,s]=e.slice(1).map(Number),o=new Date(0);return o.setUTCFullYear(n,r-1,s),o.getUTCFullYear()===n&&o.getUTCMonth()===r-1&&o.getUTCDate()===s}function Po(t,e,n){if(!Number.isFinite(t)||Math.abs(t)>Dl)throw new Et(`Invalid date for the ${n} of the range: ${JSON.stringify(e)}. Use an ISO date such as 2025-01-31.`,400,"INVALID_DATE");return t}var Al,Ol,yl,Dl,sr=b(()=>{"use strict";zn();Al=/^\d{4}-\d{2}-\d{2}$/,Ol=/^(\d{4})-(\d{2})-(\d{2})/,yl=1440*60*1e3,Dl=864e13});function Ke(t){return t.some(e=>e.includes("\0"))?JSON.stringify(t):t.join("\0")}var sn=b(()=>{"use strict"});function ir(t){return typeof t=="string"&&t.trim()!==""}function Fo(t,e,n){return(0,or.createHash)("sha256").update(Ke([t||"",e||"",n||""])).digest("hex").slice(0,16)}function Uo(t){if(typeof t!="string")return t??[];try{return JSON.parse(t)}catch{return t}}function on(t,e){return"details-"+(0,or.createHash)("sha256").update(JSON.stringify([t,e.type,e.subtitle??null,Uo(e.facts),Uo(e.concepts)])).digest("hex")}var or,$o=b(()=>{"use strict";or=require("crypto");sn()});function Xo(t){if(!t)return[];try{let e=JSON.parse(t);return Array.isArray(e)?e.filter(n=>typeof n=="string"&&n.length>0):[]}catch{return[]}}function ar(t=new Date){return t.toISOString().slice(0,10)}function Ho(t,e=new Date,n=10){let r=ar(e);if(t.includes(r))return t;let s=[...t,r];return s.length>n?s.slice(s.length-n):s}var Bo=b(()=>{"use strict"});function jo(t){let e=ar(new Date(t));return{dates:JSON.stringify([e]),lastReinforced:e}}function gt(t,e,n=new Date){let r=t.prepare("SELECT reinforcement_dates FROM observations WHERE id = ?").get(e);if(!r)return!1;let s=Xo(r.reinforcement_dates),o=Ho(s,n);return o===s?!1:(t.prepare("UPDATE observations SET reinforcement_dates = ?, last_reinforced = ? WHERE id = ?").run(JSON.stringify(o),o[o.length-1],e),!0)}var Wo=b(()=>{"use strict";Bo()});function Ll(t){if(!t.startsWith("mcp__"))return null;let e=t.split("__");if(e.length<3)return null;let n=e[1].toLowerCase();return!n.includes("memindex")&&!n.includes("agent-mem")&&!n.includes("agent_mem")&&!n.includes("mcp-search")&&!n.includes("mcp_search")?null:e.slice(2).join("__")}function cr(t){if(!t)return!1;if(t.startsWith("memory_")||t==="mem_search"||t==="get_summaries")return!0;let e=Ll(t);return e!==null&&Cl.has(e)}var Cl,lr=b(()=>{"use strict";Cl=new Set(["mem_search","search","timeline","get_observations","get_summaries","get_tool_uses","session_start_context","observation_search","observation_context","memory_search","memory_context"])});var Go=b(()=>{"use strict"});function qo(t,e=Ml){let n=Buffer.byteLength(t,"utf8");if(n<=e)return t;let r=Buffer.allocUnsafe(e),s=r.write(t,"utf8");return`${r.subarray(0,s).toString("utf8")}\u2026[truncated: ${n} bytes]`}function wl(t,e,n){let r=[t||"",e||"",n||""],s=(0,Ko.createHash)("sha256");return r.some(o=>o.includes("\0"))?s.update(Ke(r)):s.update(r[0]).update("\0").update(r[1]).update("\0").update(r[2]),s.digest("hex").slice(0,16)}function dr(t){t.run(`
    CREATE TABLE IF NOT EXISTS tool_uses (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      tool_use_id TEXT NOT NULL,
      content_session_id TEXT NOT NULL,
      memory_session_id TEXT,
      session_db_id INTEGER,
      project TEXT NOT NULL,
      platform_source TEXT NOT NULL DEFAULT '${A}',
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
  `),t.transaction(()=>{let e=t.query("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'tool_uses'").get(),n=/UNIQUE\s*\(\s*content_session_id\s*,\s*tool_use_id\s*\)/i;if(!n.test(e.sql))return;let r=t.query(`SELECT sql FROM sqlite_master
      WHERE tbl_name = 'tool_uses' AND type IN ('index', 'trigger') AND sql IS NOT NULL`).all(),s=t.query("SELECT seq FROM sqlite_sequence WHERE name = 'tool_uses'").get();t.run(e.sql.replace(/^CREATE TABLE\s+(?:"tool_uses"|tool_uses)\s*\(/i,"CREATE TABLE tool_uses_platform_new (").replace(n,"UNIQUE(platform_source, content_session_id, tool_use_id)")),t.run("INSERT INTO tool_uses_platform_new SELECT * FROM tool_uses"),t.run("DROP TABLE tool_uses"),t.run("ALTER TABLE tool_uses_platform_new RENAME TO tool_uses");for(let o of r)t.run(o.sql);s&&t.run("UPDATE sqlite_sequence SET seq = MAX(seq, ?) WHERE name = 'tool_uses'",[s.seq])}).immediate(),t.run("CREATE INDEX IF NOT EXISTS idx_tool_uses_project ON tool_uses(project)"),t.run("CREATE INDEX IF NOT EXISTS idx_tool_uses_project_nocase_created ON tool_uses(project COLLATE NOCASE, created_at_epoch DESC, id DESC)"),t.run("CREATE INDEX IF NOT EXISTS idx_tool_uses_memory_session ON tool_uses(memory_session_id)"),t.run("CREATE INDEX IF NOT EXISTS idx_tool_uses_content_session ON tool_uses(content_session_id)"),t.run("CREATE INDEX IF NOT EXISTS idx_tool_uses_session_db_id ON tool_uses(session_db_id)"),t.run("CREATE INDEX IF NOT EXISTS idx_tool_uses_tool_name ON tool_uses(tool_name)"),t.run("CREATE INDEX IF NOT EXISTS idx_tool_uses_created_at_epoch ON tool_uses(created_at_epoch)"),t.run("CREATE INDEX IF NOT EXISTS idx_tool_uses_observation_id ON tool_uses(observation_id)"),t.run("CREATE INDEX IF NOT EXISTS idx_tool_uses_or_generation_id ON tool_uses(or_generation_id)")}function Yo(t){let e=new Set(t.query("PRAGMA table_info(tool_uses)").all().map(n=>n.name));e.has("disposition")||t.run("ALTER TABLE tool_uses ADD COLUMN disposition TEXT"),e.has("disposition_at_epoch")||t.run("ALTER TABLE tool_uses ADD COLUMN disposition_at_epoch INTEGER"),t.run("CREATE INDEX IF NOT EXISTS idx_tool_uses_pending_replay ON tool_uses(disposition, session_db_id) WHERE disposition = 'pending'")}function Vo(t,e){let n=e.toolUseIds.filter(i=>typeof i=="string"&&i.length>0);if(n.length===0||e.from.length===0)return 0;let r=e.from.filter(i=>i!==null),s=[...e.from.includes(null)?["disposition IS NULL"]:[],...r.length>0?[`disposition IN (${r.map(()=>"?").join(",")})`]:[]].join(" OR "),o=t.prepare(`
    UPDATE tool_uses
    SET disposition = ?, disposition_at_epoch = ?
    WHERE content_session_id = ?
      AND platform_source = ?
      AND tool_use_id IN (${n.map(()=>"?").join(",")})
      AND (${s})
      AND (disposition IS NULL OR disposition != 'done')
  `).run(e.to,e.atEpoch??Date.now(),e.contentSessionId,L(e.platformSource),...n,...r);return Number(o.changes??0)}function zo(t,e){return t.prepare(`
    SELECT session_db_id, content_session_id, COUNT(*) AS pending_count
    FROM tool_uses
    WHERE disposition = 'pending' AND session_db_id IS NOT NULL
    GROUP BY session_db_id, content_session_id
    ORDER BY MIN(created_at_epoch) ASC, session_db_id ASC
    LIMIT ?
  `).all(Math.max(1,Math.floor(e)))}function Jo(t,e,n){return t.prepare(`
    SELECT * FROM tool_uses
    WHERE content_session_id = ? AND disposition = 'pending'
      AND (? IS NULL OR session_db_id = ?)
    ORDER BY created_at_epoch ASC, id ASC
  `).all(e,n??null,n??null)}function Zo(t,e){if(!e.toolUseId||!e.contentSessionId||!e.toolName||cr(e.toolName))return null;let n=e.createdAtEpoch??Date.now(),r=new Date(n).toISOString(),s=wl(e.toolName,e.toolInput,e.toolResponse),o=e.toolInput!=null?qo(e.toolInput):null,i=e.toolResponse!=null?qo(e.toolResponse):null,a=t.prepare(`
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
  `).all(e.toolUseId,e.contentSessionId,e.memorySessionId??null,e.sessionDbId??null,e.project??"",L(e.platformSource),e.toolName,o,i,e.cwd??null,e.promptNumber??null,e.agentType??null,e.agentId??null,e.orGenerationId??null,e.orSessionId??null,s,r,n)[0];return a?a.id:null}function Qo(t,e){let n=e.toolUseIds.filter(o=>typeof o=="string"&&o.length>0);if(n.length===0)return 0;let r=n.map(()=>"?").join(","),s=t.prepare(`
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
  `).run(e.observationId,e.memorySessionId??null,e.memorySessionId??null,e.contentSessionId,L(e.platformSource),...n,e.observationId);return Number(s.changes??0)}function ei(t){return t?{clause:`COALESCE(NULLIF(platform_source, ''), '${A}') = ?`,param:L(t)}:null}function ti(t,e,n={}){let r=[],s=[];for(let l of e){if(typeof l=="number"&&Number.isInteger(l)){r.push(l);continue}if(typeof l=="string"&&l.trim().length>0){let u=Number(l);Number.isInteger(u)&&String(u)===l.trim()&&r.push(u),s.push(l.trim())}}if(r.length===0&&s.length===0)return[];let o=[],i=[];r.length>0&&(o.push(`id IN (${r.map(()=>"?").join(",")})`),i.push(...r)),s.length>0&&(o.push(`tool_use_id IN (${s.map(()=>"?").join(",")})`),i.push(...s));let a=[`(${o.join(" OR ")})`];n.project&&(a.push("project COLLATE NOCASE = ?"),i.push(n.project)),n.contentSessionId&&(a.push("content_session_id = ?"),i.push(n.contentSessionId));let c=ei(n.platformSource);c&&(a.push(c.clause),i.push(c.param));let d=n.limit&&n.limit>0?Math.floor(n.limit):kl;return t.prepare(`
    SELECT * FROM tool_uses
    WHERE ${a.join(" AND ")}
    ORDER BY created_at_epoch DESC
    LIMIT ${d}
  `).all(...i)}function ni(t,e={}){return si(t,e,"*")}function ri(t,e={}){return si(t,e,`
    id, tool_use_id, tool_name, project, content_session_id, memory_session_id,
    platform_source, agent_id, agent_type, observation_id, or_generation_id,
    or_session_id, prompt_number, created_at, created_at_epoch,
    COALESCE(length(CAST(tool_input AS BLOB)), 0) AS tool_input_bytes,
    COALESCE(length(CAST(tool_response AS BLOB)), 0) AS tool_response_bytes
  `)}function si(t,e,n){let r=[],s=[];if(e.project&&(r.push("project COLLATE NOCASE = ?"),s.push(e.project)),e.contentSessionId&&(r.push("content_session_id = ?"),s.push(e.contentSessionId)),e.memorySessionId&&(r.push("memory_session_id = ?"),s.push(e.memorySessionId)),typeof e.sessionDbId=="number"&&(r.push("session_db_id = ?"),s.push(e.sessionDbId)),e.toolName){let l=Array.isArray(e.toolName)?e.toolName:[e.toolName];l.length>0&&(r.push(`tool_name IN (${l.map(()=>"?").join(",")})`),s.push(...l))}e.agentId&&(r.push("agent_id = ?"),s.push(e.agentId));let o=ei(e.platformSource);o&&(r.push(o.clause),s.push(o.param)),typeof e.dateStart=="number"&&(r.push("created_at_epoch >= ?"),s.push(e.dateStart)),typeof e.dateEnd=="number"&&(r.push("created_at_epoch <= ?"),s.push(e.dateEnd));let i=r.length>0?`WHERE ${r.join(" AND ")}`:"",a=e.orderBy==="date_asc"?"ASC":"DESC",c=Math.min(Math.max(Math.floor(e.limit??50),1),500),d=Math.max(Math.floor(e.offset??0),0);return t.prepare(`
    SELECT ${n} FROM tool_uses
    ${i}
    ORDER BY created_at_epoch ${a}, id ${a}
    LIMIT ${c} OFFSET ${d}
  `).all(...s)}function oi(t,e={}){let n=[],r=[];e.project&&(n.push("project COLLATE NOCASE = ?"),r.push(e.project)),e.contentSessionId&&(n.push("content_session_id = ?"),r.push(e.contentSessionId)),e.agentId&&(n.push("agent_id = ?"),r.push(e.agentId)),typeof e.dateStart=="number"&&(n.push("created_at_epoch >= ?"),r.push(e.dateStart)),typeof e.dateEnd=="number"&&(n.push("created_at_epoch <= ?"),r.push(e.dateEnd));let s=n.length>0?`WHERE ${n.join(" AND ")}`:"";return t.prepare(`
    SELECT tool_name, COUNT(DISTINCT tool_use_id) AS uses
    FROM tool_uses
    ${s}
    GROUP BY tool_name
    ORDER BY uses DESC, tool_name ASC
  `).all(...r)}var Ko,Ml,kl,ii=b(()=>{"use strict";Ko=require("crypto");sn();k();ye();lr();lr();Go();Ml=64*1024;kl=100});function ai(t,e){let n=o=>o.replace(/[A-Z]/g,i=>i.toLowerCase()),r=new Set(e.map(n)),s=e.at(-1);return t.map(o=>s&&r.has(n(o.project))?{...o,scope_project:s}:o)}function ci(t){t.run(`
    CREATE TABLE IF NOT EXISTS work_state_entries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project TEXT NOT NULL,
      list_name TEXT NOT NULL,
      fields TEXT NOT NULL,
      created_at TEXT NOT NULL,
      created_at_epoch INTEGER NOT NULL
    )
  `),t.run("CREATE INDEX IF NOT EXISTS idx_work_state_entries_project ON work_state_entries(project COLLATE NOCASE, list_name, id)")}function li(t,e){let n=e.createdAtEpoch??Date.now(),r=t.prepare(`
    INSERT INTO work_state_entries (project, list_name, fields, created_at, created_at_epoch)
    VALUES (?, ?, ?, ?, ?)
  `).run(e.project,e.listName,JSON.stringify(e.fields),new Date(n).toISOString(),n),s=Number(r.lastInsertRowid);return E.debug("DB","Work state entry appended",{id:s,project:e.project,listName:e.listName}),s}function di(t,e,n){if(e.length===0)return[];let r=e.map(()=>"?").join(", "),s=n===void 0?"":" AND list_name = ?",o=t.prepare(`
    SELECT id, project, list_name, fields, created_at_epoch
    FROM work_state_entries
    WHERE project COLLATE NOCASE IN (${r})${s}
    ORDER BY id
  `);try{return o.all(...e,...n===void 0?[]:[n]).map(a=>({...a,fields:JSON.parse(a.fields)}))}finally{o.finalize()}}var ui=b(()=>{"use strict";k()});function _i(t){return t.error?.name==="ETIMEDOUT"}function _r(t,e,n=xl,r=!1){let s=`git -C ${t} ${e.join(" ")}`,o=Date.now();return new Promise(i=>{let a=!1,c=!1,d="",l="",u=p=>{if(a)return;a=!0,clearTimeout(_);let g=Date.now()-o;g>1e3&&E.debug("GIT",`Slow git operation: ${s} took ${g}ms`),i(p)},m=(0,ur.spawn)("git",["-C",t,...e],{stdio:["ignore","pipe","pipe"],windowsHide:!0}),_=setTimeout(()=>{c=!0,m.kill("SIGTERM"),m.stdout?.destroy(),m.stderr?.destroy();let p=Object.assign(new Error(`git timed out after ${n}ms`),{name:"ETIMEDOUT"});E.warn("GIT",`Git operation failed: ${s}`,{error:p.message,timedOut:!0}),u({status:null,stdout:"",error:p})},n);m.stdout?.setEncoding("utf8"),m.stderr?.setEncoding("utf8"),m.stdout?.on("data",p=>{d+=p}),m.stderr?.on("data",p=>{l+=p}),m.once("error",p=>{E.warn("GIT",`Git operation failed: ${s}`,{error:p.message,timedOut:!1}),u({status:null,stdout:"",error:p})}),m.once("close",(p,g)=>{if(!c){if(p!==0){E.debug("GIT",`Git returned non-zero exit code ${p??g}: ${s}`,{stderr:l.trim()}),u({status:p,stdout:"",error:void 0});return}u({status:p,stdout:r?d.replace(/\n$/,""):d.trim(),error:void 0})}})}).catch(i=>({status:null,stdout:"",error:i instanceof Error?i:new Error(String(i))}))}var ur,xl,pi=b(()=>{"use strict";ur=require("child_process");k();xl=5e3});function Fl(t){let e=ht.default.resolve(t);for(let n=0;n<Ul;n++){let r=ht.default.join(e,".git");if((0,oe.existsSync)(r)){try{if((0,oe.statSync)(r).isDirectory())return r;let o=(0,oe.readFileSync)(r,"utf8").match(/^gitdir:\s*(.+)$/m);if(o)return ht.default.resolve(e,o[1].trim())}catch{return null}return null}let s=ht.default.dirname(e);if(s===e)return null;e=s}return null}function Ei(t){return Xl.test(t)?null:t}function Bl(t){let e=[];for(let n of t.split(`
`).reverse()){let r=n.indexOf("|");if(r===-1)continue;let s=Hl.exec(n.slice(0,r)),o=$l.exec(n.slice(r+1).trim());!s||!o||e.push({atEpochSeconds:Number.parseInt(s[1],10),fromBranch:Ei(o[1]),toBranch:Ei(o[2])})}return e.sort((n,r)=>n.atEpochSeconds-r.atEpochSeconds)}function jl(){return pr??=_r(process.cwd(),["--version"],Pl*3).then(t=>(t.error&&_i(t)&&(pr=null),t.status===0&&!t.error)),pr}async function mi(t){if(!Fl(t)||!await jl())return null;let e=await _r(t,["reflog","show","HEAD","--date=unix","--pretty=format:%gd|%gs"],15e3);return e.status!==0||e.error?null:Bl(e.stdout)}var oe,ht,Pl,Ul,$l,Xl,Hl,pr,fi=b(()=>{"use strict";oe=require("fs"),ht=En(require("path"),1);pi();Ce();te();Pl=1e3,Ul=64;$l=/^checkout: moving from (.+) to (.+)$/,Xl=/^[0-9a-f]{7,64}$/;Hl=/@\{(\d+)\}/;pr=null});var gi=b(()=>{"use strict"});function Si(t){t.query("PRAGMA table_info(observations)").all().some(n=>n.name==="branch")||t.run("ALTER TABLE observations ADD COLUMN branch TEXT"),t.run("CREATE INDEX IF NOT EXISTS idx_observations_project_branch ON observations(project COLLATE NOCASE, branch, created_at_epoch DESC)")}function Ti(t){t.run(`
    CREATE TABLE IF NOT EXISTS memory_pins (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project TEXT NOT NULL,
      observation_id INTEGER NOT NULL,
      branch TEXT,
      why TEXT,
      created_at_epoch INTEGER NOT NULL
    )
  `),t.run("CREATE UNIQUE INDEX IF NOT EXISTS uq_memory_pins_scope ON memory_pins(project COLLATE NOCASE, observation_id, COALESCE(branch, ''))"),t.run("CREATE INDEX IF NOT EXISTS idx_memory_pins_observation ON memory_pins(observation_id)");let e=t.query("PRAGMA table_info(memory_pins)").all();for(let[n,r]of[["repo_id","ALTER TABLE memory_pins ADD COLUMN repo_id TEXT"],["promoted","ALTER TABLE memory_pins ADD COLUMN promoted INTEGER NOT NULL DEFAULT 0"],["orphaned","ALTER TABLE memory_pins ADD COLUMN orphaned INTEGER NOT NULL DEFAULT 0"],["keep_on_branch","ALTER TABLE memory_pins ADD COLUMN keep_on_branch INTEGER NOT NULL DEFAULT 0"]])e.some(s=>s.name===n)||t.run(r);t.run(`
    CREATE TABLE IF NOT EXISTS branch_backfill_checkouts (
      project TEXT NOT NULL COLLATE NOCASE,
      cwd TEXT NOT NULL,
      completed_at_epoch INTEGER NOT NULL,
      tagged INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (project, cwd)
    )
  `),Wl(t)}function Wl(t){t.run("CREATE TABLE IF NOT EXISTS pin_generation (id INTEGER PRIMARY KEY CHECK (id = 1), n INTEGER NOT NULL)"),t.run("INSERT OR IGNORE INTO pin_generation (id, n) VALUES (1, 0)");for(let e of["INSERT","UPDATE","DELETE"])t.run(`CREATE TRIGGER IF NOT EXISTS memory_pins_generation_${e.toLowerCase()} AFTER ${e} ON memory_pins BEGIN UPDATE pin_generation SET n = n + 1 WHERE id = 1; END`)}var hi,$E,bi=b(()=>{"use strict";hi=require("fs");k();je();fi();rn();gi();$E={readReflog:mi,directoryExists:hi.existsSync,now:Date.now}});function Ye(t,...e){return typeof t.iterate=="function"?t.iterate(...e):(Ni||(Ni=!0,E.warn("DB","bun:sqlite lacks Statement.iterate(); falling back to .all()",{bunVersion:typeof Bun<"u"?Bun.version:"unknown",requiredBunVersion:">=1.1.31",impact:"rows are materialized in memory; upgrade Bun to restore streaming"})),t.all(...e))}function Er(t,e,n,r){try{let s=Number(r.limit);if(!Number.isInteger(s)||s<0)throw new Error("Page limit must be a non-negative integer");let o=Number(r.offset??0);if(!Number.isInteger(o))throw new Error("Page offset must be an integer");let i=[];if(s===0)return i;let a=Math.max(0,o);for(let c of Ye(t,...e))if(n(c)){if(a>0){a--;continue}if(i.push(c),i.length===s)break}return i}finally{t.finalize()}}var Ni,an=b(()=>{"use strict";k();Ni=!1});function cn(t){return t<1e12?t*1e3:t}var Ri=b(()=>{"use strict"});var Ii=b(()=>{"use strict";Ri()});function mr(t){let e=(t??"").normalize("NFC").toLowerCase().replace(/[^\p{L}\p{N}\p{M}\s]/gu," ").replace(/\s+/g," ").trim();return/[\p{L}\p{N}]/u.test(e)?e:""}function ln(t){let e=mr(t);if(!e)return"";let n=(t??"").normalize("NFC").toLowerCase(),r=[],s=0,o=0,i=a=>mr(a).split(" ").filter(Boolean).length;for(let a of n.matchAll(/[$_][\p{L}\p{N}\p{M}_]+|[\p{L}\p{N}\p{M}]+(?:[._/:\\#-]+[\p{L}\p{N}\p{M}]+)+|[\p{L}\p{N}\p{M}]+(?:\+\+|#)/gu))o+=i(n.slice(s,a.index)),r.push([o,a[0]]),o+=i(a[0]),s=a.index+a[0].length;return r.length?JSON.stringify([e,r]):e}function dn(t,e){let n=ln(t);if(!n||n!==ln(e))return!1;let r=s=>{let o=(s??"").normalize("NFC").toLowerCase().replace(/^(?:\s*>+\s+)+/,""),i=[],a=l=>mr(l).split(" ").filter(Boolean).length,c=0,d=0;for(let l of o.matchAll(/!==?|[\p{L}\p{N}\p{M}._/\\:@#=<>+~-]+/gu)){d+=a(o.slice(c,l.index));let u=d;d+=a(l[0]),c=l.index+l[0].length;let m=/^(?:\.+)$|[/\\]\.+$/u.test(l[0])?l[0]:l[0].replace(/\.+$/u,"");(/^(?:\.+|[<>=]+|!==?)$/u.test(m)||/[/\\]/.test(m)||/[\p{L}\p{N}]/u.test(m)&&(/[._@#=<>+~]/.test(m)||/[\p{L}\p{N}\p{M}]:+[\p{L}\p{N}\p{M}]/u.test(m)||/^[a-z]:$/u.test(m)))&&i.push([u,m])}return i};return JSON.stringify(r(t))===JSON.stringify(r(e))}function be(t){return(t??"").toLowerCase().trim().split(/\s+/).filter(Boolean)}var fr=b(()=>{"use strict"});function gr(t,e){return Math.log(1+e/(t+.5))}function Ai(t,e){return n=>gr(t(n),e)}var Oi=b(()=>{"use strict"});function yi(t,e){let n=new Map;for(let r of new Set(t))n.set(r,e(r));return n}function Di(t,e,n){let r=yi(t,n),s=yi(e,n),o=0,i=0,a=0;for(let[c,d]of r){i+=d*d;let l=s.get(c);l!==void 0&&(o+=d*l)}for(let[,c]of s)a+=c*c;return i===0||a===0?0:o/Math.sqrt(i*a)}var vi=b(()=>{"use strict"});function Ci(t,e,n,r){let s=new Set(t),o=new Set(e);for(let i of s)if(!o.has(i)&&n(i)>r)return!0;for(let i of o)if(!s.has(i)&&n(i)>r)return!0;return!1}var Li=b(()=>{"use strict"});function hr(t,e,n,r){if(dn(t,e))return{tier:"exact",method:"exact",score:1};let s=be(t),o=be(e),i=r.minSharedTokens??2,a=new Set(o),c=0;for(let l of new Set(s))a.has(l)&&c++;if(c<i)return{tier:"none",method:"none",score:0};let d=Di(s,o,n);return d>=r.cosineThreshold&&!Ci(s,o,n,r.vetoThetaIdf)?{tier:"candidate",method:"idf_cosine",score:d}:{tier:"none",method:"none",score:d}}var Mi=b(()=>{"use strict";fr();vi();Li()});function Ve(t,e){return!!t&&!!e}var Sr=b(()=>{"use strict"});function St(t,e,n,r=!1){let s=ln(n);if(s==="")return null;let o=L(e),i=r?"subagent":"main";return(0,wi.createHash)("sha256").update(Ke([t,o,i,s])).digest("hex").slice(0,32)}function ki(t,e,n,r){if(n===null)return null;let s=t.prepare(`SELECT id, occurrence_count, created_at_epoch, title FROM observations WHERE project = ? AND title_norm_key = ? ORDER BY ${Be("created_at_epoch")} ASC, id ASC`);try{for(let o of Ye(s,e,n)){let i=o;if(r===void 0||dn(r,i.title))return i}return null}finally{s.finalize()}}function xi(t,e,n){let r=[...new Set(be(n))],s=t.prepare("INSERT INTO token_df (project, token, df) VALUES (?, ?, 1) ON CONFLICT(project, token) DO UPDATE SET df = df + 1");for(let o of r)s.run(e,o);t.prepare("INSERT INTO dedup_meta (project, doc_count) VALUES (?, 1) ON CONFLICT(project) DO UPDATE SET doc_count = doc_count + 1").run(e)}function Pi(t,e){return gr(t+1,e)}function Ui(t,e){return t.prepare("SELECT doc_count FROM dedup_meta WHERE project = ?").get(e)?.doc_count??0}function Fi(t,e,n){let r=Ui(t,e),s=n===void 0?t.prepare("SELECT token, df FROM token_df WHERE project = ?").all(e):t.prepare("SELECT token, df FROM token_df WHERE project = ? AND token IN (SELECT value FROM json_each(?))").all(e,JSON.stringify([...new Set(n)])),o=new Map(s.map(i=>[i.token,i.df]));return{idfFn:Ai(i=>o.get(i)??0,r),docCount:r}}function $i(t){return t.prepare("INSERT OR IGNORE INTO observation_dedup_candidates (observation_id, duplicate_of_id, project, method, score, status, created_at, created_at_epoch) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")}function Xi(t,e,n){return Ui(t,e)>=n}function Gl(t,e,n=Number.POSITIVE_INFINITY){return t.transaction(()=>{let r=t.prepare("SELECT COUNT(*) c FROM observations WHERE project = ?").get(e).c;if(r>n)return E.warn("DEDUP",`Skipping dedup backfill for project ${e}: ${r} rows exceeds cap ${n} (MEMINDEX_DEDUP_MAX_BACKFILL_ROWS)`),0;let s=t.prepare("SELECT o.id, o.title, o.agent_id, o.agent_type, s.platform_source FROM observations o LEFT JOIN sdk_sessions s ON s.memory_session_id = o.memory_session_id WHERE o.project = ?").all(e),o=t.prepare("UPDATE observations SET title_norm_key = ? WHERE id = ?"),i=t.prepare("INSERT INTO token_df (project, token, df) VALUES (?, ?, ?)"),a=new Map;for(let c of s){o.run(St(e,c.platform_source,c.title,Ve(c.agent_id,c.agent_type)),c.id);for(let d of new Set(be(c.title)))a.set(d,(a.get(d)??0)+1)}t.prepare("DELETE FROM token_df WHERE project = ?").run(e);for(let[c,d]of a)i.run(e,c,d);return t.prepare("INSERT INTO dedup_meta (project, doc_count, last_rebuild_doc_count, deleted_since_rebuild) VALUES (?, ?, ?, 0) ON CONFLICT(project) DO UPDATE SET doc_count = excluded.doc_count, last_rebuild_doc_count = excluded.last_rebuild_doc_count, deleted_since_rebuild = 0").run(e,s.length,s.length),s.length}).immediate()}function ql(t,e,n){let r=Math.trunc(n.maxBackfillRows),s=Number.isSafeInteger(r)&&r<Number.MAX_SAFE_INTEGER?Math.max(0,r)+1:-1,o=t.prepare("SELECT id, title FROM observations WHERE project = ? AND title IS NOT NULL ORDER BY id ASC LIMIT ?").all(e,s);if(o.length<2)return 0;if(o.length>n.maxBackfillRows)return E.warn("DEDUP",`Skipping dedup sweep for project ${e}: more than ${n.maxBackfillRows} rows`),0;let{idfFn:i,docCount:a}=Fi(t,e),c={cosineThreshold:n.cosineThreshold,vetoThetaIdf:Pi(n.idfVetoDf,a),minSharedTokens:n.minSharedTokens},d=o.map(h=>new Set(be(h.title))),l=new Map;for(let h of d)for(let v of h)l.set(v,(l.get(v)??0)+1);let u=Math.max(2,Math.ceil(Math.sqrt(o.length))*4),m=new Map;d.forEach((h,v)=>{for(let S of h){let f=l.get(S);if(f<2||f>u)continue;let R=m.get(S);R||(R=[],m.set(S,R)),R.push(v)}});let _=$i(t),p=new Date().toISOString(),g=Date.now(),T=0,N=new Map;for(let h=0;h<o.length;h++){N.clear();for(let v of d[h]){let S=m.get(v);if(S)for(let f of S)f>h&&N.set(f,(N.get(f)??0)+1)}for(let[v,S]of N){if(S<n.minSharedTokens)continue;let f=hr(o[h].title,o[v].title,i,c);f.tier==="candidate"&&(T+=_.run(o[v].id,o[h].id,e,f.method,f.score,"pending",p,g).changes)}}return T}function Hi(t,e){return t.prepare("SELECT DISTINCT project FROM observations").all().map(r=>r.project).map(r=>{let s=Gl(t,r,e.maxBackfillRows),o=ql(t,r,e);return{project:r,docs:s,candidates:o}})}function Bi(t,e,n,r,s){if(!r)return 0;let o=N=>t.prepare(`SELECT id, title, created_at_epoch FROM observations WHERE project = ? AND id != ? AND title IS NOT NULL AND created_at_epoch ${N} ${Un} ORDER BY created_at_epoch DESC, id DESC LIMIT ?`).all(e,n,s.maxScan),i=o(">="),a=o("<"),c=[...i,...a].sort((N,h)=>cn(h.created_at_epoch)-cn(N.created_at_epoch)||h.id-N.id).slice(0,s.maxScan);if(c.length===0)return 0;let d=new Set(be(r));for(let N of c)for(let h of be(N.title))d.add(h);let{idfFn:l,docCount:u}=Fi(t,e,d),m={cosineThreshold:s.cosineThreshold,vetoThetaIdf:Pi(s.idfVetoDf,u),minSharedTokens:s.minSharedTokens};c.length===s.maxScan&&E.debug("DEDUP",`Tier-1 scan hit MAX_SCAN=${s.maxScan} for project ${e}; older rows covered by dedup-scan`);let _=$i(t),p=new Date().toISOString(),g=Date.now(),T=0;for(let N of c){let h=hr(r,N.title,l,m);h.tier==="candidate"&&(T+=_.run(n,N.id,e,h.method,h.score,"pending",p,g).changes)}return T}var wi,ji=b(()=>{"use strict";wi=require("crypto");sn();an();Fn();Ii();fr();Oi();Mi();k();ye();Sr()});function Wi(t,e,n,r,s,o=Date.now()){let i=o-r,a=s!==void 0?"up.session_db_id = ?":"up.content_session_id = ?",c=s??e;return t.prepare(`
    SELECT
      up.*,
      s.memory_session_id,
      s.project,
      COALESCE(s.platform_source, '${A}') as platform_source
    FROM user_prompts up
    JOIN sdk_sessions s ON up.session_db_id = s.id
    WHERE ${a}
      AND up.prompt_text = ?
      AND up.created_at_epoch >= ?
    ORDER BY up.created_at_epoch DESC
    LIMIT 1
  `).get(c,n,i)??void 0}var Gi=b(()=>{"use strict";ye()});function Yi(t,e={}){e.escaped&&(t=t.replace(/&lt;(\/?private\b.*?)&gt;/gis,(_,p)=>`<${p}>`));let n=_=>e.anyCase?_.toLowerCase():_,r=Object.fromEntries(Tr.map(_=>[_,0]));if(!t.includes("<"))return{text:t,counts:r,total:0};let s=t.length,o=-1,i=new Map,a=[],c=0,d=0;for(;d<s;){if(t.charCodeAt(d)!==60){d+=1;continue}Ki.lastIndex=d;let _=Ki.exec(t);if(_){let g=n(_[1]),T=i.get(g),N=T&&T.head<T.items.length?T.items[T.head]:void 0;N&&d>=N.attrEnd&&(T.head+=1,a.push([N.start,d+_[0].length]),r[g]+=1,c+=1),d+=_[0].length;continue}qi.lastIndex=d;let p=qi.exec(t);if(p&&Kl.has(n(p[1]))){let g=n(p[1]),T=d+p[0].length;if(T>o){let v=t.indexOf(">",T);o=v===-1?s:v}let N={start:d,attrEnd:o},h=i.get(g);h?h.items.push(N):i.set(g,{items:[N],head:0}),d=T;continue}d+=1}if(e.failClosed){let _=i.get("private");for(let p of _?.items.slice(_.head)??[])a.push([p.start,s]),r.private+=1,c+=1}a.sort((_,p)=>_[0]-p[0]);let l=e.replacement??"",u="",m=0;for(let[_,p]of a)_>m&&(u+=t.slice(m,_)),p>m&&(l&&(u+=l),m=p);return u+=t.slice(m),{text:u,counts:r,total:c}}var Tr,Kl,qi,Ki,Vi=b(()=>{"use strict";Tr=["private","memindex-context","agent-mem-context","system_instruction","system-instruction","persisted-output","system-reminder"],Kl=new Set(Tr),qi=/<([A-Za-z_][A-Za-z0-9_-]*)/y,Ki=/<\/([A-Za-z_][A-Za-z0-9_-]*)\s*>/y});function Yl(t,e={}){let{text:n,counts:r,total:s}=Yi(t);return s>zi&&E.warn("SYSTEM","tag count exceeds limit",void 0,{tagCount:s,maxAllowed:zi,contentLength:t.length}),{stripped:e.redact===!1?n.trim():at(n.trim(),Ht()).redacted,counts:r}}function un(t){return Yl(t).stripped}var zi,Vl,hm,Sm,br=b(()=>{"use strict";k();Bt();Vi();zi=100;Vl=["task-notification"],hm=new RegExp(`^\\s*<(${Vl.join("|")})\\b[^>]*>(?:(?!<\\1\\b|</\\1\\b)[\\s\\S])*</\\1>\\s*$`),Sm=256*1024});function Tt(t){let e=un(t).trim();return e.length<=Nr?e:(E.debug("DB","Truncated stored prompt text to the configured cap",{originalLength:e.length,storedLength:Nr}),`${e.slice(0,Nr-1)}\u2026`)}var Nr,Rr,Ji=b(()=>{"use strict";br();k();Nr=4e3,Rr="[media prompt]"});function we(t){return t.replace(/\\/g,"/").replace(/\/+/g,"/").replace(/\/+$/,"").replace(/^\.\//,"")}function Ir(t,e){let n=we(t),r=we(e);if(n.startsWith(r+"/"))return!n.slice(r.length+1).includes("/");let s=r.split("/"),o=n.split("/");if(o.length<2)return r===""||r===".";let i=o.slice(0,-1).join("/"),a=o[o.length-1],c=/^([A-Za-z]:)?\//;if(!c.test(r)&&c.test(n)&&r!==""&&i.endsWith("/"+r))return a!=="";if(r.endsWith("/"+i)||r===i)return!a.includes("/");for(let d=0;d<s.length;d++)if(s.slice(d).join("/")===i)return!0;return!1}var Zi=b(()=>{"use strict"});var yr,Ar,Or,Qi,ea,bt,Nt,ta,na=b(()=>{"use strict";yr=require("bun:sqlite");te();k();Zi();ye();sr();ut();rn();an();Ar="\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}\\p{Script=Hangul}\\p{Script=Myanmar}\\u31F0-\\u31FF\\uFF66-\\uFF9F\\u0E00-\\u0EFF\\u1000-\\u109F\\u1780-\\u17FF\\u3040-\\u30FF\\u3100-\\u318F\\u3400-\\u4DBF\\u4E00-\\u9FFF\\uAC00-\\uD7AF\\uF900-\\uFAFF",Or="unicode61",Qi=["observations_ai","observations_ad","observations_au"],ea=["session_summaries_ai","session_summaries_ad","session_summaries_au"],bt=`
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
`,Nt=`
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
`,ta=class t{db;constructor(e=vt,n={}){e instanceof yr.Database?this.db=e:(Ct(X),this.db=new yr.Database(e)),Ge(this.db,pe),n.readOnly||Kt(this.db),this._fts5Available=this.isFts5Available(),n.readOnly||this.ensureFTSTables()}_fts5Available;ensureFTSTables(){let e=this.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE '%_fts'").all(),n=e.some(o=>o.name==="observations_fts"),r=e.some(o=>o.name==="session_summaries_fts");if(n&&r&&this.hasAllFtsTriggers(Qi)&&this.hasAllFtsTriggers(ea))return;if(!this.isFts5Available()){E.warn("DB","FTS5 not available on this platform \u2014 skipping FTS table creation (search uses ChromaDB)");return}let s=n&&r;E.info("DB",s?"Converging FTS5 indexes and recreating missing sync triggers":"Creating FTS5 tables");try{this.db.transaction(()=>{so(this.db,pe,qt);let o=this.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE '%_fts'").all(),i=!o.some(l=>l.name==="observations_fts"),a=!o.some(l=>l.name==="session_summaries_fts"),c=!i&&!this.hasAllFtsTriggers(Qi),d=!a&&!this.hasAllFtsTriggers(ea);this.createFTSTablesAndTriggers(i,a),c&&(this.rebuildFtsIndex("observations_fts"),this.db.run(bt)),d&&(this.rebuildFtsIndex("session_summaries_fts"),this.db.run(Nt))}).immediate(),E.info("DB",s?"FTS5 indexes converged and sync triggers recreated":"FTS5 tables created successfully")}catch(o){if(o instanceof dt)throw o;this._fts5Available=!1,E.warn("DB","FTS5 table creation failed \u2014 search will use ChromaDB and LIKE queries",{},o instanceof Error?o:void 0)}}hasAllFtsTriggers(e){let n=e.map(()=>"?").join(", ");return this.db.prepare(`SELECT name FROM sqlite_master WHERE type='trigger' AND name IN (${n})`).all(...e).length===e.length}rebuildFtsIndex(e){this.db.run(`INSERT INTO ${e}(${e}) VALUES('rebuild')`)}isFts5Available(){try{return this.db.run("CREATE VIRTUAL TABLE temp._fts5_probe USING fts5(test_column)"),this.db.run("DROP TABLE temp._fts5_probe"),!0}catch(e){return E.debug("DB","FTS5 probe failed \u2014 FTS5 unavailable on this platform",void 0,e instanceof Error?e:new Error(String(e))),!1}}canReadFtsIndex(e){try{return this.db.prepare(`SELECT rowid FROM ${e} WHERE ${e} MATCH ? LIMIT 0`).all('"fts_read_probe"'),!0}catch{return!1}}createFTSTablesAndTriggers(e,n){e&&(this.db.run(`
        CREATE VIRTUAL TABLE IF NOT EXISTS observations_fts USING fts5(
          title,
          subtitle,
          narrative,
          text,
          facts,
          concepts,
          content='observations',
          content_rowid='id',
          tokenize='${Or}'
        );
      `),this.db.run(`
        INSERT INTO observations_fts(rowid, title, subtitle, narrative, text, facts, concepts)
        SELECT id, title, subtitle, narrative, text, facts, concepts
        FROM observations;
      `),this.db.run(bt)),n&&(this.db.run(`
        CREATE VIRTUAL TABLE IF NOT EXISTS session_summaries_fts USING fts5(
          request,
          investigated,
          learned,
          completed,
          next_steps,
          notes,
          content='session_summaries',
          content_rowid='id',
          tokenize='${Or}'
        );
      `),this.db.run(`
        INSERT INTO session_summaries_fts(rowid, request, investigated, learned, completed, next_steps, notes)
        SELECT id, request, investigated, learned, completed, next_steps, notes
        FROM session_summaries;
      `),this.db.run(Nt))}buildFilterClause(e,n,r="o"){let s=[],o=me(e);if(o.length>0){let i=de(r,o,{includeMerged:!0});s.push(i.sql),n.push(...i.params)}if(e.platformSource&&(s.push(`COALESCE(NULLIF((SELECT s2.platform_source FROM sdk_sessions s2 WHERE s2.memory_session_id = ${r}.memory_session_id), ''), '${A}') = ?`),n.push(L(e.platformSource))),e.type)if(Array.isArray(e.type)){let i=e.type.map(()=>"?").join(",");s.push(`${r}.type IN (${i})`),n.push(...e.type)}else s.push(`${r}.type = ?`),n.push(e.type);if(e.dateRange){let{start:i,end:a}=e.dateRange;i!=null&&i!==""&&(s.push(`${r}.created_at_epoch >= ?`),n.push(fe(i,"start"))),a!=null&&a!==""&&(s.push(`${r}.created_at_epoch <= ?`),n.push(fe(a,"end")))}if(e.concepts){let i=Array.isArray(e.concepts)?e.concepts:[e.concepts],a=`${r}.concepts`,c=`CASE WHEN json_valid(${a}) THEN CASE
        WHEN json_type(${a}) = 'array' THEN ${a}
        WHEN json_type(${a}) = 'text' THEN json_array(json_extract(${a}, '$'))
        ELSE json_array(${a}) END ELSE json_array(${a}) END`,d=i.map(()=>`EXISTS (SELECT 1 FROM json_each(${c}) WHERE type = 'text' AND value = ?)`);d.length>0&&(s.push(`(${d.join(" OR ")})`),n.push(...i))}if(e.files){let i=Array.isArray(e.files)?e.files:[e.files],a=r==="s"?"files_edited":"files_modified",c=i.map(()=>`(
          EXISTS (SELECT 1 FROM json_each(${t.fileArrayJson(`${r}.files_read`)}) WHERE type = 'text' AND replace(value, '\\', '/') LIKE ? ESCAPE '\\')
          OR EXISTS (SELECT 1 FROM json_each(${t.fileArrayJson(`${r}.${a}`)}) WHERE type = 'text' AND replace(value, '\\', '/') LIKE ? ESCAPE '\\')
        )`);c.length>0&&(s.push(`(${c.join(" OR ")})`),i.forEach(d=>{let l=d.replace(/\\/g,"/").replace(/[\\%_]/g,"\\$&");n.push(`%${l}%`,`%${l}%`)}))}return s.length>0?s.join(" AND "):""}static UNSEGMENTED_SCRIPT=new RegExp(`[${Ar}]`,"u");static UNSEGMENTED_RUN=new RegExp(`[${Ar}]+|[^\\s${Ar}]+`,"gu");static MAX_SUBSTRING_TERMS=500;static substringTerms(e){let n=new Set;for(let r of e.matchAll(t.UNSEGMENTED_RUN))if(n.add(r[0]),n.size>=t.MAX_SUBSTRING_TERMS)break;return[...n]}static buildSubstringClause(e,n,r="AND"){let s=t.substringTerms(e);s.length===0&&s.push(e);let o=[];return{clause:`(${s.map(a=>{let c=`%${a.replace(/[\\%_]/g,"\\$&")}%`;for(let d=0;d<n.length;d+=1)o.push(c);return`(${n.map(d=>`${d} LIKE ? ESCAPE '\\'`).join(" OR ")})`}).join(` ${r} `)})`,params:o,termCount:s.length}}static MIN_ANY_TERM_TOKENS=3;static buildFTSMatchQuery(e){let n=(e.match(/\S+/g)??[]).filter(r=>/[\p{L}\p{N}]/u.test(r));return n.length===0?`"${e.replace(/"/g,'""')}"`:n.map(r=>`"${r.replace(/"/g,'""')}"`).join(" AND ")}vocabLookups=new Map;buildFTSAnyTermQuery(e,n){let r=(e.match(/\S+/g)??[]).filter(d=>/[\p{L}\p{N}]/u.test(d));if(r.length<t.MIN_ANY_TERM_TOKENS)return null;let s=new Set,o=r.filter(d=>{let l=d.toLowerCase();return s.has(l)?!1:(s.add(l),!0)}),i=this.termDocFrequency(n),a=[...e].length,c;if(!i)c=o.slice(0,40);else if(a<600){let d=a<200?40:60,l=Math.max(i.total*.3,2),u=o.map(p=>{let g=p.match(/[\p{L}\p{N}]+/gu)??[];return{token:p,rows:g.length?Math.min(...g.map(T=>i.rows(T.toLowerCase().normalize("NFD").replace(new RegExp("\\p{Mn}","gu"),"")))):0}}),m=u.filter(p=>p.rows<l);m.length>d&&m.sort((p,g)=>p.rows-g.rows);let _=m.slice(0,d);if(c=_.map(p=>p.token),!_.some(p=>p.rows>0)){let p=0;for(let{token:g,rows:T}of u.filter(N=>N.rows>=l).sort((N,h)=>N.rows-h.rows)){if(c.length===d)break;let N=/[^\x00-\x7F]/.test(g)?i.total:T;p+N>1024||(c.push(g),p+=N)}}}else{let d=Math.max(i.total*.02,2),l=this.indexedQueryWords(e);if(c=l===null?o.slice(0,40):[],l!==null){let u=new Set(l.filter(m=>[...m].length>=3));for(let m of u){let _=i.rows(m);if(_>0&&_<d&&(c.push(m),c.length===40))break}}}return c.length===0?null:c.map(d=>`"${d.replace(/"/g,'""')}"`).join(" OR ")}termDocFrequency(e){if(!this.vocabLookups.has(e)){let r=null;try{this.db.run(`CREATE VIRTUAL TABLE IF NOT EXISTS temp.${e}_vocab USING fts5vocab(main, '${e}', 'row')`),r=this.db.prepare(`SELECT doc FROM temp.${e}_vocab WHERE term = ?`)}catch(s){E.debug("DB","FTS vocabulary unavailable; capping fallback terms without frequencies",{ftsTable:e},s instanceof Error?s:void 0)}this.vocabLookups.set(e,r)}let n=this.vocabLookups.get(e);if(!n)return null;try{let r=e==="observations_fts"?"observations":"session_summaries",s=this.db.prepare(`SELECT count(*) AS n FROM ${r}`).get().n,o=new Map;return{total:s,rows:i=>{let a=o.get(i);return a===void 0&&(a=n.get(i)?.doc??0,o.set(i,a)),a}}}catch(r){return E.debug("DB","FTS vocabulary lookup failed; capping fallback terms without frequencies",{ftsTable:e},r instanceof Error?r:void 0),this.vocabLookups.set(e,null),null}}queryWordReader;indexedQueryWords(e){try{this.queryWordReader===void 0&&(this.db.run(`CREATE VIRTUAL TABLE IF NOT EXISTS temp._any_term_words
          USING fts5(text, content='', tokenize='${Or}')`),this.db.run(`CREATE VIRTUAL TABLE IF NOT EXISTS temp._any_term_words_vocab
          USING fts5vocab(temp, '_any_term_words', 'instance')`),this.queryWordReader={clear:this.db.prepare("INSERT INTO temp._any_term_words(_any_term_words) VALUES ('delete-all')"),insert:this.db.prepare("INSERT INTO temp._any_term_words(rowid, text) VALUES (1, ?)"),read:this.db.prepare("SELECT term FROM temp._any_term_words_vocab ORDER BY offset")});let n=this.queryWordReader;return n?this.db.transaction(()=>{n.insert.run(e);let r=n.read.all().map(s=>s.term);return n.clear.run(),r})():null}catch(n){return this.queryWordReader=null,E.debug("DB","FTS5 query tokenizer unavailable; any-term queries are capped without frequencies",{},n instanceof Error?n:void 0),null}}buildOrderClause(e="relevance",n=!0,r="observations_fts"){switch(e){case"relevance":return n?`ORDER BY ${r}.rank ASC`:"ORDER BY o.created_at_epoch DESC";case"date_desc":return"ORDER BY o.created_at_epoch DESC, o.id DESC";case"date_asc":return"ORDER BY o.created_at_epoch ASC, o.id ASC";default:return"ORDER BY o.created_at_epoch DESC"}}searchObservationsBySubstring(e,n,r,s,o){let i=t.buildSubstringClause(e,["o.title","o.subtitle","o.narrative","o.text","o.facts","o.concepts"]),a=[],c=this.buildFilterClause(n,a,"o"),d=`
      SELECT o.*, o.discovery_tokens
      FROM observations o
      WHERE ${i.clause}
      ${c?"AND "+c:""}
      ${this.buildOrderClause(r,!1)}
      LIMIT ? OFFSET ?
    `;return this.db.prepare(d).all(...i.params,...a,s,o)}searchSessionsBySubstring(e,n,r,s,o){let i=t.buildSubstringClause(e,["s.request","s.investigated","s.learned","s.completed","s.next_steps","s.notes"]),a={...n};delete a.type,delete a.concepts;let c=[],d=this.buildFilterClause(a,c,"s"),l=r==="date_asc"?"ORDER BY s.created_at_epoch ASC, s.id ASC":"ORDER BY s.created_at_epoch DESC, s.id DESC",u=`
      SELECT s.*, s.discovery_tokens
      FROM session_summaries s
      WHERE ${i.clause}
      ${d?"AND "+d:""}
      ${l}
      LIMIT ? OFFSET ?
    `;return this.db.prepare(u).all(...i.params,...c,s,o)}searchObservations(e,n={}){let r=[],{limit:s=50,offset:o=0,orderBy:i="relevance",skipSubstringFallback:a=!1,...c}=n;if(!e){let l=this.buildFilterClause(c,r,"o");if(!l)return[];let u=this.buildOrderClause(i,!1),m=`
        SELECT o.*, o.discovery_tokens
        FROM observations o
        WHERE ${l}
        ${u}
        LIMIT ? OFFSET ?
      `;return r.push(s,o),this.db.prepare(m).all(...r)}let d=t.UNSEGMENTED_SCRIPT.test(e);if(d){let l=this.searchObservationsBySubstring(e,c,i,s,o);if(l.length>0||o>0&&this.searchObservationsBySubstring(e,c,i,1,0).length>0||!this._fts5Available&&!this.canReadFtsIndex("observations_fts"))return l}if(this._fts5Available||this.canReadFtsIndex("observations_fts")){let l=this.buildFilterClause(c,r,"o"),u=this.buildOrderClause(i,!0,"observations_fts"),m=`
        SELECT o.*, o.discovery_tokens
        FROM observations o
        JOIN observations_fts ON observations_fts.rowid = o.id
        WHERE observations_fts MATCH ?
        ${l?"AND "+l:""}
        ${u}
        LIMIT ? OFFSET ?
      `;r.unshift(t.buildFTSMatchQuery(e));let _;try{_=this.db.prepare(m).all(...r,s,o)}catch(p){throw E.warn("DB","FTS5 observation search failed",{},p instanceof Error?p:void 0),p}if(_.length>0||o>0&&this.db.prepare(m).all(...r,1,0).length>0)return _;if(!a&&!d){let p=this.searchObservationsBySubstring(e,c,i,s,o);return p.length>0||o>0&&this.searchObservationsBySubstring(e,c,i,1,0).length>0?p:this.searchFtsAnyTerm(m,e,r,s,o,"observations_fts")??p}return this.searchFtsAnyTerm(m,e,r,s,o,"observations_fts")??[]}return this.searchObservationsBySubstring(e,c,i,s,o)}searchSessions(e,n={}){let r=[],{limit:s=50,offset:o=0,orderBy:i="relevance",skipSubstringFallback:a=!1,...c}=n;if(!e){let l={...c};delete l.type,delete l.concepts;let u=this.buildFilterClause(l,r,"s");if(!u)return[];let _=`
        SELECT s.*, s.discovery_tokens
        FROM session_summaries s
        WHERE ${u}
        ${i==="date_asc"?"ORDER BY s.created_at_epoch ASC, s.id ASC":"ORDER BY s.created_at_epoch DESC, s.id DESC"}
        LIMIT ? OFFSET ?
      `;return r.push(s,o),this.db.prepare(_).all(...r)}let d=t.UNSEGMENTED_SCRIPT.test(e);if(d){let l=this.searchSessionsBySubstring(e,c,i,s,o);if(l.length>0||o>0&&this.searchSessionsBySubstring(e,c,i,1,0).length>0||!this._fts5Available&&!this.canReadFtsIndex("session_summaries_fts"))return l}if(this._fts5Available||this.canReadFtsIndex("session_summaries_fts")){let l={...c};delete l.type,delete l.concepts;let u=this.buildFilterClause(l,r,"s"),m=i==="date_asc"?"ORDER BY s.created_at_epoch ASC, s.id ASC":i==="date_desc"?"ORDER BY s.created_at_epoch DESC, s.id DESC":"ORDER BY session_summaries_fts.rank ASC",_=`
        SELECT s.*, s.discovery_tokens
        FROM session_summaries s
        JOIN session_summaries_fts ON session_summaries_fts.rowid = s.id
        WHERE session_summaries_fts MATCH ?
        ${u?"AND "+u:""}
        ${m}
        LIMIT ? OFFSET ?
      `;r.unshift(t.buildFTSMatchQuery(e));let p;try{p=this.db.prepare(_).all(...r,s,o)}catch(g){throw E.warn("DB","FTS5 session search failed",{},g instanceof Error?g:void 0),g}if(p.length>0||o>0&&this.db.prepare(_).all(...r,1,0).length>0)return p;if(!a&&!d){let g=this.searchSessionsBySubstring(e,c,i,s,o);return g.length>0||o>0&&this.searchSessionsBySubstring(e,c,i,1,0).length>0?g:this.searchFtsAnyTerm(_,e,r,s,o,"session_summaries_fts")??g}return this.searchFtsAnyTerm(_,e,r,s,o,"session_summaries_fts")??[]}return this.searchSessionsBySubstring(e,c,i,s,o)}searchFtsAnyTerm(e,n,r,s,o,i){let a=this.buildFTSAnyTermQuery(n,i);if(!a)return null;let c=[a,...r.slice(1)],d=this.db.prepare(e).all(...c,s,o);return d.length>0||o>0&&this.db.prepare(e).all(...c,1,0).length>0?d:null}findByConcept(e,n={}){let r=[],{limit:s=50,offset:o=0,orderBy:i="date_desc",...a}=n,c={...a,concepts:e},d=this.buildFilterClause(c,r,"o"),l=this.buildOrderClause(i,!1),u=`
      SELECT o.*, o.discovery_tokens
      FROM observations o
      WHERE ${d}
      ${l}
      LIMIT ? OFFSET ?
    `;return r.push(s,o),this.db.prepare(u).all(...r)}hasDirectChildFile(e,n){let r=s=>{if(!s)return!1;try{let o=JSON.parse(s);if(Array.isArray(o))return o.some(i=>typeof i=="string"&&Ir(i,n))}catch(o){E.debug("DB",`Failed to parse files JSON for observation ${e.id}`,void 0,o instanceof Error?o:void 0)}return!1};return r(e.files_modified)||r(e.files_read)}hasDirectChildFileSession(e,n){let r=s=>{if(!s)return!1;try{let o=JSON.parse(s);if(Array.isArray(o))return o.some(i=>typeof i=="string"&&Ir(i,n))}catch(o){E.debug("DB",`Failed to parse files JSON for session summary ${e.id}`,void 0,o instanceof Error?o:void 0)}return!1};return r(e.files_read)||r(e.files_edited)}static filePathPatterns(e,n){if(n&&we(e)===".")return["%"];let r=c=>c.replace(/[\\%_]/g,"\\$&"),s=[e,we(e),we(e).replaceAll("/","\\")],o=[...new Set(s)].map(c=>`%${r(c)}%`);if(!n||!/^([A-Za-z]:)?[\\/]/.test(e))return o;let i=we(e).split("/").filter(c=>c.length>0),a=/^[A-Za-z]:$/.test(i[0]??"")?1:0;for(let c=a;c<i.length;c+=1){let d=i.slice(c);for(let l of["/","\\"]){let u=d.join(l)+l;o.push(`${r(u)}%`,`${r("."+l+u)}%`)}}return o}static fileArrayJson(e){return`CASE WHEN json_valid(${e}) THEN CASE WHEN json_type(${e}) = 'array' THEN ${e} ELSE '[]' END ELSE '[]' END`}static jsonArrayLikeClause(e,n){let r=Array.from({length:n},()=>"type = 'text' AND value LIKE ? ESCAPE '\\'").join(" OR ");return`(${e.map(s=>`EXISTS (SELECT 1 FROM json_each(${t.fileArrayJson(s)}) WHERE ${r})`).join(" OR ")})`}findByFile(e,n={},r){let s=r?.includeIds,o=s!==void 0;if(o&&s.length===0)return{observations:[],sessions:[]};let i=r?.excludeIds,a=i!==void 0&&i.length>0,c=r!==void 0,d=[],{limit:l=50,offset:u=0,orderBy:m="date_desc",isFolder:_=!1,...p}=n;delete p.files;let g=_||o?"":"LIMIT ? OFFSET ?",T=t.filePathPatterns(e,_),N=this.buildFilterClause(p,d,"o"),h=[];o&&(h.push("o.id IN (SELECT value FROM json_each(?))"),d.push(JSON.stringify(s))),a&&(h.push("o.id NOT IN (SELECT value FROM json_each(?))"),d.push(JSON.stringify(i))),d.push(...T,...T);let v=[N,...h,t.jsonArrayLikeClause(["o.files_read","o.files_modified"],T.length)].filter(Boolean).join(" AND "),S=`${this.buildOrderClause(m,!1)}, o.id ${m==="date_asc"?"ASC":"DESC"}`,f=`
      SELECT o.*, o.discovery_tokens
      FROM observations o
      WHERE ${v}
      ${S}
      ${g}
    `;!_&&!o&&d.push(l,u);let R=this.db.prepare(f);if(o)return{observations:R.all(...d).filter(Y=>!_||this.hasDirectChildFile(Y,e)),sessions:[]};let I=_?Er(R,d,U=>this.hasDirectChildFile(U,e),{limit:l,offset:u}):R.all(...d);if(c)return{observations:I,sessions:[]};let O=[],F={...p};delete F.type;let C=[],P=me(F);if(P.length>0){let U=de("s",P,{includeMerged:!0});C.push(U.sql),O.push(...U.params)}if(F.platformSource&&(C.push(`COALESCE(NULLIF((SELECT s2.platform_source FROM sdk_sessions s2 WHERE s2.memory_session_id = s.memory_session_id), ''), '${A}') = ?`),O.push(L(F.platformSource))),F.dateRange){let{start:U,end:Y}=F.dateRange;U!=null&&U!==""&&(C.push("s.created_at_epoch >= ?"),O.push(fe(U,"start"))),Y!=null&&Y!==""&&(C.push("s.created_at_epoch <= ?"),O.push(fe(Y,"end")))}C.push(t.jsonArrayLikeClause(["s.files_read","s.files_edited"],T.length)),O.push(...T,...T);let z=`
      SELECT s.*, s.discovery_tokens
      FROM session_summaries s
      WHERE ${C.join(" AND ")}
      ORDER BY s.created_at_epoch ${m==="date_asc"?"ASC":"DESC"}
      ${g}
    `;_||O.push(l,u);let Q=this.db.prepare(z),q=_?Er(Q,O,U=>this.hasDirectChildFileSession(U,e),{limit:l,offset:u}):Q.all(...O);return{observations:I,sessions:q}}findByType(e,n={}){let r=[],{limit:s=50,offset:o=0,orderBy:i="date_desc",...a}=n,c={...a,type:e},d=this.buildFilterClause(c,r,"o"),l=this.buildOrderClause(i,!1),u=`
      SELECT o.*, o.discovery_tokens
      FROM observations o
      WHERE ${d}
      ${l}
      LIMIT ? OFFSET ?
    `;return r.push(s,o),this.db.prepare(u).all(...r)}searchUserPrompts(e,n={}){let r=[],{limit:s=20,offset:o=0,orderBy:i="relevance",...a}=n,c=[],d=me(a);if(d.length>0){let _=de("s",d,{includeMerged:!1});c.push(_.sql),r.push(..._.params)}if(a.platformSource&&(c.push(`COALESCE(NULLIF(s.platform_source, ''), '${A}') = ?`),r.push(L(a.platformSource))),a.dateRange){let{start:_,end:p}=a.dateRange;_!=null&&_!==""&&(c.push("up.created_at_epoch >= ?"),r.push(fe(_,"start"))),p!=null&&p!==""&&(c.push("up.created_at_epoch <= ?"),r.push(fe(p,"end")))}if(!e){if(c.length===0)return[];let _=`WHERE ${c.join(" AND ")}`,g=`
        SELECT
          up.*,
          s.project,
          s.memory_session_id,
          COALESCE(NULLIF(s.platform_source, ''), '${A}') as platform_source
        FROM user_prompts up
        JOIN sdk_sessions s ON up.session_db_id = s.id
        ${_}
        ${i==="date_asc"?"ORDER BY up.created_at_epoch ASC, up.id ASC":"ORDER BY up.created_at_epoch DESC, up.id DESC"}
        LIMIT ? OFFSET ?
      `;return r.push(s,o),this.db.prepare(g).all(...r)}if(i!=="date_asc"&&i!=="date_desc")return this.searchUserPromptsByRelevance(e,c,r,s,o);let l=i==="date_asc"?"ORDER BY up.created_at_epoch ASC, up.id ASC":"ORDER BY up.created_at_epoch DESC, up.id DESC",u=(_,p,g)=>{let T=t.buildSubstringClause(e,["up.prompt_text"],_),N=[...c,T.clause],h=[...r,...T.params,p,g],v=`WHERE ${N.join(" AND ")}`,S=`
        SELECT
          up.*,
          s.project,
          s.memory_session_id,
          COALESCE(NULLIF(s.platform_source, ''), '${A}') as platform_source
        FROM user_prompts up
        JOIN sdk_sessions s ON up.session_db_id = s.id
        ${v}
        ${l}
        LIMIT ? OFFSET ?
      `;return{rows:this.db.prepare(S).all(...h),termCount:T.termCount}},m=u("AND",s,o);return m.rows.length>0||m.termCount<t.MIN_ANY_TERM_TOKENS||o>0&&u("AND",1,0).rows.length>0?m.rows:u("OR",s,o).rows}searchUserPromptsByRelevance(e,n,r,s,o){let i=t.substringTerms(e);i.length===0&&(i=[e]);let a=i.map(S=>`%${S.replace(/[\\%_]/g,"\\$&")}%`),c=n.length>0?`WHERE ${n.join(" AND ")}`:"",d=i.map((S,f)=>f),l=Math.max(0,Number(o)||0),u=Math.max(0,Number(s)||0),m=l+u;if(u===0)return[];let _=S=>this.db.prepare(`
      WITH scope AS MATERIALIZED (
        SELECT up.id, up.created_at_epoch, length(up.prompt_text) AS len,
          ${d.map(f=>`(up.prompt_text LIKE ? ESCAPE '\\') AS m${f}`).join(", ")}
        FROM user_prompts up
        JOIN sdk_sessions s ON up.session_db_id = s.id
        ${c}
      ),
      stats AS (
        SELECT COUNT(*) AS n, AVG(len) AS avg_len, ${d.map(f=>`SUM(m${f}) AS df${f}`).join(", ")}
        FROM scope
      )
      SELECT scope.id, scope.created_at_epoch, scope.len, stats.*,
        ${d.map(f=>`length(up.prompt_text) - length(replace(lower(up.prompt_text), lower(?), '')) AS c${f}`).join(", ")}
      FROM scope
      CROSS JOIN stats
      JOIN user_prompts up ON up.id = scope.id
      WHERE ${d.map(f=>`scope.m${f}`).join(` ${S} `)}
    `).iterate(...a,...r,...i),p=1.2,g=.75,T=i.map(S=>Array.from(S).length),N=(S,f)=>S.score!==f.score?S.score>f.score:S.createdAt!==f.createdAt?S.createdAt>f.createdAt:S.id>f.id,h=S=>{let f=[],R=1,I=null,O=C=>{for(;C>0;){let P=C-1>>1;if(!N(f[P],f[C]))break;[f[P],f[C]]=[f[C],f[P]],C=P}},F=C=>{let P=f.length;for(;;){let z=C*2+1,Q=z+1,q=C;if(z<P&&N(f[q],f[z])&&(q=z),Q<P&&N(f[q],f[Q])&&(q=Q),q===C)break;[f[C],f[q]]=[f[q],f[C]],C=q}};for(let C of _(S)){if(!I){let q=C.n;R=C.avg_len||1,I=d.map(U=>Math.log(1+(q-C[`df${U}`]+.5)/(C[`df${U}`]+.5)))}let P=p*(1-g+g*C.len/R),z=d.reduce((q,U)=>{let Y=C[`c${U}`]/T[U];return q+I[U]*Y*(p+1)/(Y+P)},0),Q={id:C.id,createdAt:C.created_at_epoch,score:z};f.length<m?(f.push(Q),O(f.length-1)):N(Q,f[0])&&(f[0]=Q,F(0))}return f.sort((C,P)=>P.score-C.score||P.createdAt-C.createdAt||P.id-C.id)},v=()=>{let S=h("AND");S.length===0&&i.length>=t.MIN_ANY_TERM_TOKENS&&(S=h("OR"));let f=S.slice(l,l+u);if(f.length===0)return[];let R=new Map(this.db.prepare(`
        SELECT
          up.*,
          s.project,
          s.memory_session_id,
          COALESCE(NULLIF(s.platform_source, ''), '${A}') as platform_source
        FROM user_prompts up
        JOIN sdk_sessions s ON up.session_db_id = s.id
        WHERE up.id IN (${f.map(()=>"?").join(", ")})
      `).all(...f.map(I=>I.id)).map(I=>[I.id,I]));return f.flatMap(I=>R.get(I.id)??[])};if(this.db.inTransaction)return v();this.db.exec("BEGIN");try{let S=v();return this.db.exec("COMMIT"),S}catch(S){throw this.db.inTransaction&&this.db.exec("ROLLBACK"),S}}close(){this.db.close()}}});var ra,sa=b(()=>{"use strict";ra=`CASE WHEN json_valid(o.concepts) THEN CASE
    WHEN json_type(o.concepts) = 'array' THEN o.concepts
    WHEN json_type(o.concepts) = 'text' THEN json_array(json_extract(o.concepts, '$'))
    ELSE json_array(o.concepts) END ELSE json_array(o.concepts) END`});var ed={};ua(ed,{SessionStore:()=>Mr,rollupObservationFileLists:()=>oa,splitTurnDiscoveryTokens:()=>Lr});module.exports=_a(ed);function oa(t){let e=[],n=[],r=new Set,s=new Set;for(let o of t){for(let i of o.files_read??[])!i||r.has(i)||(r.add(i),e.push(i));for(let i of o.files_modified??[])!i||s.has(i)||(s.add(i),n.push(i))}return{files_read:e,files_edited:n}}function Dr(t,e,n,r){t?.start!==void 0&&(n.push(`${e} >= ?`),r.push(fe(t.start,"start"))),t?.end!==void 0&&(n.push(`${e} <= ?`),r.push(fe(t.end,"end")))}function vr(t){let e=Number(t);return Number.isSafeInteger(e)&&e>0?e:void 0}function Cr(t){return typeof t.merged_into_project=="string"&&t.merged_into_project?[t.project,t.merged_into_project]:[t.project]}function Lr(t,e){return e<=0?[]:Array.from({length:e},(n,r)=>r===0?t:0)}var _n,Rt,pn,M,zl,Jl,Zl,Ql,Mr,td=b(()=>{Fn();je();_n=require("bun:sqlite"),Rt=require("crypto"),pn=En(require("path"),1);xo();te();k();rn();sr();$o();Zn();Wo();ii();ui();Jt();bi();Ce();ji();ye();Sr();Gi();Ji();br();ut();an();na();qe();sa();M=t=>typeof t=="object"&&t!==null?JSON.stringify(t):t??null;zl=200,Jl=1e3,Zl=56,Ql=57;Mr=class{db;syncOpsEnabled;statementCache=new Map;constructor(e=vt,n={}){if(this.syncOpsEnabled=n.syncOpsEnabled??!0,e instanceof _n.Database?this.db=e:(e!==":memory:"&&Ct(X),this.db=new _n.Database(e)),!n.allowSnapshotRecovery)try{ro(this.db)}catch(s){throw e instanceof _n.Database||this.db.close(),s}Ge(this.db,pe),Kt(this.db),Z(this.db)<pe&&this.snapshotBeforeBranchSchema(),oo(this.db,pe,qt),this.initializeSchema(),this.ensureWorkerPortColumn(),this.ensurePromptTrackingColumns(),this.removeSessionSummariesUniqueConstraint(),this.addObservationHierarchicalFields(),this.makeObservationsTextNullable(),this.createUserPromptsTable(),this.ensureDiscoveryTokensColumn(),this.createPendingMessagesTable(),this.renameSessionIdColumns(),this.addFailedAtEpochColumn(),this.addOnUpdateCascadeToForeignKeys(),this.addObservationContentHashColumn(),this.addSessionCustomTitleColumn(),this.addSessionPlatformSourceColumn(),this.addObservationModelColumns(),this.ensureMergedIntoProjectColumns(),this.addObservationSubagentColumns(),this.addObservationsUniqueContentHashIndex(),this.addObservationsMetadataColumn(),this.dropDeadPendingMessagesColumns(),this.ensurePendingMessagesToolUseIdColumn(),this.dropWorkerPidColumn(),this.ensureSDKSessionsPlatformContentIdentity(),this.ensureUserPromptsSessionDbId(),this.ensurePendingMessagesSessionToolUniqueIndex(),this.ensureSyncedAtColumns(),this.ensureSyncOriginColumns(),this.ensureSyncOutbox(),this.ensureSyncEntityLedger(),this.ensureSyncRevisionTextAffinity(),this.initializeSyncHubLaunchBaseline(),this.normalizeConceptTags(),this.ensureSDKSessionsObservedColumns(),this.ensureToolUsesTable(),this.ensureToolUseDisposition(),this.ensureTelegramWrapupsTable(),this.addDedupTables(),this.refreshUnicodeTitleNormKeys(),this.ensureReinforcementColumns(),this.ensureSessionCwdColumn(),this.dropWriteOnlyUserPromptsFtsAndScopeFtsUpdateTriggers(),this.ensureProjectNocaseIndexes(),this.ensureAdvisorCallsTable(),this.ensureSessionProjectKeySourceColumn(),this.requeuePromptsDeadLetteredForSize(),this.ensureWorkStateTable(),this.ensureHookSpoolConsumedTable(),this.ensureProjectRecencyIndexes(),this.ensureSessionCatalogRecencyIndex(),this.ensureMergedIntoProjectCoveringIndexes(),this.ensureNativePromptIdentity(),this.migrateBranchSchema(),this.migrateDeletedSessionsSchema(),this.db.transaction(()=>this.ensureCommittedToolUsesTable()).immediate(),this.migrateToolUsePlatformIdentity(),this.ensureObservationFileIndex(),this.ensurePrivatePromptTurnsTable()}ensurePrivatePromptTurnsTable(){this.db.transaction(()=>{this.db.run(`CREATE TABLE IF NOT EXISTS private_prompt_turns (
        session_db_id INTEGER NOT NULL,
        prompt_number INTEGER NOT NULL,
        created_at_epoch INTEGER NOT NULL,
        native_prompt_id TEXT,
        PRIMARY KEY (session_db_id, prompt_number)
      )`),this.db.query("PRAGMA table_info(private_prompt_turns)").all().some(n=>n.name==="native_prompt_id")||this.db.run("ALTER TABLE private_prompt_turns ADD COLUMN native_prompt_id TEXT"),this.db.run(`CREATE UNIQUE INDEX IF NOT EXISTS idx_private_prompt_turns_native_identity
        ON private_prompt_turns(session_db_id, native_prompt_id) WHERE native_prompt_id IS NOT NULL`),this.db.run(`CREATE TRIGGER IF NOT EXISTS forget_private_prompt_turns AFTER DELETE ON sdk_sessions
        BEGIN
          DELETE FROM private_prompt_turns WHERE session_db_id = OLD.id;
        END`),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(73,new Date().toISOString()),Z(this.db)<73&&this.db.run("PRAGMA user_version = 73")}).immediate()}ensureObservationFileIndex(){this.db.transaction(()=>{if(this.db.query("SELECT version FROM schema_versions WHERE version = 72").get()){Z(this.db)<72&&this.db.run("PRAGMA user_version = 72");return}this.db.run(`CREATE TABLE IF NOT EXISTS observation_files (
        path TEXT NOT NULL,
        observation_id INTEGER NOT NULL REFERENCES observations(id) ON DELETE CASCADE,
        PRIMARY KEY (path, observation_id)
      )`),this.db.run("CREATE INDEX IF NOT EXISTS idx_observation_files_observation ON observation_files(observation_id)");let e=n=>`SELECT o.id, je.value FROM observations o, json_each(o.${n}) je
         WHERE json_valid(o.${n}) AND json_type(o.${n}) = 'array' AND je.type = 'text'`;this.db.run(`INSERT OR IGNORE INTO observation_files(observation_id, path)
        ${e("files_read")} UNION ${e("files_modified")}`),this.db.prepare("INSERT INTO schema_versions (version, applied_at) VALUES (?, ?)").run(72,new Date().toISOString()),Z(this.db)<72&&this.db.run("PRAGMA user_version = 72")}).immediate()}indexObservationFiles(e,n,r){let s=new Set;for(let i of[...n,...r])typeof i=="string"&&i.length>0&&s.add(i);if(s.size===0)return;let o=this.cachedStatement("INSERT OR IGNORE INTO observation_files(path, observation_id) VALUES (?, ?)");for(let i of s)o.run(i,e)}ensureNativePromptIdentity(){this.db.transaction(()=>{let e=this.db.query("PRAGMA table_info(user_prompts)").all();for(let n of["native_prompt_id","native_prompt_hash"])e.some(r=>r.name===n)||this.db.run(`ALTER TABLE user_prompts ADD COLUMN ${n} TEXT`);this.db.run(`CREATE UNIQUE INDEX IF NOT EXISTS idx_user_prompts_native_identity
        ON user_prompts(session_db_id, native_prompt_id) WHERE native_prompt_id IS NOT NULL`),this.db.run(`CREATE INDEX IF NOT EXISTS idx_user_prompts_legacy_window
        ON user_prompts(session_db_id, created_at_epoch) WHERE native_prompt_id IS NULL`)}).immediate()}refreshUnicodeTitleNormKeys(){this.db.transaction(()=>{if(this.db.query("SELECT version FROM schema_versions WHERE version = 65").get())return;let e=this.db.prepare(`SELECT o.id, o.project, o.title, o.agent_id, o.agent_type,
        s.platform_source FROM observations o LEFT JOIN sdk_sessions s
        ON s.memory_session_id = o.memory_session_id ORDER BY o.id`),n=this.db.prepare("UPDATE observations SET title_norm_key = ? WHERE id = ?");try{for(let r of Ye(e)){let s=r;n.run(St(s.project,s.platform_source,s.title,Ve(s.agent_id,s.agent_type)),s.id)}this.db.prepare("INSERT INTO schema_versions (version, applied_at) VALUES (?, ?)").run(65,new Date().toISOString())}finally{e.finalize(),n.finalize()}}).immediate()}getIndexColumns(e){return this.db.query(`PRAGMA index_info(${JSON.stringify(e)})`).all().map(n=>n.name)}hasUniqueIndexOnColumns(e,n){return this.db.query(`PRAGMA index_list(${e})`).all().some(s=>{if(s.unique!==1)return!1;let o=this.getIndexColumns(s.name);return o.length===n.length&&o.every((i,a)=>i===n[a])})}resolvePromptSessionDbId(e,n,r){if(n!==void 0)return n;let s=r?L(r):void 0;return s?this.db.prepare(`
        SELECT id
        FROM sdk_sessions
        WHERE COALESCE(NULLIF(platform_source, ''), ?) = ?
          AND content_session_id = ?
        LIMIT 1
      `).get(A,s,e)?.id??null:this.db.prepare(`
      SELECT id
      FROM sdk_sessions
      WHERE content_session_id = ?
      ORDER BY CASE COALESCE(NULLIF(platform_source, ''), '${A}')
        WHEN '${A}' THEN 0
        ELSE 1
      END, id
      LIMIT 1
    `).get(e)?.id??null}addDedupTables(){let e=this.db.query("PRAGMA table_info(observations)").all();e.some(n=>n.name==="occurrence_count")||this.db.run("ALTER TABLE observations ADD COLUMN occurrence_count INTEGER NOT NULL DEFAULT 1"),e.some(n=>n.name==="title_norm_key")||this.db.run("ALTER TABLE observations ADD COLUMN title_norm_key TEXT"),this.db.run("CREATE INDEX IF NOT EXISTS idx_observations_title_norm ON observations(project, title_norm_key)"),this.db.run(`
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
    `),this.db.run("CREATE INDEX IF NOT EXISTS idx_token_df_project ON token_df(project)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_dedup_candidates_project ON observation_dedup_candidates(project, status)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_dedup_candidates_obs ON observation_dedup_candidates(observation_id)"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(Zl,new Date().toISOString())}dropWorkerPidColumn(){let e=this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(32),r=this.db.query("PRAGMA table_info(pending_messages)").all().some(s=>s.name==="worker_pid");if(!(e&&!r)){if(r)try{this.db.run("DROP INDEX IF EXISTS idx_pending_messages_worker_pid"),this.db.run("ALTER TABLE pending_messages DROP COLUMN worker_pid"),E.debug("DB","Dropped worker_pid column and its index from pending_messages")}catch(s){E.warn("DB","Failed to drop worker_pid column from pending_messages",{},s instanceof Error?s:new Error(String(s)));return}e||this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(32,new Date().toISOString())}}ensureSDKSessionsPlatformContentIdentity(){let e=this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(33),n=this.hasUniqueIndexOnColumns("sdk_sessions",["content_session_id"]),r=this.hasUniqueIndexOnColumns("sdk_sessions",["platform_source","content_session_id"]),o=this.db.query("PRAGMA table_info(sdk_sessions)").all().some(i=>i.name==="platform_source");if(!(e&&!n&&r&&o)){if(o||this.db.run(`ALTER TABLE sdk_sessions ADD COLUMN platform_source TEXT NOT NULL DEFAULT '${A}'`),this.db.run(`
      UPDATE sdk_sessions
      SET platform_source = '${A}'
      WHERE platform_source IS NULL OR platform_source = ''
    `),n){this.db.run("PRAGMA foreign_keys = OFF"),this.db.run("BEGIN TRANSACTION");try{this.rebuildSdkSessionsWithCompositeIdentity(e),this.db.run("COMMIT")}catch(i){this.db.run("ROLLBACK");let a=i instanceof Error?i:new Error(String(i));throw E.error("DB","Failed to rebuild sdk_sessions with composite identity, rolled back",{},a),i}finally{this.db.run("PRAGMA foreign_keys = ON")}return}this.db.run("CREATE UNIQUE INDEX IF NOT EXISTS ux_sdk_sessions_platform_content ON sdk_sessions(platform_source, content_session_id)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_sdk_sessions_platform_source ON sdk_sessions(platform_source)"),e||this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(33,new Date().toISOString())}}rebuildSdkSessionsWithCompositeIdentity(e){this.db.run("DROP TABLE IF EXISTS sdk_sessions_new"),this.db.run(`
      CREATE TABLE sdk_sessions_new (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        content_session_id TEXT NOT NULL,
        memory_session_id TEXT UNIQUE,
        project TEXT NOT NULL,
        platform_source TEXT NOT NULL DEFAULT '${A}',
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
        COALESCE(NULLIF(platform_source, ''), '${A}'),
        user_prompt, started_at, started_at_epoch, completed_at, completed_at_epoch,
        status, worker_port, prompt_counter, custom_title
      FROM sdk_sessions
    `),this.db.run("DROP TABLE sdk_sessions"),this.db.run("ALTER TABLE sdk_sessions_new RENAME TO sdk_sessions"),this.db.run("CREATE INDEX IF NOT EXISTS idx_sdk_sessions_claude_id ON sdk_sessions(content_session_id)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_sdk_sessions_sdk_id ON sdk_sessions(memory_session_id)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_sdk_sessions_project ON sdk_sessions(project)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_sdk_sessions_status ON sdk_sessions(status)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_sdk_sessions_started ON sdk_sessions(started_at_epoch DESC)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_sdk_sessions_platform_source ON sdk_sessions(platform_source)"),this.db.run("CREATE UNIQUE INDEX IF NOT EXISTS ux_sdk_sessions_platform_content ON sdk_sessions(platform_source, content_session_id)"),e||this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(33,new Date().toISOString())}ensureUserPromptsSessionDbId(){let e=this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(34);if(this.db.query("SELECT name FROM sqlite_master WHERE type='table' AND name='user_prompts'").all().length===0){this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(34,new Date().toISOString());return}let s=this.db.query("PRAGMA table_info(user_prompts)").all().some(c=>c.name==="session_db_id"),i=this.db.query("PRAGMA foreign_key_list(user_prompts)").all().some(c=>c.table==="sdk_sessions"&&c.from==="content_session_id");if(e&&s&&!i)return;let a=s?`COALESCE(up.session_db_id, (
          SELECT s.id FROM sdk_sessions s
          WHERE s.content_session_id = up.content_session_id
          ORDER BY CASE COALESCE(NULLIF(s.platform_source, ''), '${A}')
            WHEN '${A}' THEN 0
            ELSE 1
          END, s.id
          LIMIT 1
        ))`:`(
          SELECT s.id FROM sdk_sessions s
          WHERE s.content_session_id = up.content_session_id
          ORDER BY CASE COALESCE(NULLIF(s.platform_source, ''), '${A}')
            WHEN '${A}' THEN 0
            ELSE 1
          END, s.id
          LIMIT 1
        )`;this.db.run("PRAGMA foreign_keys = OFF"),this.db.run("BEGIN TRANSACTION");try{this.rebuildUserPromptsWithSessionDbId(e,a),this.db.run("COMMIT")}catch(c){this.db.run("ROLLBACK");let d=c instanceof Error?c:new Error(String(c));throw E.error("DB","Failed to rebuild user_prompts with session_db_id, rolled back",{},d),c}finally{this.db.run("PRAGMA foreign_keys = ON")}}rebuildUserPromptsWithSessionDbId(e,n){this.db.run("DROP TRIGGER IF EXISTS user_prompts_ai"),this.db.run("DROP TRIGGER IF EXISTS user_prompts_ad"),this.db.run("DROP TRIGGER IF EXISTS user_prompts_au"),this.db.run("DROP TABLE IF EXISTS user_prompts_new"),this.db.run(`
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
        ${n},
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
    `),e||this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(35,new Date().toISOString())}ensureSyncedAtColumns(){for(let e of["observations","session_summaries","user_prompts"])this.db.query(`PRAGMA table_info(${e})`).all().some(s=>s.name==="synced_at")||(this.db.run(`ALTER TABLE ${e} ADD COLUMN synced_at INTEGER`),E.debug("DB",`Added synced_at column to ${e} table`)),this.db.run(`CREATE INDEX IF NOT EXISTS idx_${e}_unsynced ON ${e}(id) WHERE synced_at IS NULL`);this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(39,new Date().toISOString())}ensureSyncOriginColumns(){for(let e of["observations","session_summaries","user_prompts"]){let n=this.db.query(`PRAGMA table_info(${e})`).all(),r=new Set(n.map(s=>s.name));r.has("origin_device_id")||(this.db.run(`ALTER TABLE ${e} ADD COLUMN origin_device_id TEXT`),E.debug("DB",`Added origin_device_id column to ${e} table`)),r.has("origin_local_id")||(this.db.run(`ALTER TABLE ${e} ADD COLUMN origin_local_id TEXT`),E.debug("DB",`Added origin_local_id column to ${e} table`)),r.has("sync_rev")||(this.db.run(`ALTER TABLE ${e} ADD COLUMN sync_rev TEXT NOT NULL DEFAULT '1'`),E.debug("DB",`Added sync_rev column to ${e} table`)),this.db.run(`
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
    `);let e=new Set(this.db.query("PRAGMA table_info(sync_outbox)").all().map(n=>n.name));e.has("canonical_body")||this.db.run("ALTER TABLE sync_outbox ADD COLUMN canonical_body TEXT"),e.has("operation_sha256")||this.db.run("ALTER TABLE sync_outbox ADD COLUMN operation_sha256 TEXT"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(42,new Date().toISOString())}ensureSyncRevisionTextAffinity(){let e=[{table:"observations",column:"sync_rev",temporary:"sync_rev_text_v46"},{table:"session_summaries",column:"sync_rev",temporary:"sync_rev_text_v46"},{table:"user_prompts",column:"sync_rev",temporary:"sync_rev_text_v46"},{table:"sync_outbox",column:"rev",temporary:"rev_text_v46"}],n=(i,a)=>this.db.query(`PRAGMA table_info(${i})`).all().find(c=>c.name===a),r=i=>i?.type.trim().toUpperCase()==="TEXT";if(this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(46)&&e.every(i=>r(n(i.table,i.column))))return;this.db.transaction(()=>{for(let i of e){let a=this.db.query(`PRAGMA table_info(${i.table})`).all(),c=a.find(l=>l.name===i.column);if(!c)throw new Error(`schema v46: missing ${i.table}.${i.column}`);for(let l of Ye(this.db.query(`
          SELECT CAST(id AS TEXT) AS row_id,
                 typeof(${i.column}) AS storage_type,
                 CAST(${i.column} AS TEXT) AS revision
          FROM ${i.table}
        `))){let u=l;if(u.storage_type==="real")throw new Error(`schema v46: ${i.table}.${i.column} row ${u.row_id} is REAL and unrecoverably rounded`);if(u.storage_type!=="integer"&&u.storage_type!=="text")throw new Error(`schema v46: ${i.table}.${i.column} row ${u.row_id} has unsupported ${u.storage_type} storage`);try{Le(u.revision,{positive:!0})}catch{throw new Error(`schema v46: ${i.table}.${i.column} row ${u.row_id} is not a positive canonical uint64 revision`)}}if(r(c))continue;if(a.some(l=>l.name===i.temporary))throw new Error(`schema v46: unexpected temporary column ${i.table}.${i.temporary}`);this.db.run(`ALTER TABLE ${i.table} ADD COLUMN ${i.temporary} TEXT NOT NULL DEFAULT '1'`),this.db.run(`UPDATE ${i.table} SET ${i.temporary} = CAST(${i.column} AS TEXT)`);let d=this.db.prepare(`
          SELECT CAST(id AS TEXT) AS row_id
          FROM ${i.table}
          WHERE ${i.temporary} <> CAST(${i.column} AS TEXT)
          LIMIT 1
        `).get();if(d)throw new Error(`schema v46: failed to copy ${i.table}.${i.column} row ${d.row_id} exactly`);this.db.run(`ALTER TABLE ${i.table} DROP COLUMN ${i.column}`),this.db.run(`ALTER TABLE ${i.table} RENAME COLUMN ${i.temporary} TO ${i.column}`)}this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(46,new Date().toISOString())})()}ensureSyncEntityLedger(){this.db.run(`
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
    `),this.db.run("CREATE INDEX IF NOT EXISTS idx_sync_content_outbox_kind_pending ON sync_content_outbox(kind, deleted DESC, id)"),new Set(this.db.query("PRAGMA table_info(sync_content_outbox)").all().map(n=>n.name)).has("deleted")||(this.db.run("ALTER TABLE sync_content_outbox ADD COLUMN deleted INTEGER NOT NULL DEFAULT 0"),this.db.run(`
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
    `),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(44,new Date().toISOString()),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(45,new Date().toISOString())}initializeSyncHubLaunchBaseline(){let e=[{table:"observations",kind:"observation"},{table:"session_summaries",kind:"summary"},{table:"user_prompts",kind:"prompt"}],n=this.db.prepare(`
      SELECT 1 AS present FROM sqlite_master
      WHERE type = 'table' AND name = 'sync_launch_exclusions'
    `).get()!=null;this.db.run(`
      CREATE TABLE IF NOT EXISTS sync_launch_exclusions (
        kind TEXT NOT NULL CHECK (kind IN ('observation', 'summary', 'prompt')),
        origin_local_id TEXT NOT NULL,
        through_rev TEXT NOT NULL,
        PRIMARY KEY (kind, origin_local_id)
      )
    `);let r=this.db.prepare("SELECT version, applied_at FROM schema_versions WHERE version = ?").get(47);if(!r){let a=Date.now();this.db.transaction(()=>{this.db.run("DELETE FROM sync_launch_exclusions");for(let{table:l,kind:u}of e)this.db.prepare(`
            INSERT INTO sync_launch_exclusions (kind, origin_local_id, through_rev)
            SELECT ?, CAST(id AS TEXT), CAST(sync_rev AS TEXT)
            FROM ${l}
            WHERE origin_device_id IS NULL
          `).run(u),this.db.prepare(`
            UPDATE ${l} SET synced_at = ?
            WHERE synced_at IS NULL AND origin_device_id IS NULL
          `).run(a);this.db.run("DELETE FROM sync_outbox"),this.db.run("DELETE FROM sync_content_outbox"),this.db.run("DELETE FROM sync_dead_letter"),this.db.run("DELETE FROM sync_state");let d=new Date(a).toISOString();this.db.prepare("INSERT INTO schema_versions (version, applied_at) VALUES (?, ?)").run(47,d),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(48,d)})();return}if(this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(48)&&n)return;let o=Date.parse(r.applied_at);if(!Number.isSafeInteger(o)||o<0)throw new Error(`schema v48: invalid v47 applied_at ${r.applied_at}`);this.db.transaction(()=>{for(let{table:a,kind:c}of e)this.db.prepare(`
          INSERT OR IGNORE INTO sync_launch_exclusions (kind, origin_local_id, through_rev)
          SELECT ?, CAST(id AS TEXT), CAST(sync_rev AS TEXT)
          FROM ${a}
          WHERE origin_device_id IS NULL
            AND synced_at > 0
            AND synced_at <= ?
        `).run(c,o);this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(48,new Date().toISOString())})()}normalizeConceptTags(){if(this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(49))return;let n=0;this.db.transaction(()=>{let s=this.db.prepare(`
        SELECT CAST(id AS TEXT) AS id, origin_device_id, CAST(sync_rev AS TEXT) AS sync_rev
        FROM observations
        WHERE concepts LIKE '%:%' AND json_valid(concepts)
      `).all();n=s.length,this.db.run(`
        UPDATE observations
        SET concepts = (
          SELECT json_group_array(
            CASE WHEN instr(value, ':') > 0
                 THEN trim(substr(value, 1, instr(value, ':') - 1))
                 ELSE value END)
          FROM json_each(observations.concepts))
        WHERE concepts LIKE '%:%' AND json_valid(concepts)
      `);for(let o of s){if(o.origin_device_id!==null)continue;let i=pt(o.sync_rev);this.db.prepare(`
          UPDATE observations SET sync_rev = ?, synced_at = NULL
          WHERE id = ? AND origin_device_id IS NULL
        `).run(i,o.id)}this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(49,new Date().toISOString())})(),E.debug("DB",`Normalized prefixed concept tags in ${n} observations (v49)`)}dropDeadPendingMessagesColumns(){let e=this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(31),n=this.db.query("PRAGMA table_info(pending_messages)").all(),r=new Set(n.map(i=>i.name)),o=["retry_count","failed_at_epoch","completed_at_epoch"].filter(i=>r.has(i));if(!(e&&o.length===0)){if(o.length>0){this.db.run("BEGIN TRANSACTION");try{this.db.run("DELETE FROM pending_messages WHERE status NOT IN ('pending', 'processing')");for(let i of o)this.db.run(`ALTER TABLE pending_messages DROP COLUMN ${i}`),E.debug("DB",`Dropped dead column ${i} from pending_messages`);e||this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(31,new Date().toISOString()),this.db.run("COMMIT")}catch(i){this.db.run("ROLLBACK"),E.warn("DB","Failed to drop dead columns from pending_messages",{},i instanceof Error?i:new Error(String(i)));return}return}e||this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(31,new Date().toISOString())}}initializeSchema(){this.db.run(`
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
    `),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(4,new Date().toISOString())}ensureWorkerPortColumn(){this.db.query("PRAGMA table_info(sdk_sessions)").all().some(r=>r.name==="worker_port")||(this.db.run("ALTER TABLE sdk_sessions ADD COLUMN worker_port INTEGER"),E.debug("DB","Added worker_port column to sdk_sessions table")),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(5,new Date().toISOString())}ensurePromptTrackingColumns(){this.db.query("PRAGMA table_info(sdk_sessions)").all().some(a=>a.name==="prompt_counter")||(this.db.run("ALTER TABLE sdk_sessions ADD COLUMN prompt_counter INTEGER DEFAULT 0"),E.debug("DB","Added prompt_counter column to sdk_sessions table")),this.db.query("PRAGMA table_info(observations)").all().some(a=>a.name==="prompt_number")||(this.db.run("ALTER TABLE observations ADD COLUMN prompt_number INTEGER"),E.debug("DB","Added prompt_number column to observations table")),this.db.query("PRAGMA table_info(session_summaries)").all().some(a=>a.name==="prompt_number")||(this.db.run("ALTER TABLE session_summaries ADD COLUMN prompt_number INTEGER"),E.debug("DB","Added prompt_number column to session_summaries table")),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(6,new Date().toISOString())}repairOrphanedSessionParents(e){let n=this.db.prepare(`
      SELECT COUNT(DISTINCT c.memory_session_id) AS n
      FROM ${e} c
      WHERE c.memory_session_id IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM sdk_sessions s WHERE s.memory_session_id = c.memory_session_id)
    `).get().n;n!==0&&(this.db.run(`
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
    `),E.warn("DB",`Created ${n} stub sdk_sessions parent(s) for orphaned ${e} rows before rebuild (#3378)`))}hasMemorySessionIdOnUpdateCascade(e){return this.db.query(`PRAGMA foreign_key_list(${e})`).all().some(r=>r.table==="sdk_sessions"&&r.from==="memory_session_id"&&r.on_update==="CASCADE")}carryLiveColumnsOntoNewTable(e,n,r){let s=this.db.query(`PRAGMA table_info(${e})`).all(),o=s.filter(i=>!r.includes(i.name));for(let i of o){let a=i.type?` ${i.type}`:"",c=i.dflt_value===null||i.dflt_value===void 0?"":` DEFAULT ${i.dflt_value}`;this.db.run(`ALTER TABLE ${n} ADD COLUMN "${i.name}"${a}${c}`),E.debug("DB",`Carried ${i.name} over the ${e} rebuild (#3849)`)}return s.map(i=>i.name)}removeSessionSummariesUniqueConstraint(){if(!this.db.query("PRAGMA index_list(session_summaries)").all().some(a=>a.unique===1&&a.origin==="u")){this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(7,new Date().toISOString());return}E.debug("DB","Removing UNIQUE constraint from session_summaries.memory_session_id"),this.db.run("BEGIN TRANSACTION"),this.repairOrphanedSessionParents("session_summaries");let r=["id","memory_session_id","project","request","investigated","learned","completed","next_steps","files_read","files_edited","notes","prompt_number","created_at","created_at_epoch"],o=this.db.query("PRAGMA table_info(session_summaries)").all().filter(a=>!r.includes(a.name));this.db.run("DROP TABLE IF EXISTS session_summaries_new"),this.db.run(`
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
    `);for(let a of o){let c=a.type?` ${a.type}`:"",d=a.dflt_value===null||a.dflt_value===void 0?"":` DEFAULT ${a.dflt_value}`;this.db.run(`ALTER TABLE session_summaries_new ADD COLUMN "${a.name}"${c}${d}`),E.debug("DB",`Carried ${a.name} over the session_summaries UNIQUE-constraint rebuild (#3890)`)}let i=[...r,...o.map(a=>a.name)].map(a=>`"${a}"`).join(", ");this.db.run(`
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
    `),this.recreateFtsTriggersIfIndexed("observations"),this.db.run("COMMIT"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(9,new Date().toISOString()),E.debug("DB","Successfully made observations.text nullable")}recreateFtsTriggersIfIndexed(e){let n=`${e}_fts`;this.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name = ?").all(n).length>0&&(this.db.run(`INSERT INTO ${n}(${n}) VALUES('rebuild')`),this.db.run(e==="observations"?bt:Nt))}createUserPromptsTable(){if(this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(10))return;if(this.db.query("PRAGMA table_info(user_prompts)").all().length>0){this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(10,new Date().toISOString());return}E.debug("DB","Creating user_prompts table"),this.db.run("BEGIN TRANSACTION"),this.db.run(`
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
    `),this.db.run("CREATE INDEX IF NOT EXISTS idx_pending_messages_session ON pending_messages(session_db_id)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_pending_messages_status ON pending_messages(status)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_pending_messages_claude_session ON pending_messages(content_session_id)"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(16,new Date().toISOString()),E.debug("DB","pending_messages table created successfully")}renameSessionIdColumns(){if(this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(17))return;E.debug("DB","Checking session ID columns for semantic clarity rename");let n=0,r=(s,o,i)=>{let a=this.db.query(`PRAGMA table_info(${s})`).all(),c=a.some(l=>l.name===o);return a.some(l=>l.name===i)?!1:c?(this.db.run(`ALTER TABLE ${s} RENAME COLUMN ${o} TO ${i}`),E.debug("DB",`Renamed ${s}.${o} to ${i}`),!0):(E.warn("DB",`Column ${o} not found in ${s}, skipping rename`),!1)};r("sdk_sessions","claude_session_id","content_session_id")&&n++,r("sdk_sessions","sdk_session_id","memory_session_id")&&n++,r("pending_messages","claude_session_id","content_session_id")&&n++,r("observations","sdk_session_id","memory_session_id")&&n++,r("session_summaries","sdk_session_id","memory_session_id")&&n++,r("user_prompts","claude_session_id","content_session_id")&&n++,this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(17,new Date().toISOString()),n>0?E.debug("DB",`Successfully renamed ${n} session ID columns`):E.debug("DB","No session ID column renames needed (already up to date)")}addFailedAtEpochColumn(){if(this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(20))return;this.db.query("PRAGMA table_info(pending_messages)").all().some(s=>s.name==="failed_at_epoch")||(this.db.run("ALTER TABLE pending_messages ADD COLUMN failed_at_epoch INTEGER"),E.debug("DB","Added failed_at_epoch column to pending_messages table")),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(20,new Date().toISOString())}addOnUpdateCascadeToForeignKeys(){let e=!this.hasMemorySessionIdOnUpdateCascade("observations"),n=!this.hasMemorySessionIdOnUpdateCascade("session_summaries");if(!e&&!n){this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(21,new Date().toISOString());return}E.debug("DB","Adding ON UPDATE CASCADE to FK constraints on observations and session_summaries"),this.db.run("PRAGMA foreign_keys = OFF"),this.db.run("BEGIN TRANSACTION");let r=["id","memory_session_id","project","text","type","title","subtitle","facts","narrative","concepts","files_read","files_modified","prompt_number","discovery_tokens","created_at","created_at_epoch"],s=`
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
    `;try{e&&(this.db.run("DROP TRIGGER IF EXISTS observations_ai"),this.db.run("DROP TRIGGER IF EXISTS observations_ad"),this.db.run("DROP TRIGGER IF EXISTS observations_au"),this.db.run("DROP TABLE IF EXISTS observations_new"),this.recreateObservationsWithCascade(s,r,o)),n&&(this.db.run("DROP TRIGGER IF EXISTS session_summaries_ai"),this.db.run("DROP TRIGGER IF EXISTS session_summaries_ad"),this.db.run("DROP TRIGGER IF EXISTS session_summaries_au"),this.db.run("DROP TABLE IF EXISTS session_summaries_new"),this.recreateSessionSummariesWithCascade(a,i,c)),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(21,new Date().toISOString()),this.db.run("COMMIT"),this.db.run("PRAGMA foreign_keys = ON"),E.debug("DB","Successfully added ON UPDATE CASCADE to FK constraints")}catch(d){throw this.db.run("ROLLBACK"),this.db.run("PRAGMA foreign_keys = ON"),d instanceof Error?d:new Error(String(d))}}recreateObservationsWithCascade(e,n,r){this.db.run(e);let o=this.carryLiveColumnsOntoNewTable("observations","observations_new",n).map(i=>`"${i}"`).join(", ");this.db.run(`INSERT INTO observations_new (${o}) SELECT ${o} FROM observations`),this.db.run("DROP TABLE observations"),this.db.run("ALTER TABLE observations_new RENAME TO observations"),this.db.run(r),this.recreateFtsTriggersIfIndexed("observations")}recreateSessionSummariesWithCascade(e,n,r){this.db.run(e);let o=this.carryLiveColumnsOntoNewTable("session_summaries","session_summaries_new",n).map(i=>`"${i}"`).join(", ");this.db.run(`INSERT INTO session_summaries_new (${o}) SELECT ${o} FROM session_summaries`),this.db.run("DROP TABLE session_summaries"),this.db.run("ALTER TABLE session_summaries_new RENAME TO session_summaries"),this.db.run(r),this.recreateFtsTriggersIfIndexed("session_summaries")}addObservationContentHashColumn(){if(this.db.query("PRAGMA table_info(observations)").all().some(r=>r.name==="content_hash")){this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(22,new Date().toISOString());return}this.db.run("ALTER TABLE observations ADD COLUMN content_hash TEXT"),this.db.run("UPDATE observations SET content_hash = substr(hex(randomblob(8)), 1, 16) WHERE content_hash IS NULL"),this.db.run("CREATE INDEX IF NOT EXISTS idx_observations_content_hash ON observations(content_hash, created_at_epoch)"),E.debug("DB","Added content_hash column to observations table with backfill and index"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(22,new Date().toISOString())}addSessionCustomTitleColumn(){let e=this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(23),r=this.db.query("PRAGMA table_info(sdk_sessions)").all().some(s=>s.name==="custom_title");e&&r||(r||(this.db.run("ALTER TABLE sdk_sessions ADD COLUMN custom_title TEXT"),E.debug("DB","Added custom_title column to sdk_sessions table")),e||this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(23,new Date().toISOString()))}addSessionPlatformSourceColumn(){let n=this.db.query("PRAGMA table_info(sdk_sessions)").all().some(i=>i.name==="platform_source"),s=this.db.query("PRAGMA index_list(sdk_sessions)").all().some(i=>i.name==="idx_sdk_sessions_platform_source");this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(24)&&n&&s||(n||(this.db.run(`ALTER TABLE sdk_sessions ADD COLUMN platform_source TEXT NOT NULL DEFAULT '${A}'`),E.debug("DB","Added platform_source column to sdk_sessions table")),this.db.run(`
      UPDATE sdk_sessions
      SET platform_source = '${A}'
      WHERE platform_source IS NULL OR platform_source = ''
    `),s||this.db.run("CREATE INDEX IF NOT EXISTS idx_sdk_sessions_platform_source ON sdk_sessions(platform_source)"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(24,new Date().toISOString()))}addObservationModelColumns(){let e=this.db.query("PRAGMA table_info(observations)").all(),n=e.some(s=>s.name==="generated_by_model"),r=e.some(s=>s.name==="relevance_count");n&&r||(n||this.db.run("ALTER TABLE observations ADD COLUMN generated_by_model TEXT"),r||this.db.run("ALTER TABLE observations ADD COLUMN relevance_count INTEGER DEFAULT 0"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(26,new Date().toISOString()))}ensureSDKSessionsObservedColumns(){let e=this.db.query("PRAGMA table_info(sdk_sessions)").all(),n=e.some(s=>s.name==="observed_model"),r=e.some(s=>s.name==="observed_billing");n&&r||(n||this.db.run("ALTER TABLE sdk_sessions ADD COLUMN observed_model TEXT"),r||this.db.run("ALTER TABLE sdk_sessions ADD COLUMN observed_billing TEXT"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(50,new Date().toISOString()))}migrateToolUsePlatformIdentity(){this.db.transaction(()=>{dr(this.db),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(71,new Date().toISOString()),Z(this.db)<71&&this.db.run("PRAGMA user_version = 71")}).immediate()}ensureToolUsesTable(){dr(this.db),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(51,new Date().toISOString())}ensureToolUseDisposition(){Yo(this.db),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(66,new Date().toISOString())}ensureWorkStateTable(){ci(this.db),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(61,new Date().toISOString())}migrateBranchSchema(){this.db.transaction(()=>{Si(this.db),Ti(this.db);let e=this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)");try{let n=new Date().toISOString();e.run(67,n),e.run(68,n)}finally{e.finalize()}Z(this.db)<68&&this.db.run("PRAGMA user_version = 68")}).immediate()}migrateDeletedSessionsSchema(){this.db.transaction(()=>{lo(this.db),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(69,new Date().toISOString()),Z(this.db)<69&&this.db.run("PRAGMA user_version = 69")}).immediate()}snapshotBeforeBranchSchema(){try{if(!this.db.query("SELECT 1 AS present FROM sqlite_master WHERE type = 'table' AND name = 'observations'").get())return;let r=this.db.query("PRAGMA database_list").all().find(s=>s.name==="main")?.file;if(!r||pn.default.basename(r)!==Fe)return;new tn({dataDir:pn.default.dirname(pn.default.resolve(r)),enabled:!0}).takeSnapshot()}catch(e){E.warn("DB","Could not snapshot memory before the branch schema migration; continuing",{},e instanceof Error?e:new Error(String(e)))}}ensureProjectRecencyIndexes(){this.db.run("CREATE INDEX IF NOT EXISTS idx_observations_project_nocase_recent ON observations(project COLLATE NOCASE, created_at_epoch DESC)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_observations_merged_into_nocase_recent ON observations(merged_into_project COLLATE NOCASE, created_at_epoch DESC)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_summaries_project_nocase_recent ON session_summaries(project COLLATE NOCASE, created_at_epoch DESC)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_summaries_merged_into_nocase_recent ON session_summaries(merged_into_project COLLATE NOCASE, created_at_epoch DESC)"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(63,new Date().toISOString())}ensureSessionCatalogRecencyIndex(){this.db.run(`CREATE INDEX IF NOT EXISTS idx_sdk_sessions_project_nocase_recent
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
    `),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(70,new Date().toISOString()),Z(this.db)<70&&this.db.run("PRAGMA user_version = 70")}hasCommittedToolUse(e,n,r){return!n||!r?!1:this.db.prepare(`SELECT 1 FROM committed_observation_tool_uses
      WHERE platform_source = ? AND content_session_id = ? AND tool_use_id = ?`).get(L(e),n,r)!=null}markCommittedToolUses(e){if(!e.contentSessionId)throw new Error("Committed tool uses require a content session");let n=this.cachedStatement(`
      INSERT OR IGNORE INTO committed_observation_tool_uses
      (platform_source, content_session_id, tool_use_id, committed_at_epoch_ms)
      VALUES (?, ?, ?, ?)
    `),r=L(e.platformSource),s=Date.now();this.db.transaction(()=>{for(let o of new Set(e.toolUseIds))o&&n.run(r,e.contentSessionId,o,s)})()}isHookSpoolEntryConsumed(e){return this.db.prepare("SELECT 1 FROM hook_spool_consumed WHERE entry_key = ?").get(e)!=null}markHookSpoolEntryConsumed(e,n){this.db.prepare("INSERT INTO hook_spool_consumed (entry_key, consumed_at_epoch_ms) VALUES (?, ?) ON CONFLICT(entry_key) DO UPDATE SET consumed_at_epoch_ms = excluded.consumed_at_epoch_ms").run(e,n)}clearHookSpoolEntryConsumed(e){this.db.prepare("DELETE FROM hook_spool_consumed WHERE entry_key = ?").run(e)}pruneHookSpoolConsumedMarkersBefore(e){this.db.prepare("DELETE FROM hook_spool_consumed WHERE consumed_at_epoch_ms < ?").run(e)}ensureTelegramWrapupsTable(){this.db.run(`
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
    `),this.db.run("CREATE INDEX IF NOT EXISTS idx_telegram_wrapups_platform_content ON telegram_wrapups(platform_source, content_session_id)"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(52,new Date().toISOString())}ensureReinforcementColumns(){let e=this.db.query("PRAGMA table_info(observations)").all();e.some(n=>n.name==="reinforcement_dates")||this.db.run("ALTER TABLE observations ADD COLUMN reinforcement_dates TEXT"),e.some(n=>n.name==="last_reinforced")||this.db.run("ALTER TABLE observations ADD COLUMN last_reinforced TEXT"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(Ql,new Date().toISOString())}dropWriteOnlyUserPromptsFtsAndScopeFtsUpdateTriggers(){let e=this.db.prepare(`
      SELECT name FROM sqlite_master
      WHERE type = 'trigger'
        AND name IN ('observations_au', 'session_summaries_au')
        AND sql NOT LIKE '%UPDATE OF%'
    `).all().map(r=>r.name),n=this.db.prepare(`
      SELECT name FROM sqlite_master
      WHERE name IN ('user_prompts_fts', 'user_prompts_ai', 'user_prompts_ad', 'user_prompts_au')
    `).all();if(e.length>0||n.length>0){this.db.run("BEGIN TRANSACTION");try{e.includes("observations_au")&&(this.db.run("DROP TRIGGER observations_au"),this.db.run(bt)),e.includes("session_summaries_au")&&(this.db.run("DROP TRIGGER session_summaries_au"),this.db.run(Nt)),this.db.run("DROP TRIGGER IF EXISTS user_prompts_ai"),this.db.run("DROP TRIGGER IF EXISTS user_prompts_ad"),this.db.run("DROP TRIGGER IF EXISTS user_prompts_au"),this.db.run("DROP TABLE IF EXISTS user_prompts_fts"),this.db.run("COMMIT")}catch(r){throw this.db.run("ROLLBACK"),E.error("DB","Failed to scope FTS update triggers / drop user_prompts_fts, rolled back",{},r instanceof Error?r:new Error(String(r))),r}E.info("DB","Scoped FTS update triggers to indexed columns and dropped the write-only user_prompts_fts",{rescopedTriggers:e,droppedUserPromptsFts:n.length>0})}this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(54,new Date().toISOString())}ensureMergedIntoProjectColumns(){this.db.query("PRAGMA table_info(observations)").all().some(r=>r.name==="merged_into_project")||this.db.run("ALTER TABLE observations ADD COLUMN merged_into_project TEXT"),this.db.run("CREATE INDEX IF NOT EXISTS idx_observations_merged_into ON observations(merged_into_project)"),this.db.query("PRAGMA table_info(session_summaries)").all().some(r=>r.name==="merged_into_project")||this.db.run("ALTER TABLE session_summaries ADD COLUMN merged_into_project TEXT"),this.db.run("CREATE INDEX IF NOT EXISTS idx_summaries_merged_into ON session_summaries(merged_into_project)")}requeuePromptsDeadLetteredForSize(){if(this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(60))return;let n="canonical content: body exceeds % UTF-8 bytes";this.db.transaction(()=>{let r=this.db.prepare(`
        UPDATE user_prompts SET synced_at = NULL
        WHERE synced_at = -1 AND origin_device_id IS NULL
          AND CAST(id AS TEXT) IN (
            SELECT origin_local_id FROM sync_dead_letter
            WHERE lane = 'content' AND kind = 'prompt' AND reason LIKE ?
          )
      `).run(n);this.db.prepare(`
        DELETE FROM sync_dead_letter WHERE lane = 'content' AND kind = 'prompt' AND reason LIKE ?
      `).run(n),r.changes>0&&E.info("DB","Re-queued prompts quarantined for size before the cloud-sync prompt clamp",{prompts:r.changes}),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(60,new Date().toISOString())})()}ensureSessionProjectKeySourceColumn(){this.db.query("PRAGMA table_info(sdk_sessions)").all().some(n=>n.name==="project_key_source")||(this.db.run("ALTER TABLE sdk_sessions ADD COLUMN project_key_source TEXT"),E.debug("DB","Added project_key_source column to sdk_sessions table")),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(59,new Date().toISOString())}ensureSessionCwdColumn(){this.db.query("PRAGMA table_info(sdk_sessions)").all().some(n=>n.name==="cwd")||(this.db.run("ALTER TABLE sdk_sessions ADD COLUMN cwd TEXT"),E.debug("DB","Added cwd column to sdk_sessions table (#2864)")),this.db.run("CREATE INDEX IF NOT EXISTS idx_sdk_sessions_cwd ON sdk_sessions(cwd)"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(53,new Date().toISOString())}ensureProjectNocaseIndexes(){this.db.run("CREATE INDEX IF NOT EXISTS idx_observations_project_nocase ON observations(project COLLATE NOCASE)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_observations_merged_into_nocase ON observations(merged_into_project COLLATE NOCASE)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_summaries_project_nocase ON session_summaries(project COLLATE NOCASE)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_summaries_merged_into_nocase ON session_summaries(merged_into_project COLLATE NOCASE)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_sdk_sessions_project_nocase ON sdk_sessions(project COLLATE NOCASE)"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(55,new Date().toISOString())}ensureAdvisorCallsTable(){this.db.run(`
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
    `),this.db.run("CREATE UNIQUE INDEX IF NOT EXISTS idx_advisor_calls_tool_use ON advisor_calls(tool_use_id)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_advisor_calls_session ON advisor_calls(session_db_id)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_advisor_calls_project ON advisor_calls(project)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_advisor_calls_project_nocase ON advisor_calls(project COLLATE NOCASE)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_advisor_calls_occurred ON advisor_calls(occurred_at_epoch DESC)"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(58,new Date().toISOString())}recordAdvisorCall(e){let n=new Date,r=this.db.prepare(`
      INSERT OR IGNORE INTO advisor_calls
      (session_db_id, content_session_id, project, platform_source, tool_use_id, advisor_model, cwd, last_user_message, transcript_path, transcript_byte_offset, advice, occurred_at_epoch, created_at, created_at_epoch)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(e.sessionDbId,e.contentSessionId,e.project,e.platformSource,e.toolUseId,e.advisorModel??null,e.cwd??null,e.lastUserMessage??null,e.transcriptPath??null,e.transcriptByteOffset??null,e.advice,e.occurredAtEpoch,n.toISOString(),n.getTime());return r.changes>0?{id:Number(r.lastInsertRowid),inserted:!0}:{id:this.db.prepare("SELECT id FROM advisor_calls WHERE tool_use_id = ?").get(e.toolUseId)?.id??0,inserted:!1}}getAdvisorCalls(e,n,r,s){let o="SELECT * FROM advisor_calls",i=[],a=[];r?(a.push("project COLLATE NOCASE = ?"),i.push(r)):(a.push("project != ?"),i.push(tt)),s&&(a.push("platform_source = ?"),i.push(s)),o+=` WHERE ${a.join(" AND ")}`,o+=" ORDER BY occurred_at_epoch DESC LIMIT ? OFFSET ?",i.push(n+1,e);let c=this.db.prepare(o).all(...i);return{items:c.slice(0,n),hasMore:c.length>n,offset:e,limit:n}}getAdvisorCallById(e){return this.db.prepare("SELECT * FROM advisor_calls WHERE id = ?").get(e)??null}addObservationSubagentColumns(){let e=this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(27),n=this.db.query("PRAGMA table_info(observations)").all(),r=n.some(i=>i.name==="agent_type"),s=n.some(i=>i.name==="agent_id");r||this.db.run("ALTER TABLE observations ADD COLUMN agent_type TEXT"),s||this.db.run("ALTER TABLE observations ADD COLUMN agent_id TEXT"),this.db.run("CREATE INDEX IF NOT EXISTS idx_observations_agent_type ON observations(agent_type)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_observations_agent_id ON observations(agent_id)");let o=this.db.query("PRAGMA table_info(pending_messages)").all();if(o.length>0){let i=o.some(c=>c.name==="agent_type"),a=o.some(c=>c.name==="agent_id");i||this.db.run("ALTER TABLE pending_messages ADD COLUMN agent_type TEXT"),a||this.db.run("ALTER TABLE pending_messages ADD COLUMN agent_id TEXT")}e||this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(27,new Date().toISOString())}ensurePendingMessagesToolUseIdColumn(){if(this.db.query("SELECT name FROM sqlite_master WHERE type='table' AND name='pending_messages'").all().length===0){this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(28,new Date().toISOString());return}this.db.query("PRAGMA table_info(pending_messages)").all().some(s=>s.name==="tool_use_id")||this.db.run("ALTER TABLE pending_messages ADD COLUMN tool_use_id TEXT"),this.db.run("BEGIN TRANSACTION");try{this.dedupePendingMessagesByToolUseId(),this.db.run("COMMIT")}catch(s){this.db.run("ROLLBACK");let o=s instanceof Error?s:new Error(String(s));throw E.error("DB","Failed to de-dupe pending_messages by tool_use_id, rolled back",{},o),s}}dedupePendingMessagesByToolUseId(){this.db.run(`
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
    `),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(28,new Date().toISOString())}addObservationsUniqueContentHashIndex(){if(this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(29))return;let n=this.db.query("PRAGMA table_info(observations)").all(),r=n.some(o=>o.name==="memory_session_id"),s=n.some(o=>o.name==="content_hash");if(!r||!s){this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(29,new Date().toISOString());return}this.db.run("BEGIN TRANSACTION");try{this.dedupeObservationsByContentHash(),this.db.run("COMMIT")}catch(o){this.db.run("ROLLBACK");let i=o instanceof Error?o:new Error(String(o));throw E.error("DB","Failed to de-dupe observations by content_hash, rolled back",{},i),o}}dedupeObservationsByContentHash(){this.db.run(`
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
    `),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(30,new Date().toISOString())}updateMemorySessionId(e,n){let r=this.db.prepare(`
      SELECT memory_session_id
      FROM sdk_sessions
      WHERE id = ?
    `).get(e);!r||r.memory_session_id===n||this.db.transaction(()=>{this.db.prepare(`
        UPDATE sdk_sessions
        SET memory_session_id = ?
        WHERE id = ?
      `).run(n,e),this.db.prepare(`
        UPDATE tool_uses
        SET memory_session_id = ?
        WHERE session_db_id = ?
      `).run(n,e),n&&this.requeuePromptSync(e)})()}enqueueMutationOp(e,n){if(!this.syncOpsEnabled)return;let r=JSON.parse(JSON.stringify(n));if(r.op==="set_prompt_session"){let s=r.target;s?.origin_device_id===null&&(s.origin_device_id="self")}Vt(r),n.op==="set_prompt_session"&&this.cachedStatement(`
        DELETE FROM sync_outbox
        WHERE json_valid(body)
          AND json_extract(body, '$.op') = 'set_prompt_session'
          AND json_extract(body, '$.target.origin_device_id') IS ?
          AND json_extract(body, '$.target.origin_local_id') = ?
      `).run(n.target?.origin_device_id??null,String(n.target?.origin_local_id??"")),this.cachedStatement(`
      INSERT INTO sync_outbox (op_uuid, rev, body, created_at_epoch)
      VALUES (?, ?, ?, ?)
    `).run((0,Rt.randomUUID)(),String(e),JSON.stringify(n),Date.now())}requeuePromptSync(e){if(!this.syncOpsEnabled)return;let n=this.cachedStatement(`
      SELECT memory_session_id, project, content_session_id, platform_source
      FROM sdk_sessions WHERE id = ?
    `).get(e);if(!n?.memory_session_id)return;this.db.transaction(()=>{let s=this.cachedStatement(`
        SELECT CAST(id AS TEXT) AS id, CAST(sync_rev AS TEXT) AS sync_rev FROM user_prompts
        WHERE session_db_id = ? AND origin_device_id IS NULL
      `).all(e);if(s.length===0)return;let o=this.cachedStatement(`
        UPDATE user_prompts SET sync_rev = ?, synced_at = NULL
        WHERE id = ? AND origin_device_id IS NULL
      `);for(let i of s){let a=pt(i.sync_rev);o.run(a,i.id),this.enqueueMutationOp(a,{op:"set_prompt_session",target:{origin_device_id:null,origin_local_id:i.id},fields:{memory_session_id:n.memory_session_id,project:n.project,content_session_id:n.content_session_id,platform_source:n.platform_source}})}})()}markSessionCompleted(e){let n=Date.now(),r=new Date(n).toISOString();this.db.prepare(`
      UPDATE sdk_sessions
      SET status = 'completed', completed_at = ?, completed_at_epoch = ?
      WHERE id = ?
    `).run(r,n,e)}reopenCompletedSession(e){this.db.prepare(`
      UPDATE sdk_sessions
      SET status = 'active', completed_at = NULL, completed_at_epoch = NULL
      WHERE id = ? AND status = 'completed'
    `).run(e)}ensureMemorySessionIdRegistered(e,n,r){let s=this.db.prepare(`
      SELECT id, memory_session_id, worker_port FROM sdk_sessions WHERE id = ?
    `).get(e);if(!s)throw new Error(`Session ${e} not found in sdk_sessions`);return s.memory_session_id===null?(this.db.transaction(()=>{this.db.prepare(`
          UPDATE sdk_sessions SET memory_session_id = ? WHERE id = ?
        `).run(n,e),this.requeuePromptSync(e)})(),E.info("DB","Registered memory_session_id before storage (FK fix)",{sessionDbId:e,newId:n})):s.memory_session_id!==n&&E.debug("DB","Keeping the registered memory_session_id",{sessionDbId:e,registered:s.memory_session_id,offered:n}),typeof r=="number"&&s.worker_port!==r&&this.db.prepare(`
        UPDATE sdk_sessions SET worker_port = ? WHERE id = ?
      `).run(r,e),s.memory_session_id??n}getProjectReadKeys(e){return nn(this.db,e)}getAllProjects(e){let n=e?L(e):void 0,r=`
      SELECT DISTINCT project
      FROM sdk_sessions
      WHERE project IS NOT NULL AND project != ''
        AND project != ?
    `,s=[tt];return n&&(r+=" AND COALESCE(platform_source, ?) = ?",s.push(A,n)),r+=" ORDER BY project ASC",this.db.prepare(r).all(...s).map(i=>i.project)}getProjectCatalog(){let e=this.db.prepare(`
      SELECT
        COALESCE(platform_source, '${A}') as platform_source,
        project,
        MAX(started_at_epoch) as latest_epoch
      FROM sdk_sessions
      WHERE project IS NOT NULL AND project != ''
        AND project != ?
      GROUP BY COALESCE(platform_source, '${A}'), project
      ORDER BY latest_epoch DESC
    `).all(tt),n=[],r=new Set,s=new Map;for(let i of e){let a=L(i.platform_source),c=s.get(a);c||s.set(a,c=new Set),c.add(i.project),r.has(i.project)||(r.add(i.project),n.push(i.project))}let o=io([...s.keys()]);return{projects:n,sources:o,projectsBySource:Object.fromEntries(o.map(i=>[i,[...s.get(i)??[]]]))}}getSessionCatalog(e={}){let n=Math.min(Math.max(Math.trunc(e.limit??zl),1),Jl),r=Math.max(Math.trunc(e.offset??0),0),s=`
      SELECT
        s.content_session_id,
        s.project,
        COALESCE(s.platform_source, '${A}') as platform_source,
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
    `,o=[tt],i="";e.platformSource&&(i=` AND COALESCE(s.platform_source, '${A}') = ?`,o.push(L(e.platformSource)));let a=e.project,c=()=>{let l=a?nn(this.db,[a],{includeStoredSpellings:!1}):[],u=a?de("s",l.length?l:[a],{includeMerged:!1}):null,m=this.db.prepare(`${s}${i}${u?` AND ${u.sql}`:""}
        ORDER BY s.started_at_epoch DESC, s.id DESC LIMIT ? OFFSET ?
      `).all(...o,...u?.params??[],n+1,r);if(a&&l.length>1){let _=ft(a);for(let p of m)ft(p.project)!==_&&(p.merged_into_project=a)}return m},d=a?this.db.transaction(c)():c();return{sessions:d.slice(0,n),hasMore:d.length>n}}getUserPromptById(e){return this.db.prepare(`
      SELECT
        up.*,
        s.memory_session_id,
        s.project,
        COALESCE(s.platform_source, '${A}') as platform_source
      FROM user_prompts up
      JOIN sdk_sessions s ON up.session_db_id = s.id
      WHERE up.id = ?
    `).get(e)}findRecentDuplicateUserPrompt(e,n,r,s,o){return Wi(this.db,e,Tt(n),r,this.resolvePromptSessionDbId(e,s)??void 0,o)}getRecentSessionsWithStatus(e,n=3,r){let s=this.getProjectReadKeys([e]),o=de("s",s.length?s:[e],{includeMerged:!1}),i=[...o.params],a="";return r&&(a=`AND COALESCE(NULLIF(s.platform_source, ''), '${A}') = ?`,i.push(L(r))),i.push(n),this.db.prepare(`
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
    `).all(...i)}getObservationsForSession(e,n){let r=[e],s="";return n&&(s=`
        AND EXISTS (
          SELECT 1
          FROM sdk_sessions s
          WHERE s.memory_session_id = observations.memory_session_id
            AND COALESCE(NULLIF(s.platform_source, ''), '${A}') = ?
        )
      `,r.push(L(n))),this.db.prepare(`
      SELECT title, subtitle, type, prompt_number
      FROM observations
      WHERE memory_session_id = ?
      ${s}
      ORDER BY created_at_epoch ASC
    `).all(...r)}getObservationById(e,n){return n?this.db.prepare(`
      SELECT o.*
      FROM observations o
      LEFT JOIN sdk_sessions s ON s.memory_session_id = o.memory_session_id
      WHERE o.id = ?
        AND COALESCE(NULLIF(s.platform_source, ''), '${A}') = ?
    `).get(e,L(n))||null:this.db.prepare(`
        SELECT *
        FROM observations
        WHERE id = ?
      `).get(e)||null}upsertToolUse(e){return Zo(this.db,e)}linkToolUsesToObservation(e){return Qo(this.db,e)}setToolUseDisposition(e){return Vo(this.db,e)}findSessionsWithPendingToolUses(e){return zo(this.db,e)}getPendingToolUses(e,n){return Jo(this.db,e,n)}getToolUsesByIds(e,n={}){return ti(this.db,e,n)}queryToolUseIndex(e={}){return ri(this.db,e)}queryToolUses(e={}){return ni(this.db,e)}appendWorkStateEntry(e){let n=li(this.db,e);return le({projects:[e.project]},"appendWorkStateEntry"),n}getWorkStateEntries(e,n){return ai(di(this.db,this.getProjectReadKeys(e),n),e)}countToolUses(e={}){return oi(this.db,e)}getObservationsByIds(e,n={}){if(e.length===0)return[];let{orderBy:r="date_desc",platformSource:s,type:o,concepts:i,files:a}=n,c=vr(n.limit),d=me(n),l=r==="relevance",u=r==="date_asc"?"ASC":"DESC",m=l?"":`ORDER BY ${Be("o.created_at_epoch")} ${u}, o.id ${u}`,_=c&&!l?"LIMIT ?":"",p=[JSON.stringify(e)],g=[];if(Dr(n.dateRange,"o.created_at_epoch",g,p),d.length>0){let f=de("o",d,{includeMerged:!0});g.push(f.sql),p.push(...f.params)}if(s&&(g.push(`COALESCE(NULLIF(s.platform_source, ''), '${A}') = ?`),p.push(L(s))),o)if(Array.isArray(o)){let f=o.map(()=>"?").join(",");g.push(`o.type IN (${f})`),p.push(...o)}else g.push("o.type = ?"),p.push(o);if(i){let f=Array.isArray(i)?i:[i],R=f.map(()=>`EXISTS (SELECT 1 FROM json_each(${ra}) WHERE type = 'text' AND value = ?)`);R.length>0&&(p.push(...f),g.push(`(${R.join(" OR ")})`))}if(a){let f=Array.isArray(a)?a:[a],R=O=>`CASE WHEN json_valid(${O}) THEN CASE WHEN json_type(${O}) = 'array' THEN ${O} ELSE '[]' END ELSE '[]' END`,I=f.map(()=>`(EXISTS (SELECT 1 FROM json_each(${R("o.files_read")}) WHERE type = 'text' AND replace(value, '\\', '/') LIKE ? ESCAPE '\\') OR EXISTS (SELECT 1 FROM json_each(${R("o.files_modified")}) WHERE type = 'text' AND replace(value, '\\', '/') LIKE ? ESCAPE '\\'))`);I.length>0&&(f.forEach(O=>{let F=O.replace(/\\/g,"/").replace(/[\\%_]/g,"\\$&");p.push(`%${F}%`,`%${F}%`)}),g.push(`(${I.join(" OR ")})`))}let T=g.length>0?`WHERE o.id IN (SELECT value FROM json_each(?)) AND ${g.join(" AND ")}`:"WHERE o.id IN (SELECT value FROM json_each(?))";_&&p.push(c);let h=this.db.prepare(`
      SELECT o.*
      FROM observations o
      LEFT JOIN sdk_sessions s ON s.memory_session_id = o.memory_session_id
      ${T}
      ${m}
      ${_}
    `).all(...p);if(!l)return h;let v=new Map(h.map(f=>[f.id,f])),S=e.map(f=>v.get(f)).filter(f=>!!f);return c?S.slice(0,c):S}getSummaryForSession(e,n){let r=[e],s="";return n&&(s=`
        AND EXISTS (
          SELECT 1
          FROM sdk_sessions sdk
          WHERE sdk.memory_session_id = session_summaries.memory_session_id
            AND COALESCE(NULLIF(sdk.platform_source, ''), '${A}') = ?
        )
      `,r.push(L(n))),this.db.prepare(`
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
             COALESCE(platform_source, '${A}') as platform_source,
             user_prompt, custom_title, status,
             observed_model, observed_billing
      FROM sdk_sessions
      WHERE id = ?
      LIMIT 1
    `).get(e)||null}findSessionDbIdByContentSessionId(e,n){return this.db.prepare(`
      SELECT id
      FROM sdk_sessions
      WHERE COALESCE(NULLIF(platform_source, ''), ?) = ?
        AND content_session_id = ?
      LIMIT 1
    `).get(A,L(n),e)?.id??null}setSessionObservedMetadata(e,n,r){this.db.prepare(`
      UPDATE sdk_sessions
      SET observed_model = COALESCE(?, observed_model),
          observed_billing = COALESCE(?, observed_billing)
      WHERE id = ?
    `).run(n||null,r||null,e)}getSdkSessionsBySessionIds(e,n=[]){if(e.length===0&&n.length===0)return[];let r=[...new Set(e),...new Set(n)],s=new Map;for(let o=0;o<r.length;o+=500){let i=r.slice(o,o+500),a=i.filter(u=>typeof u=="string"),c=i.filter(u=>typeof u=="number"),d=[];a.length&&d.push(`memory_session_id IN (${a.map(()=>"?").join(",")})`),c.length&&d.push(`id IN (SELECT session_db_id FROM user_prompts WHERE id IN (${c.map(()=>"?").join(",")}))`);let l=this.db.prepare(`
        SELECT id, content_session_id, memory_session_id, project,
               COALESCE(platform_source, '${A}') as platform_source,
               user_prompt, custom_title,
               started_at, started_at_epoch, completed_at, completed_at_epoch, status
        FROM sdk_sessions
        WHERE ${d.join(" OR ")}
        ORDER BY started_at_epoch DESC
      `);for(let u of l.all(...i))s.set(u.id,u)}return[...s.values()].sort((o,i)=>i.started_at_epoch-o.started_at_epoch)}getPromptNumberFromUserPrompts(e,n,r,s={}){let o=this.resolvePromptSessionDbId(e,n),i=o!==null?"session_db_id = ?":"content_session_id = ?",a=o!==null?o:e;if(r!==void 0)return this.getPromptBoundaryAtTime(e,n,r,s.includePrivateTurns!==!1)?.promptNumber??0;let d=this.db.prepare(`
      SELECT COALESCE(MAX(prompt_number), 0) as count FROM user_prompts WHERE ${i}
    `).get(a).count;if(o!==null&&s.includePrivateTurns!==!1){let l=this.db.prepare("SELECT COALESCE(MAX(prompt_number), 0) as count FROM private_prompt_turns WHERE session_db_id = ?").get(o);d=Math.max(d,l.count)}return d}getPromptBoundaryAtTime(e,n,r,s=!0){let o=this.resolvePromptSessionDbId(e,n),i=o!==null?"session_db_id = ?":"content_session_id = ?";return this.db.prepare(`
      SELECT id, kind, prompt_number AS promptNumber, prompt_text AS promptText FROM (
        SELECT id, 'public' AS kind, prompt_number, prompt_text, created_at_epoch
        FROM user_prompts WHERE ${i}
        UNION ALL
        SELECT prompt_number AS id, 'private' AS kind, prompt_number, '' AS prompt_text, created_at_epoch
        FROM private_prompt_turns WHERE session_db_id = ? AND ?
      ) WHERE created_at_epoch <= ?
      ORDER BY created_at_epoch DESC, prompt_number DESC, kind ASC, id DESC LIMIT 1
    `).get(o??e,o,s?1:0,r)}savePrivatePromptTurn(e,n,r,s){return this.db.transaction(()=>{let o=r!=null&&Number.isSafeInteger(r)&&r>0?r:Date.now(),i=s?this.db.prepare("SELECT prompt_number FROM private_prompt_turns WHERE session_db_id = ? AND native_prompt_id = ?").get(n,s):this.db.prepare("SELECT prompt_number FROM private_prompt_turns WHERE session_db_id = ? AND created_at_epoch = ? AND native_prompt_id IS NULL").get(n,o);if(i)return i.prompt_number;let a=this.getPromptNumberFromUserPrompts(e,n)+1;return this.db.prepare("INSERT INTO private_prompt_turns(session_db_id, prompt_number, created_at_epoch, native_prompt_id) VALUES (?, ?, ?, ?)").run(n,a,o,s??null),this.db.prepare("SELECT COALESCE(MAX(prompt_number), 0) as n FROM private_prompt_turns WHERE session_db_id = ?").get(n).n}).immediate()}hasPrivatePromptTurnAfter(e,n){return this.db.prepare("SELECT 1 FROM private_prompt_turns WHERE session_db_id = ? AND prompt_number > ? LIMIT 1").get(e,n)!==null}latestPromptTurnBoundaryAt(e){return this.db.prepare(`
      SELECT MAX(at) AS at FROM (
        SELECT MAX(created_at_epoch) AS at FROM user_prompts WHERE session_db_id = ?
        UNION ALL
        SELECT MAX(created_at_epoch) AS at FROM private_prompt_turns WHERE session_db_id = ?
      )
    `).get(e,e)?.at??null}getLatestPromptTextFromUserPrompts(e,n){let r=this.resolvePromptSessionDbId(e,n),s=r!==null?"session_db_id = ?":"content_session_id = ?",o=r!==null?r:e;return this.db.prepare(`
      SELECT prompt_text
      FROM user_prompts
      WHERE ${s}
        AND prompt_text IS NOT NULL
        AND length(trim(prompt_text)) > 0
      ORDER BY prompt_number DESC, created_at_epoch DESC
      LIMIT 1
    `).get(o)?.prompt_text??null}getPromptTextByNumber(e,n){return this.db.prepare(`
      SELECT prompt_text
      FROM user_prompts
      WHERE session_db_id = ? AND prompt_number = ?
        AND prompt_text IS NOT NULL
        AND length(trim(prompt_text)) > 0
      ORDER BY created_at_epoch DESC
      LIMIT 1
    `).get(e,n)?.prompt_text??null}isSessionDeleted(e,n,r){return zt(this.db,e,n,r)}restoreDeletedSession(e,n){return this.db.prepare("DELETE FROM deleted_sessions WHERE content_session_id = ? AND platform_source = ?").run(e,L(n)).changes>0}createSDKSession(e,n,r,s,o){let i=new Date,a=i.getTime(),c=o?L(o):A;if(this.isSessionDeleted(e,c))return 0;let d=Tt(r);return s&&this.validateSetTitleMutation(e,c,s),this.db.transaction(()=>{let l=this.db.prepare(`
        SELECT id, platform_source
        FROM sdk_sessions
        WHERE COALESCE(NULLIF(platform_source, ''), ?) = ?
          AND content_session_id = ?
      `).get(A,c,e);if(l){if(n&&this.db.prepare(`
            UPDATE sdk_sessions SET project = ?
            WHERE id = ? AND (project IS NULL OR project = '' OR (project = 'unknown' AND cwd IS NULL))
          `).run(n,l.id),d&&d!==Rr&&this.db.prepare(`
            UPDATE sdk_sessions SET user_prompt = ?
            WHERE id = ? AND (user_prompt IS NULL OR user_prompt = '' OR user_prompt = ?)
          `).run(d,l.id,Rr),s){let m=this.db.prepare("SELECT custom_title FROM sdk_sessions WHERE id = ?").get(l.id);m&&m.custom_title===null&&(this.db.prepare(`
              UPDATE sdk_sessions SET custom_title = ?
              WHERE id = ? AND custom_title IS NULL
            `).run(s,l.id),this.enqueueSetTitleOp(e,c,s))}return l.id}let u=this.db.prepare(`
        INSERT INTO sdk_sessions
        (content_session_id, memory_session_id, project, platform_source, user_prompt, custom_title, started_at, started_at_epoch, status)
        VALUES (?, NULL, ?, ?, ?, ?, ?, ?, 'active')
      `).run(e,n,c,d,s||null,i.toISOString(),a);return s&&this.enqueueSetTitleOp(e,c,s),Number(u.lastInsertRowid)}).immediate()}setSessionCwd(e,n,r){n.trim()&&this.db.prepare("UPDATE sdk_sessions SET cwd = ?, project_key_source = ? WHERE id = ? AND cwd IS NULL").run(n,r??null,e)}getSessionCwd(e){return this.db.prepare("SELECT cwd FROM sdk_sessions WHERE id = ?").get(e)?.cwd??null}enqueueSetTitleOp(e,n,r){let s=this.validateSetTitleMutation(e,n,r);this.enqueueMutationOp("1",s)}validateSetTitleMutation(e,n,r){let s={op:"set_title",target:{content_session_id:e,platform_source:n},fields:{custom_title:r}};return Vt(s),s}saveUserPrompt(e,n,r,s,o,i,a){let c=a!==void 0&&Number.isSafeInteger(a)&&a>0&&a<=864e13?a:Date.now(),d=new Date(c),l=Tt(r),u=this.resolvePromptSessionDbId(e,s);return this.db.prepare(`
      INSERT INTO user_prompts
      (session_db_id, content_session_id, prompt_number, prompt_text, created_at, created_at_epoch, native_prompt_id, native_prompt_hash)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(u,e,n,l,d.toISOString(),c,o??null,i??null).lastInsertRowid}saveNativeUserPrompt(e,n,r,s,o=s,i){if(!r||r.length>256||/[\s\x00-\x1f\x7f]/.test(r))throw new Error("Invalid native prompt identity");let a=Tt(s),c=(0,Rt.createHash)("sha256").update(un(o).trim()).digest("hex");return this.db.transaction(()=>{let d=this.db.prepare(`SELECT id, prompt_number, native_prompt_hash FROM user_prompts
        WHERE session_db_id = ? AND native_prompt_id = ?`).get(n,r);if(d){if(d.native_prompt_hash!==c)throw new Error("Native prompt identity was reused with different text");return{id:d.id,promptNumber:d.prompt_number,duplicate:!0}}let l=this.getPromptNumberFromUserPrompts(e,n)+1;return this.reopenCompletedSession(n),{id:this.saveUserPrompt(e,l,a,n,r,c,i),promptNumber:l,duplicate:!1}}).immediate()}getUserPrompt(e,n,r,s){if(s!==void 0){let c=this.getPromptBoundaryAtTime(e,r,s);return c?.kind==="private"?"":c?.promptText??null}let o=this.resolvePromptSessionDbId(e,r);if(o!==null){let c=this.db.prepare(`
        SELECT prompt_text
        FROM user_prompts
        WHERE session_db_id = ? AND prompt_number = ?
        LIMIT 1
      `).get(o,n);return c?c.prompt_text:this.db.prepare("SELECT 1 FROM private_prompt_turns WHERE session_db_id = ? AND prompt_number = ?").get(o,n)?"":null}let a=this.db.prepare(`
      SELECT prompt_text
      FROM user_prompts
      WHERE content_session_id = ? AND prompt_number = ?
      LIMIT 1
    `).get(e,n);return a?a.prompt_text:null}dedupConfig(){let e=ne.loadFromFile(Re),n=(s,o)=>{let i=Number(e[s]);return Number.isFinite(i)?i:o},r=(s,o)=>Math.trunc(n(s,o));return{enabled:e.MEMINDEX_DEDUP_ENABLED==="true",cosineThreshold:n("MEMINDEX_DEDUP_COSINE_THRESHOLD",.8),idfVetoDf:r("MEMINDEX_DEDUP_IDF_VETO_DF",10),minSharedTokens:r("MEMINDEX_DEDUP_MIN_SHARED_TOKENS",2),maxScan:r("MEMINDEX_DEDUP_MAX_SCAN",2e3),maxBackfillRows:r("MEMINDEX_DEDUP_MAX_BACKFILL_ROWS",5e4),minProjectDocs:r("MEMINDEX_DEDUP_MIN_PROJECT_DOCS",10)}}listDedupCandidates(e,n=100,r){let s="SELECT c.id, c.project, c.method, c.score, c.status, c.created_at_epoch, c.observation_id, o1.title AS observation_title, c.duplicate_of_id, o2.title AS duplicate_of_title FROM observation_dedup_candidates c JOIN observations o1 ON o1.id = c.observation_id JOIN observations o2 ON o2.id = c.duplicate_of_id ",o="(? IS NULL OR c.status = ?) ",i="ORDER BY c.score DESC, c.id DESC LIMIT ?",a=r??null,c=Number.isFinite(n)?Math.max(1,Math.trunc(n)):100;return e?this.db.prepare(`${s}WHERE c.project = ? AND ${o}${i}`).all(e,a,a,c):this.db.prepare(`${s}WHERE ${o}${i}`).all(a,a,c)}resolveDedupCandidate(e,n){return this.db.prepare("UPDATE observation_dedup_candidates SET status = ? WHERE id = ?").run(n,e).changes>0}isDedupEnabled(){return this.dedupConfig().enabled}runDedupScan(){return Hi(this.db,this.dedupConfig())}maintainDedupOnInsert(e,n,r,s){xi(this.db,e,r),Xi(this.db,e,s.minProjectDocs)&&Bi(this.db,e,n,r,s)}storeObservation(e,n,r,s,o=0,i,a,c={}){if(!ir(r.title))throw new Error("storeObservation requires a non-empty title");let d=this.storeObservations(e,n,[r],null,s,o,i,a,c);return{id:d.observationIds[0],createdAtEpoch:d.createdAtEpoch,mergedIntoExisting:d.mergedIntoExisting[0]??!1}}storeSummary(e,n,r,s,o=0,i){let a=i??Date.now(),c=new Date(a).toISOString(),l=this.db.prepare(`
      INSERT INTO session_summaries
      (memory_session_id, project, request, investigated, learned, completed,
       next_steps, files_read, files_edited, notes, prompt_number, discovery_tokens, created_at, created_at_epoch)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(e,n,r.request,r.investigated,r.learned,r.completed,r.next_steps,JSON.stringify(r.files_read??[]),JSON.stringify(r.files_edited??[]),r.notes,s||null,o,c,a);return le({projects:[n]},"storeSummary"),{id:Number(l.lastInsertRowid),createdAtEpoch:a}}storeObservations(e,n,r,s,o,i=0,a,c,d={}){let l=a??Date.now(),u=new Date(l).toISOString(),m=jo(l),_=new Date(l),p=this.dedupConfig(),g=L(this.cachedStatement("SELECT platform_source FROM sdk_sessions WHERE memory_session_id = ? LIMIT 1").get(e)?.platform_source),N=this.db.transaction(()=>{let h=[],v=[],S=[],f=this.cachedStatement(`
        INSERT INTO observations
        (memory_session_id, project, type, title, subtitle, facts, narrative, concepts,
         files_read, files_modified, prompt_number, discovery_tokens, agent_type, agent_id, content_hash, created_at, created_at_epoch,
         generated_by_model, metadata, title_norm_key, reinforcement_dates, last_reinforced, branch)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(memory_session_id, content_hash) DO NOTHING
        RETURNING id
      `),R=this.cachedStatement("SELECT id, type, subtitle, facts, concepts FROM observations WHERE memory_session_id = ? AND content_hash = ?");for(let O of r){if(!ir(O.title)){E.debug("DB","Skipping observation with empty title");continue}let F=Fo(e,O.title,O.narrative),C=on(F,O),P=F,z=R.get(e,C);if(z){gt(this.db,z.id,_),h.push(z.id),v.push(!1);continue}let Q=St(n,g,O.title,Ve(O.agent_id,O.agent_type));if(p.enabled){let ke=R.get(e,P);if(ke&&on(F,ke)!==C&&(P=C,ke=null),ke){gt(this.db,ke.id,_),h.push(ke.id),v.push(!1);continue}let It=d.skipTitleDedup?null:ki(this.db,n,Q,O.title);if(It){this.cachedStatement("UPDATE observations SET occurrence_count = occurrence_count + 1 WHERE id = ?").run(It.id),gt(this.db,It.id,_),h.push(It.id),v.push(!0);continue}}let q=()=>f.all(e,n,O.type,O.title,O.subtitle,JSON.stringify(O.facts),O.narrative,JSON.stringify(O.concepts),JSON.stringify(O.files_read),JSON.stringify(O.files_modified),o||null,i,O.agent_type??null,O.agent_id??null,P,u,l,c||null,O.metadata??null,Q,m.dates,m.lastReinforced,d.branch??null)[0],U=q(),Y=U?null:R.get(e,P);if(Y&&P===F&&on(F,Y)!==C&&(P=C,U=q(),Y=U?null:R.get(e,P)),U){p.enabled&&this.maintainDedupOnInsert(n,U.id,O.title,p),this.indexObservationFiles(U.id,O.files_read,O.files_modified),h.push(U.id),v.push(!1),S.push(U.id);continue}if(!Y)throw new Error(`storeObservations: ON CONFLICT without existing row for content_hash=${P}`);gt(this.db,Y.id,_),h.push(Y.id),v.push(!1)}if(S.length>1){let O=this.cachedStatement("UPDATE observations SET discovery_tokens = ? WHERE id = ?"),F=Lr(i,S.length);S.forEach((C,P)=>O.run(F[P],C))}let I=null;if(s){let O=oa(r),F=s.files_read??O.files_read,C=s.files_edited??O.files_edited,z=this.cachedStatement(`
          INSERT INTO session_summaries
          (memory_session_id, project, request, investigated, learned, completed,
           next_steps, files_read, files_edited, notes, prompt_number, discovery_tokens, created_at, created_at_epoch)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(e,n,s.request,s.investigated,s.learned,s.completed,s.next_steps,JSON.stringify(F),JSON.stringify(C),s.notes,o||null,i,u,l);I=Number(z.lastInsertRowid)}return d.committedToolUses?.toolUseIds.length&&this.markCommittedToolUses(d.committedToolUses),{observationIds:h,mergedIntoExisting:v,insertedObservationIds:S,summaryId:I,createdAtEpoch:l}}).immediate();return le({projects:[n]},"storeObservations"),N}updateDiscoveryTokens(e,n,r){if(e.length===0&&n===null)return;let s=new Set;this.db.transaction(()=>{let o=this.cachedStatement(`UPDATE observations SET discovery_tokens = ?,
        synced_at = CASE WHEN discovery_tokens IS NOT ? THEN NULL ELSE synced_at END
        WHERE id = ? AND discovery_tokens IS NOT ? RETURNING project, merged_into_project`),i=this.cachedStatement("SELECT 1 FROM observations WHERE id = ?"),a=[...new Set(e)].filter(d=>i.get(d)!=null),c=Lr(r,a.length);for(let[d,l]of a.entries()){let u=c[d],m=o.all(u,u,l,u);for(let _ of m)for(let p of Cr(_))s.add(p)}n!==null&&this.cachedStatement(`UPDATE session_summaries SET discovery_tokens = ?,
          synced_at = CASE WHEN discovery_tokens IS NOT ? THEN NULL ELSE synced_at END WHERE id = ?`).run(r,r,n)})(),s.size>0&&le({projects:[...s]},"updateDiscoveryTokens")}getSessionSummariesByIds(e,n={}){if(e.length===0)return[];let{orderBy:r="date_desc",platformSource:s}=n,o=vr(n.limit),i=me(n),a=r==="relevance",c=r==="date_asc"?"ASC":"DESC",d=a?"":`ORDER BY ${Be("ss.created_at_epoch")} ${c}, ss.id ${c}`,l=o&&!a?"LIMIT ?":"",u=[JSON.stringify(e)],m=[];if(Dr(n.dateRange,"ss.created_at_epoch",m,u),i.length>0){let h=de("ss",i,{includeMerged:!0});m.push(h.sql),u.push(...h.params)}s&&(m.push(`COALESCE(NULLIF(s.platform_source, ''), '${A}') = ?`),u.push(L(s)));let _=m.length>0?`AND ${m.join(" AND ")}`:"";l&&u.push(o);let g=this.db.prepare(`
      SELECT ss.*
      FROM session_summaries ss
      LEFT JOIN sdk_sessions s ON s.memory_session_id = ss.memory_session_id
      WHERE ss.id IN (SELECT value FROM json_each(?)) ${_}
      ${d}
      ${l}
    `).all(...u);if(!a)return g;let T=new Map(g.map(h=>[h.id,h])),N=e.map(h=>T.get(h)).filter(h=>!!h);return o?N.slice(0,o):N}getUserPromptsByIds(e,n={}){if(e.length===0)return[];let{orderBy:r="date_desc",platformSource:s}=n,o=vr(n.limit),i=me(n),a=r==="relevance",c=r==="date_asc"?"ASC":"DESC",d=a?"":`ORDER BY ${Be("up.created_at_epoch")} ${c}, up.id ${c}`,l=o&&!a?"LIMIT ?":"",u=[JSON.stringify(e)],m=[];if(Dr(n.dateRange,"up.created_at_epoch",m,u),i.length>0){let h=de("s",i,{includeMerged:!1});m.push(h.sql),u.push(...h.params)}s&&(m.push(`COALESCE(NULLIF(s.platform_source, ''), '${A}') = ?`),u.push(L(s)));let _=m.length>0?`AND ${m.join(" AND ")}`:"";l&&u.push(o);let g=this.db.prepare(`
      SELECT
        up.*,
        s.project,
        s.memory_session_id,
        COALESCE(NULLIF(s.platform_source, ''), '${A}') as platform_source
      FROM user_prompts up
      JOIN sdk_sessions s ON up.session_db_id = s.id
      WHERE up.id IN (SELECT value FROM json_each(?)) ${_}
      ${d}
      ${l}
    `).all(...u);if(!a)return g;let T=new Map(g.map(h=>[h.id,h])),N=e.map(h=>T.get(h)).filter(h=>!!h);return o?N.slice(0,o):N}getTimelineAroundTimestamp(e,n=10,r=10,s,o,i){return this.getTimelineAroundObservation(null,e,n,r,s,o,i)}getTimelineAroundObservation(e,n,r=10,s=10,o,i,a){let c=me({project:o,projects:a}),d=i?L(i):void 0,l=(S,f,R=!1)=>{let I=[],O=[];if(c.length>0){let F=de(S,c,{includeMerged:R});I.push(F.sql),O.push(...F.params)}return d&&(I.push(`COALESCE(NULLIF(${f}.platform_source, ''), '${A}') = ?`),O.push(d)),{clause:I.length>0?`AND ${I.join(" AND ")}`:"",params:O}},u=l("o","src",!0),m=l("ss","src",!0),_=l("s","s"),p,g;if(e!==null){let S=`
        SELECT o.id, o.created_at_epoch
        FROM observations o
        LEFT JOIN sdk_sessions src ON src.memory_session_id = o.memory_session_id
        WHERE (o.created_at_epoch, o.id) <= (?, ?) ${u.clause}
        ORDER BY o.created_at_epoch DESC
        LIMIT ?
      `,f=`
        SELECT o.id, o.created_at_epoch
        FROM observations o
        LEFT JOIN sdk_sessions src ON src.memory_session_id = o.memory_session_id
        WHERE (o.created_at_epoch, o.id) >= (?, ?) ${u.clause}
        ORDER BY o.created_at_epoch ASC
        LIMIT ?
      `;try{let R=this.db.prepare(S).all(n,e,...u.params,r+1),I=this.db.prepare(f).all(n,e,...u.params,s+1);if(R.length===0&&I.length===0)return{observations:[],sessions:[],prompts:[]};p=R.length>0?R[R.length-1].created_at_epoch:n,g=I.length>0?I[I.length-1].created_at_epoch:n}catch(R){return R instanceof Error?E.error("DB","Error getting boundary observations",{project:o},R):E.error("DB","Error getting boundary observations with non-Error",{},new Error(String(R))),{observations:[],sessions:[],prompts:[]}}}else{let S=`
        SELECT o.created_at_epoch
        FROM observations o
        LEFT JOIN sdk_sessions src ON src.memory_session_id = o.memory_session_id
        WHERE o.created_at_epoch < ? ${u.clause}
        ORDER BY o.created_at_epoch DESC
        LIMIT ?
      `,f=`
        SELECT o.created_at_epoch
        FROM observations o
        LEFT JOIN sdk_sessions src ON src.memory_session_id = o.memory_session_id
        WHERE o.created_at_epoch > ? ${u.clause}
        ORDER BY o.created_at_epoch ASC
        LIMIT ?
      `;try{let R=this.db.prepare(S).all(n,...u.params,r),I=this.db.prepare(f).all(n,...u.params,s);p=R.length>0?R[R.length-1].created_at_epoch:n,g=I.length>0?I[I.length-1].created_at_epoch:n}catch(R){return R instanceof Error?E.error("DB","Error getting boundary timestamps",{project:o},R):E.error("DB","Error getting boundary timestamps with non-Error",{},new Error(String(R))),{observations:[],sessions:[],prompts:[]}}}for(let S of[{alias:"ss",from:"session_summaries ss LEFT JOIN sdk_sessions src ON src.memory_session_id = ss.memory_session_id",scope:m},{alias:"up",from:"user_prompts up JOIN sdk_sessions s ON up.session_db_id = s.id",scope:_}])for(let f of[{comparison:"<",order:"DESC",depth:r},{comparison:">",order:"ASC",depth:s}]){if(f.depth===0)continue;let I=this.db.prepare(`
          SELECT ${S.alias}.created_at_epoch
          FROM ${S.from}
          WHERE ${S.alias}.created_at_epoch ${f.comparison} ? ${S.scope.clause}
          ORDER BY ${S.alias}.created_at_epoch ${f.order}
          LIMIT ?
        `).all(n,...S.scope.params,f.depth).at(-1)?.created_at_epoch??n;p=Math.min(p,I),g=Math.max(g,I)}let T=(S,f,R,I)=>this.db.prepare(`
      SELECT * FROM (
        SELECT ${S} FROM ${f}
        WHERE ${R}.created_at_epoch >= ? AND ${R}.created_at_epoch < ? ${I.clause}
        ORDER BY ${R}.created_at_epoch DESC, ${R}.id DESC LIMIT ?
      )
      UNION ALL
      SELECT ${S} FROM ${f}
      WHERE ${R}.created_at_epoch = ? ${I.clause}
      UNION ALL
      SELECT * FROM (
        SELECT ${S} FROM ${f}
        WHERE ${R}.created_at_epoch > ? AND ${R}.created_at_epoch <= ? ${I.clause}
        ORDER BY ${R}.created_at_epoch ASC, ${R}.id ASC LIMIT ?
      )
      ORDER BY created_at_epoch ASC, id ASC
    `).all(p,n,...I.params,r,n,...I.params,n,g,...I.params,s),N=T("o.*","observations o LEFT JOIN sdk_sessions src ON src.memory_session_id = o.memory_session_id","o",u),h=T("ss.*","session_summaries ss LEFT JOIN sdk_sessions src ON src.memory_session_id = ss.memory_session_id","ss",m),v=T(`up.*, s.project, s.memory_session_id, COALESCE(NULLIF(s.platform_source, ''), '${A}') as platform_source`,"user_prompts up JOIN sdk_sessions s ON up.session_db_id = s.id","up",_);return{observations:N,sessions:h.map(S=>({id:S.id,memory_session_id:S.memory_session_id,project:S.project,request:S.request,completed:S.completed,next_steps:S.next_steps,created_at:S.created_at,created_at_epoch:S.created_at_epoch})),prompts:v.map(S=>({id:S.id,content_session_id:S.content_session_id,prompt_number:S.prompt_number,prompt_text:S.prompt_text,project:S.project,platform_source:S.platform_source,created_at:S.created_at,created_at_epoch:S.created_at_epoch}))}}getOrCreateManualSession(e,n=A){let r=L(n),s=`manual-${e}-${r}`,o=`manual-content-${e}-${r}`,i=this.db.prepare(`SELECT memory_session_id FROM sdk_sessions
      WHERE content_session_id = ? AND project = ? AND platform_source = ?`).get(o,e,r);if(i)return i.memory_session_id;let a=this.db.prepare("SELECT memory_session_id, project, platform_source FROM sdk_sessions WHERE memory_session_id = ?").get(s);if(a?.project===e&&L(a.platform_source)===r)return a.memory_session_id;let c=a?`${s}-${(0,Rt.randomUUID)()}`:s,d=new Date;return this.db.prepare(`
      INSERT INTO sdk_sessions (memory_session_id, content_session_id, project, platform_source, started_at, started_at_epoch, status)
      VALUES (?, ?, ?, ?, ?, ?, 'active')
    `).run(c,o,e,r,d.toISOString(),d.getTime()),E.info("SESSION","Created manual session",{memorySessionId:c,project:e,platformSource:r}),c}close(){for(let e of this.statementCache.values())e.finalize();this.statementCache.clear();try{this.db.close(!0)}catch(e){E.warn("DB","Strict close refused (statements outstanding on this Bun); falling back to lazy close",{},e),this.db.close(!1)}}cachedStatement(e){let n=this.statementCache.get(e);return n||(n=this.db.prepare(e),this.statementCache.set(e,n)),n}importSdkSession(e){let n=L(e.platform_source);if(this.isSessionDeleted(e.content_session_id,n,e.memory_session_id))return{imported:!1,id:0};let r=this.db.prepare(`SELECT id FROM sdk_sessions
       WHERE platform_source = ? AND content_session_id = ?`).get(n,e.content_session_id);if(r)return{imported:!1,id:r.id};let s=e.custom_title??null;if(s!==null&&typeof s!="string")throw new TypeError("Imported custom_title must be a string or null");let o=this.db.prepare(`
      INSERT INTO sdk_sessions (
        content_session_id, memory_session_id, project, platform_source, user_prompt, custom_title,
        started_at, started_at_epoch, completed_at, completed_at_epoch, status
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);return this.db.transaction(()=>({imported:!0,id:o.run(e.content_session_id,e.memory_session_id,e.project,n,e.user_prompt,s,e.started_at,e.started_at_epoch,e.completed_at,e.completed_at_epoch,e.status).lastInsertRowid}))()}importSessionSummary(e){if(typeof e?.memory_session_id!="string"||e.memory_session_id.trim()==="")return E.warn("DB","Skipping imported session summary without memory_session_id",{project:typeof e?.project=="string"?e.project:null}),{imported:!1,id:0};if(this.isSessionDeleted(null,void 0,e.memory_session_id))return{imported:!1,id:0};let n=this.db.prepare(`SELECT id FROM session_summaries WHERE memory_session_id = ?
        AND request IS ? AND investigated IS ? AND learned IS ? AND completed IS ?
        AND next_steps IS ? AND files_read IS ? AND files_edited IS ? AND notes IS ?
        AND prompt_number IS ? AND created_at_epoch = ?`).get(e.memory_session_id,M(e.request),M(e.investigated),M(e.learned),M(e.completed),M(e.next_steps),M(e.files_read),M(e.files_edited),M(e.notes),e.prompt_number??null,e.created_at_epoch);if(n)return{imported:!1,id:n.id};let s=this.db.prepare(`
      INSERT INTO session_summaries (
        memory_session_id, project, request, investigated, learned,
        completed, next_steps, files_read, files_edited, notes,
        prompt_number, discovery_tokens, created_at, created_at_epoch, merged_into_project
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(e.memory_session_id,e.project,M(e.request),M(e.investigated),M(e.learned),M(e.completed),M(e.next_steps),M(e.files_read),M(e.files_edited),M(e.notes),e.prompt_number,e.discovery_tokens||0,e.created_at,e.created_at_epoch,typeof e.merged_into_project=="string"?e.merged_into_project:null);return le({projects:Cr(e)},"importSessionSummary"),{imported:!0,id:s.lastInsertRowid}}importObservation(e){if(typeof e?.memory_session_id!="string"||e.memory_session_id.trim()==="")return E.warn("DB","Skipping imported observation without memory_session_id",{title:typeof e?.title=="string"?e.title:null,type:typeof e?.type=="string"?e.type:null}),{imported:!1,id:0};if(this.isSessionDeleted(null,void 0,e.memory_session_id))return{imported:!1,id:0};let n=this.db.prepare(`
      SELECT id FROM observations
      WHERE memory_session_id = ? AND text IS ? AND type = ?
        AND title IS ? AND subtitle IS ? AND facts IS ? AND narrative IS ?
        AND concepts IS ? AND files_read IS ? AND files_modified IS ?
        AND prompt_number IS ? AND agent_type IS ?
        AND agent_id IS ? AND created_at_epoch = ?
    `).get(e.memory_session_id,M(e.text),e.type,M(e.title),M(e.subtitle),M(e.facts),M(e.narrative),M(e.concepts),M(e.files_read),M(e.files_modified),e.prompt_number??null,e.agent_type??null,e.agent_id??null,e.created_at_epoch);if(n)return{imported:!1,id:n.id};for(let i of["metadata","generated_by_model","reinforcement_dates","last_reinforced"])if(e[i]!=null&&typeof e[i]!="string")throw new TypeError(`Imported ${i} must be a string or null`);let r=e.occurrence_count??1;if(!Number.isSafeInteger(r)||r<1)throw new TypeError("Imported occurrence_count must be a positive safe integer");let s=this.db.prepare(`
      INSERT INTO observations (
        memory_session_id, project, text, type, title, subtitle,
        facts, narrative, concepts, files_read, files_modified,
        prompt_number, discovery_tokens, agent_type, agent_id,
        created_at, created_at_epoch, merged_into_project,
        metadata, generated_by_model, occurrence_count, reinforcement_dates, last_reinforced
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `),o=this.db.transaction(()=>{let a=s.run(e.memory_session_id,e.project,M(e.text),e.type,M(e.title),M(e.subtitle),M(e.facts),M(e.narrative),M(e.concepts),M(e.files_read),M(e.files_modified),e.prompt_number,e.discovery_tokens||0,e.agent_type??null,e.agent_id??null,e.created_at,e.created_at_epoch,e.merged_into_project??null,e.metadata??null,e.generated_by_model??null,r,e.reinforcement_dates??null,e.last_reinforced??null).lastInsertRowid;Jn(this.db,a,e.files_read,e.files_modified);let c=this.db.prepare(`SELECT o.title, o.agent_id, o.agent_type, s.platform_source
        FROM observations o LEFT JOIN sdk_sessions s ON s.memory_session_id = o.memory_session_id
        WHERE o.id = ?`).get(a);this.db.prepare("UPDATE observations SET title_norm_key = ? WHERE id = ?").run(St(e.project,c.platform_source,c.title,Ve(c.agent_id,c.agent_type)),a);let d=this.dedupConfig();return d.enabled&&this.maintainDedupOnInsert(e.project,a,c.title,d),a})();return le({projects:Cr(e)},"importObservation"),{imported:!0,id:o}}rebuildObservationsFTSIndex(){this.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='observations_fts'").all().length>0&&this.db.run("INSERT INTO observations_fts(observations_fts) VALUES('rebuild')")}importUserPrompt(e){let n=null,r=e.platform_source?L(e.platform_source):void 0;if(typeof e.session_db_id=="number"){let m=this.db.prepare(`
        SELECT id, content_session_id, COALESCE(NULLIF(platform_source, ''), '${A}') as platform_source
        FROM sdk_sessions
        WHERE id = ?
        LIMIT 1
      `).get(e.session_db_id);m&&m.content_session_id===e.content_session_id&&(!r||L(m.platform_source)===r)&&(n=m.id)}n===null&&(n=this.resolvePromptSessionDbId(e.content_session_id,void 0,r));let s=n===null?r:this.db.prepare("SELECT platform_source FROM sdk_sessions WHERE id = ?").get(n).platform_source;if(this.isSessionDeleted(e.content_session_id,s??null))return{imported:!1,id:0};let o=n!==null?"session_db_id = ?":"content_session_id = ?",i=n??e.content_session_id,a=e.native_prompt_id??null,d=(a===null?void 0:this.db.prepare(`
      SELECT id FROM user_prompts WHERE ${o} AND native_prompt_id = ?
    `).get(i,a))??this.db.prepare(`
      SELECT id FROM user_prompts
      WHERE ${o} AND prompt_number = ? AND prompt_text IS ? AND created_at_epoch = ?
        ${a===null?"":"AND native_prompt_id IS NULL"}
    `).get(i,e.prompt_number,M(e.prompt_text),e.created_at_epoch);return d?{imported:!1,id:d.id}:{imported:!0,id:this.db.prepare(`
      INSERT INTO user_prompts (
        session_db_id, content_session_id, prompt_number, prompt_text,
        created_at, created_at_epoch, native_prompt_id, native_prompt_hash
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(n,e.content_session_id,e.prompt_number,M(e.prompt_text),e.created_at,e.created_at_epoch,e.native_prompt_id??null,e.native_prompt_hash??null).lastInsertRowid}}}});td();0&&(module.exports={SessionStore,rollupObservationFileLists,splitTurnDiscoveryTokens});
//# sourceMappingURL=SessionStore.js.map
